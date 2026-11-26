import {
  DEFAULT_MATCH_OPTIONS,
  type ExpectedEvent,
  type ExtraNote,
  type LiveStats,
  type MatchOptions,
  type NoteResult,
  type ReferenceTrack,
  type TickRange,
  type TimedDetection,
} from '../types';
import { checkPitch, computeLiveStats, type PitchCheckResult } from './matching';
import {
  clamp,
  eventInRange,
  type GlideStep,
  isGlideReturn,
  lowerBound,
  median,
  resolveMatchOptions,
  roundedMidiOrNull,
  tickToSongMs,
  verdictRank,
} from './internal';
import { buildMatchedResult, buildMissedResult } from './results';

/** Cost (in hit windows) of assigning a detection past an earlier, still-open, equally good event. */
const SKIP_PENALTY = 0.25;
/** Cost added when a pitch-change onset is used for a picked (non-legato) event. */
const PITCH_CHANGE_ON_PICKED_PENALTY = 0.3;
/**
 * Pitch part of the joint assignment cost (in hit windows). A wrong note right on time beats a
 * right note for the next event more than ~0.55 windows away, so a wrong note does not steal the
 * following event as an "early hit"; nearer candidates are resolved by deferring the commit.
 */
const PARTIAL_PENALTY = 0.25;
const PARTIAL_RATIO_WEIGHT = 0.2;
const WRONG_PITCH_PENALTY = 0.55;
/** Recent hit offsets used to learn the player's systematic lead/lag for assignment only. */
const BIAS_HISTORY = 8;
const BIAS_MIN_SAMPLES = 3;
/** The learned bias never moves the assignment centre by more than this share of the window. */
const BIAS_MAX_WINDOW_SHARE = 0.4;
/** Recent detections remembered for bend-release detection. */
const PITCH_HISTORY = 16;

export interface RealtimeMatcherConfig {
  /**
   * Extra REAL ms `advanceTo()` waits after an event's hit window closed before finalising it as
   * missed / wrong-pitch. Use it when `advanceTo` is fed the live playback position while
   * detections arrive later (the analyzer reports onsets ~40–60 ms after they happen). Default 0.
   */
  finalizeDelayMs?: number;
}

interface HeldCandidate {
  detection: TimedDetection;
  check: PitchCheckResult;
  dtSongMs: number;
  offsetRealMs: number;
  pass: number;
  /** Pitch-change onset used for a picked event (an attack for the same event wins over it). */
  pitchChangeOnPicked: boolean;
  /** Bend / vibrato release onto the ringing note: never a candidate for picked events. */
  isReturn: boolean;
}

interface ScoredCandidate {
  event: ExpectedEvent;
  check: PitchCheckResult;
  rank: number;
  dtSongMs: number;
  pitchChangeOnPicked: boolean;
  cost: number;
}

/**
 * Real-time matcher ("realtime" mode): detections already converted to song ms are matched to the
 * expected events of the reference track.
 *
 * - A detection may match the not-yet-judged events in range whose window (`hitWindowMs · speed`
 *   song ms) contains it. Candidates are ranked by a joint cost: timing distance (centred on the
 *   player's learned lead/lag) plus a pitch penalty (none for a hit, more for a partial chord, most
 *   for a wrong pitch) plus a small penalty for skipping an earlier open event. A wrong note played
 *   on time therefore stays with its own event instead of being taken as an early hit of the next.
 * - Each event keeps its best candidate (hit > partial chord > wrong pitch, then the better chord
 *   ratio, then an attack over a pitch change, then the nearer one). A hit is final immediately
 *   (returned by `push`) when its event is the nearest open event to the detection; otherwise it
 *   is provisional until the event's window closes, so a better-timed detection can still take the
 *   event and the displaced detection is re-assigned (e.g. as the wrong pitch of its own event).
 * - Legato events accept `pitch-change` onsets. Picked events accept them too (an attack may be
 *   swallowed in fast passages), at a penalty and never as an immediate hit: an attack in the same
 *   window wins. A pitch change back to the pitch of the picked note that is still ringing, after
 *   glide steps that matched nothing (pitch changes, or weak attacks distortion reports during a
 *   bend), is a bend / vibrato release and never counts for a picked event. A glide step that only
 *   holds the next event provisionally (fast notes: the bend arrival lands in the next event's
 *   window) loses it to the release, as offline, so that event ends missed and both are extras. A
 *   release that comes after the next event's window closed cannot undo its verdict: the arrival
 *   then stays that event's wrong pitch (offline: missed).
 *   Dead/percussive events ignore pitch.
 * - When `advanceTo` sees an event's window close, the event becomes hit / `wrong-pitch` /
 *   `partial-chord` with its candidate, or `missed` when nothing came. Call `advanceTo` with the
 *   playback position regularly from the start of playback (optionally lagged by the analyzer
 *   delay, see `RealtimeMatcherConfig.finalizeDelayMs`).
 * - A detection matches at most one event; detections that match nothing (or are displaced and fit
 *   nowhere else) become extras. Detections far outside the practiced region are ignored.
 * - Each event is judged once per pass. `startPass` finalises what the finished pass reached and
 *   resets the per-pass state; results and extras of all passes are kept.
 * - Reported offsets are REAL ms: song-ms difference / speed.
 */
export class RealtimeMatcher {
  private readonly ref: ReferenceTrack;
  private opts: MatchOptions;
  private readonly finalizeDelayMs: number;
  private range: TickRange | null = null;
  private active: ExpectedEvent[] = [];
  private regionStartMs = 0;
  private regionEndMs = 0;
  private pass = 0;
  private judged = new Set<number>();
  private held = new Map<number, HeldCandidate>();
  private results: NoteResult[] = [];
  private extras: ExtraNote[] = [];
  /** Where playback of the current pass started; events whose window closed before it are skipped. */
  private passStartMs: number | null = null;
  private lastSeenMs = Number.NEGATIVE_INFINITY;
  /** Index into `active` before which every event is judged or skipped in this pass. */
  private pendingFrom = 0;
  private recentOffsetsRealMs: number[] = [];
  /** Recent detections of this pass, oldest first (bend / vibrato release detection). */
  private recentDetections: TimedDetection[] = [];
  /** Detections that were finalised as the match of an event, whatever the verdict (identity). */
  private committed = new WeakSet<TimedDetection>();

  constructor(
    ref: ReferenceTrack,
    options?: Partial<MatchOptions>,
    config: RealtimeMatcherConfig = {}
  ) {
    this.ref = ref;
    this.opts = resolveMatchOptions(DEFAULT_MATCH_OPTIONS, options);
    this.finalizeDelayMs = Math.max(0, config.finalizeDelayMs ?? 0);
    this.rebuildActive();
  }

  /** Restrict matching to events with `startTick <= tick < endTick` (null = whole song). */
  setRange(range: TickRange | null): void {
    this.range = range ? { startTick: range.startTick, endTick: range.endTick } : null;
    this.rebuildActive();
    const activeIds = new Set(this.active.map((e) => e.id));
    for (const [eventId, candidate] of [...this.held]) {
      if (!activeIds.has(eventId)) {
        this.held.delete(eventId);
        this.addExtra(candidate.detection, candidate.pass);
      }
    }
    this.pendingFrom = 0;
  }

  setOptions(options: Partial<MatchOptions>): void {
    this.opts = resolveMatchOptions(this.opts, options);
  }

  get options(): MatchOptions {
    return { ...this.opts };
  }

  get currentPass(): number {
    return this.pass;
  }

  /**
   * Start loop pass `pass`. Events of the finished pass that were reached (or have a held
   * candidate) are finalised first and returned; per-pass judged state is reset, results are kept.
   *
   * `startSongMs` (optional) is where playback of the new pass starts; events whose window closed
   * before it are not judged in this pass. When omitted, the first position passed to
   * `advanceTo` is used — so call `advanceTo` from the start of playback.
   */
  startPass(pass: number, startSongMs?: number): NoteResult[] {
    const finalized = this.flush();
    for (const candidate of this.held.values()) this.addExtra(candidate.detection, candidate.pass);
    this.held.clear();
    this.pass = pass;
    this.judged.clear();
    this.passStartMs =
      startSongMs !== undefined && Number.isFinite(startSongMs) ? startSongMs : null;
    this.lastSeenMs = Number.NEGATIVE_INFINITY;
    this.pendingFrom = 0;
    this.recentDetections = [];
    return finalized;
  }

  /**
   * Match one detection. Returns the hit it produced when that hit is final immediately, or
   * nothing when it was held as a (provisional) candidate, became an extra, or was ignored (far
   * outside the practiced region). Provisional hits and misses are produced by `advanceTo` /
   * `flush` / `startPass` only, so a stale detection (e.g. one delivered just after a loop wrap)
   * can never close windows of the new pass.
   */
  push(d: TimedDetection): NoteResult[] {
    if (!Number.isFinite(d.songMs)) return [];
    const w = this.windowSongMs();
    if (d.songMs < this.regionStartMs - w || d.songMs > this.regionEndMs + w) return [];
    if (d.songMs > this.lastSeenMs) this.lastSeenMs = d.songMs;
    const { isReturn, released } = this.trackPitchHistory(d);
    const out: NoteResult[] = [];
    // Glide steps that only held an event provisionally lose it to this release (as the offline
    // aligner pairs the release there); the release itself is no picked note, so the event stays
    // open (normally missed) and the steps are re-placed elsewhere or become extras.
    for (const eventId of released) {
      const step = this.held.get(eventId);
      if (!step) continue;
      this.held.delete(eventId);
      this.place(step.detection, step.pass, new Set([eventId]), step.isReturn, out);
    }
    this.place(d, this.pass, new Set(), isReturn, out);
    return out;
  }

  /** Finalise events whose window closed before `songMs` (minus the configured delay). */
  advanceTo(songMs: number): NoteResult[] {
    if (!Number.isFinite(songMs)) return [];
    this.observe(songMs);
    return this.finalizeUntil(songMs - this.finalizeDelayMs * this.opts.speed);
  }

  /**
   * Finalise every pending event of the current pass that was reached (song position seen) or has
   * a held candidate, regardless of its window. Call when the user stops.
   */
  flush(): NoteResult[] {
    const out: NoteResult[] = [];
    const w = this.windowSongMs();
    for (let k = this.pendingFrom; k < this.active.length; k++) {
      const e = this.active[k];
      if (this.judged.has(e.id) || !this.isEligible(e, w)) continue;
      if (e.timeMs <= this.lastSeenMs || this.held.has(e.id)) out.push(this.finalizeEvent(e));
    }
    return out;
  }

  getResults(): NoteResult[] {
    return [...this.results];
  }

  getExtras(): ExtraNote[] {
    return [...this.extras].sort((a, b) => a.pass - b.pass || a.songMs - b.songMs);
  }

  getLiveStats(): LiveStats {
    return computeLiveStats(this.results);
  }

  reset(): void {
    this.pass = 0;
    this.judged.clear();
    this.held.clear();
    this.results = [];
    this.extras = [];
    this.passStartMs = null;
    this.lastSeenMs = Number.NEGATIVE_INFINITY;
    this.pendingFrom = 0;
    this.recentOffsetsRealMs = [];
    this.recentDetections = [];
    this.committed = new WeakSet();
  }

  // -------------------------------------------------------------------------

  private rebuildActive(): void {
    this.active = this.ref.events
      .filter((e) => Number.isFinite(e.timeMs) && eventInRange(e, this.range))
      .sort((a, b) => a.timeMs - b.timeMs || a.id - b.id);
    if (this.range) {
      this.regionStartMs = tickToSongMs(this.ref.tempoMap, this.range.startTick);
      this.regionEndMs = tickToSongMs(this.ref.tempoMap, this.range.endTick);
    } else {
      const first = this.ref.events.length > 0 ? this.ref.events[0].timeMs : 0;
      let end = this.ref.totalMs;
      for (const e of this.ref.events) end = Math.max(end, e.timeMs + Math.max(0, e.durationMs));
      this.regionStartMs = Math.min(0, first);
      this.regionEndMs = end;
    }
  }

  private windowSongMs(): number {
    return Math.max(1e-6, this.opts.hitWindowMs * this.opts.speed);
  }

  /**
   * Playback position report. The pass start is the earliest position seen in the pass, so a
   * position reported before the clock was re-anchored after a loop wrap cannot hide the pass.
   */
  private observe(songMs: number): void {
    if (this.passStartMs === null || songMs < this.passStartMs) {
      this.passStartMs = songMs;
      this.pendingFrom = 0;
    }
    if (songMs > this.lastSeenMs) this.lastSeenMs = songMs;
  }

  /** Events whose whole window lies before the start of this pass are skipped. */
  private isEligible(e: ExpectedEvent, w: number): boolean {
    return this.passStartMs === null || e.timeMs + w >= this.passStartMs;
  }

  /**
   * Records `d` and tells whether it is a bend / vibrato release: a pitch change back onto the
   * pitch of the picked note that is still ringing, after glide steps that matched no event (see
   * `isGlideReturn`, shared with the offline aligner). Matched detections count whatever their
   * verdict, also once their event was finalised.
   */
  private trackPitchHistory(d: TimedDetection): { isReturn: boolean; released: number[] } {
    const toReal = (songMs: number): number => songMs / this.opts.speed;
    const current = {
      kind: d.onset.kind,
      pitchMidi: d.onset.pitchMidi,
      strength: d.onset.strength,
      timeMs: toReal(d.songMs),
    };
    const tol = this.opts.pitchToleranceSemitones;
    const history = this.recentDetections;
    this.recentDetections = [...history, d].slice(-PITCH_HISTORY);
    const steps = (yielding: ReadonlySet<TimedDetection>): GlideStep[] =>
      history.map((p) => ({
        kind: p.onset.kind,
        pitchMidi: p.onset.pitchMidi,
        strength: p.onset.strength,
        timeMs: toReal(p.songMs),
        assigned: this.committed.has(p) || (this.heldEventOf(p) !== null && !yielding.has(p)),
      }));
    if (isGlideReturn(steps(new Set()), current, tol)) return { isReturn: true, released: [] };
    // A detection that holds an event only provisionally, and that `d` would take that event
    // from, is not matched in the end (offline the DP pairs `d` there instead). Judged without
    // those, `d` may be a release: then it releases them and is no picked note itself.
    // Latest first, as the glide is walked back from `d`; only as many as needed are released.
    const beaten = this.scoreCandidates(d, this.windowSongMs(), false)
      .map((c) => ({ c, held: this.held.get(c.event.id) }))
      .filter((x): x is { c: ScoredCandidate; held: HeldCandidate } => !!x.held)
      .filter((x) => isBetterCandidate(x.c, x.held))
      .sort((a, b) => b.held.detection.songMs - a.held.detection.songMs);
    const yielding = new Set<TimedDetection>();
    const released: number[] = [];
    for (const { c, held } of beaten) {
      yielding.add(held.detection);
      released.push(c.event.id);
      if (isGlideReturn(steps(yielding), current, tol)) return { isReturn: true, released };
    }
    return { isReturn: false, released: [] };
  }

  /** Event `d` is held for as a provisional candidate, or null. */
  private heldEventOf(d: TimedDetection): number | null {
    for (const [eventId, c] of this.held) if (c.detection === d) return eventId;
    return null;
  }

  /**
   * Assigns `d` to its best open event (excluding `excluded`) where it beats the event's current
   * candidate; a displaced candidate is re-assigned in turn. Final hits are appended to `out`.
   */
  private place(
    d: TimedDetection,
    pass: number,
    excluded: Set<number>,
    isReturn: boolean,
    out: NoteResult[]
  ): void {
    const w = this.windowSongMs();
    const candidates = this.scoreCandidates(d, w, isReturn).filter(
      (c) => !excluded.has(c.event.id)
    );
    for (const c of candidates) {
      const existing = this.held.get(c.event.id);
      if (existing && !isBetterCandidate(c, existing)) continue;
      if (existing) this.held.delete(c.event.id);
      if (c.rank === 0 && !c.pitchChangeOnPicked && this.isNearest(c, candidates, w)) {
        out.push(this.commitHit(c, d));
      } else {
        this.held.set(c.event.id, {
          detection: d,
          check: c.check,
          dtSongMs: c.dtSongMs,
          offsetRealMs: c.dtSongMs / this.opts.speed,
          pass,
          pitchChangeOnPicked: c.pitchChangeOnPicked,
          isReturn,
        });
      }
      if (existing) {
        const next = new Set(excluded);
        next.add(c.event.id);
        this.place(existing.detection, existing.pass, next, existing.isReturn, out);
      }
      return;
    }
    this.addExtra(d, pass);
  }

  /** No other open event is nearer (bias-centred) to the detection than this candidate's event. */
  private isNearest(c: ScoredCandidate, all: ScoredCandidate[], w: number): boolean {
    const bias = this.biasSongMs(w);
    const own = Math.abs(c.dtSongMs - bias);
    return all.every((o) => o === c || Math.abs(o.dtSongMs - bias) >= own);
  }

  private finalizeUntil(limitSongMs: number): NoteResult[] {
    const out: NoteResult[] = [];
    const w = this.windowSongMs();
    for (let k = this.pendingFrom; k < this.active.length; k++) {
      const e = this.active[k];
      if (e.timeMs + w >= limitSongMs) break;
      if (this.judged.has(e.id) || !this.isEligible(e, w)) continue;
      out.push(this.finalizeEvent(e));
    }
    while (this.pendingFrom < this.active.length) {
      const e = this.active[this.pendingFrom];
      if (this.judged.has(e.id) || !this.isEligible(e, w)) this.pendingFrom++;
      else break;
    }
    return out;
  }

  private finalizeEvent(e: ExpectedEvent): NoteResult {
    this.judged.add(e.id);
    const candidate = this.held.get(e.id);
    let result: NoteResult;
    if (candidate) {
      this.held.delete(e.id);
      result = buildMatchedResult(
        e,
        this.pass,
        candidate.check,
        candidate.offsetRealMs,
        candidate.detection.songMs,
        this.opts
      );
      // Remembered whatever the verdict: a later return to the old pitch is then a new note.
      this.committed.add(candidate.detection);
      if (result.verdict === 'hit') this.learnOffset(candidate.offsetRealMs);
    } else {
      result = buildMissedResult(e, this.pass);
    }
    this.results.push(result);
    return result;
  }

  private scoreCandidates(d: TimedDetection, w: number, isReturn: boolean): ScoredCandidate[] {
    const list: ScoredCandidate[] = [];
    const start = lowerBound(this.active, d.songMs - w, (e) => e.timeMs);
    const isPitchChange = d.onset.kind === 'pitch-change';
    for (let k = start; k < this.active.length; k++) {
      const e = this.active[k];
      if (e.timeMs > d.songMs + w) break;
      if (this.judged.has(e.id) || !this.isEligible(e, w)) continue;
      const pitchChangeOnPicked = isPitchChange && !e.isLegato;
      // A bend / vibrato release onto the ringing note is not a new picked note.
      if (isReturn && !e.isLegato) continue;
      const check = checkPitch(e, d.onset, this.opts);
      const rank = verdictRank(check.verdict);
      list.push({
        event: e,
        check,
        rank,
        dtSongMs: d.songMs - e.timeMs,
        pitchChangeOnPicked,
        cost: 0,
      });
    }
    const bias = this.biasSongMs(w);
    for (let a = 0; a < list.length; a++) {
      const c = list[a];
      let skipped = 0;
      for (let b = 0; b < a; b++) {
        if (list[b].event.timeMs < c.event.timeMs && list[b].rank <= c.rank) skipped++;
      }
      let pitchPenalty = 0;
      if (c.rank === 1) {
        pitchPenalty = PARTIAL_PENALTY + (1 - candidateRatio(c.check)) * PARTIAL_RATIO_WEIGHT;
      } else if (c.rank >= 2) {
        pitchPenalty = WRONG_PITCH_PENALTY;
      }
      c.cost =
        Math.abs(c.dtSongMs - bias) / w +
        SKIP_PENALTY * skipped +
        pitchPenalty +
        (c.pitchChangeOnPicked ? PITCH_CHANGE_ON_PICKED_PENALTY : 0);
    }
    list.sort((x, y) => x.cost - y.cost || x.rank - y.rank || x.event.timeMs - y.event.timeMs);
    return list;
  }

  /** Learned systematic lead/lag (song ms), used to centre assignment — never to grade. */
  private biasSongMs(w: number): number {
    if (this.recentOffsetsRealMs.length < BIAS_MIN_SAMPLES) return 0;
    const limit = w * BIAS_MAX_WINDOW_SHARE;
    return clamp(median(this.recentOffsetsRealMs) * this.opts.speed, -limit, limit);
  }

  private learnOffset(offsetRealMs: number): void {
    this.recentOffsetsRealMs.push(offsetRealMs);
    if (this.recentOffsetsRealMs.length > BIAS_HISTORY) this.recentOffsetsRealMs.shift();
  }

  private commitHit(c: ScoredCandidate, d: TimedDetection): NoteResult {
    const e = c.event;
    this.judged.add(e.id);
    this.committed.add(d);
    const offsetRealMs = c.dtSongMs / this.opts.speed;
    const result = buildMatchedResult(e, this.pass, c.check, offsetRealMs, d.songMs, this.opts);
    this.results.push(result);
    this.learnOffset(offsetRealMs);
    return result;
  }

  private addExtra(d: TimedDetection, pass: number): void {
    this.extras.push({ songMs: d.songMs, midi: roundedMidiOrNull(d.onset.pitchMidi), pass });
  }
}

function candidateRatio(check: PitchCheckResult): number {
  if (check.ratio !== undefined && Number.isFinite(check.ratio)) return check.ratio;
  return check.total > 0 ? check.matched / check.total : 0;
}

/** Whether `c` should replace the event's held candidate (both are for the same event). */
function isBetterCandidate(c: ScoredCandidate, held: HeldCandidate): boolean {
  const heldRank = verdictRank(held.check.verdict);
  if (c.rank !== heldRank) return c.rank < heldRank;
  const ratio = candidateRatio(c.check);
  const heldRatio = candidateRatio(held.check);
  if (Math.abs(ratio - heldRatio) > 1e-9) return ratio > heldRatio;
  if (c.pitchChangeOnPicked !== held.pitchChangeOnPicked) return !c.pitchChangeOnPicked;
  return Math.abs(c.dtSongMs) < Math.abs(held.dtSongMs);
}
