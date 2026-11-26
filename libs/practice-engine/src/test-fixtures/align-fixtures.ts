/**
 * Hand-built reference tracks and synthetic detections for align/ and scoring/ tests.
 * Independent of score/ and dsp/ so these modules can be tested in isolation.
 */
import {
  DEFAULT_MATCH_OPTIONS,
  type DetectedOnset,
  type ExpectedEvent,
  type ExpectedNote,
  type OnsetKind,
  PPQ,
  type ReferenceBar,
  type ReferenceTrack,
  type ReportContext,
  SALIENCE_MAX_MIDI,
  SALIENCE_MIN_MIDI,
  SALIENCE_SIZE,
  type TempoMap,
  type TempoPoint,
  type TimedDetection,
} from '../lib/types';
import { salienceTemplates } from '../lib/align/pitch-presence';

export const STANDARD_GUITAR = [40, 45, 50, 55, 59, 64];

/** Report context with defaults (realtime, speed 1, whole song, one pass, no extras). */
export function makeReportContext(partial: Partial<ReportContext> = {}): ReportContext {
  return {
    mode: 'realtime',
    trackIndex: 0,
    speed: 1,
    range: null,
    startedAt: '2026-11-26T10:00:00.000Z',
    durationMs: 60_000,
    passes: 1,
    extras: [],
    tempoRatio: null,
    options: { ...DEFAULT_MATCH_OPTIONS },
    ...partial,
  };
}

export interface FixtureEvent {
  /** Position in quarter notes on the playback timeline (0 = song start). */
  beat: number;
  midi: number[];
  /** Length in quarter notes. Default 1. */
  durationBeats?: number;
  legato?: boolean;
  dead?: boolean;
  harmonic?: boolean;
}

export interface FixtureReferenceOptions {
  bpm?: number;
  timeSig?: [number, number];
  events: FixtureEvent[];
  /** Tempo changes in quarter notes from the start. */
  tempoChanges?: Array<{ beat: number; bpm: number }>;
  /** Score bar index of each playback bar (simulates repeats), e.g. [0, 1, 0, 1, 2]. */
  barOrder?: number[];
  /** Number of playback bars (default: enough for the events). */
  barCount?: number;
  tuning?: number[];
  trackIndex?: number;
}

/** mulberry32 PRNG returning [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildTempoMap(bpm: number, changes: Array<{ beat: number; bpm: number }>): TempoMap {
  const sorted = [...changes].sort((a, b) => a.beat - b.beat).filter((c) => c.beat > 0);
  const points: TempoPoint[] = [{ tick: 0, bpm, ms: 0 }];
  for (const c of sorted) {
    const prev = points[points.length - 1];
    const tick = Math.round(c.beat * PPQ);
    const ms = prev.ms + ((tick - prev.tick) * 60000) / (prev.bpm * PPQ);
    points.push({ tick, bpm: c.bpm, ms });
  }
  return { ppq: PPQ, points };
}

export function fixtureTickToMs(map: TempoMap, tick: number): number {
  let p = map.points[0];
  for (const point of map.points) {
    if (point.tick <= tick) p = point;
    else break;
  }
  return p.ms + ((tick - p.tick) * 60000) / (p.bpm * map.ppq);
}

function fretFor(midi: number, tuning: number[]): { string: number; fret: number } {
  let best = { string: 0, fret: 0 };
  let bestFret = Number.POSITIVE_INFINITY;
  tuning.forEach((open, idx) => {
    const fret = midi - open;
    if (fret >= 0 && fret <= 24 && fret < bestFret) {
      bestFret = fret;
      best = { string: idx + 1, fret };
    }
  });
  return best;
}

/** Builds a ReferenceTrack with ticks, song ms, bars and a tempo map computed like the real one. */
export function makeReference(options: FixtureReferenceOptions): ReferenceTrack {
  const bpm = options.bpm ?? 120;
  const timeSig = options.timeSig ?? [4, 4];
  const tuning = options.tuning ?? STANDARD_GUITAR;
  const tempoMap = buildTempoMap(bpm, options.tempoChanges ?? []);
  const ticksPerBar = Math.round((timeSig[0] * PPQ * 4) / timeSig[1]);

  const specs = [...options.events].sort((a, b) => a.beat - b.beat);
  const lastEnd = specs.reduce(
    (acc, s) => Math.max(acc, Math.round((s.beat + (s.durationBeats ?? 1)) * PPQ)),
    0
  );
  const barCount =
    options.barOrder?.length ?? options.barCount ?? Math.max(1, Math.ceil(lastEnd / ticksPerBar));
  const barOrder = options.barOrder ?? Array.from({ length: barCount }, (_, i) => i);

  const bars: ReferenceBar[] = barOrder.map((barIndex, index) => {
    const startTick = index * ticksPerBar;
    const endTick = startTick + ticksPerBar;
    const tempoAtStart = [...tempoMap.points].reverse().find((p) => p.tick <= startTick);
    return {
      index,
      barIndex,
      barNumber: barIndex + 1,
      startTick,
      endTick,
      startMs: fixtureTickToMs(tempoMap, startTick),
      endMs: fixtureTickToMs(tempoMap, endTick),
      timeSignature: [timeSig[0], timeSig[1]],
      bpm: tempoAtStart ? tempoAtStart.bpm : bpm,
    };
  });

  const events: ExpectedEvent[] = specs.map((spec, id) => {
    const tick = Math.round(spec.beat * PPQ);
    const durationTicks = Math.round((spec.durationBeats ?? 1) * PPQ);
    const playbackBarIndex = Math.min(bars.length - 1, Math.floor(tick / ticksPerBar));
    const notes: ExpectedNote[] = spec.midi.map((midi) => ({
      midi,
      ...fretFor(midi, tuning),
      isDead: spec.dead ?? false,
      isGhost: false,
      isHarmonic: spec.harmonic ?? false,
      isLegatoDestination: spec.legato ?? false,
    }));
    const timeMs = fixtureTickToMs(tempoMap, tick);
    return {
      id,
      tick,
      durationTicks,
      timeMs,
      durationMs: fixtureTickToMs(tempoMap, tick + durationTicks) - timeMs,
      barIndex: bars[playbackBarIndex].barIndex,
      playbackBarIndex,
      beatId: 1000 + id,
      notes,
      isLegato: notes.length > 0 && notes.every((n) => n.isLegatoDestination),
      isPercussive: notes.length > 0 && notes.every((n) => n.isDead),
    };
  });

  const totalTicks = Math.max(lastEnd, bars.length * ticksPerBar);
  return {
    trackIndex: options.trackIndex ?? 0,
    staffIndex: 0,
    tuning,
    events,
    bars,
    tempoMap,
    totalTicks,
    totalMs: fixtureTickToMs(tempoMap, totalTicks),
  };
}

/** One event per beat: `pattern` repeats over `beats` quarter notes. */
export function quarterNotes(beats: number, pattern: number[][]): FixtureEvent[] {
  return Array.from({ length: beats }, (_, beat) => ({
    beat,
    midi: pattern[beat % pattern.length],
  }));
}

export interface OnsetOptions {
  timeSec?: number;
  kind?: OnsetKind;
  strength?: number;
  /** Monophonic estimate; default = lowest played pitch (null when nothing is played). */
  pitchMidi?: number | null;
  pitchConfidence?: number;
  rmsDb?: number;
}

/**
 * Synthetic detection whose salience vector looks like the analyzer's: the sum of the salience of
 * an ideal harmonic tone per played pitch (strings at slightly different levels), normalised so
 * the max is 1. Like the real thing it has strong leakage onto octaves, fifths and sub-harmonics
 * (0.5–0.9), so a "nearby" salience peak is never proof that a note was played.
 * Realistic end-to-end checks feed the real analyzer instead (see align-dsp-fixtures.ts).
 */
export function makeOnset(played: number[], options: OnsetOptions = {}): DetectedOnset {
  const salience = new Array<number>(SALIENCE_SIZE).fill(0);
  const { templates } = salienceTemplates();
  played.forEach((p, k) => {
    const midi = Math.round(p);
    if (midi < SALIENCE_MIN_MIDI || midi > SALIENCE_MAX_MIDI) return;
    const template = templates[midi - SALIENCE_MIN_MIDI];
    const level = 1 - 0.08 * (k % 3);
    for (let i = 0; i < SALIENCE_SIZE; i++) salience[i] += level * template[i];
  });
  const max = Math.max(...salience);
  const normalised = max > 0 ? salience.map((v) => v / max) : salience;
  const defaultPitch = played.length > 0 ? Math.min(...played) : null;
  return {
    timeSec: options.timeSec ?? 0,
    kind: options.kind ?? 'attack',
    strength: options.strength ?? 0.8,
    pitchMidi: options.pitchMidi !== undefined ? options.pitchMidi : defaultPitch,
    pitchConfidence: options.pitchConfidence ?? (played.length === 1 ? 0.92 : 0.5),
    salience: normalised,
    rmsDb: options.rmsDb ?? -18,
  };
}

export function makeDetection(
  songMs: number,
  played: number[],
  options: OnsetOptions = {}
): TimedDetection {
  return { songMs, onset: makeOnset(played, { timeSec: songMs / 1000, ...options }) };
}

/** Pitches a correct performance produces for an event ([] for dead / percussive notes). */
export function expectedPitches(e: ExpectedEvent): number[] {
  if (e.isPercussive) return [];
  return e.notes.filter((n) => !n.isDead).map((n) => n.midi);
}

/** Legato destinations are detected as pitch changes, everything else as attacks. */
function defaultKind(e: ExpectedEvent): OnsetKind {
  return e.isLegato ? 'pitch-change' : 'attack';
}

export interface RealtimePerformance {
  /** Played - expected in REAL ms (+ = late). */
  offsetRealMs?: number | ((e: ExpectedEvent, index: number) => number);
  speed?: number;
  skip?: (e: ExpectedEvent, index: number) => boolean;
  /** Pitches played for an event (default: the expected pitches; [] for dead events). */
  pitches?: (e: ExpectedEvent, index: number) => number[];
  kind?: (e: ExpectedEvent) => OnsetKind;
  events?: ExpectedEvent[];
}

/** Detections a player would produce in realtime mode (song ms, latency compensated). */
export function performRealtime(
  ref: ReferenceTrack,
  perf: RealtimePerformance = {}
): TimedDetection[] {
  const speed = perf.speed ?? 1;
  const events = perf.events ?? ref.events;
  const out: TimedDetection[] = [];
  events.forEach((e, index) => {
    if (perf.skip?.(e, index)) return;
    const offset =
      typeof perf.offsetRealMs === 'function'
        ? perf.offsetRealMs(e, index)
        : (perf.offsetRealMs ?? 0);
    const pitches = perf.pitches ? perf.pitches(e, index) : expectedPitches(e);
    const kind = perf.kind ? perf.kind(e) : defaultKind(e);
    out.push(makeDetection(e.timeMs + offset * speed, pitches, { kind }));
  });
  return out.sort((a, b) => a.songMs - b.songMs);
}

export interface FreePerformance {
  /** Real ms before the first note. Default 1500. */
  startDelayMs?: number;
  /** Played ms per reference ms (1.25 = 20 % slower tempo), or a function of reference ms giving
   * the cumulative played time (ms since the first note). */
  stretch?: number | ((refMsFromFirst: number) => number);
  jitterMs?: number;
  seed?: number;
  skip?: (e: ExpectedEvent, index: number) => boolean;
  /** Extra offset for single events (REAL ms). */
  offsetMs?: (e: ExpectedEvent, index: number) => number;
  pitches?: (e: ExpectedEvent, index: number) => number[];
}

/** Detections for free mode (`timeMs` = real ms since start). */
export function performFree(
  events: ExpectedEvent[],
  perf: FreePerformance = {}
): Array<{ timeMs: number; onset: DetectedOnset }> {
  const rnd = seededRandom(perf.seed ?? 7);
  const start = perf.startDelayMs ?? 1500;
  const first = events.length > 0 ? events[0].timeMs : 0;
  const stretch = perf.stretch ?? 1;
  const map = (refMs: number): number =>
    typeof stretch === 'function' ? stretch(refMs - first) : (refMs - first) * stretch;
  const out: Array<{ timeMs: number; onset: DetectedOnset }> = [];
  events.forEach((e, index) => {
    const jitter = perf.jitterMs ? (rnd() * 2 - 1) * perf.jitterMs : 0;
    if (perf.skip?.(e, index)) return;
    const timeMs = start + map(e.timeMs) + jitter + (perf.offsetMs?.(e, index) ?? 0);
    const pitches = perf.pitches ? perf.pitches(e, index) : expectedPitches(e);
    out.push({
      timeMs,
      onset: makeOnset(pitches, {
        timeSec: timeMs / 1000,
        kind: defaultKind(e),
      }),
    });
  });
  return out.sort((a, b) => a.timeMs - b.timeMs);
}

/** A melodic line that avoids long runs of identical pitches (good for alignment tests). */
export function melody(beats: number, seed = 3, stepBeats = 0.5): FixtureEvent[] {
  const rnd = seededRandom(seed);
  const scale = [40, 43, 45, 47, 50, 52, 55, 57, 59, 62, 64, 67];
  const out: FixtureEvent[] = [];
  let prev = -1;
  for (let k = 0; k * stepBeats < beats; k++) {
    let idx = Math.floor(rnd() * scale.length);
    if (idx === prev) idx = (idx + 1) % scale.length;
    prev = idx;
    out.push({ beat: k * stepBeats, midi: [scale[idx]], durationBeats: stepBeats });
  }
  return out;
}
