/**
 * The backing rendered for a take against what alphaTab 1.9's real-time synthesizer plays
 * (headless, with the app's sound font): same audio at the take's speed, without the metronome.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { backingBody, backingExportOptions, backingMidi, type TakeBacking } from './backing-render';

const SAMPLE_RATE = 44100;
const SOUND_FONT = new Uint8Array(
  readFileSync(join(__dirname, '../../../../public/soundfont/sonivox.sf2'))
);

function loadTex(tex: string): alphaTab.model.Score {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, new alphaTab.Settings());
  return importer.readScore();
}

class Emitter<T = void> {
  private listeners: Array<(arg: T) => void> = [];
  on(listener: (arg: T) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }
  off(listener: (arg: T) => void): void {
    this.listeners = this.listeners.filter((l) => l !== listener);
  }
  trigger(arg: T): void {
    for (const l of [...this.listeners]) {
      l(arg);
    }
  }
}

/** ISynthOutput that keeps every sample it is given. */
class CapturingOutput implements alphaTab.synth.ISynthOutput {
  readonly sampleRate = SAMPLE_RATE;
  readonly ready = new Emitter();
  readonly samplesPlayed = new Emitter<number>();
  readonly sampleRequest = new Emitter();
  captured: number[] = [];
  open(): void {
    setTimeout(() => this.ready.trigger(), 0);
  }
  play(): void {
    // Nothing to do for a capture.
  }
  pause(): void {
    // Nothing to do for a capture.
  }
  destroy(): void {
    // Nothing to do for a capture.
  }
  activate(): void {
    // Nothing to do for a capture.
  }
  resetSamples(): void {
    // Nothing to do for a capture.
  }
  addSamples(samples: Float32Array): void {
    for (const s of samples) {
      this.captured.push(s);
    }
  }
  enumerateOutputDevices(): Promise<alphaTab.synth.ISynthOutputDevice[]> {
    return Promise.resolve([]);
  }
  setOutputDevice(): Promise<void> {
    return Promise.resolve();
  }
  getOutputDevice(): Promise<alphaTab.synth.ISynthOutputDevice | null> {
    return Promise.resolve(null);
  }
}

/** What the real-time player sends out for the whole song at `speed`, the metronome on. */
async function playLive(score: alphaTab.model.Score, speed: number, ms: number): Promise<number[]> {
  const midi = new alphaTab.midi.MidiFile();
  new alphaTab.midi.MidiFileGenerator(
    score,
    new alphaTab.Settings(),
    new alphaTab.midi.AlphaSynthMidiFileHandler(midi)
  ).generate();
  const out = new CapturingOutput();
  const synth = new alphaTab.synth.AlphaSynth(out, 500);
  await new Promise((resolve) => setTimeout(resolve, 5));
  synth.loadSoundFont(SOUND_FONT, false);
  synth.loadMidiFile(midi);
  synth.playbackSpeed = speed;
  synth.metronomeVolume = 0;
  synth.play();
  // Like an audio device: keep about 4096 frames queued, play them 10 ms at a time.
  const step = SAMPLE_RATE / 100;
  let queued = 0;
  for (let played = 0; played < ms; played += 10) {
    while (queued < 4096) {
      const before = out.captured.length;
      out.sampleRequest.trigger();
      const added = (out.captured.length - before) / 2;
      if (added === 0) {
        break;
      }
      queued += added;
    }
    queued = Math.max(0, queued - step);
    out.samplesPlayed.trigger(step);
  }
  synth.destroy();
  return out.captured;
}

function exportBacking(score: alphaTab.model.Score, take: TakeBacking): number[] {
  const { midi, generator } = backingMidi(score, new alphaTab.Settings(), take.speed);
  const options = backingExportOptions(score, take, SAMPLE_RATE, SOUND_FONT);
  const exporter = alphaTab.synth.AlphaSynth.prototype.exportAudio.call(
    { loadedSoundFonts: [] } as unknown as alphaTab.synth.AlphaSynth,
    options,
    midi,
    generator.syncPoints,
    generator.transpositionPitches
  );
  const out: number[] = [];
  for (;;) {
    const chunk = exporter.render(1000);
    if (!chunk) {
      break;
    }
    for (const s of chunk.samples) {
      out.push(s);
    }
  }
  return out;
}

function rms(x: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < x.length; i++) {
    sum += x[i] * x[i];
  }
  return Math.sqrt(sum / Math.max(1, x.length));
}

/** Relative difference of `b` against `a` over `b`'s length, at the best offset of `a`. */
function bestResidual(a: number[], b: number[]): number {
  let best = Infinity;
  for (let offset = 0; offset <= 8192; offset += 2) {
    const n = Math.min(b.length, a.length - offset);
    let diff = 0;
    for (let i = 0; i < n; i++) {
      const d = a[offset + i] - b[i];
      diff += d * d;
    }
    best = Math.min(best, Math.sqrt(diff / n) / rms(b.slice(0, n)));
  }
  return best;
}

const SONG = `\\tempo 120 . :4 0.6 3.6 5.6 7.6 | 0.5 2.5 3.5 5.5`;
const TICKS_PER_BAR = 3840;

describe('renderBacking', () => {
  const score = loadTex(SONG);
  const take = (speed: number): TakeBacking => ({
    trackIndex: 0,
    backing: 'full',
    backingVolume: 1,
    speed,
    startTick: 0,
    endTick: 2 * TICKS_PER_BAR,
    looping: false,
  });

  it('plays as long as the song at the take speed', () => {
    const full = exportBacking(score, take(1));
    const half = exportBacking(score, take(0.5));
    // 2 bars of 4/4 at 120 bpm: 4 s, 8 s at half speed (whole 64-sample blocks).
    expect(full.length / 2 / SAMPLE_RATE).toBeCloseTo(4, 1);
    expect(half.length / 2 / SAMPLE_RATE).toBeCloseTo(8, 1);
    expect(rms(half)).toBeGreaterThan(0.001);
  });

  it('is what the player sends out at that speed, sample for sample', async () => {
    for (const speed of [1, 0.5]) {
      const rendered = exportBacking(score, take(speed));
      const live = await playLive(score, speed, 4500 / speed);
      expect(bestResidual(live, rendered)).toBeLessThan(1e-4);
    }
  }, 60_000);

  it('leaves out muted parts and the metronome', () => {
    const muted = exportBacking(score, { ...take(1), backing: 'mute-mine' });
    expect(rms(muted)).toBe(0);
  });

  it('plays your track at the part volume under a full backing', () => {
    const full = rms(exportBacking(score, take(1)));
    expect(rms(exportBacking(score, { ...take(1), partVolume: 0 }))).toBe(0);
    const quiet = rms(exportBacking(score, { ...take(1), partVolume: 0.5 }));
    expect(quiet).toBeGreaterThan(full * 0.2);
    expect(quiet).toBeLessThan(full * 0.8);
  });
});

describe('backingBody', () => {
  it('packs the path, then each stem as its played gain, pass sizes and samples', () => {
    const body = backingBody('/a/ü.wav', [
      { kind: 'song', played: 1, first: new Int16Array([1, -2, 3, -4]), looped: new Int16Array([5, 6]) },
      { kind: 'part', played: 0.25, first: new Int16Array([7, 8]), looped: null },
    ]);
    const view = new DataView(body.buffer);
    const pathLength = view.getUint32(0, true);
    expect(new TextDecoder().decode(body.slice(4, 4 + pathLength))).toBe('/a/ü.wav');
    const words = (from: number, n: number, read: (at: number) => number, size: number) =>
      Array.from({ length: n }, (_, i) => read(from + i * size));
    const u32 = (o: number) => view.getUint32(o, true);
    const i16 = (o: number) => view.getInt16(o, true);
    const at = 4 + pathLength;
    expect(view.getFloat32(at, true)).toBe(1);
    expect(words(at + 4, 2, u32, 4)).toEqual([2, 1]);
    expect(words(at + 12, 6, i16, 2)).toEqual([1, -2, 3, -4, 5, 6]);
    expect(view.getFloat32(at + 24, true)).toBe(0.25);
    expect(words(at + 28, 2, u32, 4)).toEqual([1, 0]);
    expect(words(at + 36, 2, i16, 2)).toEqual([7, 8]);
    expect(body.length).toBe(at + 40);
    expect(backingBody('/x.wav', []).length).toBe(4 + 6);
  });
});
