import { averageSpeed } from './practice-utils';
import type {
  DetectedOnset,
  ExtraNote,
  LiveStats,
  MatchOptions,
  NoteResult,
  TickRange,
  TimedDetection,
} from '@riffstreak/practice-engine';

/**
 * Pure (React-free, DOM-free) session logic for the song player.
 *
 * Realtime mode glues three clocks together:
 * - alphaTab's player reports positions (ticks) -> song ms via the reference tempo map;
 * - the input AudioContext clock stamps detections (`onset.timeSec`);
 * - `SongClock` maps input-clock seconds to song ms (anchored on start / seek / loop wrap /
 *   speed change, softly corrected by the periodic position reports).
 *
 * Detections arrive from the analysis worker some tens of ms after they happened, so loop wraps
 * and seeks are applied lazily: the old pass stays open until every detection that happened
 * before the wrap had a chance to arrive, and detections that happened after the wrap are queued
 * until the new pass starts.
 */

/** Structural subset of `RealtimeMatcher` used here. */
export interface MatcherPort {
  setRange(range: TickRange | null): void;
  setOptions(o: Partial<MatchOptions>): void;
  /**
   * Start loop pass `pass`; playback of the pass starts at `startSongMs`. The engine's matcher
   * finalises what the finished pass reached and returns those results.
   */
  startPass(pass: number, startSongMs?: number): NoteResult[] | void;
  push(d: TimedDetection): NoteResult[];
  advanceTo(songMs: number): NoteResult[];
  /** Finalise every event of the current pass that was reached (used when the user stops). */
  flush?(): NoteResult[];
  getResults(): NoteResult[];
  getExtras(): ExtraNote[];
  getLiveStats(): LiveStats;
  reset(): void;
}

/** Structural subset of `SongClock` used here. */
export interface ClockPort {
  anchor(songMs: number, inputTimeSec: number, speed: number): void;
  observe(songMs: number, inputTimeSec: number): void;
  toSongMs(inputTimeSec: number): number;
}

export interface RealtimePipelineConfig {
  totalTicks: number;
  matcher: MatcherPort;
  createClock: () => ClockPort;
  tickToMs: (tick: number) => number;
  msToTick: (ms: number) => number;
  /** Selected section (loop range); null = whole song. */
  range: TickRange | null;
  /** Where playback starts (section start, or the cursor when no section is selected). */
  startTick: number;
  looping: boolean;
  speed: number;
  /** Latency compensation: detections are shifted back by this much (ms). */
  latencyMs: number;
  /** Real-ms hit window of the matcher (used for range guards). */
  hitWindowMs: number;
  /** Worst-case delay between an onset happening and it reaching us. Default 150 ms. */
  detectionDelayMs?: number;
  /**
   * The player's audio sounds `latencySec` after a play or a seek (the song's recording in
   * WebKit's audio element, ~0.32 s). Its reported position is extrapolated and then held
   * meanwhile, so the clock is anchored on when the audio starts and does not follow the reports
   * for `holdSec` after the play / seek. Without it the reports are followed from the first one.
   */
  audioStart?: { latencySec: number; holdSec: number };
}

export type PositionOutcome = 'anchored' | 'observed' | 'wrap' | 'seek';

export interface PositionUpdate {
  outcome: PositionOutcome;
  results: NoteResult[];
}

export interface RealtimeFinish {
  /** Every judged result of the session (all passes). */
  results: NoteResult[];
  extras: ExtraNote[];
  passes: number;
  /** Results produced by the final flush (not yet seen by the caller). */
  newResults: NoteResult[];
  /** The part of the song the session actually covered; null when it was never anchored. */
  coveredRange: TickRange | null;
  averageSpeed: number;
  anchored: boolean;
}

interface PendingSwitch {
  /** Input-clock time of the discontinuity. Onsets before it belong to the old pass. */
  atSec: number;
  oldClock: ClockPort;
  oldRange: TickRange;
  /** Finalise the old pass up to this song ms. */
  finalizeSongMs: number;
  newRange: TickRange;
  flushAtSec: number;
}

/** A backwards jump this close to the section start right after its end is a loop wrap. */
const WRAP_START_TOLERANCE_TICKS = 120;
const WRAP_END_TOLERANCE_MS = 1500;
/** A reported seek further than this (song ms) from where the clock expects us is a jump. */
const SEEK_JUMP_MS = 250;

export class RealtimePipeline {
  private readonly cfg: RealtimePipelineConfig;
  private readonly fullRange: TickRange;
  private readonly latencySec: number;
  private readonly delaySec: number;
  private clock: ClockPort | null = null;
  private pass = 0;
  private passRange: TickRange;
  private lastTick = 0;
  private reachedMs = 0;
  private pending: PendingSwitch | null = null;
  private preAnchor: DetectedOnset[] = [];
  private queued: DetectedOnset[] = [];
  private cutoffSec = Number.POSITIVE_INFINITY;
  private speed: number;
  private speedSegments: Array<{ speed: number; durationMs: number }> = [];
  private segmentStartSec: number | null = null;
  private jumped = false;
  private finished = false;
  private looping: boolean;
  /** Input-clock time of `markPlay`. */
  private playSec: number | null = null;
  /** Positions reported before this input-clock time are not followed (see `audioStart`). */
  private holdUntilSec = Number.NEGATIVE_INFINITY;

  constructor(cfg: RealtimePipelineConfig) {
    this.cfg = cfg;
    this.latencySec = cfg.latencyMs / 1000;
    this.delaySec = (cfg.detectionDelayMs ?? 150) / 1000;
    this.speed = cfg.speed;
    this.looping = cfg.looping;
    this.fullRange = {
      startTick: cfg.range?.startTick ?? 0,
      endTick: cfg.range?.endTick ?? cfg.totalTicks,
    };
    this.passRange = {
      startTick: Math.min(
        Math.max(cfg.startTick, this.fullRange.startTick),
        this.fullRange.endTick
      ),
      endTick: this.fullRange.endTick,
    };
    cfg.matcher.reset();
    cfg.matcher.setOptions({ speed: cfg.speed });
    cfg.matcher.setRange(this.passRange);
    cfg.matcher.startPass(0, cfg.tickToMs(this.passRange.startTick));
  }

  get isAnchored(): boolean {
    return this.clock !== null;
  }

  get passCount(): number {
    return this.pass + 1;
  }

  get currentSpeed(): number {
    return this.speed;
  }

  get liveStats(): LiveStats {
    return this.cfg.matcher.getLiveStats();
  }

  /** Song ms the player is at for the given input-clock time (null before anchoring). */
  songMsAt(inputTimeSec: number): number | null {
    return this.clock ? this.clock.toSongMs(inputTimeSec) : null;
  }

  /** The player is told to play now (input-clock time): its audio starts `audioStart` later. */
  markPlay(nowSec: number): void {
    this.playSec = nowSec;
  }

  /** alphaTab position report (`currentTick` on the playback timeline). */
  onPosition(tick: number, isSeek: boolean, nowSec: number): PositionUpdate {
    // After a stop the player rewinds; that seek is not part of the take.
    if (this.finished || Number.isFinite(this.cutoffSec)) {
      return { outcome: 'observed', results: [] };
    }
    const songMs = this.cfg.tickToMs(tick);
    const audioStart = this.cfg.audioStart;
    if (!this.clock) {
      const clock = this.cfg.createClock();
      if (audioStart) {
        // The report is WebKit's guess; the take's start sounds `latencySec` after play().
        const playSec = Math.min(this.playSec ?? nowSec, nowSec);
        clock.anchor(
          this.cfg.tickToMs(this.passRange.startTick),
          playSec + audioStart.latencySec,
          this.speed
        );
        this.holdUntilSec = playSec + audioStart.holdSec;
      } else {
        clock.anchor(songMs, nowSec, this.speed);
      }
      this.clock = clock;
      this.lastTick = tick;
      this.reachedMs = audioStart ? this.cfg.tickToMs(this.passRange.startTick) : songMs;
      this.segmentStartSec = nowSec;
      const early = this.preAnchor;
      this.preAnchor = [];
      const results: NoteResult[] = [];
      for (const onset of early) {
        results.push(...this.pushMapped(onset, clock, this.passRange));
      }
      return { outcome: 'anchored', results };
    }

    const expected = this.clock.toSongMs(nowSec);
    const backwards = tick < this.lastTick;
    const jumped = isSeek && Math.abs(songMs - expected) > SEEK_JUMP_MS;
    if (!backwards && !jumped) {
      const held = nowSec < this.holdUntilSec;
      if (!held) {
        this.clock.observe(songMs, nowSec);
      }
      this.lastTick = tick;
      // While held, the report runs ahead of the audio.
      this.reachedMs = Math.max(this.reachedMs, held ? Math.min(songMs, expected) : songMs);
      return { outcome: 'observed', results: [] };
    }

    const results: NoteResult[] = this.pending ? this.flushPending() : [];
    const current = this.clock;
    const isWrap =
      this.looping &&
      backwards &&
      tick <= this.fullRange.startTick + WRAP_START_TOLERANCE_TICKS &&
      this.cfg.tickToMs(this.lastTick) >=
        this.cfg.tickToMs(this.fullRange.endTick) - WRAP_END_TOLERANCE_MS;
    const windowSongMs = this.cfg.hitWindowMs * this.speed;
    const startTick =
      Math.abs(tick - this.fullRange.startTick) <= WRAP_START_TOLERANCE_TICKS
        ? this.fullRange.startTick
        : Math.min(Math.max(tick, this.fullRange.startTick), this.fullRange.endTick);
    this.reachedMs = Math.max(this.reachedMs, expected);
    if (!isWrap) {
      this.jumped = true;
    }
    this.pending = {
      atSec: nowSec,
      oldClock: current,
      oldRange: this.passRange,
      finalizeSongMs: isWrap
        ? this.cfg.tickToMs(this.passRange.endTick) + windowSongMs + 1
        : current.toSongMs(nowSec),
      newRange: { startTick, endTick: this.fullRange.endTick },
      flushAtSec: nowSec + Math.max(0, this.latencySec) + this.delaySec,
    };
    const clock = this.cfg.createClock();
    if (audioStart) {
      // The audio element goes quiet after a seek and plays the new position this much later.
      clock.anchor(songMs, nowSec + audioStart.latencySec, this.speed);
      this.holdUntilSec = nowSec + audioStart.holdSec;
    } else {
      clock.anchor(songMs, nowSec, this.speed);
    }
    this.clock = clock;
    this.lastTick = tick;
    return { outcome: isWrap ? 'wrap' : 'seek', results };
  }

  /** A detection from the analysis worker. */
  onOnset(onset: DetectedOnset): NoteResult[] {
    if (this.finished) {
      return [];
    }
    const t = onset.timeSec - this.latencySec;
    if (t > this.cutoffSec) {
      return [];
    }
    if (!this.clock) {
      this.preAnchor.push(onset);
      return [];
    }
    if (this.pending) {
      if (t < this.pending.atSec) {
        return this.pushMapped(onset, this.pending.oldClock, this.pending.oldRange);
      }
      this.queued.push(onset);
      return [];
    }
    return this.pushMapped(onset, this.clock, this.passRange);
  }

  /** Call periodically (~25 Hz): finalises misses and applies deferred pass switches. */
  tick(nowSec: number): NoteResult[] {
    if (this.finished || !this.clock) {
      return [];
    }
    if (this.pending) {
      return nowSec >= this.pending.flushAtSec ? this.flushPending() : [];
    }
    const frontier = this.clock.toSongMs(
      Math.min(nowSec, this.cutoffSec) - this.latencySec - this.delaySec
    );
    return this.cfg.matcher.advanceTo(frontier);
  }

  /** Playback speed changed mid-session: re-anchor the clock at the current mapping. */
  setSpeed(speed: number, nowSec: number): void {
    if (speed === this.speed) {
      return;
    }
    this.closeSpeedSegment(nowSec);
    this.speed = speed;
    this.cfg.matcher.setOptions({ speed });
    if (this.clock) {
      const songMs = this.clock.toSongMs(nowSec);
      this.clock.anchor(songMs, nowSec, speed);
    }
  }

  /** Loop toggled mid-session (only affects how backwards jumps are classified). */
  setLooping(looping: boolean): void {
    this.looping = looping;
  }

  /** The user stopped / playback ended at this input-clock time: ignore later detections. */
  markStop(stopSec: number): void {
    this.cutoffSec = Math.min(this.cutoffSec, stopSec);
    if (this.clock) {
      this.reachedMs = Math.max(this.reachedMs, this.clock.toSongMs(stopSec));
    }
    this.closeSpeedSegment(stopSec);
  }

  /** Delay to wait after `markStop` so in-flight detections can still arrive (ms). */
  get settleDelayMs(): number {
    return Math.round((Math.max(0, this.latencySec) + this.delaySec) * 1000) + 30;
  }

  finish(kind: 'ended' | 'stopped'): RealtimeFinish {
    const newResults: NoteResult[] = [];
    const anchored = this.clock !== null;
    if (this.pending) {
      newResults.push(...this.flushPending());
    }
    if (this.clock) {
      if (kind === 'ended') {
        const end =
          this.cfg.tickToMs(this.passRange.endTick) + this.cfg.hitWindowMs * this.speed + 1;
        newResults.push(...this.cfg.matcher.advanceTo(end));
        this.reachedMs = Math.max(this.reachedMs, this.cfg.tickToMs(this.passRange.endTick));
      } else {
        const stopSec = Number.isFinite(this.cutoffSec) ? this.cutoffSec : null;
        const frontier = stopSec != null ? this.clock.toSongMs(stopSec) : this.reachedMs;
        newResults.push(...this.cfg.matcher.advanceTo(frontier));
        // Notes that were due before the stop but whose window was still open count as reached.
        if (this.cfg.matcher.flush) {
          newResults.push(...this.cfg.matcher.flush());
        }
      }
    }
    this.finished = true;
    return {
      results: this.cfg.matcher.getResults(),
      extras: this.cfg.matcher.getExtras(),
      passes: this.pass + 1,
      newResults,
      coveredRange: anchored ? this.coveredRange(kind) : null,
      averageSpeed: averageSpeed(
        this.speedSegments.length > 0 ? this.speedSegments : [{ speed: this.speed, durationMs: 1 }]
      ),
      anchored,
    };
  }

  private coveredRange(kind: 'ended' | 'stopped'): TickRange {
    const firstStart = Math.max(
      this.fullRange.startTick,
      Math.min(this.cfg.startTick, this.fullRange.endTick)
    );
    if (this.pass > 0 || this.jumped) {
      return { ...this.fullRange };
    }
    if (kind === 'ended') {
      return { startTick: firstStart, endTick: this.fullRange.endTick };
    }
    const reachedTick = Math.round(this.cfg.msToTick(this.reachedMs));
    return {
      startTick: firstStart,
      endTick: Math.min(this.fullRange.endTick, Math.max(firstStart + 1, reachedTick)),
    };
  }

  private flushPending(): NoteResult[] {
    const p = this.pending;
    if (!p) {
      return [];
    }
    this.pending = null;
    const out = this.cfg.matcher.advanceTo(p.finalizeSongMs);
    this.pass += 1;
    // Start the pass first (it finalises the old pass over the old range), then narrow the range.
    const finalized = this.cfg.matcher.startPass(
      this.pass,
      this.cfg.tickToMs(p.newRange.startTick)
    );
    if (Array.isArray(finalized)) {
      out.push(...finalized);
    }
    if (
      p.newRange.startTick !== p.oldRange.startTick ||
      p.newRange.endTick !== p.oldRange.endTick
    ) {
      this.cfg.matcher.setRange(p.newRange);
    }
    this.passRange = p.newRange;
    const queued = this.queued;
    this.queued = [];
    if (this.clock) {
      for (const onset of queued) {
        out.push(...this.pushMapped(onset, this.clock, this.passRange));
      }
    }
    return out;
  }

  private pushMapped(onset: DetectedOnset, clock: ClockPort, range: TickRange): NoteResult[] {
    const songMs = clock.toSongMs(onset.timeSec - this.latencySec);
    const windowSongMs = this.cfg.hitWindowMs * this.speed;
    // Strums during the count-in or after the section ended are not part of the attempt.
    if (
      songMs < this.cfg.tickToMs(range.startTick) - windowSongMs ||
      songMs > this.cfg.tickToMs(range.endTick) + windowSongMs
    ) {
      return [];
    }
    return this.cfg.matcher.push({ songMs, onset });
  }

  private closeSpeedSegment(nowSec: number): void {
    if (this.segmentStartSec == null) {
      return;
    }
    const durationMs = Math.max(0, (nowSec - this.segmentStartSec) * 1000);
    if (durationMs > 0) {
      this.speedSegments.push({ speed: this.speed, durationMs });
    }
    this.segmentStartSec =
      Number.isFinite(this.cutoffSec) && nowSec >= this.cutoffSec ? null : nowSec;
  }
}

// ---------------------------------------------------------------------------
// Free mode
// ---------------------------------------------------------------------------

/** Structural subset of `ScoreFollower`. */
export interface FollowerPort {
  push(d: { onset: DetectedOnset; timeMs: number }): {
    currentEventId: number | null;
    matched: boolean;
  };
  readonly position: number;
}

export interface FreeDetection {
  timeMs: number;
  onset: DetectedOnset;
}

export interface FreePush {
  timeMs: number;
  currentEventId: number | null;
  matched: boolean;
}

/**
 * Free mode recorder: stamps detections relative to the start (real ms, latency compensated)
 * and feeds the score follower for the live cursor. Alignment happens after the take.
 */
export class FreeRecorder {
  private readonly follower: FollowerPort;
  private readonly latencyMs: number;
  private startSec: number | null = null;
  private cutoffSec = Number.POSITIVE_INFINITY;
  private readonly list: FreeDetection[] = [];
  private lastOnsetAt: number | null = null;

  constructor(follower: FollowerPort, latencyMs: number) {
    this.follower = follower;
    this.latencyMs = latencyMs;
  }

  /** Start the take at this input-clock time (onsets before it are ignored). */
  begin(startSec: number): void {
    this.startSec = startSec;
  }

  get started(): boolean {
    return this.startSec !== null;
  }

  get startedAtSec(): number | null {
    return this.startSec;
  }

  get detections(): FreeDetection[] {
    return this.list;
  }

  /** Input-clock time of the latest accepted onset. */
  get lastOnsetSec(): number | null {
    return this.lastOnsetAt;
  }

  get position(): number {
    return this.follower.position;
  }

  markStop(stopSec: number): void {
    this.cutoffSec = Math.min(this.cutoffSec, stopSec);
  }

  push(onset: DetectedOnset): FreePush | null {
    if (this.startSec == null) {
      return null;
    }
    const timeMs = (onset.timeSec - this.startSec) * 1000 - this.latencyMs;
    // A little slack before zero: the first note can be struck right on the start.
    if (timeMs < -100 || onset.timeSec - this.latencyMs / 1000 > this.cutoffSec) {
      return null;
    }
    const detection: FreeDetection = { timeMs: Math.max(0, timeMs), onset };
    this.list.push(detection);
    this.lastOnsetAt = onset.timeSec;
    const r = this.follower.push(detection);
    return { timeMs: detection.timeMs, currentEventId: r.currentEventId, matched: r.matched };
  }
}
