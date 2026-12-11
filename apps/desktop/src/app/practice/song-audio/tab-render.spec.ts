import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { tabBars, toMonoInt16 } from './tab-render';

describe('toMonoInt16', () => {
  it('averages the channels and clips', () => {
    expect(Array.from(toMonoInt16(new Float32Array([1, 1, -1, 0, 2, 2, 0.5, 0.5])))).toEqual([
      32767, -16383, 32767, 16384,
    ]);
  });

  it('turns a broken render into silence', () => {
    expect(Array.from(toMonoInt16(new Float32Array([NaN, 0, Infinity, 1])))).toEqual([0, 0]);
  });
});

describe('tabBars', () => {
  it('lists the played bars with their occurrence and the tab’s timing', () => {
    // A two-bar song whose first bar is repeated: 0, 0, 1. 120 bpm, then 60 bpm from bar 2.
    const midi = new alphaTab.midi.MidiFile();
    midi.division = 960;
    const track = new alphaTab.midi.MidiTrack();
    track.events.push(new alphaTab.midi.TempoChangeEvent(0, 500_000));
    track.events.push(new alphaTab.midi.TempoChangeEvent(7680, 1_000_000));
    midi.tracks.push(track);
    const masterBar = (index: number) =>
      ({
        index,
        timeSignatureNumerator: 4,
        timeSignatureDenominator: 4,
      }) as alphaTab.model.MasterBar;
    const played = [
      { masterBar: masterBar(0), start: 0, end: 3840 },
      { masterBar: masterBar(0), start: 3840, end: 7680 },
      { masterBar: masterBar(1), start: 7680, end: 11520 },
    ];
    const lookup = { masterBars: played } as unknown as alphaTab.midi.MidiTickLookup;
    expect(tabBars(midi, lookup)).toEqual([
      {
        barIndex: 0,
        barOccurence: 0,
        startTick: 0,
        endTick: 3840,
        startMs: 0,
        endMs: 2000,
        numerator: 4,
        denominator: 4,
      },
      {
        barIndex: 0,
        barOccurence: 1,
        startTick: 3840,
        endTick: 7680,
        startMs: 2000,
        endMs: 4000,
        numerator: 4,
        denominator: 4,
      },
      {
        barIndex: 1,
        barOccurence: 0,
        startTick: 7680,
        endTick: 11520,
        startMs: 4000,
        endMs: 8000,
        numerator: 4,
        denominator: 4,
      },
    ]);
  });
});
