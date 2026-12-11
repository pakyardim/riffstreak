import { describe, expect, it } from 'vitest';
import { countInPlan } from './count-in';
import type { ReferenceBar, TempoMap } from '@riffstreak/practice-engine';

function bar(
  index: number,
  startTick: number,
  endTick: number,
  ts: [number, number]
): ReferenceBar {
  return {
    index,
    barIndex: index,
    barNumber: index + 1,
    startTick,
    endTick,
    startMs: 0,
    endMs: 0,
    timeSignature: ts,
    bpm: 120,
  };
}

describe('countInPlan', () => {
  // 120 bpm in bar 1, the recording slows to 100 bpm in bar 2 (3/4).
  const tempoMap: TempoMap = {
    ppq: 960,
    points: [
      { tick: 0, bpm: 120, ms: 1500 },
      { tick: 3840, bpm: 100, ms: 3500 },
    ],
  };
  const bars = [bar(0, 0, 3840, [4, 4]), bar(1, 3840, 6720, [3, 4])];

  it('clicks one bar at the tempo the recording has there', () => {
    expect(countInPlan({ bars, tempoMap }, 0, 1)).toEqual({ clicks: 4, beatMs: 500 });
    expect(countInPlan({ bars, tempoMap }, 3840, 1)).toEqual({ clicks: 3, beatMs: 600 });
  });

  it('slows down with the take', () => {
    expect(countInPlan({ bars, tempoMap }, 0, 0.5)).toEqual({ clicks: 4, beatMs: 1000 });
  });

  it('counts eighth notes in 6/8', () => {
    const plan = countInPlan(
      {
        bars: [bar(0, 0, 2880, [6, 8])],
        tempoMap: { ppq: 960, points: [{ tick: 0, bpm: 120, ms: 0 }] },
      },
      0,
      1
    );
    expect(plan).toEqual({ clicks: 6, beatMs: 250 });
  });

  it('has nothing to count without bars', () => {
    expect(countInPlan({ bars: [], tempoMap }, 0, 1)).toBeNull();
  });
});
