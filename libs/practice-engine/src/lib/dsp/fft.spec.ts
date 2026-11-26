import { FFT, hann, isPowerOfTwo, magnitudeSpectrum, nextPowerOfTwo, tukey } from './fft';

function naiveDft(re: Float32Array, im: Float32Array): { re: Float64Array; im: Float64Array } {
  const n = re.length;
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let sr = 0;
    let si = 0;
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      sr += re[t] * Math.cos(a) - im[t] * Math.sin(a);
      si += re[t] * Math.sin(a) + im[t] * Math.cos(a);
    }
    outRe[k] = sr;
    outIm[k] = si;
  }
  return { re: outRe, im: outIm };
}

function randomSignal(n: number, seed: number): Float32Array {
  let s = seed;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = s / 4294967296 - 0.5;
  }
  return out;
}

describe('FFT', () => {
  it('matches a naive DFT for complex input', () => {
    for (const n of [2, 4, 8, 64, 256]) {
      const re = randomSignal(n, n);
      const im = randomSignal(n, n + 1);
      const ref = naiveDft(re, im);
      const fft = new FFT(n);
      const r = re.slice();
      const i = im.slice();
      fft.forward(r, i);
      for (let k = 0; k < n; k++) {
        expect(r[k]).toBeCloseTo(ref.re[k], 3);
        expect(i[k]).toBeCloseTo(ref.im[k], 3);
      }
    }
  });

  it('inverse undoes forward', () => {
    const n = 1024;
    const re = randomSignal(n, 7);
    const im = new Float32Array(n);
    const fft = new FFT(n);
    const r = re.slice();
    fft.forward(r, im);
    fft.inverse(r, im);
    for (let k = 0; k < n; k++) {
      expect(r[k]).toBeCloseTo(re[k], 4);
      expect(im[k]).toBeCloseTo(0, 4);
    }
  });

  it('puts a pure tone into the right bin and satisfies Parseval', () => {
    const n = 2048;
    const bin = 37;
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    let energy = 0;
    for (let t = 0; t < n; t++) {
      re[t] = Math.cos((2 * Math.PI * bin * t) / n);
      energy += re[t] * re[t];
    }
    new FFT(n).forward(re, im);
    const mags = new Float32Array(n / 2 + 1);
    magnitudeSpectrum(re, im, n, mags, 2 / n);
    expect(mags[bin]).toBeCloseTo(1, 3);
    expect(mags[bin + 1]).toBeLessThan(1e-3);
    let spectral = 0;
    for (let k = 0; k < n; k++) spectral += re[k] * re[k] + im[k] * im[k];
    expect(spectral / n).toBeCloseTo(energy, 1);
  });

  it('rejects sizes that are not powers of two', () => {
    expect(() => new FFT(1000)).toThrow(RangeError);
    expect(() => new FFT(1)).toThrow(RangeError);
    expect(() => new FFT(64).forward(new Float32Array(32), new Float32Array(32))).toThrow(
      RangeError
    );
  });

  it('power-of-two helpers', () => {
    expect(isPowerOfTwo(1024)).toBe(true);
    expect(isPowerOfTwo(1000)).toBe(false);
    expect(nextPowerOfTwo(1000)).toBe(1024);
    expect(nextPowerOfTwo(1024)).toBe(1024);
    expect(nextPowerOfTwo(1)).toBe(1);
  });
});

describe('windows', () => {
  it('hann is periodic, symmetric and peaks at 1', () => {
    const w = hann(8);
    expect(w[0]).toBe(0);
    expect(w[4]).toBeCloseTo(1, 6);
    expect(w[1]).toBeCloseTo(w[7], 6);
    expect(w[3]).toBeCloseTo(w[5], 6);
  });

  it('tukey is flat in the middle and tapers to 0', () => {
    const w = tukey(1000, 0.25);
    expect(w[0]).toBeCloseTo(0, 6);
    expect(w[999]).toBeCloseTo(0, 6);
    expect(w[500]).toBe(1);
    expect(w[200]).toBe(1);
    expect(w[60]).toBeGreaterThan(0);
    expect(w[60]).toBeLessThan(1);
    expect(w[10]).toBeCloseTo(w[989], 6);
    const rect = tukey(16, 0);
    expect(Array.from(rect).every((v) => v === 1)).toBe(true);
  });
});
