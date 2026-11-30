import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVE_SESSION_STORAGE_KEY,
  classifyResponseStatus,
  type KeyValueStorage,
  MAX_QUEUED_SESSIONS,
  MAX_SERVER_ERROR_ATTEMPTS,
  type OutboxEvent,
  PENDING_SESSIONS_STORAGE_KEY,
  PracticeSessionOutbox,
  type SendPracticeSession,
} from './practice-session-outbox';

const API_URL = 'http://localhost:3000/api/practice-sessions';

class MemoryStorage implements KeyValueStorage {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function response(status: number): Response {
  return { ok: status >= 200 && status < 300, status } as Response;
}

/** The HTTP backend's save, over a fetch mock (same request as http-backend.ts). */
function sendVia(fetchImpl: typeof fetch): SendPracticeSession {
  return async (payload, { keepalive }) => {
    const res = await fetchImpl(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive,
    });
    return res.status;
  };
}

const session = (id: string, durationSeconds = 60) => ({
  sessionId: id,
  durationSeconds,
  endedAt: '2026-11-26T10:00:00.000Z',
});

describe('PracticeSessionOutbox', () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    storage = new MemoryStorage();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('classifies API answers: 2xx and 409 (already stored) are saved, other 4xx are final', () => {
    expect(classifyResponseStatus(201)).toBe('saved');
    expect(classifyResponseStatus(200)).toBe('saved');
    expect(classifyResponseStatus(409)).toBe('saved');
    expect(classifyResponseStatus(400)).toBe('rejected');
    expect(classifyResponseStatus(429)).toBe('server-error');
    expect(classifyResponseStatus(500)).toBe('server-error');
  });

  it('persists a session before sending it and forgets it once the API stored it', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(response(201)));
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    outbox.enqueue(session('aaaa1111'));
    expect(JSON.parse(storage.getItem(PENDING_SESSIONS_STORAGE_KEY) ?? '[]')).toHaveLength(1);

    await outbox.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(API_URL);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual(session('aaaa1111'));
    expect(outbox.pending()).toHaveLength(0);
    expect(storage.getItem(PENDING_SESSIONS_STORAGE_KEY)).toBeNull();
  });

  it('keeps sessions while the API is unreachable and sends them on a later flush', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('Failed to fetch')));
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    outbox.enqueue(session('aaaa1111', 30));
    outbox.enqueue(session('bbbb2222', 45));
    await outbox.flush();
    // Stops at the first unreachable answer instead of hammering the API.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(outbox.pendingSeconds()).toBe(75);

    // A new app start (new instance) still has them and delivers them.
    fetchMock.mockImplementation(() => Promise.resolve(response(201)));
    const next = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    expect(next.pending().map((s) => s.sessionId)).toEqual(['aaaa1111', 'bbbb2222']);
    await next.flush();
    expect(next.pending()).toHaveLength(0);
  });

  it('treats a duplicate (409) as delivered', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(response(409)));
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    outbox.enqueue(session('aaaa1111'));
    await outbox.flush();
    expect(outbox.pending()).toHaveLength(0);
  });

  it('drops a rejected session and gives up on one after repeated server errors', async () => {
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      const body = JSON.parse(String(init?.body)) as { sessionId: string };
      return Promise.resolve(response(body.sessionId === 'bad00000' ? 400 : 500));
    });
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    outbox.enqueue(session('bad00000'));
    outbox.enqueue(session('err00000'));
    await outbox.flush();
    expect(outbox.pending().map((s) => s.sessionId)).toEqual(['err00000']);
    expect(outbox.pending()[0].serverErrors).toBe(1);
    for (let i = 1; i < MAX_SERVER_ERROR_ATTEMPTS; i++) {
      await outbox.flush();
    }
    expect(outbox.pending()).toHaveLength(0);
  });

  it('runs one flush at a time and picks up sessions queued meanwhile', async () => {
    let release: () => void = () => undefined;
    const fetchMock = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(response(201));
        })
    );
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    outbox.enqueue(session('aaaa1111'));
    const first = outbox.flush();
    outbox.enqueue(session('bbbb2222'));
    const second = outbox.flush();
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    release();
    await first;
    expect(outbox.pending()).toHaveLength(0);
  });

  it('sends with keepalive on exit and skips sessions already in flight', () => {
    const fetchMock = vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined));
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    outbox.enqueue(session('aaaa1111'));
    void outbox.flush();
    outbox.enqueue(session('bbbb2222'));
    outbox.flushOnExit();
    outbox.flushOnExit();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const exitInit = (fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1];
    expect(exitInit.keepalive).toBe(true);
    expect(JSON.parse(exitInit.body as string).sessionId).toBe('bbbb2222');
    // Not confirmed yet: still persisted for the next start.
    expect(JSON.parse(storage.getItem(PENDING_SESSIONS_STORAGE_KEY) ?? '[]')).toHaveLength(2);
  });

  it('recovers the checkpoint of a session the previous run could not finish', () => {
    const before = new PracticeSessionOutbox({ storage, send: sendVia(vi.fn()) });
    const updatedAt = Date.parse('2026-11-26T09:30:00.000Z');
    before.saveCheckpoint({ sessionId: 'crash000', durationMs: 2_400_400, updatedAt });

    const after = new PracticeSessionOutbox({ storage, send: sendVia(vi.fn()) });
    expect(after.recoverCheckpoint()).toEqual({
      sessionId: 'crash000',
      durationSeconds: 2400,
      endedAt: '2026-11-26T09:30:00.000Z',
    });
    expect(after.pending().map((s) => s.sessionId)).toEqual(['crash000']);
    expect(storage.getItem(ACTIVE_SESSION_STORAGE_KEY)).toBeNull();
    // Recovering twice (or a sub-second checkpoint) queues nothing more.
    expect(after.recoverCheckpoint()).toBeNull();
    after.saveCheckpoint({ sessionId: 'short000', durationMs: 300, updatedAt });
    expect(after.recoverCheckpoint()).toBeNull();
    expect(after.pending()).toHaveLength(1);
  });

  it('does not replace a session that was already queued on exit with its older checkpoint', () => {
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(vi.fn()) });
    outbox.saveCheckpoint({ sessionId: 'same0000', durationMs: 50_000, updatedAt: 1_000 });
    outbox.enqueue(session('same0000', 61));
    expect(outbox.recoverCheckpoint()).toBeNull();
    expect(outbox.pending()[0].durationSeconds).toBe(61);
  });

  it('ignores corrupt storage and keeps working in memory when storage throws', async () => {
    storage.setItem(PENDING_SESSIONS_STORAGE_KEY, '{not json');
    storage.setItem(ACTIVE_SESSION_STORAGE_KEY, '"nope"');
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(vi.fn()) });
    expect(outbox.pending()).toHaveLength(0);
    expect(outbox.recoverCheckpoint()).toBeNull();

    const throwing: KeyValueStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(response(201)));
    const memoryOnly = new PracticeSessionOutbox({
      storage: throwing,
      send: sendVia(fetchMock),
    });
    memoryOnly.enqueue(session('aaaa1111'));
    expect(memoryOnly.pending()).toHaveLength(1);
    await memoryOnly.flush();
    expect(memoryOnly.pending()).toHaveLength(0);
  });

  it('treats the idempotent 200 answer to a resent session as delivered', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(response(200)));
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    const events: OutboxEvent[] = [];
    outbox.subscribe((event) => events.push(event));
    outbox.enqueue(session('aaaa1111'));
    await outbox.flush();
    expect(outbox.pending()).toHaveLength(0);
    expect(events).toEqual([{ type: 'saved', session: session('aaaa1111') }]);
  });

  it('tells listeners when sessions are saved, rejected or dropped', async () => {
    const fetchMock = vi.fn<typeof fetch>((_input, init) => {
      const body = JSON.parse(String(init?.body)) as { sessionId: string };
      const status = { good0000: 201, bad00000: 400 }[body.sessionId] ?? 500;
      return Promise.resolve(response(status));
    });
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    const events: OutboxEvent[] = [];
    const unsubscribe = outbox.subscribe((event) => events.push(event));
    outbox.enqueue(session('good0000'));
    outbox.enqueue(session('bad00000'));
    outbox.enqueue(session('err00000'));
    for (let i = 0; i < MAX_SERVER_ERROR_ATTEMPTS; i++) {
      await outbox.flush();
    }
    expect(events).toEqual([
      { type: 'saved', session: session('good0000') },
      { type: 'rejected', session: session('bad00000') },
      { type: 'dropped', session: session('err00000') },
    ]);

    unsubscribe();
    outbox.enqueue(session('good0000'));
    await outbox.flush();
    expect(events).toHaveLength(3);
  });

  it('reports sessions pushed out of a full queue as dropped', () => {
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(vi.fn()) });
    const events: OutboxEvent[] = [];
    outbox.subscribe((event) => events.push(event));
    for (let i = 0; i <= MAX_QUEUED_SESSIONS; i++) {
      outbox.enqueue(session(`s${i}`));
    }
    expect(outbox.pending()).toHaveLength(MAX_QUEUED_SESSIONS);
    expect(events).toEqual([{ type: 'dropped', session: session('s0') }]);
  });

  it('tells listeners when the API answers again after being unreachable', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.reject(new TypeError('Failed to fetch')));
    const outbox = new PracticeSessionOutbox({ storage, send: sendVia(fetchMock) });
    const events: OutboxEvent[] = [];
    outbox.subscribe((event) => events.push(event));
    outbox.enqueue(session('aaaa1111'));
    await outbox.flush();
    await outbox.flush();
    expect(events).toEqual([]);

    fetchMock.mockImplementation(() => Promise.resolve(response(200)));
    await outbox.flush();
    expect(events).toEqual([
      { type: 'saved', session: session('aaaa1111') },
      { type: 'reachable' },
    ]);
  });
});
