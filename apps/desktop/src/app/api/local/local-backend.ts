import {
  ApiError,
  type AttemptDto,
  type DailyTotalDto,
  type PracticeStatsDto,
  type SongDto,
  type SongListItemDto,
  type SongPracticeSettings,
} from '../api-types';
import { migrateLocalDb } from './local-schema';
import { localDayStart, STREAK_LOOKBACK_DAYS, summarizePractice } from './practice-summary';
import type { DataBackend } from '../data-backend';
import type { SqlDriver } from './sql-driver';
import type { PracticeMode, SongFormat } from '@riffstreak/practice-engine';

/**
 * Songs and practice history in a local SQLite database (local data mode). Behaves like api-hub
 * (apps/api-hub/src/app/songs, practice-sessions, practice-stats): same shapes, same dedup by
 * file hash, same scored-attempt rule, same idempotent practice sessions.
 */

/** Same limits as api-hub (songs.types.ts, list-attempts-query.dto.ts). */
export const MAX_SONG_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SONG_TEXT_LENGTH = 300;
export const MIN_SCORED_ATTEMPT_NOTES = 8;
export const DEFAULT_ATTEMPT_LIMIT = 20;
export const MAX_ATTEMPT_LIMIT = 200;
/** How many of the most recent scored attempts `avgAccuracyPct` averages. */
export const RECENT_ATTEMPTS_FOR_AVERAGE = 30;

const SONG_FORMATS: readonly SongFormat[] = ['midi', 'guitar-pro', 'musicxml'];
const PRACTICE_MODES: readonly PracticeMode[] = ['realtime', 'free'];
const UNTITLED_SONG = 'Untitled song';
const DEFAULT_SONG_FILE_NAME = 'song';
const MAX_FILE_NAME_LENGTH = 255;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export interface LocalBackendOptions {
  /** Opens the database; called once, on first use. */
  open: () => Promise<SqlDriver>;
  now?: () => Date;
  newId?: () => string;
  /** Shown in Settings > About. */
  location?: string;
}

interface SongRow {
  id: string;
  title: string;
  artist: string | null;
  format: string;
  file_name: string;
  file_size: number;
  summary: string;
  settings: string | null;
  created_at: string;
  updated_at: string;
}

interface SongListRow extends SongRow {
  attempt_count: number;
  best_accuracy_pct: number | null;
  last_accuracy_pct: number | null;
  last_practiced_at: string | null;
}

interface AttemptRow {
  id: string;
  song_id: string;
  mode: string;
  track_index: number;
  speed: number;
  bar_start: number | null;
  bar_end: number | null;
  duration_ms: number;
  accuracy_pct: number;
  pitch_accuracy_pct: number;
  timing_accuracy_pct: number;
  total_notes: number;
  created_at: string;
  report?: string;
}

const SONG_COLUMNS =
  's.id, s.title, s.artist, s.format, s.file_name, s.file_size, s.summary, s.settings, s.created_at, s.updated_at';
const ATTEMPT_COLUMNS =
  'id, song_id, mode, track_index, speed, bar_start, bar_end, duration_ms, accuracy_pct, ' +
  'pitch_accuracy_pct, timing_accuracy_pct, total_notes, created_at';

function badRequest(message: string): ApiError {
  return new ApiError(message, 400);
}

function songNotFound(id: string): ApiError {
  return new ApiError(`Song ${id} not found`, 404);
}

function parseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (raw == null) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Trimmed and cut to MAX_SONG_TEXT_LENGTH (never splitting a surrogate pair). */
export function cleanSongText(value: string): string {
  // eslint-disable-next-line no-control-regex
  let text = value.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
  if (text.length > MAX_SONG_TEXT_LENGTH) {
    const code = text.charCodeAt(MAX_SONG_TEXT_LENGTH - 1);
    const end = code >= 0xd800 && code <= 0xdbff ? MAX_SONG_TEXT_LENGTH - 1 : MAX_SONG_TEXT_LENGTH;
    text = text.slice(0, end).trimEnd();
  }
  return text;
}

function firstNonBlank(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const text = typeof value === 'string' ? cleanSongText(value) : '';
    if (text) {
      return text;
    }
  }
  return null;
}

/** Removes path separators and control characters, trims and length-limits a file name. */
export function sanitizeFileName(name: string): string {
  let cleaned = '';
  for (const char of name) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    cleaned += char === '/' || char === '\\' ? '_' : char;
  }
  cleaned = cleaned.trim();
  if (cleaned.length > MAX_FILE_NAME_LENGTH) {
    const dot = cleaned.lastIndexOf('.');
    const extension = dot > 0 && cleaned.length - dot <= 16 ? cleaned.slice(dot) : '';
    cleaned = cleaned.slice(0, MAX_FILE_NAME_LENGTH - extension.length) + extension;
  }
  return cleaned.length > 0 ? cleaned : DEFAULT_SONG_FILE_NAME;
}

function fileNameStem(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function toSongDto(row: SongRow): SongDto {
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    format: row.format as SongFormat,
    fileName: row.file_name,
    fileSize: row.file_size,
    summary: parseJsonObject(row.summary) as unknown as SongDto['summary'],
    settings: parseJsonObject(row.settings) as SongPracticeSettings | null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toAttemptDto(row: AttemptRow): AttemptDto {
  const dto: AttemptDto = {
    id: row.id,
    songId: row.song_id,
    mode: row.mode as PracticeMode,
    trackIndex: row.track_index,
    speed: row.speed,
    barStart: row.bar_start,
    barEnd: row.bar_end,
    durationMs: row.duration_ms,
    accuracyPct: row.accuracy_pct,
    pitchAccuracyPct: row.pitch_accuracy_pct,
    timingAccuracyPct: row.timing_accuracy_pct,
    totalNotes: row.total_notes,
    createdAt: row.created_at,
  };
  const report = row.report === undefined ? null : parseJsonObject(row.report);
  if (report) {
    dto.report = report as unknown as AttemptDto['report'];
  }
  return dto;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function createLocalBackend(options: LocalBackendOptions): DataBackend {
  const now = options.now ?? ((): Date => new Date());
  const newId = options.newId ?? ((): string => crypto.randomUUID());

  let ready: Promise<SqlDriver> | null = null;
  /** The migrated database; a failed open is retried on the next call. */
  function db(): Promise<SqlDriver> {
    if (ready === null) {
      ready = (async () => {
        const driver = await options.open();
        await migrateLocalDb(driver);
        return driver;
      })().catch((error: unknown) => {
        ready = null;
        const reason = error instanceof Error ? error.message : String(error);
        throw new ApiError(`Cannot open the local RiffStreak database: ${reason}`, null);
      });
    }
    return ready;
  }

  async function findSong(sql: SqlDriver, id: string): Promise<SongDto | null> {
    const [row] = await sql.select<SongRow>(`SELECT ${SONG_COLUMNS} FROM songs s WHERE s.id = ?`, [
      id,
    ]);
    return row ? toSongDto(row) : null;
  }

  async function findSongByHash(sql: SqlDriver, hash: string): Promise<SongDto | null> {
    const [row] = await sql.select<SongRow>(
      `SELECT ${SONG_COLUMNS} FROM songs s WHERE s.file_hash = ?`,
      [hash]
    );
    return row ? toSongDto(row) : null;
  }

  async function getSong(id: string): Promise<SongDto> {
    const song = await findSong(await db(), id);
    if (!song) {
      throw songNotFound(id);
    }
    return song;
  }

  async function assertSongExists(sql: SqlDriver, id: string): Promise<void> {
    const rows = await sql.select<{ id: string }>('SELECT id FROM songs WHERE id = ?', [id]);
    if (rows.length === 0) {
      throw songNotFound(id);
    }
  }

  async function dailyTotal(tzOffsetMinutes: number): Promise<DailyTotalDto> {
    const sql = await db();
    const since = localDayStart(now(), tzOffsetMinutes, 0).toISOString();
    const rows = await sql.select<{ session_id: string; duration_seconds: number }>(
      'SELECT session_id, duration_seconds FROM practice_sessions WHERE ended_at >= ?',
      [since]
    );
    return {
      totalSeconds: rows.reduce((sum, r) => sum + Math.max(0, r.duration_seconds), 0),
      sessionIds: rows.map((r) => r.session_id),
    };
  }

  return {
    songs: {
      async list(): Promise<SongListItemDto[]> {
        const sql = await db();
        const rows = await sql.select<SongListRow>(
          `SELECT ${SONG_COLUMNS},
             (SELECT COUNT(*) FROM song_attempts a WHERE a.song_id = s.id) AS attempt_count,
             (SELECT MAX(a.created_at) FROM song_attempts a WHERE a.song_id = s.id) AS last_practiced_at,
             (SELECT MAX(a.accuracy_pct) FROM song_attempts a
                WHERE a.song_id = s.id AND a.total_notes >= ?) AS best_accuracy_pct,
             (SELECT a.accuracy_pct FROM song_attempts a
                WHERE a.song_id = s.id AND a.total_notes >= ?
                ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS last_accuracy_pct
           FROM songs s
           ORDER BY s.created_at DESC, s.id DESC`,
          [MIN_SCORED_ATTEMPT_NOTES, MIN_SCORED_ATTEMPT_NOTES]
        );
        return rows.map((row) => ({
          ...toSongDto(row),
          attemptCount: Number(row.attempt_count),
          bestAccuracyPct: row.best_accuracy_pct,
          lastAccuracyPct: row.last_accuracy_pct,
          lastPracticedAt: row.last_practiced_at,
        }));
      },

      get: getSong,

      async getFile(id) {
        const sql = await db();
        const [row] = await sql.select<{ file_data: string }>(
          'SELECT file_data FROM songs WHERE id = ?',
          [id]
        );
        if (!row) {
          throw songNotFound(id);
        }
        return base64ToBytes(row.file_data);
      },

      async upload(file, fileName, summary, meta) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length === 0) {
          throw badRequest('The uploaded file is empty');
        }
        if (bytes.length > MAX_SONG_FILE_BYTES) {
          throw badRequest('The file is larger than 10 MB');
        }
        if (!SONG_FORMATS.includes(summary.format)) {
          throw badRequest(`summary.format must be one of: ${SONG_FORMATS.join(', ')}`);
        }
        const sql = await db();
        const fileHash = await sha256Hex(bytes);
        const existing = await findSongByHash(sql, fileHash);
        if (existing) {
          return existing;
        }

        const name = sanitizeFileName(fileName);
        const title =
          firstNonBlank(meta?.title, summary.title, fileNameStem(name)) ?? UNTITLED_SONG;
        const artist = firstNonBlank(meta?.artist, summary.artist);
        const id = newId();
        const at = now().toISOString();
        // OR IGNORE: the same file uploaded twice at once; the first insert wins.
        await sql.execute(
          `INSERT OR IGNORE INTO songs
             (id, title, artist, format, file_name, file_hash, file_size, file_data, summary,
              settings, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          [
            id,
            title,
            artist,
            summary.format,
            name,
            fileHash,
            bytes.length,
            bytesToBase64(bytes),
            JSON.stringify(summary),
            at,
            at,
          ]
        );
        const stored = await findSongByHash(sql, fileHash);
        if (!stored) {
          throw new ApiError('The song could not be saved', 500);
        }
        return stored;
      },

      async update(id, patch) {
        const sets: string[] = [];
        const params: unknown[] = [];
        if (patch.title !== undefined) {
          const title = cleanSongText(patch.title);
          if (!title) {
            throw badRequest('title should not be empty');
          }
          sets.push('title = ?');
          params.push(title);
        }
        if (patch.artist !== undefined) {
          sets.push('artist = ?');
          params.push((patch.artist == null ? '' : cleanSongText(patch.artist)) || null);
        }
        if (patch.settings !== undefined) {
          sets.push('settings = ?');
          params.push(patch.settings === null ? null : JSON.stringify(patch.settings));
        }
        if (sets.length === 0) {
          return getSong(id);
        }
        const sql = await db();
        sets.push('updated_at = ?');
        params.push(now().toISOString(), id);
        const { rowsAffected } = await sql.execute(
          `UPDATE songs SET ${sets.join(', ')} WHERE id = ?`,
          params
        );
        if (rowsAffected === 0) {
          throw songNotFound(id);
        }
        return getSong(id);
      },

      async remove(id) {
        const sql = await db();
        // Attempts first: the connection pool does not enable SQLite foreign keys (no cascade).
        await sql.execute('DELETE FROM song_attempts WHERE song_id = ?', [id]);
        const { rowsAffected } = await sql.execute('DELETE FROM songs WHERE id = ?', [id]);
        if (rowsAffected === 0) {
          throw songNotFound(id);
        }
      },

      async createAttempt(songId, a) {
        if (!PRACTICE_MODES.includes(a.mode)) {
          throw badRequest(`mode must be one of: ${PRACTICE_MODES.join(', ')}`);
        }
        const numbers = [
          a.trackIndex,
          a.speed,
          a.durationMs,
          a.accuracyPct,
          a.pitchAccuracyPct,
          a.timingAccuracyPct,
          a.totalNotes,
        ];
        if (!numbers.every(isFiniteNumber)) {
          throw badRequest('Attempt numbers must be finite');
        }
        if (typeof a.report !== 'object' || a.report === null) {
          throw badRequest('report must be an object');
        }
        const sql = await db();
        await assertSongExists(sql, songId);
        const hasRange = isFiniteNumber(a.barStart) && isFiniteNumber(a.barEnd);
        const row: AttemptRow = {
          id: newId(),
          song_id: songId,
          mode: a.mode,
          track_index: Math.round(a.trackIndex),
          speed: a.speed,
          bar_start: hasRange ? Math.round(a.barStart as number) : null,
          bar_end: hasRange ? Math.round(a.barEnd as number) : null,
          duration_ms: Math.round(a.durationMs),
          accuracy_pct: a.accuracyPct,
          pitch_accuracy_pct: a.pitchAccuracyPct,
          timing_accuracy_pct: a.timingAccuracyPct,
          total_notes: Math.round(a.totalNotes),
          created_at: now().toISOString(),
        };
        await sql.execute(
          `INSERT INTO song_attempts (${ATTEMPT_COLUMNS}, report)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.id,
            row.song_id,
            row.mode,
            row.track_index,
            row.speed,
            row.bar_start,
            row.bar_end,
            row.duration_ms,
            row.accuracy_pct,
            row.pitch_accuracy_pct,
            row.timing_accuracy_pct,
            row.total_notes,
            row.created_at,
            JSON.stringify(a.report),
          ]
        );
        // Like api-hub: the report is not echoed back.
        return toAttemptDto(row);
      },

      async listAttempts(songId, opts) {
        const sql = await db();
        await assertSongExists(sql, songId);
        const limit = Math.min(
          MAX_ATTEMPT_LIMIT,
          Math.max(1, Math.floor(opts?.limit ?? DEFAULT_ATTEMPT_LIMIT))
        );
        const columns = opts?.full ? `${ATTEMPT_COLUMNS}, report` : ATTEMPT_COLUMNS;
        const rows = await sql.select<AttemptRow>(
          `SELECT ${columns} FROM song_attempts WHERE song_id = ?
           ORDER BY created_at DESC, id DESC LIMIT ?`,
          [songId, limit]
        );
        return rows.map(toAttemptDto);
      },

      async getAttempt(songId, attemptId) {
        const sql = await db();
        const [row] = await sql.select<AttemptRow>(
          `SELECT ${ATTEMPT_COLUMNS}, report FROM song_attempts WHERE id = ? AND song_id = ?`,
          [attemptId, songId]
        );
        if (!row) {
          throw new ApiError(`Attempt ${attemptId} not found`, 404);
        }
        return toAttemptDto(row);
      },

      async stats(): Promise<PracticeStatsDto> {
        const sql = await db();
        const since = new Date(now().getTime() - SEVEN_DAYS_MS).toISOString();
        const [counts] = await sql.select<{
          song_count: number;
          attempt_count: number;
          attempts_last_7_days: number;
        }>(
          `SELECT
             (SELECT COUNT(*) FROM songs) AS song_count,
             (SELECT COUNT(*) FROM song_attempts) AS attempt_count,
             (SELECT COUNT(*) FROM song_attempts WHERE created_at >= ?) AS attempts_last_7_days`,
          [since]
        );
        const recent = await sql.select<{ accuracy_pct: number }>(
          `SELECT accuracy_pct FROM song_attempts WHERE total_notes >= ?
           ORDER BY created_at DESC, id DESC LIMIT ?`,
          [MIN_SCORED_ATTEMPT_NOTES, RECENT_ATTEMPTS_FOR_AVERAGE]
        );
        return {
          songCount: Number(counts?.song_count ?? 0),
          attemptCount: Number(counts?.attempt_count ?? 0),
          avgAccuracyPct:
            recent.length > 0
              ? recent.reduce((sum, r) => sum + r.accuracy_pct, 0) / recent.length
              : null,
          attemptsLast7Days: Number(counts?.attempts_last_7_days ?? 0),
        };
      },
    },

    practiceSessions: {
      async save(payload) {
        const endedAt = Date.parse(payload.endedAt);
        if (
          typeof payload.sessionId !== 'string' ||
          payload.sessionId === '' ||
          !Number.isInteger(payload.durationSeconds) ||
          payload.durationSeconds <= 0 ||
          Number.isNaN(endedAt)
        ) {
          return 400;
        }
        // A database that cannot be opened rejects: the outbox keeps the session and retries.
        const sql = await db();
        const { rowsAffected } = await sql.execute(
          `INSERT OR IGNORE INTO practice_sessions
             (id, session_id, duration_seconds, ended_at, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          [
            newId(),
            payload.sessionId,
            payload.durationSeconds,
            new Date(endedAt).toISOString(),
            now().toISOString(),
          ]
        );
        return rowsAffected > 0 ? 201 : 200;
      },

      today: dailyTotal,

      async summary(days, tzOffsetMinutes) {
        const sql = await db();
        const at = now();
        const span = Math.max(days, STREAK_LOOKBACK_DAYS);
        const rows = await sql.select<{ duration_seconds: number; ended_at: string }>(
          'SELECT duration_seconds, ended_at FROM practice_sessions WHERE ended_at >= ?',
          [localDayStart(at, tzOffsetMinutes, span - 1).toISOString()]
        );
        return summarizePractice(
          rows.map((r) => ({ durationSeconds: r.duration_seconds, endedAt: new Date(r.ended_at) })),
          at,
          days,
          tzOffsetMinutes
        );
      },
    },

    describe: () => ({
      label: 'This computer',
      detail:
        options.location ??
        'Songs and practice history are stored in a database on this computer. Nothing is sent anywhere.',
    }),
  };
}
