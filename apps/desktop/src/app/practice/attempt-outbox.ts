import type { AttemptDto, CreateAttemptRequest } from '../api/songs-api';

/**
 * Attempts whose save failed are kept here (and in localStorage, best effort) and sent again
 * later: on "Retry", with the next save, or when a song is opened. Closing the report or starting
 * the next take no longer throws them away.
 */

export interface QueuedAttempt {
  /** Unique per take; a retry re-sends the same id, so it is never queued twice. */
  id: string;
  songId: string;
  request: CreateAttemptRequest;
  queuedAt: string;
}

export type SendAttempt = (songId: string, request: CreateAttemptRequest) => Promise<AttemptDto>;

export type SaveOutcome =
  | { kind: 'saved'; attempt: AttemptDto }
  /** `queued`: kept for a later retry (false when resending can never succeed). */
  | { kind: 'failed'; error: unknown; queued: boolean };

export interface OutboxStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const ATTEMPT_OUTBOX_KEY = 'riffstreak.attemptOutbox.v1';
export const MAX_QUEUED_ATTEMPTS = 20;

/** Client errors (song deleted, invalid payload) cannot be fixed by sending the same body again. */
export function isPermanentSaveError(error: unknown): boolean {
  const status =
    error != null && typeof error === 'object' ? (error as { status?: unknown }).status : null;
  return (
    typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429
  );
}

function isQueuedAttempt(value: unknown): value is QueuedAttempt {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  const v = value as Partial<QueuedAttempt>;
  return (
    typeof v.id === 'string' &&
    typeof v.songId === 'string' &&
    typeof v.queuedAt === 'string' &&
    v.request != null &&
    typeof v.request === 'object' &&
    v.request.report != null &&
    typeof v.request.report === 'object'
  );
}

/** Storage fallback when the quota is hit: keep totals and bar stats, drop the per-note results. */
function withoutResults(entry: QueuedAttempt): QueuedAttempt {
  return {
    ...entry,
    request: { ...entry.request, report: { ...entry.request.report, results: [] } },
  };
}

let idCounter = 0;

/** A unique id for one take's save. */
export function newAttemptId(now: Date = new Date()): string {
  idCounter += 1;
  return `${now.getTime().toString(36)}-${idCounter.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class AttemptOutbox {
  private entries: QueuedAttempt[];
  private readonly inFlight = new Map<string, Promise<SaveOutcome>>();
  private flushing: Promise<number> | null = null;

  constructor(
    private readonly send: SendAttempt,
    private readonly storage: OutboxStorage | null,
    private readonly key: string = ATTEMPT_OUTBOX_KEY,
    private readonly maxEntries: number = MAX_QUEUED_ATTEMPTS
  ) {
    this.entries = this.load();
  }

  /** Attempts waiting to be sent again (oldest first). */
  get pending(): readonly QueuedAttempt[] {
    return this.entries;
  }

  /**
   * Sends one attempt. A retryable failure keeps it queued; a permanent one drops it.
   * Saving an attempt that is already being sent returns that send instead of posting it twice.
   */
  save(entry: QueuedAttempt): Promise<SaveOutcome> {
    const running = this.inFlight.get(entry.id);
    if (running !== undefined) {
      return running;
    }
    const promise = this.sendNow(entry).finally(() => {
      this.inFlight.delete(entry.id);
    });
    this.inFlight.set(entry.id, promise);
    return promise;
  }

  /**
   * Re-sends queued attempts (oldest first), one at a time. Stops at the first retryable failure
   * (the API is still unreachable). Concurrent calls share one run. Resolves to the number saved.
   */
  flush(): Promise<number> {
    if (this.flushing === null) {
      this.flushing = this.runFlush().finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }

  private async runFlush(): Promise<number> {
    let saved = 0;
    for (const entry of [...this.entries]) {
      if (!this.entries.some((e) => e.id === entry.id)) {
        continue; // saved meanwhile (e.g. by "Retry")
      }
      const out = await this.save(entry);
      if (out.kind === 'saved') {
        saved += 1;
      } else if (out.queued) {
        break;
      }
    }
    return saved;
  }

  private async sendNow(entry: QueuedAttempt): Promise<SaveOutcome> {
    try {
      const attempt = await this.send(entry.songId, entry.request);
      this.remove(entry.id);
      return { kind: 'saved', attempt };
    } catch (error) {
      const queued = !isPermanentSaveError(error);
      if (queued) {
        this.put(entry);
      } else {
        this.remove(entry.id);
      }
      return { kind: 'failed', error, queued };
    }
  }

  private put(entry: QueuedAttempt): void {
    const at = this.entries.findIndex((e) => e.id === entry.id);
    const next = [...this.entries];
    if (at >= 0) {
      next[at] = entry; // a retry keeps its place in the queue
    } else {
      next.push(entry);
    }
    this.entries = next.slice(-Math.max(1, this.maxEntries));
    this.persist();
  }

  private remove(id: string): void {
    if (!this.entries.some((e) => e.id === id)) {
      return;
    }
    this.entries = this.entries.filter((e) => e.id !== id);
    this.persist();
  }

  private load(): QueuedAttempt[] {
    if (!this.storage) {
      return [];
    }
    try {
      const raw = this.storage.getItem(this.key);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter(isQueuedAttempt).slice(-Math.max(1, this.maxEntries))
        : [];
    } catch {
      return [];
    }
  }

  private persist(): void {
    const storage = this.storage;
    if (!storage) {
      return;
    }
    try {
      if (this.entries.length === 0) {
        storage.removeItem(this.key);
      } else {
        storage.setItem(this.key, JSON.stringify(this.entries));
      }
      return;
    } catch {
      // Quota exceeded: retry without the per-note results below.
    }
    try {
      storage.setItem(this.key, JSON.stringify(this.entries.map(withoutResults)));
    } catch {
      // Still too large / storage unavailable: the queue lives in memory for this app session.
    }
  }
}

export type AttemptSaveUpdate =
  | { state: 'saving' }
  | { state: 'saved'; attempt: AttemptDto }
  | { state: 'error'; error: unknown; queued: boolean };

/**
 * The save state the report shows, for the latest take only. Outcomes of an older take's save
 * that resolve later (hung server) are not reported for the newer take, and starting the next
 * take (`detach`) never drops a failed attempt: the outbox keeps it.
 */
export class AttemptSaveController {
  private current: QueuedAttempt | null = null;

  constructor(
    private readonly outbox: AttemptOutbox,
    private readonly onUpdate: (update: AttemptSaveUpdate) => void
  ) {}

  /** Save the attempt of the take that just finished (also retries older queued attempts). */
  save(songId: string, request: CreateAttemptRequest, now: Date = new Date()): void {
    const entry: QueuedAttempt = {
      id: newAttemptId(now),
      songId,
      request,
      queuedAt: now.toISOString(),
    };
    this.current = entry;
    this.run(entry);
  }

  /** Retry the current take's failed save. */
  retry(): void {
    if (this.current) {
      this.run(this.current);
    }
  }

  /** The UI moved on (next take, page left): stop reporting; queued attempts stay queued. */
  detach(): void {
    this.current = null;
  }

  private run(entry: QueuedAttempt): void {
    this.onUpdate({ state: 'saving' });
    void this.outbox.save(entry).then((out) => {
      if (this.current?.id !== entry.id) {
        return;
      }
      if (out.kind === 'saved') {
        this.onUpdate({ state: 'saved', attempt: out.attempt });
        return;
      }
      this.onUpdate({ state: 'error', error: out.error, queued: out.queued });
    });
    void this.outbox.flush();
  }
}

function browserStorage(): OutboxStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

let shared: AttemptOutbox | null = null;

/** The app-wide outbox (one queue for every song page / take). */
export function sharedAttemptOutbox(send: SendAttempt): AttemptOutbox {
  if (!shared) {
    shared = new AttemptOutbox(send, browserStorage());
  }
  return shared;
}
