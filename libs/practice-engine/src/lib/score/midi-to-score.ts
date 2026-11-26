/**
 * MIDI -> alphaTab Score.
 *
 * This is how a Songsterr (or any) MIDI export becomes a score alphaTab can render as tab and play
 * back: tracks with tunings and fret positions, master bars with time signatures and tempo
 * automations, beats with note values (dots, triplets) and ties across bar lines.
 *
 * Source tracks: @tonejs/midi splits every MTrk per [program, channel]; smf-layout.ts traces the
 * pieces back to their MTrk so an effect channel (bends / vibrato on a second channel), an
 * instrument change mid-track and a name / volume written before the program change stay with
 * their part.
 *
 * Pipeline per track:
 * 1. ticks are normalised to PPQ 960;
 * 2. notes starting within a few ms of each other (a strummed or brushed chord) are grouped;
 * 3. group starts are quantised per quarter-note window to the simplest grid that fits
 *    (1/16, 1/8 triplet, 1/32, 1/16 triplet, 1/64, 1/32 triplet);
 * 4. notes starting together become a chord; a beat lasts until the next onset of the track
 *    (overlapping sustain / let-ring is ignored), long silences become rests;
 * 5. spans are cut at bar lines (and triplet windows) and expressed as note values with ties;
 * 6. guitar / bass tracks get a tuning (tuning.ts) and fret positions (fret-assignment.ts). A track
 *    without a program change (GM default piano) whose notes fit a guitar is imported as guitar.
 */
import * as alphaTab from '@coderline/alphatab';
import { Midi } from '@tonejs/midi';

import { PPQ } from '../types';
import { describeError, SongImportError } from './errors';
import { assignFretsDetailed } from './fret-assignment';
import {
  addPercussionNote,
  addPitchedNote,
  addStringNote,
  addTempoAutomation,
  appendBar,
  appendBeat,
  appendMasterBar,
  createScore,
  createTrack,
  type NoteValue,
  splitStraight,
  splitTriplet,
  STRAIGHT_GRID_TICKS,
  type TrackKind,
  velocityToDynamic,
  WHOLE_TICKS,
} from './model-builder';
import { createArticulation, drumKeyToArticulationId, isKnownDrumKey } from './percussion';
import { readSmfLayout, type SmfLayout } from './smf-layout';
import { findTuningPreset, guessTuningForPitchRange } from './tuning';

export interface MidiToScoreOptions {
  /** Title used when the MIDI file carries no usable name (e.g. the file name without extension). */
  title?: string;
  /** Convert channel-10 percussion tracks (default true). */
  includePercussion?: boolean;
  /** Highest fret used when assigning guitar / bass positions (default 24). */
  maxFret?: number;
}

export interface MidiToScoreResult {
  score: alphaTab.model.Score;
  /** Non-fatal issues, readable by the user (e.g. "2 notes were moved by an octave"). */
  warnings: string[];
}

type TrackRole = 'guitar' | 'bass' | 'percussion' | 'melodic';

interface SourceNote {
  start: number;
  end: number;
  midi: number;
  velocity: number;
}

interface SourceTrack {
  /** Display name, unique within the song (set once the role is final). */
  name: string;
  rawName: string;
  program: number;
  /** False when no program change sets the program, i.e. it is MIDI's default (0). */
  programKnown: boolean;
  role: TrackRole;
  notes: SourceNote[];
  volume: number | undefined;
  balance: number | undefined;
}

/** Strum direction and spread of a chord whose notes started one after another. */
interface Brush {
  /** Lowest note first (alphaTab's BrushDown). */
  down: boolean;
  /** Ticks from the first to the last note start. */
  ticks: number;
}

interface BarSlot {
  start: number;
  length: number;
  numerator: number;
  denominator: number;
}

interface Onset {
  tick: number;
  /** Distinct pitches, ascending. */
  pitches: number[];
  /** Latest raw note end of the chord. */
  end: number;
  velocity: number;
  /** Set when the chord was strummed (notes started one after another, in pitch order). */
  brush?: Brush;
}

interface QuantizedTrack {
  source: SourceTrack;
  onsets: Onset[];
  /** Keys `${barIndex}:${windowIndex}` of quarter-note windows quantised to a triplet grid. */
  tripletWindows: Set<string>;
}

interface Segment {
  start: number;
  end: number;
  /** null = rest. */
  onset: Onset | null;
}

interface PlannedBeat {
  value: NoteValue;
  kind: 'rest' | 'attack' | 'tie';
  onsetIndex: number;
}

interface GridCandidate {
  step: number;
  triplet: boolean;
}

/** Quantisation grids from simplest to finest (ticks at PPQ 960). */
const GRID_CANDIDATES: readonly GridCandidate[] = [
  { step: 240, triplet: false }, // 1/16
  { step: 320, triplet: true }, // 1/8 triplet
  { step: 120, triplet: false }, // 1/32
  { step: 160, triplet: true }, // 1/16 triplet
  { step: 60, triplet: false }, // 1/64
  { step: 80, triplet: true }, // 1/32 triplet
];
/**
 * Max onset displacement (ticks) for a grid to count as fitting a window: strict first
 * (exported / quantised files), then loose (played-in parts with a little timing jitter).
 */
const SNAP_TOLERANCES = [20, 45];
/**
 * Strums / brushes: a note joins the chord being built when it starts at most this many ms after
 * the previous note of the chord (the pitch detector cannot separate onsets this close anyway)...
 */
const STRUM_MAX_GAP_MS = 35;
/** ...the whole chord stays within one 1/16 note... */
const STRUM_MAX_SPAN_TICKS = PPQ / 4;
/**
 * ...and the chord's first note is still ringing at least this long after the new note starts
 * (strummed strings ring together; the notes of a fast run end where the next one starts).
 */
const STRUM_MIN_OVERLAP_MS = 35;
/** A chord whose notes are spread over at least this many ms, in pitch order, gets a brush mark. */
const BRUSH_MIN_SPREAD_MS = 20;
const BRUSH_MIN_NOTES = 3;
/**
 * Note starts of a part within this many ticks of each other count as simultaneous when deciding
 * whether two channels of one MTrk are the same part.
 */
const SIMULTANEOUS_TICKS = PPQ / 16;
/** Program for tracks imported as guitar although the file sets no guitar program (steel). */
const GUESSED_GUITAR_PROGRAM = 25;
/** Standard guitar: E2..E6 (24 frets), at most one note per string. */
const GUITAR_STANDARD_TUNING = [40, 45, 50, 55, 59, 64];
const GUITAR_LOWEST = 40;
const GUITAR_HIGHEST = 88;
const GUITAR_NAME = /guit|gtr/i;
/**
 * Names of parts that are not a guitar, even with MIDI's default program: a DAW "Melody" or
 * "Lead" line is usually a synth or voice, not something to play on a guitar.
 */
const OTHER_INSTRUMENT_NAME =
  /piano|key|organ|synth|string|violin|viola|cello|vocal|voice|melod|lead|pad|sax|trumpet|trombone|horn|flute|clarinet|oboe|bass|drum|perc/i;
/** Silences at least this long (after a note's own end) become rests. */
const MIN_REST_TICKS = PPQ;
/** Note ends / rest starts are aligned to this grid (1/16). */
const END_GRID_TICKS = PPQ / 4;
const MAX_BARS = 5000;
const DEFAULT_BPM = 120;
const PERCUSSION_CHANNEL = 9;
const VALID_DENOMINATORS = new Set([1, 2, 4, 8, 16, 32, 64]);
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

/** Converts a Standard MIDI File into an alphaTab Score. Throws SongImportError on failure. */
export function midiToScore(
  bytes: Uint8Array,
  options: MidiToScoreOptions = {}
): MidiToScoreResult {
  const warnings: string[] = [];
  let midi: Midi;
  try {
    midi = new Midi(bytes);
  } catch (error) {
    throw new SongImportError(
      `This MIDI file could not be read (${describeError(error)}). It may be corrupt or truncated.`,
      { cause: error }
    );
  }

  const sourcePpq = midi.header.ppq;
  if (!Number.isFinite(sourcePpq) || sourcePpq <= 0) {
    throw new SongImportError(
      'This MIDI file uses SMPTE (frame based) timing, which is not supported. Export it with a ticks-per-beat resolution.'
    );
  }
  const toTick = (t: number): number => Math.max(0, Math.round((t * PPQ) / sourcePpq));

  const includePercussion = options.includePercussion ?? true;
  const sources = collectSourceTracks(midi, bytes, toTick, includePercussion);
  if (sources.length === 0) {
    throw new SongImportError('This MIDI file contains no notes.');
  }

  let songEnd = 1;
  for (const s of sources) {
    for (const n of s.notes) {
      songEnd = Math.max(songEnd, n.end, n.start + 1);
    }
  }

  const tempo = new TempoLookup(midi, toTick);
  const grid = new BarGrid(readTimeSignatures(midi, toTick, warnings), songEnd, warnings);
  const quantized = sources.map((source) => quantizeTrack(source, grid, tempo));
  // Quantisation can push the last onsets onto the final bar line.
  for (const q of quantized) {
    const last = q.onsets[q.onsets.length - 1];
    if (last) grid.ensureCovers(last.tick);
  }

  const guessedGuitars = quantized.map((q) => promoteToGuitar(q));
  assignTrackNames(sources);
  quantized.forEach((q, i) => {
    if (guessedGuitars[i]) {
      warnings.push(
        `Track "${q.source.name}": the file sets no guitar instrument for it, but its notes fit a guitar, so it was imported as a guitar track (tab and guitar sound).`
      );
    }
  });

  const score = createScore(pickTitle(midi, sources, options.title));
  buildMasterBars(score, midi, grid, toTick);

  const channels = allocateChannels(sources, warnings);
  quantized.forEach((q, i) => {
    buildTrack(score, q, grid, channels[i], midi, toTick, options.maxFret ?? 24, warnings);
  });

  score.finish(new alphaTab.Settings());
  return { score, warnings };
}

// ---------------------------------------------------------------------------
// Source tracks
// ---------------------------------------------------------------------------

type ToneTrack = Midi['tracks'][number];

/** One @tonejs/midi track with notes: a [program, channel] piece of an MTrk. */
interface TrackPart {
  track: ToneTrack;
  /** Index of the @tonejs/midi track (keeps the original track order). */
  order: number;
  /** MTrk index (the @tonejs/midi track index when the layout is unknown). */
  source: number;
  channel: number;
  program: number;
  percussion: boolean;
  notes: SourceNote[];
  /** Raw tick of the first note. */
  firstTick: number;
}

function collectSourceTracks(
  midi: Midi,
  bytes: Uint8Array,
  toTick: (t: number) => number,
  includePercussion: boolean
): SourceTrack[] {
  const layout = readSmfLayout(bytes, midi.tracks);
  // Without the layout, @tonejs's program 0 can be an explicit piano or no program change at all.
  const explicitPrograms = layout ? null : scanProgramChanges(bytes);
  const parts: TrackPart[] = [];
  midi.tracks.forEach((track, order) => {
    if (track.notes.length === 0) return;
    const percussion = track.channel === PERCUSSION_CHANNEL || track.instrument.percussion;
    if (percussion && !includePercussion) return;

    const notes: SourceNote[] = [];
    let firstTick = Infinity;
    for (const n of track.notes) {
      if (!Number.isFinite(n.ticks) || !Number.isFinite(n.midi)) continue;
      const start = toTick(n.ticks);
      const end = Math.max(start, toTick(n.ticks + Math.max(0, n.durationTicks)));
      firstTick = Math.min(firstTick, n.ticks);
      notes.push({
        start,
        end,
        midi: clampInt(n.midi, 0, 127),
        velocity: clampInt(n.velocity * 127, 1, 127),
      });
    }
    if (notes.length === 0) return;
    parts.push({
      track,
      order,
      source: layout ? layout.tracks[order].source : order,
      channel: track.channel,
      program: percussion ? 0 : clampInt(track.instrument.number, 0, 127),
      percussion,
      notes,
      firstTick,
    });
  });

  const groups = layout ? groupParts(parts, layout.format) : parts.map((p) => [p]);
  const groupsPerSource = new Map<number, number>();
  for (const g of groups) {
    groupsPerSource.set(g[0].source, (groupsPerSource.get(g[0].source) ?? 0) + 1);
  }
  return groups.map((g) =>
    buildSourceTrack(g, layout, groupsPerSource.get(g[0].source) ?? 1, explicitPrograms)
  );
}

/**
 * Every program-change event of the file, as `channel * 128 + program` keys, read straight from
 * the MTrk chunks; null when the chunks cannot be read. Used when the track layout cannot be
 * replayed (`readSmfLayout` null), to tell an explicit program 0 from MIDI's default.
 */
function scanProgramChanges(bytes: Uint8Array): Set<number> | null {
  if (bytes.length < 14 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'MThd') return null;
  const u32 = (at: number): number =>
    ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
  const found = new Set<number>();
  let pos = 8 + u32(4);
  while (pos + 8 <= bytes.length) {
    if (String.fromCharCode(...bytes.subarray(pos, pos + 4)) !== 'MTrk') return null;
    const end = Math.min(bytes.length, pos + 8 + u32(pos + 4));
    let p = pos + 8;
    pos = pos + 8 + u32(pos + 4);
    const varLen = (): number => {
      let value = 0;
      for (let i = 0; i < 4 && p < end; i++) {
        const b = bytes[p++];
        value = (value << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) break;
      }
      return value;
    };
    let running = 0;
    while (p < end) {
      varLen(); // delta time
      if (p >= end) break;
      let status = bytes[p];
      if (status === 0xff) {
        p += 2; // 0xFF + type
        const length = varLen();
        p += length;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        p++;
        const length = varLen();
        p += length;
        continue;
      }
      if (status & 0x80) {
        p++;
        running = status;
      } else if (running === 0) {
        return null;
      } else {
        status = running;
      }
      const kind = status >> 4;
      if (kind === 0xc && p < end) found.add((status & 0x0f) * 128 + bytes[p]);
      p += kind === 0xc || kind === 0xd ? 1 : 2;
    }
  }
  return found;
}

/**
 * Pieces of the same MTrk that belong to one part: the same channel (an instrument or drum-kit
 * change mid-track), and a second channel of the same instrument family (the effect channel Guitar
 * Pro / TuxGuitar / alphaTab use for bends, whammy and vibrato). Groups keep the file's order.
 */
function groupParts(parts: TrackPart[], format: number): TrackPart[][] {
  const bySource = new Map<number, TrackPart[]>();
  for (const p of parts) {
    const list = bySource.get(p.source);
    if (list) list.push(p);
    else bySource.set(p.source, [p]);
  }

  const groups: TrackPart[][] = [];
  for (const list of bySource.values()) {
    const byChannel = new Map<number, TrackPart[]>();
    for (const p of list) {
      const same = byChannel.get(p.channel);
      if (same) same.push(p);
      else byChannel.set(p.channel, [p]);
    }
    const channelGroups = [...byChannel.values()];
    groups.push(...channelGroups.filter((g) => g[0].percussion));
    groups.push(
      ...mergeEffectChannels(
        channelGroups.filter((g) => !g[0].percussion),
        format
      )
    );
  }
  return groups.sort((a, b) => firstOrder(a) - firstOrder(b));
}

/**
 * Merges melodic channels of one MTrk that play the same instrument family. A format-1 MTrk
 * with exactly two such channels is one part (main + effect channel). Otherwise (format 0, or an
 * MTrk that carries several instruments) a smaller channel only joins a bigger one when its notes
 * fill the bigger one's gaps: rarely together with its notes, and never during its long rests.
 */
function mergeEffectChannels(groups: TrackPart[][], format: number): TrackPart[][] {
  if (groups.length < 2) return groups;
  if (
    format !== 0 &&
    groups.length === 2 &&
    sameInstrumentFamily(mainPart(groups[0]).program, mainPart(groups[1]).program)
  ) {
    return [[...groups[0], ...groups[1]]];
  }
  const bySize = groups.slice().sort((a, b) => noteCount(b) - noteCount(a));
  const kept: TrackPart[][] = [];
  for (const group of bySize) {
    const program = mainPart(group).program;
    const host = kept.find(
      (k) =>
        sameInstrumentFamily(mainPart(k).program, program) &&
        fillsGaps(noteStarts(group), noteStarts(k))
    );
    if (host) host.push(...group);
    else kept.push(group);
  }
  return kept;
}

function sameInstrumentFamily(a: number, b: number): boolean {
  const role = roleFor(false, a);
  if (role !== roleFor(false, b)) return false;
  return role === 'guitar' || role === 'bass' || a === b;
}

/**
 * True when `small` (sorted starts) sits in the gaps of `big` (sorted starts): at most 15% of its
 * notes start together with one of `big`, and at least 80% start within a whole note of one
 * (so a part that only plays while the other one rests for bars is not swallowed).
 */
function fillsGaps(small: number[], big: number[]): boolean {
  if (small.length === 0 || big.length === 0) return false;
  let together = 0;
  let embedded = 0;
  for (const t of small) {
    const next = lowerBound(big, t);
    const after = next < big.length ? big[next] : Infinity;
    const before = next > 0 ? big[next - 1] : -Infinity;
    const nearest = Math.min(after - t, t - before);
    if (nearest <= SIMULTANEOUS_TICKS) together++;
    if (nearest <= WHOLE_TICKS) embedded++;
  }
  return together <= small.length * 0.15 && embedded >= small.length * 0.8;
}

function lowerBound(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function noteStarts(group: TrackPart[]): number[] {
  return group.flatMap((p) => p.notes.map((n) => n.start)).sort((a, b) => a - b);
}

function noteCount(group: TrackPart[]): number {
  let count = 0;
  for (const p of group) count += p.notes.length;
  return count;
}

function firstOrder(group: TrackPart[]): number {
  return Math.min(...group.map((p) => p.order));
}

/** The piece with the most notes (the first one on ties). */
function mainPart(group: TrackPart[]): TrackPart {
  let main = group[0];
  for (const p of group) if (p.notes.length > main.notes.length) main = p;
  return main;
}

function buildSourceTrack(
  group: TrackPart[],
  layout: SmfLayout | null,
  groupsInSource: number,
  explicitPrograms: ReadonlySet<number> | null
): SourceTrack {
  const main = mainPart(group);
  const notes = group.flatMap((p) => p.notes).sort((a, b) => a.start - b.start || a.midi - b.midi);

  let program = main.program;
  // Without the layout: program 0 is explicit when the file sets program 0 on this channel
  // anywhere (unreadable chunks: assume it is, so a piano is never turned into a guitar).
  let programKnown =
    program !== 0 ||
    (!layout && (explicitPrograms === null || explicitPrograms.has(main.channel * 128)));
  let rawName = main.track.name.trim();
  let volume = firstControllerValue(main.track.controlChanges[7]);
  let balance = firstControllerValue(main.track.controlChanges[10]);
  if (layout) {
    const source = layout.sources[main.source];
    const channel = main.channel;
    programKnown ||= source.programChanges.some(
      (pc) => pc.channel === channel && pc.tick <= main.firstTick
    );
    if (!programKnown && !main.percussion && layout.format === 1) {
      // Format 1 shares one timeline: a program change for this channel may sit in another MTrk.
      const inherited = latestBefore(
        layout.sources.flatMap((s, i) =>
          i === main.source ? [] : s.programChanges.filter((pc) => pc.channel === channel)
        ),
        main.firstTick
      );
      if (inherited) {
        program = clampInt(inherited.program, 0, 127);
        programKnown = true;
      }
    }
    // The name meta goes with the MTrk's first channel; volume / pan may precede the program
    // change, so both are read from the whole MTrk, not from the note-carrying split.
    const ownsName = groupsInSource === 1 || group.some((p) => p.channel === source.defaultChannel);
    rawName = ownsName ? source.name.trim() : '';
    volume = layoutController(layout, main, 7);
    balance = layoutController(layout, main, 10);
  }

  return {
    name: '',
    rawName,
    program,
    programKnown,
    role: roleFor(main.percussion, program),
    notes,
    volume,
    balance,
  };
}

/** First CC value of the part's channel in its MTrk; else (format 1) the latest one set before it. */
function layoutController(
  layout: SmfLayout,
  main: TrackPart,
  controller: number
): number | undefined {
  const matches = (c: { channel: number; controller: number }): boolean =>
    c.channel === main.channel && c.controller === controller;
  const own = layout.sources[main.source].controllers.find(matches);
  if (own) return clampInt((own.value / 127) * 16, 0, 16);
  if (layout.format !== 1) return undefined;
  const inherited = latestBefore(
    layout.sources.flatMap((s, i) => (i === main.source ? [] : s.controllers.filter(matches))),
    main.firstTick
  );
  return inherited ? clampInt((inherited.value / 127) * 16, 0, 16) : undefined;
}

function latestBefore<T extends { tick: number }>(events: T[], tick: number): T | undefined {
  let best: T | undefined;
  for (const e of events) {
    if (e.tick <= tick && (!best || e.tick >= best.tick)) best = e;
  }
  return best;
}

/** Gives every track its display name (instrument name when the file has none), made unique. */
function assignTrackNames(sources: SourceTrack[]): void {
  const nameCounts = new Map<string, number>();
  for (const source of sources) {
    let name = source.rawName || defaultTrackName(source.role, source.program);
    const seen = nameCounts.get(name) ?? 0;
    nameCounts.set(name, seen + 1);
    if (seen > 0) name = `${name} ${seen + 1}`;
    source.name = name;
  }
}

function roleFor(isPercussion: boolean, program: number): TrackRole {
  if (isPercussion) return 'percussion';
  if (program >= 24 && program <= 31) return 'guitar';
  if (program >= 32 && program <= 39) return 'bass';
  return 'melodic';
}

function defaultTrackName(role: TrackRole, program: number): string {
  if (role === 'percussion') return 'Drums';
  const name = gmInstrumentName(program).trim();
  if (name) {
    return name.replace(/\b([a-z])/g, (c) => c.toUpperCase());
  }
  if (role === 'guitar') return 'Guitar';
  if (role === 'bass') return 'Bass';
  return 'Instrument';
}

const gmNames = new Map<number, string>();

/** General MIDI instrument name of a program, as @tonejs/midi names it. */
function gmInstrumentName(program: number): string {
  let name = gmNames.get(program);
  if (name === undefined) {
    const probe = new Midi().addTrack();
    probe.instrument.number = program;
    name = probe.instrument.name ?? '';
    gmNames.set(program, name);
  }
  return name;
}

function firstControllerValue(events: Array<{ value: number }> | undefined): number | undefined {
  if (!events || events.length === 0) return undefined;
  const v = events[0].value;
  return Number.isFinite(v) ? clampInt(v * 16, 0, 16) : undefined;
}

/**
 * MIDI's default program (0, piano) usually means "no instrument was set", e.g. a riff exported
 * from a DAW. Such a track (or one with program 0 but a guitar name) whose notes all fit a
 * standard-tuned guitar becomes a guitar track, so it gets tab. Returns true when promoted.
 */
function promoteToGuitar(q: QuantizedTrack): boolean {
  const source = q.source;
  if (source.role !== 'melodic' || source.program !== 0) return false;
  const guitarName = GUITAR_NAME.test(source.rawName);
  if (!guitarName && (source.programKnown || OTHER_INSTRUMENT_NAME.test(source.rawName))) {
    return false;
  }
  if (!fitsGuitar(q.onsets)) return false;
  source.role = 'guitar';
  source.program = GUESSED_GUITAR_PROGRAM;
  return true;
}

/** Every note within E2..E6, at most six per chord, and every chord playable on six strings. */
function fitsGuitar(onsets: Onset[]): boolean {
  if (onsets.length === 0) return false;
  for (const o of onsets) {
    if (o.pitches.length > GUITAR_STANDARD_TUNING.length) return false;
    for (const p of o.pitches) {
      if (p < GUITAR_LOWEST || p > GUITAR_HIGHEST) return false;
    }
  }
  const assignment = assignFretsDetailed(
    onsets.map((o) => ({ midi: o.pitches })),
    GUITAR_STANDARD_TUNING,
    { maxFret: GUITAR_HIGHEST - GUITAR_STANDARD_TUNING[GUITAR_STANDARD_TUNING.length - 1] }
  );
  return assignment.droppedCount === 0 && assignment.transposedCount === 0;
}

function pickTitle(midi: Midi, sources: SourceTrack[], fallback: string | undefined): string {
  const headerName = midi.header.name.trim();
  // In single-track files the "song name" is just the track's name.
  const isTrackName = sources.some((s) => s.rawName === headerName);
  if (headerName && !isTrackName) return headerName;
  return fallback?.trim() || 'Untitled';
}

// ---------------------------------------------------------------------------
// Bars, time signatures, tempo
// ---------------------------------------------------------------------------

interface TimeSignatureEvent {
  tick: number;
  numerator: number;
  denominator: number;
}

function readTimeSignatures(
  midi: Midi,
  toTick: (t: number) => number,
  warnings: string[]
): TimeSignatureEvent[] {
  const out: TimeSignatureEvent[] = [];
  let invalid = 0;
  for (const ts of midi.header.timeSignatures) {
    const [numerator, denominator] = ts.timeSignature;
    if (
      !Number.isInteger(numerator) ||
      numerator < 1 ||
      numerator > 64 ||
      !VALID_DENOMINATORS.has(denominator)
    ) {
      invalid++;
      continue;
    }
    out.push({ tick: toTick(ts.ticks), numerator, denominator });
  }
  if (invalid > 0) {
    warnings.push(`${invalid} unsupported time signature change(s) were ignored.`);
  }
  return out.sort((a, b) => a.tick - b.tick);
}

class BarGrid {
  readonly bars: BarSlot[] = [];

  constructor(signatures: TimeSignatureEvent[], songEnd: number, warnings: string[]) {
    let numerator = 4;
    let denominator = 4;
    let sigIndex = 0;
    let tick = 0;
    let movedSignature = false;
    while (tick < songEnd || this.bars.length === 0) {
      while (
        sigIndex < signatures.length &&
        signatures[sigIndex].tick <= tick + STRAIGHT_GRID_TICKS
      ) {
        const sig = signatures[sigIndex];
        if (sig.tick < tick - STRAIGHT_GRID_TICKS) movedSignature = true;
        numerator = sig.numerator;
        denominator = sig.denominator;
        sigIndex++;
      }
      this.push(tick, numerator, denominator);
      tick = this.end;
    }
    if (movedSignature) {
      warnings.push(
        'Some time signature changes were not on a bar line and were moved to the next bar.'
      );
    }
  }

  get end(): number {
    const last = this.bars[this.bars.length - 1];
    return last ? last.start + last.length : 0;
  }

  /** Appends bars (repeating the last time signature) until `tick` lies inside the grid. */
  ensureCovers(tick: number): void {
    while (this.end <= tick) {
      const last = this.bars[this.bars.length - 1];
      this.push(this.end, last.numerator, last.denominator);
    }
  }

  /** Index of the bar containing `tick` (clamped to the first / last bar). */
  indexAt(tick: number): number {
    const bars = this.bars;
    let lo = 0;
    let hi = bars.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].start <= tick) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  /** Smallest END_GRID_TICKS multiple (relative to its bar) at or after `tick`, within the grid. */
  ceilToEndGrid(tick: number): number {
    if (tick >= this.end) return this.end;
    const bar = this.bars[this.indexAt(tick)];
    const offset = tick - bar.start;
    const ceiled = Math.ceil(offset / END_GRID_TICKS) * END_GRID_TICKS;
    return bar.start + Math.min(ceiled, bar.length);
  }

  private push(start: number, numerator: number, denominator: number): void {
    if (this.bars.length >= MAX_BARS) {
      throw new SongImportError(
        `This MIDI file is too long (more than ${MAX_BARS} bars). It may contain a stray note far after the song ends.`
      );
    }
    this.bars.push({
      start,
      length: (numerator * WHOLE_TICKS) / denominator,
      numerator,
      denominator,
    });
  }
}

function buildMasterBars(
  score: alphaTab.model.Score,
  midi: Midi,
  grid: BarGrid,
  toTick: (t: number) => number
): void {
  const masterBars = grid.bars.map((slot) =>
    appendMasterBar(score, slot.numerator, slot.denominator)
  );

  const tempos = midi.header.tempos
    .filter((t) => Number.isFinite(t.bpm) && t.bpm > 0)
    .map((t) => ({ tick: toTick(t.ticks), bpm: Math.round(t.bpm * 1000) / 1000 }))
    .sort((a, b) => a.tick - b.tick);

  // Last tempo per tick wins; drop changes that do not change anything.
  const changes: Array<{ tick: number; bpm: number }> = [];
  for (const t of tempos) {
    const last = changes[changes.length - 1];
    if (last?.tick === t.tick) {
      last.bpm = t.bpm;
    } else {
      changes.push({ ...t });
    }
  }
  // alphaTab's initial tempo is the first automation of bar 1; make it explicit at tick 0.
  if (changes.length === 0 || changes[0].tick > 0) {
    changes.unshift({ tick: 0, bpm: DEFAULT_BPM });
  }

  let current = Number.NaN;
  for (const change of changes) {
    if (change.tick >= grid.end) break;
    if (change.bpm === current) continue;
    current = change.bpm;
    const barIndex = grid.indexAt(change.tick);
    const slot = grid.bars[barIndex];
    addTempoAutomation(masterBars[barIndex], (change.tick - slot.start) / slot.length, change.bpm);
  }
}

// ---------------------------------------------------------------------------
// Quantisation
// ---------------------------------------------------------------------------

/** Tempo at a (normalised) tick, to turn small tick spans into milliseconds. */
class TempoLookup {
  private readonly points: Array<{ tick: number; bpm: number }>;

  constructor(midi: Midi, toTick: (t: number) => number) {
    this.points = midi.header.tempos
      .filter((t) => Number.isFinite(t.bpm) && t.bpm > 0)
      .map((t) => ({ tick: toTick(t.ticks), bpm: t.bpm }))
      .sort((a, b) => a.tick - b.tick);
  }

  bpmAt(tick: number): number {
    let bpm = this.points[0]?.bpm ?? DEFAULT_BPM;
    for (const p of this.points) {
      if (p.tick > tick) break;
      bpm = p.bpm;
    }
    return bpm;
  }

  /** Duration in ms of `from..to` (short spans: the tempo at `from` is used throughout). */
  spanMs(from: number, to: number): number {
    return ((to - from) * 60000) / (this.bpmAt(Math.min(from, to)) * PPQ);
  }
}

/** Notes of a track that start (nearly) together: one chord, quantised as one start. */
interface NoteCluster {
  /** Earliest start: the chord's position. */
  start: number;
  lastStart: number;
  /** End of the chord's first note. */
  firstEnd: number;
  notes: SourceNote[];
  pitches: Set<number>;
}

/**
 * Groups notes into chords before quantising, so a strummed / rolled / brushed chord becomes one
 * onset instead of several 1/64 notes the detector could never tell apart. `notes` must be
 * sorted by start.
 */
function clusterNotes(notes: SourceNote[], tempo: TempoLookup, percussion: boolean): NoteCluster[] {
  const clusters: NoteCluster[] = [];
  let current: NoteCluster | null = null;
  for (const note of notes) {
    if (current && joinsCluster(current, note, tempo, percussion)) {
      current.notes.push(note);
      current.pitches.add(note.midi);
      current.lastStart = note.start;
    } else {
      current = {
        start: note.start,
        lastStart: note.start,
        firstEnd: note.end,
        notes: [note],
        pitches: new Set([note.midi]),
      };
      clusters.push(current);
    }
  }
  return clusters;
}

function joinsCluster(
  cluster: NoteCluster,
  note: SourceNote,
  tempo: TempoLookup,
  percussion: boolean
): boolean {
  if (note.start === cluster.start) return true;
  // The same pitch again is a new attack, not another string of the chord.
  if (cluster.pitches.has(note.midi)) return false;
  if (note.start - cluster.start >= STRUM_MAX_SPAN_TICKS) return false;
  if (tempo.spanMs(cluster.lastStart, note.start) > STRUM_MAX_GAP_MS) return false;
  // Drum hits do not sustain; a flam or a humanised kick + hi-hat is still one hit.
  if (percussion) return true;
  return tempo.spanMs(note.start, cluster.firstEnd) >= STRUM_MIN_OVERLAP_MS;
}

/** Brush mark for a chord whose notes started one after another in pitch order. */
function brushOf(cluster: NoteCluster, tempo: TempoLookup): Brush | undefined {
  if (cluster.notes.length < BRUSH_MIN_NOTES) return undefined;
  if (tempo.spanMs(cluster.start, cluster.lastStart) < BRUSH_MIN_SPREAD_MS) return undefined;
  // Pitch range per distinct start, in start order (notes are sorted by start).
  const steps: Array<{ low: number; high: number }> = [];
  let lastStart = Number.NaN;
  for (const n of cluster.notes) {
    if (n.start !== lastStart) {
      steps.push({ low: n.midi, high: n.midi });
      lastStart = n.start;
    } else {
      const step = steps[steps.length - 1];
      step.low = Math.min(step.low, n.midi);
      step.high = Math.max(step.high, n.midi);
    }
  }
  let rising = true;
  let falling = true;
  for (let i = 1; i < steps.length; i++) {
    if (steps[i].low <= steps[i - 1].high) rising = false;
    if (steps[i].high >= steps[i - 1].low) falling = false;
  }
  if (!rising && !falling) return undefined;
  return { down: rising, ticks: cluster.lastStart - cluster.start };
}

function quantizeTrack(source: SourceTrack, grid: BarGrid, tempo: TempoLookup): QuantizedTrack {
  interface Window {
    start: number;
    length: number;
    clusters: NoteCluster[];
  }
  const windows = new Map<string, Window>();
  for (const cluster of clusterNotes(source.notes, tempo, source.role === 'percussion')) {
    const barIndex = grid.indexAt(cluster.start);
    const bar = grid.bars[barIndex];
    const windowIndex = Math.min(
      Math.floor((cluster.start - bar.start) / PPQ),
      Math.max(0, Math.ceil(bar.length / PPQ) - 1)
    );
    const key = `${barIndex}:${windowIndex}`;
    let window = windows.get(key);
    if (!window) {
      const offset = windowIndex * PPQ;
      window = {
        start: bar.start + offset,
        length: Math.min(PPQ, bar.length - offset),
        clusters: [],
      };
      windows.set(key, window);
    }
    window.clusters.push(cluster);
  }

  const tripletWindows = new Set<string>();
  interface Entry {
    pitches: Set<number>;
    end: number;
    velocity: number;
    brush: Brush | undefined;
  }
  const byTick = new Map<number, Entry>();
  for (const [key, window] of windows) {
    const choice = chooseGrid(
      window.clusters.map((c) => c.start - window.start),
      window.length
    );
    if (choice.triplet) tripletWindows.add(key);
    for (const cluster of window.clusters) {
      const offset = cluster.start - window.start;
      const snapped = Math.min(window.length, Math.round(offset / choice.step) * choice.step);
      const tick = window.start + snapped;
      let entry = byTick.get(tick);
      if (entry) {
        // Two chords on one tick: no single strum describes them.
        entry.brush = undefined;
      } else {
        entry = { pitches: new Set(), end: 0, velocity: 1, brush: brushOf(cluster, tempo) };
        byTick.set(tick, entry);
      }
      for (const note of cluster.notes) {
        entry.pitches.add(note.midi);
        entry.end = Math.max(entry.end, note.end);
        entry.velocity = Math.max(entry.velocity, note.velocity);
      }
    }
  }

  const onsets: Onset[] = [...byTick.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([tick, e]) => ({
      tick,
      pitches: [...e.pitches].sort((a, b) => a - b),
      end: e.end,
      velocity: e.velocity,
      ...(e.brush ? { brush: e.brush } : {}),
    }));
  return { source, onsets, tripletWindows };
}

/**
 * Simplest grid whose snapping error stays within tolerance (a strict pass for quantised files,
 * then a looser one for humanised performances); otherwise the most accurate grid.
 */
function chooseGrid(offsets: number[], windowLength: number): GridCandidate {
  const scored = GRID_CANDIDATES.filter((c) => !c.triplet || windowLength % c.step === 0).map(
    (candidate) => {
      let maxError = 0;
      let sumSquares = 0;
      for (const offset of offsets) {
        const snapped = Math.min(
          windowLength,
          Math.round(offset / candidate.step) * candidate.step
        );
        const error = Math.abs(offset - snapped);
        maxError = Math.max(maxError, error);
        sumSquares += error * error;
      }
      return { candidate, maxError, sumSquares };
    }
  );
  for (const tolerance of SNAP_TOLERANCES) {
    const fit = scored.find((s) => s.maxError <= tolerance);
    if (fit) return fit.candidate;
  }
  let best = scored[0];
  for (const s of scored) {
    if (s.sumSquares < best.sumSquares) best = s;
  }
  return best.candidate;
}

// ---------------------------------------------------------------------------
// Segments and beats
// ---------------------------------------------------------------------------

function buildSegments(onsets: Onset[], grid: BarGrid): Segment[] {
  const segments: Segment[] = [];
  const songEnd = grid.end;
  let cursor = 0;
  for (let i = 0; i < onsets.length; i++) {
    const onset = onsets[i];
    if (onset.tick >= songEnd) break;
    if (onset.tick > cursor) {
      segments.push({ start: cursor, end: onset.tick, onset: null });
    }
    const next = i + 1 < onsets.length ? Math.min(onsets[i + 1].tick, songEnd) : songEnd;
    const ownEnd = grid.ceilToEndGrid(Math.max(onset.end, onset.tick + 1));
    let noteEnd = next;
    if (i + 1 >= onsets.length) {
      noteEnd = Math.min(ownEnd, songEnd);
    } else if (ownEnd < next && next - ownEnd >= MIN_REST_TICKS) {
      noteEnd = ownEnd;
    }
    segments.push({ start: onset.tick, end: noteEnd, onset });
    if (noteEnd < next) {
      segments.push({ start: noteEnd, end: next, onset: null });
    }
    cursor = next;
  }
  if (cursor < songEnd) {
    segments.push({ start: cursor, end: songEnd, onset: null });
  }
  return segments;
}

/** Splits a segment into note values per bar, honouring triplet windows. */
function splitSegment(
  segment: Segment,
  grid: BarGrid,
  tripletWindows: Set<string>,
  emit: (barIndex: number, value: NoteValue) => void
): void {
  let pos = segment.start;
  while (pos < segment.end) {
    const barIndex = grid.indexAt(pos);
    const bar = grid.bars[barIndex];
    const barEnd = bar.start + bar.length;
    const offset = pos - bar.start;
    const windowIndex = Math.floor(offset / PPQ);
    if (tripletWindows.has(`${barIndex}:${windowIndex}`)) {
      const windowEnd = bar.start + Math.min((windowIndex + 1) * PPQ, bar.length);
      const pieceEnd = Math.min(segment.end, windowEnd);
      for (const value of splitTriplet(pieceEnd - pos)) emit(barIndex, value);
      pos = pieceEnd;
    } else {
      let limit = Math.min(segment.end, barEnd);
      for (let w = windowIndex + 1; bar.start + w * PPQ < limit; w++) {
        if (tripletWindows.has(`${barIndex}:${w}`)) {
          limit = bar.start + w * PPQ;
          break;
        }
      }
      for (const value of splitStraight(offset, limit - pos)) emit(barIndex, value);
      pos = limit;
    }
  }
}

function planBeats(q: QuantizedTrack, grid: BarGrid): PlannedBeat[][] {
  const perBar: PlannedBeat[][] = grid.bars.map(() => []);
  const onsetIndex = new Map<Onset, number>();
  q.onsets.forEach((o, i) => onsetIndex.set(o, i));
  for (const segment of buildSegments(q.onsets, grid)) {
    let first = true;
    const index = segment.onset ? (onsetIndex.get(segment.onset) ?? -1) : -1;
    splitSegment(segment, grid, q.tripletWindows, (barIndex, value) => {
      let kind: PlannedBeat['kind'] = 'rest';
      if (segment.onset && first) {
        kind = 'attack';
      } else if (segment.onset && q.source.role !== 'percussion') {
        // Continuation pieces are tied; drums do not sustain, so theirs stay rests.
        kind = 'tie';
      }
      first = false;
      perBar[barIndex].push({ value, kind, onsetIndex: index });
    });
  }
  return perBar;
}

// ---------------------------------------------------------------------------
// Tracks
// ---------------------------------------------------------------------------

interface ChannelPair {
  primary: number;
  secondary: number;
}

/** Distinct channels per melodic track (two when possible, for alphaTab's effect channel). */
function allocateChannels(sources: SourceTrack[], warnings: string[]): ChannelPair[] {
  const free: number[] = [];
  for (let c = 0; c < 16; c++) if (c !== PERCUSSION_CHANNEL) free.push(c);
  const melodicCount = sources.filter((s) => s.role !== 'percussion').length;
  const perTrack = melodicCount * 2 <= free.length ? 2 : 1;
  if (melodicCount > free.length) {
    warnings.push(
      `This song has ${melodicCount} melodic tracks but MIDI playback has only ${free.length} channels; some tracks share a channel and may play with the wrong instrument sound.`
    );
  }
  let next = 0;
  return sources.map((s) => {
    if (s.role === 'percussion') {
      return { primary: PERCUSSION_CHANNEL, secondary: PERCUSSION_CHANNEL };
    }
    const primary = free[next % free.length];
    const secondary = perTrack === 2 ? free[(next + 1) % free.length] : primary;
    next += perTrack;
    return { primary, secondary };
  });
}

function buildTrack(
  score: alphaTab.model.Score,
  q: QuantizedTrack,
  grid: BarGrid,
  channels: ChannelPair,
  midi: Midi,
  toTick: (t: number) => number,
  maxFret: number,
  warnings: string[]
): void {
  const source = q.source;
  const kind = trackKindFor(source.role);

  let tuning: number[] | undefined;
  let frets: Array<Array<{ string: number; fret: number }>> = [];
  if (kind === 'stringed') {
    const isBass = source.role === 'bass';
    const pitches = q.onsets.flatMap((o) => o.pitches).sort((a, b) => a - b);
    // Ignore a handful of stray low notes when choosing the tuning (they get transposed).
    const robustMin = pitches[Math.floor(pitches.length * 0.002)] ?? pitches[0];
    tuning = guessTuningForPitchRange(robustMin, pitches[pitches.length - 1], isBass);
    const assignment = assignFretsDetailed(
      q.onsets.map((o) => ({ midi: o.pitches })),
      tuning,
      { maxFret }
    );
    frets = assignment.positions.map((notes) =>
      notes.map((n) => ({ string: n.string, fret: n.fret }))
    );
    const preset = findTuningPreset(tuning);
    const isStandard =
      preset !== null && preset.id.endsWith('-standard') && tuning.length === (isBass ? 4 : 6);
    if (!isStandard) {
      warnings.push(
        `Track "${source.name}": tuning guessed as ${preset?.name ?? tuning.join(' ')} from its lowest notes.`
      );
    }
    if (assignment.transposedCount > 0) {
      warnings.push(
        `Track "${source.name}": ${assignment.transposedCount} note(s) outside the ${isBass ? 'bass' : 'guitar'} range were moved by an octave.`
      );
    }
    if (assignment.droppedCount > 0) {
      warnings.push(
        `Track "${source.name}": ${assignment.droppedCount} note(s) could not be placed on the strings and were left out.`
      );
    }
  }

  let percussionReplaced = 0;
  const percussionIds: number[][] =
    kind === 'percussion'
      ? q.onsets.map((o) => {
          const ids = new Set<number>();
          for (const p of o.pitches) {
            if (!isKnownDrumKey(p)) percussionReplaced++;
            ids.add(drumKeyToArticulationId(p));
          }
          return [...ids];
        })
      : [];
  if (percussionReplaced > 0) {
    warnings.push(
      `Track "${source.name}": ${percussionReplaced} drum note(s) use non-standard sounds and were mapped to the closest available drum.`
    );
  }

  const track = createTrack(score, {
    name: source.name,
    kind,
    program: source.program,
    primaryChannel: channels.primary,
    secondaryChannel: channels.secondary,
    tuning,
    volume: source.volume,
    balance: source.balance,
  });
  const staff = track.staves[0];
  const clef = chooseClef(source);
  const dynamic = velocityToDynamic(medianVelocity(source.notes));
  const keys = kind === 'percussion' ? null : keySignaturesPerBar(midi, grid, toTick);

  const plan = planBeats(q, grid);
  plan.forEach((beats, barIndex) => {
    const voice = appendBar(staff, clef);
    if (keys) {
      voice.bar.keySignature = keys[barIndex].key;
      voice.bar.keySignatureType = keys[barIndex].type;
    }
    for (const planned of beats) {
      const beat = appendBeat(voice, planned.value);
      beat.dynamics = dynamic;
      if (planned.kind === 'rest' || planned.onsetIndex < 0) continue;
      const onset = q.onsets[planned.onsetIndex];
      const isTie = planned.kind === 'tie';
      if (kind === 'stringed') {
        const positions = frets[planned.onsetIndex] ?? [];
        for (const pos of positions) {
          const note = addStringNote(beat, pos.string, pos.fret);
          note.isTieDestination = isTie;
        }
        if (!isTie && onset.brush && positions.length >= BRUSH_MIN_NOTES) {
          const B = alphaTab.model.BrushType;
          beat.brushType = onset.brush.down ? B.BrushDown : B.BrushUp;
          // Keep the strum inside the beat so the last string still sounds.
          beat.brushDuration = Math.max(
            1,
            Math.round(Math.min(onset.brush.ticks, planned.value.ticks / 2))
          );
        }
      } else if (kind === 'percussion') {
        for (const id of percussionIds[planned.onsetIndex] ?? []) {
          // Register the articulation on the track like alphaTab's importers do; the note
          // stores the index into Track.percussionArticulations.
          addPercussionNote(
            beat,
            track.getOrRegisterPercussionArticulation(createArticulation(id))
          );
        }
      } else {
        for (const pitch of onset.pitches) {
          const note = addPitchedNote(beat, pitch);
          note.isTieDestination = isTie;
        }
      }
    }
  });
}

function trackKindFor(role: TrackRole): TrackKind {
  if (role === 'percussion') return 'percussion';
  if (role === 'guitar' || role === 'bass') return 'stringed';
  return 'pitched';
}

function chooseClef(source: SourceTrack): alphaTab.model.Clef {
  const Clef = alphaTab.model.Clef;
  if (source.role === 'percussion') return Clef.Neutral;
  if (source.role === 'bass') return Clef.F4;
  if (source.role === 'guitar') return Clef.G2;
  let sum = 0;
  for (const n of source.notes) sum += n.midi;
  return sum / source.notes.length < 57 ? Clef.F4 : Clef.G2;
}

function medianVelocity(notes: SourceNote[]): number {
  const v = notes.map((n) => n.velocity).sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)] ?? 96;
}

function keySignaturesPerBar(
  midi: Midi,
  grid: BarGrid,
  toTick: (t: number) => number
): Array<{ key: alphaTab.model.KeySignature; type: alphaTab.model.KeySignatureType }> {
  const events = midi.header.keySignatures
    .map((k) => ({
      tick: toTick(k.ticks),
      sharps: KEY_NAMES.indexOf(k.key) - 7,
      minor: k.scale === 'minor',
    }))
    .filter((k) => k.sharps >= -7 && k.sharps <= 7)
    .sort((a, b) => a.tick - b.tick);
  let index = 0;
  let sharps = 0;
  let minor = false;
  return grid.bars.map((bar) => {
    while (index < events.length && events[index].tick <= bar.start + STRAIGHT_GRID_TICKS) {
      sharps = events[index].sharps;
      minor = events[index].minor;
      index++;
    }
    return {
      key: sharps as alphaTab.model.KeySignature,
      type: minor ? alphaTab.model.KeySignatureType.Minor : alphaTab.model.KeySignatureType.Major,
    };
  });
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}
