import { localDateKey, localDayStart, summarizePractice } from './practice-summary';

const IST = -180; // Istanbul, UTC+3

describe('practice summary', () => {
  it('uses the client local date', () => {
    // 22:30 UTC on the 25th is 01:30 on the 26th in Istanbul.
    expect(localDateKey(new Date('2026-11-25T22:30:00Z'), IST)).toBe('2026-11-26');
    expect(localDateKey(new Date('2026-11-25T22:30:00Z'), 0)).toBe('2026-11-25');
  });

  it('computes the start of a local day as a UTC instant', () => {
    const now = new Date('2026-11-26T12:00:00Z');
    expect(localDayStart(now, IST, 0).toISOString()).toBe('2026-11-25T21:00:00.000Z');
    expect(localDayStart(now, IST, 6).toISOString()).toBe('2026-11-19T21:00:00.000Z');
  });

  it('buckets sessions per local day, oldest first, with zero days', () => {
    const now = new Date('2026-11-26T12:00:00Z');
    const summary = summarizePractice(
      [
        { durationSeconds: 600, endedAt: new Date('2026-11-26T08:00:00Z') },
        { durationSeconds: 300, endedAt: new Date('2026-11-25T22:30:00Z') }, // 26th local
        { durationSeconds: 120, endedAt: new Date('2026-11-24T10:00:00Z') },
      ],
      now,
      7,
      IST
    );
    expect(summary.days).toHaveLength(7);
    expect(summary.days[0].date).toBe('2026-11-20');
    expect(summary.days[6]).toEqual({ date: '2026-11-26', totalSeconds: 900 });
    expect(summary.days[5]).toEqual({ date: '2026-11-25', totalSeconds: 0 });
    expect(summary.days[4]).toEqual({ date: '2026-11-24', totalSeconds: 120 });
    expect(summary.totalSeconds).toBe(1020);
  });

  it('counts the streak up to today, or up to yesterday when today is empty', () => {
    const now = new Date('2026-11-26T12:00:00Z');
    const day = (d: string) => ({ durationSeconds: 60, endedAt: new Date(`${d}T09:00:00Z`) });
    expect(
      summarizePractice([day('2026-11-26'), day('2026-11-25'), day('2026-11-24')], now, 7, 0)
        .streakDays
    ).toBe(3);
    expect(summarizePractice([day('2026-11-25'), day('2026-11-24')], now, 7, 0).streakDays).toBe(2);
    expect(summarizePractice([day('2026-11-24')], now, 7, 0).streakDays).toBe(0);
    expect(summarizePractice([], now, 7, 0).streakDays).toBe(0);
  });
});
