import { findTuningPreset, guessTuningForPitchRange, STANDARD_TUNINGS } from './tuning';

describe('STANDARD_TUNINGS', () => {
  it('lists lowest string first', () => {
    expect(STANDARD_TUNINGS.guitar6).toEqual([40, 45, 50, 55, 59, 64]);
    expect(STANDARD_TUNINGS.guitar7[0]).toBe(35);
    expect(STANDARD_TUNINGS.guitar8[0]).toBe(30);
    expect(STANDARD_TUNINGS.bass4).toEqual([28, 33, 38, 43]);
    expect(STANDARD_TUNINGS.bass5[0]).toBe(23);
  });
});

describe('guessTuningForPitchRange', () => {
  it('keeps standard tuning when the range fits', () => {
    expect(guessTuningForPitchRange(40, 76, false)).toEqual(STANDARD_TUNINGS.guitar6);
    expect(guessTuningForPitchRange(45, 70, false)).toEqual(STANDARD_TUNINGS.guitar6);
  });

  it('chooses drop D when the lowest note is D2', () => {
    expect(guessTuningForPitchRange(38, 70, false)).toEqual([38, 45, 50, 55, 59, 64]);
  });

  it('chooses drop C for C2 and a 7-string for B1', () => {
    expect(guessTuningForPitchRange(36, 70, false)).toEqual([36, 43, 48, 53, 57, 62]);
    expect(guessTuningForPitchRange(35, 76, false)).toEqual(STANDARD_TUNINGS.guitar7);
  });

  it('falls back to the closest tuning that reaches the lowest note', () => {
    // A#1 is not an open string of any preset; 7-string drop A reaches it.
    expect(guessTuningForPitchRange(34, 70, false)).toEqual([33, 40, 45, 50, 55, 59, 64]);
  });

  it('uses a 4-string bass unless notes go below E1', () => {
    expect(guessTuningForPitchRange(28, 55, true)).toEqual(STANDARD_TUNINGS.bass4);
    expect(guessTuningForPitchRange(31, 55, true)).toEqual(STANDARD_TUNINGS.bass4);
    expect(guessTuningForPitchRange(26, 55, true)).toEqual([26, 33, 38, 43]);
    expect(guessTuningForPitchRange(23, 55, true)).toEqual(STANDARD_TUNINGS.bass5);
    expect(guessTuningForPitchRange(24, 55, true)).toEqual(STANDARD_TUNINGS.bass5);
  });

  it('returns a fresh array and handles bad input', () => {
    const a = guessTuningForPitchRange(40, 70, false);
    a[0] = 0;
    expect(STANDARD_TUNINGS.guitar6[0]).toBe(40);
    expect(guessTuningForPitchRange(Number.NaN, 70, false)).toEqual(STANDARD_TUNINGS.guitar6);
  });
});

describe('findTuningPreset', () => {
  it('finds presets by their strings', () => {
    expect(findTuningPreset([38, 45, 50, 55, 59, 64])?.name).toBe('Drop D');
    expect(findTuningPreset([1, 2, 3])).toBeNull();
  });
});
