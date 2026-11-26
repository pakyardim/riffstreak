/**
 * Durable delivery of practice-time sessions to api-hub (`POST /practice-sessions`).
 *
 * - A finished session is put in a small queue persisted in localStorage before it is sent. It
 *   leaves the queue only when the API stored it (201), already had it (200: the POST is
 *   idempotent by the unique `sessionId`, so resending a session whose answer was lost is
 *   harmless; older servers answered 409) or rejected it for good (other 4xx). While the API is
 *   unreachable the session stays queued and is retried later; 5xx answers are retried up to
 *   MAX_SERVER_ERROR_ATTEMPTS times.
 * - Listeners (`subscribe`) hear when a session leaves the queue (saved / rejected / dropped) and
 *   when the API answers again after being unreachable, so totals shown elsewhere can be
 *   reconciled with the server.
 * - The running session is checkpointed (id + duration so far). When the app is quit, reloaded or
 *   crashes without running its exit handlers, the next start turns that checkpoint into a queued
 *   session, so at most one checkpoint interval of practice is lost.
 * - On exit (pagehide / beforeunload) the queue is sent with `fetch(..., { keepalive: true })`,
 *   which may outlive the page; whatever does not make it is still queued for the next start.
 */

/** Body of `POST /practice-sessions` (CreatePracticeSessionDto). */
export interface PracticeSessionPayload {
  sessionId: string;
  durationSeconds: number;
  /** ISO timestamp. */
  endedAt: string;
}

export interface QueuedPracticeSession extends PracticeSessionPayload {
  /** 5xx answers received so far. */
  serverErrors: number;
}

/** The running session as of `updatedAt` (wall-clock ms). */
export interface PracticeSessionCheckpoint {
  sessionId: string;
  /** Duration to save if the session ended now (the trailing grace already removed). */
  durationMs: number;
  updatedAt: number;
}

/** saved: stored or already stored; rejected: invalid, never retried. */
export type DeliveryOutcome = 'saved' | 'rejected' | 'server-error' | 'unreachable';

/**
 * - saved / rejected / dropped: `session` left the queue (dropped = given up after repeated 5xx
 *   answers, or pushed out of a full queue);
 * - reachable: the API answered after a request that could not reach it.
 */
export type OutboxEvent =
  | { type: 'saved' | 'rejected' | 'dropped'; session: PracticeSessionPayload }
  | { type: 'reachable' };

export type OutboxListener = (event: OutboxEvent) => void;

export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const PENDING_SESSIONS_STORAGE_KEY = 'riffstreak.practiceSessions.pending.v1';
export const ACTIVE_SESSION_STORAGE_KEY = 'riffstreak.practiceSessions.active.v1';
/** Oldest sessions are dropped beyond this (the API being down for a very long time). */
export const MAX_QUEUED_SESSIONS = 200;
export const MAX_SERVER_ERROR_ATTEMPTS = 10;

/** 201 created, 200 already stored (idempotent resend), 409 already stored (older api-hub). */
export function classifyResponseStatus(status: number): DeliveryOutcome {
  if ((status >= 200 && status < 300) || status === 409) {
    return 'saved';
  }
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return 'rejected';
  }
  return 'server-error';
}

/** localStorage, or null where it is unavailable / blocked. */
export function browserStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseQueued(value: unknown): QueuedPracticeSession | null {
  if (!isRecord(value)) {
    return null;
  }
  const { sessionId, durationSeconds, endedAt, serverErrors } = value;
  if (
    typeof sessionId !== 'string' ||
    sessionId === '' ||
    typeof durationSeconds !== 'number' ||
    !Number.isInteger(durationSeconds) ||
    durationSeconds <= 0 ||
    typeof endedAt !== 'string' ||
    Number.isNaN(Date.parse(endedAt))
  ) {
    return null;
  }
  return {
    sessionId,
    durationSeconds,
    endedAt,
    serverErrors:
      typeof serverErrors === 'number' && Number.isFinite(serverErrors) ? serverErrors : 0,
  };
}

function parseCheckpoint(value: unknown): PracticeSessionCheckpoint | null {
  if (!isRecord(value)) {
    return null;
  }
  const { sessionId, durationMs, updatedAt } = value;
  if (
    typeof sessionId !== 'string' ||
    sessionId === '' ||
    typeof durationMs !== 'number' ||
    !Number.isFinite(durationMs) ||
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt)
  ) {
    return null;
  }
  return { sessionId, durationMs, updatedAt };
}

function parseJson(raw: string | null): unknown {
  if (raw == null) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function toPayload(item: PracticeSessionPayload): PracticeSessionPayload {
  return {
    sessionId: item.sessionId,
    durationSeconds: item.durationSeconds,
    endedAt: item.endedAt,
  };
}

export interface PracticeSessionOutboxOptions {
  /** `.../api/practice-sessions`. */
  url: string;
  /** Defaults to localStorage; null keeps everything in memory only. */
  storage?: KeyValueStorage | null;
  /** Defaults to the global fetch (looked up per request). */
  fetch?: typeof fetch;
}

export class PracticeSessionOutbox {
  private readonly url: string;
  private readonly storage: KeyValueStorage | null;
  private readonly fetchImpl: typeof fetch | undefined;
  private queue: QueuedPracticeSession[];
  private readonly inFlight = new Set<string>();
  private flushing: Promise<void> | null = null;
  private flushAgain = false;
  private readonly listeners = new Set<OutboxListener>();
  /** The last request failed without an answer from the API. */
  private unreachable = false;

  constructor(options: PracticeSessionOutboxOptions) {
    this.url = options.url;
    this.storage = options.storage === undefined ? browserStorage() : options.storage;
    this.fetchImpl = options.fetch;
    const stored = parseJson(this.read(PENDING_SESSIONS_STORAGE_KEY));
    this.queue = Array.isArray(stored)
      ? stored.map(parseQueued).filter((item): item is QueuedPracticeSession => item !== null)
      : [];
  }

  /** Sessions not confirmed by the API yet (oldest first). */
  pending(): readonly QueuedPracticeSession[] {
    return this.queue;
  }

  pendingSeconds(): number {
    return this.queue.reduce((sum, item) => sum + item.durationSeconds, 0);
  }

  /** Calls `listener` for every OutboxEvent until the returned function is called. */
  subscribe(listener: OutboxListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Queues (and persists) a finished session. A session already queued is kept as it is. */
  enqueue(payload: PracticeSessionPayload): boolean {
    if (this.queue.some((item) => item.sessionId === payload.sessionId)) {
      return false;
    }
    const next = [...this.queue, { ...toPayload(payload), serverErrors: 0 }];
    if (next.length > MAX_QUEUED_SESSIONS) {
      const dropped = next.splice(0, next.length - MAX_QUEUED_SESSIONS);
      console.warn(`Dropping ${dropped.length} unsent practice session(s): the queue is full.`);
      this.setQueue(next);
      for (const item of dropped) {
        this.emit({ type: 'dropped', session: toPayload(item) });
      }
      return true;
    }
    this.setQueue(next);
    return true;
  }

  /**
   * Sends every queued session, one at a time. Concurrent calls share one run (and trigger another
   * pass for sessions queued meanwhile). Stops early while the API is unreachable.
   */
  flush(): Promise<void> {
    if (this.flushing !== null) {
      this.flushAgain = true;
      return this.flushing;
    }
    const run = async (): Promise<void> => {
      do {
        this.flushAgain = false;
        for (const item of [...this.queue]) {
          if (this.inFlight.has(item.sessionId) || !this.isQueued(item.sessionId)) {
            continue;
          }
          const outcome = await this.deliver(item, false);
          if (outcome === 'unreachable') {
            this.flushAgain = false;
            return;
          }
        }
      } while (this.flushAgain);
    };
    const promise = run().finally(() => {
      if (this.flushing === promise) {
        this.flushing = null;
      }
    });
    this.flushing = promise;
    return promise;
  }

  /** Best effort for a closing page: fires keepalive requests for everything not already sent. */
  flushOnExit(): void {
    for (const item of [...this.queue]) {
      if (!this.inFlight.has(item.sessionId)) {
        void this.deliver(item, true);
      }
    }
  }

  saveCheckpoint(checkpoint: PracticeSessionCheckpoint): void {
    this.write(ACTIVE_SESSION_STORAGE_KEY, JSON.stringify(checkpoint));
  }

  clearCheckpoint(): void {
    this.write(ACTIVE_SESSION_STORAGE_KEY, null);
  }

  /**
   * Queues the session a previous run left behind (its last checkpoint) and clears the
   * checkpoint. Call once at startup, before this run writes its own checkpoints.
   */
  recoverCheckpoint(): PracticeSessionPayload | null {
    const checkpoint = parseCheckpoint(parseJson(this.read(ACTIVE_SESSION_STORAGE_KEY)));
    this.clearCheckpoint();
    if (!checkpoint) {
      return null;
    }
    const durationSeconds = Math.round(checkpoint.durationMs / 1000);
    if (durationSeconds <= 0) {
      return null;
    }
    const payload: PracticeSessionPayload = {
      sessionId: checkpoint.sessionId,
      durationSeconds,
      endedAt: new Date(checkpoint.updatedAt).toISOString(),
    };
    return this.enqueue(payload) ? payload : null;
  }

  // -------------------------------------------------------------------------------------------

  private isQueued(sessionId: string): boolean {
    return this.queue.some((item) => item.sessionId === sessionId);
  }

  private async deliver(item: QueuedPracticeSession, keepalive: boolean): Promise<DeliveryOutcome> {
    this.inFlight.add(item.sessionId);
    let outcome: DeliveryOutcome;
    let status = 0;
    try {
      const fetchImpl = this.fetchImpl ?? globalThis.fetch;
      const res = await fetchImpl(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(toPayload(item)),
        keepalive,
      });
      status = res.status;
      outcome = classifyResponseStatus(res.status);
    } catch {
      outcome = 'unreachable';
    } finally {
      this.inFlight.delete(item.sessionId);
    }
    const cameBack = outcome !== 'unreachable' && this.unreachable;
    this.unreachable = outcome === 'unreachable';
    this.settle(item.sessionId, outcome, status);
    if (cameBack) {
      this.emit({ type: 'reachable' });
    }
    return outcome;
  }

  private settle(sessionId: string, outcome: DeliveryOutcome, status: number): void {
    if (outcome === 'unreachable') {
      return;
    }
    const current = this.queue.find((item) => item.sessionId === sessionId);
    if (!current) {
      return;
    }
    if (outcome === 'server-error' && current.serverErrors + 1 < MAX_SERVER_ERROR_ATTEMPTS) {
      this.setQueue(
        this.queue.map((item) =>
          item === current ? { ...item, serverErrors: item.serverErrors + 1 } : item
        )
      );
      return;
    }
    if (outcome === 'rejected' || outcome === 'server-error') {
      console.error(`Practice session ${sessionId} could not be saved (HTTP ${status}); dropped.`);
    }
    this.setQueue(this.queue.filter((item) => item !== current));
    const type = outcome === 'server-error' ? 'dropped' : outcome;
    this.emit({ type, session: toPayload(current) });
  }

  private emit(event: OutboxEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (err) {
        console.error('Practice session outbox listener failed:', err);
      }
    }
  }

  private setQueue(next: QueuedPracticeSession[]): void {
    this.queue = next;
    this.write(PENDING_SESSIONS_STORAGE_KEY, next.length > 0 ? JSON.stringify(next) : null);
  }

  private read(key: string): string | null {
    try {
      return this.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: string | null): void {
    try {
      if (value === null) {
        this.storage?.removeItem(key);
      } else {
        this.storage?.setItem(key, value);
      }
    } catch {
      // Storage full / blocked: the in-memory queue still retries during this run.
    }
  }
}
