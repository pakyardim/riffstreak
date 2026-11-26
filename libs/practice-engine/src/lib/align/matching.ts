import {
  type DetectedOnset,
  type ExpectedEvent,
  type LiveStats,
  type MatchOptions,
  type NoteResult,
  type NoteVerdict,
  SALIENCE_MIN_MIDI,
  type TimingGrade,
} from '../types';
import { compareResultsByPlayback, evaluatePitch, roundedMidiOrNull } from './internal';

/** Salience a peak needs before we report it as a "played" pitch when nothing else is known. */
const PLAYED_PEAK_MIN_SALIENCE = 0.5;

export type PitchVerdict = Exclude<NoteVerdict, 'missed'>;

export interface PitchCheckResult {
  /** Expected notes found in the detection (pitched notes only when the event has any). */
  matched: number;
  /** Expected notes judged: the pitched notes, or every note of a fully percussive event. */
  total: number;
  /** Pitches we believe were played (rounded MIDI, ascending). */
  playedMidi: number[];
  verdict: PitchVerdict;
  /**
   * Weighted share of the expected chord that was found (0..1): distinctive tones only, root and
   * third weigh more than the fifth, unexpected notes count against it. Used to rank candidates.
   */
  ratio?: number;
}

/**
 * Score-informed pitch check of one detection against one expected event.
 *
 * - Single notes: the monophonic estimate decides (within `pitchToleranceSemitones`); octave
 *   errors of the estimate are accepted only when the expected pitch dominates the salience.
 *   Without an estimate the expected pitch must be the dominant salience peak (not a harmonic of a
 *   stronger lower peak). Wrong notes a semitone, whole step, fourth, fifth or octave away fail.
 * - Chords: the salience is explained with the expected notes (template fit); distinctive tones
 *   must be present, a semitone / whole-step neighbour must not explain a tone better, and
 *   unexpected notes count against the chord. Weighted credit >= `chordMinRatio` → 'hit', some
 *   credit → 'partial-chord'. A single root never satisfies a chord, nor does the wrong third.
 * - Dead notes are ignored next to pitched notes; dead/percussive events and `ignorePitch` → 'hit'.
 *
 * See pitch-presence.ts for the details and the calibration.
 */
export function checkPitch(
  event: ExpectedEvent,
  onset: DetectedOnset,
  opts: MatchOptions
): PitchCheckResult {
  const e = evaluatePitch(event.notes, event.isPercussive, onset, opts);
  return {
    matched: e.matched,
    total: e.total,
    playedMidi: heardPitches(onset, e.matchedMidi, Math.max(1, e.total), e.extraMidi),
    verdict: e.verdict,
    ratio: e.ratio,
  };
}

/** Timing grade of an offset in REAL ms (+ = late). */
export function gradeTiming(offsetRealMs: number, opts: MatchOptions): TimingGrade {
  const abs = Math.abs(offsetRealMs);
  if (abs <= opts.perfectWindowMs) return 'perfect';
  if (abs <= opts.goodWindowMs) return 'good';
  return offsetRealMs < 0 ? 'early' : 'late';
}

/**
 * Live HUD statistics.
 * - accuracy: (hits + 0.5 * partial chords) / judged * 100
 * - streaks run over results in playback order (pass, then event); only hits extend a streak
 * - lastOffsetMs: offset of the most recently judged result that has one
 * - meanAbsOffsetMs: over hits
 */
export function computeLiveStats(results: readonly NoteResult[]): LiveStats {
  const judged = results.length;
  if (judged === 0) {
    return {
      judged: 0,
      hits: 0,
      accuracyPct: 0,
      streak: 0,
      bestStreak: 0,
      lastOffsetMs: null,
      meanAbsOffsetMs: null,
    };
  }
  let hits = 0;
  let partial = 0;
  let absSum = 0;
  let absCount = 0;
  let lastOffsetMs: number | null = null;
  for (const r of results) {
    if (r.verdict === 'hit') {
      hits++;
      if (r.timingOffsetMs !== null) {
        absSum += Math.abs(r.timingOffsetMs);
        absCount++;
      }
    } else if (r.verdict === 'partial-chord') {
      partial++;
    }
    if (r.timingOffsetMs !== null) lastOffsetMs = r.timingOffsetMs;
  }
  const ordered = [...results].sort(compareResultsByPlayback);
  let streak = 0;
  let bestStreak = 0;
  for (const r of ordered) {
    if (r.verdict === 'hit') {
      streak++;
      if (streak > bestStreak) bestStreak = streak;
    } else {
      streak = 0;
    }
  }
  return {
    judged,
    hits,
    accuracyPct: ((hits + 0.5 * partial) / judged) * 100,
    streak,
    bestStreak,
    lastOffsetMs,
    meanAbsOffsetMs: absCount > 0 ? absSum / absCount : null,
  };
}

/**
 * What we believe was played: the expected notes that were found, unexpected notes found in a
 * chord, plus the monophonic estimate when it is not explained by them (octave errors included).
 * Falls back to the strongest salience peaks when nothing else is known.
 */
function heardPitches(
  onset: DetectedOnset,
  matchedMidi: number[],
  maxPeaks: number,
  extraMidi: number[] = []
): number[] {
  const out = new Set<number>([...matchedMidi, ...extraMidi]);
  const estimate = onset.pitchMidi;
  const rounded = roundedMidiOrNull(estimate);
  if (estimate !== null && rounded !== null) {
    const explained = matchedMidi.some(
      (m) => Math.abs(estimate - m) <= 0.5 || (rounded - m) % 12 === 0
    );
    if (!explained) out.add(rounded);
  }
  if (out.size === 0) {
    const peaks: Array<{ midi: number; value: number }> = [];
    const s = onset.salience;
    for (let i = 0; i < s.length; i++) {
      const v = s[i];
      if (!(v >= PLAYED_PEAK_MIN_SALIENCE)) continue;
      const left = i > 0 ? s[i - 1] : 0;
      const right = i < s.length - 1 ? s[i + 1] : 0;
      if (v >= left && v >= right) peaks.push({ midi: SALIENCE_MIN_MIDI + i, value: v });
    }
    peaks.sort((a, b) => b.value - a.value || a.midi - b.midi);
    for (const p of peaks.slice(0, maxPeaks)) out.add(p.midi);
  }
  return [...out].sort((a, b) => a - b);
}
