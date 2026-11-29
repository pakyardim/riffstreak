import type { SqlDriver } from './sql-driver';

/**
 * Local database schema, mirroring libs/db-main/prisma/schema.prisma (Song, SongAttempt,
 * PracticeSession). Timestamps are ISO strings in UTC (`toISOString()`), which sort correctly as
 * text. JSON columns are TEXT. Song files are stored base64 encoded in `file_data`.
 *
 * Each entry upgrades the database from version `index` to `index + 1` (`PRAGMA user_version`).
 * Never edit a released entry; append a new one.
 */
const MIGRATIONS: ReadonlyArray<readonly string[]> = [
  [
    `CREATE TABLE songs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      artist TEXT,
      format TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_hash TEXT NOT NULL UNIQUE,
      file_size INTEGER NOT NULL,
      file_data TEXT NOT NULL,
      summary TEXT NOT NULL,
      settings TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX songs_created_at ON songs (created_at)`,
    `CREATE TABLE song_attempts (
      id TEXT PRIMARY KEY,
      song_id TEXT NOT NULL REFERENCES songs (id) ON DELETE CASCADE,
      mode TEXT NOT NULL,
      track_index INTEGER NOT NULL,
      speed REAL NOT NULL,
      bar_start INTEGER,
      bar_end INTEGER,
      duration_ms INTEGER NOT NULL,
      accuracy_pct REAL NOT NULL,
      pitch_accuracy_pct REAL NOT NULL,
      timing_accuracy_pct REAL NOT NULL,
      total_notes INTEGER NOT NULL,
      report TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX song_attempts_song_created ON song_attempts (song_id, created_at)`,
    `CREATE INDEX song_attempts_created ON song_attempts (created_at)`,
    `CREATE TABLE practice_sessions (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL UNIQUE,
      duration_seconds INTEGER NOT NULL,
      ended_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE INDEX practice_sessions_ended_at ON practice_sessions (ended_at)`,
  ],
];

export const LOCAL_SCHEMA_VERSION = MIGRATIONS.length;

/** Brings the database up to `LOCAL_SCHEMA_VERSION`. */
export async function migrateLocalDb(db: SqlDriver): Promise<void> {
  const [row] = await db.select<{ user_version: number }>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  if (current > MIGRATIONS.length) {
    throw new Error(
      `The local database was created by a newer RiffStreak (schema ${current}). Update the app.`
    );
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    for (const statement of MIGRATIONS[version]) {
      await db.execute(statement);
    }
    // PRAGMA does not take parameters; `version + 1` is a number we produced.
    await db.execute(`PRAGMA user_version = ${version + 1}`);
  }
}
