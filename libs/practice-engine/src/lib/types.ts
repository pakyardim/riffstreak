/**
 * Shared contract for the RiffStreak song-practice engine.
 *
 * Every module in this library (score / dsp / align / scoring) and the desktop app
 * talk to each other only through these types. Change them deliberately.
 *
 * Conventions
 * - Pitches are MIDI note numbers (E2 = 40, A4 = 69). Fractional values allowed for estimates.
 * - Strings are numbered like alphaTab: 1 = LOWEST string (low E on a standard guitar),
 *   N = highest string. `tuning[0]` is therefore the open pitch of the lowest string.
 * - Ticks are alphaTab MIDI ticks, PPQ = 960, on the PLAYBACK timeline (repeats unrolled),
 *   i.e. the same ticks alphaTab's player, tick cache and `playbackRange` use.
 * - "Song ms" (`*Ms` on reference objects) = position in the song at playback speed 1.0.
 * - "Real ms" = wall-clock milliseconds the player experienced (song ms / speed).
 *   Timing errors shown to the user are always real ms.
 * - Detection timestamps (`timeSec`) are on the input AudioContext clock (seconds).
 */

export const PPQ = 960;

// ---------------------------------------------------------------------------
// Song import / summary
// ---------------------------------------------------------------------------

export type SongFormat = 'midi' | 'guitar-pro' | 'musicxml';

export interface TrackSummary {
  /** alphaTab track index in the imported score. */
  index: number;
  name: string;
  isPercussion: boolean;
  /** 0 for non-stringed tracks. */
  stringCount: number;
  /** Open-string MIDI pitches, lowest string first. Empty for non-stringed tracks. */
  tuning: number[];
  capo: number;
  /** Number of attacked (non-tied, non-rest) notes in the first staff. */
  noteCount: number;
  /** Heuristic: stringed, 6/7/8 strings, not bass-range, not percussion. */
  isGuitarLike: boolean;
}

export interface SongSummary {
  title: string;
  artist: string;
  format: SongFormat;
  tracks: TrackSummary[];
  /** Number of score (master) bars, repeats NOT unrolled. */
  barCount: number;
  /** Playback length at speed 1 with repeats unrolled. */
  durationMs: number;
  initialTempo: number;
  /** Time signature of the first bar, e.g. [4, 4]. */
  timeSignature: [number, number];
  /** Index of the track we suggest the user plays (first guitar-like track with notes). */
  suggestedTrackIndex: number;
}

// ---------------------------------------------------------------------------
// Reference timeline (what the user is supposed to play)
// ---------------------------------------------------------------------------

export interface TempoPoint {
  /** Absolute playback tick where this tempo starts. */
  tick: number;
  /** Quarter notes per minute. */
  bpm: number;
  /** Song ms at `tick` (precomputed). */
  ms: number;
}

export interface TempoMap {
  ppq: number;
  /** Sorted by tick, first point at tick 0. */
  points: TempoPoint[];
}

export interface ExpectedNote {
  midi: number;
  /** 1 = lowest string. 0 if unknown (non-stringed source). */
  string: number;
  fret: number;
  /** Dead / muted ("x") note: percussive, pitch must not be checked. */
  isDead: boolean;
  isGhost: boolean;
  isHarmonic: boolean;
  /** Reached by hammer-on / pull-off / legato slide: weak or no pick attack expected. */
  isLegatoDestination: boolean;
}

export interface ExpectedEvent {
  /** Sequential index in playback order (0..events.length-1). Stable for a ReferenceTrack. */
  id: number;
  /** Absolute playback tick. */
  tick: number;
  durationTicks: number;
  /** Song ms at speed 1. */
  timeMs: number;
  durationMs: number;
  /** Score master-bar index (alphaTab MasterBar.index, 0-based). */
  barIndex: number;
  /** Index into ReferenceTrack.bars (repeat-unrolled playback order). */
  playbackBarIndex: number;
  /** alphaTab Beat.id of the beat that produced this event (for rendering overlays). */
  beatId: number;
  /**
   * Notes that need a NEW attack at this moment. Tie destinations are excluded;
   * an alphaTab beat whose notes are all tie destinations or rests produces no event.
   */
  notes: ExpectedNote[];
  /** True when every note is a legato destination (expect a pitch change, maybe no attack). */
  isLegato: boolean;
  /** True when every note is dead/muted (only timing can be checked). */
  isPercussive: boolean;
}

export interface ReferenceBar {
  /** Index in playback order. */
  index: number;
  /** Score master-bar index. */
  barIndex: number;
  /** 1-based bar number to show the user (score bar number). */
  barNumber: number;
  startTick: number;
  endTick: number;
  startMs: number;
  endMs: number;
  timeSignature: [number, number];
  /** Tempo at bar start. */
  bpm: number;
}

export interface ReferenceTrack {
  trackIndex: number;
  staffIndex: number;
  /** Lowest string first (see conventions). */
  tuning: number[];
  events: ExpectedEvent[];
  bars: ReferenceBar[];
  tempoMap: TempoMap;
  totalTicks: number;
  totalMs: number;
}

/** A tick range on the playback timeline, e.g. a loop. `endTick` is exclusive. */
export interface TickRange {
  startTick: number;
  endTick: number;
}

// ---------------------------------------------------------------------------
// Detection (DSP)
// ---------------------------------------------------------------------------

/** Salience vector covers MIDI notes SALIENCE_MIN_MIDI..SALIENCE_MAX_MIDI inclusive. */
export const SALIENCE_MIN_MIDI = 36; // C2 (drop tunings)
export const SALIENCE_MAX_MIDI = 96; // C7 (24th fret high E + harmonics headroom)
export const SALIENCE_SIZE = SALIENCE_MAX_MIDI - SALIENCE_MIN_MIDI + 1;

export interface AnalyzerOptions {
  sampleRate: number;
  /** Signal below this level never produces onsets. Default -55 dBFS. */
  noiseGateDb?: number;
  /** Minimum time between two onsets. Default 45 ms. */
  minInterOnsetMs?: number;
  /** Onset detection sensitivity 0..1 (higher = more onsets). Default 0.5. */
  sensitivity?: number;
  /** Emit LevelFrame roughly every N ms. Default 50. */
  levelIntervalMs?: number;
  /** Lowest pitch the pitch tracker looks for (MIDI). Default 35 (B1, 7-string / drop tunings). */
  minMidi?: number;
  /** Highest fundamental the pitch tracker looks for (MIDI). Default 90. */
  maxMidi?: number;
}

export type OnsetKind = 'attack' | 'pitch-change';

export interface DetectedOnset {
  /** Input-clock time of the onset in seconds (NOT latency compensated). */
  timeSec: number;
  kind: OnsetKind;
  /** Onset novelty, roughly 0..1 (can exceed 1 for very hard attacks). */
  strength: number;
  /** Monophonic pitch estimate (fractional MIDI) measured shortly after the onset, or null. */
  pitchMidi: number | null;
  /** 0..1 clarity of `pitchMidi`. */
  pitchConfidence: number;
  /**
   * Harmonic salience for every MIDI note in SALIENCE_MIN_MIDI..SALIENCE_MAX_MIDI,
   * measured shortly after the onset, normalised so the max is 1 (all zeros if silent).
   * Used for score-informed checking of chords / double stops.
   */
  salience: number[];
  /** Level around the onset. */
  rmsDb: number;
}

export interface LevelFrame {
  timeSec: number;
  rmsDb: number;
  peakDb: number;
}

export type AnalyzerEvent =
  | { type: 'onset'; onset: DetectedOnset }
  | { type: 'level'; level: LevelFrame };

/** Messages main thread -> analysis worker. */
export type AnalysisWorkerRequest =
  | { type: 'init'; options: AnalyzerOptions }
  /** `startFrame` = AudioContext frame index of samples[0] (currentFrame in the worklet). */
  | { type: 'audio'; samples: Float32Array; startFrame: number }
  | { type: 'reset' };

/** Messages analysis worker -> main thread. */
export type AnalysisWorkerResponse =
  | { type: 'ready' }
  | { type: 'events'; events: AnalyzerEvent[] }
  | { type: 'error'; message: string };

// ---------------------------------------------------------------------------
// Alignment / matching
// ---------------------------------------------------------------------------

export type PracticeMode = 'realtime' | 'free';

export interface MatchOptions {
  /** Max |offset| (REAL ms) for a detection to count for an event. Default 150. */
  hitWindowMs: number;
  /** |offset| <= this is "perfect" (real ms). Default 35. */
  perfectWindowMs: number;
  /** |offset| <= this is "good" (real ms); beyond it is early/late. Default 75. */
  goodWindowMs: number;
  /** Playback speed (0.25..1.5). Song-ms windows = real windows * speed. */
  speed: number;
  /** Pitch tolerance for monophonic matches in semitones. Default 0.5. */
  pitchToleranceSemitones: number;
  /** Fraction of chord notes that must be present for a full hit. Default 0.6. */
  chordMinRatio: number;
  /** Ignore pitch entirely (calibration / rhythm-only practice). Default false. */
  ignorePitch: boolean;
}

export const DEFAULT_MATCH_OPTIONS: MatchOptions = {
  hitWindowMs: 150,
  perfectWindowMs: 35,
  goodWindowMs: 75,
  speed: 1,
  pitchToleranceSemitones: 0.5,
  chordMinRatio: 0.6,
  ignorePitch: false,
};

/** A detection already converted to song time (latency compensated). */
export interface TimedDetection {
  songMs: number;
  onset: DetectedOnset;
}

export type NoteVerdict = 'hit' | 'partial-chord' | 'wrong-pitch' | 'missed';
export type TimingGrade = 'perfect' | 'good' | 'early' | 'late';

export interface NoteResult {
  eventId: number;
  barIndex: number;
  playbackBarIndex: number;
  beatId: number;
  /** Loop pass this result belongs to (0 for the first time through). */
  pass: number;
  verdict: NoteVerdict;
  /** Played - expected, REAL ms (+ = late). null when missed. */
  timingOffsetMs: number | null;
  timingGrade: TimingGrade | null;
  expectedMidi: number[];
  /** Pitches we believe were played (rounded MIDI), null when missed. */
  playedMidi: number[] | null;
  matchedNoteCount: number;
  expectedNoteCount: number;
  /** Song ms of the matched detection, null when missed. */
  playedSongMs: number | null;
}

/** A detection that matched no expected event. */
export interface ExtraNote {
  songMs: number;
  midi: number | null;
  pass: number;
}

export interface LiveStats {
  judged: number;
  hits: number;
  /** hits (partial chords count 0.5) / judged * 100, 0 when nothing judged. */
  accuracyPct: number;
  streak: number;
  bestStreak: number;
  lastOffsetMs: number | null;
  meanAbsOffsetMs: number | null;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export type TimingTendency = 'early' | 'late' | 'steady';

export interface BarStat {
  /** Score master-bar index. Results from repeated occurrences of a bar are merged. */
  barIndex: number;
  barNumber: number;
  notes: number;
  hits: number;
  partial: number;
  wrongPitch: number;
  missed: number;
  accuracyPct: number;
  /** Mean signed offset of hits (real ms), null when no hits. */
  meanOffsetMs: number | null;
  meanAbsOffsetMs: number | null;
  tendency: TimingTendency | null;
}

export type SuggestionKind =
  | 'loop-section'
  | 'slow-down'
  | 'speed-up'
  | 'timing-early'
  | 'timing-late'
  | 'timing-inconsistent'
  | 'pitch'
  | 'chords'
  | 'legato'
  | 'tempo-drift'
  | 'calibrate'
  | 'great-job';

export interface Suggestion {
  kind: SuggestionKind;
  severity: 'info' | 'tip' | 'warn';
  title: string;
  detail: string;
  /** Inclusive score bar index range this suggestion is about. */
  barRange?: [number, number];
  /** Suggested playback speed (0.25..1.5) when relevant. */
  recommendedSpeed?: number;
}

export interface SessionReport {
  version: 1;
  mode: PracticeMode;
  trackIndex: number;
  speed: number;
  /** Score bar range practiced (inclusive), null = whole song. */
  barRange: [number, number] | null;
  startedAt: string; // ISO
  durationMs: number;
  passes: number;
  totalNotes: number;
  hits: number;
  partialChords: number;
  wrongPitch: number;
  missed: number;
  extras: number;
  /** (hits + 0.5 * partial) / totalNotes * 100. The headline number. */
  accuracyPct: number;
  /** Of notes that were played (not missed): share with correct pitch. */
  pitchAccuracyPct: number;
  /** Of hits: share within the good window. */
  timingAccuracyPct: number;
  meanOffsetMs: number | null;
  meanAbsOffsetMs: number | null;
  stdOffsetMs: number | null;
  /** Share of hits graded early / late. */
  earlyPct: number;
  latePct: number;
  bestStreak: number;
  /** Free mode only: user's average tempo / reference tempo (1 = same). */
  tempoRatio: number | null;
  bars: BarStat[];
  /** Up to 3 weakest bars (min 2 notes), worst first. */
  worstBars: BarStat[];
  suggestions: Suggestion[];
  /** Per-note results, compact enough to store (used for history / heatmap). */
  results: NoteResult[];
}

export interface ReportContext {
  mode: PracticeMode;
  trackIndex: number;
  speed: number;
  /** The range the session covered, null = whole song. */
  range: TickRange | null;
  startedAt: string;
  durationMs: number;
  passes: number;
  extras: ExtraNote[];
  /** Free mode: tempo ratio from the offline aligner. */
  tempoRatio?: number | null;
  options: MatchOptions;
}
