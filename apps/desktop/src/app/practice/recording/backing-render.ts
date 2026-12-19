import * as alphaTab from '@coderline/alphatab';
import { planBacking } from '../practice-utils';
import type { BackingMode } from '../../api/songs-api';
import type { AlphaTabApi } from '../alphatab-view';

/**
 * What alphaTab played during a take, so its backing can be rendered again without the
 * metronome and count-in (the recording captures RiffStreak's output as one stream).
 */
export interface TakeBacking {
  trackIndex: number;
  backing: BackingMode;
  /** Gain of the song's tracks, 0..1. */
  backingVolume: number;
  /** Gain of your track under a full backing, 0..1 (default 1). */
  partVolume?: number;
  speed: number;
  /** Playback ticks of the first pass (end exclusive). */
  startTick: number;
  endTick: number;
  /** The first pass repeats until the take stops. */
  looping: boolean;
}

/** Interleaved stereo, 16-bit. */
export interface BackingPasses {
  first: Int16Array;
  /** One more pass for a looping take (the recorder places as many as the take holds). */
  looped: Int16Array | null;
}

/**
 * What a take holds besides your guitar, each a stem its mix can set afterwards: `backing`, all
 * RiffStreak played as recorded; or, rendered again after the take, `song`, the song without its
 * own part, and `part`, that part (the recording's guitar, or your track in the tab).
 */
export type TakeStemKind = 'backing' | 'song' | 'part';

/** A stem of a take's backing, rendered again after the take. */
export interface RenderedStem extends BackingPasses {
  kind: Exclude<TakeStemKind, 'backing'>;
  /** Its gain in what the take played, 0..1 (0: not heard; it is still placed and kept). */
  played: number;
}

/** Milliseconds rendered per call (the exporter runs in a worker). */
const CHUNK_MS = 2000;

/**
 * The song's MIDI as alphaTab plays it at `speed`: the player slows time down, so every tempo
 * is scaled (notes keep their pitch and ticks).
 */
export function backingMidi(
  score: alphaTab.model.Score,
  settings: alphaTab.Settings,
  speed: number
): { midi: alphaTab.midi.MidiFile; generator: alphaTab.midi.MidiFileGenerator } {
  const midi = new alphaTab.midi.MidiFile();
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midi);
  const generator = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
  generator.applyTranspositionPitches = false;
  generator.generate();
  if (speed !== 1) {
    for (const track of midi.tracks) {
      for (const event of track.events) {
        if (event instanceof alphaTab.midi.TempoChangeEvent) {
          event.beatsPerMinute *= speed;
        }
      }
    }
  }
  return { midi, generator };
}

/** Export options for `take`: its tracks and volumes, no metronome, its first pass. */
export function backingExportOptions(
  score: alphaTab.model.Score,
  take: TakeBacking,
  sampleRate: number,
  soundFont: Uint8Array
): alphaTab.synth.AudioExportOptions {
  const options = new alphaTab.synth.AudioExportOptions();
  options.soundFonts = [soundFont];
  options.sampleRate = sampleRate;
  options.useSyncPoints = false;
  options.masterVolume = 1;
  options.metronomeVolume = 0;
  const range = new alphaTab.synth.PlaybackRange();
  range.startTick = take.startTick;
  range.endTick = take.endTick;
  options.playbackRange = range;
  const plan = planBacking(
    take.backing,
    score.tracks.map((t) => t.index),
    take.trackIndex
  );
  for (const track of score.tracks) {
    const part = take.backing === 'full' && track.index === take.trackIndex;
    const volume = plan.mute.includes(track.index)
      ? 0
      : take.backingVolume * (part ? (take.partVolume ?? 1) : 1);
    // Keyed by MIDI channel: this goes to the synth directly, not through AlphaTabApi.
    options.trackVolume.set(track.playbackInfo.primaryChannel, volume);
    options.trackVolume.set(track.playbackInfo.secondaryChannel, volume);
  }
  return options;
}

const soundFonts = new Map<string, Promise<Uint8Array>>();

export function loadSoundFont(url: string): Promise<Uint8Array> {
  let bytes = soundFonts.get(url);
  if (bytes === undefined) {
    bytes = fetch(url)
      .then((r) => {
        if (!r.ok) {
          throw new Error(`Could not load the sounds (${r.status}).`);
        }
        return r.arrayBuffer();
      })
      .then((b) => new Uint8Array(b));
    bytes.catch(() => soundFonts.delete(url));
    soundFonts.set(url, bytes);
  }
  return bytes;
}

function toInt16(chunks: Float32Array[]): Int16Array {
  const length = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Int16Array(length - (length % 2));
  let i = 0;
  for (const chunk of chunks) {
    for (let j = 0; j < chunk.length && i < out.length; j++, i++) {
      const v = Math.max(-1, Math.min(1, chunk[j]));
      out[i] = Math.round(v * 32767);
    }
  }
  return out;
}

/** Renders the backing of `take` at `sampleRate` in alphaTab's audio worker. */
export async function renderBacking(
  api: AlphaTabApi,
  score: alphaTab.model.Score,
  take: TakeBacking,
  sampleRate: number
): Promise<BackingPasses> {
  const soundFontUrl = api.settings.player.soundFont;
  if (!soundFontUrl) {
    throw new Error('No sounds are configured.');
  }
  const soundFont = await loadSoundFont(soundFontUrl);
  const { midi, generator } = backingMidi(score, api.settings, take.speed);
  const exporter = api.uiFacade.createWorkerAudioExporter(null);
  try {
    await exporter.initialize(
      backingExportOptions(score, take, sampleRate, soundFont),
      midi,
      generator.syncPoints,
      generator.transpositionPitches
    );
    const chunks: Float32Array[] = [];
    for (;;) {
      const chunk = await exporter.render(CHUNK_MS);
      if (!chunk) {
        break;
      }
      chunks.push(chunk.samples);
    }
    const first = toInt16(chunks);
    return { first, looped: take.looping ? first : null };
  } finally {
    exporter.destroy();
  }
}

/**
 * Body of `recording_replace_backing`, little endian: u32 path length, path (UTF-8), then each
 * stem as f32 its played gain, u32 frames of the first pass, u32 frames of the loop pass, then
 * their samples. No stems: the path only (the take keeps the guitar only).
 */
export function backingBody(path: string, stems: readonly RenderedStem[]): Uint8Array {
  const pathBytes = new TextEncoder().encode(path);
  const size = stems.reduce(
    (n, r) => n + 12 + (r.first.length + (r.looped?.length ?? 0)) * 2,
    4 + pathBytes.length
  );
  const body = new Uint8Array(size);
  const view = new DataView(body.buffer);
  view.setUint32(0, pathBytes.length, true);
  body.set(pathBytes, 4);
  let at = 4 + pathBytes.length;
  for (const { played, first, looped } of stems) {
    view.setFloat32(at, played, true);
    view.setUint32(at + 4, first.length / 2, true);
    view.setUint32(at + 8, (looped?.length ?? 0) / 2, true);
    at += 12;
    for (const samples of [first, looped ?? []]) {
      for (const s of samples) {
        view.setInt16(at, s, true);
        at += 2;
      }
    }
  }
  return body;
}
