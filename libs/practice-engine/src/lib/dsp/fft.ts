/**
 * In-place iterative radix-2 FFT plus window helpers.
 *
 * Pure TypeScript, no DOM / Node APIs: runs in a module Web Worker and in Node.
 * All tables are precomputed in the constructor so `forward` / `inverse` never allocate.
 */

export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/** Smallest power of two >= n (n >= 1). */
export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

export class FFT {
  readonly size: number;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly bitReverse: Uint32Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size) || size < 2) {
      throw new RangeError(`FFT size must be a power of two >= 2, got ${size}`);
    }
    this.size = size;
    const half = size >> 1;
    this.cosTable = new Float64Array(half);
    this.sinTable = new Float64Array(half);
    for (let k = 0; k < half; k++) {
      const angle = (2 * Math.PI * k) / size;
      this.cosTable[k] = Math.cos(angle);
      this.sinTable[k] = Math.sin(angle);
    }
    let bits = 0;
    while (1 << bits < size) bits++;
    this.bitReverse = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      let v = i;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (v & 1);
        v >>= 1;
      }
      this.bitReverse[i] = r;
    }
  }

  /**
   * Forward DFT in place: X[k] = sum_n x[n] e^{-2 pi i k n / N} (no scaling).
   * `re` and `im` must both have length >= `size`; only the first `size` values are used.
   */
  forward(re: Float32Array, im: Float32Array): void {
    this.transform(re, im, -1);
  }

  /** Inverse DFT in place, scaled by 1/N so that inverse(forward(x)) === x. */
  inverse(re: Float32Array, im: Float32Array): void {
    this.transform(re, im, 1);
    const n = this.size;
    const scale = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= scale;
      im[i] *= scale;
    }
  }

  /** sign = -1 forward, +1 inverse (unscaled). */
  private transform(re: Float32Array, im: Float32Array, sign: number): void {
    const n = this.size;
    if (re.length < n || im.length < n) {
      throw new RangeError(`FFT buffers must have length >= ${n}`);
    }
    const rev = this.bitReverse;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    const cosT = this.cosTable;
    const sinT = this.sinTable;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        let k = 0;
        for (let j = start; j < start + half; j++) {
          const c = cosT[k];
          // forward uses e^{-i theta} = cos - i sin; inverse e^{+i theta}.
          const s = sign * sinT[k];
          const m = j + half;
          const xr = re[m];
          const xi = im[m];
          const tr = c * xr - s * xi;
          const ti = c * xi + s * xr;
          re[m] = re[j] - tr;
          im[m] = im[j] - ti;
          re[j] += tr;
          im[j] += ti;
          k += step;
        }
      }
    }
  }
}

/** Periodic ("DFT-even") Hann window of the given length. */
export function hann(size: number): Float32Array {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
  }
  return w;
}

/**
 * Tukey (tapered cosine) window: flat top with Hann-shaped tapers covering `alpha` of the length
 * (alpha = 0 rectangular, alpha = 1 Hann). Its narrower main lobe separates close partials better
 * than Hann, which matters for semitone discrimination of low notes in short windows.
 */
export function tukey(size: number, alpha = 0.25): Float32Array {
  const w = new Float32Array(size);
  const a = Math.min(1, Math.max(0, alpha));
  const edge = (a * size) / 2;
  for (let i = 0; i < size; i++) {
    if (edge > 0 && i < edge) {
      w[i] = 0.5 - 0.5 * Math.cos((Math.PI * i) / edge);
    } else if (edge > 0 && i > size - 1 - edge) {
      w[i] = 0.5 - 0.5 * Math.cos((Math.PI * (size - 1 - i)) / edge);
    } else {
      w[i] = 1;
    }
  }
  return w;
}

/**
 * Magnitudes |X[k]| for k = 0..N/2 of an FFT result, written into `out`
 * (length >= N/2 + 1), optionally multiplied by `scale`.
 */
export function magnitudeSpectrum(
  re: Float32Array,
  im: Float32Array,
  size: number,
  out: Float32Array,
  scale = 1
): void {
  const bins = (size >> 1) + 1;
  for (let k = 0; k < bins; k++) {
    out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]) * scale;
  }
}
