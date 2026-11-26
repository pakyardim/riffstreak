import { describe, expect, it } from 'vitest';
import { positionOf, samePosition, tempoAt, tempoAtBarStarts } from './lcd-position';
import { accuracyTone, heatColor, RESULT_TONE_VAR } from './tones';
import type { BeatLike, ScoreLike } from './lcd-position';
import type * as alphaTab from '@coderline/alphatab';

const auto = (value: number, ratioPosition = 0): alphaTab.model.Automation =>
  ({ value, ratioPosition }) as alphaTab.model.Automation;

const beat = (barIndex: number, playbackStart: number, num = 4, den = 4): BeatLike => ({
  playbackStart,
  voice: {
    bar: {
      masterBar: {
        index: barIndex,
        timeSignatureNumerator: num,
        timeSignatureDenominator: den,
      },
    },
  },
});

describe('tones', () => {
  it('grades accuracy like the ProgressRing', () => {
    expect(accuracyTone(100)).toBe('green');
    expect(accuracyTone(85)).toBe('green');
    expect(accuracyTone(84.9)).toBe('yellow');
    expect(accuracyTone(60)).toBe('yellow');
    expect(accuracyTone(10)).toBe('red');
  });

  it('only uses design tokens', () => {
    for (const pct of [0, 45, 65, 80, 95]) {
      expect(heatColor(pct)).toMatch(/var\(--rs-/);
      expect(heatColor(pct)).not.toMatch(/#|rgba?\(/);
    }
    expect(Object.values(RESULT_TONE_VAR).every((v) => v.includes('var(--rs-'))).toBe(true);
  });
});

describe('LCD position', () => {
  it('maps a beat to bar.beat in time-signature units', () => {
    expect(positionOf(beat(0, 0))).toEqual({ barIndex: 0, beat: 1, ratio: 0 });
    expect(positionOf(beat(4, 960 * 2))).toEqual({ barIndex: 4, beat: 3, ratio: 0.5 });
    // 6/8: beats are eighth notes (480 ticks).
    expect(positionOf(beat(1, 480 * 5, 6, 8))?.beat).toBe(6);
  });

  it('returns null for a detached beat', () => {
    expect(positionOf({ playbackStart: 0, voice: null })).toBeNull();
  });

  it('compares only bar and beat', () => {
    expect(samePosition(null, null)).toBe(true);
    expect(samePosition(null, { barIndex: 0, beat: 1, ratio: 0 })).toBe(false);
    expect(
      samePosition({ barIndex: 2, beat: 1, ratio: 0 }, { barIndex: 2, beat: 1, ratio: 0.1 })
    ).toBe(true);
  });

  it('follows tempo automations', () => {
    const score: ScoreLike = {
      tempo: 120,
      masterBars: [
        { tempoAutomations: [] },
        { tempoAutomations: [auto(90, 0), auto(100, 0.5)] },
        { tempoAutomations: [] },
      ],
    };
    const starts = tempoAtBarStarts(score);
    expect(starts).toEqual([120, 120, 100]);
    expect(tempoAt(score, starts, null)).toBe(120);
    expect(tempoAt(score, starts, { barIndex: 1, beat: 1, ratio: 0 })).toBe(90);
    expect(tempoAt(score, starts, { barIndex: 1, beat: 3, ratio: 0.5 })).toBe(100);
    expect(tempoAt(score, starts, { barIndex: 2, beat: 1, ratio: 0 })).toBe(100);
  });
});
