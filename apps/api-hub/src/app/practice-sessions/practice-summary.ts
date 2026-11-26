/** Daily practice totals for the dashboard's "This week" chart and streak. */
export interface PracticeDayTotal {
  /** Local calendar date of the client, YYYY-MM-DD. */
  date: string;
  totalSeconds: number;
}

export interface PracticeSummaryDto {
  days: PracticeDayTotal[];
  /** Consecutive days with practice, ending today (or yesterday if nothing yet today). */
  streakDays: number;
  totalSeconds: number;
}

export const MAX_SUMMARY_DAYS = 31;
/** How far back we look to compute the streak. */
export const STREAK_LOOKBACK_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Local date key for an instant, given the client's `Date.getTimezoneOffset()` value
 * (minutes, positive west of UTC: Istanbul = -180).
 */
export function localDateKey(instant: Date, tzOffsetMinutes: number): string {
  return new Date(instant.getTime() - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

/** UTC instant at which the client's local day `daysAgo` days before `now` starts. */
export function localDayStart(now: Date, tzOffsetMinutes: number, daysAgo: number): Date {
  const key = localDateKey(new Date(now.getTime() - daysAgo * DAY_MS), tzOffsetMinutes);
  return new Date(Date.parse(`${key}T00:00:00.000Z`) + tzOffsetMinutes * 60_000);
}

export function summarizePractice(
  sessions: Array<{ durationSeconds: number; endedAt: Date }>,
  now: Date,
  days: number,
  tzOffsetMinutes: number
): PracticeSummaryDto {
  const totals = new Map<string, number>();
  for (const s of sessions) {
    const key = localDateKey(s.endedAt, tzOffsetMinutes);
    totals.set(key, (totals.get(key) ?? 0) + Math.max(0, s.durationSeconds));
  }

  const out: PracticeDayTotal[] = [];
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
