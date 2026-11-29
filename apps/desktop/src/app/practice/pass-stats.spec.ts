import { describe, expect, it } from 'vitest';
import { resultsForPass, summarizePasses } from './pass-stats';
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

describe('resultsForPass', () => {
  it('keeps only the chosen pass, keyed by beat', () => {
    const at = (beatId: number, p: number, verdict: NoteVerdict): NoteResult => ({
      ...r(p, verdict),
      beatId,
    });
    const map = resultsForPass(
      [at(1, 0, 'missed'), at(2, 0, 'hit'), at(1, 1, 'hit'), at(2, 1, 'wrong-pitch')],
      0
    );
    expect([...map.keys()]).toEqual([1, 2]);
    expect(map.get(1)?.verdict).toBe('missed');
    expect(map.get(2)?.verdict).toBe('hit');
    expect(resultsForPass([at(1, 0, 'hit')], 3).size).toBe(0);
  });
});
