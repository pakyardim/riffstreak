import { localDayKey } from './practice-tracker';

/** A finished session the client knows about (queued in the outbox or confirmed this run). */
export interface LocalPracticeSession {
  sessionId: string;
  durationSeconds: number;
  /** ISO timestamp. */
  endedAt: string;
}

/** Answer of `GET /practice-sessions/today`, tagged with the local day it was asked for. */
export interface ServerDailyTotal {
  /** `localDayKey()` when the request was made. */
  dayKey: string;
  totalSeconds: number;
  /** Sessions included in `totalSeconds`; null when the server does not list them (older api-hub). */
  sessionIds: ReadonlySet<string> | null;
}

/** Parses the `/today` body; null when it is not usable. */
export function parseServerDailyTotal(body: unknown, dayKey: string): ServerDailyTotal | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }
  const { totalSeconds, sessionIds } = body as Record<string, unknown>;
  if (typeof totalSeconds !== 'number' || !Number.isFinite(totalSeconds)) {
    return null;
  }
  return {
    dayKey,
    totalSeconds: Math.max(0, totalSeconds),
    sessionIds:
      Array.isArray(sessionIds) && sessionIds.every((id) => typeof id === 'string')
        ? new Set(sessionIds)
        : null,
  };
}

/**
 * Today's practice seconds: the server's total plus every local session of today the server did
 * not count yet. A session counts once, however it is known (still queued after its answer was
 * lost, confirmed after the server total was read, or both). Sessions that ended on another day
 * are left out, as the server counts by `endedAt` in the local day.
 *
 * `queued`: sessions still in the outbox; `confirmed`: sessions the API stored during this run.
 * When the server does not list its session ids, only queued sessions are added (confirmed ones
 * may already be in its total).
 */
export function computeDailyTotalSeconds(
  server: ServerDailyTotal | null,
  queued: Iterable<LocalPracticeSession>,
  confirmed: Iterable<LocalPracticeSession>,
  dayKey: string = localDayKey()
): number {
  const base = server !== null && server.dayKey === dayKey ? server : null;
  let total = base?.totalSeconds ?? 0;
  const counted = new Set<string>();
  const add = (session: LocalPracticeSession): void => {
    if (counted.has(session.sessionId)) {
      return;
    }
    counted.add(session.sessionId);
    const endedAt = new Date(session.endedAt);
    if (Number.isNaN(endedAt.getTime()) || localDayKey(endedAt) !== dayKey) {
      return;
    }
    if (base?.sessionIds?.has(session.sessionId)) {
      return;
    }
    total += Math.max(0, session.durationSeconds);
  };
  for (const session of queued) {
    add(session);
  }
  if (base?.sessionIds !== null) {
    for (const session of confirmed) {
      add(session);
    }
  }
  return total;
}
