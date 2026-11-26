import type {
  NoteResult,
  ReferenceTrack,
  SessionReport,
  TickRange,
} from '@riffstreak/practice-engine';

/**
 * Pure helpers for one practice take that encode alphaTab 1.9 player behaviour
 * (verified in node_modules/@coderline/alphatab/dist/alphaTab.core.mjs).
 */

// ---------------------------------------------------------------------------
// Start position
// ---------------------------------------------------------------------------

/**
 * alphaTab reports every player position one tick late: `currentTimePositionToTickPosition`
 * returns `lastTempoChange.ticks + ticks + 1`. A seek to tick T (click-to-seek, `tickPosition = T`,
 * the `tickPosition = 0` after loading the MIDI) comes back as T + 1. Positions this close above
 * a note or bar start are snapped back onto it.
 */
export const ALPHATAB_TICK_SLOP = 2;

/** Index of the last item whose key is <= `value` in an array sorted by key, or -1. */
function lastAtOrBefore<T>(items: readonly T[], value: number, key: (item: T) => number): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (key(items[mid]) <= value) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Undo alphaTab's +1 on a reported player tick: snap onto the reference event or bar start the
 * position was seeked to. Positions at the very start (<= 1) are the song start.
 */
export function snapReportedTick(
  tick: number,
  ref: Pick<ReferenceTrack, 'events' | 'bars'>
): number {
  if (!Number.isFinite(tick) || tick <= 1) {
    return 0;
  }
  let snapped = -1;
  const e = lastAtOrBefore(ref.events, tick, (ev) => ev.tick);
  if (e >= 0 && tick - ref.events[e].tick <= ALPHATAB_TICK_SLOP) {
    snapped = ref.events[e].tick;
  }
  const b = lastAtOrBefore(ref.bars, tick, (bar) => bar.startTick);
  if (b >= 0 && tick - ref.bars[b].startTick <= ALPHATAB_TICK_SLOP) {
    snapped = Math.max(snapped, ref.bars[b].startTick);
  }
  if (snapped >= 0) {
    return snapped;
  }
  // Not on a note: alphaTab's position is still one tick past where the player is.
  return Math.max(0, Math.floor(tick) - 1);
}

/**
 * Where a take starts: the section start, otherwise where the user put the cursor
 * (`reportedTick` = `api.tickPosition`), unless the cursor sits past the last note.
 */
export function resolveStartTick(
  reportedTick: number,
  ref: Pick<ReferenceTrack, 'events' | 'bars'>,
  range: TickRange | null
): number {
  if (range) {
    return range.startTick;
  }
  const tick = snapReportedTick(reportedTick, ref);
  const lastEvent = ref.events[ref.events.length - 1];
  if (lastEvent && tick > lastEvent.tick) {
    return 0;
  }
  return tick;
}

// ---------------------------------------------------------------------------
// Count-in / start timeout
// ---------------------------------------------------------------------------

/** Slack on top of the count-in for audio start-up and buffering (s). */
export const START_TIMEOUT_SLACK_SEC = 6;

function bpmAt(ref: Pick<ReferenceTrack, 'tempoMap'>, tick: number): number | null {
  const points = ref.tempoMap.points;
  const i = lastAtOrBefore(points, tick, (p) => p.tick);
  const bpm = i >= 0 ? points[i].bpm : points[0]?.bpm;
  return bpm != null && bpm > 0 ? bpm : null;
}

/**
 * Upper bound of alphaTab's count-in (ms at speed 1) for a take starting at `startTick`.
 *
 * `generateCountInMidi` lines the count-in up with the start beat: `clickCount = numerator +
 * nextClick.counter`, i.e. up to `2 * numerator - 1` clicks, each one denominator unit long
 * (`division * 4 / denominator` ticks, a half note in 2/2), at the tempo at the start position
 * (the song's first tempo and time signature when the sequencer is at its first event).
 */
export function countInUpperBoundMs(
  ref: Pick<ReferenceTrack, 'bars' | 'tempoMap'>,
  startTick: number
): number {
  const bars = ref.bars;
  if (bars.length === 0) {
    return 0;
  }
  const at = bars.find((b) => b.startTick <= startTick && startTick < b.endTick) ?? bars[0];
  const boundFor = (bar: (typeof bars)[number], tick: number): number => {
    const numerator = Math.max(1, bar.timeSignature[0] || 4);
    const denominator = Math.max(1, bar.timeSignature[1] || 4);
    const candidates = [bar.bpm, bpmAt(ref, tick)].filter(
      (v): v is number => v != null && Number.isFinite(v) && v > 0
    );
    const bpm = candidates.length > 0 ? Math.min(...candidates) : 120;
    const clicks = 2 * numerator - 1;
    return clicks * (4 / denominator) * (60000 / bpm);
  };
  return Math.max(boundFor(at, startTick), boundFor(bars[0], bars[0].startTick));
}

/** Give up on "play() until the song starts" after this long (count-in included, s). */
export function startTimeoutSec(
  ref: Pick<ReferenceTrack, 'bars' | 'tempoMap'>,
  startTick: number,
  speed: number
): number {
  return (
    countInUpperBoundMs(ref, startTick) / 1000 / Math.max(0.1, speed) + START_TIMEOUT_SLACK_SEC
  );
}

/** Minimal view of `AlphaTabApi` needed to recover from a count-in that was stopped. */
export interface CountInPlayer {
  countInVolume: number;
  playbackRange: TickRange | null;
  loadMidiForScore(): void;
}

/**
 * alphaTab's `stop()` does not leave the count-in: only finishing it (or loading a MIDI file)
 * switches the sequencer back to the main song. Seeks done while it is still "counting in" only
 * move the main clock without advancing its event index, so the next play() dispatches every note
 * from the song start up to the start point at once, and the next count-in uses the song's first
 * tempo / time signature. Call after `api.stop()` when a take was stopped during its count-in.
 *
 * Reloading the MIDI resets the sequencer. The synth's playback range lives in the reloaded
 * sequencer state, so it is set again (the api only caches it, so the hook would not re-apply it).
 * Returns true when the player was reset.
 */
export function resetPlayerAfterAbortedCountIn(player: CountInPlayer): boolean {
  if (!(player.countInVolume > 0)) {
    return false;
  }
  const range = player.playbackRange;
  player.loadMidiForScore();
  if (range) {
    player.playbackRange = { startTick: range.startTick, endTick: range.endTick };
  }
  return true;
}

// ---------------------------------------------------------------------------
// Saving attempts
// ---------------------------------------------------------------------------

/**
 * Per-note results kept in a saved report. One result is ~270 bytes of JSON, so this keeps a
 * POST around 1 MB even for hour-long loop sessions (api-hub's JSON body limit is 25 MB).
 */
export const MAX_SAVED_RESULTS = 4000;

/**
 * The report as saved: totals, bar stats and suggestions untouched (they were computed from every
 * result), per-note results capped to the latest `maxResults` (latest loop passes win).
 */
export function compactReportForSave(
  report: SessionReport,
  maxResults: number = MAX_SAVED_RESULTS
): SessionReport {
  const limit = Math.max(0, Math.floor(maxResults));
  if (report.results.length <= limit) {
    return report;
  }
  return { ...report, results: limit > 0 ? report.results.slice(-limit) : [] };
}

/**
 * A stopped take shorter than this (from the first note of the song), or with fewer judged
 * notes, is a false start: it gets no report and is never saved.
 */
export const MIN_REPORT_DURATION_MS = 8000;
export const MIN_REPORT_NOTES = 4;

/** The stopped take was too short to be worth a report (see `MIN_REPORT_DURATION_MS`). */
export function isFalseStart(durationMs: number, judgedNotes: number): boolean {
  return durationMs < MIN_REPORT_DURATION_MS || judgedNotes < MIN_REPORT_NOTES;
}

/**
 * A stopped take: the player usually stops playing a moment before pressing Stop, and the notes
 * the cursor passed in between were judged "missed". Drops the trailing run of missed notes after
 * the last note that was played (in playback order: pass, then event), so stopping late does not
 * cost accuracy. Nothing played at all returns [] (the take gets no report).
 */
export function trimTrailingMisses(results: readonly NoteResult[]): {
  results: NoteResult[];
  dropped: number;
} {
  const ordered = [...results].sort((a, b) => a.pass - b.pass || a.eventId - b.eventId);
  let last = ordered.length - 1;
  while (last >= 0 && ordered[last].verdict === 'missed') {
    last--;
  }
  const kept = ordered.slice(0, last + 1);
  return { results: kept, dropped: ordered.length - kept.length };
}
