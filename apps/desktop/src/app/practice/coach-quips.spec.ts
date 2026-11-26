import { describe, expect, it } from 'vitest';
import { coachMood, pickCoachQuip } from './coach-quips';

const take = (accuracyPct: number, earlyPct: number, latePct: number) => ({
  accuracyPct,
  earlyPct,
  latePct,
  timingAccuracyPct: 100 - earlyPct - latePct,
  startedAt: '2026-11-26T18:00:00.000Z',
});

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
});
