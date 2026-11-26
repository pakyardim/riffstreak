/**
 * Score-informed pitch check: "does this detection contain the expected notes, and only them?"
 *
 * Internal to align/ (not re-exported from the package index).
 *
 * Single notes trust the monophonic estimate (`pitchMidi`): a wrong note a semitone, whole step,
 * fourth, fifth or octave away is rejected even though the harmonic salience of the expected
 * pitch is high (a played note's partials make most notes near it salient). Octave errors of the
 * estimate are accepted only when the expected pitch clearly dominates the salience.
 *
 * Chords are judged by explaining the salience vector with the expected notes. Every note has a
 * salience template (the analyzer's harmonic summation applied to an ideal harmonic tone), and the
 * observed salience is fitted as a non-negative mix of templates (NNLS). A chord tone counts as
 * played when removing it from the fit costs clearly more than its share of the explained energy,
 * and a semitone / whole-step neighbour does not explain the data better (major vs minor third,
 * wrong fifth). Unexpected notes that improve the fit a lot count against the chord. Only
 * distinctive tones are counted: octave doublings and tones at the 3rd / 5th harmonic of a lower
 * expected tone cannot be told apart from that tone's overtones. Root and third outweigh the
 * fifth, so a chord with the wrong third, without its third, or with only its root is never a full
 * hit, while a missing fifth is tolerated. Thirds (and the upper tone of two-tone chords) are also
 * judged by local evidence: the salience at the tone that the other expected notes do not explain.
 * A low major third on the 5th harmonic of a lower chord tone (open E, E7, F) is not measurable and
 * is credited unless the minor third is there. A power chord (or root + fifth) puts phantoms at the
 * minor third and fills the masked major third with overtones, so a weak minor third or a masked
 * major third also needs the upper strings of the voicing to carry their share of the evidence. A
 * very clear monophonic estimate means one string was played (whatever its octave), never the
 * chord, and an estimate (the bass) outside the root's octaves means the root was not played.
 *
 * Measured with chord-recognition.spec.ts (held-out seeds): ~98 % of correct chords are hits
 * (every shape >= 94 %), root alone in any octave 0 %, power chord / root + fifth for the full
 * chord ~8 % (mostly 'partial-chord' instead), major <-> minor ~0.6 %, other roots ~0.6 %. Known
 * residual: E5 / F5 (and E2 + B2) still pass for E / E7 / F in roughly 10–35 % of takes (G#3 / A3
 * cannot be told from the power chord's overtones).
 *
 * Known limit: the analyzer measures salience from the first string of a strum, so tones of
 * strings that start 20+ ms later are under-represented and may not be credited.
 */
import {
  type DetectedOnset,
  type ExpectedNote,
  type MatchOptions,
  type NoteVerdict,
  SALIENCE_MAX_MIDI,
  SALIENCE_MIN_MIDI,
  SALIENCE_SIZE,
} from '../types';
import { FFT, tukey } from '../dsp/fft';
import { HarmonicSalience } from '../dsp/salience';

export type PitchVerdictKind = Exclude<NoteVerdict, 'missed'>;

export interface PitchEvaluation {
  verdict: PitchVerdictKind;
  /** Expected (pitched) notes judged present. */
  matched: number;
  /** Expected notes that are judged: pitched notes, or every note of a percussive event. */
  total: number;
  /** Weighted share of the expected chord that was found, 0..1 (1 for hits of single notes). */
  ratio: number;
  /** Rounded MIDI of the expected notes judged present. */
  matchedMidi: number[];
  /** Rounded MIDI of salient notes that are not expected (chords only). */
  extraMidi: number[];
}

// ---------------------------------------------------------------------------
// Tunables (calibrated on the real StreamAnalyzer fed with the Karplus-Strong test synth:
// single notes 38..76, 18 chord shapes, clean / distorted, several seeds).
// ---------------------------------------------------------------------------

/** An estimate at least this clear decides single notes on its own. */
const CONFIDENT_ESTIMATE = 0.8;
/**
 * An estimate this clear means a single string was played, whatever its pitch: strummed chords and
 * dyads measure 0.5..0.88, single strings 0.9..1.
 */
const MONOPHONIC_CONFIDENCE = 0.89;
/** Octave error of the estimate: the expected pitch must (almost) be the salience maximum… */
const OCTAVE_DOMINANCE = 0.95;
/** …and clearly stronger than the estimated pitch. */
const OCTAVE_MARGIN = 0.05;
/** Without an estimate the expected pitch must be within ~10 % of the strongest peak. */
const SALIENCE_DOMINANCE = 0.9;
/** A weak estimate is overruled only when the expected pitch is the salience maximum and… */
const OVERRULE_DOMINANCE = 0.99;
/** …the estimated pitch is clearly weaker. */
const OVERRULE_MARGIN = 0.15;
/** Semitone intervals of the 2nd..8th harmonics (12 = octave, 19 = 3rd, 24 = 4th, 28 = 5th…). */
const HARMONIC_INTERVALS = [12, 19, 24, 28, 31, 36];
const OCTAVES = [-24, -12, 12, 24];
const OCTAVE_FAMILY = [-24, -12, 0, 12, 24];

/** Spectral slope of the ideal tones the templates are built from (amplitude h^-slope). */
const TEMPLATE_SLOPE = 0.3;
const TEMPLATE_SAMPLE_RATE = 48000;
const TEMPLATE_WINDOW = 2048;
const TEMPLATE_FFT = 4096;
const TEMPLATE_TAPER = 0.25;
const TEMPLATE_MAX_PARTIAL_HZ = 5000;

// Chord tunables were tuned with a scratch harness on seeds 1000–1005 (24 shapes x drive 0/6/8 x
// strum 15/20/25 ms x up/down x 44.1/48 kHz, plus single strings in every octave and root + fifth
// dyads) and checked on seeds 300–305 and 400–402; chord-recognition.spec asserts on other seeds
// (5000+).

/** Presence gain (in shares of the explained energy) mapped linearly to credit 0..1. */
const GAIN_LOW = 0.002;
const GAIN_HIGH = 0.016;
const DYAD_GAIN_LOW = 0.0095;
/** Gain an octave doubling of a third needs to count as matched on its own. */
const THIRD_DOUBLING_GAIN = 0.003;
/**
 * Local evidence: salience at the tone minus what the other expected notes explain there (NNLS fit
 * without the tone's family), mapped linearly to credit. Used for thirds and for the upper tone of
 * two-tone chords, whose leave-one-out gain is small when strings start late in a strum.
 */
const DYAD_LOCAL_LOW = 0.04;
const DYAD_LOCAL_HIGH = 0.07;
const THIRD_LOCAL_LOW = 0.025;
const MINOR_THIRD_LOCAL_LOW = 0.04;
const THIRD_LOCAL_SPAN = 0.01;
/**
 * A minor third with less local evidence than this is ambiguous: the overtones and phantoms of a
 * power chord (root + fifth) put that much at the minor third too. It is credited only when the
 * upper strings of the chord (the tones beyond root, fifth and root octave) carry their share of
 * the evidence, see `upperShare`. Masked major thirds are always ambiguous. (Unmasked major
 * thirds are clear enough on their own.)
 */
const CONFIDENT_MINOR_THIRD_LOCAL = 0.1;
/** Minimum `upperShare` (1 = the share an ideal strum of the voicing gives) for ambiguous thirds. */
const MINOR_UPPER_SHARE_MIN = 0.55;
const MASKED_UPPER_SHARE_MIN = 0.5;
/**
 * A low major third a tenth above a lower chord tone (G#3 over E2 in open E / E7, A3 over F2 in F)
 * sits on that tone's 5th harmonic and is hardly measurable in the analysis window (higher ones,
 * C#4 over A2 or B3 over G2, are measurable and use the normal rule). It is credited unless the minor third is clearly there — but only when another chord tone
 * (not the root) has evidence of its own, so the root alone never stands for the chord.
 */
const MASKED_THIRD_LOCAL_LOW = -0.075;
const MASKED_THIRD_MAX_MIDI = 57;
/** Local evidence another chord tone needs to show "the rest of the chord is there". */
const REST_LOCAL_MIN = 0.05;
/** The other third replaces the expected one when its local evidence is this strong and… */
const RIVAL_THIRD_MIN = 0.017;
/** …beats the expected third's by this margin (minor rival of a major third / major of a minor). */
const RIVAL_MARGIN_OF_MAJOR = 0.05;
const RIVAL_MARGIN_OF_MINOR = -0.05;
/** Same for a masked major third, whose own evidence is unreliable (often measured below 0). */
const RIVAL_MARGIN_OF_MASKED = 0.065;
/** A competitor (±1/±2 semitones) gaining more than this (and more than the tone) replaced it. */
const COMPETITOR_GAIN = 0.008;
/**
 * A competitor a fifth below an expected tone (its 3rd harmonic is the tone's 2nd), or an
 * unexpected note a fifth above one (its 2nd harmonic is the tone's 3rd), is largely a phantom of
 * that tone: its gain is discounted by these factors.
 */
const PHANTOM_COMPETITOR_FACTOR = 0.4;
const PHANTOM_UNEXPECTED_FACTOR = 0.5;
/** An unexpected salience peak gaining more than this counts against the chord. */
const UNEXPECTED_GAIN = 0.022;
/** Unexpected notes are searched up to this many semitones above the highest expected tone. */
const UNEXPECTED_SPAN_ABOVE = 7;
/** Weight of one unexpected note against the chord (a wrong fifth outweighs a missing one). */
const UNEXPECTED_WEIGHT = 2.9;
/** At most this many unexpected notes count against a chord. */
const MAX_UNEXPECTED = 2;
/** The root of a chord is credited when it is this strong (its gain is ambiguous by nature). */
const ROOT_FALLBACK_SALIENCE = 0.977;
/** A tone that is not a local salience peak (with this slack) gets at most half credit. */
const PEAK_SLACK = 0.02;
const NON_PEAK_MAX_CREDIT = 0.5;
const ROOT_WEIGHT = 2;
const THIRD_WEIGHT = 2;
const FIFTH_WEIGHT = 0.5;
/** Weighted credit below this is no match at all (wrong pitch rather than partial chord). */
const MIN_PARTIAL_CREDIT = 0.25;
/** Credit at which a tone counts as a matched note. */
const MATCHED_CREDIT = 0.5;

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Pitch verdict of one detection against the notes of one expected event.
 * Dead notes are ignored when the event also has pitched notes; fully percussive events and
 * `ignorePitch` always give 'hit'.
 */
export function evaluatePitch(
  notes: readonly ExpectedNote[],
  isPercussive: boolean,
  onset: DetectedOnset,
  opts: Pick<MatchOptions, 'ignorePitch' | 'pitchToleranceSemitones' | 'chordMinRatio'>
): PitchEvaluation {
  const pitched = notes.filter((n) => !n.isDead && Number.isFinite(n.midi));
  if (opts.ignorePitch || isPercussive || pitched.length === 0) {
    return {
      verdict: 'hit',
      matched: notes.length,
      total: notes.length,
      ratio: 1,
      matchedMidi: [],
      extraMidi: [],
    };
  }
  const tol = opts.pitchToleranceSemitones;
  const plain = pitched.filter((n) => !n.isHarmonic);
  const harmonics = pitched.filter((n) => n.isHarmonic);

  // Natural harmonics are octave-ambiguous: checked one by one, leniently.
  const harmonicPresent = harmonics.map((n) => harmonicPresentIn(n.midi, onset, tol));

  let plainResult: ChordResult;
  const tones = uniqueRounded(plain.map((n) => n.midi));
  const inRange = tones.filter((t) => t >= SALIENCE_MIN_MIDI && t <= SALIENCE_MAX_MIDI);
  const distinct = distinctTones(inRange);
  if (tones.length === 0) {
    plainResult = emptyChordResult();
  } else if (distinct.length <= 1) {
    // One distinctive tone (single note, octave double stop, tone + its 12th…): single-note rules.
    const root = distinct.length === 1 ? distinct[0] : tones[0];
    const present = singleNotePresent(root, tones, onset, tol);
    plainResult = {
      presentTones: present ? new Set(tones) : new Set(),
      credit: present ? 1 : 0,
      weight: 1,
      extra: [],
    };
  } else {
    plainResult = evaluateChord(inRange, distinct, onset);
  }

  let matched = 0;
  const matchedMidi: number[] = [];
  for (const n of plain) {
    const m = Math.round(n.midi);
    if (plainResult.presentTones.has(m)) {
      matched++;
      matchedMidi.push(m);
    }
  }
  harmonics.forEach((n, k) => {
    if (harmonicPresent[k]) {
      matched++;
      matchedMidi.push(Math.round(n.midi));
    }
  });

  const total = pitched.length;
  const harmonicCredit = harmonicPresent.filter(Boolean).length;
  const weight = plainResult.weight + harmonics.length;
  const credit = plainResult.credit + harmonicCredit;
  const ratio = weight > 0 ? credit / weight : 0;
  let verdict: PitchVerdictKind;
  if (ratio >= 1 - 1e-9 || (weight > 1 && ratio >= opts.chordMinRatio - 1e-9)) verdict = 'hit';
  else verdict = credit >= MIN_PARTIAL_CREDIT && matched > 0 ? 'partial-chord' : 'wrong-pitch';
  if (total === 1 && verdict === 'partial-chord') verdict = 'wrong-pitch';
  return {
    verdict,
    matched,
    total,
    ratio,
    matchedMidi: [...new Set(matchedMidi)].sort((a, b) => a - b),
    extraMidi: plainResult.extra,
  };
}

// ---------------------------------------------------------------------------
// Single notes
// ---------------------------------------------------------------------------

/**
 * Whether the single expected pitch `midi` was played. `alternates` are other expected pitches of
 * the same pitch class / harmonic series (octave double stops) that an estimate may also land on.
 */
export function singleNotePresent(
  midi: number,
  alternates: readonly number[],
  onset: DetectedOnset,
  tol: number
): boolean {
  const estimate = finiteOrNull(onset.pitchMidi);
  if (estimate !== null) {
    const targets = alternates.length > 0 ? alternates : [midi];
    if (targets.some((t) => Math.abs(estimate - t) <= tol)) return true;
    const e = salienceAt(onset, midi);
    const est = salienceAt(onset, estimate);
    if (OCTAVES.some((o) => Math.abs(estimate - midi - o) <= tol)) {
      // The estimator jumped an octave: accept only when the expected pitch dominates.
      return e >= OCTAVE_DOMINANCE && e >= est + OCTAVE_MARGIN;
    }
    // A clear estimate of another pitch is a wrong note. A weak one (polyphony, noise) is overruled
    // only by an unambiguous salience maximum at the expected pitch.
    if (onset.pitchConfidence >= CONFIDENT_ESTIMATE) return false;
    return e >= OVERRULE_DOMINANCE && est <= e - OVERRULE_MARGIN;
  }
  return isDominantPeak(onset, midi);
}

/**
 * Salience-only single-note rule: the pitch is within ~10 % of the strongest peak, a local peak,
 * not a harmonic of a stronger lower note and not a sub-harmonic of a stronger higher note.
 */
function isDominantPeak(onset: DetectedOnset, midi: number): boolean {
  const s = salienceAt(onset, midi);
  if (s < SALIENCE_DOMINANCE * maxSalience(onset)) return false;
  if (s < salienceAt(onset, midi - 1) || s < salienceAt(onset, midi + 1)) return false;
  for (const h of HARMONIC_INTERVALS) {
    if (salienceAt(onset, midi - h) >= s) return false;
    if (salienceAt(onset, midi + h) > s) return false;
  }
  return true;
}

function harmonicPresentIn(midi: number, onset: DetectedOnset, tol: number): boolean {
  const estimate = finiteOrNull(onset.pitchMidi);
  const variants = [midi, ...OCTAVES.map((o) => midi + o)];
  if (estimate !== null && variants.some((v) => Math.abs(estimate - v) <= tol)) return true;
  return variants.some((v) => isDominantPeak(onset, v));
}

// ---------------------------------------------------------------------------
// Chords
// ---------------------------------------------------------------------------

interface ChordResult {
  /** Expected (rounded) tones judged present. */
  presentTones: Set<number>;
  /** Weighted credit of the distinctive tones. */
  credit: number;
  /** Total weight: distinctive tones + unexpected notes. */
  weight: number;
  extra: number[];
}

function emptyChordResult(): ChordResult {
  return { presentTones: new Set(), credit: 0, weight: 0, extra: [] };
}

/**
 * Weight of a distinctive tone in the verdict. Two-tone chords weigh both tones equally. In larger
 * chords the root and the third define the chord: without either one (or with only the root) the
 * chord is not a hit, while a missing fifth is tolerated.
 */
function toneWeight(t: number, root: number, distinctCount: number): number {
  if (distinctCount < 3) return 1;
  if (t === root) return ROOT_WEIGHT;
  const interval = (((t - root) % 12) + 12) % 12;
  if (interval === 3 || interval === 4) return THIRD_WEIGHT;
  if (interval === 7) return FIFTH_WEIGHT;
  return 1;
}

/** Lowest tone of each harmonic family: tones that are not a harmonic of a lower expected tone. */
function distinctTones(tones: readonly number[]): number[] {
  return tones.filter((t) => !tones.some((u) => u < t && HARMONIC_INTERVALS.includes(t - u)));
}

function evaluateChord(
  tones: readonly number[],
  distinct: readonly number[],
  onset: DetectedOnset
): ChordResult {
  const root = distinct[0];
  // A distinctive tone together with its octave doublings / harmonic-series children.
  const family = (t: number): number[] =>
    tones.filter((u) => u === t || (u > t && HARMONIC_INTERVALS.includes(u - t)));

  // A very clear monophonic estimate on one of the chord's notes means one note was played.
  const estimate = finiteOrNull(onset.pitchMidi);
  if (estimate !== null && onset.pitchConfidence >= MONOPHONIC_CONFIDENCE) {
    const owner = distinct.find((t) => family(t).some((u) => Math.abs(estimate - u) <= 0.5));
    const weight = distinct.reduce((acc, t) => acc + toneWeight(t, root, distinct.length), 0);
    if (owner !== undefined) {
      return {
        presentTones: new Set([Math.round(estimate)]),
        credit: toneWeight(owner, root, distinct.length),
        weight,
        extra: [],
      };
    }
    // One string in another octave (e.g. the root an octave above the voicing's) or a wrong note:
    // at most the credit of the chord tone of that pitch class, never the chord.
    const r = Math.round(estimate);
    const samePitchClass = tones.filter((u) => (((u - r) % 12) + 12) % 12 === 0);
    const pcOwner = distinct.find((t) => family(t).some((u) => samePitchClass.includes(u)));
    const nearest = samePitchClass.reduce<number | null>(
      (best, u) => (best === null || Math.abs(u - r) < Math.abs(best - r) ? u : best),
      null
    );
    return {
      presentTones: new Set(nearest === null ? [] : [nearest]),
      credit: pcOwner === undefined ? 0 : toneWeight(pcOwner, root, distinct.length),
      weight,
      extra: nearest === null ? [r] : [],
    };
  }
  // In a chord the estimate is the bass (or its octave). Elsewhere, the root was not played.
  const bassElsewhere =
    estimate !== null && !OCTAVE_FAMILY.some((k) => Math.abs(estimate - root - k) <= 0.5);

  const fit = salienceFitFor(onset);
  const isHarmonicOfExpected = (c: number): boolean =>
    tones.some((u) => c > u && HARMONIC_INTERVALS.includes(c - u));

  const fullResidual = fit.residual(tones);
  const fullShare = Math.max(1e-6, (1 - fullResidual) / tones.length);
  const present = new Set<number>();
  const unexpected = new Map<number, number>();
  let credit = 0;
  let weight = 0;
  /** Salience at `m` that the expected notes outside `t`'s family do not explain. */
  const localEvidence = (t: number, m: number = t): number => {
    if (m < SALIENCE_MIN_MIDI || m > SALIENCE_MAX_MIDI) return 0;
    return salienceAt(onset, m) - fit.fitted(without(tones, family(t)))[m - SALIENCE_MIN_MIDI];
  };
  const isPhantomBelow = (c: number): boolean => tones.some((u) => u - c === 7);
  let upper: number | null = null;
  const upperShareOnce = (): number => (upper ??= upperShare(tones, fit, onset.salience));

  for (const t of distinct) {
    const competitors = [t - 2, t - 1, t + 1, t + 2].filter(
      (c) =>
        c >= SALIENCE_MIN_MIDI &&
        c <= SALIENCE_MAX_MIDI &&
        !tones.includes(c) &&
        !isHarmonicOfExpected(c)
    );
    const augmented = [...tones, ...competitors];
    const augResidual = fit.residual(augmented);
    const share = Math.max(1e-6, (1 - augResidual) / tones.length);
    const own = family(t);
    const gain = (fit.residual(without(augmented, own)) - augResidual) / share;

    let bestCompetitor = -1;
    let bestCompetitorGain = 0;
    for (const c of competitors) {
      let g = (fit.residual(without(augmented, [c])) - augResidual) / share;
      if (isPhantomBelow(c)) g *= PHANTOM_COMPETITOR_FACTOR;
      if (g > bestCompetitorGain) {
        bestCompetitorGain = g;
        bestCompetitor = c;
      }
    }

    const interval = (((t - root) % 12) + 12) % 12;
    const isThird = t !== root && (interval === 3 || interval === 4);
    // In a two-tone chord (power chord, double stop) each tone carries half the verdict.
    const low = distinct.length < 3 ? DYAD_GAIN_LOW : GAIN_LOW;
    const high = GAIN_HIGH;
    let toneCredit = clamp01((gain - low) / (high - low));
    const s = salienceAt(onset, t);
    const isPeak = s >= Math.max(salienceAt(onset, t - 1), salienceAt(onset, t + 1)) - PEAK_SLACK;
    if (t === root && s >= ROOT_FALLBACK_SALIENCE && isPeak) toneCredit = 1;
    if (!isPeak) toneCredit = Math.min(toneCredit, NON_PEAK_MAX_CREDIT);
    if (t === root && bassElsewhere) toneCredit = 0;

    // The tone is missing but an octave doubling of it was played on its own.
    if (!isThird && toneCredit < MATCHED_CREDIT && own.length > 1) {
      const rest = without(augmented, [t]);
      const restResidual = fit.residual(rest);
      for (const d of own) {
        if (d === t || (d - t) % 12 !== 0) continue;
        const g = (fit.residual(without(rest, [d])) - restResidual) / share;
        const dCredit = clamp01((g - low) / (high - low));
        if (dCredit >= MATCHED_CREDIT && salienceAt(onset, d) >= salienceAt(onset, d - 1)) {
          toneCredit = Math.max(toneCredit, dCredit);
          present.add(d);
        }
      }
    }

    if (isThird) {
      // Thirds decide major vs minor: judged by local evidence against the other third.
      const evidence = localEvidence(t);
      const masked =
        interval === 4 &&
        t <= MASKED_THIRD_MAX_MIDI &&
        !tones.includes(t + 12) &&
        tones.includes(t - 16) &&
        distinct.some((u) => u !== t && u !== root && localEvidence(u) >= REST_LOCAL_MIN);
      let lowLocal = interval === 3 ? MINOR_THIRD_LOCAL_LOW : THIRD_LOCAL_LOW;
      if (masked) lowLocal = MASKED_THIRD_LOCAL_LOW;
      toneCredit = clamp01((evidence - lowLocal) / THIRD_LOCAL_SPAN);
      // A power chord (or root + fifth) with phantoms at the third: the upper strings are missing.
      const ambiguous = masked || (interval === 3 && evidence < CONFIDENT_MINOR_THIRD_LOCAL);
      const shareMin = masked ? MASKED_UPPER_SHARE_MIN : MINOR_UPPER_SHARE_MIN;
      if (ambiguous && toneCredit > 0 && upperShareOnce() < shareMin) toneCredit = 0;
      if (!isPeak) toneCredit = Math.min(toneCredit, NON_PEAK_MAX_CREDIT);
      const rival = interval === 4 ? t - 1 : t + 1;
      const rivalEvidence = localEvidence(t, rival);
      let margin = interval === 4 ? RIVAL_MARGIN_OF_MAJOR : RIVAL_MARGIN_OF_MINOR;
      if (masked) margin = RIVAL_MARGIN_OF_MASKED;
      if (
        !tones.includes(rival) &&
        rivalEvidence >= RIVAL_THIRD_MIN &&
        rivalEvidence > evidence + margin
      ) {
        toneCredit = 0;
        unexpected.set(rival, Math.max(unexpected.get(rival) ?? 0, COMPETITOR_GAIN));
      }
    } else if (distinct.length < 3 && t !== root) {
      const local = clamp01(
        (localEvidence(t) - DYAD_LOCAL_LOW) / (DYAD_LOCAL_HIGH - DYAD_LOCAL_LOW)
      );
      toneCredit = Math.max(toneCredit, isPeak ? local : Math.min(local, NON_PEAK_MAX_CREDIT));
    }

    if (!isThird && bestCompetitor >= 0 && bestCompetitorGain > Math.max(COMPETITOR_GAIN, gain)) {
      toneCredit = 0;
      present.delete(t);
      unexpected.set(
        bestCompetitor,
        Math.max(unexpected.get(bestCompetitor) ?? 0, bestCompetitorGain)
      );
    }

    const w = toneWeight(t, root, distinct.length);
    credit += toneCredit * w;
    weight += w;
    if (toneCredit >= MATCHED_CREDIT) {
      present.add(t);
      // Octave doublings cannot be told from the overtones of their lower octave: count those
      // with evidence of their own. Other harmonic-series children (12th, 17th) follow the tone.
      for (const d of own) {
        if (d === t || present.has(d)) continue;
        if ((d - t) % 12 !== 0) {
          present.add(d);
          continue;
        }
        const g = (fit.residual(without(tones, [d])) - fullResidual) / fullShare;
        if (g >= (isThird ? THIRD_DOUBLING_GAIN : low)) present.add(d);
      }
    }
  }

  // Unexpected notes: salience peaks between the lowest and (highest + a fifth) expected tone that
  // are not explained by the expected notes, their harmonics or a competitor already handled.
  const hi = Math.min(SALIENCE_MAX_MIDI - 1, tones[tones.length - 1] + UNEXPECTED_SPAN_ABOVE);
  for (let c = tones[0] + 1; c <= hi; c++) {
    if (tones.includes(c) || unexpected.has(c) || isHarmonicOfExpected(c)) continue;
    if (distinct.some((t) => Math.abs(t - c) <= 2)) continue;
    const s = salienceAt(onset, c);
    if (s < salienceAt(onset, c - 1) || s < salienceAt(onset, c + 1)) continue;
    let g = (fullResidual - fit.residual([...tones, c])) / fullShare;
    if (tones.some((u) => c - u === 7)) g *= PHANTOM_UNEXPECTED_FACTOR;
    if (g >= UNEXPECTED_GAIN) unexpected.set(c, g);
  }
  // A clear bass note below the chord that is not one of its octaves counts as well.
  const bass = unexpectedBass(tones, onset);
  if (bass !== null && !unexpected.has(bass)) unexpected.set(bass, UNEXPECTED_GAIN);

  const extra = [...unexpected.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([c]) => c);
  weight += UNEXPECTED_WEIGHT * Math.min(MAX_UNEXPECTED, extra.length);
  return { presentTones: present, credit, weight, extra: extra.sort((a, b) => a - b) };
}

/** The monophonic estimate of a chord is its bass; one below the chord's octaves is a wrong bass. */
function unexpectedBass(tones: readonly number[], onset: DetectedOnset): number | null {
  const estimate = finiteOrNull(onset.pitchMidi);
  if (estimate === null) return null;
  const r = Math.round(estimate);
  if (Math.abs(estimate - r) > 0.35 || r >= tones[0] - 1) return null;
  if (tones.some((u) => (u - r) % 12 === 0 || u - r === 19 || u - r === 7)) return null;
  return r;
}

/**
 * Share of the chord's evidence carried by its upper strings, relative to an ideal strum of the
 * same voicing (1 = as expected, 0 = none). Evidence of a tone is the salience the other expected
 * tones do not explain (leave-one-out fit). The power-chord part of a voicing is the root, the
 * fifth above it and the root octave (or the double octave when the octave is not in the voicing:
 * it then absorbs a played root-octave string); everything else (third, seventh, upper doublings)
 * is upper. A power chord or root + fifth played for the full chord leaves the upper strings with
 * little evidence even when phantoms sit at the third.
 */
function upperShare(
  tones: readonly number[],
  fit: SalienceFit,
  salience: ArrayLike<number>
): number {
  const measured = upperShareOf(tones, fit, (m) => salienceValue(salience, m));
  const ideal = idealUpperShare(tones);
  return ideal > 1e-9 ? measured / ideal : 1;
}

function isPowerChordPart(tones: readonly number[], u: number): boolean {
  const root = tones[0];
  return (
    u === root ||
    u === root + 7 ||
    u === root + 12 ||
    (u === root + 24 && !tones.includes(root + 12))
  );
}

function upperShareOf(
  tones: readonly number[],
  fit: SalienceFit,
  salienceOf: (midi: number) => number
): number {
  let all = 0;
  let up = 0;
  for (const u of tones) {
    if (u < SALIENCE_MIN_MIDI || u > SALIENCE_MAX_MIDI) continue;
    const others = tones.filter((v) => v !== u);
    const e = Math.max(0, salienceOf(u) - fit.fitted(others)[u - SALIENCE_MIN_MIDI]);
    all += e;
    if (!isPowerChordPart(tones, u)) up += e;
  }
  return all > 1e-9 ? up / all : 0;
}

const idealUpperShareCache = new Map<string, number>();

/** `upperShareOf` for the salience of an ideal strum (equal templates) of the voicing. */
function idealUpperShare(tones: readonly number[]): number {
  const key = tones.join(',');
  const cached = idealUpperShareCache.get(key);
  if (cached !== undefined) return cached;
  const { templates } = salienceTemplates();
  const s = new Float64Array(SALIENCE_SIZE);
  for (const t of tones) {
    if (t < SALIENCE_MIN_MIDI || t > SALIENCE_MAX_MIDI) continue;
    const template = templates[t - SALIENCE_MIN_MIDI];
    for (let i = 0; i < SALIENCE_SIZE; i++) s[i] += template[i];
  }
  const max = Math.max(...s);
  if (max > 0) for (let i = 0; i < SALIENCE_SIZE; i++) s[i] /= max;
  const value = upperShareOf(tones, new SalienceFit(s), (m) => s[m - SALIENCE_MIN_MIDI]);
  idealUpperShareCache.set(key, value);
  return value;
}

// ---------------------------------------------------------------------------
// Salience templates and NNLS fit
// ---------------------------------------------------------------------------

let templateCache: { templates: Float64Array[]; gram: Float64Array } | null = null;

/**
 * Salience the analyzer would measure for an ideal harmonic tone at every MIDI note of the
 * salience range (same window, FFT size and harmonic summation as `StreamAnalyzer`), normalised to
 * max 1, plus their Gram matrix. Built once, lazily (~60 small FFTs).
 */
export function salienceTemplates(): { templates: Float64Array[]; gram: Float64Array } {
  if (templateCache) return templateCache;
  const fft = new FFT(TEMPLATE_FFT);
  const win = tukey(TEMPLATE_WINDOW, TEMPLATE_TAPER);
  const salience = new HarmonicSalience(TEMPLATE_SAMPLE_RATE, TEMPLATE_FFT);
  const re = new Float32Array(TEMPLATE_FFT);
  const im = new Float32Array(TEMPLATE_FFT);
  const mags = new Float32Array(TEMPLATE_FFT / 2 + 1);
  const templates: Float64Array[] = [];
  for (let i = 0; i < SALIENCE_SIZE; i++) {
    const f0 = 440 * Math.pow(2, (SALIENCE_MIN_MIDI + i - 69) / 12);
    re.fill(0);
    im.fill(0);
    for (let h = 1; h * f0 < TEMPLATE_MAX_PARTIAL_HZ * 1.04; h++) {
      const amp = Math.pow(h, -TEMPLATE_SLOPE);
      const w = (2 * Math.PI * h * f0) / TEMPLATE_SAMPLE_RATE;
      const phase = (h * 2.39996) % (2 * Math.PI); // golden-angle phases: no accidental peaks
      for (let n = 0; n < TEMPLATE_WINDOW; n++) re[n] += amp * Math.sin(w * n + phase);
    }
    for (let n = 0; n < TEMPLATE_WINDOW; n++) re[n] *= win[n];
    fft.forward(re, im);
    for (let k = 0; k < mags.length; k++) mags[k] = Math.hypot(re[k], im[k]);
    templates.push(Float64Array.from(salience.compute(mags)));
  }
  const gram = new Float64Array(SALIENCE_SIZE * SALIENCE_SIZE);
  for (let a = 0; a < SALIENCE_SIZE; a++) {
    for (let c = a; c < SALIENCE_SIZE; c++) {
      let v = 0;
      const ta = templates[a];
      const tc = templates[c];
      for (let i = 0; i < SALIENCE_SIZE; i++) v += ta[i] * tc[i];
      gram[a * SALIENCE_SIZE + c] = v;
      gram[c * SALIENCE_SIZE + a] = v;
    }
  }
  templateCache = { templates, gram };
  return templateCache;
}

/** NNLS fits of one detection's salience vector with note templates (cached per tone set). */
export class SalienceFit {
  private readonly energy: number;
  private readonly projection: Float64Array;
  private readonly cache = new Map<string, SolvedFit>();

  constructor(salience: ArrayLike<number>) {
    const { templates } = salienceTemplates();
    const s = new Float64Array(SALIENCE_SIZE);
    for (let i = 0; i < SALIENCE_SIZE; i++) {
      const v = i < salience.length ? salience[i] : 0;
      s[i] = Number.isFinite(v) && v > 0 ? v : 0;
    }
    let energy = 0;
    for (let i = 0; i < SALIENCE_SIZE; i++) energy += s[i] * s[i];
    this.energy = energy;
    this.projection = new Float64Array(SALIENCE_SIZE);
    for (let a = 0; a < SALIENCE_SIZE; a++) {
      let v = 0;
      const t = templates[a];
      for (let i = 0; i < SALIENCE_SIZE; i++) v += t[i] * s[i];
      this.projection[a] = v;
    }
  }

  /** Squared NNLS residual of the fit with these MIDI notes, relative to the energy (0..1). */
  residual(tones: readonly number[]): number {
    if (!(this.energy > 1e-12)) return 1;
    const solved = this.solve(tones);
    return solved ? solved.residual : 1;
  }

  /** The salience vector the NNLS fit with these MIDI notes explains (zeros for no notes). */
  fitted(tones: readonly number[]): Float64Array {
    const solved = this.solve(tones);
    if (!solved) return new Float64Array(SALIENCE_SIZE);
    if (!solved.fitted) {
      const { templates } = salienceTemplates();
      const out = new Float64Array(SALIENCE_SIZE);
      solved.idx.forEach((note, r) => {
        const weight = solved.x[r];
        if (weight <= 0) return;
        const template = templates[note];
        for (let i = 0; i < SALIENCE_SIZE; i++) out[i] += weight * template[i];
      });
      solved.fitted = out;
    }
    return solved.fitted;
  }

  private solve(tones: readonly number[]): SolvedFit | null {
    const idx = [...new Set(tones.map((t) => Math.round(t) - SALIENCE_MIN_MIDI))]
      .filter((i) => i >= 0 && i < SALIENCE_SIZE)
      .sort((a, b) => a - b);
    if (idx.length === 0) return null;
    const key = idx.join(',');
    const cached = this.cache.get(key);
    if (cached) return cached;
    const { gram } = salienceTemplates();
    const k = idx.length;
    const g = new Float64Array(k * k);
    const b = new Float64Array(k);
    for (let r = 0; r < k; r++) {
      b[r] = this.projection[idx[r]];
      for (let c = 0; c < k; c++) g[r * k + c] = gram[idx[r] * SALIENCE_SIZE + idx[c]];
    }
    const x = nnls(g, b, k);
    let r2 = this.energy;
    for (let r = 0; r < k; r++) {
      r2 -= 2 * x[r] * b[r];
      for (let c = 0; c < k; c++) r2 += x[r] * g[r * k + c] * x[c];
    }
    const residual = this.energy > 1e-12 ? Math.min(1, Math.max(0, r2 / this.energy)) : 1;
    const solved: SolvedFit = { idx, x, residual, fitted: null };
    this.cache.set(key, solved);
    return solved;
  }
}

interface SolvedFit {
  /** Template indices (MIDI - SALIENCE_MIN_MIDI), ascending. */
  idx: number[];
  /** NNLS weights, one per index. */
  x: Float64Array;
  residual: number;
  fitted: Float64Array | null;
}

const fitCache = new WeakMap<DetectedOnset, { salience: number[]; fit: SalienceFit }>();

function salienceFitFor(onset: DetectedOnset): SalienceFit {
  const hit = fitCache.get(onset);
  if (hit?.salience === onset.salience) return hit.fit;
  const fit = new SalienceFit(onset.salience);
  fitCache.set(onset, { salience: onset.salience, fit });
  return fit;
}

/**
 * Lawson–Hanson non-negative least squares on the normal equations: minimise
 * x'Gx - 2b'x subject to x >= 0, for a small symmetric positive semi-definite G (k x k).
 */
export function nnls(gram: Float64Array, b: Float64Array, k: number): Float64Array {
  const x = new Float64Array(k);
  const passive = new Uint8Array(k);
  const w = new Float64Array(k);
  const tol = 1e-10 * (1 + Math.max(0, ...Array.from(b, Math.abs)));
  const gradient = (): void => {
    for (let r = 0; r < k; r++) {
      let v = b[r];
      for (let c = 0; c < k; c++) v -= gram[r * k + c] * x[c];
      w[r] = v;
    }
  };
  gradient();
  for (let outer = 0; outer < 3 * k + 3; outer++) {
    let j = -1;
    let best = tol;
    for (let r = 0; r < k; r++) {
      if (!passive[r] && w[r] > best) {
        best = w[r];
        j = r;
      }
    }
    if (j < 0) break;
    passive[j] = 1;
    for (let inner = 0; inner < 3 * k + 3; inner++) {
      const z = solvePassive(gram, b, passive, k);
      if (z === null) {
        passive[j] = 0;
        break;
      }
      let ok = true;
      for (let r = 0; r < k; r++) if (passive[r] && z[r] <= 0) ok = false;
      if (ok) {
        x.set(z);
        break;
      }
      let alpha = 1;
      for (let r = 0; r < k; r++) {
        if (passive[r] && z[r] <= 0) {
          const denom = x[r] - z[r];
          if (denom > 0) alpha = Math.min(alpha, x[r] / denom);
        }
      }
      for (let r = 0; r < k; r++) {
        if (!passive[r]) continue;
        x[r] += alpha * (z[r] - x[r]);
        if (x[r] <= 1e-12) {
          x[r] = 0;
          passive[r] = 0;
        }
      }
    }
    gradient();
  }
  return x;
}

/** Solves the passive-set normal equations by Cholesky; null when singular. */
function solvePassive(
  gram: Float64Array,
  b: Float64Array,
  passive: Uint8Array,
  k: number
): Float64Array | null {
  const idx: number[] = [];
  for (let r = 0; r < k; r++) if (passive[r]) idx.push(r);
  const p = idx.length;
  const l = new Float64Array(p * p);
  for (let r = 0; r < p; r++) {
    for (let c = 0; c <= r; c++) {
      let v = gram[idx[r] * k + idx[c]];
      for (let m = 0; m < c; m++) v -= l[r * p + m] * l[c * p + m];
      if (r === c) {
        if (!(v > 1e-12)) return null;
        l[r * p + r] = Math.sqrt(v);
      } else {
        l[r * p + c] = v / l[c * p + c];
      }
    }
  }
  const y = new Float64Array(p);
  for (let r = 0; r < p; r++) {
    let v = b[idx[r]];
    for (let m = 0; m < r; m++) v -= l[r * p + m] * y[m];
    y[r] = v / l[r * p + r];
  }
  const sol = new Float64Array(p);
  for (let r = p - 1; r >= 0; r--) {
    let v = y[r];
    for (let m = r + 1; m < p; m++) v -= l[m * p + r] * sol[m];
    sol[r] = v / l[r * p + r];
  }
  const z = new Float64Array(k);
  idx.forEach((r, n) => (z[r] = sol[n]));
  return z;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export function salienceAt(onset: DetectedOnset, midi: number): number {
  return salienceValue(onset.salience, midi);
}

function salienceValue(salience: ArrayLike<number>, midi: number): number {
  const m = Math.round(midi);
  if (m < SALIENCE_MIN_MIDI || m > SALIENCE_MAX_MIDI) return 0;
  const value = salience[m - SALIENCE_MIN_MIDI];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function maxSalience(onset: DetectedOnset): number {
  let max = 0;
  const n = Math.min(SALIENCE_SIZE, onset.salience.length);
  for (let i = 0; i < n; i++) {
    const v = onset.salience[i];
    if (Number.isFinite(v) && v > max) max = v;
  }
  return max;
}

function finiteOrNull(value: number | null): number | null {
  return value !== null && Number.isFinite(value) ? value : null;
}

function uniqueRounded(values: readonly number[]): number[] {
  return [...new Set(values.map((v) => Math.round(v)))].sort((a, b) => a - b);
}

function without(values: readonly number[], removed: readonly number[]): number[] {
  return values.filter((v) => !removed.includes(v));
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
