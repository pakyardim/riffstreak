import type { BackingMode, BackingSource, SongPracticeSettings } from '../api/songs-api';
import type {
  LiveStats,
  NoteResult,
  PracticeMode,
  SongFormat,
  SongSummary,
  TickRange,
  TimingTendency,
  TrackSummary,
} from '@riffstreak/practice-engine';

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/** File extensions the importer understands (MIDI, Guitar Pro 3–8, MusicXML). */
export const SONG_FILE_EXTENSIONS = [
  '.mid',
  '.midi',
  '.gp',
  '.gp3',
  '.gp4',
  '.gp5',
  '.gpx',
  '.musicxml',
  '.xml',
  '.mxl',
] as const;

/** `accept` attribute for the file picker. */
export const SONG_FILE_ACCEPT = SONG_FILE_EXTENSIONS.join(',');

/** api-hub rejects uploads above 10 MB. */
export const MAX_SONG_FILE_BYTES = 10 * 1024 * 1024;

export function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot >= 0 ? fileName.slice(dot).toLowerCase() : '';
}

export function isSupportedSongFile(fileName: string): boolean {
  return (SONG_FILE_EXTENSIONS as readonly string[]).includes(fileExtension(fileName));
}

/** "Master of Puppets.gp5" -> "Master of Puppets". */
export function titleFromFileName(fileName: string): string {
  const base = fileName.replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled song';
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export const FORMAT_LABELS: Record<SongFormat, string> = {
  midi: 'MIDI',
  'guitar-pro': 'Guitar Pro',
  musicxml: 'MusicXML',
};

export function formatPct(value: number | null | undefined, digits = 0): string {
  if (value == null || !Number.isFinite(value)) {
    return '–';
  }
  return `${value.toFixed(digits)}%`;
}

/** 83500 -> "1:24". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '0:00';
  }
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Signed milliseconds, e.g. "+12 ms", "−40 ms", "0 ms". */
export function formatOffsetMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) {
    return '–';
  }
  const r = Math.round(ms);
  if (r === 0) {
    return '0 ms';
  }
  return r > 0 ? `+${r} ms` : `−${Math.abs(r)} ms`;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", or a date. */
export function formatRelativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) {
    return 'Never';
  }
  const then = new Date(iso);
  const diffMs = now.getTime() - then.getTime();
  if (!Number.isFinite(diffMs)) {
    return 'Never';
  }
  const min = Math.floor(diffMs / 60000);
  if (min < 1) {
    return 'just now';
  }
  if (min < 60) {
    return `${min} min ago`;
  }
  const hours = Math.floor(min / 60);
  if (hours < 24) {
    return `${hours} h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days === 1) {
    return 'yesterday';
  }
  if (days < 7) {
    return `${days} days ago`;
  }
  return then.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatSpeed(speed: number): string {
  return `${Math.round(speed * 100)}%`;
}

export function formatBarRange(range: [number, number]): string {
  const a = range[0] + 1;
  const b = range[1] + 1;
  return a === b ? `bar ${a}` : `bars ${a}–${b}`;
}

export function tendencyText(
  meanOffsetMs: number | null,
  tendency?: TimingTendency | null
): string {
  if (meanOffsetMs == null) {
    return 'Not enough hits to judge your timing.';
  }
  let t: TimingTendency = 'steady';
  if (tendency) {
    t = tendency;
  } else if (meanOffsetMs > 20) {
    t = 'late';
  } else if (meanOffsetMs < -20) {
    t = 'early';
  }
  const abs = Math.abs(Math.round(meanOffsetMs));
  if (t === 'early') {
    return `You tend to rush — on average ${abs} ms ahead of the beat.`;
  }
  if (t === 'late') {
    return `You tend to drag — on average ${abs} ms behind the beat.`;
  }
  return 'Your timing is centred on the beat.';
}

// ---------------------------------------------------------------------------
// Practice settings
// ---------------------------------------------------------------------------

export const SPEED_MIN = 0.25;
export const SPEED_MAX = 1.25;
export const SPEED_STEP = 0.05;

export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) {
    return 1;
  }
  const snapped = Math.round(speed / SPEED_STEP) * SPEED_STEP;
  return Math.round(Math.min(SPEED_MAX, Math.max(SPEED_MIN, snapped)) * 100) / 100;
}

export function stepSpeed(speed: number, direction: 1 | -1): number {
  return clampSpeed(speed + direction * SPEED_STEP);
}

/**
 * Speed cannot change while a take is starting: alphaTab's `updatePlaybackSpeed` rescales the
 * elapsed COUNT-IN time and seeks the main song to it, so the song would start somewhere else
 * than the take's start and the skipped notes would be scored as missed. Changing speed while
 * the song is running is handled (the session re-anchors its clock).
 */
export function isSpeedLocked(status: string): boolean {
  return status === 'preparing' || status === 'count-in';
}

/** Drops setting changes that are not allowed in the current session status. */
export function allowedSettingsPatch<T extends { speed?: number }>(patch: T, status: string): T {
  if (!isSpeedLocked(status) || !('speed' in patch)) {
    return patch;
  }
  const { speed: _speed, ...rest } = patch;
  return rest as T;
}

export interface ResolvedPracticeSettings {
  trackIndex: number;
  speed: number;
  mode: PracticeMode;
  metronome: boolean;
  countIn: boolean;
  backing: BackingMode;
  /** Gain of the song's tracks, 0..1 (the metronome keeps its own level). */
  backingVolume: number;
  /** Gain of the song's own part (your track / the recording's guitar) under a full backing, 0..1. */
  partVolume: number;
  /** Inclusive score bar index range, null = whole song. */
  loopBars: [number, number] | null;
  loopEnabled: boolean;
  /**
   * Semitones the guitar sounds above the score at the input, -12..12: e.g. +4 for a guitar in
   * E standard on a C standard song, tuned down in Logic Pro (the input still hears E standard).
   */
  tuningOffset: number;
  /** Used when the song has a recording; otherwise the tab's synthesizer plays. */
  backingSource: BackingSource;
}

const BACKING_MODES: readonly BackingMode[] = ['full', 'mute-mine', 'mine-only', 'none'];

export const BACKING_VOLUME_STEP = 0.05;

export const TUNING_OFFSET_MAX = 12;

/** Whole semitones in -12..12; anything unusable becomes 0. */
export function clampTuningOffset(v: number | undefined | null): number {
  if (v == null || !Number.isFinite(v)) {
    return 0;
  }
  return Math.min(TUNING_OFFSET_MAX, Math.max(-TUNING_OFFSET_MAX, Math.round(v)));
}

/** Backing volume in 0..1, rounded to the slider step; anything unusable becomes full volume. */
export function clampBackingVolume(v: number | undefined | null): number {
  if (v == null || !Number.isFinite(v)) {
    return 1;
  }
  const stepped = Math.round(v / BACKING_VOLUME_STEP) * BACKING_VOLUME_STEP;
  return Math.min(1, Math.max(0, Math.round(stepped * 100) / 100));
}

/** The track has string tuning, so it can be drawn as tablature. */
export function hasTablature(t: Pick<TrackSummary, 'stringCount' | 'tuning'>): boolean {
  return t.stringCount > 0 && t.tuning.length > 0;
}

/**
 * Tracks the user can pick, best candidates first: guitar-like, then other stringed tracks, then
 * tracks without tablature (shown as standard notation). Percussion and empty tracks excluded.
 */
export function orderTracksForPractice(tracks: readonly TrackSummary[]): TrackSummary[] {
  const playable = tracks.filter((t) => !t.isPercussion && t.noteCount > 0);
  const rank = (t: TrackSummary): number => {
    if (!hasTablature(t)) {
      return 2;
    }
    return t.isGuitarLike ? 0 : 1;
  };
  return [...playable].sort((a, b) => rank(a) - rank(b) || a.index - b.index);
}

/** Track picker label, e.g. "Lead · 6-string" or "Piano · no tab". */
export function practiceTrackLabel(t: TrackSummary): string {
  const name = t.name.trim() || `Track ${t.index + 1}`;
  if (hasTablature(t)) {
    return `${name} · ${t.stringCount}-string`;
  }
  return `${name} · no tab`;
}

/** Display flags of an alphaTab staff that decide how it can be drawn. */
export interface StaffDisplayInfo {
  showTablature: boolean;
  tuning: ArrayLike<number>;
}

export type SheetNotation = 'tab' | 'standard';

/**
 * How the practised staff is drawn. alphaTab's Tab stave profile only draws staves with a
 * tuning and tablature enabled (`TabBarRendererFactory.canCreate`); anything else (a notation-only
 * MusicXML part, a MIDI track imported without strings) would render as a blank sheet, so it is
 * drawn as standard notation instead.
 */
export function sheetNotationFor(staff: StaffDisplayInfo | null | undefined): SheetNotation {
  return staff?.showTablature && staff.tuning.length > 0 ? 'tab' : 'standard';
}

export function normalizeBarRange(
  range: readonly [number, number] | null | undefined,
  barCount: number
): [number, number] | null {
  if (!range || barCount <= 0) {
    return null;
  }
  const [a, b] = range;
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return null;
  }
  const max = barCount - 1;
  const first = Math.min(max, Math.max(0, Math.round(Math.min(a, b))));
  const last = Math.min(max, Math.max(0, Math.round(Math.max(a, b))));
  return [first, last];
}

/** Fill defaults and repair stale values (deleted tracks, out-of-range bars, bad speeds). */
export function resolvePracticeSettings(
  saved: SongPracticeSettings | null | undefined,
  summary: SongSummary
): ResolvedPracticeSettings {
  const s = saved ?? {};
  const candidates = orderTracksForPractice(summary.tracks);
  const validIndex = (i: number | undefined): i is number =>
    i != null && summary.tracks.some((t) => t.index === i && !t.isPercussion);
  const suggested = summary.tracks.find((t) => t.index === summary.suggestedTrackIndex);
  // The import suggests the first pitched track when no guitar was recognised; a part with
  // tablature is still the better default.
  const suggestionUsable =
    validIndex(summary.suggestedTrackIndex) &&
    suggested != null &&
    (hasTablature(suggested) || !candidates.some(hasTablature));
  let trackIndex: number;
  if (validIndex(s.trackIndex)) {
    trackIndex = s.trackIndex;
  } else if (suggestionUsable) {
    trackIndex = summary.suggestedTrackIndex;
  } else {
    trackIndex = candidates[0]?.index ?? summary.tracks[0]?.index ?? 0;
  }
  const singleTrack = summary.tracks.filter((t) => !t.isPercussion).length <= 1;
  return {
    trackIndex,
    speed: clampSpeed(s.speed ?? 1),
    mode: s.mode === 'free' ? 'free' : 'realtime',
    metronome: s.metronome ?? singleTrack,
    countIn: s.countIn ?? true,
    backing: s.backing && BACKING_MODES.includes(s.backing) ? s.backing : 'mute-mine',
    backingVolume: clampBackingVolume(s.backingVolume),
    partVolume: clampBackingVolume(s.partVolume),
    loopBars: normalizeBarRange(s.loopBars, summary.barCount),
    loopEnabled: s.loopEnabled ?? false,
    tuningOffset: clampTuningOffset(s.tuningOffset),
    backingSource: s.backingSource === 'tab' ? 'tab' : 'recording',
  };
}

export function toSongPracticeSettings(r: ResolvedPracticeSettings): SongPracticeSettings {
  return {
    trackIndex: r.trackIndex,
    speed: r.speed,
    mode: r.mode,
    metronome: r.metronome,
    countIn: r.countIn,
    backing: r.backing,
    backingVolume: r.backingVolume,
    partVolume: r.partVolume,
    loopBars: r.loopBars,
    loopEnabled: r.loopEnabled,
    tuningOffset: r.tuningOffset,
    backingSource: r.backingSource,
  };
}

export function sameBarRange(
  a: readonly [number, number] | null,
  b: readonly [number, number] | null
): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a[0] === b[0] && a[1] === b[1];
}

// ---------------------------------------------------------------------------
// Loop section
// ---------------------------------------------------------------------------

/** A section the user dragged across the tab: alphaTab's own tick range and its bars. */
export interface LoopSelection {
  range: TickRange;
  bars: [number, number];
}

/**
 * The tick range to practise. A drag selection is used exactly as alphaTab made it: mapping it
 * to bars and back would, with repeats or alternate endings, grow it over the repeated section
 * (and write that back into alphaTab, replacing the user's selection). Bars typed in or picked
 * from a suggestion go through `barsToRange` (the engine's bar -> tick mapping).
 */
export function resolveLoopRange(
  loopBars: readonly [number, number] | null,
  selection: LoopSelection | null,
  barsToRange: (firstBar: number, lastBar: number) => TickRange
): TickRange | null {
  if (!loopBars) {
    return null;
  }
  if (selection && sameBarRange(selection.bars, loopBars)) {
    return { startTick: selection.range.startTick, endTick: selection.range.endTick };
  }
  return barsToRange(loopBars[0], loopBars[1]);
}

/**
 * The range written to alphaTab for a section (exclusive end). alphaTab's selection highlight
 * looks up the beat AT endTick, so stay inside the last bar.
 */
export function toAlphaTabPlaybackRange(range: TickRange | null): TickRange | null {
  return range
    ? { startTick: range.startTick, endTick: Math.max(range.startTick + 1, range.endTick - 1) }
    : null;
}

/** Tick ranges equal within alphaTab's one-tick rounding. */
export function sameTickRange(a: TickRange | null, b: TickRange | null): boolean {
  if (!a || !b) {
    return a === b;
  }
  return Math.abs(a.startTick - b.startTick) <= 1 && Math.abs(a.endTick - b.endTick) <= 1;
}

/** alphaTab reported back the range the app itself applied for `applied` (not a new selection). */
export function isEchoOfAppliedRange(reported: TickRange, applied: TickRange | null): boolean {
  return applied != null && sameTickRange(reported, toAlphaTabPlaybackRange(applied));
}

export function sameSettings(a: ResolvedPracticeSettings, b: ResolvedPracticeSettings): boolean {
  return (
    a.trackIndex === b.trackIndex &&
    a.speed === b.speed &&
    a.mode === b.mode &&
    a.metronome === b.metronome &&
    a.countIn === b.countIn &&
    a.backing === b.backing &&
    a.backingVolume === b.backingVolume &&
    a.partVolume === b.partVolume &&
    a.loopEnabled === b.loopEnabled &&
    a.tuningOffset === b.tuningOffset &&
    a.backingSource === b.backingSource &&
    sameBarRange(a.loopBars, b.loopBars)
  );
}

// ---------------------------------------------------------------------------
// Backing / synth mix
// ---------------------------------------------------------------------------

export interface BackingPlan {
  /** Track indexes to mute. */
  mute: number[];
  /** Track indexes to unmute. */
  unmute: number[];
}

/**
 * Which tracks the synth plays. In free mode the song itself is never played (only the
 * metronome click, when enabled), so every track is muted.
 */
export function planBacking(
  backing: BackingMode,
  trackIndexes: readonly number[],
  myTrack: number
): BackingPlan {
  switch (backing) {
    case 'full':
      return { mute: [], unmute: [...trackIndexes] };
    case 'mute-mine':
      return {
        mute: trackIndexes.filter((i) => i === myTrack),
        unmute: trackIndexes.filter((i) => i !== myTrack),
      };
    case 'mine-only':
      return {
        mute: trackIndexes.filter((i) => i !== myTrack),
        unmute: trackIndexes.filter((i) => i === myTrack),
      };
    case 'none':
    default:
      return { mute: [...trackIndexes], unmute: [] };
  }
}

export interface EffectivePlayback {
  backing: BackingMode;
  metronome: boolean;
}

/** What actually plays, given the user's choices, the mode and whether we are just listening. */
export function effectivePlayback(
  settings: Pick<ResolvedPracticeSettings, 'backing' | 'metronome' | 'mode'>,
  opts: { listening: boolean }
): EffectivePlayback {
  if (opts.listening) {
    return { backing: 'full', metronome: settings.metronome };
  }
  if (settings.mode === 'free') {
    return { backing: 'none', metronome: settings.metronome };
  }
  return {
    backing: settings.backing,
    metronome: settings.metronome || settings.backing === 'none',
  };
}

/**
 * Gain of the song's own part in what plays: `partVolume` under a full backing while practising
 * (listening plays the song as it is).
 */
export function effectivePartVolume(
  settings: Pick<ResolvedPracticeSettings, 'backing' | 'mode' | 'partVolume'>,
  opts: { listening: boolean }
): number {
  return effectivePlayback({ ...settings, metronome: false }, opts).backing === 'full' &&
    !opts.listening
    ? settings.partVolume
    : 1;
}

/**
 * How loud a take heard the song without its own part, and that part (0..1), with `backing`: the
 * gains its stems start at in the take's mix.
 */
export function playedStemGains(
  backing: BackingMode,
  partVolume: number
): { song: number; part: number } {
  switch (backing) {
    case 'full':
      return { song: 1, part: partVolume };
    case 'mute-mine':
      return { song: 1, part: 0 };
    case 'mine-only':
      return { song: 0, part: 1 };
    default:
      return { song: 0, part: 0 };
  }
}

/**
 * What plays the song: the song's recording when the user picked it and the song has one, and the
 * take hears something of it; the tab's synth otherwise (free mode and "Metronome Only" need its
 * metronome, which the recording player does not have).
 */
export function effectiveBackingSource(
  settings: Pick<ResolvedPracticeSettings, 'backingSource' | 'backing' | 'mode'>,
  hasRecording: boolean
): BackingSource {
  return settings.backingSource === 'recording' &&
    hasRecording &&
    settings.mode === 'realtime' &&
    settings.backing !== 'none'
    ? 'recording'
    : 'tab';
}

/** Why the tab plays although the recording is picked; null when the recording plays. */
export function recordingInactiveReason(
  settings: Pick<ResolvedPracticeSettings, 'backing' | 'mode'>
): string | null {
  if (settings.mode === 'free') {
    return 'Free mode plays the tab’s metronome, not the recording.';
  }
  if (settings.backing === 'none') {
    return '“Metronome Only” plays the tab’s metronome, not the recording.';
  }
  return null;
}

export const BACKING_LABELS: Record<BackingMode, string> = {
  full: 'Full Mix',
  'mute-mine': 'Mute My Part',
  'mine-only': 'My Part Only',
  none: 'Metronome Only',
};

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type ResultTone = 'good' | 'warn' | 'bad';

/** green = clean hit, yellow = partial chord or early/late hit, red = wrong pitch / missed. */
export function resultTone(r: Pick<NoteResult, 'verdict' | 'timingGrade'>): ResultTone {
  if (r.verdict === 'hit') {
    return r.timingGrade === 'early' || r.timingGrade === 'late' ? 'warn' : 'good';
  }
  if (r.verdict === 'partial-chord') {
    return 'warn';
  }
  return 'bad';
}

export function verdictLabel(r: Pick<NoteResult, 'verdict' | 'timingGrade'>): string {
  switch (r.verdict) {
    case 'hit':
      if (r.timingGrade === 'perfect') {
        return 'Perfect';
      }
      if (r.timingGrade === 'early') {
        return 'Early';
      }
      if (r.timingGrade === 'late') {
        return 'Late';
      }
      return 'Good';
    case 'partial-chord':
      return 'Partial chord';
    case 'wrong-pitch':
      return 'Wrong note';
    case 'missed':
    default:
      return 'Missed';
  }
}

/**
 * Merge new results into a beatId -> result map where the most recent loop pass wins
 * (within a pass, later results replace earlier ones for the same beat).
 * Returns true if the map changed.
 */
export function mergeLatestResults(
  map: Map<number, NoteResult>,
  results: readonly NoteResult[]
): boolean {
  let changed = false;
  for (const r of results) {
    const prev = map.get(r.beatId);
    if (!prev || r.pass >= prev.pass) {
      map.set(r.beatId, r);
      changed = true;
    }
  }
  return changed;
}

export const EMPTY_LIVE_STATS: LiveStats = {
  judged: 0,
  hits: 0,
  accuracyPct: 0,
  streak: 0,
  bestStreak: 0,
  lastOffsetMs: null,
  meanAbsOffsetMs: null,
};

// ---------------------------------------------------------------------------
// Latency calibration
// ---------------------------------------------------------------------------

export const CALIBRATION_MIN_HITS = 8;

export interface CalibrationStats {
  count: number;
  /** Median of the middle 60 % of offsets (ms, + = detected late). null when too few hits. */
  medianMs: number | null;
  /** Standard deviation of the middle 60 % (ms). */
  spreadMs: number | null;
  enough: boolean;
}

export function calibrationStats(offsetsMs: readonly number[]): CalibrationStats {
  const values = offsetsMs.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const count = values.length;
  if (count < CALIBRATION_MIN_HITS) {
    return { count, medianMs: null, spreadMs: null, enough: false };
  }
  const lo = Math.floor(count * 0.2);
  const hi = Math.max(lo + 1, Math.ceil(count * 0.8));
  const middle = values.slice(lo, hi);
  const mid = Math.floor(middle.length / 2);
  const median = middle.length % 2 === 1 ? middle[mid] : (middle[mid - 1] + middle[mid]) / 2;
  const mean = middle.reduce((s, v) => s + v, 0) / middle.length;
  const variance = middle.reduce((s, v) => s + (v - mean) * (v - mean), 0) / middle.length;
  return { count, medianMs: median, spreadMs: Math.sqrt(variance), enough: true };
}

/** Time-weighted average of speed segments, snapped to the 5 % grid. */
export function averageSpeed(
  segments: ReadonlyArray<{ speed: number; durationMs: number }>
): number {
  let total = 0;
  let weighted = 0;
  for (const s of segments) {
    if (s.durationMs > 0) {
      total += s.durationMs;
      weighted += s.speed * s.durationMs;
    }
  }
  if (total <= 0) {
    return clampSpeed(segments[segments.length - 1]?.speed ?? 1);
  }
  return clampSpeed(weighted / total);
}

/** True when the keyboard event comes from a text field / select where shortcuts must not fire. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== 'string') {
    return false;
  }
  const el = target as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select') {
    return true;
  }
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'button', 'submit'].includes(type);
  }
  return el.isContentEditable;
}
