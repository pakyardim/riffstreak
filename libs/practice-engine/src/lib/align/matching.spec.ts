import {
  DEFAULT_MATCH_OPTIONS,
  type DetectedOnset,
  type MatchOptions,
  type NoteResult,
} from '../types';
import { checkPitch, computeLiveStats, gradeTiming } from './matching';
import { makeOnset, makeReference } from '../../test-fixtures/align-fixtures';
import {
  analyzedChord,
  analyzedNote,
  CHORDS,
  type ChordName,
} from '../../test-fixtures/align-dsp-fixtures';

const opts: MatchOptions = { ...DEFAULT_MATCH_OPTIONS };

function eventOf(midi: number[], extra: { dead?: boolean; harmonic?: boolean } = {}) {
  return makeReference({ events: [{ beat: 0, midi, ...extra }] }).events[0];
}

describe('checkPitch', () => {
  it('accepts the right single note via salience and estimate', () => {
    const r = checkPitch(eventOf([40]), makeOnset([40]), opts);
    expect(r).toEqual({ matched: 1, total: 1, playedMidi: [40], verdict: 'hit', ratio: 1 });
  });

  it('rejects a wrong single note and reports what was heard', () => {
    const r = checkPitch(eventOf([40]), makeOnset([45]), opts);
    expect(r.verdict).toBe('wrong-pitch');
    expect(r.matched).toBe(0);
    expect(r.playedMidi).toEqual([45]);
  });

  it('does not accept a semitone neighbour of the played note', () => {
    expect(checkPitch(eventOf([41]), makeOnset([40]), opts).verdict).toBe('wrong-pitch');
  });

  it('does not accept the octave above from harmonic leakage alone', () => {
    // E2 played: salience at E3 is only leakage (0.22 < 0.3) and the estimate says E2.
    expect(checkPitch(eventOf([52]), makeOnset([40]), opts).verdict).toBe('wrong-pitch');
  });

  it('accepts an octave error of the estimate when the expected pitch has salience', () => {
    const onset = makeOnset([52], { pitchMidi: 40 }); // estimator jumped an octave down
    const r = checkPitch(eventOf([52]), onset, opts);
    expect(r.verdict).toBe('hit');
    expect(r.playedMidi).toEqual([52]);
  });

  it('accepts a slightly out-of-tune estimate within tolerance when salience is absent', () => {
    const onset = makeOnset([], { pitchMidi: 40.4 });
    expect(checkPitch(eventOf([40]), onset, opts).verdict).toBe('hit');
    expect(checkPitch(eventOf([40]), makeOnset([], { pitchMidi: 40.7 }), opts).verdict).toBe(
      'wrong-pitch'
    );
  });

  it('grades chords by chordMinRatio', () => {
    const chord = eventOf([40, 47, 52]);
    expect(checkPitch(chord, makeOnset([40, 47, 52]), opts)).toMatchObject({
      matched: 3,
      total: 3,
      verdict: 'hit',
    });
    expect(checkPitch(chord, makeOnset([40, 47]), opts)).toMatchObject({
      matched: 2,
      verdict: 'hit', // 2/3 >= 0.6
    });
    const partial = checkPitch(chord, makeOnset([40, 46]), opts);
    expect(partial.verdict).toBe('partial-chord');
    expect(partial.matched).toBe(1);
    expect(checkPitch(chord, makeOnset([42, 49], { pitchMidi: 42 }), opts).verdict).toBe(
      'wrong-pitch'
    );
  });

  it('treats a double stop with one note as partial', () => {
    const r = checkPitch(eventOf([45, 52]), makeOnset([45], { pitchMidi: 45 }), opts);
    expect(r.verdict).toBe('partial-chord');
  });

  it('always hits dead/percussive events and with ignorePitch', () => {
    expect(checkPitch(eventOf([40], { dead: true }), makeOnset([]), opts).verdict).toBe('hit');
    expect(
      checkPitch(eventOf([40]), makeOnset([47]), { ...opts, ignorePitch: true })
    ).toMatchObject({ verdict: 'hit', matched: 1, total: 1 });
  });

  it('accepts octave-displaced harmonics', () => {
    const r = checkPitch(eventOf([76], { harmonic: true }), makeOnset([64]), opts);
    expect(r.verdict).toBe('hit');
  });

  it('handles salience vectors that are empty or too short', () => {
    const onset = { ...makeOnset([40]), salience: [] };
    expect(checkPitch(eventOf([40]), onset, opts).verdict).toBe('hit'); // estimate only
    expect(checkPitch(eventOf([45]), onset, opts).verdict).toBe('wrong-pitch');
  });

  it('does not let dead notes of a mixed beat inflate the match', () => {
    // [x, x, G3]: only the fretted note is checked; the mutes just need the onset.
    const beat = makeReference({ events: [{ beat: 0, midi: [40, 45, 55] }] }).events[0];
    beat.notes[0].isDead = true;
    beat.notes[1].isDead = true;
    expect(checkPitch(beat, makeOnset([61]), opts)).toMatchObject({
      verdict: 'wrong-pitch',
      matched: 0,
      total: 1,
    });
    expect(checkPitch(beat, makeOnset([55]), opts)).toMatchObject({
      verdict: 'hit',
      matched: 1,
      total: 1,
    });
  });
});

/**
 * Pitch checks on what the app really gets: Karplus-Strong notes and strummed chords (clean and
 * distorted) analysed by the real StreamAnalyzer. Its harmonic salience has strong leakage (a
 * played note makes its octaves, fifths and sub-harmonics 0.5–0.9 salient), so these cases are
 * the ones an over-permissive check gets wrong.
 */
describe('checkPitch on real analyzer output', () => {
  const verdictOf = (midi: number[], onset: DetectedOnset): string =>
    checkPitch(eventOf(midi), onset, opts).verdict;
  const SINGLE_NOTES = [40, 43, 45, 47, 50, 52, 55, 57, 59, 62, 64, 67, 69, 72];
  const WRONG_BY = [-12, -7, -5, -2, -1, 1, 2, 5, 7, 12];

  for (const drive of [0, 8]) {
    it(`accepts right single notes and rejects notes ±1, ±2, ±5, ±7, ±12 away (drive ${drive})`, () => {
      const errors: string[] = [];
      for (const midi of SINGLE_NOTES) {
        const onset = analyzedNote(midi, { drive });
        if (verdictOf([midi], onset) !== 'hit') errors.push(`played ${midi}: not a hit`);
        for (const d of WRONG_BY) {
          const v = verdictOf([midi + d], onset);
          if (v !== 'wrong-pitch') errors.push(`played ${midi}, expected ${midi + d}: ${v}`);
        }
      }
      expect(errors).toEqual([]);
    });

    it(`decides single notes from the salience alone when there is no estimate (drive ${drive})`, () => {
      const errors: string[] = [];
      for (const midi of SINGLE_NOTES) {
        const onset = { ...analyzedNote(midi, { drive }), pitchMidi: null, pitchConfidence: 0 };
        if (verdictOf([midi], onset) !== 'hit') errors.push(`played ${midi}: not a hit`);
        for (const d of WRONG_BY) {
          const v = verdictOf([midi + d], onset);
          if (v !== 'wrong-pitch') errors.push(`played ${midi}, expected ${midi + d}: ${v}`);
        }
      }
      expect(errors).toEqual([]);
    });
  }

  const takes = [0, 6].flatMap((drive) => [1, 2].map((seed) => ({ drive, seed })));
  const chordNames = Object.keys(CHORDS) as ChordName[];
  const chordOnset = (name: ChordName, take: { drive: number; seed: number }): DetectedOnset =>
    analyzedChord([...CHORDS[name]], take);

  it('recognises correctly strummed chords', () => {
    const misses: string[] = [];
    for (const take of takes) {
      for (const name of chordNames) {
        const v = verdictOf([...CHORDS[name]], chordOnset(name, take));
        if (v !== 'hit') misses.push(`${name} d${take.drive}s${take.seed}: ${v}`);
      }
    }
    // 12 shapes x 4 takes. Tones on strings that start late in the strum can be under-measured.
    expect(misses.length, misses.join(', ')).toBeLessThanOrEqual(8);
  });

  it('never accepts the root alone for a chord', () => {
    const accepted: string[] = [];
    for (const take of takes) {
      for (const name of chordNames) {
        const root = analyzedNote(CHORDS[name][0], take);
        const v = verdictOf([...CHORDS[name]], root);
        if (v === 'hit') accepted.push(`${name} d${take.drive}s${take.seed}`);
        else expect(v).toBe('partial-chord');
      }
    }
    expect(accepted).toEqual([]);
  });

  it('rejects a different chord with the same root (major vs minor)', () => {
    const pairs: Array<[ChordName, ChordName]> = [
      ['E', 'Em'],
      ['Em', 'E'],
      ['A', 'Am'],
      ['Am', 'A'],
      ['D', 'Dm'],
      ['Dm', 'D'],
    ];
    const accepted: string[] = [];
    for (const take of takes) {
      for (const [expected, played] of pairs) {
        if (verdictOf([...CHORDS[expected]], chordOnset(played, take)) === 'hit') {
          accepted.push(`${expected} <- ${played} d${take.drive}s${take.seed}`);
        }
      }
    }
    expect(accepted.length, accepted.join(', ')).toBeLessThanOrEqual(1);
  });

  it('does not accept a power chord for the full chord', () => {
    const pairs: Array<[ChordName, ChordName]> = [
      ['Em', 'E5'],
      ['A', 'A5'],
      ['G', 'G5'],
      ['D', 'D5'],
      ['Dm', 'D5'],
      ['E', 'E5'],
      ['Am', 'A5'],
    ];
    const accepted: string[] = [];
    for (const take of takes) {
      for (const [expected, played] of pairs) {
        if (verdictOf([...CHORDS[expected]], chordOnset(played, take)) === 'hit') {
          accepted.push(`${expected} <- ${played} d${take.drive}s${take.seed}`);
        }
      }
    }
    // G#3 over E2 (open E) is hardly measurable, so E5 sometimes passes for E (~10–35 % of takes
    // in chord-recognition.spec.ts), but not as a rule (here: at most half of the 4 takes). The
    // other thirds are audible: allow a slip, not a pattern.
    const openE = accepted.filter((a) => a.startsWith('E <-'));
    expect(openE.length, openE.join(', ')).toBeLessThanOrEqual(takes.length / 2);
    const audible = accepted.filter((a) => !a.startsWith('E <-'));
    expect(audible.length, audible.join(', ')).toBeLessThanOrEqual(2);
    const strict = accepted.filter((a) => /^(Em|G|D) </.test(a));
    expect(strict).toEqual([]);
  });

  it('rejects chords of other roots', () => {
    let accepted = 0;
    let total = 0;
    for (const take of takes) {
      for (const played of chordNames) {
        const onset = chordOnset(played, take);
        for (const expected of chordNames) {
          if (expected === played) continue;
          const exp = CHORDS[expected];
          const pl = CHORDS[played];
          if (exp[0] % 12 === pl[0] % 12) continue; // same root: covered above
          if (exp.every((t) => pl.some((p) => (p - t) % 12 === 0))) continue; // played ⊇ expected
          total++;
          if (verdictOf([...exp], onset) === 'hit') accepted++;
        }
      }
    }
    expect(accepted / total).toBeLessThan(0.05);
  });

  it('ignores the dead notes of a mixed beat on real audio', () => {
    const beat = makeReference({ events: [{ beat: 0, midi: [40, 45, 55] }] }).events[0];
    beat.notes[0].isDead = true;
    beat.notes[1].isDead = true;
    expect(checkPitch(beat, analyzedNote(61), opts).verdict).toBe('wrong-pitch');
    expect(checkPitch(beat, analyzedNote(55), opts).verdict).toBe('hit');
  });
});

describe('gradeTiming', () => {
  it('grades by real-ms windows', () => {
    expect(gradeTiming(0, opts)).toBe('perfect');
    expect(gradeTiming(-35, opts)).toBe('perfect');
    expect(gradeTiming(36, opts)).toBe('good');
    expect(gradeTiming(-75, opts)).toBe('good');
    expect(gradeTiming(-76, opts)).toBe('early');
    expect(gradeTiming(120, opts)).toBe('late');
  });
});

describe('computeLiveStats', () => {
  const result = (
    eventId: number,
    verdict: NoteResult['verdict'],
    offset: number | null,
    pass = 0
  ): NoteResult => ({
    eventId,
    barIndex: 0,
    playbackBarIndex: 0,
    beatId: eventId,
    pass,
    verdict,
    timingOffsetMs: offset,
    timingGrade: offset === null ? null : gradeTiming(offset, opts),
    expectedMidi: [40],
    playedMidi: verdict === 'missed' ? null : [40],
    matchedNoteCount: verdict === 'hit' ? 1 : 0,
    expectedNoteCount: 1,
    playedSongMs: offset,
  });

  it('is empty for no results', () => {
    expect(computeLiveStats([])).toEqual({
      judged: 0,
      hits: 0,
      accuracyPct: 0,
      streak: 0,
      bestStreak: 0,
      lastOffsetMs: null,
      meanAbsOffsetMs: null,
    });
  });

  it('counts partial chords half and computes streaks in playback order', () => {
    // Judged out of order: the miss of event 2 was finalised after the hit of event 3.
    const results = [
      result(0, 'hit', 10),
      result(1, 'hit', -20),
      result(3, 'hit', 5),
      result(2, 'missed', null),
      result(4, 'partial-chord', 30),
      result(5, 'hit', 0),
      result(6, 'hit', 15),
    ];
    const s = computeLiveStats(results);
    expect(s.judged).toBe(7);
    expect(s.hits).toBe(5);
    expect(s.accuracyPct).toBeCloseTo((5.5 / 7) * 100, 9);
    expect(s.bestStreak).toBe(2);
    expect(s.streak).toBe(2);
    expect(s.lastOffsetMs).toBe(15);
    expect(s.meanAbsOffsetMs).toBeCloseTo((10 + 20 + 5 + 0 + 15) / 5, 9);
  });

  it('orders passes before events', () => {
    const s = computeLiveStats([
      result(1, 'hit', 0, 1),
      result(0, 'hit', 0, 1),
      result(1, 'missed', null, 0),
      result(0, 'hit', 0, 0),
    ]);
    expect(s.bestStreak).toBe(2);
    expect(s.streak).toBe(2);
  });
});
