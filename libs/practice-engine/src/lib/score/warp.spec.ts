import { loadTex, QUARTERS_TEX } from '../../test-fixtures/score-fixtures';
import { buildReference, msToTick, tickToMs } from './reference';
import { recordingTempoMap, warpReference, type RecordingSyncPoint } from './warp';
import type { ReferenceBar, ReferenceTrack } from '../types';

/** QUARTERS_TEX: 3 bars of 4/4 at 120 bpm, 2000 ms each. */
const quarters = (): ReferenceTrack => buildReference(loadTex(QUARTERS_TEX), 0);

const at = (
  barIndex: number,
  ms: number,
  barOccurence = 0,
  barPosition = 0
): RecordingSyncPoint => ({
  barIndex,
  barOccurence,
  barPosition,
  millisecondOffset: ms,
});

describe('warpReference', () => {
  it('keeps every time when the recording follows the tab', () => {
    const ref = quarters();
    const warped = warpReference(ref, [at(0, 0), at(1, 2000), at(2, 4000), at(2, 6000, 0, 1)]);
    warped.events.forEach((e, i) => {
      expect(e.timeMs).toBeCloseTo(ref.events[i].timeMs, 6);
      expect(e.durationMs).toBeCloseTo(ref.events[i].durationMs, 6);
    });
    expect(warped.totalMs).toBeCloseTo(6000, 6);
  });

  it('moves notes to where the recording plays them, bar by bar', () => {
    const ref = quarters();
    // The band starts 1 s in, plays bar 1 at 100 bpm (2400 ms) and bar 2 at 150 bpm (1600 ms).
    const warped = warpReference(ref, [at(0, 1000), at(1, 3400), at(2, 5000), at(2, 7000, 0, 1)]);
    const times = warped.events.map((e) => Math.round(e.timeMs));
    expect(times).toEqual([1000, 1600, 2200, 2800, 3400, 3800, 4200, 4600, 5000]);
    expect(warped.bars.map((b) => Math.round(b.startMs))).toEqual([1000, 3400, 5000]);
    expect(warped.bars.map((b) => Math.round(b.bpm))).toEqual([100, 150, 120]);
    expect(warped.events[8].durationMs).toBeCloseTo(2000, 6);
    expect(warped.totalMs).toBeCloseTo(7000, 6);
    // Ticks stay: only the time axis changed.
    expect(warped.events.map((e) => e.tick)).toEqual(ref.events.map((e) => e.tick));
    // Ticks and ms convert both ways on the new map.
    expect(msToTick(warped.tempoMap, tickToMs(warped.tempoMap, 4321))).toBeCloseTo(4321, 6);
  });

  it('keeps the last tempo after the last sync point', () => {
    const warped = warpReference(quarters(), [at(0, 500), at(1, 2900)]);
    // 100 bpm from bar 1 on: 2400 ms per bar.
    expect(warped.bars[2].startMs).toBeCloseTo(5300, 6);
    expect(warped.totalMs).toBeCloseTo(7700, 6);
  });

  it('follows the tab before the first sync point', () => {
    const warped = warpReference(quarters(), [at(1, 2500), at(2, 4500)]);
    expect(warped.bars[0].startMs).toBeCloseTo(500, 6);
    expect(warped.events[1].timeMs).toBeCloseTo(1000, 6);
  });

  it('tells repeated bars apart by their occurrence', () => {
    const bar = (index: number, barIndex: number, startTick: number): ReferenceBar => ({
      index,
      barIndex,
      barNumber: barIndex + 1,
      startTick,
      endTick: startTick + 3840,
      startMs: startTick / 1.92,
      endMs: (startTick + 3840) / 1.92,
      timeSignature: [4, 4],
      bpm: 120,
    });
    // Bar 0, then bar 1 twice (a repeat).
    const ref: ReferenceTrack = {
      ...quarters(),
      bars: [bar(0, 0, 0), bar(1, 1, 3840), bar(2, 1, 7680)],
      events: [],
      totalTicks: 11520,
    };
    const map = recordingTempoMap(ref, [
      at(0, 0),
      at(1, 2000, 0),
      at(1, 5000, 1),
      at(1, 8000, 1, 1),
    ]);
    expect(map).not.toBeNull();
    expect(tickToMs(map!, 3840)).toBeCloseTo(2000, 6);
    expect(tickToMs(map!, 7680)).toBeCloseTo(5000, 6);
    expect(tickToMs(map!, 11520)).toBeCloseTo(8000, 6);
  });

  it('ignores unknown bars and time going backwards', () => {
    const ref = quarters();
    expect(warpReference(ref, [])).toBe(ref);
    expect(warpReference(ref, [at(0, 0), at(7, 100)])).toBe(ref);
    const warped = warpReference(ref, [at(0, 0), at(1, 2000), at(2, 1500), at(2, 6000, 0, 1)]);
    expect(warped.bars[1].startMs).toBeCloseTo(2000, 6);
    // Bar 2's start was dropped: bar 1 runs to the end at one tempo (4000 ms for 2 bars).
    expect(warped.bars[2].startMs).toBeCloseTo(4000, 6);
  });
});
