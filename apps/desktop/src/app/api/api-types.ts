import type {
  PracticeMode,
  SessionReport,
  SongFormat,
  SongSummary,
} from '@riffstreak/practice-engine';

/**
 * Data shapes shared by both data backends (local SQLite and api-hub over HTTP). The api-hub
 * responses are the reference: the local backend returns exactly the same shapes.
 */

/** Per-song practice preferences, stored with the song (Song.settings). */
export interface SongPracticeSettings {
  trackIndex?: number;
  speed?: number;
  mode?: PracticeMode;
  metronome?: boolean;
  countIn?: boolean;
  backing?: BackingMode;
  /** Gain of the song's tracks (0..1); the metronome is not affected. */
  backingVolume?: number;
  /**
   * Gain of the song's own part under a full backing (0..1): your track in the tab's synth, the
   * guitar in the song's recording. Below 1 it plays quietly under yours.
   */
  partVolume?: number;
  /** Inclusive score bar index range of the last loop, null = whole song. */
  loopBars?: [number, number] | null;
  loopEnabled?: boolean;
  /** Semitones the guitar sounds above the score at the input (e.g. +4: E standard for C). */
  tuningOffset?: number;
  /** What the backing comes from: the tab's synthesizer, or the song's recording when it has one. */
  backingSource?: BackingSource;
}

/** `recording`: the original audio (or it without the guitar), aligned with the tab. */
export type BackingSource = 'tab' | 'recording';

/** What the synth plays while you practice. */
export type BackingMode = 'full' | 'mute-mine' | 'mine-only' | 'none';

export interface SongListItemDto {
  id: string;
  title: string;
  artist: string | null;
  format: SongFormat;
  fileName: string;
  fileSize: number;
  summary: SongSummary;
  settings: SongPracticeSettings | null;
  createdAt: string;
  updatedAt: string;
  attemptCount: number;
  bestAccuracyPct: number | null;
  lastAccuracyPct: number | null;
  lastPracticedAt: string | null;
}

export type SongDto = Omit<
  SongListItemDto,
  'attemptCount' | 'bestAccuracyPct' | 'lastAccuracyPct' | 'lastPracticedAt'
>;

export interface CreateAttemptRequest {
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
  report: SessionReport;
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
  /** Present only when requested with `full: true`. */
  report?: SessionReport;
}

export interface PracticeStatsDto {
  songCount: number;
  attemptCount: number;
  avgAccuracyPct: number | null;
  attemptsLast7Days: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface PracticeDayTotalDto {
  /** Local calendar date, YYYY-MM-DD. */
  date: string;
  totalSeconds: number;
}

export interface PracticeSummaryDto {
  days: PracticeDayTotalDto[];
  streakDays: number;
  totalSeconds: number;
}

/** Today's practice total, with the sessions counted in it. */
export interface DailyTotalDto {
  totalSeconds: number;
  sessionIds?: string[];
}

/** One finished practice-time session (body of `POST /practice-sessions`). */
export interface PracticeSessionPayload {
  sessionId: string;
  durationSeconds: number;
  /** ISO timestamp. */
  endedAt: string;
}
