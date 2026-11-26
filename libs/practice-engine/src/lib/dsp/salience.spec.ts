import { distort, pluck, renderNotes, strumNotes } from '../../test-fixtures/dsp-synth';
import { SALIENCE_MIN_MIDI, SALIENCE_SIZE } from '../types';
import { FFT, tukey } from './fft';
import { HarmonicSalience } from './salience';

const SR = 48000;
const W = 2048;
const N = 4096;

function spectrum(sig: Float32Array, start: number): Float32Array {
  const fft = new FFT(N);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const w = tukey(W, 0.25);
  for (let i = 0; i < W; i++) re[i] = sig[start + i] * w[i];
  fft.forward(re, im);
  const mags = new Float32Array(N / 2 + 1);
  for (let k = 0; k < mags.length; k++) mags[k] = Math.hypot(re[k], im[k]);
  return mags;
}

const at = (s: ArrayLike<number>, midi: number): number => s[midi - SALIENCE_MIN_MIDI];

function argmaxMidi(s: number[]): number {
  let best = 0;
  for (let i = 1; i < s.length; i++) if (s[i] > s[best]) best = i;
  return best + SALIENCE_MIN_MIDI;
}

function expectAboveNeighbours(s: number[], midis: number[]): void {
  for (const m of midis) {
    const v = at(s, m);
    expect(v, `midi ${m} vs ${m - 1}`).toBeGreaterThan(at(s, m - 1));
    expect(v, `midi ${m} vs ${m + 1}`).toBeGreaterThan(at(s, m + 1));
  }
}

describe('HarmonicSalience', () => {
  const hs = new HarmonicSalience(SR, N);

  it('returns SALIENCE_SIZE values normalised to max 1, zeros for silence', () => {
    const s = hs.compute(spectrum(pluck({ midi: 52, sampleRate: SR, durationSec: 0.2 }), 300));
    expect(s).toHaveLength(SALIENCE_SIZE);
    expect(Math.max(...s)).toBeCloseTo(1, 10);
    expect(Math.min(...s)).toBeGreaterThanOrEqual(0);
    const silent = hs.compute(new Float32Array(N / 2 + 1));
    expect(silent).toHaveLength(SALIENCE_SIZE);
    expect(silent.every((v) => v === 0)).toBe(true);
  });

  it('computeInto writes the same values without allocating', () => {
    const mags = spectrum(pluck({ midi: 45, sampleRate: SR, durationSec: 0.2 }), 300);
    const out = new Float32Array(SALIENCE_SIZE);
    const max = hs.computeInto(mags, out);
    expect(max).toBeGreaterThan(0);
    const ref = hs.compute(mags);
    for (let i = 0; i < SALIENCE_SIZE; i++) expect(out[i]).toBeCloseTo(ref[i], 6);
  });

  it('ranks the played note first (above its octave) for single notes C2..C6', () => {
    for (let midi = 36; midi <= 84; midi++) {
      for (const brightness of [0.4, 0.7]) {
        const note = pluck({ midi, sampleRate: SR, durationSec: 0.2, brightness, seed: midi });
        for (const sig of [note, distort(note, 8)]) {
          const s = hs.compute(spectrum(sig, 300));
          expect(argmaxMidi(s), `played ${midi}`).toBe(midi);
          if (midi + 12 <= 96) expect(at(s, midi)).toBeGreaterThan(at(s, midi + 12));
        }
      }
    }
  });

  it('a played E2 outranks E3', () => {
    const s = hs.compute(spectrum(pluck({ midi: 40, sampleRate: SR, durationSec: 0.2 }), 300));
    expect(at(s, 40)).toBeCloseTo(1, 10);
    expect(at(s, 40)).toBeGreaterThan(at(s, 52));
  });

  it('strummed E major: every chord tone stands out above its semitone neighbours', () => {
    const chord = [40, 47, 52, 56, 59, 64];
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const sig = renderNotes(
        strumNotes({ midis: chord, startSec: 0.05, spreadMs: 15, seed }),
        0.3,
        SR
      );
      for (const x of [sig, distort(sig, 6)]) {
        const s = hs.compute(spectrum(x, Math.round(0.055 * SR)));
        expectAboveNeighbours(s, chord);
        for (const m of chord) expect(at(s, m)).toBeGreaterThan(0.3);
      }
    }
  });

  it('other open chords: tones above neighbours in at least 95 % of cases', () => {
    const chords = [
      [45, 52, 57, 61, 64], // A
      [43, 47, 50, 55, 59, 67], // G
      [48, 52, 55, 60, 64], // C
      [50, 57, 62, 66], // D
      [45, 52, 57, 60, 64], // Am
      [40, 47, 52], // E5 power chord
    ];
    let total = 0;
    let ok = 0;
    for (const chord of chords) {
      for (const seed of [11, 12, 13, 14]) {
        const sig = renderNotes(
          strumNotes({ midis: chord, startSec: 0.05, spreadMs: 15, seed }),
          0.3,
          SR
        );
        const s = hs.compute(spectrum(sig, Math.round(0.055 * SR)));
        for (const m of chord) {
          total++;
          if (at(s, m) > at(s, m - 1) && at(s, m) > at(s, m + 1)) ok++;
        }
      }
    }
    expect(ok / total).toBeGreaterThanOrEqual(0.95);
  });

  it('rejects invalid construction', () => {
    expect(() => new HarmonicSalience(0, 4096)).toThrow(RangeError);
    expect(() => new HarmonicSalience(48000, 8)).toThrow(RangeError);
  });
});
