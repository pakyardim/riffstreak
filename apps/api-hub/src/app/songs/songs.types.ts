/**
 * Server-side mirror of the song DTOs consumed by the desktop app
 * (`apps/desktop/src/app/api/songs-api.ts` is the source of truth for the wire format).
 *
 * The song summary and session report shapes are defined in `@riffstreak/practice-engine`.
 * api-hub deliberately does not import that library (it pulls in alphaTab and browser-oriented
 * code); the server stores those documents as JSON and only validates what it relies on.
 */

export const SONG_FORMATS = ['midi', 'guitar-pro', 'musicxml'] as const;
export type SongFormat = (typeof SONG_FORMATS)[number];

export const PRACTICE_MODES = ['realtime', 'free'] as const;
export type PracticeMode = (typeof PRACTICE_MODES)[number];

/** Max size of an uploaded song file (bytes). */
export const MAX_SONG_FILE_BYTES = 10 * 1024 * 1024;

/** Max length of user-visible song metadata strings (title, artist). */
export const MAX_SONG_TEXT_LENGTH = 300;

/**
 * Attempts with fewer judged notes still count as attempts, but are left out of every accuracy
 * figure (best / last / average): a take stopped after one correct note would otherwise score 100%.
 */
export const MIN_SCORED_ATTEMPT_NOTES = 8;

/** Mirror of `TrackSummary` (libs/practice-engine). */
export interface TrackSummaryJson {
  index: number;
  name: string;
  isPercussion: boolean;
  stringCount: number;
  tuning: number[];
  capo: number;
  noteCount: number;
  isGuitarLike: boolean;
}

/**
 * Mirror of `SongSummary` (libs/practice-engine), computed by the client at import time.
 * The server validates `title`, `artist`, `format` and `tracks`; the rest is stored as sent.
 */
export interface SongSummaryJson {
  title: string;
  artist: string;
  format: SongFormat;
  tracks: TrackSummaryJson[];
  barCount: number;
  durationMs: number;
  initialTempo: number;
  timeSignature: [number, number];
  suggestedTrackIndex: number;
}

/** Mirror of `SongPracticeSettings` (songs-api.ts). Stored as an opaque JSON object. */
export interface SongPracticeSettings {
  trackIndex?: number;
  speed?: number;
  mode?: PracticeMode;
  metronome?: boolean;
  countIn?: boolean;
  backing?: 'full' | 'mute-mine' | 'mine-only' | 'none';
  backingVolume?: number;
  partVolume?: number;
  loopBars?: [number, number] | null;
  loopEnabled?: boolean;
  tuningOffset?: number;
  backingSource?: 'tab' | 'recording';
}

/** `SessionReport` (libs/practice-engine), stored as an opaque JSON object. */
export type SessionReportJson = Record<string, unknown>;

export interface SongDto {
  id: string;
  title: string;
  artist: string | null;
  format: SongFormat;
  fileName: string;
  fileSize: number;
  summary: SongSummaryJson;
  settings: SongPracticeSettings | null;
  createdAt: string;
  updatedAt: string;
}

export interface SongListItemDto extends SongDto {
  /** All attempts. */
  attemptCount: number;
  /** Best / most recent accuracy over attempts with >= MIN_SCORED_ATTEMPT_NOTES notes, else null. */
  bestAccuracyPct: number | null;
  lastAccuracyPct: number | null;
  /** Time of the most recent attempt (any length). */
  lastPracticedAt: string | null;
}

export interface AttemptDto {
  id: string;
  songId: string;
  mode: PracticeMode;
  trackIndex: number;
  speed: number;
  barStart: number | null;
  barEnd: number | null;
  durationMs: number;
  accuracyPct: number;
  pitchAccuracyPct: number;
  timingAccuracyPct: number;
  totalNotes: number;
  createdAt: string;
  /** Present only when requested with `?full=true`. */
  report?: SessionReportJson;
}

/** Song bytes as served by `GET /songs/:id/file`. */
export interface SongFile {
  fileName: string;
  data: Uint8Array;
}

/** The subset of multer's memory-storage file object api-hub uses. */
export interface UploadedSongFile {
  /** File name as sent by the client (busboy decodes it as latin1, see `decodeMultipartFileName`). */
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export function isSongFormat(value: unknown): value is SongFormat {
  return typeof value === 'string' && (SONG_FORMATS as readonly string[]).includes(value);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
