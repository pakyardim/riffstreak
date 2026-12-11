import * as alphaTab from '@coderline/alphatab';
import { backingMidi, loadSoundFont } from '../recording/backing-render';
import type { AlphaTabApi } from '../alphatab-view';
import type { TabBar } from './song-audio-api';

/**
 * The tab as alphaTab's synth plays it, for tools/backing/align.py to find in the recording: every
 * track at its own volume, no metronome, the tab's tempo (not warped by sync points). Mono 16-bit.
 * 44.1 kHz: alphaTab's synth renders garbage (NaN) at 22.05 kHz.
 */
export const TAB_RENDER_SAMPLE_RATE = 44_100;

const CHUNK_MS = 5000;

/** Ticks per quarter note of alphaTab's MIDI. */
const QUARTER_TICKS = 960;

/** The played bars (repeats unrolled) and where the tab's tempo puts them. */
export function tabBars(
  midi: alphaTab.midi.MidiFile,
  lookup: alphaTab.midi.MidiTickLookup
): TabBar[] {
  const tempos: Array<{ tick: number; bpm: number }> = [];
  for (const track of midi.tracks) {
    for (const e of track.events) {
      if (e instanceof alphaTab.midi.TempoChangeEvent) {
        tempos.push({ tick: e.tick, bpm: e.beatsPerMinute });
      }
    }
  }
  tempos.sort((a, b) => a.tick - b.tick);
  const quarter = midi.division || QUARTER_TICKS;
  const tickToMs = (tick: number): number => {
    let ms = 0;
    let lastTick = 0;
    let bpm = tempos.length > 0 ? tempos[0].bpm : 120;
    for (const t of tempos) {
      if (t.tick > tick) {
        break;
      }
      ms += ((t.tick - lastTick) / quarter) * (60000 / bpm);
      lastTick = t.tick;
      bpm = t.bpm;
    }
    return ms + ((tick - lastTick) / quarter) * (60000 / bpm);
  };
  const occurrences = new Map<number, number>();
  return lookup.masterBars.map((mb) => {
    const index = mb.masterBar.index;
    const occurrence = (occurrences.get(index) ?? -1) + 1;
    occurrences.set(index, occurrence);
    return {
      barIndex: index,
      barOccurence: occurrence,
      startTick: mb.start,
      endTick: mb.end,
      startMs: tickToMs(mb.start),
      endMs: tickToMs(mb.end),
      numerator: mb.masterBar.timeSignatureNumerator,
      denominator: mb.masterBar.timeSignatureDenominator,
    };
  });
}

export interface TabRender {
  samples: Int16Array;
  sampleRate: number;
  bars: TabBar[];
}

/** Renders the whole tab in alphaTab's audio worker (a few seconds for a song). */
export async function renderTabForAlignment(
  api: AlphaTabApi,
  score: alphaTab.model.Score
): Promise<TabRender> {
  const soundFontUrl = api.settings.player.soundFont;
  if (!soundFontUrl) {
    throw new Error('No sounds are configured.');
  }
  const soundFont = await loadSoundFont(soundFontUrl);
  const { midi, generator } = backingMidi(score, api.settings, 1);
  const bars = tabBars(midi, generator.tickLookup);
  if (bars.length === 0) {
    throw new Error('The tab has no bars to place.');
  }
  const options = new alphaTab.synth.AudioExportOptions();
  options.soundFonts = [soundFont];
  options.sampleRate = TAB_RENDER_SAMPLE_RATE;
  options.useSyncPoints = false;
  options.masterVolume = 1;
  options.metronomeVolume = 0;
  const exporter = api.uiFacade.createWorkerAudioExporter(null);
  try {
    await exporter.initialize(options, midi, generator.syncPoints, generator.transpositionPitches);
    const chunks: Int16Array[] = [];
    let length = 0;
    for (;;) {
      const chunk = await exporter.render(CHUNK_MS);
      if (!chunk) {
        break;
      }
      const mono = toMonoInt16(chunk.samples);
      chunks.push(mono);
      length += mono.length;
    }
    const samples = new Int16Array(length);
    let at = 0;
    for (const c of chunks) {
      samples.set(c, at);
      at += c.length;
    }
    return { samples, sampleRate: TAB_RENDER_SAMPLE_RATE, bars };
  } finally {
    exporter.destroy();
  }
}

/** Interleaved stereo float to mono 16-bit (NaN, which a broken render holds, becomes silence). */
export function toMonoInt16(stereo: Float32Array): Int16Array {
  const out = new Int16Array(stereo.length >> 1);
  for (let i = 0; i < out.length; i++) {
    const v = (stereo[2 * i] + stereo[2 * i + 1]) / 2;
    out[i] = Number.isFinite(v) ? Math.round(Math.max(-1, Math.min(1, v)) * 32767) : 0;
  }
  return out;
}
