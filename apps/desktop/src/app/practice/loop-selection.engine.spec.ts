/**
 * Loop sections on songs with repeats, using the engine's real reference timeline.
 */
import * as alphaTab from '@coderline/alphatab';
import {
  barRangeToTickRange,
  buildReference,
  sliceReference,
  tickRangeToBarRange,
} from '@riffstreak/practice-engine';
import { describe, expect, it } from 'vitest';
import {
  isEchoOfAppliedRange,
  resolveLoopRange,
  sameTickRange,
  toAlphaTabPlaybackRange,
} from './practice-utils';
import type { LoopSelection } from './practice-utils';
import type { TickRange } from '@riffstreak/practice-engine';

function loadTex(tex: string): alphaTab.model.Score {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, new alphaTab.Settings());
  return importer.readScore();
}

const BAR = 3840;
// |: A | B :| C | D  ->  played A B A B C D.
const score = loadTex(
  '\\ro 0.6.4 0.6 0.6 0.6 | \\rc 2 2.6.4 2.6 2.6 2.6 | 3.6.4 3.6 3.6 3.6 | 5.6.4 5.6 5.6 5.6'
);
const ref = buildReference(score, 0);
const barsToRange = (a: number, b: number): TickRange => barRangeToTickRange(ref, a, b);

/** What the song page does when alphaTab reports a drag selection. */
function selectionFrom(r: TickRange): LoopSelection {
  const bars = tickRangeToBarRange(ref, r);
  return { range: r, bars: [bars[0], bars[1]] };
}

describe('drag selection across a repeat', () => {
  it('the reference unrolls the repeat', () => {
    expect(ref.bars.map((b) => b.barIndex)).toEqual([0, 1, 0, 1, 2, 3]);
  });

  // alphaTab's selection from B to C: first B's start .. end of C - 50.
  const alphaTabSelection: TickRange = { startTick: BAR, endTick: 5 * BAR - 50 };

  it('practises the selection exactly as alphaTab made it', () => {
    const selection = selectionFrom(alphaTabSelection);
    const range = resolveLoopRange(selection.bars, selection, barsToRange);
    expect(range).toEqual(alphaTabSelection);
    // It never starts on bar A (the old bars -> ticks round trip moved it there).
    expect(sliceReference(ref, range)[0].barIndex).toBe(1);
  });

  it('is not written back into alphaTab (the user selection stays as it is)', () => {
    const selection = selectionFrom(alphaTabSelection);
    const range = resolveLoopRange(selection.bars, selection, barsToRange);
    // useAlphaTabPlayback only writes when alphaTab's current range differs from this.
    expect(sameTickRange(alphaTabSelection, toAlphaTabPlaybackRange(range))).toBe(true);
  });

  it('uses the bar mapping again once bars are typed in or picked from a suggestion', () => {
    const selection = selectionFrom(alphaTabSelection);
    const typed: [number, number] = [2, 3];
    expect(resolveLoopRange(typed, selection, barsToRange)).toEqual(barsToRange(2, 3));
    expect(resolveLoopRange(typed, null, barsToRange)).toEqual(barsToRange(2, 3));
    expect(resolveLoopRange(null, selection, barsToRange)).toBeNull();
  });

  it('recognises alphaTab echoing a range the page applied', () => {
    const applied = barsToRange(2, 3);
    expect(isEchoOfAppliedRange(toAlphaTabPlaybackRange(applied)!, applied)).toBe(true);
    expect(isEchoOfAppliedRange(alphaTabSelection, applied)).toBe(false);
    expect(isEchoOfAppliedRange(alphaTabSelection, null)).toBe(false);
  });
});
