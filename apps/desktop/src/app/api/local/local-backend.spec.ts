import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { beforeEach, describe, expect, it } from 'vitest';

import { ApiError, type CreateAttemptRequest } from '../api-types';
import { base64ToBytes, bytesToBase64, createLocalBackend } from './local-backend';
import { LOCAL_SCHEMA_VERSION, migrateLocalDb } from './local-schema';
import type { DataBackend } from '../data-backend';
import type { SqlDriver } from './sql-driver';
import type { SessionReport, SongSummary } from '@riffstreak/practice-engine';

/** node:sqlite behind the same interface tauri-plugin-sql provides in the app. */
function memoryDriver(db = new DatabaseSync(':memory:')): SqlDriver {
  const args = (params?: readonly unknown[]): SQLInputValue[] =>
    (params ?? []).map((p) => (typeof p === 'boolean' ? Number(p) : p) as SQLInputValue);
  return {
    execute(sql, params) {
      const result = db.prepare(sql).run(...args(params));
      return Promise.resolve({ rowsAffected: Number(result.changes) });
    },
    select<T>(sql: string, params?: readonly unknown[]) {
      return Promise.resolve(db.prepare(sql).all(...args(params)) as T[]);
    },
  };
}

const summary = (title = 'Song', artist = 'Band'): SongSummary =>
  ({ title, artist, format: 'guitar-pro', tracks: [] }) as unknown as SongSummary;

const file = (text: string): Blob => new Blob([new TextEncoder().encode(text)]);

const attempt = (accuracyPct: number, totalNotes = 20): CreateAttemptRequest => ({
  mode: 'realtime',
  trackIndex: 0,
  speed: 1,
  barStart: null,
  barEnd: null,
  durationMs: 1000,
  accuracyPct,
  pitchAccuracyPct: accuracyPct,
  timingAccuracyPct: accuracyPct,
  totalNotes,
  report: { results: [] } as unknown as SessionReport,
});

describe('createLocalBackend', () => {
  let clock: number;
  let ids: number;
  let api: DataBackend;

  beforeEach(() => {
    clock = Date.parse('2026-11-20T12:00:00.000Z');
    ids = 0;
    const driver = memoryDriver();
    api = createLocalBackend({
      open: () => Promise.resolve(driver),
      now: () => new Date(clock),
      newId: () => `id-${++ids}`,
    });
  });

  it('stores a song, returns its bytes and dedupes the same file', async () => {
    const song = await api.songs.upload(file('abc'), 'My Song.gp5', summary('', ''));
    expect(song).toMatchObject({
      title: 'My Song',
      artist: null,
      format: 'guitar-pro',
      fileName: 'My Song.gp5',
      fileSize: 3,
      settings: null,
    });
    expect(new TextDecoder().decode(await api.songs.getFile(song.id))).toBe('abc');

    const again = await api.songs.upload(file('abc'), 'other.gp5', summary('Other'));
    expect(again.id).toBe(song.id);
    expect(await api.songs.list()).toHaveLength(1);
  });

  it('prefers the given title and artist over the summary', async () => {
    const song = await api.songs.upload(file('x'), 'f.mid', summary('From file', 'Band'), {
      title: '  Mine ',
      artist: 'Me',
    });
    expect(song).toMatchObject({ title: 'Mine', artist: 'Me' });
  });

  it('rejects empty files', async () => {
    await expect(api.songs.upload(file(''), 'a.gp', summary())).rejects.toMatchObject({
      status: 400,
    });
  });

  it('updates title, artist and settings', async () => {
    const song = await api.songs.upload(file('x'), 'a.gp', summary());
    clock += 1000;
    const updated = await api.songs.update(song.id, {
      title: 'New',
      artist: '',
      settings: { speed: 0.8, backingVolume: 0.5 },
    });
    expect(updated).toMatchObject({
      title: 'New',
      artist: null,
      settings: { speed: 0.8, backingVolume: 0.5 },
      updatedAt: '2026-11-20T12:00:01.000Z',
    });
    await expect(api.songs.update(song.id, { title: '  ' })).rejects.toMatchObject({ status: 400 });
    await expect(api.songs.update('missing', { title: 'x' })).rejects.toBeInstanceOf(ApiError);
  });

  it('lists songs newest first with attempt aggregates over scored attempts only', async () => {
    const first = await api.songs.upload(file('1'), 'one.gp', summary('One'));
    clock += 1000;
    const second = await api.songs.upload(file('2'), 'two.gp', summary('Two'));

    clock += 1000;
    await api.songs.createAttempt(first.id, attempt(60));
    clock += 1000;
    await api.songs.createAttempt(first.id, attempt(90));
    clock += 1000;
    await api.songs.createAttempt(first.id, attempt(100, 2)); // too short to be scored

    const [two, one] = await api.songs.list();
    expect(two).toMatchObject({ id: second.id, attemptCount: 0, bestAccuracyPct: null });
    expect(one).toMatchObject({
      id: first.id,
      attemptCount: 3,
      bestAccuracyPct: 90,
      lastAccuracyPct: 90,
      lastPracticedAt: '2026-11-20T12:00:04.000Z',
    });
  });

  it('lists attempts newest first, with reports only when asked', async () => {
    const song = await api.songs.upload(file('x'), 'a.gp', summary());
    const created = await api.songs.createAttempt(song.id, attempt(50));
    expect(created.report).toBeUndefined();
    clock += 1000;
    await api.songs.createAttempt(song.id, attempt(70));

    const plain = await api.songs.listAttempts(song.id);
    expect(plain.map((a) => a.accuracyPct)).toEqual([70, 50]);
    expect(plain[0].report).toBeUndefined();

    const full = await api.songs.listAttempts(song.id, { limit: 1, full: true });
    expect(full).toHaveLength(1);
    expect(full[0].report).toEqual({ results: [] });

    expect((await api.songs.getAttempt(song.id, created.id)).report).toEqual({ results: [] });
    await expect(api.songs.getAttempt(song.id, 'nope')).rejects.toMatchObject({ status: 404 });
  });

  it('deletes a song with its attempts', async () => {
    const song = await api.songs.upload(file('x'), 'a.gp', summary());
    await api.songs.createAttempt(song.id, attempt(50));
    await api.songs.remove(song.id);
    expect(await api.songs.list()).toEqual([]);
    expect((await api.songs.stats()).attemptCount).toBe(0);
    await expect(api.songs.remove(song.id)).rejects.toMatchObject({ status: 404 });
    await expect(api.songs.createAttempt(song.id, attempt(1))).rejects.toMatchObject({
      status: 404,
    });
  });

  it('computes practice stats', async () => {
    const song = await api.songs.upload(file('x'), 'a.gp', summary());
    await api.songs.createAttempt(song.id, attempt(40));
    clock += 8 * 24 * 60 * 60 * 1000;
    await api.songs.createAttempt(song.id, attempt(80));
    await api.songs.createAttempt(song.id, attempt(0, 1));
    expect(await api.songs.stats()).toEqual({
      songCount: 1,
      attemptCount: 3,
      avgAccuracyPct: 60,
      attemptsLast7Days: 2,
    });
  });

  it('saves practice sessions idempotently and sums today and the streak', async () => {
    const tz = -180; // Istanbul
    const session = (id: string, endedAt: string, durationSeconds = 600) => ({
      sessionId: id,
      durationSeconds,
      endedAt,
    });
    expect(await api.practiceSessions.save(session('a', '2026-11-20T08:00:00.000Z'))).toBe(201);
    expect(await api.practiceSessions.save(session('a', '2026-11-20T08:00:00.000Z', 5))).toBe(200);
    expect(await api.practiceSessions.save(session('b', '2026-11-19T08:00:00.000Z'))).toBe(201);
    expect(await api.practiceSessions.save(session('', '2026-11-19T08:00:00.000Z'))).toBe(400);

    expect(await api.practiceSessions.today(tz)).toEqual({
      totalSeconds: 600,
      sessionIds: ['a'],
    });
    const summary7 = await api.practiceSessions.summary(7, tz);
    expect(summary7.streakDays).toBe(2);
    expect(summary7.totalSeconds).toBe(1200);
    expect(summary7.days.at(-1)).toEqual({ date: '2026-11-20', totalSeconds: 600 });
  });

  it('reports a database that cannot be opened as unreachable and retries later', async () => {
    let fail = true;
    const driver = memoryDriver();
    const flaky = createLocalBackend({
      open: () => (fail ? Promise.reject(new Error('locked')) : Promise.resolve(driver)),
    });
    await expect(flaky.songs.list()).rejects.toMatchObject({ status: null });
    fail = false;
    expect(await flaky.songs.list()).toEqual([]);
  });
});

describe('migrateLocalDb', () => {
  it('is idempotent and records the schema version', async () => {
    const db = new DatabaseSync(':memory:');
    const driver = memoryDriver(db);
    await migrateLocalDb(driver);
    await migrateLocalDb(driver);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: LOCAL_SCHEMA_VERSION });
  });

  it('refuses a database from a newer app', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`PRAGMA user_version = ${LOCAL_SCHEMA_VERSION + 1}`);
    await expect(migrateLocalDb(memoryDriver(db))).rejects.toThrow(/newer RiffStreak/);
  });
});

describe('base64', () => {
  it('round-trips binary data larger than one chunk', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => (i * 7) % 256);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
});
