import {
  DEFAULT_MATCH_OPTIONS,
  type DetectedOnset,
  type ExpectedEvent,
  type MatchOptions,
  type ReferenceTrack,
  type TickRange,
} from '../types';
import { checkPitch } from './matching';
import { clamp, eventInRange, resolveMatchOptions } from './internal';

/** How many upcoming events are searched for a pitch-compatible match. */
const LOOKAHEAD = 6;
/** Search radius after several detections in a row matched nothing (the player jumped ahead). */
const RECOVERY_LOOKAHEAD = 16;
const RECOVERY_AFTER_MISSES = 4;
/** Cost of skipping one expected event. */
const SKIP_COST = 1;
const PARTIAL_CHORD_COST = 0.5;
const PITCH_CHANGE_ON_PICKED_COST = 0.3;
/** Timing costs are capped so a pitch match is never rejected for timing alone. */
const MAX_TIMING_COST = 2;
/** Base cost of treating a detection as a re-trigger of the event just matched. */
const STAY_COST = 0.5;
const MIN_TIMING_SCALE_MS = 120;
const MIN_TEMPO_RATIO = 0.25;
const MAX_TEMPO_RATIO = 4;
const TEMPO_SMOOTHING = 0.3;

export interface ScoreFollowerUpdate {
  /** Event the cursor shows after this detection (null when the range has no events). */
  currentEventId: number | null;
  /** Whether this detection advanced the cursor to a (new) matched event. */
  matched: boolean;
}

/**
 * Free-mode live cursor. Follows the player through the expected events without a clock: each
 * detection is compared with the next few events (up to 6) and the cursor advances to the
 * nearest pitch-compatible one, so skipped notes are jumped over and extra / wrong notes leave the
 * cursor where it is. Once a tempo estimate exists, timing breaks ties between repeated pitches and
 * near-instant re-triggers of the note just played do not advance the cursor.
 *
 * Purely for display — scoring uses `alignOffline` on the whole take.
 */
export class ScoreFollower {
  private readonly events: ExpectedEvent[];
  private readonly opts: MatchOptions;
  private nextIndex = 0;
  private lastMatchedIndex = -1;
  private lastMatchTimeMs: number | null = null;
  /** Played ms per reference ms (2 = playing at half tempo). */
  private tempoRatio = 1;
  private tempoSamples = 0;
  private unmatchedInARow = 0;

  constructor(ref: ReferenceTrack, range: TickRange | null, options?: Partial<MatchOptions>) {
    this.events = ref.events
      .filter((e) => Number.isFinite(e.timeMs) && eventInRange(e, range))
      .sort((a, b) => a.timeMs - b.timeMs || a.id - b.id);
    this.opts = resolveMatchOptions(DEFAULT_MATCH_OPTIONS, options);
  }

  /** `timeMs` = real ms since the user pressed start. */
  push(d: { onset: DetectedOnset; timeMs: number }): ScoreFollowerUpdate {
    if (this.events.length === 0) return { currentEventId: null, matched: false };
    if (!Number.isFinite(d.timeMs)) return { currentEventId: this.position, matched: false };

    const lookahead =
      this.unmatchedInARow >= RECOVERY_AFTER_MISSES ? RECOVERY_LOOKAHEAD : LOOKAHEAD;
    const end = Math.min(this.events.length, this.nextIndex + lookahead);
    const last = this.lastMatchedIndex >= 0 ? this.events[this.lastMatchedIndex] : null;
    const timingScale = this.timingScaleMs();

    let bestIndex = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let k = this.nextIndex; k < end; k++) {
      const cost = this.matchCost(k, d, last, timingScale);
      if (cost < bestCost) {
        bestCost = cost;
        bestIndex = k;
      }
    }

    // A quick repeat of the note just played (double trigger, tremolo noise) keeps the cursor.
    if (bestIndex >= 0 && last && this.lastMatchTimeMs !== null) {
      const check = checkPitch(last, d.onset, this.opts);
      if (check.verdict !== 'wrong-pitch') {
        const since = Math.max(0, d.timeMs - this.lastMatchTimeMs);
        const stayCost = STAY_COST + Math.min(MAX_TIMING_COST, since / timingScale);
        if (stayCost < bestCost) bestIndex = -1;
      }
    }

    if (bestIndex < 0) {
      this.unmatchedInARow++;
      return { currentEventId: this.position, matched: false };
    }

    this.updateTempo(bestIndex, d.timeMs);
    this.lastMatchedIndex = bestIndex;
    this.nextIndex = bestIndex + 1;
    this.lastMatchTimeMs = d.timeMs;
    this.unmatchedInARow = 0;
    return { currentEventId: this.events[bestIndex].id, matched: true };
  }

  /** Event id the cursor should show: the last matched event, else the first event (-1 if none). */
  get position(): number {
    if (this.lastMatchedIndex >= 0) return this.events[this.lastMatchedIndex].id;
    return this.events.length > 0 ? this.events[0].id : -1;
  }

  /** Current estimate of played ms per reference ms (1 = reference tempo). */
  get playedPerReference(): number {
    return this.tempoRatio;
  }

  // -------------------------------------------------------------------------

  private matchCost(
    k: number,
    d: { onset: DetectedOnset; timeMs: number },
    last: ExpectedEvent | null,
    timingScale: number
  ): number {
    const e = this.events[k];
    const check = checkPitch(e, d.onset, this.opts);
    if (check.verdict === 'wrong-pitch') return Number.POSITIVE_INFINITY;
    let cost = (k - this.nextIndex) * SKIP_COST;
    if (check.verdict === 'partial-chord') cost += PARTIAL_CHORD_COST;
    if (d.onset.kind === 'pitch-change' && !e.isLegato) {
      if (check.verdict !== 'hit') return Number.POSITIVE_INFINITY;
      cost += PITCH_CHANGE_ON_PICKED_COST;
    }
    if (last && this.lastMatchTimeMs !== null && this.tempoSamples > 0) {
      const expected = this.lastMatchTimeMs + (e.timeMs - last.timeMs) * this.tempoRatio;
      cost += Math.min(MAX_TIMING_COST, Math.abs(d.timeMs - expected) / timingScale);
    }
    return cost;
  }

  /** Half the expected gap to the next event (real ms), at least 120 ms. */
  private timingScaleMs(): number {
    if (this.lastMatchedIndex < 0 || this.nextIndex >= this.events.length) {
      return MIN_TIMING_SCALE_MS;
    }
    const gapRef = this.events[this.nextIndex].timeMs - this.events[this.lastMatchedIndex].timeMs;
    return Math.max(MIN_TIMING_SCALE_MS, 0.5 * gapRef * this.tempoRatio);
  }

  private updateTempo(index: number, timeMs: number): void {
    if (this.lastMatchedIndex < 0 || this.lastMatchTimeMs === null) return;
    const refGap = this.events[index].timeMs - this.events[this.lastMatchedIndex].timeMs;
    const playedGap = timeMs - this.lastMatchTimeMs;
    if (refGap < 20 || playedGap <= 0) return;
    const instant = clamp(playedGap / refGap, MIN_TEMPO_RATIO, MAX_TEMPO_RATIO);
    this.tempoRatio =
      this.tempoSamples === 0
        ? instant
        : this.tempoRatio * (1 - TEMPO_SMOOTHING) + instant * TEMPO_SMOOTHING;
    this.tempoSamples++;
  }
}
