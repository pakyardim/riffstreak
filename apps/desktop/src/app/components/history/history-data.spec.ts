import { describe, expect, it } from 'vitest';
import { groupByDay, mergeAttempts } from './history-data';
import type { AttemptDto } from '../../api/songs-api';

function attempt(id: string, createdAt: string, accuracyPct: number): AttemptDto {
  return {
    id,
    songId: '',
    mode: 'realtime',
    trackIndex: 0,
    speed: 1,
    barStart: null,
    barEnd: null,
    durationMs: 60_000,
    accuracyPct,
    pitchAccuracyPct: accuracyPct,
    timingAccuracyPct: accuracyPct,
    totalNotes: 100,
    createdAt,
  };
}

describe('history data', () => {
  it('merges songs newest first and groups by local day', () => {
    const merged = mergeAttempts(
      [
        { id: 'a', title: 'Plug In Baby', artist: 'Muse' },
        { id: 'b', title: 'Hysteria', artist: 'Muse' },
      ],
      new Map([
        ['a', [attempt('a2', '2026-11-26T15:00:00', 80), attempt('a1', '2026-11-25T10:00:00', 60)]],
        ['b', [attempt('b1', '2026-11-26T12:00:00', 90)]],
      ])
    );
    expect(merged.map((m) => m.id)).toEqual(['a2', 'b1', 'a1']);
    expect(merged[1].songTitle).toBe('Hysteria');

    const days = groupByDay(merged);
    expect(days.map((d) => d.key)).toEqual(['2026-11-26', '2026-11-25']);
    expect(days[0].bestAccuracyPct).toBe(90);
    expect(days[0].totalDurationMs).toBe(120_000);
  });
});
