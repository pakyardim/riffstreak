import type { Prisma } from '@riffstreak/db-main';

import {
  type AttemptDto,
  isPlainObject,
  MIN_SCORED_ATTEMPT_NOTES,
  type PracticeMode,
  type SessionReportJson,
  type SongDto,
  type SongFormat,
  type SongListItemDto,
  type SongPracticeSettings,
  type SongSummaryJson,
} from './songs.types';

/** Every Song column except the file bytes. Song queries that feed JSON responses use this. */
export const SONG_META_SELECT = {
  id: true,
  title: true,
  artist: true,
  format: true,
  fileName: true,
  fileSize: true,
  summary: true,
  settings: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.SongSelect;

export type SongMetaRow = Prisma.SongGetPayload<{ select: typeof SONG_META_SELECT }>;

/** Every SongAttempt column except the (potentially large) report. */
export const ATTEMPT_SUMMARY_SELECT = {
  id: true,
  songId: true,
  mode: true,
  trackIndex: true,
  speed: true,
  barStart: true,
  barEnd: true,
  durationMs: true,
  accuracyPct: true,
  pitchAccuracyPct: true,
  timingAccuracyPct: true,
  totalNotes: true,
  createdAt: true,
} as const satisfies Prisma.SongAttemptSelect;

export const ATTEMPT_FULL_SELECT = {
  ...ATTEMPT_SUMMARY_SELECT,
  report: true,
} as const satisfies Prisma.SongAttemptSelect;

/** Attempts that count towards accuracy statistics (see `MIN_SCORED_ATTEMPT_NOTES`). */
export const SCORED_ATTEMPT_WHERE = {
  totalNotes: { gte: MIN_SCORED_ATTEMPT_NOTES },
} as const satisfies Prisma.SongAttemptWhereInput;

export type AttemptSummaryRow = Prisma.SongAttemptGetPayload<{
  select: typeof ATTEMPT_SUMMARY_SELECT;
}>;
export type AttemptFullRow = Prisma.SongAttemptGetPayload<{ select: typeof ATTEMPT_FULL_SELECT }>;

/** Attempt aggregates shown in the song library. */
export interface SongAttemptStats {
  attemptCount: number;
  bestAccuracyPct: number | null;
  lastAccuracyPct: number | null;
  lastPracticedAt: Date | null;
}

export const EMPTY_ATTEMPT_STATS: SongAttemptStats = {
  attemptCount: 0,
  bestAccuracyPct: null,
  lastAccuracyPct: null,
  lastPracticedAt: null,
};

export function toSongDto(row: SongMetaRow): SongDto {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    // Validated against SONG_FORMATS on upload.
    format: row.format as SongFormat,
    fileName: row.fileName,
    fileSize: row.fileSize,
    summary: row.summary as unknown as SongSummaryJson,
    settings: isPlainObject(row.settings) ? (row.settings as SongPracticeSettings) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toSongListItemDto(row: SongMetaRow, stats: SongAttemptStats): SongListItemDto {
  return {
    ...toSongDto(row),
    attemptCount: stats.attemptCount,
    bestAccuracyPct: stats.bestAccuracyPct,
    lastAccuracyPct: stats.lastAccuracyPct,
    lastPracticedAt: stats.lastPracticedAt ? stats.lastPracticedAt.toISOString() : null,
  };
}

export function toAttemptDto(row: AttemptSummaryRow | AttemptFullRow): AttemptDto {
  const dto: AttemptDto = {
    id: row.id,
    songId: row.songId,
    // Validated against PRACTICE_MODES on create.
    mode: row.mode as PracticeMode,
    trackIndex: row.trackIndex,
    speed: row.speed,
    barStart: row.barStart,
    barEnd: row.barEnd,
    durationMs: row.durationMs,
    accuracyPct: row.accuracyPct,
    pitchAccuracyPct: row.pitchAccuracyPct,
    timingAccuracyPct: row.timingAccuracyPct,
    totalNotes: row.totalNotes,
    createdAt: row.createdAt.toISOString(),
  };
  if ('report' in row && isPlainObject(row.report)) {
    dto.report = row.report as SessionReportJson;
  }
  return dto;
}
