import { SongClock } from './clock';

describe('SongClock', () => {
  it('is unanchored at first and maps identity at speed 1', () => {
    const clock = new SongClock();
    expect(clock.isAnchored).toBe(false);
    expect(clock.speed).toBe(1);
    expect(clock.toSongMs(2)).toBe(2000);
  });

  it('maps input seconds to song ms after a hard anchor', () => {
    const clock = new SongClock();
    clock.anchor(5000, 10, 1);
    expect(clock.isAnchored).toBe(true);
    expect(clock.toSongMs(10)).toBe(5000);
    expect(clock.toSongMs(11.25)).toBeCloseTo(6250, 9);
    expect(clock.toSongMs(9.5)).toBeCloseTo(4500, 9);
  });

  it('scales by speed (0.5 = half as many song ms per real second)', () => {
    const clock = new SongClock();
    clock.anchor(1000, 20, 0.5);
    expect(clock.speed).toBe(0.5);
    expect(clock.toSongMs(21)).toBeCloseTo(1500, 9);
    expect(clock.toSongMs(24)).toBeCloseTo(3000, 9);
    expect(clock.toInputTimeSec(3000)).toBeCloseTo(24, 9);
  });

  it('ignores residuals below 2 ms', () => {
    const clock = new SongClock();
    clock.anchor(0, 0, 1);
    clock.observe(1001.5, 1); // predicted 1000
    expect(clock.toSongMs(1)).toBeCloseTo(1000, 9);
    expect(clock.toSongMs(2)).toBeCloseTo(2000, 9);
  });

  it('smooths residuals below 120 ms with alpha 0.1', () => {
    const clock = new SongClock();
    clock.anchor(0, 0, 1);
    clock.observe(1050, 1); // residual +50 → +5
    expect(clock.toSongMs(1)).toBeCloseTo(1005, 9);
    expect(clock.toSongMs(2)).toBeCloseTo(2005, 9);
    // Repeated reports of the same offset converge geometrically until inside the 2 ms dead band.
    for (let k = 2; k < 60; k++) clock.observe(k * 1000 + 50, k);
    expect(clock.toSongMs(60)).toBeGreaterThan(60_048);
    expect(clock.toSongMs(60)).toBeLessThanOrEqual(60_050);
  });

  it('applies soft corrections in song ms at speed 0.5', () => {
    const clock = new SongClock();
    clock.anchor(0, 0, 0.5);
    clock.observe(530, 1); // predicted 500, residual +30 → +3
    expect(clock.toSongMs(1)).toBeCloseTo(503, 9);
    expect(clock.toSongMs(3)).toBeCloseTo(1503, 9);
  });

  it('re-anchors hard when the residual exceeds 120 ms (seek / loop wrap)', () => {
    const clock = new SongClock();
    clock.anchor(0, 0, 1);
    clock.observe(8000, 2); // predicted 2000
    expect(clock.toSongMs(2)).toBe(8000);
    expect(clock.toSongMs(3)).toBeCloseTo(9000, 9);
    clock.observe(4000, 4); // loop wrap backwards
    expect(clock.toSongMs(4)).toBe(4000);
  });

  it('keeps the speed on soft corrections and re-anchors, changes it on anchor()', () => {
    const clock = new SongClock();
    clock.anchor(0, 0, 0.75);
    clock.observe(10_000, 1);
    expect(clock.speed).toBe(0.75);
    clock.anchor(10_000, 1, 1.25);
    expect(clock.speed).toBe(1.25);
    expect(clock.toSongMs(2)).toBeCloseTo(11_250, 9);
  });

  it('anchors on the first observation when not anchored yet', () => {
    const clock = new SongClock();
    clock.observe(3000, 7);
    expect(clock.isAnchored).toBe(true);
    expect(clock.toSongMs(8)).toBeCloseTo(4000, 9);
  });

  it('ignores non-finite input and supports reset', () => {
    const clock = new SongClock();
    clock.anchor(Number.NaN, 1, 1);
    expect(clock.isAnchored).toBe(false);
    clock.anchor(100, 1, 1);
    clock.observe(Number.POSITIVE_INFINITY, 2);
    expect(clock.toSongMs(2)).toBeCloseTo(1100, 9);
    clock.reset();
    expect(clock.isAnchored).toBe(false);
  });
});
