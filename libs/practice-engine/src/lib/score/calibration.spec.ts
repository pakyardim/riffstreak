import { gp7RoundTrip } from '../../test-fixtures/score-fixtures';
import { buildCalibrationScore } from './calibration';
import { buildReference } from './reference';
import { summarizeScore } from './summary';

describe('buildCalibrationScore', () => {
  it('produces evenly spaced quarter notes on the open low E string', () => {
    const score = buildCalibrationScore();
    expect(score.tempo).toBe(80);
    expect(score.masterBars).toHaveLength(6);
    expect(score.masterBars.every((m) => m.timeSignatureNumerator === 4)).toBe(true);
    expect(score.tracks).toHaveLength(1);

    const ref = buildReference(score, 0);
    expect(ref.events).toHaveLength(24);
    ref.events.forEach((e, i) => {
      expect(e.tick).toBe(i * 960);
      expect(e.timeMs).toBeCloseTo(i * 750, 6);
      expect(e.notes).toEqual([
        {
          midi: 40,
          string: 1,
          fret: 0,
          isDead: false,
          isGhost: false,
          isHarmonic: false,
          isLegatoDestination: false,
        },
      ]);
    });
    expect(ref.totalMs).toBeCloseTo(18000, 6);

    const summary = summarizeScore(score, 'guitar-pro');
    expect(summary.tracks[0].isGuitarLike).toBe(true);
    expect(summary.suggestedTrackIndex).toBe(0);
  });

  it('honours tempo and bar count and clamps bad values', () => {
    const ref = buildReference(buildCalibrationScore(120, 2), 0);
    expect(ref.events).toHaveLength(8);
    expect(ref.events[1].timeMs).toBeCloseTo(500, 6);

    expect(buildCalibrationScore(5, 0).tempo).toBe(30);
    expect(buildCalibrationScore(1000, 1).tempo).toBe(300);
    expect(buildCalibrationScore(Number.NaN, 2.6).masterBars).toHaveLength(3);
  });

  it('is a valid model (Guitar Pro 7 round trip)', () => {
    const score = buildCalibrationScore(90, 3);
    const reloaded = gp7RoundTrip(score);
    const a = buildReference(score, 0);
    const b = buildReference(reloaded, 0);
    expect(b.events.map((e) => [e.tick, e.notes[0].midi])).toEqual(
      a.events.map((e) => [e.tick, e.notes[0].midi])
    );
  });
});
