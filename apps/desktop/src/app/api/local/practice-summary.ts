import type { PracticeDayTotalDto, PracticeSummaryDto } from '../api-types';

/**
 * Daily totals and streak for the local backend. Same rules as
 * apps/api-hub/src/app/practice-sessions/practice-summary.ts; keep the two in step.
 */

/** How far back we look to compute the streak. */
export const STREAK_LOOKBACK_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Local date key (YYYY-MM-DD) for an instant, given `Date.getTimezoneOffset()` minutes. */
export function localDateKey(instant: Date, tzOffsetMinutes: number): string {
  return new Date(instant.getTime() - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

/** UTC instant at which the local day `daysAgo` days before `now` starts. */
export function localDayStart(now: Date, tzOffsetMinutes: number, daysAgo: number): Date {
  const key = localDateKey(new Date(now.getTime() - daysAgo * DAY_MS), tzOffsetMinutes);
  return new Date(Date.parse(`${key}T00:00:00.000Z`) + tzOffsetMinutes * 60_000);
}

export function summarizePractice(
  sessions: ReadonlyArray<{ durationSeconds: number; endedAt: Date }>,
  now: Date,
  days: number,
  tzOffsetMinutes: number
): PracticeSummaryDto {
  const totals = new Map<string, number>();
  for (const s of sessions) {
    const key = localDateKey(s.endedAt, tzOffsetMinutes);
    totals.set(key, (totals.get(key) ?? 0) + Math.max(0, s.durationSeconds));
  }

  const out: PracticeDayTotalDto[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = localDateKey(new Date(now.getTime() - i * DAY_MS), tzOffsetMinutes);
    out.push({ date, totalSeconds: totals.get(date) ?? 0 });
  }

  let streak = 0;
  const todayHasPractice = (totals.get(localDateKey(now, tzOffsetMinutes)) ?? 0) > 0;
  for (let i = todayHasPractice ? 0 : 1; i < STREAK_LOOKBACK_DAYS; i++) {
    const key = localDateKey(new Date(now.getTime() - i * DAY_MS), tzOffsetMinutes);
    if ((totals.get(key) ?? 0) > 0) streak++;
    else break;
  }

  return {
    days: out,
    streakDays: streak,
    totalSeconds: out.reduce((sum, d) => sum + d.totalSeconds, 0),
  };
}
