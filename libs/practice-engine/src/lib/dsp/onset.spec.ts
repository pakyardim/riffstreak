import { type AttackCandidate, OnsetDetector } from './onset';

const SR = 48000;
const HOP = 256;
const FFT_SIZE = 2048;

function makeDetector(sensitivity = 0.5): OnsetDetector {
  return new OnsetDetector({
    sampleRate: SR,
    fftSize: FFT_SIZE,
    hopSize: HOP,
    noiseGateDb: -55,
    minInterOnsetMs: 45,
    sensitivity,
  });
}

interface Frame {
  novelty: number;
  levelDb?: number;
  riseDb?: number;
}

/** Feeds novelty frames; returns the frame positions of confirmed attacks. */
function feed(det: OnsetDetector, frames: Frame[]): number[] {
  const found: number[] = [];
  frames.forEach((f, i) => {
    const c: AttackCandidate | null = det.pushNovelty(
      f.novelty,
      (i + 1) * HOP,
      f.levelDb ?? -20,
      f.riseDb ?? 10
    );
    if (c) found.push(c.frame);
  });
  return found;
}

function background(n: number, value = 0.01): Frame[] {
  return Array.from({ length: n }, () => ({ novelty: value }));
}

function spike(frames: Frame[], at: number, peak: number, extra: Partial<Frame> = {}): void {
  frames[at - 1] = { ...frames[at - 1], novelty: peak * 0.4, ...extra };
  frames[at] = { ...frames[at], novelty: peak, ...extra };
  frames[at + 1] = { ...frames[at + 1], novelty: peak * 0.5, ...extra };
}

describe('OnsetDetector peak picking', () => {
  it('reports one attack per novelty peak, at the peak frame', () => {
    const frames = background(200);
    spike(frames, 50, 1);
    spike(frames, 120, 0.6);
    const found = feed(makeDetector(), frames);
    expect(found).toEqual([51 * HOP, 121 * HOP]);
  });

  it('confirms with a short look-ahead only', () => {
    const det = makeDetector();
    const frames = background(60);
    spike(frames, 50, 1);
    let confirmedAt = -1;
    frames.forEach((f, i) => {
      if (det.pushNovelty(f.novelty, (i + 1) * HOP, -20, 10)) confirmedAt = i;
    });
    expect(confirmedAt - 50).toBeGreaterThanOrEqual(1);
    expect(((confirmedAt - 50) * HOP) / SR).toBeLessThan(0.02);
    expect(det.confirmationDelayFrames / SR).toBeLessThan(0.02);
  });

  it('enforces the minimum inter-onset interval', () => {
    const frames = background(200);
    spike(frames, 50, 1);
    spike(frames, 56, 1); // 32 ms later
    expect(feed(makeDetector(), frames)).toHaveLength(1);
    const frames2 = background(200);
    spike(frames2, 50, 1);
    spike(frames2, 62, 1); // 64 ms later
    expect(feed(makeDetector(), frames2)).toHaveLength(2);
  });

  it('suppresses small bumps right after a strong onset (inhibition)', () => {
    const frames = background(200);
    spike(frames, 50, 2);
    spike(frames, 62, 0.25); // 64 ms after a much stronger peak
    expect(feed(makeDetector(), frames)).toHaveLength(1);
  });

  it('an entry after silence does not inhibit the next pick of a fast phrase', () => {
    const frames = background(200).map((f) => ({ ...f, riseDb: 0 }));
    spike(frames, 50, 2.5, { riseDb: 50 }); // first note after a rest: huge novelty
    spike(frames, 67, 0.2, { riseDb: 6 }); // next pick, 17 hops (~91 ms) later
    expect(feed(makeDetector(), frames)).toEqual([51 * HOP, 68 * HOP]);
  });

  it('spectral-only movement right after an entry stays inhibited', () => {
    const frames = background(200).map((f) => ({ ...f, riseDb: 0 }));
    spike(frames, 50, 2.5, { riseDb: 50 });
    spike(frames, 62, 0.35, { riseDb: 0 }); // the new note bent / hammered 64 ms later
    expect(feed(makeDetector(), frames)).toEqual([51 * HOP]);
  });

  it("measures an entry's energy rise from the noise gate and caps it", () => {
    /** Novelty of a loud frame (empty spectrum: energy term only) after frames at `beforeDb`. */
    function entryNovelty(beforeDb: number): number {
      const det = makeDetector();
      const empty = new Float32Array(FFT_SIZE / 2 + 1);
      for (let i = 0; i < 4; i++) det.processSpectrum(empty, (i + 1) * HOP, beforeDb, beforeDb);
      return det.computeNovelty(empty, -6);
    }
    const fromSilence = entryNovelty(-120);
    expect(fromSilence).toBeCloseTo(entryNovelty(-55), 9); // the gate level
    expect(fromSilence).toBeCloseTo(entryNovelty(-30), 9); // a 24 dB rise reaches the cap
    expect(fromSilence).toBeGreaterThan(entryNovelty(-18));
    expect(fromSilence).toBeLessThan(1);
  });

  it('applies the noise gate', () => {
    const frames = background(100).map((f) => ({ ...f, levelDb: -70 }));
    spike(frames, 50, 1, { levelDb: -70 });
    expect(feed(makeDetector(), frames)).toHaveLength(0);
  });

  it('needs more novelty when the energy does not rise', () => {
    const quiet = background(100).map((f) => ({ ...f, riseDb: 0 }));
    spike(quiet, 50, 0.15, { riseDb: 0 });
    expect(feed(makeDetector(), quiet)).toHaveLength(0);
    const rising = background(100);
    spike(rising, 50, 0.15, { riseDb: 8 });
    expect(feed(makeDetector(), rising)).toHaveLength(1);
  });

  it('sensitivity moves the threshold', () => {
    const frames = background(100, 0.005);
    spike(frames, 50, 0.08);
    expect(feed(makeDetector(1), frames)).toHaveLength(1);
    expect(feed(makeDetector(0), frames)).toHaveLength(0);
  });

  it('ignores a flat novelty stream', () => {
    expect(feed(makeDetector(), background(300, 0.2))).toHaveLength(0);
  });
});

interface TrackedChange {
  index: number;
  from: number;
  to: number;
  first: number;
}

describe('OnsetDetector pitch-change tracking', () => {
  /** Feeds pitch frames every hop starting at `startIndex`; returns candidates. */
  function track(
    det: OnsetDetector,
    startIndex: number,
    midis: number[],
    opts: { presence?: number; clarity?: number; levelDb?: number } = {}
  ): TrackedChange[] {
    const out: TrackedChange[] = [];
    midis.forEach((m, i) => {
      const idx = startIndex + i;
      const c = det.processPitch(
        idx * HOP,
        m,
        opts.clarity ?? 0.95,
        opts.levelDb ?? -20,
        opts.presence ?? 0.2
      );
      if (c) out.push({ index: idx, from: c.fromMidi, to: c.toMidi, first: c.firstFrame });
    });
    return out;
  }

  it('reports a held move of >= 0.75 semitone once, after ~30 ms', () => {
    const det = makeDetector();
    det.setNotePitch(57);
    expect(track(det, 0, Array(20).fill(57))).toHaveLength(0);
    const found = track(det, 20, Array(20).fill(59));
    expect(found).toHaveLength(1);
    expect(found[0].from).toBeCloseTo(57, 1);
    expect(found[0].to).toBeCloseTo(59, 5);
    expect(found[0].first).toBe(20 * HOP);
    const holdMs = ((found[0].index - 20) * HOP * 1000) / SR;
    expect(holdMs).toBeGreaterThanOrEqual(30);
    expect(holdMs).toBeLessThan(40);
    expect(det.currentPitch).toBeCloseTo(59, 5);
  });

  it('ignores short blips, vibrato and octave jumps', () => {
    const det = makeDetector();
    det.setNotePitch(57);
    expect(track(det, 0, [57, 57, 59, 59, 59, 57, 57, 57])).toHaveLength(0);
    const vibrato = Array.from({ length: 60 }, (_, i) => 57 + 0.4 * Math.sin(i / 3));
    expect(track(det, 10, vibrato)).toHaveLength(0);
    expect(track(det, 80, Array(30).fill(69))).toHaveLength(0);
    expect(track(det, 120, Array(30).fill(45))).toHaveLength(0);
  });

  it('ignores a new pitch while the old one is still clearly periodic', () => {
    const det = makeDetector();
    det.setNotePitch(40);
    expect(track(det, 0, Array(30).fill(47), { presence: 0.95 })).toHaveLength(0);
  });

  it('ignores unclear or quiet estimates', () => {
    const det = makeDetector();
    det.setNotePitch(57);
    expect(track(det, 0, Array(30).fill(59), { clarity: 0.5 })).toHaveLength(0);
    expect(track(det, 40, Array(30).fill(59), { levelDb: -52 })).toHaveLength(0);
  });

  it('is suspended while an attack is being measured', () => {
    const det = makeDetector();
    det.setNotePitch(57);
    det.registerAttack(10 * HOP, 40 * HOP);
    expect(det.pitchSuppressedUntil).toBe(40 * HOP);
    expect(track(det, 10, Array(30).fill(59))).toHaveLength(0);
    // After the attack's pitch is known, tracking resumes from it.
    det.setNotePitch(59);
    expect(track(det, 40, Array(20).fill(59))).toHaveLength(0);
    expect(track(det, 60, Array(20).fill(61))).toHaveLength(1);
  });

  it('forgets the note pitch after silence', () => {
    const det = makeDetector();
    det.setNotePitch(57);
    for (let i = 0; i < 40; i++) det.processPitch(i * HOP, NaN, 0, -90, 0);
    expect(Number.isNaN(det.currentPitch)).toBe(true);
  });

  it('reset clears all state', () => {
    const det = makeDetector();
    det.setNotePitch(57);
    det.registerAttack(1000, 5000);
    det.reset();
    expect(Number.isNaN(det.currentPitch)).toBe(true);
    expect(det.pitchSuppressedUntil).toBeLessThan(0);
    expect(det.lastOnset).toBeLessThan(0);
  });
});
