/**
 * Harmonic salience: "how strongly is MIDI note m present?" for every note of the salience
 * range SALIENCE_MIN_MIDI..SALIENCE_MAX_MIDI, by harmonic summation over a magnitude spectrum.
 *
 * s(f0) = sum_h h^-p * |X(h f0)| over ALL harmonics below `maxPartialHz` (not a fixed count):
 * a low note collects more partials than its own octave, which is what makes a played E2
 * outrank E3 even when its fundamental is weak (pick position, small speakers). Each partial is
 * looked up as the maximum of the interpolated spectrum in a narrow window around h * f0 that
 * leans sharp for high harmonics (string inharmonicity) but never reaches half way to the next
 * partial. For a chord, every chord tone collects its own partials exactly while its semitone
 * neighbours only touch the flanks of other partials, so chord tones stand out above them.
 *
 * Measured on Karplus-Strong chords (E, A, G, C, D, Am, E5; clean and distorted) with a 2048
 * sample Tukey(0.25) window zero padded to 4096 at 48 kHz, about 99 % of chord tones beat both
 * semitone neighbours, and single notes C2..C6 rank first in all cases. Iterative
 * cancellation (Klapuri) was evaluated and rejected: with the ~43 ms windows the latency budget
 * allows, cancelling a note also wipes the octave / fifth related chord tones.
 */
import { SALIENCE_MAX_MIDI, SALIENCE_MIN_MIDI, SALIENCE_SIZE } from '../types';
import { midiToHz } from './pitch';

export interface HarmonicSalienceOptions {
  /** Partials above this frequency are ignored. Default 5000 Hz (capped at 0.45 * sampleRate). */
  maxPartialHz?: number;
  /** Maximum number of harmonics per candidate. Default 64. */
  maxHarmonics?: number;
  /** Weight of harmonic h is h^-weightDecay. Default 0.4. */
  weightDecay?: number;
  /** Half-width (semitones) of the search window around each harmonic. Default 0.08. */
  toleranceSemitones?: number;
  /** Extra sharp-side tolerance in semitones per h^2 (string inharmonicity). Default 0.0012. */
  inharmonicity?: number;
}

/**
 * Harmonic summation over a magnitude spectrum of `fftSize / 2 + 1` bins (any window, any zero
 * padding). Lookup tables are built once; `compute` allocates only the returned array.
 */
export class HarmonicSalience {
  readonly sampleRate: number;
  readonly fftSize: number;
  private readonly bins: number;
  /** Start index into the per-partial tables for note m; partial count = start[m+1]-start[m]. */
  private readonly start: Int32Array;
  private readonly binLo: Float64Array;
  private readonly binHi: Float64Array;
  private readonly weight: Float64Array;
  private readonly raw: Float64Array;

  constructor(sampleRate: number, fftSize: number, options: HarmonicSalienceOptions = {}) {
    if (!(sampleRate > 0) || !(fftSize >= 16)) {
      throw new RangeError('HarmonicSalience: invalid sampleRate or fftSize');
    }
    this.sampleRate = sampleRate;
    this.fftSize = fftSize;
    this.bins = (fftSize >> 1) + 1;
    const maxPartialHz = Math.min(options.maxPartialHz ?? 5000, sampleRate * 0.45);
    const maxHarmonics = Math.max(1, Math.round(options.maxHarmonics ?? 64));
    const decay = options.weightDecay ?? 0.4;
    const tol = options.toleranceSemitones ?? 0.08;
    const inharm = options.inharmonicity ?? 0.0012;
    const binHz = sampleRate / fftSize;

    this.start = new Int32Array(SALIENCE_SIZE + 1);
    let total = 0;
    for (let m = 0; m < SALIENCE_SIZE; m++) {
      this.start[m] = total;
      const f0 = midiToHz(SALIENCE_MIN_MIDI + m);
      total += Math.max(1, Math.min(maxHarmonics, Math.floor(maxPartialHz / f0)));
    }
    this.start[SALIENCE_SIZE] = total;
    this.binLo = new Float64Array(total);
    this.binHi = new Float64Array(total);
    this.weight = new Float64Array(total);
    for (let m = 0; m < SALIENCE_SIZE; m++) {
      const f0 = midiToHz(SALIENCE_MIN_MIDI + m);
      const count = this.start[m + 1] - this.start[m];
      for (let i = 0; i < count; i++) {
        const h = i + 1;
        const f = f0 * h;
        const idx = this.start[m] + i;
        // Never let a search window reach half way to the next / previous partial.
        const maxReach = 0.45 * 12 * Math.log2((h + 1) / h);
        const below = Math.min(tol, maxReach);
        const above = Math.min(tol + inharm * h * h, maxReach);
        this.binLo[idx] = (f * Math.pow(2, -below / 12)) / binHz;
        this.binHi[idx] = (f * Math.pow(2, above / 12)) / binHz;
        this.weight[idx] = Math.pow(h, -decay);
      }
    }
    this.raw = new Float64Array(SALIENCE_SIZE);
  }

  /** Lowest MIDI note covered (inclusive). */
  get minMidi(): number {
    return SALIENCE_MIN_MIDI;
  }

  /** Highest MIDI note covered (inclusive). */
  get maxMidi(): number {
    return SALIENCE_MAX_MIDI;
  }

  /**
   * Salience for MIDI SALIENCE_MIN_MIDI..SALIENCE_MAX_MIDI (length SALIENCE_SIZE), normalised so
   * the maximum is 1. All zeros when the spectrum is empty.
   */
  compute(magnitudes: Float32Array): number[] {
    const out = new Array<number>(SALIENCE_SIZE).fill(0);
    this.computeInto(magnitudes, out);
    return out;
  }

  /**
   * Allocation-free variant: writes the normalised salience into `out` (length >= SALIENCE_SIZE)
   * and returns the un-normalised maximum (0 when silent; `out` then holds zeros).
   */
  computeInto(magnitudes: Float32Array, out: Float32Array | number[]): number {
    const bins = Math.min(magnitudes.length, this.bins);
    const raw = this.raw;
    let max = 0;
    for (let m = 0; m < SALIENCE_SIZE; m++) {
      let s = 0;
      const end = this.start[m + 1];
      for (let idx = this.start[m]; idx < end; idx++) {
        s += this.weight[idx] * peakInRange(magnitudes, this.binLo[idx], this.binHi[idx], bins);
      }
      raw[m] = s;
      if (s > max) max = s;
    }
    if (!(max > 1e-12)) {
      for (let m = 0; m < SALIENCE_SIZE; m++) out[m] = 0;
      return 0;
    }
    const inv = 1 / max;
    for (let m = 0; m < SALIENCE_SIZE; m++) out[m] = raw[m] * inv;
    return max;
  }
}

/** Linear interpolation of `spec` at fractional bin `x` (0 outside the spectrum). */
function interp(spec: Float32Array, x: number, bins: number): number {
  const i = Math.floor(x);
  if (i < 0 || i >= bins) return 0;
  const a = spec[i] > 0 ? spec[i] : 0;
  if (i === bins - 1) return a;
  const b = spec[i + 1] > 0 ? spec[i + 1] : 0;
  const f = x - i;
  return a * (1 - f) + b * f;
}

/** Maximum of the (linearly interpolated) spectrum over the fractional bin range [lo, hi]. */
function peakInRange(spec: Float32Array, lo: number, hi: number, bins: number): number {
  let best = interp(spec, lo, bins);
  const b = interp(spec, hi, bins);
  if (b > best) best = b;
  const first = Math.max(0, Math.ceil(lo));
  const last = Math.min(bins - 1, Math.floor(hi));
  for (let k = first; k <= last; k++) if (spec[k] > best) best = spec[k];
  return best;
}
