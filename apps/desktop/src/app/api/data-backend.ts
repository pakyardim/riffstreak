import type {
  AttemptDto,
  CreateAttemptRequest,
  DailyTotalDto,
  PracticeSessionPayload,
  PracticeStatsDto,
  PracticeSummaryDto,
  SongDto,
  SongListItemDto,
  SongPracticeSettings,
} from './api-types';
import type { SongSummary } from '@riffstreak/practice-engine';

/**
 * Everything the app stores. Two implementations return the same shapes:
 * `createHttpBackend` (api-hub) and `createLocalBackend` (SQLite on this computer).
 * Failures are thrown as `ApiError` (status null = the store could not be reached).
 */
export interface DataBackend {
  songs: {
    list(): Promise<SongListItemDto[]>;
    get(id: string): Promise<SongDto>;
    getFile(id: string): Promise<Uint8Array>;
    upload(
      file: Blob,
      fileName: string,
      summary: SongSummary,
      meta?: { title?: string; artist?: string }
    ): Promise<SongDto>;
    update(
      id: string,
      patch: { title?: string; artist?: string | null; settings?: SongPracticeSettings }
    ): Promise<SongDto>;
    remove(id: string): Promise<void>;
    createAttempt(songId: string, attempt: CreateAttemptRequest): Promise<AttemptDto>;
    listAttempts(songId: string, opts?: { limit?: number; full?: boolean }): Promise<AttemptDto[]>;
    getAttempt(songId: string, attemptId: string): Promise<AttemptDto>;
    stats(): Promise<PracticeStatsDto>;
  };
  practiceSessions: {
    /**
     * Stores a finished session; idempotent by `sessionId`. Resolves to an HTTP-like status
     * (201 stored, 200 already stored, 4xx rejected, 5xx failed) for PracticeSessionOutbox;
     * rejects when the store cannot be reached (the session stays queued).
     */
    save(payload: PracticeSessionPayload, opts?: { keepalive?: boolean }): Promise<number>;
    /** Today's total (local day of `tzOffsetMinutes`) with the counted session ids. */
    today(tzOffsetMinutes: number): Promise<DailyTotalDto>;
    /** Daily totals for the last `days` local days (oldest first) plus the streak. */
    summary(days: number, tzOffsetMinutes: number): Promise<PracticeSummaryDto>;
  };
  /** Shown in Settings > About. */
  describe(): { label: string; detail: string };
}
