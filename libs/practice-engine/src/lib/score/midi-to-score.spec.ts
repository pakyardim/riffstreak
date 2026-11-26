import * as alphaTab from '@coderline/alphatab';
import { Midi } from '@tonejs/midi';

import {
  buildMidi,
  buildRawMidi,
  exportAlphaTabMidi,
  gp7RoundTrip,
  loadTex,
  midiNoteTimes,
  type MidiNoteSpec,
  raw,
} from '../../test-fixtures/score-fixtures';
import { SongImportError } from './errors';
import { midiToScore } from './midi-to-score';
import { buildReference } from './reference';
import type * as SmfLayoutModule from './smf-layout';
import { readSmfLayout } from './smf-layout';
import { summarizeScore } from './summary';

vi.mock('./smf-layout', async (importOriginal) => {
  const actual = await importOriginal<typeof SmfLayoutModule>();
  return { ...actual, readSmfLayout: vi.fn(actual.readSmfLayout) };
});

/** All (ms, pitch) pairs of a reference, flattened chord by chord, sorted. */
function referenceNotes(score: alphaTab.model.Score, trackIndex: number) {
  const ref = buildReference(score, trackIndex);
  return ref.events
    .flatMap((e) => e.notes.map((n) => ({ ms: e.timeMs, midi: n.midi })))
    .sort((a, b) => a.ms - b.ms || a.midi - b.midi);
}

function sortedMidiNotes(bytes: Uint8Array, trackIndex: number) {
  return midiNoteTimes(bytes)
    [trackIndex].slice()
    .sort((a, b) => a.ms - b.ms || a.midi - b.midi);
}

function expectSameNotes(
  actual: Array<{ ms: number; midi: number }>,
  expected: Array<{ ms: number; midi: number }>,
  toleranceMs = 0.5
) {
  expect(actual.map((n) => n.midi)).toEqual(expected.map((n) => n.midi));
  actual.forEach((n, i) =>
    expect(Math.abs(n.ms - expected[i].ms)).toBeLessThanOrEqual(toleranceMs)
  );
}

function allBeats(score: alphaTab.model.Score, trackIndex: number): alphaTab.model.Beat[] {
  return score.tracks[trackIndex].staves[0].bars.flatMap((b) => b.voices[0].beats);
}

describe('midiToScore', () => {
  it('converts a simple guitar riff with exact onsets and pitches', () => {
    const notes: MidiNoteSpec[] = [
      { midi: 40, beat: 0, length: 1 },
      { midi: 43, beat: 1, length: 0.5 },
      { midi: 45, beat: 1.5, length: 0.5 },
      { midi: 47, beat: 2, length: 1 },
      { midi: 52, beat: 3, length: 0.25 },
      { midi: 50, beat: 3.25, length: 0.25 },
      { midi: 48, beat: 3.5, length: 0.5 },
      { midi: 45, beat: 4, length: 4 },
    ];
    const bytes = buildMidi({
      tempos: [{ beat: 0, bpm: 100 }],
      tracks: [{ name: 'Lead', channel: 0, program: 29, notes }],
    });
    const { score, warnings } = midiToScore(bytes, { title: 'riff' });
    expect(warnings).toEqual([]);
    expect(score.title).toBe('riff');
    expect(score.tempo).toBe(100);
    expect(score.masterBars).toHaveLength(2);
    const track = score.tracks[0];
    expect(track.name).toBe('Lead');
    expect(track.playbackInfo.program).toBe(29);
    expect(track.staves[0].tuning).toEqual([64, 59, 55, 50, 45, 40]);
    expectSameNotes(referenceNotes(score, 0), sortedMidiNotes(bytes, 0));

    const beats = allBeats(score, 0);
    const D = alphaTab.model.Duration;
    expect(beats.map((b) => b.duration)).toEqual([
      D.Quarter,
      D.Eighth,
      D.Eighth,
      D.Quarter,
      D.Sixteenth,
      D.Sixteenth,
      D.Eighth,
      D.Whole,
    ]);
    for (const beat of beats) {
      for (const note of beat.notes) {
        expect(note.string).toBeGreaterThanOrEqual(1);
        expect(note.string).toBeLessThanOrEqual(6);
        expect(note.fret).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('normalises other resolutions and quantises slightly-off onsets', () => {
    const bytes = buildMidi({
      ppq: 96,
      tracks: [
        {
          channel: 0,
          program: 27,
          notes: [
            { midi: 52, beat: 0.01, length: 0.9 },
            { midi: 55, beat: 0.99, length: 0.9 },
            { midi: 57, beat: 2.02, length: 0.9 },
            { midi: 59, beat: 3, length: 0.9 },
          ],
        },
      ],
    });
    const { score } = midiToScore(bytes);
    const ref = buildReference(score, 0);
    expect(ref.events.map((e) => e.tick)).toEqual([0, 960, 1920, 2880]);
  });

  it('quantises a slightly loose performance to the simplest grid', () => {
    // Sixteenth notes played up to ~1/80 of a beat early or late.
    const jitter = [0, 0.025, -0.02, 0.018, -0.025, 0.01, 0.022, -0.015];
    const bytes = buildMidi({
      tracks: [
        {
          channel: 0,
          program: 29,
          notes: jitter.map((j, i) => ({ midi: 52 + (i % 3), beat: i * 0.25 + j, length: 0.2 })),
        },
      ],
    });
    const { score } = midiToScore(bytes);
    const ref = buildReference(score, 0);
    expect(ref.events.map((e) => e.tick)).toEqual(jitter.map((_, i) => i * 240));
    expect(
      allBeats(score, 0)
        .slice(0, 8)
        .every((b) => !b.hasTuplet)
    ).toBe(true);
  });

  it('applies key signatures to the bars', () => {
    const bytes = buildMidi({
      keySignatures: [
        { beat: 0, key: 'G', scale: 'major' },
        { beat: 4, key: 'Bb', scale: 'minor' },
      ],
      tracks: [
        {
          channel: 0,
          program: 25,
          notes: [0, 4].map((beat) => ({ midi: 55, beat, length: 4 })),
        },
      ],
    });
    const { score } = midiToScore(bytes);
    const bars = score.tracks[0].staves[0].bars;
    expect(bars[0].keySignature).toBe(alphaTab.model.KeySignature.G);
    expect(bars[0].keySignatureType).toBe(alphaTab.model.KeySignatureType.Major);
    expect(bars[1].keySignature).toBe(alphaTab.model.KeySignature.Bb);
    expect(bars[1].keySignatureType).toBe(alphaTab.model.KeySignatureType.Minor);
  });

  it('detects triplets and writes 3:2 tuplets', () => {
    const third = 1 / 3;
    const notes: MidiNoteSpec[] = [
      // Beat 1: eighth-note triplet.
      { midi: 52, beat: 0, length: third },
      { midi: 55, beat: third, length: third },
      { midi: 57, beat: 2 * third, length: third },
      // Beat 2: two straight eighths.
      { midi: 59, beat: 1, length: 0.5 },
      { midi: 57, beat: 1.5, length: 0.5 },
      // Beat 3: sixteenth triplets (sextuplet).
      ...[0, 1, 2, 3, 4, 5].map((k) => ({ midi: 60 + k, beat: 2 + k / 6, length: 1 / 6 })),
      // Beat 4: quarter.
      { midi: 64, beat: 3, length: 1 },
    ];
    const bytes = buildMidi({
      ppq: 480,
      tracks: [{ channel: 0, program: 25, notes }],
    });
    const { score } = midiToScore(bytes);
    const ref = buildReference(score, 0);
    expect(ref.events.map((e) => e.tick)).toEqual([
      0, 320, 640, 960, 1440, 1920, 2080, 2240, 2400, 2560, 2720, 2880,
    ]);
    expectSameNotes(referenceNotes(score, 0), sortedMidiNotes(bytes, 0));

    const beats = allBeats(score, 0);
    const D = alphaTab.model.Duration;
    expect(
      beats.slice(0, 3).every((b) => b.tupletNumerator === 3 && b.tupletDenominator === 2)
    ).toBe(true);
    expect(beats.slice(0, 3).every((b) => b.duration === D.Eighth)).toBe(true);
    expect(beats[3].hasTuplet).toBe(false);
    expect(beats.slice(5, 11).every((b) => b.duration === D.Sixteenth && b.hasTuplet)).toBe(true);
    expect(beats[11].duration).toBe(D.Quarter);
  });

  it('ties notes across bar lines and turns long silences into rests', () => {
    const bytes = buildMidi({
      tracks: [
        {
          channel: 0,
          program: 30,
          notes: [
            { midi: 45, beat: 3, length: 2 }, // crosses the bar line
            { midi: 47, beat: 5, length: 0.5 },
            { midi: 48, beat: 9, length: 1 }, // after 3.5 beats of silence
          ],
        },
      ],
    });
    const { score } = midiToScore(bytes);
    const beats = allBeats(score, 0);
    const bar0 = score.tracks[0].staves[0].bars[0].voices[0].beats;
    const bar1 = score.tracks[0].staves[0].bars[1].voices[0].beats;
    // Bar 1: dotted half rest + quarter note (tied into bar 2).
    expect(bar0[0].isRest).toBe(true);
    expect(bar0[bar0.length - 1].notes[0].isTieOrigin).toBe(true);
    expect(bar1[0].notes[0].isTieDestination).toBe(true);
    expect(bar1[0].notes[0].fret).toBe(bar0[bar0.length - 1].notes[0].fret);
    expect(bar1[0].notes[0].string).toBe(bar0[bar0.length - 1].notes[0].string);
    expect(beats.some((b) => b.isRest && b.voice.bar.index === 1)).toBe(true);

    const ref = buildReference(score, 0);
    expect(ref.events.map((e) => e.tick)).toEqual([2880, 4800, 8640]);
    expect(ref.events[0].notes[0].midi).toBe(45);
  });

  it('applies tempo and time signature changes', () => {
    const bytes = buildMidi({
      tempos: [
        { beat: 0, bpm: 90 },
        { beat: 4, bpm: 140 },
        { beat: 6, bpm: 70 },
      ],
      timeSignatures: [
        { beat: 0, numerator: 4, denominator: 4 },
        { beat: 4, numerator: 3, denominator: 4 },
        { beat: 7, numerator: 6, denominator: 8 },
      ],
      tracks: [
        {
          channel: 0,
          program: 26,
          notes: [0, 1, 2, 3, 4, 5, 6, 7, 7.5, 8, 8.5, 9, 9.5].map((beat, i) => ({
            midi: 50 + (i % 5),
            beat,
            length: 0.5,
          })),
        },
      ],
    });
    const { score } = midiToScore(bytes);
    expect(
      score.masterBars.map((m) => [m.timeSignatureNumerator, m.timeSignatureDenominator])
    ).toEqual([
      [4, 4],
      [3, 4],
      [6, 8],
    ]);
    // The 70 bpm change in the middle of bar 2 is kept at its position.
    expect(score.masterBars[1].tempoAutomations.map((a) => a.value)).toEqual([140, 70]);
    expect(score.masterBars[1].tempoAutomations[1].ratioPosition).toBeCloseTo(2 / 3, 9);
    expectSameNotes(referenceNotes(score, 0), sortedMidiNotes(bytes, 0));
  });

  it('builds guitar, bass and drum tracks from a multi-track file', () => {
    const bytes = buildMidi({
      name: 'Band Song',
      tempos: [{ beat: 0, bpm: 128 }],
      tracks: [
        {
          name: 'Rhythm Guitar',
          channel: 0,
          program: 30,
          notes: [0, 1, 2, 3].flatMap((beat) => [
            { midi: 40, beat, length: 0.9 },
            { midi: 47, beat, length: 0.9 },
            { midi: 52, beat, length: 0.9 },
          ]),
        },
        {
          name: 'Bass',
          channel: 1,
          program: 33,
          notes: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((beat) => ({ midi: 28, beat, length: 0.4 })),
        },
        {
          name: 'Drums',
          channel: 9,
          notes: [
            { midi: 36, beat: 0, length: 0.1 },
            { midi: 42, beat: 0, length: 0.1 },
            { midi: 42, beat: 0.5, length: 0.1 },
            { midi: 38, beat: 1, length: 0.1 },
            { midi: 42, beat: 1, length: 0.1 },
            { midi: 42, beat: 1.5, length: 0.1 },
            { midi: 36, beat: 2, length: 0.1 },
            { midi: 42, beat: 2, length: 0.1 },
            { midi: 49, beat: 3, length: 0.1 },
          ],
        },
      ],
    });
    const { score, warnings } = midiToScore(bytes);
    expect(warnings).toEqual([]);
    expect(score.title).toBe('Band Song');
    expect(score.tracks.map((t) => t.name)).toEqual(['Rhythm Guitar', 'Bass', 'Drums']);

    const [guitar, bass, drums] = score.tracks;
    expect(guitar.staves[0].tuning).toHaveLength(6);
    expect(guitar.isPercussion).toBe(false);
    expect(bass.staves[0].tuning).toEqual([43, 38, 33, 28]);
    expect(bass.playbackInfo.program).toBe(33);
    expect(drums.isPercussion).toBe(true);
    expect(drums.staves[0].isPercussion).toBe(true);
    expect(drums.staves[0].showTablature).toBe(false);
    // Articulations are registered on the track like alphaTab's own importers do.
    expect(drums.percussionArticulations.map((a) => a.outputMidiNumber).sort()).toEqual([
      36, 38, 42, 49,
    ]);
    expect(drums.playbackInfo.primaryChannel).toBe(9);

    // Distinct channels for the melodic tracks, none on the drum channel.
    const melodicChannels = [guitar, bass].flatMap((t) => [
      t.playbackInfo.primaryChannel,
      t.playbackInfo.secondaryChannel,
    ]);
    expect(new Set(melodicChannels).size).toBe(4);
    expect(melodicChannels).not.toContain(9);

    expectSameNotes(referenceNotes(score, 0), sortedMidiNotes(bytes, 0));
    expectSameNotes(referenceNotes(score, 1), sortedMidiNotes(bytes, 1));
    expectSameNotes(referenceNotes(score, 2), sortedMidiNotes(bytes, 2));

    const drumRef = buildReference(score, 2);
    expect(drumRef.events.every((e) => e.isPercussive)).toBe(true);
    expect(drumRef.events[0].notes.map((n) => n.midi)).toEqual([36, 42]);

    // Power chord E5 on the low strings.
    const guitarRef = buildReference(score, 0);
    expect(guitarRef.events[0].notes.map((n) => [n.string, n.fret])).toEqual([
      [1, 0],
      [2, 2],
      [3, 2],
    ]);
  });

  it('produces a model that survives a Guitar Pro 7 round trip', () => {
    const third = 1 / 3;
    const bytes = buildMidi({
      tempos: [
        { beat: 0, bpm: 110 },
        { beat: 8, bpm: 95 },
      ],
      tracks: [
        {
          name: 'Gtr',
          channel: 0,
          program: 29,
          notes: [
            { midi: 40, beat: 0, length: 0.5 },
            { midi: 43, beat: 0.5, length: 0.5 },
            { midi: 45, beat: 1, length: third },
            { midi: 47, beat: 1 + third, length: third },
            { midi: 48, beat: 1 + 2 * third, length: third },
            { midi: 50, beat: 3, length: 3 },
            { midi: 52, beat: 8, length: 1 },
            { midi: 55, beat: 8, length: 1 },
          ],
        },
        {
          name: 'Kit',
          channel: 9,
          notes: [0, 1, 2, 3, 4, 5, 6, 7, 8].map((beat) => ({
            midi: beat % 2 === 0 ? 36 : 38,
            beat,
            length: 0.1,
          })),
        },
        {
          name: 'Keys',
          channel: 2,
          program: 4,
          notes: [
            { midi: 60, beat: 0, length: 4 },
            { midi: 64, beat: 0, length: 4 },
            { midi: 67, beat: 4, length: 4 },
          ],
        },
      ],
    });
    const { score } = midiToScore(bytes);
    const reloaded = gp7RoundTrip(score);
    expect(reloaded.tracks).toHaveLength(3);
    expect(reloaded.masterBars).toHaveLength(score.masterBars.length);
    for (let t = 0; t < 3; t++) {
      const a = buildReference(score, t);
      const b = buildReference(reloaded, t);
      expect(b.events.map((e) => [e.tick, e.notes.map((n) => n.midi)])).toEqual(
        a.events.map((e) => [e.tick, e.notes.map((n) => n.midi)])
      );
      expect(b.totalMs).toBeCloseTo(a.totalMs, 6);
    }
    expect(reloaded.tracks[1].isPercussion).toBe(true);
    expect(reloaded.tracks.map((t) => t.playbackInfo.program)).toEqual(
      score.tracks.map((t) => t.playbackInfo.program)
    );
  });

  it('keeps non-guitar instruments playable but not stringed', () => {
    const bytes = buildMidi({
      tracks: [
        {
          channel: 0,
          program: 0,
          notes: [
            { midi: 60, beat: 0, length: 1 },
            { midi: 64, beat: 0, length: 1 },
            { midi: 67, beat: 1, length: 1 },
          ],
        },
      ],
    });
    const { score } = midiToScore(bytes);
    const track = score.tracks[0];
    expect(track.name).toBe('Acoustic Grand Piano');
    expect(track.staves[0].isStringed).toBe(false);
    expect(track.staves[0].showTablature).toBe(false);
    expect(track.playbackInfo.program).toBe(0);
    expectSameNotes(referenceNotes(score, 0), sortedMidiNotes(bytes, 0));
  });

  it('guesses drop D for a riff on low D and a 5-string bass for low B', () => {
    const bytes = buildMidi({
      tracks: [
        {
          channel: 0,
          program: 30,
          notes: [38, 45, 50, 38, 41, 43].map((midi, i) => ({ midi, beat: i * 0.5, length: 0.5 })),
        },
        {
          channel: 1,
          program: 34,
          notes: [23, 28, 30, 23].map((midi, i) => ({ midi, beat: i, length: 1 })),
        },
      ],
    });
    const { score, warnings } = midiToScore(bytes);
    expect(score.tracks[0].staves[0].tuning).toEqual([64, 59, 55, 50, 45, 38]);
    expect(score.tracks[1].staves[0].tuning).toEqual([43, 38, 33, 28, 23]);
    expect(warnings.some((w) => w.includes('Drop D'))).toBe(true);
    expectSameNotes(referenceNotes(score, 0), sortedMidiNotes(bytes, 0));
    expectSameNotes(referenceNotes(score, 1), sortedMidiNotes(bytes, 1));
  });

  it('can skip percussion tracks', () => {
    const bytes = buildMidi({
      tracks: [
        { channel: 0, program: 27, notes: [{ midi: 52, beat: 0, length: 1 }] },
        { channel: 9, notes: [{ midi: 36, beat: 0, length: 0.1 }] },
      ],
    });
    const { score } = midiToScore(bytes, { includePercussion: false });
    expect(score.tracks).toHaveLength(1);
  });

  it('rejects files without notes and corrupt data', () => {
    const empty = buildMidi({ tracks: [{ channel: 0, program: 25, notes: [] }] });
    expect(() => midiToScore(empty)).toThrow(SongImportError);
    expect(() => midiToScore(empty)).toThrow(/no notes/);
    const corrupt = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1]);
    expect(() => midiToScore(corrupt)).toThrow(SongImportError);
  });
});

describe('midiToScore track layout', () => {
  /** Ticks + pitches of a reference, chord by chord. */
  function eventShape(score: alphaTab.model.Score, trackIndex: number) {
    return buildReference(score, trackIndex).events.map((e) => ({
      tick: e.tick,
      midi: e.notes.map((n) => n.midi),
    }));
  }

  it('keeps bent and vibrato notes on the effect channel in their track', () => {
    // alphaTab (like Guitar Pro and TuxGuitar) plays bend / vibrato beats on the track's
    // secondary channel, inside the same MTrk.
    const original = loadTex(
      '\\track "Lead" \\instrument 29 . 5.3.8 7.3{b (0 4)}.8 5.3.8 7.3.8 5.2.8 8.2.8 {v} 5.2.8 7.3{b (0 4)}.8 | 5.3.4 7.3.4 {v} 5.2.2'
    );
    const bytes = exportAlphaTabMidi(original);
    // The file really uses two channels for the part.
    expect(
      new Set(new Midi(bytes).tracks.filter((t) => t.notes.length).map((t) => t.channel))
    ).toEqual(new Set([0, 1]));

    const { score, warnings } = midiToScore(bytes);
    expect(score.tracks).toHaveLength(1);
    expect(warnings).toEqual([]);
    expect(score.tracks[0].playbackInfo.program).toBe(29);
    expect(eventShape(score, 0)).toEqual(eventShape(original, 0));
  });

  it('merges a program change in the middle of a track into one part', () => {
    const bytes = buildRawMidi({
      tracks: [
        [raw.tempo(120)],
        [
          raw.trackName('Guitar'),
          raw.program(0, 27),
          ...[0, 1, 2, 3].flatMap((b) => raw.note(0, 52 + b, b * 480, 400)),
          raw.program(0, 30, 1920),
          ...[4, 5, 6, 7].flatMap((b) => raw.note(0, 52 + b, b * 480, 400)),
        ],
      ],
    });
    const { score } = midiToScore(bytes);
    expect(score.tracks.map((t) => t.name)).toEqual(['Guitar']);
    expect(buildReference(score, 0).events).toHaveLength(8);
  });

  it('keeps two instruments of a format-0 file apart', () => {
    // Rhythm strums on every beat (channel 0), lead plays eighths (channel 1), same program.
    const bytes = buildRawMidi({
      format: 0,
      tracks: [
        [
          raw.tempo(120),
          raw.program(0, 29),
          raw.program(1, 29),
          ...[0, 1, 2, 3, 4, 5, 6, 7].flatMap((b) => [
            ...raw.note(0, 40, b * 480, 400),
            ...raw.note(0, 47, b * 480, 400),
          ]),
          ...Array.from({ length: 16 }, (_, i) => raw.note(1, 64 + (i % 5), i * 240, 200)).flat(),
        ],
      ],
    });
    const { score } = midiToScore(bytes);
    expect(score.tracks).toHaveLength(2);
    expect(buildReference(score, 0).events).toHaveLength(8);
    expect(buildReference(score, 1).events).toHaveLength(16);
  });

  it('merges a format-0 effect channel that only fills the gaps of its part', () => {
    const main = [0, 1, 2, 4, 5, 6].map((b) => raw.note(0, 64 + b, b * 480, 400)).flat();
    const bent = [3, 7].map((b) => raw.note(1, 69, b * 480, 400)).flat();
    const bytes = buildRawMidi({
      format: 0,
      tracks: [[raw.tempo(120), raw.program(0, 29), raw.program(1, 29), ...main, ...bent]],
    });
    const { score } = midiToScore(bytes);
    expect(score.tracks).toHaveLength(1);
    expect(buildReference(score, 0).events.map((e) => e.tick)).toEqual(
      [0, 1, 2, 3, 4, 5, 6, 7].map((b) => b * 960)
    );
  });

  it('keeps the name, volume and pan written before the program change', () => {
    // GM / GS order: name, bank select, volume, pan, then the program change.
    const part = (channel: number, name: string, volume: number, pan: number, program: number) => [
      raw.trackName(name),
      raw.cc(channel, 0, 0),
      raw.cc(channel, 32, 0),
      raw.cc(channel, 7, volume),
      raw.cc(channel, 10, pan),
      raw.program(channel, program),
      ...[0, 1, 2, 3].flatMap((b) => raw.note(channel, 52 + b, b * 480, 400)),
    ];
    const bytes = buildRawMidi({
      tracks: [
        part(0, 'Lead Guitar', 100, 0, 29),
        part(1, 'Rhythm Guitar', 64, 127, 29),
        part(2, 'Bass', 127, 64, 33),
      ],
    });
    const { score, warnings } = midiToScore(bytes, { title: 'cc-first' });
    expect(warnings).toEqual([]);
    expect(score.tracks.map((t) => t.name)).toEqual(['Lead Guitar', 'Rhythm Guitar', 'Bass']);
    expect(score.tracks.map((t) => t.playbackInfo.volume)).toEqual([13, 8, 16]);
    expect(score.tracks.map((t) => t.playbackInfo.balance)).toEqual([0, 16, 8]);
    expect(score.tracks.map((t) => t.playbackInfo.program)).toEqual([29, 29, 33]);
    // The first MTrk's name is a track name, not the song title.
    expect(score.title).toBe('cc-first');
  });
});

describe('midiToScore strums', () => {
  const E_MAJOR = [40, 47, 52, 56, 59, 64];

  /** One E major chord every half note, each string `spread` ticks (PPQ 960) after the last. */
  function strums(spread: number, order: number[] = E_MAJOR, bpm = 120) {
    const notes: MidiNoteSpec[] = [];
    for (let k = 0; k < 4; k++) {
      order.forEach((midi, i) =>
        notes.push({ midi, beat: k * 2 + (i * spread) / 960, length: 1.5 })
      );
    }
    return buildMidi({
      ppq: 960,
      tempos: [{ beat: 0, bpm }],
      tracks: [{ name: 'Gtr', channel: 0, program: 25, notes }],
    });
  }

  it.each([
    [8, 120],
    [12, 120],
    [20, 120],
    [40, 120],
    [12, 80],
  ])('turns a chord strummed %i ticks per string at %i bpm into one beat', (spread, bpm) => {
    const { score } = midiToScore(strums(spread, E_MAJOR, bpm));
    const ref = buildReference(score, 0);
    expect(ref.events.map((e) => e.tick)).toEqual([0, 1920, 3840, 5760]);
    for (const e of ref.events) expect(e.notes.map((n) => n.midi)).toEqual(E_MAJOR);
    // No 1/64 beats or ties are left over from the spread.
    const beats = allBeats(score, 0);
    expect(beats.every((b) => b.duration !== alphaTab.model.Duration.SixtyFourth)).toBe(true);
  });

  it('marks a strum as a brush in its direction', () => {
    const down = midiToScore(strums(40)).score;
    const downBeat = allBeats(down, 0)[0];
    expect(downBeat.brushType).toBe(alphaTab.model.BrushType.BrushDown);
    expect(downBeat.brushDuration).toBe(200);

    const up = midiToScore(strums(30, [...E_MAJOR].reverse())).score;
    expect(allBeats(up, 0)[0].brushType).toBe(alphaTab.model.BrushType.BrushUp);

    // A chord played together gets no brush.
    const together = midiToScore(strums(0)).score;
    expect(allBeats(together, 0)[0].brushType).toBe(alphaTab.model.BrushType.None);
  });

  it('keeps the notes of a fast run apart', () => {
    // 1/64 notes at 120 bpm (31 ms apart), each ending where the next starts.
    const notes = Array.from({ length: 16 }, (_, i) => ({
      midi: 52 + (i % 7),
      beat: i / 16,
      length: 1 / 16,
    }));
    const bytes = buildMidi({ ppq: 960, tracks: [{ channel: 0, program: 29, notes }] });
    const ref = buildReference(midiToScore(bytes).score, 0);
    expect(ref.events.map((e) => e.tick)).toEqual(notes.map((_, i) => i * 60));
  });
});

describe('midiToScore guitar tracks without a guitar program', () => {
  it('imports a riff without any program change as a guitar track', () => {
    // A riff exported from a DAW: no program change, so MIDI's default (piano).
    const riff = [
      [40, 47, 52],
      [40, 47, 52],
      [43, 50, 55],
      [45, 52, 57],
    ];
    const bytes = buildRawMidi({
      tracks: [
        [raw.tempo(100)],
        [
          ...riff.flatMap((chord, i) => chord.flatMap((m) => raw.note(0, m, i * 480, 400))),
          ...[59, 57, 55, 52].flatMap((m, i) => raw.note(0, m, 1920 + i * 480, 400)),
        ],
      ],
    });
    const { score, warnings } = midiToScore(bytes);
    const track = score.tracks[0];
    const staff = track.staves[0];
    expect(staff.tuning).toEqual([64, 59, 55, 50, 45, 40]);
    expect(staff.showTablature).toBe(true);
    expect(track.playbackInfo.program).toBe(25);
    expect(warnings.some((w) => /imported as a guitar track/.test(w))).toBe(true);
    const ref = buildReference(score, 0);
    expect(ref.events).toHaveLength(8);
    expect(ref.events.every((e) => e.notes.every((n) => n.string >= 1 && n.string <= 6))).toBe(
      true
    );
    expect(summarizeScore(score, 'midi').tracks[0].isGuitarLike).toBe(true);
  });

  it('imports a program-0 track named as a guitar as a guitar track', () => {
    const bytes = buildMidi({
      tracks: [
        {
          name: 'Electric Guitar',
          channel: 0,
          program: 0,
          notes: [52, 55, 57, 59].map((midi, i) => ({ midi, beat: i, length: 1 })),
        },
      ],
    });
    const { score } = midiToScore(bytes);
    expect(score.tracks[0].name).toBe('Electric Guitar');
    expect(score.tracks[0].staves[0].tuning).toHaveLength(6);
  });

  it('keeps a part that does not fit a guitar as a pitched track', () => {
    const bytes = buildRawMidi({
      tracks: [
        [
          // Left-hand notes below the guitar's low E.
          ...[36, 60, 31, 64].flatMap((m, i) => raw.note(0, m, i * 480, 400)),
        ],
      ],
    });
    const { score, warnings } = midiToScore(bytes);
    expect(score.tracks[0].staves[0].isStringed).toBe(false);
    expect(score.tracks[0].playbackInfo.program).toBe(0);
    expect(warnings.some((w) => /guitar track/.test(w))).toBe(false);
  });

  /** A guitar-range line (fits a standard guitar), optionally named / with a program change. */
  function guitarRangeLine(options: { name?: string; program?: number }): Uint8Array {
    return buildRawMidi({
      tracks: [
        [raw.tempo(100)],
        [
          ...(options.name ? [raw.trackName(options.name)] : []),
          ...(options.program !== undefined ? [raw.program(0, options.program)] : []),
          ...[60, 64, 67, 72].flatMap((m, i) => raw.note(0, m, i * 480, 400)),
        ],
      ],
    });
  }

  function importedAsGuitar(bytes: Uint8Array): boolean {
    const { score, warnings } = midiToScore(bytes);
    const promoted = score.tracks[0].staves[0].isStringed;
    expect(score.tracks[0].playbackInfo.program).toBe(promoted ? 25 : 0);
    expect(warnings.some((w) => /imported as a guitar track/.test(w))).toBe(promoted);
    return promoted;
  }

  it('keeps an explicit program-0 piano when the track layout cannot be replayed', () => {
    vi.mocked(readSmfLayout).mockReturnValueOnce(null);
    expect(importedAsGuitar(guitarRangeLine({ program: 0 }))).toBe(false);
    // The same file through the layout path agrees.
    expect(importedAsGuitar(guitarRangeLine({ program: 0 }))).toBe(false);
  });

  it('keeps a piano written by @tonejs/midi when the track layout cannot be replayed', () => {
    const bytes = buildMidi({
      tracks: [
        {
          channel: 0,
          program: 0,
          notes: [60, 64, 67].map((midi, i) => ({ midi, beat: i, length: 1 })),
        },
      ],
    });
    vi.mocked(readSmfLayout).mockReturnValueOnce(null);
    const { score } = midiToScore(bytes);
    expect(score.tracks[0].staves[0].isStringed).toBe(false);
    expect(score.tracks[0].playbackInfo.program).toBe(0);
  });

  it('still treats a track without program change as a guitar when the layout cannot be replayed', () => {
    vi.mocked(readSmfLayout).mockReturnValueOnce(null);
    expect(importedAsGuitar(guitarRangeLine({}))).toBe(true);
    vi.mocked(readSmfLayout).mockReturnValueOnce(null);
    expect(importedAsGuitar(guitarRangeLine({ name: 'Guitar', program: 0 }))).toBe(true);
  });

  it.each([
    'Melody',
    'Lead',
    'Lead Synth',
    'Synth',
    'Vocal',
    'Lead Voice',
    'Strings',
    'Flute',
    'Alto Sax',
    'Trumpet',
    'Organ',
    'Warm Pad',
  ])('does not turn a part named "%s" into a guitar', (name) => {
    expect(importedAsGuitar(guitarRangeLine({ name }))).toBe(false);
  });

  it('still turns a "Lead Guitar" part without program change into a guitar', () => {
    expect(importedAsGuitar(guitarRangeLine({ name: 'Lead Guitar' }))).toBe(true);
  });
});

describe('midiToScore on generated songs', () => {
  /** Small deterministic PRNG (mulberry32) so failures are reproducible. */
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('reproduces every onset of random quantised songs and stays a valid model', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const random = rng(seed);
      const signatures: Array<[number, number]> = [
        [4, 4],
        [3, 4],
        [6, 8],
        [7, 8],
        [5, 4],
        [2, 2],
      ];
      const [num, den] = signatures[Math.floor(random() * signatures.length)];
      const barBeats = (num * 4) / den;
      const bars = 2 + Math.floor(random() * 4);
      const notes: MidiNoteSpec[] = [];
      for (let bar = 0; bar < bars; bar++) {
        let pos = 0;
        while (pos < barBeats - 1e-9) {
          // Each quarter-note window is straight or triplet.
          const windowStart = Math.floor(pos + 1e-9);
          const windowEnd = Math.min(windowStart + 1, barBeats);
          const triplet = random() < 0.3 && windowEnd - windowStart === 1;
          const steps = triplet ? [1 / 3, 1 / 6] : [0.25, 0.5, 1];
          const step = steps[Math.floor(random() * steps.length)];
          while (pos < windowEnd - 1e-9) {
            if (random() < 0.8) {
              const chordSize = random() < 0.2 ? 3 : 1;
              const root = 40 + Math.floor(random() * 24);
              for (let c = 0; c < chordSize; c++) {
                notes.push({ midi: root + c * 5, beat: bar * barBeats + pos, length: step * 0.9 });
              }
            }
            pos += step;
          }
          pos = windowEnd;
        }
      }
      if (notes.length === 0) continue;
      const bytes = buildMidi({
        tempos: [
          { beat: 0, bpm: 60 + Math.floor(random() * 120) },
          { beat: barBeats, bpm: 60 + Math.floor(random() * 120) },
        ],
        timeSignatures: [{ beat: 0, numerator: num, denominator: den }],
        tracks: [{ channel: 0, program: 24 + Math.floor(random() * 8), notes }],
      });
      const { score } = midiToScore(bytes);
      const expected = sortedMidiNotes(bytes, 0);
      const actual = referenceNotes(score, 0);
      // Chord notes can only be dropped when they clash on a string; pitches otherwise match.
      expect(actual.length, `seed ${seed}`).toBe(expected.length);
      expectSameNotes(actual, expected, 1);

      const reloaded = gp7RoundTrip(score);
      expect(buildReference(reloaded, 0).events.length, `seed ${seed}`).toBe(
        buildReference(score, 0).events.length
      );
    }
  });
});
