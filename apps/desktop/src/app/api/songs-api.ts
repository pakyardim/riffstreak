import { API_BASE_URL, DATA_MODE } from './data-mode';
import { createHttpBackend } from './http-backend';
import { createLocalBackend } from './local/local-backend';
import { openTauriSqlDriver } from './local/sql-driver';
import type {
  AttemptDto,
  CreateAttemptRequest,
  PracticeStatsDto,
  PracticeSummaryDto,
  SongDto,
  SongListItemDto,
  SongPracticeSettings,
} from './api-types';
import type { DataBackend } from './data-backend';
import type { SongSummary } from '@riffstreak/practice-engine';

export * from './api-types';

let backend: DataBackend | null = null;

/** The data backend of this build (see data-mode.ts), created on first use. */
export function dataBackend(): DataBackend {
  backend ??=
    DATA_MODE === 'server'
      ? createHttpBackend(API_BASE_URL)
      : createLocalBackend({ open: openTauriSqlDriver });
  return backend;
}

export const songsApi = {
  list(): Promise<SongListItemDto[]> {
    return dataBackend().songs.list();
  },

  get(id: string): Promise<SongDto> {
    return dataBackend().songs.get(id);
  },

  getFile(id: string): Promise<Uint8Array> {
    return dataBackend().songs.getFile(id);
  },

  upload(
    file: File | Blob,
    fileName: string,
    summary: SongSummary,
    meta?: { title?: string; artist?: string }
  ): Promise<SongDto> {
    return dataBackend().songs.upload(file, fileName, summary, meta);
  },

  update(
    id: string,
    patch: { title?: string; artist?: string | null; settings?: SongPracticeSettings }
  ): Promise<SongDto> {
    return dataBackend().songs.update(id, patch);
  },

  remove(id: string): Promise<void> {
    return dataBackend().songs.remove(id);
  },

  createAttempt(songId: string, attempt: CreateAttemptRequest): Promise<AttemptDto> {
    return dataBackend().songs.createAttempt(songId, attempt);
  },

  listAttempts(songId: string, opts?: { limit?: number; full?: boolean }): Promise<AttemptDto[]> {
    return dataBackend().songs.listAttempts(songId, opts);
  },

  /** One saved attempt with its full session report. */
  getAttempt(songId: string, attemptId: string): Promise<AttemptDto> {
    return dataBackend().songs.getAttempt(songId, attemptId);
  },

  stats(): Promise<PracticeStatsDto> {
    return dataBackend().songs.stats();
  },
};

export const practiceSessionsApi = {
  /** Daily practice totals for the last `days` local days (oldest first) plus the streak. */
  summary(days = 7): Promise<PracticeSummaryDto> {
    return dataBackend().practiceSessions.summary(days, new Date().getTimezoneOffset());
  },
};
