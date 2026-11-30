import { describe, expect, it } from 'vitest';
import {
  countPracticeMs,
  createSessionId,
  finalSessionDurationMs,
  formatDuration,
  looksLikeGuitar,
  shouldEndSession,
  trailingGraceMs,
  YAMNET_SAMPLE_RATE,
  YAMNET_WINDOW_SAMPLES,
} from './practice-tracker';

describe('practice tracker timing', () => {
  const cooldown = 15_000;

  it('counts nothing before the first detection', () => {
    expect(countPracticeMs(1000, 1100, 0, cooldown)).toBe(0);
  });

  it('counts the elapsed interval while within the cooldown after a detection', () => {
    expect(countPracticeMs(10_000, 10_100, 9_000, cooldown)).toBe(100);
    // Throttled timer: a 5 s tick still counts fully.
    expect(countPracticeMs(10_000, 15_000, 9_000, cooldown)).toBe(5_000);
  });

  it('stops counting exactly at detection + cooldown', () => {
    expect(countPracticeMs(20_000, 30_000, 9_000, cooldown)).toBe(4_000);
    expect(countPracticeMs(25_000, 26_000, 9_000, cooldown)).toBe(0);
  });

  it('removes the trailing grace when the session ends', () => {
    expect(trailingGraceMs(30_000, 9_000, cooldown)).toBe(15_000);
    expect(trailingGraceMs(12_000, 9_000, cooldown)).toBe(3_000);
    expect(trailingGraceMs(12_000, 0, cooldown)).toBe(0);
    expect(finalSessionDurationMs(60_000, 30_000, 9_000, cooldown)).toBe(45_000);
    expect(finalSessionDurationMs(5_000, 30_000, 9_000, cooldown)).toBe(0);
  });

  it('simulated session: play 60 s, pause 10 s, play 20 s, silence -> 90 s saved', () => {
    let total = 0;
    let lastTick = 0;
    let lastPlaying = 0;
    const tickTo = (now: number): void => {
      total += countPracticeMs(lastTick, now, lastPlaying, cooldown);
      lastTick = now;
    };
    for (let t = 0; t <= 60_000; t += 500) {
      lastPlaying = t; // detections every 0.5 s
      tickTo(t);
    }
    tickTo(70_000); // pause (counted: within cooldown)
    for (let t = 70_000; t <= 90_000; t += 500) {
      lastPlaying = t;
      tickTo(t);
    }
    tickTo(106_000); // silence until the timeout fires
    expect(finalSessionDurationMs(total, 106_000, lastPlaying, cooldown)).toBe(90_000);
  });

  it('ends a session only after silence and only when something was counted', () => {
    expect(shouldEndSession(20_000, 4_000, 1000)).toBe(true);
    expect(shouldEndSession(20_000, 6_000, 1000)).toBe(false);
    expect(shouldEndSession(20_000, 4_000, 0)).toBe(false);
  });

  it('formats durations', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(65_400)).toBe('1:05');
    expect(formatDuration(3_725_000)).toBe('1:02:05');
    expect(formatDuration(-5)).toBe('0:00');
  });

  it('creates 8-character session ids', () => {
    expect(createSessionId()).toMatch(/^[a-z0-9]{8}$/);
  });
});

describe('looksLikeGuitar (local mode microphone check)', () => {
  const window = (sample: (i: number) => number): Float32Array =>
    Float32Array.from({ length: YAMNET_WINDOW_SAMPLES }, (_, i) => sample(i));

  /** A plucked A string: 110 Hz with a few decaying harmonics. */
  const pluck = (i: number): number => {
    const t = i / YAMNET_SAMPLE_RATE;
    const env = Math.exp(-t * 2);
    return (
      env *
      (0.5 * Math.sin(2 * Math.PI * 110 * t) +
        0.25 * Math.sin(2 * Math.PI * 220 * t) +
        0.12 * Math.sin(2 * Math.PI * 330 * t))
    );
  };

  it('accepts a clear note in the guitar range', () => {
    expect(looksLikeGuitar(window(pluck), YAMNET_SAMPLE_RATE)).toBe(true);
  });

  it('rejects noise and silence', () => {
    let seed = 1;
    const noise = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return (seed / 2_147_483_648) * 2 - 1;
    };
    expect(
      looksLikeGuitar(
        window(() => 0.3 * noise()),
        YAMNET_SAMPLE_RATE
      )
    ).toBe(false);
    expect(
      looksLikeGuitar(
        window(() => 0),
        YAMNET_SAMPLE_RATE
      )
    ).toBe(false);
  });

  it('rejects a mains hum below the guitar range', () => {
    const hum = (i: number): number => 0.3 * Math.sin((2 * Math.PI * 50 * i) / YAMNET_SAMPLE_RATE);
    expect(looksLikeGuitar(window(hum), YAMNET_SAMPLE_RATE)).toBe(false);
  });
});
