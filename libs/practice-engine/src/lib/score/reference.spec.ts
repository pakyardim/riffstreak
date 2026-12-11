import { Midi } from '@tonejs/midi';

import {
  exportAlphaTabMidi,
  gp7RoundTrip,
  loadTex,
  QUARTERS_TEX,
} from '../../test-fixtures/score-fixtures';
import {
  barRangeToTickRange,
  buildBeatLookup,
  buildReference,
  msToTick,
  sliceReference,
  tickRangeToBarRange,
  tickToMs,
  transposeReference,
} from './reference';

describe('buildReference', () => {
  it('spaces quarter notes 500 ms apart at 120 bpm', () => {
    const ref = buildReference(loadTex(QUARTERS_TEX), 0);
    expect(ref.events).toHaveLength(9);
    ref.events.forEach((e, i) => {
      expect(e.id).toBe(i);
      expect(e.tick).toBe(i * 960);
      expect(e.timeMs).toBeCloseTo(i * 500, 6);
      expect(e.notes).toHaveLength(1);
    });
    expect(ref.events[0].durationTicks).toBe(960);
    expect(ref.events[0].durationMs).toBeCloseTo(500, 6);
    expect(ref.events[8].durationTicks).toBe(3840);
    // alphaTex "0.6" = fret 0 on the low E string (model string 1).
    expect(ref.events[0].notes[0]).toMatchObject({ midi: 40, string: 1, fret: 0 });
    expect(ref.events[1].notes[0]).toMatchObject({ midi: 42, string: 1, fret: 2 });
    expect(ref.events[4].barIndex).toBe(1);
    expect(ref.events[4].playbackBarIndex).toBe(1);
    expect(ref.tuning).toEqual([40, 45, 50, 55, 59, 64]);
    expect(ref.totalTicks).toBe(3 * 3840);
    expect(ref.totalMs).toBeCloseTo(6000, 6);
    expect(ref.bars.map((b) => b.barNumber)).toEqual([1, 2, 3]);
    expect(ref.bars[1]).toMatchObject({
      index: 1,
      barIndex: 1,
      startTick: 3840,
      endTick: 7680,
      timeSignature: [4, 4],
      bpm: 120,
    });
    expect(ref.bars[1].startMs).toBeCloseTo(2000, 6);
  });

  it('applies tempo changes', () => {
    const ref = buildReference(
      loadTex(
        '\\tempo 120 . 0.6.4 0.6.4 0.6.4 0.6.4 | \\tempo 60 0.6.4 0.6.4 0.6.4 0.6.4 | 0.6.4 0.6.4 0.6.2'
      ),
      0
    );
    const times = ref.events.map((e) => e.timeMs);
    expect(times.slice(0, 5)).toEqual([0, 500, 1000, 1500, 2000].map((v) => expect.closeTo(v, 6)));
    expect(times[5]).toBeCloseTo(3000, 6);
    expect(times[8]).toBeCloseTo(6000, 6);
    expect(times[10]).toBeCloseTo(8000, 6);
    expect(ref.tempoMap.points).toEqual([
      { tick: 0, bpm: 120, ms: 0 },
      { tick: 3840, bpm: 60, ms: 2000 },
    ]);
    expect(ref.bars[1].bpm).toBe(60);
    expect(ref.events[4].durationMs).toBeCloseTo(1000, 6);
  });

  it('unrolls repeats in playback order', () => {
    const ref = buildReference(
      loadTex(
        '\\tempo 120 . \\ts 4 4 \\ro 0.6.4 2.6.4 3.6.4 5.6.4 | \\rc 2 7.6.4 8.6.4 r.2 | 0.1.1'
      ),
      0
    );
    expect(ref.bars.map((b) => b.barIndex)).toEqual([0, 1, 0, 1, 2]);
    expect(ref.bars.map((b) => b.index)).toEqual([0, 1, 2, 3, 4]);
    const pitches = ref.events.map((e) => e.notes[0].midi);
    expect(pitches).toEqual([40, 42, 43, 45, 47, 48, 40, 42, 43, 45, 47, 48, 64]);
    // Second pass of bar 1 starts at bar position 2 (7680 ticks = 4000 ms).
    expect(ref.events[6].tick).toBe(7680);
    expect(ref.events[6].timeMs).toBeCloseTo(4000, 6);
    expect(ref.events[6].barIndex).toBe(0);
    expect(ref.events[6].playbackBarIndex).toBe(2);
    // Same beat, two occurrences: same beatId, different ids.
    expect(ref.events[6].beatId).toBe(ref.events[0].beatId);
    expect(ref.events[6].id).not.toBe(ref.events[0].id);
    expect(ref.events[12].timeMs).toBeCloseTo(8000, 6);
    expect(ref.totalMs).toBeCloseTo(10000, 6);
  });

  it('follows alternate endings', () => {
    const ref = buildReference(
      loadTex('\\ts 4 4 . \\ro 0.6.1 | \\ae (1) 2.6.1 | \\ae 2 \\rc 2 3.6.1 | 5.6.1'),
      0
    );
    expect(ref.bars.map((b) => b.barIndex)).toEqual([0, 1, 0, 2, 3]);
    expect(ref.events.map((e) => e.notes[0].fret)).toEqual([0, 2, 0, 3, 5]);
  });

  it('excludes tie destinations', () => {
    const ref = buildReference(loadTex('\\tempo 120 . 3.3.2 -.3.2 | 3.3.4 3.3{-}.4 5.3.2'), 0);
    expect(ref.events.map((e) => e.tick)).toEqual([0, 3840, 3840 + 1920]);
    expect(ref.events.map((e) => e.notes[0].fret)).toEqual([3, 3, 5]);
    // A tied note still lasts its own written duration.
    expect(ref.events[0].durationTicks).toBe(1920);
  });

  it('keeps fresh notes of a beat that also contains tied notes', () => {
    const ref = buildReference(loadTex('(3.3 5.2).2 (3.3{-} 7.2).2'), 0);
    expect(ref.events).toHaveLength(2);
    expect(ref.events[1].notes).toHaveLength(1);
    expect(ref.events[1].notes[0].fret).toBe(7);
  });

  it('merges chords and simultaneous voices into one event', () => {
    const chordRef = buildReference(loadTex('(0.1 2.2 2.3).4 r.4 (0.6 2.5).2'), 0);
    expect(chordRef.events).toHaveLength(2);
    // G string fret 2, B string fret 2, open high E: A3 C#4 E4.
    expect(chordRef.events[0].notes.map((n) => n.midi)).toEqual([57, 61, 64]);
    expect(chordRef.events[1].notes.map((n) => n.string)).toEqual([1, 2]);

    const voicesRef = buildReference(
      loadTex('\\ts 4 4 . \\voice 3.3.2 3.3.2 \\voice 0.6.4 0.6.4 0.6.4 0.6.4'),
      0
    );
    expect(voicesRef.events.map((e) => e.tick)).toEqual([0, 960, 1920, 2880]);
    expect(voicesRef.events[0].notes.map((n) => n.midi)).toEqual([40, 58]);
    expect(voicesRef.events[1].notes.map((n) => n.midi)).toEqual([40]);
    expect(voicesRef.events[0].durationTicks).toBe(1920);
  });

  it('flags dead, ghost and harmonic notes', () => {
    const ref = buildReference(loadTex('x.3.4 5.3{x}.4 5.3{g}.4 12.3{nh}.4'), 0);
    expect(ref.events[0].notes[0].isDead).toBe(true);
    expect(ref.events[0].isPercussive).toBe(true);
    expect(ref.events[1].notes[0].isDead).toBe(true);
    expect(ref.events[2].notes[0].isGhost).toBe(true);
    expect(ref.events[2].notes[0].isDead).toBe(false);
    expect(ref.events[2].isPercussive).toBe(false);
    expect(ref.events[3].notes[0].isHarmonic).toBe(true);
    // Natural harmonic on the 12th fret of the G string sounds G4.
    expect(ref.events[3].notes[0].midi).toBe(67);
  });

  it('flags hammer-on / pull-off and legato slide destinations', () => {
    const ref = buildReference(
      loadTex('5.3{h}.4 7.3{h}.4 5.3.4 r.4 | 5.3{sl}.4 7.3.4 5.3{ss}.4 7.3.4'),
      0
    );
    const legato = ref.events.map((e) => e.isLegato);
    expect(legato).toEqual([false, true, true, false, true, false, false]);
    expect(ref.events[1].notes[0].isLegatoDestination).toBe(true);
    // Shift slide destination is picked again.
    expect(ref.events[6].notes[0].isLegatoDestination).toBe(false);
  });

  it('only includes the requested track', () => {
    const score = loadTex(
      '\\track "Piano" \\instrument 0 . c4.2 d4.2 \\track "Guitar" \\instrument 29 . 0.6.4 0.6.4 0.6.4 0.6.4'
    );
    const piano = buildReference(score, 0);
    const guitar = buildReference(score, 1);
    expect(piano.events.map((e) => e.notes[0].midi)).toEqual([60, 62]);
    expect(piano.events[0].notes[0]).toMatchObject({ string: 0, fret: 0 });
    expect(piano.tuning).toEqual([]);
    expect(guitar.events).toHaveLength(4);
    expect(guitar.trackIndex).toBe(1);
    expect(() => buildReference(score, 5)).toThrow(RangeError);
    expect(() => buildReference(score, 0, 3)).toThrow(RangeError);
  });

  it('uses the playback start of grace notes', () => {
    const ref = buildReference(loadTex('5.3.4 3.3{gr}.16 5.3.4 5.3.4 5.3.4'), 0);
    expect(ref.events).toHaveLength(5);
    // The on-beat grace note steals time from the previous beat.
    expect(ref.events[1].tick).toBeLessThan(960);
    expect(ref.events[2].tick).toBe(960);
  });

  it('plays simile bars with the triplet feel of the bar they repeat', () => {
    const feels: Array<[string, string]> = [
      ['triplet-8th', '8'],
      ['dotted-8th', '8'],
      ['scottish-8th', '8'],
      ['triplet-16th', '16'],
      ['dotted-16th', '16'],
      ['scottish-16th', '16'],
    ];
    for (const [feel, value] of feels) {
      const count = value === '8' ? 8 : 16;
      const frets = [0, 2, 3, 5];
      const bar = Array.from({ length: count }, (_, i) => `${frets[i % 4]}.6.${value}`).join(' ');
      const score = loadTex(`\\tf ${feel} . ${bar} | \\simile simple r.1 | ${bar}`);
      const ref = buildReference(score, 0);
      const midiTicks = new Midi(exportAlphaTabMidi(score)).tracks
        .flatMap((t) => t.notes.map((n) => n.ticks))
        .sort((a, b) => a - b);
      expect(
        ref.events.map((e) => e.tick),
        feel
      ).toEqual(midiTicks);
      // The simile bar (playback bar 1) replays bar 0 exactly, swing included.
      const bar0 = ref.events.filter((e) => e.playbackBarIndex === 0);
      const simile = ref.events.filter((e) => e.playbackBarIndex === 1);
      expect(
        simile.map((e) => [e.tick - 3840, e.durationTicks]),
        feel
      ).toEqual(bar0.map((e) => [e.tick, e.durationTicks]));
    }
  });

  it('survives a Guitar Pro 7 round trip unchanged', () => {
    const score = loadTex(
      '\\tempo 100 . \\ro 0.6.8 2.6.8 3.6{h}.8 5.6.8 (0.1 0.2).2 | \\rc 2 x.4 7.3.4 7.3{-}.2'
    );
    const before = buildReference(score, 0);
    const after = buildReference(gp7RoundTrip(score), 0);
    const strip = (r: typeof before) =>
      r.events.map((e) => ({ tick: e.tick, ms: e.timeMs, notes: e.notes, legato: e.isLegato }));
    expect(strip(after)).toEqual(strip(before));
    expect(after.totalTicks).toBe(before.totalTicks);
  });
});

describe('transposeReference', () => {
  it('moves pitched notes and keeps strings, frets, dead notes and timing', () => {
    // Low E open, then a dead note on the low E string.
    const ref = buildReference(loadTex('0.6.4 x.6.4 2.6.2'), 0);
    const shifted = transposeReference(ref, 4);
    expect(shifted.events[0].notes[0]).toMatchObject({ midi: 44, string: 1, fret: 0 });
    expect(shifted.events[1].notes[0]).toEqual(ref.events[1].notes[0]);
    expect(shifted.events[2].notes[0]).toMatchObject({ midi: 46, fret: 2 });
    expect(shifted.events.map((e) => e.timeMs)).toEqual(ref.events.map((e) => e.timeMs));
    expect(ref.events[0].notes[0].midi).toBe(40);
    expect(transposeReference(ref, 0)).toBe(ref);
  });
});

describe('tempo map helpers', () => {
  it('converts ticks and ms both ways across tempo changes', () => {
    const ref = buildReference(
      loadTex('\\tempo 120 . 0.6.1 | \\tempo 60 0.6.1 | \\tempo 240 0.6.1'),
      0
    );
    const map = ref.tempoMap;
    expect(tickToMs(map, 0)).toBe(0);
    expect(tickToMs(map, 3840)).toBeCloseTo(2000, 6);
    expect(tickToMs(map, 3840 + 960)).toBeCloseTo(3000, 6);
    expect(tickToMs(map, 7680)).toBeCloseTo(6000, 6);
    expect(tickToMs(map, 7680 + 960)).toBeCloseTo(6250, 6);
    for (const tick of [0, 100, 3840, 5000, 7680, 9000, 20000]) {
      expect(msToTick(map, tickToMs(map, tick))).toBeCloseTo(tick, 6);
    }
    // Before the start: extrapolates with the first tempo.
    expect(tickToMs(map, -960)).toBeCloseTo(-500, 6);
  });
});

describe('ranges', () => {
  const repeatTex =
    '\\tempo 120 . \\ts 4 4 \\ro 0.6.4 2.6.4 3.6.4 5.6.4 | \\rc 2 7.6.4 8.6.4 r.2 | 0.1.1 | 2.1.1';

  it('slices events by tick range', () => {
    const ref = buildReference(loadTex(QUARTERS_TEX), 0);
    expect(sliceReference(ref, null)).toHaveLength(9);
    expect(sliceReference(ref, null)).not.toBe(ref.events);
    const slice = sliceReference(ref, { startTick: 960, endTick: 3840 });
    expect(slice.map((e) => e.tick)).toEqual([960, 1920, 2880]);
  });

  it('maps score bars to the shortest playback window', () => {
    const ref = buildReference(loadTex(repeatTex), 0);
    // playback bars: 0 1 0 1 2 3
    expect(barRangeToTickRange(ref, 0, 1)).toEqual({ startTick: 0, endTick: 7680 });
    expect(barRangeToTickRange(ref, 1, 0)).toEqual({ startTick: 0, endTick: 7680 });
    // B..C across the repeat: the second pass of B, then C (not B A B C).
    expect(barRangeToTickRange(ref, 1, 2)).toEqual({ startTick: 11520, endTick: 19200 });
    expect(barRangeToTickRange(ref, 0, 2)).toEqual({ startTick: 7680, endTick: 19200 });
    expect(barRangeToTickRange(ref, 3, 3)).toEqual({ startTick: 19200, endTick: 23040 });
    expect(barRangeToTickRange(ref, 1, 1)).toEqual({ startTick: 3840, endTick: 7680 });
  });

  it('maps tick ranges back to score bars', () => {
    const ref = buildReference(loadTex(repeatTex), 0);
    expect(tickRangeToBarRange(ref, { startTick: 0, endTick: 7680 })).toEqual([0, 1]);
    expect(tickRangeToBarRange(ref, { startTick: 15360, endTick: 23040 })).toEqual([2, 3]);
    expect(tickRangeToBarRange(ref, { startTick: 3840, endTick: 11520 })).toEqual([0, 1]);
    expect(tickRangeToBarRange(ref, { startTick: 100000, endTick: 200000 })).toEqual([3, 3]);
    expect(tickRangeToBarRange(ref, { startTick: 4000, endTick: 4000 })).toEqual([1, 1]);
  });

  it('does not widen a selection that crosses a repeat', () => {
    const ref = buildReference(loadTex(repeatTex), 0);
    // A selection from the first B to C plays B A B C; it still means bars B..C.
    expect(tickRangeToBarRange(ref, { startTick: 3840, endTick: 19200 - 50 })).toEqual([1, 2]);
    // Round trips are stable instead of growing to the whole repeated section.
    let range = barRangeToTickRange(ref, 1, 2);
    for (let i = 0; i < 3; i++) {
      const [first, last] = tickRangeToBarRange(ref, range);
      expect([first, last]).toEqual([1, 2]);
      range = barRangeToTickRange(ref, first, last);
    }
    const events = sliceReference(ref, range);
    expect(new Set(events.map((e) => e.barIndex))).toEqual(new Set([1, 2]));
  });

  it('keeps a selection across alternate endings stable', () => {
    // playback bars: 0 1 0 2 3 4
    const ref = buildReference(
      loadTex('\\ts 4 4 . \\ro 0.6.1 | \\ae (1) 2.6.1 | \\ae 2 \\rc 2 3.6.1 | 5.6.1 | 7.6.1'),
      0
    );
    expect(ref.bars.map((b) => b.barIndex)).toEqual([0, 1, 0, 2, 3, 4]);
    // alphaTab's selection of the first ending through the second one.
    const selection = { startTick: 3840, endTick: 15360 };
    expect(tickRangeToBarRange(ref, selection)).toEqual([1, 2]);
    expect(barRangeToTickRange(ref, 1, 2)).toEqual(selection);
    // Bars 2..3 (second ending + next bar) play contiguously.
    expect(barRangeToTickRange(ref, 2, 3)).toEqual({ startTick: 11520, endTick: 19200 });
    expect(tickRangeToBarRange(ref, { startTick: 11520, endTick: 19200 })).toEqual([2, 3]);
  });
});

describe('buildBeatLookup', () => {
  it('indexes every beat by id', () => {
    const score = loadTex(QUARTERS_TEX);
    const lookup = buildBeatLookup(score);
    const ref = buildReference(score, 0);
    expect(lookup.size).toBe(9);
    for (const e of ref.events) {
      expect(lookup.get(e.beatId)?.id).toBe(e.beatId);
    }
  });
});
