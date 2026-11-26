import { assignFrets, assignFretsDetailed } from './fret-assignment';
import { STANDARD_TUNINGS } from './tuning';

const GUITAR = [...STANDARD_TUNINGS.guitar6];

function pitchOf(pos: { string: number; fret: number }, tuning: number[], capo = 0): number {
  return tuning[pos.string - 1] + capo + pos.fret;
}

describe('assignFrets', () => {
  it('voices a C major chord in open position', () => {
    const chord = [48, 52, 55, 60, 64]; // C3 E3 G3 C4 E4
    const [positions] = assignFrets([{ midi: chord }], GUITAR);
    expect(positions).toEqual([
      { string: 2, fret: 3 },
      { string: 3, fret: 2 },
      { string: 4, fret: 0 },
      { string: 5, fret: 1 },
      { string: 6, fret: 0 },
    ]);
  });

  it('never puts two chord notes on one string and keeps the stretch small', () => {
    const chords = [
      [40, 47, 52, 56, 59, 64], // E major
      [45, 52, 57, 61, 64], // A major
      [43, 47, 50, 55, 59, 67], // G major
      [50, 57, 62, 66], // D major
      [41, 48, 53, 57, 60, 65], // F major barre
    ];
    const result = assignFrets(
      chords.map((midi) => ({ midi })),
      GUITAR
    );
    result.forEach((positions, i) => {
      expect(positions).toHaveLength(chords[i].length);
      const strings = positions.map((p) => p.string);
      expect(new Set(strings).size).toBe(strings.length);
      positions.forEach((p, k) => expect(pitchOf(p, GUITAR)).toBe(chords[i][k]));
      const fretted = positions.map((p) => p.fret).filter((f) => f > 0);
      if (fretted.length > 0) {
        expect(Math.max(...fretted) - Math.min(...fretted)).toBeLessThanOrEqual(5);
      }
    });
  });

  it('plays a C major scale run in one low position with small shifts', () => {
    const scale = [48, 50, 52, 53, 55, 57, 59, 60]; // C3 .. C4
    const result = assignFrets(
      scale.map((m) => ({ midi: [m] })),
      GUITAR
    );
    let previousHand: number | null = null;
    result.forEach(([pos], i) => {
      expect(pitchOf(pos, GUITAR)).toBe(scale[i]);
      expect(pos.fret).toBeLessThanOrEqual(5);
      if (pos.fret > 0) {
        if (previousHand !== null) {
          expect(Math.abs(pos.fret - previousHand)).toBeLessThanOrEqual(3);
        }
        previousHand = pos.fret;
      }
    });
    const strings = result.map(([pos]) => pos.string);
    for (let i = 1; i < strings.length; i++) {
      expect(strings[i]).toBeGreaterThanOrEqual(strings[i - 1]);
    }
  });

  it('stays high on the neck for a high melody instead of jumping around', () => {
    const melody = [76, 77, 79, 81, 79, 77, 76]; // E5 F5 G5 A5 ...
    const result = assignFrets(
      melody.map((m) => ({ midi: [m] })),
      GUITAR
    );
    const frets = result.map(([p]) => p.fret);
    expect(Math.max(...frets) - Math.min(...frets)).toBeLessThanOrEqual(5);
    result.forEach(([p], i) => expect(pitchOf(p, GUITAR)).toBe(melody[i]));
  });

  it('transposes unplayable pitches by octaves and reports them', () => {
    const detailed = assignFretsDetailed([{ midi: [28] }, { midi: [100] }], GUITAR);
    expect(detailed.transposedCount).toBe(2);
    expect(detailed.droppedCount).toBe(0);
    expect(detailed.positions[0][0].midi).toBe(40);
    expect(detailed.positions[0][0].sourceMidi).toBe(28);
    expect(detailed.positions[1][0].midi).toBe(88);
    expect(pitchOf(detailed.positions[1][0], GUITAR)).toBe(88);
  });

  it('drops notes that cannot share the strings and keeps the outer voices', () => {
    // 8 distinct notes on a 6-string guitar.
    const chord = [40, 45, 47, 50, 52, 55, 59, 64];
    const detailed = assignFretsDetailed([{ midi: chord }], GUITAR);
    const placed = detailed.positions[0];
    expect(placed.length).toBeLessThanOrEqual(6);
    expect(detailed.droppedCount).toBe(chord.length - placed.length);
    expect(placed.map((p) => p.midi)).toContain(40);
    expect(placed.map((p) => p.midi)).toContain(64);
    expect(new Set(placed.map((p) => p.string)).size).toBe(placed.length);
  });

  it('resolves clashes on the lowest string by leaving a note out', () => {
    // E2 and F2 are both only playable on the low E string.
    const detailed = assignFretsDetailed([{ midi: [40, 41] }], GUITAR);
    expect(detailed.positions[0]).toHaveLength(1);
    expect(detailed.droppedCount).toBe(1);
  });

  it('returns frets relative to the capo', () => {
    const [[pos]] = assignFrets([{ midi: [42] }], GUITAR, { capo: 2 });
    expect(pos).toEqual({ string: 1, fret: 0 });
    expect(pitchOf(pos, GUITAR, 2)).toBe(42);
  });

  it('works for a 4-string bass', () => {
    const bass = [...STANDARD_TUNINGS.bass4];
    const line = [28, 31, 33, 35, 36, 38];
    const result = assignFrets(
      line.map((m) => ({ midi: [m] })),
      bass
    );
    result.forEach(([p], i) => expect(pitchOf(p, bass)).toBe(line[i]));
    expect(Math.max(...result.map(([p]) => p.fret))).toBeLessThanOrEqual(5);
  });

  it('handles empty events and rejects an empty tuning', () => {
    const result = assignFrets([{ midi: [] }, { midi: [52] }], GUITAR);
    expect(result[0]).toEqual([]);
    expect(result[1]).toHaveLength(1);
    expect(pitchOf(result[1][0], GUITAR)).toBe(52);
    expect(() => assignFrets([{ midi: [40] }], [])).toThrow(RangeError);
  });
});
