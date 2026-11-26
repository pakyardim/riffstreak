import {
  DEFAULT_MATCH_OPTIONS,
  type DetectedOnset,
  type ExpectedEvent,
  type ExtraNote,
  type MatchOptions,
  type NoteResult,
} from '../types';
import { checkPitch } from './matching';
import {
  clamp,
  type GlideStep,
  isGlideReturn,
  lowerBoundNumeric,
  median,
  resolveMatchOptions,
  roundedMidiOrNull,
  theilSenSlope,
  upperBoundNumeric,
  verdictRank,
} from './internal';
import { buildMatchedResult, buildMissedResult } from './results';

export interface OfflineDetection {
  /** Real ms since the user pressed start. */
  timeMs: number;
  onset: DetectedOnset;
}

export interface OfflineAlignment {
  /** One result per expected event (pass 0), in playback order. */
  results: NoteResult[];
  /** Detections that matched no event. `songMs` is mapped onto the song timeline. */
  extras: ExtraNote[];
  /** Reference duration / played duration (0.8 = played 20 % slower). */
  tempoRatio: number;
}

// Alignment costs (minimised). Skip + insert (2.0) is the price of leaving an event/detection pair
// unmatched, so a wrong-pitch match only wins when its timing is close.
const MISSED_COST = 1;
const EXTRA_COST = 1;
const WRONG_PITCH_COST = 1.2;
const PARTIAL_BASE_COST = 0.4;
const PARTIAL_MISSING_COST = 0.6;
const PITCH_CHANGE_ON_PICKED_COST = 0.4;
/** Wrong-pitch / partial pitch change on a picked event: 1.2 + 0.5 < skip + insert (2). */
const PITCH_CHANGE_WRONG_ON_PICKED_COST = 0.5;
/** Coarse pass: timing only breaks ties (max 0.5) because the initial time map is rough. */
const COARSE_TIMING_WEIGHT = 0.5;
const COARSE_TAU_SHARE = 0.05;
const COARSE_TAU_MIN_MS = 400;
const COARSE_TAU_MAX_MS = 5000;
/** Fine passes: quadratic timing cost in hit windows, capped. */
const FINE_TIMING_CAP = 4;
const REFINE_ITERATIONS = 2;
// Memory guard: full matrix up to 4M cells (~4 MB traceback), otherwise a band around the fit.
const FULL_MATRIX_MAX_CELLS = 4_000_000;
const BAND_CELL_BUDGET = 8_000_000;
const MIN_BAND_HALF_WIDTH = 48;
// Time-map fitting.
const MIN_TEMPO_SLOPE = 0.2;
const MAX_TEMPO_SLOPE = 5;
const LOCAL_NEIGHBOURS = 16;
const LOCAL_SLOPE_FREEDOM = 1.5;
const ROBUST_ITERATIONS = 2;
const ROBUST_MIN_SCALE_MS = 5;
const MIN_LOCAL_FIT_PAIRS = 4;

const MOVE_DIAG = 0;
const MOVE_UP = 1; // event skipped (missed)
const MOVE_LEFT = 2; // detection skipped (extra)

/**
 * Free-mode alignment of a whole take against the expected events.
 *
 * 1. Global sequence alignment (Needleman–Wunsch style DP) with pitch costs (score-informed
 *    `checkPitch` semantics), a missed-note (skip) cost and an extra-note (insert) cost. A first
 *    coarse pass maps the take onto the song with a naive linear stretch and lets pitch dominate.
 * 2. Robust time-map fit over the matched pairs: Theil–Sen for the global tempo, then a robust
 *    local linear fit (LOWESS with bisquare re-weighting) that follows gradual tempo drift.
 * 3. Fine passes re-align with a timing cost against the fitted map, then refit.
 *
 * `timingOffsetMs` is the deviation of each played onset from the local fit (real ms), so a steady
 * player who is slower or faster than the reference is not penalised, while single rushed or
 * dragged notes are. Matches deviating more than `hitWindowMs` from the fit become missed + extra.
 * `playedSongMs` / extra `songMs` map detection times onto the song timeline with the global fit.
 *
 * O(n·m) time, O(n·m) bytes of traceback up to 4M cells, banded beyond that.
 */
export function alignOffline(
  events: ExpectedEvent[],
  detections: OfflineDetection[],
  options?: Partial<MatchOptions>
): OfflineAlignment {
  const opts = resolveMatchOptions(DEFAULT_MATCH_OPTIONS, options);
  const evs = events
    .filter((e) => Number.isFinite(e.timeMs))
    .sort((a, b) => a.timeMs - b.timeMs || a.id - b.id);
  const dets = detections
    .filter((d) => Number.isFinite(d.timeMs))
    .sort((a, b) => a.timeMs - b.timeMs);

  if (evs.length === 0) {
    return {
      results: [],
      extras: dets.map((d) => ({
        songMs: d.timeMs,
        midi: roundedMidiOrNull(d.onset.pitchMidi),
        pass: 0,
      })),
      tempoRatio: 1,
    };
  }
  if (dets.length === 0) {
    return { results: evs.map((e) => buildMissedResult(e, 0)), extras: [], tempoRatio: 1 };
  }

  const refTimes = Float64Array.from(evs, (e) => e.timeMs);
  const detTimes = Float64Array.from(dets, (d) => d.timeMs);
  const model = new PairCostModel(evs, dets, opts);
  const naive = naiveLine(refTimes, detTimes);

  const playedSpan = detTimes[detTimes.length - 1] - detTimes[0];
  const coarseTau = clamp(COARSE_TAU_SHARE * playedSpan, COARSE_TAU_MIN_MS, COARSE_TAU_MAX_MS);
  let pairOf = alignSequences(model, predictAll(naive, refTimes), detTimes, {
    tau: coarseTau,
    coarse: true,
  });
  let fit = fitTimeMap(pairOf, refTimes, detTimes, model, naive);
  const fineTau = Math.max(1, opts.hitWindowMs);
  for (let iter = 0; iter < REFINE_ITERATIONS; iter++) {
    pairOf = alignSequences(model, predictAll(fit, refTimes), detTimes, {
      tau: fineTau,
      coarse: false,
    });
    fit = fitTimeMap(pairOf, refTimes, detTimes, model, fit.global);
  }

  const usedDetection = new Uint8Array(dets.length);
  const paired = new Uint8Array(dets.length);
  for (let i = 0; i < evs.length; i++) if (pairOf[i] >= 0) paired[pairOf[i]] = 1;
  const results: NoteResult[] = [];
  const toSongMs = (t: number): number => (t - fit.global.a) / fit.global.b;
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    const j = pairOf[i];
    if (j < 0 || (!e.isLegato && isBendReturn(dets, j, paired, opts.pitchToleranceSemitones))) {
      results.push(buildMissedResult(e, 0));
      continue;
    }
    const residual = detTimes[j] - fit.predict(refTimes[i]);
    if (Math.abs(residual) > opts.hitWindowMs) {
      results.push(buildMissedResult(e, 0));
      continue;
    }
    usedDetection[j] = 1;
    const check = checkPitch(e, dets[j].onset, opts);
    results.push(buildMatchedResult(e, 0, check, residual, toSongMs(detTimes[j]), opts));
  }
  const extras: ExtraNote[] = [];
  for (let j = 0; j < dets.length; j++) {
    if (usedDetection[j]) continue;
    extras.push({
      songMs: toSongMs(detTimes[j]),
      midi: roundedMidiOrNull(dets[j].onset.pitchMidi),
      pass: 0,
    });
  }
  return { results, extras, tempoRatio: 1 / fit.global.b };
}

/** Earlier detections handed to `isGlideReturn` (same bound as the realtime matcher). */
const GLIDE_HISTORY = 16;

/**
 * A pitch-change onset that brings the ringing note back to its picked pitch after glide steps
 * that matched no event (bend / vibrato release) is not a new note, so it never satisfies a picked
 * event. Same rule as the realtime matcher (`isGlideReturn`); "matched" means paired by the DP.
 */
function isBendReturn(
  dets: OfflineDetection[],
  j: number,
  paired: Uint8Array,
  tol: number
): boolean {
  const previous: GlideStep[] = [];
  for (let k = Math.max(0, j - GLIDE_HISTORY); k < j; k++) {
    const o = dets[k].onset;
    previous.push({
      kind: o.kind,
      pitchMidi: o.pitchMidi,
      strength: o.strength,
      timeMs: dets[k].timeMs,
      assigned: paired[k] === 1,
    });
  }
  const o = dets[j].onset;
  return isGlideReturn(
    previous,
    { kind: o.kind, pitchMidi: o.pitchMidi, strength: o.strength, timeMs: dets[j].timeMs },
    tol
  );
}

// ---------------------------------------------------------------------------
// Pitch costs
// ---------------------------------------------------------------------------

/**
 * Pitch costs with exactly the `checkPitch` rules. Events with the same notes share one signature,
 * and each (signature, detection) verdict is computed once and cached, so the DP inner loop is
 * table lookups after the first visit.
 */
class PairCostModel {
  readonly n: number;
  readonly m: number;
  private readonly opts: MatchOptions;
  private readonly dets: OfflineDetection[];
  private readonly legato: Uint8Array;
  private readonly pitchChange: Uint8Array;
  /** Signature index per event; -1 = always a hit (percussive / no notes / ignorePitch). */
  private readonly signatureOf: Int32Array;
  private readonly signatureEvents: ExpectedEvent[] = [];
  /** Per signature, per detection: verdict rank + 1 (0 = not computed yet). */
  private readonly rankCache: Uint8Array[] = [];
  private readonly ratioCache: Float32Array[] = [];

  constructor(evs: ExpectedEvent[], dets: OfflineDetection[], opts: MatchOptions) {
    this.n = evs.length;
    this.m = dets.length;
    this.opts = opts;
    this.dets = dets;
    this.legato = Uint8Array.from(evs, (e) => (e.isLegato ? 1 : 0));
    this.pitchChange = Uint8Array.from(dets, (d) => (d.onset.kind === 'pitch-change' ? 1 : 0));
    const index = new Map<string, number>();
    this.signatureOf = Int32Array.from(evs, (e) => {
      if (opts.ignorePitch || e.isPercussive || e.notes.length === 0) return -1;
      const key = e.notes
        .map(
          (note) => `${Math.round(note.midi)}${note.isDead ? 'x' : ''}${note.isHarmonic ? 'h' : ''}`
        )
        .sort()
        .join(',');
      let sig = index.get(key);
      if (sig === undefined) {
        sig = this.signatureEvents.length;
        index.set(key, sig);
        this.signatureEvents.push(e);
        this.rankCache.push(new Uint8Array(dets.length));
        this.ratioCache.push(new Float32Array(dets.length));
      }
      return sig;
    });
  }

  /** 0 = hit, 1 = partial chord, 2 = wrong pitch (same rules as `checkPitch`). */
  rank(i: number, j: number): number {
    return this.lookup(i, j).rank;
  }

  /**
   * Pitch part of the match cost. A pitch-change onset (no attack) on a picked event costs extra;
   * with the wrong pitch it is still allowed (an inhibited attack of a wrong note), but only
   * matched when nothing better fits.
   */
  cost(i: number, j: number): number {
    const { rank, ratio } = this.lookup(i, j);
    let cost: number;
    if (rank === 0) cost = 0;
    else if (rank === 1) cost = PARTIAL_BASE_COST + PARTIAL_MISSING_COST * (1 - ratio);
    else cost = WRONG_PITCH_COST;
    if (this.pitchChange[j] && !this.legato[i]) {
      cost += rank === 0 ? PITCH_CHANGE_ON_PICKED_COST : PITCH_CHANGE_WRONG_ON_PICKED_COST;
    }
    return cost;
  }

  private lookup(i: number, j: number): { rank: number; ratio: number } {
    const sig = this.signatureOf[i];
    if (sig < 0) return { rank: 0, ratio: 1 };
    const ranks = this.rankCache[sig];
    if (ranks[j] === 0) {
      const check = checkPitch(this.signatureEvents[sig], this.dets[j].onset, this.opts);
      ranks[j] = verdictRank(check.verdict) + 1;
      this.ratioCache[sig][j] = check.ratio ?? (check.total > 0 ? check.matched / check.total : 0);
    }
    return { rank: ranks[j] - 1, ratio: this.ratioCache[sig][j] };
  }
}

// ---------------------------------------------------------------------------
// Sequence alignment
// ---------------------------------------------------------------------------

interface TimingCostConfig {
  /** Timing scale (ms). */
  tau: number;
  coarse: boolean;
}

/**
 * Needleman–Wunsch style alignment (rows = events consumed, columns = detections consumed).
 * Returns, for every event, the index of its matched detection or -1.
 */
function alignSequences(
  model: PairCostModel,
  pred: Float64Array,
  detTimes: Float64Array,
  timing: TimingCostConfig
): Int32Array {
  const n = model.n;
  const m = model.m;
  const { lo, hi } = computeBand(pred, detTimes, n, m);

  const rowOffset = new Float64Array(n + 2);
  for (let r = 0; r <= n; r++) rowOffset[r + 1] = rowOffset[r] + (hi[r] - lo[r] + 1);
  const trace = new Uint8Array(rowOffset[n + 1]);

  const INF = Number.POSITIVE_INFINITY;
  let prev = new Float64Array(m + 1).fill(INF);
  let cur = new Float64Array(m + 1).fill(INF);

  // Row 0: only extras.
  for (let c = lo[0]; c <= hi[0]; c++) {
    prev[c] = c === 0 ? 0 : prev[c - 1] + EXTRA_COST;
    trace[rowOffset[0] + c - lo[0]] = MOVE_LEFT;
  }
  let prevLo = lo[0];
  let prevHi = hi[0];
  let staleLo = 1;
  let staleHi = 0;

  const invTau = 1 / timing.tau;
  for (let r = 1; r <= n; r++) {
    const i = r - 1;
    const l = lo[r];
    const h = hi[r];
    if (staleHi >= staleLo) cur.fill(INF, staleLo, staleHi + 1);
    const base = rowOffset[r] - l;
    const predicted = pred[i];
    for (let c = l; c <= h; c++) {
      let best = INF;
      let move = MOVE_UP;
      if (c >= 1 && c - 1 >= prevLo && c - 1 <= prevHi) {
        const pitchCost = model.cost(i, c - 1);
        if (pitchCost < INF) {
          const z = Math.abs(detTimes[c - 1] - predicted) * invTau;
          const timingCost = timing.coarse
            ? COARSE_TIMING_WEIGHT * Math.min(z * z, 1)
            : Math.min(z * z, FINE_TIMING_CAP);
          const v = prev[c - 1] + pitchCost + timingCost;
          if (v < best) {
            best = v;
            move = MOVE_DIAG;
          }
        }
      }
      if (c >= prevLo && c <= prevHi) {
        const v = prev[c] + MISSED_COST;
        if (v < best) {
          best = v;
          move = MOVE_UP;
        }
      }
      if (c > l) {
        const v = cur[c - 1] + EXTRA_COST;
        if (v < best) {
          best = v;
          move = MOVE_LEFT;
        }
      }
      cur[c] = best;
      trace[base + c] = move;
    }
    staleLo = prevLo;
    staleHi = prevHi;
    const swap = prev;
    prev = cur;
    cur = swap;
    prevLo = l;
    prevHi = h;
  }

  const pairOf = new Int32Array(n).fill(-1);
  let r = n;
  let c = m;
  while (r > 0 || c > 0) {
    if (r === 0) {
      c--;
      continue;
    }
    if (c < lo[r] || c > hi[r]) {
      // Outside the band (cannot happen with a connected band); treat as a missed event.
      r--;
      continue;
    }
    const move = trace[rowOffset[r] + c - lo[r]];
    if (move === MOVE_DIAG) {
      pairOf[r - 1] = c - 1;
      r--;
      c--;
    } else if (move === MOVE_UP) {
      r--;
    } else {
      c--;
    }
  }
  return pairOf;
}

/**
 * Column bounds per row. Full matrix when it fits the memory guard, otherwise a band of
 * detections around each event's predicted time, made monotone and connected.
 */
function computeBand(
  pred: Float64Array,
  detTimes: Float64Array,
  n: number,
  m: number
): { lo: Int32Array; hi: Int32Array } {
  const lo = new Int32Array(n + 1);
  const hi = new Int32Array(n + 1);
  if ((n + 1) * (m + 1) <= FULL_MATRIX_MAX_CELLS) {
    hi.fill(m);
    return { lo, hi };
  }
  const half = Math.max(MIN_BAND_HALF_WIDTH, Math.floor(BAND_CELL_BUDGET / (2 * (n + 1))));
  for (let r = 0; r <= n; r++) {
    const centre = r === 0 ? 0 : upperBoundNumeric(detTimes, pred[r - 1]);
    lo[r] = Math.max(0, centre - half);
    hi[r] = Math.min(m, centre + half);
  }
  lo[0] = 0;
  hi[n] = m;
  for (let r = 1; r <= n; r++) {
    lo[r] = Math.max(lo[r], lo[r - 1]);
    hi[r] = Math.max(hi[r], hi[r - 1]);
    // Connectivity: the first cell of a row must be reachable from the previous row.
    lo[r] = Math.min(lo[r], hi[r - 1] + 1, hi[r]);
  }
  return { lo, hi };
}

// ---------------------------------------------------------------------------
// Time-map fitting (reference ms -> played ms)
// ---------------------------------------------------------------------------

interface Line {
  a: number;
  b: number;
}

interface TimeMap {
  global: Line;
  predict(refMs: number): number;
}

function predictAll(map: TimeMap | Line, refTimes: Float64Array): Float64Array {
  const out = new Float64Array(refTimes.length);
  if ('predict' in map) {
    for (let i = 0; i < refTimes.length; i++) out[i] = map.predict(refTimes[i]);
  } else {
    for (let i = 0; i < refTimes.length; i++) out[i] = map.a + map.b * refTimes[i];
  }
  return out;
}

/** Stretch the reference span onto the played span (first to last onset). */
function naiveLine(refTimes: Float64Array, detTimes: Float64Array): Line {
  const refSpan = refTimes[refTimes.length - 1] - refTimes[0];
  const detSpan = detTimes[detTimes.length - 1] - detTimes[0];
  const b =
    refSpan > 0 && detSpan > 0 ? clamp(detSpan / refSpan, MIN_TEMPO_SLOPE, MAX_TEMPO_SLOPE) : 1;
  return { a: detTimes[0] - b * refTimes[0], b };
}

function fitTimeMap(
  pairOf: Int32Array,
  refTimes: Float64Array,
  detTimes: Float64Array,
  model: PairCostModel,
  fallback: Line
): TimeMap {
  const all: number[] = [];
  const hits: number[] = [];
  for (let i = 0; i < pairOf.length; i++) {
    const j = pairOf[i];
    if (j < 0) continue;
    all.push(i);
    if (model.rank(i, j) === 0) hits.push(i);
  }
  const chosen = hits.length >= Math.max(2, 0.3 * all.length) ? hits : all;
  const xs = Float64Array.from(chosen, (i) => refTimes[i]);
  const ys = Float64Array.from(chosen, (i) => detTimes[pairOf[i]]);

  let global: Line = fallback;
  if (chosen.length >= 2) {
    const slope = theilSenSlope(xs, ys, 1);
    if (slope !== null && Number.isFinite(slope) && slope > 0) {
      const b = clamp(slope, MIN_TEMPO_SLOPE, MAX_TEMPO_SLOPE);
      const intercepts: number[] = [];
      for (let k = 0; k < xs.length; k++) intercepts.push(ys[k] - b * xs[k]);
      global = { a: median(intercepts), b };
    }
  } else if (chosen.length === 1) {
    global = { a: ys[0] - fallback.b * xs[0], b: fallback.b };
  }

  if (chosen.length < MIN_LOCAL_FIT_PAIRS) {
    const line = global;
    return { global: line, predict: (x) => line.a + line.b * x };
  }
  const local = new RobustLocalFit(xs, ys, global, Math.min(LOCAL_NEIGHBOURS, chosen.length));
  return { global, predict: (x) => local.evaluate(x) };
}

/**
 * LOWESS-style robust local linear fit: tricube-weighted least squares over the nearest pairs,
 * re-weighted with bisquare weights of the residuals so isolated timing errors do not bend the
 * fit. Local slopes are kept within ×/÷1.5 of the global slope.
 */
class RobustLocalFit {
  private readonly robustness: Float64Array;

  constructor(
    private readonly xs: Float64Array,
    private readonly ys: Float64Array,
    private readonly global: Line,
    private readonly neighbours: number
  ) {
    this.robustness = new Float64Array(xs.length).fill(1);
    const residuals = new Float64Array(xs.length);
    for (let iter = 0; iter < ROBUST_ITERATIONS; iter++) {
      for (let k = 0; k < xs.length; k++) residuals[k] = ys[k] - this.evaluate(xs[k]);
      const abs = Array.from(residuals, (v) => Math.abs(v));
      const scale = 6 * Math.max(median(abs), ROBUST_MIN_SCALE_MS);
      for (let k = 0; k < xs.length; k++) {
        const u = residuals[k] / scale;
        this.robustness[k] = Math.abs(u) < 1 ? (1 - u * u) * (1 - u * u) : 0;
      }
    }
  }

  evaluate(x: number): number {
    const xs = this.xs;
    const n = xs.length;
    const q = Math.min(this.neighbours, n);
    let left = lowerBoundNumeric(xs, x);
    let right = left; // window [left, right)
    while (right - left < q) {
      if (left <= 0) right++;
      else if (right >= n) left--;
      else if (x - xs[left - 1] <= xs[right] - x) left--;
      else right++;
    }
    const maxDist = Math.max(x - xs[left], xs[right - 1] - x, 0);
    const h = maxDist > 0 ? maxDist * 1.15 : 1;
    let sw = 0;
    let swx = 0;
    let swy = 0;
    let swxx = 0;
    let swxy = 0;
    // x is centred on the evaluation point and y detrended by the global line, so the sums stay
    // small (numerically stable) and the fitted slope is relative to the global slope.
    const a = this.global.a;
    const b = this.global.b;
    const yRef = a + b * x;
    for (let k = left; k < right; k++) {
      const xv = xs[k] - x;
      const d = Math.abs(xv) / h;
      if (d >= 1) continue;
      const t = 1 - d * d * d;
      const w = t * t * t * this.robustness[k];
      if (w <= 0) continue;
      const yv = this.ys[k] - (a + b * xs[k]);
      sw += w;
      swx += w * xv;
      swy += w * yv;
      swxx += w * xv * xv;
      swxy += w * xv * yv;
    }
    if (sw <= 1e-12) return yRef;
    const mx = swx / sw;
    const my = swy / sw;
    const varX = swxx / sw - mx * mx;
    const covXY = swxy / sw - mx * my;
    let slope = varX > 1 ? covXY / varX : 0;
    // `slope` is relative to the global line here; bound the absolute local slope.
    slope = clamp(slope + b, b / LOCAL_SLOPE_FREEDOM, b * LOCAL_SLOPE_FREEDOM) - b;
    return yRef + my - slope * mx;
  }
}
