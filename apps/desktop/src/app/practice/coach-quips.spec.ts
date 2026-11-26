import { describe, expect, it } from 'vitest';
import { coachGifs, coachLines, coachMood, pickCoachQuip } from './coach-quips';
import type { NoteResult } from '@riffstreak/practice-engine';

const take = (accuracyPct: number, earlyPct: number, latePct: number) => ({
  accuracyPct,
  earlyPct,
  latePct,
  timingAccuracyPct: 100 - earlyPct - latePct,
  pitchAccuracyPct: 90,
  startedAt: '2026-11-26T18:00:00.000Z',
});

function chord(verdict: NoteResult['verdict']): NoteResult {
  return {
    eventId: 0,
    barIndex: 0,
    playbackBarIndex: 0,
    beatId: 0,
    pass: 0,
    verdict,
    timingOffsetMs: verdict === 'missed' ? null : 0,
    timingGrade: null,
    expectedMidi: [40, 47, 52],
    playedMidi: verdict === 'missed' ? null : [40],
    matchedNoteCount: verdict === 'hit' ? 3 : 1,
    expectedNoteCount: 3,
    playedSongMs: null,
  };
}

describe('coach quips', () => {
  it('calls out the side the player is off on', () => {
    expect(coachMood(take(70, 5, 45))).toBe('dragging');
    expect(coachMood(take(70, 40, 10))).toBe('rushing');
    expect(coachMood(take(60, 30, 32))).toBe('both');
  });

  it('praises (sort of) a clean take and roasts a rough one', () => {
    expect(coachMood(take(97, 4, 5))).toBe('perfect');
    expect(coachMood(take(35, 10, 10))).toBe('rough');
    expect(coachMood(take(75, 10, 15))).toBe('fine');
  });

  it('keeps the same line for the same take', () => {
    const a = pickCoachQuip(take(70, 5, 45));
    expect(pickCoachQuip(take(70, 5, 45))).toEqual(a);
    expect(a.mood).toBe('dragging');
    expect(a.line.length).toBeGreaterThan(0);
  });

  it('calls out bad chords as out of tune, even when the timing was off too', () => {
    const results = [
      chord('hit'),
      chord('partial-chord'),
      chord('partial-chord'),
      chord('wrong-pitch'),
      chord('hit'),
    ];
    expect(coachMood({ ...take(60, 5, 45), results })).toBe('out-of-tune');
    const good = [chord('hit'), chord('hit'), chord('hit'), chord('partial-chord')];
    expect(coachMood({ ...take(70, 5, 45), results: good })).toBe('dragging');
  });

  it('falls back to overall pitch when the song has no chords', () => {
    const single = { ...chord('wrong-pitch'), expectedNoteCount: 1 };
    const results = Array.from({ length: 10 }, () => single);
    expect(coachMood({ ...take(40, 10, 10), pitchAccuracyPct: 40, results })).toBe('out-of-tune');
  });

  it('includes the film lines', () => {
    expect(coachLines('dragging')).toContain('Not quite my tempo.');
    expect(coachLines('both')).toContain('Were you rushing or were you dragging?');
    expect(coachLines('out-of-tune').some((l) => l.includes('Mars Bar'))).toBe(true);
  });

  it('varies the GIF between takes and pairs film lines with their scene', () => {
    const gifs = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const q = pickCoachQuip({
        ...take(70, 5, 45),
        startedAt: `2026-11-26T18:${String(i).padStart(2, '0')}:07.000Z`,
      });
      expect(q.gifUrl).toBeTruthy();
      gifs.add(q.gifUrl ?? '');
      if (q.line === 'Not quite my tempo.') {
        expect(q.sceneGif).toBe(true);
      }
      expect(coachGifs('dragging')).toContain(q.gifUrl);
    }
    expect(gifs.size).toBeGreaterThanOrEqual(4);
  });

  it('a take with a few mistakes always gets "Not quite my tempo." and its scene', () => {
    for (let i = 0; i < 20; i++) {
      const q = pickCoachQuip({
        ...take(75, 10, 15),
        startedAt: `2026-11-26T19:${String(i).padStart(2, '0')}:00.000Z`,
      });
      expect(q.mood).toBe('fine');
      expect(q.line).toBe('Not quite my tempo.');
      expect(q.sceneGif).toBe(true);
    }
    expect(coachLines('fine')).toEqual(['Not quite my tempo.']);
  });
});
