/**
 * Test helpers for the score/ module: alphaTex scores and synthetic MIDI files.
 */
import * as alphaTab from '@coderline/alphatab';
import { Midi } from '@tonejs/midi';

/** Parses alphaTex (alphaTex string 1 = HIGHEST string, model string 1 = lowest). */
export function loadTex(tex: string): alphaTab.model.Score {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, new alphaTab.Settings());
  return importer.readScore();
}

/** Exports to Guitar Pro 7 and imports the bytes again (proves the model is valid). */
export function gp7RoundTrip(score: alphaTab.model.Score): alphaTab.model.Score {
  const bytes = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
  return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, new alphaTab.Settings());
}

export function exportGp7(score: alphaTab.model.Score): Uint8Array {
  return new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());
}

export interface MidiNoteSpec {
  midi: number;
  /** Start in quarter notes. */
  beat: number;
  /** Length in quarter notes. */
  length: number;
  velocity?: number;
}

export interface MidiTrackSpec {
  name?: string;
  channel: number;
  program?: number;
  notes: MidiNoteSpec[];
}

export interface MidiSpec {
  ppq?: number;
  name?: string;
  tempos?: Array<{ beat: number; bpm: number }>;
  timeSignatures?: Array<{ beat: number; numerator: number; denominator: number }>;
  /** Key names as @tonejs/midi writes them (e.g. 'G', 'Bb'), scale 'major' | 'minor'. */
  keySignatures?: Array<{ beat: number; key: string; scale: 'major' | 'minor' }>;
  tracks: MidiTrackSpec[];
}

/**
 * Builds a Standard MIDI File with @tonejs/midi. Times are in quarter notes so tests read like
 * music; they are converted with the given PPQ (default 480, like most sequencers).
 */
export function buildMidi(spec: MidiSpec): Uint8Array {
  const midi = new Midi();
  const ppq = spec.ppq ?? 480;
  // @tonejs/midi exposes ppq as a getter backed by the header JSON.
  midi.header.fromJSON({
    name: spec.name ?? '',
    ppq,
    meta: [],
    tempos: (spec.tempos ?? [{ beat: 0, bpm: 120 }]).map((t) => ({
      ticks: Math.round(t.beat * ppq),
      bpm: t.bpm,
    })),
    timeSignatures: (spec.timeSignatures ?? [{ beat: 0, numerator: 4, denominator: 4 }]).map(
      (ts) => ({ ticks: Math.round(ts.beat * ppq), timeSignature: [ts.numerator, ts.denominator] })
    ),
    keySignatures: (spec.keySignatures ?? [])
      .slice()
      .sort((a, b) => a.beat - b.beat)
      .map((k) => ({
        ticks: Math.round(k.beat * ppq),
        key: k.key,
        scale: k.scale,
      })),
  });
  midi.header.update();
  for (const t of spec.tracks) {
    const track = midi.addTrack();
    track.name = t.name ?? '';
    track.channel = t.channel;
    track.instrument.number = t.program ?? 0;
    for (const n of t.notes) {
      track.addNote({
        midi: n.midi,
        ticks: Math.round(n.beat * ppq),
        durationTicks: Math.max(1, Math.round(n.length * ppq)),
        velocity: (n.velocity ?? 100) / 127,
      });
    }
  }
  const bytes = midi.toArray();
  fixKeySignatureBytes(bytes, spec.keySignatures ?? []);
  return bytes;
}

const KEY_NAMES = [
  'Cb',
  'Gb',
  'Db',
  'Ab',
  'Eb',
  'Bb',
  'F',
  'C',
  'G',
  'D',
  'A',
  'E',
  'B',
  'F#',
  'C#',
];

/**
 * @tonejs/midi 2.0.28 writes the key signature "sharps/flats" byte with a +7 offset (its reader
 * expects the standard -7..7). Patch the FF 59 02 events in place so files carry standard values.
 */
function fixKeySignatureBytes(
  bytes: Uint8Array,
  keys: Array<{ beat: number; key: string; scale: 'major' | 'minor' }>
): void {
  const ordered = keys.slice().sort((a, b) => a.beat - b.beat);
  let k = 0;
  for (let i = 0; i + 4 < bytes.length && k < ordered.length; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0x59 && bytes[i + 2] === 0x02) {
      const sharps = KEY_NAMES.indexOf(ordered[k].key) - 7;
      bytes[i + 3] = sharps & 0xff;
      bytes[i + 4] = ordered[k].scale === 'minor' ? 1 : 0;
      k++;
      i += 4;
    }
  }
}

/** One raw MIDI event: absolute tick plus the message bytes (status first, or FF for meta). */
export interface RawMidiEvent {
  tick: number;
  data: number[];
}

export interface RawMidiSpec {
  format?: 0 | 1;
  ppq?: number;
  /** Events per MTrk, written in the given order (sorted by tick, stable). */
  tracks: RawMidiEvent[][];
}

/** Raw event helpers for `buildRawMidi`. */
export const raw = {
  trackName: (name: string, tick = 0): RawMidiEvent => ({
    tick,
    data: [0xff, 0x03, name.length, ...[...name].map((c) => c.charCodeAt(0))],
  }),
  tempo: (bpm: number, tick = 0): RawMidiEvent => {
    const us = Math.round(60000000 / bpm);
    return { tick, data: [0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff] };
  },
  program: (channel: number, program: number, tick = 0): RawMidiEvent => ({
    tick,
    data: [0xc0 | channel, program],
  }),
  cc: (channel: number, controller: number, value: number, tick = 0): RawMidiEvent => ({
    tick,
    data: [0xb0 | channel, controller, value],
  }),
  /** Note on + note off. */
  note: (
    channel: number,
    midi: number,
    tick: number,
    length: number,
    velocity = 100
  ): RawMidiEvent[] => [
    { tick, data: [0x90 | channel, midi, velocity] },
    { tick: tick + length, data: [0x80 | channel, midi, 0] },
  ],
};

/**
 * Writes a Standard MIDI File byte by byte, so tests control the exact event order (e.g. a
 * controller before the program change, as GM / GS sequencers write it).
 */
export function buildRawMidi(spec: RawMidiSpec): Uint8Array {
  const out: number[] = [];
  const u16 = (v: number): number => out.push((v >> 8) & 0xff, v & 0xff);
  const u32 = (v: number): number =>
    out.push((v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff);
  const varInt = (v: number, into: number[]): void => {
    const bytes = [v & 0x7f];
    for (let rest = v >> 7; rest > 0; rest >>= 7) bytes.unshift((rest & 0x7f) | 0x80);
    into.push(...bytes);
  };
  out.push(...[...'MThd'].map((c) => c.charCodeAt(0)));
  u32(6);
  u16(spec.format ?? 1);
  u16(spec.tracks.length);
  u16(spec.ppq ?? 480);
  for (const events of spec.tracks) {
    const body: number[] = [];
    let last = 0;
    const ordered = events
      .map((e, i) => ({ e, i }))
      .sort((a, b) => a.e.tick - b.e.tick || a.i - b.i);
    for (const { e } of ordered) {
      varInt(e.tick - last, body);
      body.push(...e.data);
      last = e.tick;
    }
    body.push(0x00, 0xff, 0x2f, 0x00);
    out.push(...[...'MTrk'].map((c) => c.charCodeAt(0)));
    u32(body.length);
    out.push(...body);
  }
  return new Uint8Array(out);
}

/**
 * Exports a score to MIDI the way alphaTab's player generates it (format 1, one MTrk per track,
 * bends / vibrato on each track's secondary channel), like Guitar Pro / TuxGuitar exports.
 */
export function exportAlphaTabMidi(score: alphaTab.model.Score): Uint8Array {
  const midiFile = new alphaTab.midi.MidiFile();
  midiFile.format = 1;
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midiFile, true);
  new alphaTab.midi.MidiFileGenerator(score, new alphaTab.Settings(), handler).generate();
  return midiFile.toBinary();
}

/** Reads a MIDI file back into absolute (ms, pitch) pairs per track, using its tempo map. */
export function midiNoteTimes(bytes: Uint8Array): Array<Array<{ ms: number; midi: number }>> {
  const midi = new Midi(bytes);
  return midi.tracks.map((t) =>
    t.notes.map((n) => ({ ms: midi.header.ticksToSeconds(n.ticks) * 1000, midi: n.midi }))
  );
}

/** Alphatex for a 3-bar riff used by several tests: quarter notes at 120 bpm. */
export const QUARTERS_TEX =
  "\\title 'Quarters' \\tempo 120 . \\ts 4 4 0.6.4 2.6.4 3.6.4 5.6.4 | 7.6.4 8.6.4 10.6.4 12.6.4 | 0.6.1";
