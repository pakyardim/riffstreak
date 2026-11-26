import {
  type ExpectedEvent,
  type NoteResult,
  type ReferenceTrack,
  type SessionReport,
  type Suggestion,
} from '../types';
import {
  clamp,
  compareResultsByPlayback,
  mean,
  roundToStep,
  theilSenSlope,
} from '../align/internal';

type ReportInput = Omit<SessionReport, 'suggestions'>;

const MAX_SUGGESTIONS = 5;
const MAX_LOOP_BARS = 4;
const MIN_SPEED = 0.25;
const MAX_SPEED = 1.5;
const SPEED_STEP = 0.05;

// Latency: consistently offset everywhere by a similar amount.
const LATENCY_MIN_HITS = 8;
const LATENCY_MIN_OFFSET_MS = 60;
const LATENCY_MIN_STD_LIMIT_MS = 25;
const LATENCY_STD_SHARE = 0.3;
const LATENCY_SAME_SIDE_SHARE = 0.9;
// Loop section.
const LOOP_MIN_ERRORS = 2;
const LOOP_MIN_ERROR_RATE = 0.2;
/** The loop window's error rate must exceed the overall rate by this factor. */
const LOOP_MIN_CONCENTRATION = 1.2;
// Global accuracy.
const SLOW_DOWN_BELOW_PCT = 70;
const MASTERY_PCT = 95;
const MASTERY_MIN_TIMING_PCT = 75;
// Pitch / chords / legato.
const PITCH_MIN_PLAYED = 4;
const PITCH_WRONG_SHARE = 0.15;
const CHORD_MIN_PLAYED = 3;
const CHORD_BAD_SHARE = 0.2;
const CHORD_MIN_BAD = 3;
const LEGATO_MIN_NOTES = 3;
const LEGATO_MISSED_SHARE = 0.3;
// Timing.
const TENDENCY_MIN_HITS = 4;
const TENDENCY_THRESHOLD_MS = 20;
const TENDENCY_GLOBAL_SAME_SIDE = 0.65;
const SECTION_MIN_OFFSET_MS = 25;
const SECTION_MIN_HITS = 4;
/** A section's mean offset must exceed this many standard errors of the overall spread. */
const SECTION_SIGNIFICANCE = 2.5;
/** Gradual drift: the middle third must sit between the first and last third (as a share). */
const DRIFT_MIDDLE_MIN_SHARE = 0.25;
const DRIFT_MIDDLE_MAX_SHARE = 0.75;
const INCONSISTENT_MIN_HITS = 8;
const INCONSISTENT_STD_MS = 45;
const DRIFT_MIN_HITS = 12;
const DRIFT_MIN_MS = 60;
const DRIFT_MIN_CORRELATION = 0.6;
const FREE_DRIFT_MIN_HITS = 18;
const FREE_DRIFT_MIN_CHANGE = 0.08;

const PRIORITY = {
  calibrate: 100,
  loop: 90,
  slowDown: 80,
  chords: 72,
  pitch: 70,
  legato: 66,
  timing: 60,
  timingStrong: 68,
  drift: 56,
  inconsistent: 50,
  fallbackLoop: 45,
  speedUp: 40,
  greatJob: 30,
} as const;

interface Ranked {
  priority: number;
  suggestion: Suggestion;
}

interface BarErrors {
  barIndex: number;
  notes: number;
  hits: number;
  partial: number;
  wrong: number;
  missed: number;
  /** Hits graded early / late. */
  offTiming: number;
}

interface Analysis {
  report: ReportInput;
  ordered: NoteResult[];
  /** Hits with a timing offset, in playback order. */
  hits: NoteResult[];
  offsets: number[];
  bars: BarErrors[];
  eventById: Map<number, ExpectedEvent>;
  barNumbers: Map<number, number>;
  /** Speed the user effectively played at (free mode: measured tempo ratio). */
  effectiveSpeed: number;
  latencySuspected: boolean;
}

/**
 * Rule-based practice suggestions (English, concrete numbers), most important first, at most 5.
 * Bar ranges are inclusive score bar indexes; text shows 1-based bar numbers.
 */
export function buildSuggestions(report: ReportInput, ref: ReferenceTrack): Suggestion[] {
  if (report.totalNotes === 0) return [];
  const analysis = analyse(report, ref);
  const ranked: Ranked[] = [];
  const add = (r: Ranked | null): void => {
    if (r) ranked.push(r);
  };

  const latency = latencyRule(analysis);
  if (latency) {
    analysis.latencySuspected = true;
    ranked.push(latency);
  }
  const loop = loopRule(analysis);
  add(loop?.ranked ?? null);
  add(slowDownRule(analysis, loop?.errorShare ?? 0));
  add(chordRule(analysis));
  add(pitchRule(analysis));
  add(legatoRule(analysis));
  add(timingTendencyRule(analysis));
  add(driftRule(analysis));
  add(inconsistencyRule(analysis));
  add(masteryRule(analysis));
  if (ranked.length === 0) add(fallbackRule(analysis));

  return ranked
    .sort((a, b) => b.priority - a.priority)
    .slice(0, MAX_SUGGESTIONS)
    .map((r) => r.suggestion);
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

function analyse(report: ReportInput, ref: ReferenceTrack): Analysis {
  const ordered = [...report.results].sort(compareResultsByPlayback);
  const hits = ordered.filter(
    (r) => r.verdict === 'hit' && r.timingOffsetMs !== null && Number.isFinite(r.timingOffsetMs)
  );
  const byBar = new Map<number, BarErrors>();
  for (const r of ordered) {
    let b = byBar.get(r.barIndex);
    if (!b) {
      b = {
        barIndex: r.barIndex,
        notes: 0,
        hits: 0,
        partial: 0,
        wrong: 0,
        missed: 0,
        offTiming: 0,
      };
      byBar.set(r.barIndex, b);
    }
    b.notes++;
    if (r.verdict === 'hit') {
      b.hits++;
      if (r.timingGrade === 'early' || r.timingGrade === 'late') b.offTiming++;
    } else if (r.verdict === 'partial-chord') b.partial++;
    else if (r.verdict === 'wrong-pitch') b.wrong++;
    else b.missed++;
  }
  const barNumbers = new Map<number, number>();
  for (const bar of report.bars) barNumbers.set(bar.barIndex, bar.barNumber);
  for (const bar of ref.bars) {
    if (!barNumbers.has(bar.barIndex)) barNumbers.set(bar.barIndex, bar.barNumber);
  }
  const eventById = new Map<number, ExpectedEvent>();
  for (const e of ref.events) eventById.set(e.id, e);

  const measured =
    report.mode === 'free' && report.tempoRatio !== null && Number.isFinite(report.tempoRatio)
      ? report.tempoRatio
      : report.speed;
  return {
    report,
    ordered,
    hits,
    offsets: hits.map((r) => r.timingOffsetMs as number),
    bars: [...byBar.values()].sort((a, b) => a.barIndex - b.barIndex),
    eventById,
    barNumbers,
    effectiveSpeed: clamp(measured, MIN_SPEED, MAX_SPEED),
    latencySuspected: false,
  };
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

function latencyRule(a: Analysis): Ranked | null {
  const r = a.report;
  if (r.mode !== 'realtime') return null;
  const n = a.offsets.length;
  if (n >= LATENCY_MIN_HITS && r.meanOffsetMs !== null && r.stdOffsetMs !== null) {
    const m = r.meanOffsetMs;
    const s = r.stdOffsetMs;
    const sameSide = a.offsets.filter((o) => Math.sign(o) === Math.sign(m)).length / n;
    const stdLimit = Math.max(LATENCY_MIN_STD_LIMIT_MS, LATENCY_STD_SHARE * Math.abs(m));
    if (
      Math.abs(m) > LATENCY_MIN_OFFSET_MS &&
      s <= stdLimit &&
      sameSide >= LATENCY_SAME_SIDE_SHARE
    ) {
      const side = m > 0 ? 'late' : 'early';
      return {
        priority: PRIORITY.calibrate,
        suggestion: {
          kind: 'calibrate',
          severity: 'warn',
          title: 'Calibrate your audio latency',
          detail:
            `${pct(sameSide * 100)} of your notes were detected about ${ms(m)} ${side} with a ` +
            `spread of only ±${ms(s)}. A constant offset like this is almost always audio ` +
            `latency, not your playing — run the latency calibration in Settings, then play ` +
            `this again.`,
        },
      };
    }
  }
  // Notes were heard but almost none landed in a timing window: the offset exceeds the window.
  if (r.totalNotes >= 8 && r.missed / r.totalNotes >= 0.7 && r.extras >= 0.5 * r.totalNotes) {
    return {
      priority: PRIORITY.calibrate,
      suggestion: {
        kind: 'calibrate',
        severity: 'warn',
        title: 'Check your latency setting',
        detail:
          `${r.extras} notes were heard, but ${r.missed} of ${r.totalNotes} expected notes ` +
          `(${pct((r.missed / r.totalNotes) * 100)}) were not matched in time. If you were ` +
          `playing along, your audio latency is probably far off — run the latency calibration ` +
          `in Settings.`,
      },
    };
  }
  return null;
}

function barErrorMass(b: BarErrors, includeTiming: boolean): number {
  return b.missed + b.wrong + 0.5 * b.partial + (includeTiming ? 0.5 * b.offTiming : 0);
}

function loopRule(a: Analysis): { ranked: Ranked; errorShare: number } | null {
  const includeTiming = !a.latencySuspected;
  const bars = a.bars;
  let totalErrors = 0;
  let totalNotes = 0;
  for (const b of bars) {
    totalErrors += barErrorMass(b, includeTiming);
    totalNotes += b.notes;
  }
  if (totalErrors <= 0 || totalNotes <= 0) return null;

  let best: { s: number; e: number; errors: number; notes: number; score: number } | null = null;
  for (let s = 0; s < bars.length; s++) {
    let errors = 0;
    let notes = 0;
    for (let e = s; e < bars.length; e++) {
      if (bars[e].barIndex - bars[s].barIndex + 1 > MAX_LOOP_BARS) break;
      errors += barErrorMass(bars[e], includeTiming);
      notes += bars[e].notes;
      const score = notes > 0 ? (errors * errors) / notes : 0;
      if (!best || score > best.score + 1e-9) best = { s, e, errors, notes, score };
    }
  }
  if (!best || best.errors < LOOP_MIN_ERRORS || best.errors / best.notes < LOOP_MIN_ERROR_RATE) {
    return null;
  }
  // Only a section that is clearly weaker than the rest is worth looping on its own; mistakes
  // spread evenly over the whole part are handled by the slow-down advice instead.
  const coversEverything = best.notes >= totalNotes;
  const concentrated =
    best.errors / best.notes >= LOOP_MIN_CONCENTRATION * (totalErrors / totalNotes);
  if (!coversEverything && !concentrated) return null;
  const window = bars.slice(best.s, best.e + 1);
  const range: [number, number] = [window[0].barIndex, window[window.length - 1].barIndex];
  const sum = (f: (b: BarErrors) => number): number => window.reduce((acc, b) => acc + f(b), 0);
  const missed = sum((b) => b.missed);
  const wrong = sum((b) => b.wrong);
  const partial = sum((b) => b.partial);
  const offTiming = includeTiming ? sum((b) => b.offTiming) : 0;
  const hits = sum((b) => b.hits);
  const accuracy = ((hits + 0.5 * partial) / best.notes) * 100;
  const speed = loopSpeed(accuracy, a.effectiveSpeed);

  const problems: string[] = [];
  if (missed > 0) problems.push(`${missed} missed`);
  if (wrong > 0) problems.push(`${wrong} wrong ${wrong === 1 ? 'pitch' : 'pitches'}`);
  if (partial > 0) problems.push(`${plural(partial, 'incomplete chord')}`);
  if (offTiming > 0) problems.push(`${offTiming} off the beat`);
  const label = barsLabel(a, range);
  return {
    errorShare: best.errors / totalErrors,
    ranked: {
      priority: PRIORITY.loop,
      suggestion: {
        kind: 'loop-section',
        severity: best.errors / best.notes >= 0.5 ? 'warn' : 'tip',
        title: `Loop ${label} at ${speedPct(speed)} speed`,
        detail:
          `${capitalize(label)} caused the most trouble: of ${plural(best.notes, 'note')}, ` +
          `${joinList(problems)} (${pct(accuracy)} accuracy). Loop just ${
            range[0] === range[1] ? 'this bar' : 'these bars'
          } at ${speedPct(speed)} speed until you play ${
            range[0] === range[1] ? 'it' : 'them'
          } cleanly three times in a row, then raise the speed by 5% at a time.`,
        barRange: range,
        recommendedSpeed: speed,
      },
    },
  };
}

function slowDownRule(a: Analysis, loopErrorShare: number): Ranked | null {
  const r = a.report;
  if (r.accuracyPct >= SLOW_DOWN_BELOW_PCT || r.totalNotes < 8) return null;
  // When one section explains most mistakes, looping it is the better advice.
  if (loopErrorShare >= 0.6) return null;
  const current = a.effectiveSpeed;
  if (current <= MIN_SPEED + 1e-9) return null;
  let speed = clampSpeed(roundToStep(current * (r.accuracyPct < 50 ? 0.7 : 0.8), SPEED_STEP));
  if (speed >= current) speed = clampSpeed(roundToStep(current - SPEED_STEP, SPEED_STEP));
  if (speed >= current) return null;
  return {
    priority: PRIORITY.slowDown,
    suggestion: {
      kind: 'slow-down',
      severity: 'warn',
      title: `Slow down to ${speedPct(speed)}`,
      detail:
        `Overall accuracy was ${pct(r.accuracyPct)} at ${speedPct(current)} ${
          r.mode === 'free' ? 'of the song tempo' : 'speed'
        }, with mistakes spread across the part. Practising slower builds accuracy faster than ` +
        `repeating mistakes at tempo — try ${speedPct(speed)} and speed up only once you reach 90%.`,
      recommendedSpeed: speed,
    },
  };
}

function chordRule(a: Analysis): Ranked | null {
  const chords = a.ordered.filter((r) => r.expectedNoteCount >= 2 && r.verdict !== 'missed');
  if (chords.length < CHORD_MIN_PLAYED) return null;
  const bad = chords.filter((r) => r.verdict === 'partial-chord' || r.verdict === 'wrong-pitch');
  const share = bad.length / chords.length;
  if (bad.length < CHORD_MIN_BAD || share < CHORD_BAD_SHARE) return null;
  const where = locate(
    a,
    bad.map((r) => r.barIndex)
  );
  const current = a.effectiveSpeed;
  const speed = current > 0.8 ? 0.8 : clampSpeed(roundToStep(current - 0.1, SPEED_STEP));
  return {
    priority: PRIORITY.chords + (share >= 0.5 ? 4 : 0),
    suggestion: {
      kind: 'chords',
      severity: share >= 0.5 ? 'warn' : 'tip',
      title: 'Clean up your chords',
      detail:
        `${bad.length} of ${chords.length} chords (${pct(share * 100)}) had missing or wrong ` +
        `notes${where.text}. Slow down and check the fingering: press each note just behind the ` +
        `fret, keep fingertips arched so neighbouring strings ring, and strum every string of ` +
        `the shape. Try ${speedPct(speed)} speed.`,
      ...(where.range ? { barRange: where.range } : {}),
      recommendedSpeed: speed,
    },
  };
}

function pitchRule(a: Analysis): Ranked | null {
  const singles = a.ordered.filter((r) => r.expectedNoteCount === 1 && r.verdict !== 'missed');
  if (singles.length < PITCH_MIN_PLAYED) return null;
  const wrong = singles.filter((r) => r.verdict === 'wrong-pitch');
  const share = wrong.length / singles.length;
  if (wrong.length < 2 || share < PITCH_WRONG_SHARE) return null;
  const where = locate(
    a,
    wrong.map((r) => r.barIndex)
  );
  return {
    priority: PRIORITY.pitch,
    suggestion: {
      kind: 'pitch',
      severity: share >= 0.3 ? 'warn' : 'tip',
      title: 'Watch the notes',
      detail:
        `${wrong.length} of ${singles.length} single notes (${pct(share * 100)}) were the ` +
        `wrong pitch${where.text}. ${pitchHint(wrong)}`,
      ...(where.range ? { barRange: where.range } : {}),
    },
  };
}

/** A consistent interval between played and expected pitch hints at the cause. */
function pitchHint(wrong: NoteResult[]): string {
  const diffs = new Map<number, number>();
  for (const r of wrong) {
    if (!r.playedMidi || r.playedMidi.length === 0 || r.expectedMidi.length === 0) continue;
    const expected = r.expectedMidi[0];
    const closest = r.playedMidi.reduce((p, c) =>
      Math.abs(c - expected) < Math.abs(p - expected) ? c : p
    );
    const diff = Math.round(closest - expected);
    if (diff !== 0) diffs.set(diff, (diffs.get(diff) ?? 0) + 1);
  }
  const top = [...diffs.entries()].sort((x, y) => y[1] - x[1])[0];
  if (top && top[1] >= Math.max(2, 0.6 * wrong.length)) {
    const [diff, count] = top;
    const direction = diff > 0 ? 'too high' : 'too low';
    if (Math.abs(diff) === 12) {
      return (
        `Most of them were the right note an octave ${diff > 0 ? 'up' : 'down'} — check the ` +
        `string and fret numbers in the tab so you play it in the written position.`
      );
    }
    if (Math.abs(diff) === 1 && count >= 0.7 * wrong.length) {
      return (
        `Most of them were a semitone ${diff > 0 ? 'sharp' : 'flat'} — check that your guitar ` +
        `is in tune, then check you are not one fret ${direction}.`
      );
    }
    if (Math.abs(diff) <= 2) {
      return (
        `Most of them were ${plural(Math.abs(diff), 'fret')} ${direction} — follow the fret ` +
        `numbers in the tab closely.`
      );
    }
  }
  return (
    'Check the fret numbers in the tab, watch your fretting hand and mute the strings you are ' +
    'not playing.'
  );
}

function legatoRule(a: Analysis): Ranked | null {
  const legato = a.ordered.filter((r) => a.eventById.get(r.eventId)?.isLegato === true);
  if (legato.length < LEGATO_MIN_NOTES) return null;
  const missed = legato.filter((r) => r.verdict === 'missed');
  const share = missed.length / legato.length;
  if (share < LEGATO_MISSED_SHARE) return null;
  const where = locate(
    a,
    missed.map((r) => r.barIndex)
  );
  return {
    priority: PRIORITY.legato,
    suggestion: {
      kind: 'legato',
      severity: share >= 0.5 ? 'warn' : 'tip',
      title: 'Hammer-ons and pull-offs are not ringing',
      detail:
        `${missed.length} of ${legato.length} hammer-on / pull-off notes (${pct(share * 100)}) ` +
        `were not heard${where.text}. Hammer on harder with the fingertip, close to the fret, ` +
        `and pull off with a small downward flick so the next note keeps ringing.`,
      ...(where.range ? { barRange: where.range } : {}),
    },
  };
}

function timingTendencyRule(a: Analysis): Ranked | null {
  if (a.latencySuspected || a.offsets.length < TENDENCY_MIN_HITS) return null;
  const r = a.report;
  const m = r.meanOffsetMs;
  if (m !== null && Math.abs(m) > TENDENCY_THRESHOLD_MS) {
    const sameSide =
      a.offsets.filter((o) => Math.sign(o) === Math.sign(m)).length / a.offsets.length;
    if (sameSide >= TENDENCY_GLOBAL_SAME_SIDE) {
      const late = m > 0;
      const gradedShare = late ? r.latePct : r.earlyPct;
      const outside =
        gradedShare >= 0.5 ? `, ${pct(gradedShare)} of them outside the timing window` : '';
      const reference = r.mode === 'free' ? 'your own pulse' : 'the beat';
      return {
        priority: Math.abs(m) > 50 ? PRIORITY.timingStrong : PRIORITY.timing,
        suggestion: late
          ? {
              kind: 'timing-late',
              severity: Math.abs(m) > 50 ? 'warn' : 'tip',
              title: "You're dragging behind the beat",
              detail:
                `On average you played ${ms(m)} behind ${reference}: ${pct(sameSide * 100)} ` +
                `of correct notes landed after the click${outside}. Prepare the next fret ` +
                `early and pick right on the click — practise with the metronome and count ` +
                `out loud.`,
            }
          : {
              kind: 'timing-early',
              severity: Math.abs(m) > 50 ? 'warn' : 'tip',
              title: "You're rushing ahead of the beat",
              detail:
                `On average you played ${ms(m)} ahead of ${reference}: ${pct(sameSide * 100)} ` +
                `of correct notes landed before the click${outside}. Count out loud with the ` +
                `metronome and wait for the click before each note.`,
            },
      };
    }
  }
  return sectionTendency(a);
}

/**
 * A contiguous run of at least two bars that is consistently early or late, by clearly more than
 * the general timing noise would explain.
 */
function sectionTendency(a: Analysis): Ranked | null {
  const bars = a.report.bars.filter((b) => b.meanOffsetMs !== null && b.hits > 0);
  const noise = a.report.stdOffsetMs ?? 0;
  let best: { from: number; to: number; meanMs: number; hits: number; weight: number } | null =
    null;
  let k = 0;
  while (k < bars.length) {
    const tendency = bars[k].tendency;
    const offset = bars[k].meanOffsetMs as number;
    if ((tendency !== 'early' && tendency !== 'late') || Math.abs(offset) < SECTION_MIN_OFFSET_MS) {
      k++;
      continue;
    }
    let end = k;
    while (
      end + 1 < bars.length &&
      bars[end + 1].tendency === tendency &&
      Math.abs(bars[end + 1].meanOffsetMs as number) >= SECTION_MIN_OFFSET_MS &&
      bars[end + 1].barIndex - bars[end].barIndex <= 2
    ) {
      end++;
    }
    const run = bars.slice(k, end + 1);
    const hits = run.reduce((acc, b) => acc + b.hits, 0);
    const meanMs = run.reduce((acc, b) => acc + (b.meanOffsetMs as number) * b.hits, 0) / hits;
    const weight = Math.abs(meanMs) * hits;
    const significant = Math.abs(meanMs) >= (SECTION_SIGNIFICANCE * noise) / Math.sqrt(hits);
    if (
      run.length >= 2 &&
      hits >= SECTION_MIN_HITS &&
      significant &&
      (!best || weight > best.weight)
    ) {
      best = { from: run[0].barIndex, to: run[run.length - 1].barIndex, meanMs, hits, weight };
    }
    k = end + 1;
  }
  if (!best) return null;
  const late = best.meanMs > 0;
  const label = barsLabel(a, [best.from, best.to]);
  return {
    priority: PRIORITY.timing,
    suggestion: {
      kind: late ? 'timing-late' : 'timing-early',
      severity: Math.abs(best.meanMs) > 50 ? 'warn' : 'tip',
      title: late ? `Dragging in ${label}` : `Rushing in ${label}`,
      detail: late
        ? `You drag behind the beat in ${label} by ~${ms(best.meanMs)}. Loop that passage with ` +
          `the metronome, count the subdivisions out loud and land each note on the click.`
        : `You rush the beat onsets in ${label} by ~${ms(best.meanMs)}. Count out loud and use ` +
          `the metronome — wait for the click instead of anticipating it.`,
      barRange: [best.from, best.to],
    },
  };
}

function driftRule(a: Analysis): Ranked | null {
  return a.report.mode === 'free' ? freeDrift(a) : realtimeDrift(a);
}

function realtimeDrift(a: Analysis): Ranked | null {
  const n = a.offsets.length;
  if (n < DRIFT_MIN_HITS) return null;
  const xs = a.offsets.map((_, k) => k);
  const fit = linearFit(xs, a.offsets);
  if (!fit) return null;
  const drift = fit.slope * (n - 1);
  if (Math.abs(drift) < DRIFT_MIN_MS || Math.abs(fit.r) < DRIFT_MIN_CORRELATION) return null;
  // Gradual, not a step: the middle third of the take sits between the first and the last third.
  const third = Math.floor(n / 3);
  const firstMean = mean(a.offsets.slice(0, third));
  const middleMean = mean(a.offsets.slice(third, n - third));
  const lastMean = mean(a.offsets.slice(n - third));
  const share = (middleMean - firstMean) / (lastMean - firstMean);
  if (!(share >= DRIFT_MIDDLE_MIN_SHARE && share <= DRIFT_MIDDLE_MAX_SHARE)) return null;
  const start = fit.intercept;
  const end = fit.intercept + drift;
  const rushing = drift < 0;
  const firstBar = barNumberOf(a, a.hits[0].barIndex);
  const lastBar = barNumberOf(a, a.hits[n - 1].barIndex);
  const span =
    a.report.passes > 1 ? 'over the session' : `between bar ${firstBar} and bar ${lastBar}`;
  return {
    priority: PRIORITY.drift,
    suggestion: {
      kind: 'tempo-drift',
      severity: Math.abs(drift) > 100 ? 'warn' : 'tip',
      title: rushing ? 'You gradually sped up' : 'You gradually slowed down',
      detail:
        `Your timing drifted from ${signedMs(start)} to ${signedMs(end)} ${span}: you ` +
        `${rushing ? 'rushed more and more' : 'fell further and further behind'}. Keep the ` +
        `metronome on and check in with the click at the start of every bar.`,
    },
  };
}

function freeDrift(a: Analysis): Ranked | null {
  const pts = a.hits
    .filter((r) => r.pass === 0 && r.playedSongMs !== null && a.eventById.has(r.eventId))
    .map((r) => ({
      x: (a.eventById.get(r.eventId) as ExpectedEvent).timeMs,
      y: r.playedSongMs as number,
      bar: r.barIndex,
    }))
    .sort((p, q) => p.x - q.x);
  if (pts.length < FREE_DRIFT_MIN_HITS) return null;
  const third = Math.floor(pts.length / 3);
  const first = pts.slice(0, third);
  const last = pts.slice(pts.length - third);
  const slopeFirst = theilSenSlope(
    first.map((p) => p.x),
    first.map((p) => p.y),
    50
  );
  const slopeLast = theilSenSlope(
    last.map((p) => p.x),
    last.map((p) => p.y),
    50
  );
  if (slopeFirst === null || slopeLast === null || slopeFirst <= 0 || slopeLast <= 0) return null;
  // Played song-ms per reference ms: smaller = faster. Tempo change = slopeFirst / slopeLast - 1.
  const tempoChange = slopeFirst / slopeLast - 1;
  if (Math.abs(tempoChange) < FREE_DRIFT_MIN_CHANGE) return null;
  const faster = tempoChange > 0;
  const startLabel = barsLabel(a, [first[0].bar, first[first.length - 1].bar]);
  const endLabel = barsLabel(a, [last[0].bar, last[last.length - 1].bar]);
  return {
    priority: PRIORITY.drift,
    suggestion: {
      kind: 'tempo-drift',
      severity: Math.abs(tempoChange) >= 0.15 ? 'warn' : 'tip',
      title: faster ? 'You sped up as you went' : 'You slowed down as you went',
      detail:
        `Your tempo ${faster ? 'rose' : 'dropped'} by about ${pct(Math.abs(tempoChange) * 100)} ` +
        `from ${startLabel} to ${endLabel}. Practise with a metronome at a tempo you can hold ` +
        `for the whole passage.`,
    },
  };
}

function inconsistencyRule(a: Analysis): Ranked | null {
  const r = a.report;
  if (a.latencySuspected || a.offsets.length < INCONSISTENT_MIN_HITS || r.stdOffsetMs === null) {
    return null;
  }
  if (r.stdOffsetMs <= INCONSISTENT_STD_MS) return null;
  const current = a.effectiveSpeed;
  const speed = clampSpeed(roundToStep(current - 0.1, SPEED_STEP));
  return {
    priority: PRIORITY.inconsistent,
    suggestion: {
      kind: 'timing-inconsistent',
      severity: r.stdOffsetMs > 70 ? 'warn' : 'tip',
      title: 'Make your timing more even',
      detail:
        `Your note timing varied by ±${ms(r.stdOffsetMs)} and only ${pct(r.timingAccuracyPct)} ` +
        `of correct notes were on time. Practise with the metronome at ${speedPct(speed)} speed ` +
        `and subdivide out loud ("1-e-and-a") to lock in the groove.`,
      ...(speed < current ? { recommendedSpeed: speed } : {}),
    },
  };
}

function masteryRule(a: Analysis): Ranked | null {
  const r = a.report;
  if (r.accuracyPct < MASTERY_PCT) return null;
  const streak = r.bestStreak >= 10 ? `, with a best streak of ${r.bestStreak} notes` : '';
  if (r.mode === 'free') {
    const ratio = r.tempoRatio;
    if (ratio !== null && Number.isFinite(ratio) && ratio < 0.95) {
      const speed = Math.min(1, clampSpeed(roundToStep(ratio + 0.1, SPEED_STEP)));
      return {
        priority: PRIORITY.speedUp,
        suggestion: {
          kind: 'speed-up',
          severity: 'info',
          title: `Push the tempo to ${speedPct(speed)}`,
          detail:
            `${pct(r.accuracyPct)} of notes were correct at about ${speedPct(ratio)} of the ` +
            `song tempo${streak}. Next time aim for ${speedPct(speed)} — turn on the metronome ` +
            `at that speed.`,
          recommendedSpeed: speed,
        },
      };
    }
  } else if (r.speed < 0.995) {
    if (!a.latencySuspected && r.timingAccuracyPct < MASTERY_MIN_TIMING_PCT) return null;
    const speed = Math.min(1, clampSpeed(roundToStep(r.speed + 0.1, SPEED_STEP)));
    if (speed <= r.speed) return null;
    const timing = a.latencySuspected ? '' : ` and ${pct(r.timingAccuracyPct)} of notes on time`;
    return {
      priority: PRIORITY.speedUp,
      suggestion: {
        kind: 'speed-up',
        severity: 'info',
        title: `Ready for ${speedPct(speed)} speed`,
        detail:
          `${pct(r.accuracyPct)} accuracy${timing} at ${speedPct(r.speed)} speed${streak} — ` +
          `you have this tempo. Raise the speed to ${speedPct(speed)} and keep the same accuracy.`,
        recommendedSpeed: speed,
      },
    };
  }
  if (a.latencySuspected) {
    return {
      priority: PRIORITY.greatJob,
      suggestion: {
        kind: 'great-job',
        severity: 'info',
        title: 'Great job on the notes!',
        detail:
          `${pct(r.accuracyPct)} of notes were correct${streak}. Fix the latency setting to get ` +
          `reliable timing feedback next time.`,
      },
    };
  }
  const timingNote =
    r.timingAccuracyPct < MASTERY_MIN_TIMING_PCT
      ? ` Next focus: timing — only ${pct(r.timingAccuracyPct)} of notes were on time.`
      : ' Try the next section, or play it along with the full backing track.';
  return {
    priority: PRIORITY.greatJob,
    suggestion: {
      kind: 'great-job',
      severity: 'info',
      title: 'Great job!',
      detail:
        `${pct(r.accuracyPct)} accuracy with ${pct(r.timingAccuracyPct)} of notes on time` +
        `${streak}.${timingNote}`,
    },
  };
}

/** When no rule fired, point at the weakest bar. */
function fallbackRule(a: Analysis): Ranked | null {
  const worst = a.report.worstBars[0];
  if (!worst) return null;
  const speed = loopSpeed(worst.accuracyPct, a.effectiveSpeed);
  const label = barsLabel(a, [worst.barIndex, worst.barIndex]);
  return {
    priority: PRIORITY.fallbackLoop,
    suggestion: {
      kind: 'loop-section',
      severity: 'tip',
      title: `Polish ${label}`,
      detail:
        `${capitalize(label)} was your weakest spot (${pct(worst.accuracyPct)} accuracy over ` +
        `${plural(worst.notes, 'note')}). Loop it at ${speedPct(speed)} speed a few times ` +
        `before your next full run.`,
      barRange: [worst.barIndex, worst.barIndex],
      recommendedSpeed: speed,
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Loop speed by section accuracy (70–85 %), always below the speed the user played at. */
function loopSpeed(accuracyPct: number, current: number): number {
  let base = 0.85;
  if (accuracyPct < 40) base = 0.7;
  else if (accuracyPct < 60) base = 0.75;
  else if (accuracyPct < 80) base = 0.8;
  if (current > base) return base;
  return clampSpeed(roundToStep(current - 0.1, SPEED_STEP));
}

function clampSpeed(speed: number): number {
  return clamp(speed, MIN_SPEED, MAX_SPEED);
}

/** The ≤ 4-bar window holding most of the given bar occurrences, when it holds at least half. */
function locate(
  a: Analysis,
  barIndexes: number[]
): { text: string; range: [number, number] | null } {
  if (barIndexes.length < 2) {
    if (barIndexes.length === 1) {
      const range: [number, number] = [barIndexes[0], barIndexes[0]];
      return { text: ` (in ${barsLabel(a, range)})`, range };
    }
    return { text: '', range: null };
  }
  const sorted = [...barIndexes].sort((x, y) => x - y);
  const starts = [...new Set(sorted)];
  let best: { from: number; to: number; count: number } | null = null;
  for (const from of starts) {
    let count = 0;
    let to = from;
    for (const b of sorted) {
      if (b >= from && b <= from + MAX_LOOP_BARS - 1) {
        count++;
        to = Math.max(to, b);
      }
    }
    if (!best || count > best.count || (count === best.count && to - from < best.to - best.from)) {
      best = { from, to, count };
    }
  }
  if (!best || best.count < 0.5 * sorted.length) return { text: '', range: null };
  const range: [number, number] = [best.from, best.to];
  return { text: `, mostly in ${barsLabel(a, range)}`, range };
}

function linearFit(
  xs: number[],
  ys: number[]
): { slope: number; intercept: number; r: number } | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  const mx = mean(xs);
  const my = mean(ys);
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let k = 0; k < n; k++) {
    sxx += (xs[k] - mx) * (xs[k] - mx);
    syy += (ys[k] - my) * (ys[k] - my);
    sxy += (xs[k] - mx) * (ys[k] - my);
  }
  if (sxx <= 0) return null;
  const slope = sxy / sxx;
  const r = syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  return { slope, intercept: my - slope * mx, r };
}

function barNumberOf(a: Analysis, barIndex: number): number {
  return a.barNumbers.get(barIndex) ?? barIndex + 1;
}

function barsLabel(a: Analysis, range: [number, number]): string {
  const from = barNumberOf(a, range[0]);
  const to = barNumberOf(a, range[1]);
  return from === to ? `bar ${from}` : `bars ${Math.min(from, to)}–${Math.max(from, to)}`;
}

function pct(value: number): string {
  return `${Math.round(value)}%`;
}

function ms(value: number): string {
  return `${Math.round(Math.abs(value))} ms`;
}

function signedMs(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : ''}${rounded} ms`;
}

function speedPct(speed: number): string {
  return `${Math.round(speed * 100)}%`;
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

function capitalize(text: string): string {
  return text.length > 0 ? text[0].toUpperCase() + text.slice(1) : text;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] ?? 'none';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
