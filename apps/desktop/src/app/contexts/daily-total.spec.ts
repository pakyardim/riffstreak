import { describe, expect, it } from 'vitest';
import { computeDailyTotalSeconds, parseServerDailyTotal } from './daily-total';
import { localDayKey } from './practice-tracker';

const NOW = new Date(2026, 10, 26, 12, 0, 0);
const TODAY = localDayKey(NOW);
const todayIso = (hour: number) => new Date(2026, 10, 26, hour, 0, 0).toISOString();
const yesterdayIso = new Date(2026, 10, 25, 20, 0, 0).toISOString();

const local = (sessionId: string, durationSeconds: number, endedAt = todayIso(10)) => ({
  sessionId,
  durationSeconds,
  endedAt,
});

describe('computeDailyTotalSeconds', () => {
  const server = parseServerDailyTotal({ totalSeconds: 500, sessionIds: ['a', 'b'] }, TODAY);

  it('adds only the local sessions the server does not list', () => {
    expect(computeDailyTotalSeconds(server, [local('b', 200), local('c', 30)], [], TODAY)).toBe(
      530
    );
  });

  it('counts a session that is both queued and confirmed once', () => {
    expect(computeDailyTotalSeconds(server, [local('c', 30)], [local('c', 30)], TODAY)).toBe(530);
    expect(computeDailyTotalSeconds(null, [local('c', 30)], [local('c', 30)], TODAY)).toBe(30);
  });

  it('counts sessions confirmed after the server total was read', () => {
    expect(computeDailyTotalSeconds(server, [], [local('a', 200), local('d', 40)], TODAY)).toBe(
      540
    );
  });

  it('ignores local sessions of another day and a server total of another day', () => {
    expect(computeDailyTotalSeconds(server, [local('y', 99, yesterdayIso)], [], TODAY)).toBe(500);
    const stale = parseServerDailyTotal({ totalSeconds: 500, sessionIds: [] }, 'old-day');
    expect(computeDailyTotalSeconds(stale, [local('c', 30)], [], TODAY)).toBe(30);
  });

  it('falls back to queued sessions only when the server does not list ids', () => {
    const legacy = parseServerDailyTotal({ totalSeconds: 500 }, TODAY);
    expect(legacy?.sessionIds).toBeNull();
    expect(computeDailyTotalSeconds(legacy, [local('c', 30)], [local('d', 40)], TODAY)).toBe(530);
  });

  it('rejects unusable answers', () => {
    expect(parseServerDailyTotal(null, TODAY)).toBeNull();
    expect(parseServerDailyTotal({ totalSeconds: 'x' }, TODAY)).toBeNull();
  });
});
