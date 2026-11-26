import { describe, expect, it } from 'vitest';
import { DEFAULT_AUDIO_INPUT_SETTINGS } from './audio-types';
import {
  amplitudeToDb,
  classifyInputLevel,
  dbToGain,
  describeAudioError,
  gainToDb,
  InputLevelTracker,
  type InputMeterReading,
  isDeviceUnavailableError,
  LinearResampler,
  loadAudioSettings,
  meanSquareToDb,
  measureBlock,
  sanitizeAudioSettings,
  saveAudioSettings,
  SILENT_DB,
  toInputDevices,
  WindowAccumulator,
} from './audio-utils';

class MemoryStorage {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

function sine(length: number, freq: number, rate: number, offset = 0): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = Math.sin((2 * Math.PI * freq * (i + offset)) / rate);
  }
  return out;
}

describe('sanitizeAudioSettings', () => {
  it('returns defaults for garbage', () => {
    expect(sanitizeAudioSettings(null)).toEqual(DEFAULT_AUDIO_INPUT_SETTINGS);
    expect(sanitizeAudioSettings('x')).toEqual(DEFAULT_AUDIO_INPUT_SETTINGS);
    expect(sanitizeAudioSettings([1, 2])).toEqual(DEFAULT_AUDIO_INPUT_SETTINGS);
  });

  it('keeps valid fields and repairs invalid ones individually', () => {
    expect(
      sanitizeAudioSettings({
        deviceId: 'abc',
        channel: 'left',
        sourceKind: 'interface',
        gain: 100,
        latencyOffsetMs: 42.6,
      })
    ).toEqual({
      deviceId: 'abc',
      channel: 'left',
      sourceKind: 'interface',
      gain: 8,
      latencyOffsetMs: 43,
    });
    expect(
      sanitizeAudioSettings({ deviceId: 5, channel: 'center', sourceKind: 'usb', gain: -1 })
    ).toEqual(DEFAULT_AUDIO_INPUT_SETTINGS);
    expect(sanitizeAudioSettings({ gain: 0.1, latencyOffsetMs: -9999 })).toMatchObject({
      gain: 0.25,
      latencyOffsetMs: -500,
    });
  });
});

describe('load/save settings', () => {
  it('round-trips through storage', () => {
    const storage = new MemoryStorage();
    const settings = { ...DEFAULT_AUDIO_INPUT_SETTINGS, deviceId: 'dev-1', gain: 2 };
    saveAudioSettings('k', settings, storage);
    expect(loadAudioSettings('k', storage)).toEqual(settings);
  });

  it('falls back to defaults on missing, corrupt or throwing storage', () => {
    const storage = new MemoryStorage();
    expect(loadAudioSettings('missing', storage)).toEqual(DEFAULT_AUDIO_INPUT_SETTINGS);
    storage.setItem('bad', '{not json');
    expect(loadAudioSettings('bad', storage)).toEqual(DEFAULT_AUDIO_INPUT_SETTINGS);
    const throwing = {
      getItem: (): string | null => {
        throw new Error('blocked');
      },
      setItem: (): void => {
        throw new Error('quota');
      },
    };
    expect(loadAudioSettings('k', throwing)).toEqual(DEFAULT_AUDIO_INPUT_SETTINGS);
    expect(() => saveAudioSettings('k', DEFAULT_AUDIO_INPUT_SETTINGS, throwing)).not.toThrow();
    expect(loadAudioSettings('k', null)).toEqual(DEFAULT_AUDIO_INPUT_SETTINGS);
  });
});

describe('levels', () => {
  it('converts amplitudes and powers to dBFS with a silence floor', () => {
    expect(amplitudeToDb(1)).toBeCloseTo(0);
    expect(amplitudeToDb(0.5)).toBeCloseTo(-6.02, 1);
    expect(amplitudeToDb(0)).toBe(SILENT_DB);
    expect(amplitudeToDb(Number.NaN)).toBe(SILENT_DB);
    expect(meanSquareToDb(0.5)).toBeCloseTo(-3.01, 1);
    expect(meanSquareToDb(0)).toBe(SILENT_DB);
  });

  it('measures RMS and peak of a block', () => {
    const block = sine(4800, 100, 48000);
    const { sumSquares, peak } = measureBlock(block);
    expect(meanSquareToDb(sumSquares / block.length)).toBeCloseTo(-3.01, 1);
    expect(peak).toBeCloseTo(1, 3);
    expect(measureBlock(new Float32Array([-0.8, 0.2])).peak).toBeCloseTo(0.8);
  });

  it('converts gain to dB and back', () => {
    expect(gainToDb(2)).toBeCloseTo(6.02, 1);
    expect(dbToGain(gainToDb(3.7))).toBeCloseTo(3.7);
  });

  it('classifies peak levels', () => {
    expect(classifyInputLevel(-0.5)).toBe('clipping');
    expect(classifyInputLevel(-12)).toBe('good');
    expect(classifyInputLevel(-50)).toBe('too-quiet');
  });
});

describe('LinearResampler', () => {
  it('passes through when rates match', () => {
    const r = new LinearResampler(44100, 44100);
    const input = new Float32Array([1, 2, 3]);
    const out = r.process(input);
    expect(Array.from(out)).toEqual([1, 2, 3]);
    expect(out).not.toBe(input);
  });

  it('produces the right number of samples across many blocks (48k -> 44.1k)', () => {
    const r = new LinearResampler(48000, 44100);
    let total = 0;
    for (let i = 0; i < 375; i++) {
      total += r.process(new Float32Array(512)).length; // 4 s of audio
    }
    expect(Math.abs(total - 44100 * 4)).toBeLessThanOrEqual(1);
  });

  it('is continuous across block boundaries (matches one-shot resampling)', () => {
    const rate = 48000;
    const signal = sine(4096, 440, rate);
    const oneShot = new LinearResampler(rate, 44100).process(signal);
    const streamed = new LinearResampler(rate, 44100);
    const parts: number[] = [];
    for (let offset = 0; offset < signal.length; offset += 300) {
      parts.push(...streamed.process(signal.subarray(offset, offset + 300)));
    }
    const n = Math.min(oneShot.length, parts.length);
    expect(n).toBeGreaterThan(3700);
    for (let i = 0; i < n; i++) {
      expect(parts[i]).toBeCloseTo(oneShot[i], 5);
    }
  });

  it('preserves a low-frequency sine (values close to the analytic signal)', () => {
    const out = new LinearResampler(48000, 44100).process(sine(4800, 100, 48000));
    for (let i = 0; i < out.length; i++) {
      expect(out[i]).toBeCloseTo(Math.sin((2 * Math.PI * 100 * i) / 44100), 2);
    }
  });

  it('upsamples too', () => {
    const r = new LinearResampler(22050, 44100);
    const out = r.process(new Float32Array([0, 1, 0, -1]));
    expect(Array.from(out.slice(0, 7))).toEqual([0, 0.5, 1, 0.5, 0, -0.5, -1]);
  });

  it('rejects invalid rates', () => {
    expect(() => new LinearResampler(0, 44100)).toThrow();
  });
});

describe('WindowAccumulator', () => {
  it('emits full windows and keeps the remainder', () => {
    const acc = new WindowAccumulator(4);
    expect(acc.push(new Float32Array([1, 2, 3]))).toEqual([]);
    const windows = acc.push(new Float32Array([4, 5, 6, 7, 8, 9]));
    expect(windows.map((w) => Array.from(w))).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7, 8],
    ]);
    expect(acc.filled).toBe(1);
    acc.reset();
    expect(acc.filled).toBe(0);
  });

  it('returns independent arrays', () => {
    const acc = new WindowAccumulator(2);
    const [a] = acc.push(new Float32Array([1, 2]));
    acc.push(new Float32Array([3, 4]));
    expect(Array.from(a)).toEqual([1, 2]);
  });
});

describe('InputLevelTracker', () => {
  const rate = 48000;

  it('emits readings every interval with RMS and peak', () => {
    const tracker = new InputLevelTracker({ intervalMs: 50 });
    const readings = [];
    for (let frame = 0; frame < rate * 0.2; frame += 512) {
      const r = tracker.push(
        sine(512, 200, rate, frame).map((s) => s * 0.5),
        frame,
        rate
      );
      if (r) {
        readings.push(r);
      }
    }
    expect(readings.length).toBeGreaterThanOrEqual(3);
    const last = readings[readings.length - 1];
    expect(last.peakDb).toBeCloseTo(-6.02, 0);
    expect(last.rmsDb).toBeCloseTo(-9.03, 0);
    expect(last.hint).toBe('good');
  });

  it('holds peaks, then decays, and remembers clipping for a while', () => {
    const tracker = new InputLevelTracker({
      intervalMs: 50,
      holdMs: 500,
      decayDbPerSec: 20,
      clipMemoryMs: 1000,
    });
    let frame = 0;
    let latest = null as InputMeterReading | null;
    const push = (amp: number): InputMeterReading | null => {
      const end = frame + rate * 0.05;
      for (; frame < end; frame += 480) {
        latest = tracker.push(new Float32Array(480).fill(amp), frame, rate) ?? latest;
      }
      return latest;
    };
    expect(push(1)?.hint).toBe('clipping');
    // 0.4 s later: still holding the clip peak and remembering the clip.
    for (let i = 0; i < 8; i++) {
      push(0.01);
    }
    expect(latest?.peakHoldDb).toBeCloseTo(0, 1);
    expect(latest?.clippedRecently).toBe(true);
    // 2 s later: hold has decayed and the clip is forgotten.
    for (let i = 0; i < 40; i++) {
      push(0.01);
    }
    expect(latest?.clippedRecently).toBe(false);
    expect(latest?.peakHoldDb).toBeLessThan(-20);
    expect(latest?.peakHoldDb).toBeGreaterThanOrEqual(-40.1);
  });
});

describe('devices and errors', () => {
  it('filters pseudo devices and labels unnamed inputs', () => {
    const device = (deviceId: string, kind: MediaDeviceKind, label = ''): MediaDeviceInfo =>
      ({ deviceId, kind, label, groupId: '', toJSON: () => ({}) }) as MediaDeviceInfo;
    expect(
      toInputDevices([
        device('default', 'audioinput', 'Default - Mic'),
        device('communications', 'audioinput', 'Comms'),
        device('a', 'audioinput', 'Scarlett 2i2'),
        device('b', 'audioinput'),
        device('c', 'audiooutput', 'Speakers'),
        device('', 'audioinput'),
      ])
    ).toEqual([
      { deviceId: 'a', label: 'Scarlett 2i2' },
      { deviceId: 'b', label: 'Audio input 2' },
    ]);
  });

  it('describes getUserMedia failures', () => {
    const err = (name: string): Error => Object.assign(new Error('x'), { name });
    expect(describeAudioError(err('NotAllowedError'))).toMatch(/denied/);
    expect(describeAudioError(err('NotFoundError'))).toMatch(/No audio input/);
    expect(describeAudioError(new Error('boom'))).toBe('Could not start audio input: boom');
    expect(isDeviceUnavailableError(err('OverconstrainedError'))).toBe(true);
    expect(isDeviceUnavailableError(err('NotAllowedError'))).toBe(false);
  });
});
