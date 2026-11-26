/**
 * Monophonic pitch detection with the McLeod Pitch Method (MPM).
 *
 * P. McLeod & G. Wyvill, "A smarter way to find pitch" (ICMC 2005):
 * normalised square difference function NSDF(tau) = 2 r(tau) / m(tau) where r is the
 * (type II) autocorrelation and m(tau) = sum(x_j^2 + x_{j+tau}^2). r is computed through the
 * FFT (zero padded, so it is the linear and not the circular autocorrelation), m incrementally.
 * The pitch is the first "key maximum" of the NSDF that reaches `cutoff * highest key maximum`,
 * refined by parabolic interpolation.
 */
import { FFT, nextPowerOfTwo } from './fft';

export function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export interface PitchDetectOptions {
  /** Lowest fundamental searched for. Default 55 Hz. */
  minHz?: number;
  /** Highest fundamental searched for. Default 1600 Hz. */
  maxHz?: number;
  /** Minimum NSDF peak value (0..1) to accept a pitch. Default 0.6. */
  clarityThreshold?: number;
}

export interface PitchEstimate {
  hz: number;
  /** Fractional MIDI note number. */
  midi: number;
  /** NSDF value at the chosen peak, 0..1 (1 = perfectly periodic). */
  clarity: number;
}

export const DEFAULT_PITCH_MIN_HZ = 55;
export const DEFAULT_PITCH_MAX_HZ = 1600;
export const DEFAULT_CLARITY_THRESHOLD = 0.6;

/** Key maxima below this fraction of the best one are ignored (MPM "k" constant). */
const MPM_CUTOFF = 0.9;
/** Key maxima whose value is below this are never candidates (noise). */
const MPM_SMALL_CUTOFF = 0.3;
/** Never use lags beyond this fraction of the frame (too few overlapping samples). */
const MAX_LAG_FRACTION = 2 / 3;

/**
 * Reusable MPM detector. All buffers are preallocated for frames up to `maxFrameSize`
 * samples; `detect` does not allocate. Results are left in `hz`, `midi`, `clarity`.
 */
export class McLeodPitchDetector {
  readonly maxFrameSize: number;
  hz = 0;
  midi = 0;
  clarity = 0;

  private readonly fft: FFT;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly x: Float64Array;
  private readonly nsdf: Float64Array;
  private readonly keyTau: Int32Array;
  private readonly keyValue: Float64Array;
  /** Number of valid NSDF lags from the last `detect` call. */
  private nsdfLength = 0;

  constructor(maxFrameSize: number) {
    if (!Number.isInteger(maxFrameSize) || maxFrameSize < 16) {
      throw new RangeError(`maxFrameSize must be an integer >= 16, got ${maxFrameSize}`);
    }
    this.maxFrameSize = maxFrameSize;
    const fftSize = nextPowerOfTwo(2 * maxFrameSize);
    this.fft = new FFT(fftSize);
    this.re = new Float32Array(fftSize);
    this.im = new Float32Array(fftSize);
    this.x = new Float64Array(maxFrameSize);
    this.nsdf = new Float64Array(maxFrameSize);
    this.keyTau = new Int32Array(maxFrameSize >> 1);
    this.keyValue = new Float64Array(maxFrameSize >> 1);
  }

  /**
   * Detects the pitch of `samples[offset .. offset + length)`.
   * Returns true when a pitch with clarity >= `clarityThreshold` was found.
   * `clarity` is set even when the pitch is rejected (0 if nothing periodic was found).
   */
  detect(
    samples: Float32Array,
    offset: number,
    length: number,
    sampleRate: number,
    minHz = DEFAULT_PITCH_MIN_HZ,
    maxHz = DEFAULT_PITCH_MAX_HZ,
    clarityThreshold = DEFAULT_CLARITY_THRESHOLD
  ): boolean {
    this.hz = 0;
    this.midi = 0;
    this.clarity = 0;
    this.nsdfLength = 0;
    const n = Math.min(length, this.maxFrameSize, samples.length - offset);
    if (n < 16) return false;

    // Key maxima are collected at all lags (so a pitch above maxHz is rejected instead of being
    // reported as its sub-octave); maxHz only bounds the final result.
    const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
    const maxLag = Math.min(Math.ceil(sampleRate / minHz) + 1, Math.floor(n * MAX_LAG_FRACTION));
    if (maxLag <= minLag + 2) return false;

    // Copy and remove DC.
    const x = this.x;
    let mean = 0;
    for (let i = 0; i < n; i++) mean += samples[offset + i];
    mean /= n;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      const v = samples[offset + i] - mean;
      x[i] = v;
      energy += v * v;
    }
    if (energy < 1e-10 * n) return false;

    // Autocorrelation through the FFT (zero padded to fftSize >= 2n).
    const re = this.re;
    const im = this.im;
    const size = this.fft.size;
    for (let i = 0; i < n; i++) re[i] = x[i];
    re.fill(0, n, size);
    im.fill(0, 0, size);
    this.fft.forward(re, im);
    for (let k = 0; k < size; k++) {
      re[k] = re[k] * re[k] + im[k] * im[k];
      im[k] = 0;
    }
    // The power spectrum is real and even, so a forward transform equals N * inverse.
    this.fft.forward(re, im);
    const invSize = 1 / size;

    // NSDF with incremental m'(tau).
    const nsdf = this.nsdf;
    let m = 2 * energy;
    nsdf[0] = 1;
    for (let tau = 1; tau <= maxLag; tau++) {
      const a = x[tau - 1];
      const b = x[n - tau];
      m -= a * a + b * b;
      const r = re[tau] * invSize;
      nsdf[tau] = m > 1e-12 ? (2 * r) / m : 0;
    }
    this.nsdfLength = maxLag + 1;

    // Key maxima: the highest value between each positive-going and negative-going zero crossing.
    const keyTau = this.keyTau;
    const keyValue = this.keyValue;
    let keyCount = 0;
    let bestValue = 0;
    let t = 1;
    // Skip the zero-lag lobe.
    while (t < maxLag && nsdf[t] > 0) t++;
    while (t < maxLag && keyCount < keyTau.length) {
      while (t < maxLag && nsdf[t] <= 0) t++;
      let peakTau = -1;
      let peakValue = -Infinity;
      while (t < maxLag && nsdf[t] > 0) {
        const v = nsdf[t];
        if (v > peakValue && v >= nsdf[t - 1] && v >= nsdf[t + 1]) {
          peakValue = v;
          peakTau = t;
        }
        t++;
      }
      if (peakTau >= 0) {
        keyTau[keyCount] = peakTau;
        keyValue[keyCount] = peakValue;
        keyCount++;
        if (peakValue > bestValue) bestValue = peakValue;
      }
    }
    if (keyCount === 0 || bestValue < MPM_SMALL_CUTOFF) {
      this.clarity = Math.max(0, bestValue);
      return false;
    }
    let chosen = -1;
    const threshold = MPM_CUTOFF * bestValue;
    for (let i = 0; i < keyCount; i++) {
      if (keyValue[i] >= threshold) {
        chosen = keyTau[i];
        break;
      }
    }
    // Parabolic interpolation around the chosen lag.
    const y0 = nsdf[chosen - 1];
    const y1 = nsdf[chosen];
    const y2 = nsdf[chosen + 1];
    const denom = y0 - 2 * y1 + y2;
    let delta = 0;
    let value = y1;
    if (Math.abs(denom) > 1e-12) {
      delta = (0.5 * (y0 - y2)) / denom;
      if (delta > 0.5) delta = 0.5;
      else if (delta < -0.5) delta = -0.5;
      value = y1 - 0.25 * (y0 - y2) * delta;
    }
    const hz = sampleRate / (chosen + delta);
    this.clarity = Math.max(0, Math.min(1, value));
    if (hz < minHz * 0.97 || hz > maxHz * 1.03) return false;
    if (this.clarity < clarityThreshold) return false;
    this.hz = hz;
    this.midi = hzToMidi(hz);
    return true;
  }

  /**
   * NSDF of the last analysed frame around an arbitrary (fractional) lag: the larger of the
   * interpolated value and the neighbouring lags (tolerates slight detuning). Returns 0 outside
   * the computed range. Answers "is the previous pitch still periodic in this frame?".
   */
  nsdfAt(lag: number): number {
    if (!(lag >= 1) || lag >= this.nsdfLength - 1) return 0;
    const i = Math.floor(lag);
    const f = lag - i;
    // Take the local maximum around the lag to tolerate slight detuning.
    const a = this.nsdf[i] * (1 - f) + this.nsdf[i + 1] * f;
    const lo = Math.max(1, i - 1);
    const hi = Math.min(this.nsdfLength - 1, i + 2);
    let best = a;
    for (let t = lo; t <= hi; t++) if (this.nsdf[t] > best) best = this.nsdf[t];
    return best;
  }
}

const detectorCache = new Map<number, McLeodPitchDetector>();

/**
 * Convenience wrapper around {@link McLeodPitchDetector}. Detectors are cached per power-of-two
 * frame capacity, so repeated calls with similar frame sizes do not allocate.
 */
export function detectPitchMpm(
  frame: Float32Array,
  sampleRate: number,
  opts: PitchDetectOptions = {}
): PitchEstimate | null {
  const capacity = nextPowerOfTwo(Math.max(16, frame.length));
  let detector = detectorCache.get(capacity);
  if (!detector) {
    detector = new McLeodPitchDetector(capacity);
    detectorCache.set(capacity, detector);
  }
  const ok = detector.detect(
    frame,
    0,
    frame.length,
    sampleRate,
    opts.minHz ?? DEFAULT_PITCH_MIN_HZ,
    opts.maxHz ?? DEFAULT_PITCH_MAX_HZ,
    opts.clarityThreshold ?? DEFAULT_CLARITY_THRESHOLD
  );
  if (!ok) return null;
  return { hz: detector.hz, midi: detector.midi, clarity: detector.clarity };
}
