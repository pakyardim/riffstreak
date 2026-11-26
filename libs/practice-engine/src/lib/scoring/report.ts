import {
  type BarStat,
  type NoteResult,
  type ReferenceTrack,
  type ReportContext,
  type SessionReport,
  type TickRange,
  type TimingTendency,
} from '../types';
import { compareResultsByPlayback, mean, populationStd } from '../align/internal';
import { buildSuggestions } from './suggestions';

/** Mean signed offset beyond ±20 ms is reported as an early / late tendency. */
const TENDENCY_THRESHOLD_MS = 20;
const MAX_WORST_BARS = 3;
const MIN_NOTES_FOR_WORST_BAR = 2;

interface BarAccumulator {
  barIndex: number;
  notes: number;
  hits: number;
  partial: number;
  wrongPitch: number;
  missed: number;
  offsets: number[];
  /** Hits outside the good window. */
  offTiming: number;
}

/**
 * End-of-session report. All passes count; bars are merged by score bar index (repeats and loop
 * passes add up). Timing statistics use hits only:
 * - accuracyPct = (hits + 0.5 · partial) / total · 100
 * - pitchAccuracyPct = (hits + 0.5 · partial) / played (non-missed) · 100
 * - timingAccuracyPct = hits with |offset| <= goodWindowMs / hits · 100
 * - earlyPct / latePct = hits beyond the good window on either side / hits · 100
 * - bestStreak counts consecutive hits in playback order (partial chords break it)
 */
export function buildReport(
  ref: ReferenceTrack,
  results: NoteResult[],
  ctx: ReportContext
): SessionReport {
  const good = ctx.options.goodWindowMs;
  const sorted = [...results].sort(compareResultsByPlayback);

  let hits = 0;
  let partial = 0;
  let wrongPitch = 0;
  let missed = 0;
  const hitOffsets: number[] = [];
  for (const r of sorted) {
    switch (r.verdict) {
      case 'hit':
        hits++;
        if (r.timingOffsetMs !== null && Number.isFinite(r.timingOffsetMs)) {
          hitOffsets.push(r.timingOffsetMs);
        }
        break;
      case 'partial-chord':
        partial++;
        break;
      case 'wrong-pitch':
        wrongPitch++;
        break;
      default:
        missed++;
    }
  }
  const total = sorted.length;
  const played = total - missed;
  const credited = hits + 0.5 * partial;

  let onTime = 0;
  let early = 0;
  let late = 0;
  for (const o of hitOffsets) {
    if (o < -good) early++;
    else if (o > good) late++;
    else onTime++;
  }
  const timed = hitOffsets.length;

  let streak = 0;
  let bestStreak = 0;
  for (const r of sorted) {
    if (r.verdict === 'hit') {
      streak++;
      if (streak > bestStreak) bestStreak = streak;
    } else {
      streak = 0;
    }
  }

  const { bars, offTimingByBar } = buildBarStats(ref, sorted, good);
  const worstBars = pickWorstBars(bars, offTimingByBar);

  const base: Omit<SessionReport, 'suggestions'> = {
    version: 1,
    mode: ctx.mode,
    trackIndex: ctx.trackIndex,
    speed: ctx.speed,
    barRange: ctx.range ? tickRangeToScoreBars(ref, ctx.range) : null,
    startedAt: ctx.startedAt,
    durationMs: ctx.durationMs,
    passes: ctx.passes,
    totalNotes: total,
    hits,
    partialChords: partial,
    wrongPitch,
    missed,
    extras: ctx.extras.length,
    accuracyPct: total > 0 ? (credited / total) * 100 : 0,
    pitchAccuracyPct: played > 0 ? (credited / played) * 100 : 0,
    timingAccuracyPct: timed > 0 ? (onTime / timed) * 100 : 0,
    meanOffsetMs: timed > 0 ? mean(hitOffsets) : null,
    meanAbsOffsetMs: timed > 0 ? mean(hitOffsets.map((o) => Math.abs(o))) : null,
    stdOffsetMs: timed > 0 ? populationStd(hitOffsets) : null,
    earlyPct: timed > 0 ? (early / timed) * 100 : 0,
    latePct: timed > 0 ? (late / timed) * 100 : 0,
    bestStreak,
    tempoRatio: ctx.tempoRatio ?? null,
    bars,
    worstBars,
    results: sorted,
  };
  return { ...base, suggestions: buildSuggestions(base, ref) };
}

/** Timing tendency of a mean signed offset (null when there is none). */
export function timingTendencyOf(meanOffsetMs: number | null): TimingTendency | null {
  if (meanOffsetMs === null || !Number.isFinite(meanOffsetMs)) return null;
  if (meanOffsetMs < -TENDENCY_THRESHOLD_MS) return 'early';
  if (meanOffsetMs > TENDENCY_THRESHOLD_MS) return 'late';
  return 'steady';
}

function buildBarStats(
  ref: ReferenceTrack,
  sorted: NoteResult[],
  goodWindowMs: number
): { bars: BarStat[]; offTimingByBar: Map<number, number> } {
  const acc = new Map<number, BarAccumulator>();
  for (const r of sorted) {
    let a = acc.get(r.barIndex);
    if (!a) {
      a = {
        barIndex: r.barIndex,
        notes: 0,
        hits: 0,
        partial: 0,
        wrongPitch: 0,
        missed: 0,
        offsets: [],
        offTiming: 0,
      };
      acc.set(r.barIndex, a);
    }
    a.notes++;
    if (r.verdict === 'hit') {
      a.hits++;
      if (r.timingOffsetMs !== null && Number.isFinite(r.timingOffsetMs)) {
        a.offsets.push(r.timingOffsetMs);
        if (Math.abs(r.timingOffsetMs) > goodWindowMs) a.offTiming++;
      }
    } else if (r.verdict === 'partial-chord') a.partial++;
    else if (r.verdict === 'wrong-pitch') a.wrongPitch++;
    else a.missed++;
  }

  const barNumbers = new Map<number, number>();
  for (const bar of ref.bars) {
    if (!barNumbers.has(bar.barIndex)) barNumbers.set(bar.barIndex, bar.barNumber);
  }

  const bars: BarStat[] = [];
  const offTimingByBar = new Map<number, number>();
  for (const a of [...acc.values()].sort((x, y) => x.barIndex - y.barIndex)) {
    const meanOffsetMs = a.offsets.length > 0 ? mean(a.offsets) : null;
    bars.push({
      barIndex: a.barIndex,
      barNumber: barNumbers.get(a.barIndex) ?? a.barIndex + 1,
      notes: a.notes,
      hits: a.hits,
      partial: a.partial,
      wrongPitch: a.wrongPitch,
      missed: a.missed,
      accuracyPct: a.notes > 0 ? ((a.hits + 0.5 * a.partial) / a.notes) * 100 : 0,
      meanOffsetMs,
      meanAbsOffsetMs: a.offsets.length > 0 ? mean(a.offsets.map((o) => Math.abs(o))) : null,
      tendency: timingTendencyOf(meanOffsetMs),
    });
    offTimingByBar.set(a.barIndex, a.offTiming);
  }
  return { bars, offTimingByBar };
}

/**
 * Up to 3 weakest bars with at least 2 notes, worst first (accuracy, then share of off-beat hits,
 * then mean absolute offset). Bars with nothing wrong are not listed.
 */
function pickWorstBars(bars: BarStat[], offTimingByBar: Map<number, number>): BarStat[] {
  const offShare = (b: BarStat): number => (offTimingByBar.get(b.barIndex) ?? 0) / b.notes;
  return bars
    .filter(
      (b) =>
        b.notes >= MIN_NOTES_FOR_WORST_BAR &&
        (b.accuracyPct < 100 - 1e-9 || (offTimingByBar.get(b.barIndex) ?? 0) > 0)
    )
    .sort(
      (x, y) =>
        x.accuracyPct - y.accuracyPct ||
        offShare(y) - offShare(x) ||
        (y.meanAbsOffsetMs ?? -1) - (x.meanAbsOffsetMs ?? -1) ||
        x.barIndex - y.barIndex
    )
    .slice(0, MAX_WORST_BARS);
}

/** Inclusive score bar index range covered by a playback tick range (null if it covers none). */
function tickRangeToScoreBars(ref: ReferenceTrack, range: TickRange): [number, number] | null {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const bar of ref.bars) {
    if (bar.startTick < range.endTick && bar.endTick > range.startTick) {
      first = Math.min(first, bar.barIndex);
      last = Math.max(last, bar.barIndex);
    }
  }
  return Number.isFinite(first) && Number.isFinite(last) ? [first, last] : null;
}
