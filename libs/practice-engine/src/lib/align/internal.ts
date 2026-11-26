/**
 * Internal helpers shared by the align/ and scoring/ modules.
 *
 * NOT re-exported from the package index: names here are generic on purpose and would collide
 * with other modules' public exports.
 */
import {
  type ExpectedEvent,
  type MatchOptions,
  type NoteResult,
  type NoteVerdict,
  type OnsetKind,
  type TempoMap,
  type TickRange,
} from '../types';

const MIN_SPEED = 0.05;
const MAX_SPEED = 4;

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Rounds to the nearest multiple of `step` (and removes float noise like 0.7000000001). */
export function roundToStep(value: number, step: number): number {
  return Number((Math.round(value / step) * step).toFixed(6));
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/** Population standard deviation. NaN for an empty list. */
export function populationStd(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const m = mean(values);
  let acc = 0;
  for (const v of values) acc += (v - m) * (v - m);
  return Math.sqrt(acc / values.length);
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = Float64Array.from(values).sort();
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Theil–Sen slope estimate (median of pairwise slopes). Uses every pair for small inputs and
 * long-baseline pairs for large ones, so it stays O(n log n). Pairs closer than `minDx` on the
 * x axis are ignored. Returns null when no usable pair exists.
 */
export function theilSenSlope(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  minDx = 1e-9
): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  const slopes: number[] = [];
  const push = (i: number, j: number): void => {
    const dx = xs[j] - xs[i];
    if (Math.abs(dx) >= minDx) slopes.push((ys[j] - ys[i]) / dx);
  };
  if (n <= 300) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) push(i, j);
  } else {
    const strides = new Set([Math.floor(n / 2), Math.floor(n / 3), Math.floor((2 * n) / 3)]);
    for (const stride of strides) {
      if (stride < 1) continue;
      for (let i = 0; i + stride < n; i++) push(i, i + stride);
    }
  }
  if (slopes.length === 0) return null;
  return median(slopes);
}

/** First index whose key is >= value (array must be sorted ascending by key). */
export function lowerBound<T>(
  items: readonly T[],
  value: number,
  key: (item: T) => number
): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (key(items[mid]) < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index whose value is > `value` in an ascending numeric array. */
export function upperBoundNumeric(values: ArrayLike<number>, value: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index whose value is >= `value` in an ascending numeric array. */
export function lowerBoundNumeric(values: ArrayLike<number>, value: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ---------------------------------------------------------------------------
// Options / timeline
// ---------------------------------------------------------------------------

/** Merges a partial options patch (ignoring `undefined` values) and sanitises the result. */
export function resolveMatchOptions(
  base: MatchOptions,
  patch?: Partial<MatchOptions>
): MatchOptions {
  const merged: MatchOptions = { ...base };
  if (patch) {
    for (const key of Object.keys(patch) as Array<keyof MatchOptions>) {
      const value = patch[key];
      if (value !== undefined) (merged as unknown as Record<string, unknown>)[key] = value;
    }
  }
  const finiteOr = (v: number, fallback: number): number => (Number.isFinite(v) ? v : fallback);
  const fallbackSpeed = base.speed > 0 ? base.speed : 1;
  merged.speed =
    Number.isFinite(merged.speed) && merged.speed > 0
      ? clamp(merged.speed, MIN_SPEED, MAX_SPEED)
      : fallbackSpeed;
  merged.hitWindowMs = Math.max(0, finiteOr(merged.hitWindowMs, base.hitWindowMs));
  merged.perfectWindowMs = Math.max(0, finiteOr(merged.perfectWindowMs, base.perfectWindowMs));
  merged.goodWindowMs = Math.max(0, finiteOr(merged.goodWindowMs, base.goodWindowMs));
  merged.pitchToleranceSemitones = Math.max(
    0,
    finiteOr(merged.pitchToleranceSemitones, base.pitchToleranceSemitones)
  );
  merged.chordMinRatio = clamp(finiteOr(merged.chordMinRatio, base.chordMinRatio), 0, 1);
  merged.ignorePitch = Boolean(merged.ignorePitch);
  return merged;
}

/** Song ms at an absolute playback tick (piecewise-constant tempo). */
export function tickToSongMs(map: TempoMap, tick: number): number {
  const ppq = map.ppq > 0 ? map.ppq : 960;
  const points = map.points;
  if (points.length === 0) return (tick / ppq) * 500;
  let idx = 0;
  let lo = 0;
  let hi = points.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].tick <= tick) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const p = points[idx];
  const bpm = p.bpm > 0 ? p.bpm : 120;
  return p.ms + ((tick - p.tick) * 60000) / (bpm * ppq);
}

export function eventInRange(event: ExpectedEvent, range: TickRange | null): boolean {
  return range === null || (event.tick >= range.startTick && event.tick < range.endTick);
}

export function compareResultsByPlayback(a: NoteResult, b: NoteResult): number {
  return a.pass - b.pass || a.eventId - b.eventId;
}

// ---------------------------------------------------------------------------
// Pitch presence (score-informed): see pitch-presence.ts
// ---------------------------------------------------------------------------

export { evaluatePitch, salienceAt, type PitchEvaluation } from './pitch-presence';

/** Lower is better: hit < partial-chord < wrong-pitch. */
export function verdictRank(verdict: NoteVerdict): number {
  switch (verdict) {
    case 'hit':
      return 0;
    case 'partial-chord':
      return 1;
    case 'wrong-pitch':
      return 2;
    default:
      return 3;
  }
}

// ---------------------------------------------------------------------------
// Bend / vibrato releases (shared by the realtime matcher and the offline aligner)
// ---------------------------------------------------------------------------

/** One earlier detection, as seen by `isGlideReturn`. */
export interface GlideStep {
  kind: OnsetKind;
  pitchMidi: number | null;
  strength: number;
  /** Real ms (any common origin). */
  timeMs: number;
  /** Matched (or held as a candidate) for an event, whatever the verdict. */
  assigned: boolean;
}

/** A glide (bend up and back, vibrato) is looked for this far back from the release. */
const GLIDE_MAX_MS = 2500;
/** Detections during a glide stay within this many semitones of the ringing note. */
const GLIDE_RANGE_SEMITONES = 3;
/**
 * An attack during a glide is an artefact (distortion turns the bend arrival into a weak "attack",
 * often off the semitone grid or without a pitch) when it is this much weaker than the pick.
 */
const GLIDE_ATTACK_MAX_STRENGTH_SHARE = 0.5;
/** A release reported as an "attack" (high gain) must be far weaker than the pick. */
const RELEASE_ATTACK_MAX_STRENGTH_SHARE = 0.25;

/**
 * Whether `current` brings the string back to the pitch of the note that is still ringing (bend /
 * vibrato release), i.e. it is not a new note. `current` is normally a pitch change; with high
 * gain the release can be reported as a very weak attack, which counts too.
 *
 * Walks back from the latest earlier detection: pitch changes and weak attacks within the glide
 * range that matched no event are glide steps; the first attack at the pitch of `current` is the
 * picked note (the anchor). It is a release when at least one glide step lies between the anchor
 * and `current`. A detection that was matched to an event (any verdict) ends the glide: the
 * player played a note there, so a return to the old pitch is a new note (e.g. a swallowed pick).
 * Realtime and offline use this same rule so both modes agree.
 */
export function isGlideReturn(
  previous: readonly GlideStep[],
  current: { kind: OnsetKind; pitchMidi: number | null; strength: number; timeMs: number },
  tol: number
): boolean {
  const pitch = current.pitchMidi;
  if (pitch === null || !Number.isFinite(pitch)) return false;
  let steps = 0;
  let strongestGlideAttack = 0;
  for (let k = previous.length - 1; k >= 0; k--) {
    const p = previous[k];
    if (current.timeMs - p.timeMs > GLIDE_MAX_MS) return false;
    const pp = p.pitchMidi !== null && Number.isFinite(p.pitchMidi) ? p.pitchMidi : null;
    if (p.kind !== 'pitch-change' && pp !== null && Math.abs(pp - pitch) <= tol) {
      // The anchor: the picked note the glide started from.
      if (steps === 0 || strongestGlideAttack > GLIDE_ATTACK_MAX_STRENGTH_SHARE * p.strength) {
        return false;
      }
      return (
        current.kind === 'pitch-change' ||
        current.strength <= RELEASE_ATTACK_MAX_STRENGTH_SHARE * p.strength
      );
    }
    if (p.assigned) return false;
    if (pp !== null && Math.abs(pp - pitch) > GLIDE_RANGE_SEMITONES) return false;
    if (p.kind !== 'pitch-change')
      strongestGlideAttack = Math.max(strongestGlideAttack, p.strength);
    steps++;
  }
  return false;
}

export function roundedMidiOrNull(pitch: number | null): number | null {
  return pitch !== null && Number.isFinite(pitch) ? Math.round(pitch) : null;
}
