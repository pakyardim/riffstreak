import { buildMidi, buildRawMidi, loadTex, raw } from '../../test-fixtures/score-fixtures';
import { midiToScore } from './midi-to-score';
import { summarizeScore } from './summary';

describe('summarizeScore', () => {
  it('summarises a multi-track MIDI song and suggests the guitar', () => {
    const bytes = buildMidi({
      name: 'Summary Song',
      tempos: [{ beat: 0, bpm: 150 }],
      timeSignatures: [{ beat: 0, numerator: 3, denominator: 4 }],
      tracks: [
        {
          name: 'Drums',
          channel: 9,
          notes: [0, 1, 2, 3, 4, 5].map((beat) => ({ midi: 36, beat, length: 0.1 })),
        },
        {
          name: 'Bass',
          channel: 1,
          program: 33,
          notes: [0, 1, 2].map((beat) => ({ midi: 28, beat, length: 1 })),
        },
        {
          name: 'Lead',
          channel: 0,
          program: 29,
          notes: [0, 1, 2, 3, 4, 5].map((beat) => ({ midi: 52 + beat, beat, length: 1 })),
        },
      ],
    });
    const { score } = midiToScore(bytes);
    const summary = summarizeScore(score, 'midi');
    expect(summary.title).toBe('Summary Song');
    expect(summary.format).toBe('midi');
    expect(summary.barCount).toBe(2);
    expect(summary.initialTempo).toBe(150);
    expect(summary.timeSignature).toEqual([3, 4]);
    // 2 bars of 3/4 at 150 bpm = 6 beats * 400 ms.
    expect(summary.durationMs).toBeCloseTo(2400, 6);
    expect(summary.suggestedTrackIndex).toBe(2);

    const [drums, bass, lead] = summary.tracks;
    expect(drums).toMatchObject({
      index: 0,
      name: 'Drums',
      isPercussion: true,
      stringCount: 0,
      tuning: [],
      isGuitarLike: false,
      noteCount: 6,
    });
    expect(bass).toMatchObject({
      name: 'Bass',
      isPercussion: false,
      stringCount: 4,
      tuning: [28, 33, 38, 43],
      isGuitarLike: false,
      noteCount: 3,
    });
    expect(lead).toMatchObject({
      name: 'Lead',
      stringCount: 6,
      tuning: [40, 45, 50, 55, 59, 64],
      capo: 0,
      isGuitarLike: true,
      noteCount: 6,
    });
  });

  it('counts attacked notes only and unrolls repeats for the duration', () => {
    const score = loadTex(
      "\\title 'Tex' \\artist 'Someone' \\tempo 120 . \\ro (0.6 2.5).2 3.3.2 | \\rc 2 3.3.2 -.3.2"
    );
    const summary = summarizeScore(score, 'guitar-pro');
    expect(summary.title).toBe('Tex');
    expect(summary.artist).toBe('Someone');
    expect(summary.barCount).toBe(2);
    // Repeated twice: 4 bars of 4/4 at 120 bpm.
    expect(summary.durationMs).toBeCloseTo(8000, 6);
    // (0.6 2.5) = 2 notes, 3.3, 3.3 (the tied one is not counted).
    expect(summary.tracks[0].noteCount).toBe(4);
    expect(summary.suggestedTrackIndex).toBe(0);
  });

  it('suggests any stringed track before tracks without strings', () => {
    const score = loadTex(
      '\\track "Piano" \\instrument 0 . c4.8 d4.8 e4.8 f4.8 g4.8 a4.8 b4.8 c5.8 \\track "Bass" \\instrument 33 \\tuning e2 a1 d1 g1 . 0.4.2 3.4.2'
    );
    const summary = summarizeScore(score, 'guitar-pro');
    expect(summary.tracks[0].stringCount).toBe(0);
    expect(summary.tracks[1].stringCount).toBe(4);
    expect(summary.tracks[1].isGuitarLike).toBe(false);
    expect(summary.suggestedTrackIndex).toBe(1);
  });

  it('suggests a stringed track when no track has notes', () => {
    const score = loadTex(
      '\\track "Piano" \\instrument 0 . r.1 \\track "Guitar" \\instrument 29 . r.1'
    );
    const summary = summarizeScore(score, 'guitar-pro');
    expect(summary.tracks.map((t) => t.noteCount)).toEqual([0, 0]);
    expect(summary.suggestedTrackIndex).toBe(1);
  });

  it('suggests a MIDI guitar riff that has no program change over a piano listed first', () => {
    const bytes = buildRawMidi({
      tracks: [
        [raw.tempo(120)],
        [
          raw.trackName('Piano'),
          raw.program(0, 0),
          ...[36, 48, 60, 72, 84, 36, 48, 60].flatMap((m, i) => raw.note(0, m, i * 240, 200)),
        ],
        [...[40, 43, 45, 47].flatMap((m, i) => raw.note(1, m, i * 480, 400))],
      ],
    });
    const { score } = midiToScore(bytes);
    const summary = summarizeScore(score, 'midi');
    expect(summary.tracks[0].stringCount).toBe(0);
    expect(summary.tracks[1].isGuitarLike).toBe(true);
    expect(summary.suggestedTrackIndex).toBe(1);
  });

  it('prefers a guitar over a piano listed first', () => {
    const score = loadTex(
      '\\track "Piano" \\instrument 0 . c4.4 d4.4 e4.4 f4.4 \\track "Guitar" \\instrument 29 . 0.6.4 0.6.4 0.6.4 0.6.4'
    );
    const summary = summarizeScore(score, 'guitar-pro');
    expect(summary.tracks[0].isGuitarLike).toBe(false);
    expect(summary.tracks[0].stringCount).toBe(0);
    expect(summary.tracks[1].isGuitarLike).toBe(true);
    expect(summary.suggestedTrackIndex).toBe(1);
  });
});
