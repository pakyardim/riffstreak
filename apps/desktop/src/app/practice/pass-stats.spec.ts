import { describe, expect, it } from 'vitest';
import { summarizePasses } from './pass-stats';
import type { NoteResult, NoteVerdict } from '@riffstreak/practice-engine';

function r(pass: number, verdict: NoteVerdict, offset: number | null = 10): NoteResult {
  return {
    eventId: 0,
    barIndex: 0,
    playbackBarIndex: 0,
    beatId: 0,
    pass,
    verdict,
    timingOffsetMs: verdict === 'missed' ? null : offset,
    timingGrade: null,
    expectedMidi: [60],
    playedMidi: verdict === 'missed' ? null : [60],
    matchedNoteCount: 1,
    expectedNoteCount: 1,
    playedSongMs: null,
  };
}

const pass = (n: number, verdicts: NoteVerdict[]) => verdicts.map((v) => r(n, v));

describe('summarizePasses', () => {
  it('scores every loop pass and picks the best complete one', () => {
    const { passes, best } = summarizePasses([
      ...pass(0, ['hit', 'missed', 'missed', 'hit']),
      ...pass(1, ['hit', 'hit', 'hit', 'partial-chord']),
      ...pass(2, ['hit', 'hit', 'wrong-pitch', 'missed']),
      ...pass(3, ['hit']), // stopped right after the loop wrapped
    ]);
    expect(passes.map((p) => Math.round(p.accuracyPct))).toEqual([50, 88, 50, 100]);
    expect(passes.map((p) => p.complete)).toEqual([true, true, true, false]);
    expect(best?.pass).toBe(1);
  });

  it('keeps the earliest pass on a tie and has no best without a complete pass', () => {
    expect(
      summarizePasses([...pass(0, ['hit', 'missed']), ...pass(1, ['missed', 'hit'])]).best?.pass
    ).toBe(0);
    expect(summarizePasses([]).best).toBeNull();
  });

  it('averages the absolute timing offset of played notes', () => {
    const { passes } = summarizePasses([r(0, 'hit', -20), r(0, 'hit', 40), r(0, 'missed')]);
    expect(passes[0].meanAbsOffsetMs).toBe(30);
  });
});
