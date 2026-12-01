import { describe, expect, it } from 'vitest';
import { buildShareSummary, shareFileName } from './share-summary';
import type { BarStat, SessionReport } from '@riffstreak/practice-engine';

function bar(barIndex: number, accuracyPct: number, notes = 4): BarStat {
  return {
    barIndex,
    barNumber: barIndex + 1,
    notes,
    hits: notes,
    partial: 0,
    wrongPitch: 0,
    missed: 0,
    accuracyPct,
    meanOffsetMs: 0,
    meanAbsOffsetMs: 0,
    tendency: 'steady',
  };
}

function report(overrides: Partial<SessionReport> = {}): SessionReport {
  return {
    version: 1,
    mode: 'realtime',
    trackIndex: 0,
    speed: 1,
    barRange: null,
    startedAt: '2026-12-01T12:00:00.000Z',
    durationMs: 204_000,
    passes: 1,
    totalNotes: 100,
    hits: 80,
    partialChords: 0,
    wrongPitch: 5,
    missed: 15,
    extras: 0,
    accuracyPct: 80,
    pitchAccuracyPct: 94,
    timingAccuracyPct: 70,
    meanOffsetMs: -35,
    meanAbsOffsetMs: 40,
    stdOffsetMs: 30,
    earlyPct: 40,
    latePct: 10,
    bestStreak: 24,
    tempoRatio: null,
    bars: [bar(2, 50), bar(0, 100), bar(1, 100)],
    worstBars: [bar(2, 50)],
    suggestions: [],
    results: [],
    ...overrides,
  };
}

describe('buildShareSummary', () => {
  it('says what went well and what did not', () => {
    const s = buildShareSummary(report(), { songTitle: ' Enter Sandman ', artist: 'Metallica' });
    expect(s.songTitle).toBe('Enter Sandman');
    expect(s.artist).toBe('Metallica');
    expect(s.context).toEqual(['Realtime', '100% speed', 'Whole song', '3:24']);
    expect(s.good[0]).toContain('94% of played notes in pitch');
    expect(s.good.some((l) => l.includes('24 notes in a row'))).toBe(true);
    expect(s.bad).toContain('Bar 3 still needs work');
    expect(s.bad.some((l) => l.startsWith('Rushing: 35 ms ahead'))).toBe(true);
    expect(s.bad.some((l) => l === 'Missed 15 of 100 notes')).toBe(true);
    expect(s.good.length).toBeLessThanOrEqual(3);
    expect(s.bad.length).toBeLessThanOrEqual(3);
  });

  it('orders the heat strip by bar', () => {
    expect(buildShareSummary(report(), { songTitle: 'x' }).barAccuracies).toEqual([100, 100, 50]);
  });

  it('notices loop progress', () => {
    const results = [0, 1].flatMap((pass) =>
      [0, 1, 2, 3].map((i) => ({
        eventId: i,
        barIndex: 0,
        playbackBarIndex: 0,
        beatId: i,
        pass,
        verdict: pass === 0 && i < 2 ? ('missed' as const) : ('hit' as const),
        timingOffsetMs: 0,
        timingGrade: null,
        expectedMidi: [60],
        playedMidi: [60],
        matchedNoteCount: 1,
        expectedNoteCount: 1,
        playedSongMs: null,
      }))
    );
    const s = buildShareSummary(report({ passes: 2, results, barRange: [4, 11] }), {
      songTitle: 'x',
    });
    expect(s.context).toContain('Bars 5–12');
    expect(s.context).toContain('2 passes');
    expect(s.good[0]).toBe('Got better every pass: +50% first to last');
  });

  it('always has something to say', () => {
    const s = buildShareSummary(
      report({
        accuracyPct: 70,
        pitchAccuracyPct: 70,
        timingAccuracyPct: 70,
        meanOffsetMs: 0,
        stdOffsetMs: 10,
        missed: 2,
        wrongPitch: 1,
        hits: 5,
        bestStreak: 3,
        bars: [],
        worstBars: [],
      }),
      { songTitle: '' }
    );
    expect(s.songTitle).toBe('Untitled song');
    expect(s.good).toEqual(['Played 98 of 100 notes']);
    expect(s.bad).toEqual(['Nothing major. Time to speed it up']);
  });
});

describe('shareFileName', () => {
  it('is ASCII and dated', () => {
    expect(shareFileName('Gülümse / Sezen Aksu', '2026-12-01T12:00:00.000Z')).toBe(
      'riffstreak-Gulumse-Sezen-Aksu-2026-12-01.png'
    );
    expect(shareFileName('Işık', 'nope')).toBe('riffstreak-Isik.png');
  });
});
