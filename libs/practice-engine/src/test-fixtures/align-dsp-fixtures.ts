/**
 * Realistic detections for align/ tests: notes and chords rendered with the Karplus-Strong test
 * synth (dsp-synth.ts) and analysed by the real StreamAnalyzer, so pitch checks are tested on the
 * salience / estimate the app actually gets (dense harmonic leakage, sub-harmonic phantoms,
 * imperfect strums) instead of idealised vectors.
 */
import { StreamAnalyzer } from '../lib/dsp/analyzer';
import type { DetectedOnset } from '../lib/types';
import {
  addNoise,
  distort,
  type NoteSpec,
  onsetsOf,
  pushInBlocks,
  renderNotes,
  strumNotes,
} from './dsp-synth';

export const DSP_SAMPLE_RATE = 48000;
const BLOCK_SIZE = 512;
const LEAD_IN_SEC = 0.1;

export interface RenderOptions {
  /** tanh distortion drive (0 = clean DI). */
  drive?: number;
  seed?: number;
  /** Time between the first and the last string of a strum (ms). Default 15. */
  spreadMs?: number;
  /** 'down' (default) strums low to high, 'up' high to low. */
  direction?: 'down' | 'up';
  /** Audio sample rate (the analyzer adapts its hop / FFT sizes). Default 48000. */
  sampleRate?: number;
}

/** Runs the analyzer over `signal` (starting at frame 0) and returns its onsets. */
export function analyzeSignal(signal: Float32Array, sampleRate = DSP_SAMPLE_RATE): DetectedOnset[] {
  const analyzer = new StreamAnalyzer({ sampleRate });
  return onsetsOf(pushInBlocks(analyzer, signal, BLOCK_SIZE, 0));
}

function finish(signal: Float32Array, opts: RenderOptions): Float32Array {
  const out = opts.drive ? distort(signal, opts.drive) : signal;
  return addNoise(out, -72, (opts.seed ?? 1) * 7 + 3);
}

const cache = new Map<string, DetectedOnset>();

function firstOnset(
  key: string,
  render: () => Float32Array,
  sampleRate = DSP_SAMPLE_RATE
): DetectedOnset {
  const hit = cache.get(key);
  if (hit) return hit;
  const onsets = analyzeSignal(render(), sampleRate);
  const onset = onsets.find((o) => o.kind === 'attack') ?? onsets[0];
  if (!onset) throw new Error(`analyzer reported no onset for ${key}`);
  cache.set(key, onset);
  return onset;
}

/** The onset the analyzer reports for one plucked note. */
export function analyzedNote(midi: number, opts: RenderOptions = {}): DetectedOnset {
  const sr = opts.sampleRate ?? DSP_SAMPLE_RATE;
  const key = `note:${midi}:${opts.drive ?? 0}:${opts.seed ?? 1}:${sr}`;
  return firstOnset(
    key,
    () => {
      const note: NoteSpec = {
        midi,
        startSec: LEAD_IN_SEC,
        amplitude: 0.4,
        seed: (opts.seed ?? 1) * 977 + midi,
      };
      return finish(renderNotes([note], 0.6, sr), opts);
    },
    sr
  );
}

/** The onset the analyzer reports for one strummed chord (lowest string first unless 'up'). */
export function analyzedChord(midis: number[], opts: RenderOptions = {}): DetectedOnset {
  const sr = opts.sampleRate ?? DSP_SAMPLE_RATE;
  const key =
    `chord:${midis.join(',')}:${opts.drive ?? 0}:${opts.seed ?? 1}:${opts.spreadMs ?? 15}` +
    `:${opts.direction ?? 'down'}:${sr}`;
  return firstOnset(
    key,
    () => {
      const notes = strumNotes({
        midis,
        startSec: LEAD_IN_SEC,
        seed: (opts.seed ?? 1) * 101 + midis.length,
        spreadMs: opts.spreadMs ?? 15,
        direction: opts.direction,
      });
      return finish(renderNotes(notes, 0.6, sr), opts);
    },
    sr
  );
}

export interface TakeNote {
  /** Pitches sounding together (one string each). */
  midis: number[];
  startSec: number;
  /** Ring time before a finger mute; omit to let it ring. */
  durationSec?: number;
  /** Hammer-ons / pull-offs / bends on the first string without a new pick attack. */
  legato?: NoteSpec['legato'];
}

/**
 * Renders a whole take (notes may overlap) and returns the analyzer's onsets with `timeSec`
 * relative to the start of the take.
 */
export function analyzeTake(
  notes: TakeNote[],
  totalSec: number,
  opts: RenderOptions = {}
): DetectedOnset[] {
  const specs: NoteSpec[] = [];
  notes.forEach((n, k) => {
    n.midis.forEach((midi, s) => {
      specs.push({
        midi,
        startSec: n.startSec + s * 0.004,
        durationSec: n.durationSec,
        amplitude: 0.35,
        legato: s === 0 ? n.legato : undefined,
        seed: (opts.seed ?? 1) * 1009 + k * 31 + s,
      });
    });
  });
  return analyzeSignal(finish(renderNotes(specs, totalSec, DSP_SAMPLE_RATE), opts));
}

/** Common open / power chord voicings (MIDI, lowest string first). */
export const CHORDS = {
  E5: [40, 47, 52],
  A5: [45, 52, 57],
  G5: [43, 50, 55],
  D5: [50, 57, 62],
  Em: [40, 47, 52, 55, 59, 64],
  E: [40, 47, 52, 56, 59, 64],
  A: [45, 52, 57, 61, 64],
  Am: [45, 52, 57, 60, 64],
  G: [43, 47, 50, 55, 59, 67],
  C: [48, 52, 55, 60, 64],
  D: [50, 57, 62, 66],
  Dm: [50, 57, 62, 65],
} as const satisfies Record<string, readonly number[]>;

export type ChordName = keyof typeof CHORDS;

/**
 * A wider set of voicings for the chord-recognition harness: open chords, barre chords (F, Bm,
 * Cm, G and Gm on the 3rd fret), power chords and two 7th chords.
 */
export const CHORD_SHAPES = {
  ...CHORDS,
  C5: [48, 55, 60],
  F5: [41, 48, 53],
  B5: [47, 54, 59],
  F: [41, 48, 53, 57, 60, 65],
  Fm: [41, 48, 53, 56, 60, 65],
  Bm: [47, 54, 59, 62, 66],
  B: [47, 54, 59, 63, 66],
  Cm: [48, 55, 60, 63, 67],
  Gbar: [43, 50, 55, 59, 62, 67],
  Gm: [43, 50, 55, 58, 62, 67],
  E7: [40, 47, 50, 56, 59, 64],
  Am7: [45, 52, 55, 60, 64],
} as const satisfies Record<string, readonly number[]>;

export type ChordShapeName = keyof typeof CHORD_SHAPES;
