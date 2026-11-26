import { addNoise, distort, pluck } from '../../test-fixtures/dsp-synth';
import { McLeodPitchDetector, detectPitchMpm, hzToMidi, midiToHz } from './pitch';

function sine(
  hz: number,
  sr: number,
  n: number,
  amp = 0.5,
  harmonics: number[] = [1]
): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    harmonics.forEach((a, h) => {
      v += a * Math.sin((2 * Math.PI * hz * (h + 1) * i) / sr);
    });
    out[i] = v * amp;
  }
  return out;
}

describe('hzToMidi / midiToHz', () => {
  it('maps reference pitches', () => {
    expect(hzToMidi(440)).toBeCloseTo(69, 10);
    expect(hzToMidi(82.40689)).toBeCloseTo(40, 4);
    expect(midiToHz(40)).toBeCloseTo(82.40689, 4);
    expect(midiToHz(hzToMidi(123.4))).toBeCloseTo(123.4, 8);
  });
});

describe('detectPitchMpm', () => {
  it('finds sine pitches across the guitar range at 44.1/48/96 kHz', () => {
    for (const sr of [44100, 48000, 96000]) {
      const n = sr >= 96000 ? 4096 : 2048;
      for (const hz of [61.74, 82.41, 110, 196, 329.63, 440, 880, 1318.5]) {
        const p = detectPitchMpm(sine(hz, sr, n), sr, { minHz: 55, maxHz: 1500 });
        expect(p).not.toBeNull();
        expect(Math.abs((p as { midi: number }).midi - hzToMidi(hz))).toBeLessThan(0.05);
      }
    }
  });

  it('is not fooled by a weak fundamental (strong 2nd/3rd harmonics)', () => {
    const sr = 48000;
    const p = detectPitchMpm(sine(82.41, sr, 2048, 0.3, [0.3, 1, 0.8, 0.5]), sr);
    expect(p).not.toBeNull();
    expect(Math.abs((p as { midi: number }).midi - 40)).toBeLessThan(0.1);
  });

  it('tracks Karplus-Strong plucks, clean and distorted, from B1 to E5', () => {
    const sr = 48000;
    for (const midi of [35, 40, 45, 50, 55, 59, 64, 69, 76]) {
      const note = pluck({ midi, sampleRate: sr, durationSec: 0.3 });
      for (const sig of [note, distort(note, 10)]) {
        const frame = sig.subarray(240, 240 + 2048);
        const p = detectPitchMpm(frame, sr, { minHz: 58, maxHz: 1600 });
        expect(p).not.toBeNull();
        expect(Math.abs((p as { midi: number }).midi - midi)).toBeLessThan(0.1);
        expect((p as { clarity: number }).clarity).toBeGreaterThan(0.8);
      }
    }
  });

  it('returns null for silence and for white noise', () => {
    const sr = 48000;
    expect(detectPitchMpm(new Float32Array(2048), sr)).toBeNull();
    const noise = addNoise(new Float32Array(2048), -20, 3);
    expect(detectPitchMpm(noise, sr, { clarityThreshold: 0.7 })).toBeNull();
  });

  it('respects the frequency range', () => {
    const sr = 48000;
    expect(detectPitchMpm(sine(440, sr, 2048), sr, { minHz: 60, maxHz: 300 })).toBeNull();
    expect(detectPitchMpm(sine(70, sr, 2048), sr, { minHz: 100, maxHz: 1000 })).toBeNull();
  });
});

describe('McLeodPitchDetector', () => {
  it('works on a sub-range of a buffer and reports NSDF at other lags', () => {
    const sr = 48000;
    const buf = new Float32Array(6000);
    buf.set(sine(220, sr, 2048), 3000);
    const det = new McLeodPitchDetector(2048);
    expect(det.detect(buf, 3000, 2048, sr, 60, 1500, 0.6)).toBe(true);
    expect(det.midi).toBeCloseTo(hzToMidi(220), 1);
    // Strongly periodic at its own period, not at a period 2 semitones away.
    expect(det.nsdfAt(sr / 220)).toBeGreaterThan(0.9);
    expect(det.nsdfAt(sr / midiToHz(hzToMidi(220) + 2))).toBeLessThan(0.9);
    // Clamps frames longer than its capacity instead of throwing.
    expect(det.detect(sine(220, sr, 4096), 0, 4096, sr, 60, 1500, 0.6)).toBe(true);
  });
});
