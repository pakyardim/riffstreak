import { describe, expect, it } from 'vitest';
import { dateKey, formatPct, formatPracticeSeconds, parseDateKey } from './format';
import { pickRecentSongs } from './keep-practicing';
import type { SongListItemDto } from '../../api/songs-api';

function song(id: string, lastPracticedAt: string | null, createdAt: string): SongListItemDto {
  return {
    id,
    title: id,
    artist: null,
    format: 'guitar-pro',
    fileName: `${id}.gp`,
    fileSize: 1,
    summary: {} as SongListItemDto['summary'],
    settings: null,
    createdAt,
    updatedAt: createdAt,
    attemptCount: 0,
    bestAccuracyPct: null,
    lastAccuracyPct: null,
    lastPracticedAt,
  };
}

describe('today format helpers', () => {
  it('formats practice amounts in minutes and hours', () => {
    expect(formatPracticeSeconds(0)).toBe('0 min');
    expect(formatPracticeSeconds(30)).toBe('< 1 min');
    expect(formatPracticeSeconds(24 * 60 + 59)).toBe('24 min');
    expect(formatPracticeSeconds(3600)).toBe('1 h');
    expect(formatPracticeSeconds(3900)).toBe('1 h 5 min');
  });

  it('round-trips local date keys', () => {
    expect(dateKey(parseDateKey('2026-03-09'))).toBe('2026-03-09');
  });

  it('shows an em dash for missing percentages', () => {
    expect(formatPct(null)).toBe('—');
    expect(formatPct(87.6)).toBe('88%');
  });
});

describe('pickRecentSongs', () => {
  it('puts the most recently practised songs first, then unpractised ones by newest, max 4', () => {
    const songs = [
      song('never-old', null, '2026-01-01T00:00:00Z'),
      song('old', '2026-02-01T00:00:00Z', '2026-01-01T00:00:00Z'),
      song('never-new', null, '2026-03-01T00:00:00Z'),
      song('recent', '2026-03-05T00:00:00Z', '2026-01-01T00:00:00Z'),
      song('mid', '2026-02-15T00:00:00Z', '2026-01-01T00:00:00Z'),
    ];
    expect(pickRecentSongs(songs).map((s) => s.id)).toEqual(['recent', 'mid', 'old', 'never-new']);
  });
});
