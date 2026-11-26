import { describe, expect, it } from 'vitest';
import {
  ATTEMPT_OUTBOX_KEY,
  AttemptOutbox,
  AttemptSaveController,
  isPermanentSaveError,
} from './attempt-outbox';
import type { AttemptSaveUpdate, OutboxStorage, QueuedAttempt } from './attempt-outbox';
import type { AttemptDto, CreateAttemptRequest } from '../api/songs-api';
import type { SessionReport } from '@riffstreak/practice-engine';

class MemoryStorage implements OutboxStorage {
  readonly data = new Map<string, string>();
  quota = Number.POSITIVE_INFINITY;
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (value.length > this.quota) {
      throw new Error('QuotaExceededError');
    }
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

class HttpError extends Error {
  constructor(readonly status: number | null) {
    super(`HTTP ${status}`);
  }
}

interface Deferred {
  songId: string;
  request: CreateAttemptRequest;
  resolve(dto: AttemptDto): void;
  reject(e: unknown): void;
}

/** A fake API whose calls stay pending until the test settles them. */
class FakeApi {
  readonly calls: Deferred[] = [];
  send = (songId: string, request: CreateAttemptRequest): Promise<AttemptDto> =>
    new Promise<AttemptDto>((resolve, reject) => {
      this.calls.push({ songId, request, resolve, reject });
    });
}

const flushMicrotasks = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function request(accuracyPct: number, results = 2): CreateAttemptRequest {
  const report = {
    version: 1,
    results: Array.from({ length: results }, (_, i) => ({ eventId: i })),
  } as unknown as SessionReport;
  return {
    mode: 'realtime',
    trackIndex: 0,
    speed: 1,
    barStart: null,
    barEnd: null,
    durationMs: 1000,
    accuracyPct,
    pitchAccuracyPct: 100,
    timingAccuracyPct: 100,
    totalNotes: results,
    report,
  };
}

function dto(id: string, accuracyPct: number): AttemptDto {
  return { id, accuracyPct } as unknown as AttemptDto;
}

function entry(id: string, songId = 'song-1', accuracyPct = 80): QueuedAttempt {
  return { id, songId, request: request(accuracyPct), queuedAt: '2026-11-26T10:00:00.000Z' };
}

describe('AttemptOutbox', () => {
  it('keeps a failed save (also in storage) and sends it again later', async () => {
    const api = new FakeApi();
    const storage = new MemoryStorage();
    const outbox = new AttemptOutbox(api.send, storage);
    const first = outbox.save(entry('a'));
    api.calls[0].reject(new HttpError(null));
    expect(await first).toMatchObject({ kind: 'failed', queued: true });
    expect(outbox.pending.map((e) => e.id)).toEqual(['a']);
    expect(JSON.parse(storage.getItem(ATTEMPT_OUTBOX_KEY) ?? '[]')).toHaveLength(1);

    // A new app session reads the queue back and sends it.
    const api2 = new FakeApi();
    const restored = new AttemptOutbox(api2.send, storage);
    expect(restored.pending.map((e) => e.id)).toEqual(['a']);
    const flushed = restored.flush();
    await flushMicrotasks();
    api2.calls[0].resolve(dto('srv-a', 80));
    expect(await flushed).toBe(1);
    expect(restored.pending).toEqual([]);
    expect(storage.getItem(ATTEMPT_OUTBOX_KEY)).toBeNull();
  });

  it('drops attempts the API can never accept (song deleted, invalid body)', async () => {
    const api = new FakeApi();
    const outbox = new AttemptOutbox(api.send, null);
    const saving = outbox.save(entry('gone'));
    api.calls[0].reject(new HttpError(404));
    expect(await saving).toMatchObject({ kind: 'failed', queued: false });
    expect(outbox.pending).toEqual([]);
    expect(isPermanentSaveError(new HttpError(400))).toBe(true);
    expect(isPermanentSaveError(new HttpError(503))).toBe(false);
    expect(isPermanentSaveError(new HttpError(429))).toBe(false);
    expect(isPermanentSaveError(new Error('offline'))).toBe(false);
  });

  it('never posts the same attempt twice at once', async () => {
    const api = new FakeApi();
    const outbox = new AttemptOutbox(api.send, null);
    const e = entry('a');
    const one = outbox.save(e);
    const two = outbox.save(e);
    expect(api.calls).toHaveLength(1);
    api.calls[0].resolve(dto('srv-a', 80));
    expect(await one).toEqual(await two);
  });

  it('stops flushing while the API is unreachable and keeps the order', async () => {
    const api = new FakeApi();
    const outbox = new AttemptOutbox(api.send, null);
    for (const id of ['a', 'b']) {
      const p = outbox.save(entry(id));
      api.calls[api.calls.length - 1].reject(new HttpError(null));
      await p;
    }
    const flushing = outbox.flush();
    await flushMicrotasks();
    expect(api.calls).toHaveLength(3);
    api.calls[2].reject(new HttpError(502));
    expect(await flushing).toBe(0);
    expect(api.calls).toHaveLength(3);
    expect(outbox.pending.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('falls back to storing totals without per-note results when the quota is hit', async () => {
    const api = new FakeApi();
    const storage = new MemoryStorage();
    storage.quota = 2000;
    const outbox = new AttemptOutbox(api.send, storage);
    const big: QueuedAttempt = { ...entry('big'), request: request(70, 200) };
    const saving = outbox.save(big);
    api.calls[0].reject(new HttpError(null));
    await saving;
    const stored = JSON.parse(storage.getItem(ATTEMPT_OUTBOX_KEY) ?? '[]') as QueuedAttempt[];
    expect(stored).toHaveLength(1);
    expect(stored[0].request.accuracyPct).toBe(70);
    expect(stored[0].request.report.results).toEqual([]);
    // The in-memory queue still has the full report.
    expect(outbox.pending[0].request.report.results).toHaveLength(200);
  });
});

describe('AttemptSaveController', () => {
  function setup(): {
    api: FakeApi;
    outbox: AttemptOutbox;
    updates: AttemptSaveUpdate[];
    controller: AttemptSaveController;
  } {
    const api = new FakeApi();
    const outbox = new AttemptOutbox(api.send, new MemoryStorage());
    const updates: AttemptSaveUpdate[] = [];
    const controller = new AttemptSaveController(outbox, (u) => updates.push(u));
    return { api, outbox, updates, controller };
  }

  it('starting the next take does not discard a failed save', async () => {
    const { api, outbox, updates, controller } = setup();
    controller.save('song-1', request(55));
    api.calls[0].reject(new HttpError(null));
    await flushMicrotasks();
    expect(updates.at(-1)).toMatchObject({ state: 'error', queued: true });
    // "Try again" / closing the report.
    controller.detach();
    expect(outbox.pending).toHaveLength(1);
    expect(outbox.pending[0].request.accuracyPct).toBe(55);

    // The next take's save also re-sends the queued one.
    controller.save('song-1', request(60));
    await flushMicrotasks();
    expect(api.calls.map((c) => c.request.accuracyPct)).toEqual([55, 60, 55]);
  });

  it("ignores a late result of an older take's save", async () => {
    const { api, updates, controller } = setup();
    controller.save('song-1', request(40)); // hangs
    controller.detach();
    controller.save('song-1', request(90));
    const newer = api.calls.find((c) => c.request.accuracyPct === 90)!;
    const older = api.calls.find((c) => c.request.accuracyPct === 40)!;
    newer.reject(new HttpError(500));
    await flushMicrotasks();
    older.resolve(dto('srv-old', 40));
    await flushMicrotasks();
    // The newer take's report still says "not saved" and Retry still has something to send.
    expect(updates.at(-1)).toMatchObject({ state: 'error' });
    controller.retry();
    await flushMicrotasks();
    const retried = api.calls.filter((c) => c.request.accuracyPct === 90);
    expect(retried.length).toBeGreaterThanOrEqual(2);
    retried[retried.length - 1].resolve(dto('srv-new', 90));
    await flushMicrotasks();
    expect(updates.at(-1)).toEqual({ state: 'saved', attempt: dto('srv-new', 90) });
  });
});
