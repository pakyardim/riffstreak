import { describe, expect, it } from 'vitest';
import { FreeRecorder, RealtimePipeline } from './session-pipeline';
import type { ClockPort, FollowerPort, MatcherPort } from './session-pipeline';
import type {
  DetectedOnset,
  ExtraNote,
  LiveStats,
  MatchOptions,
  NoteResult,
  TickRange,
  TimedDetection,
} from '@riffstreak/practice-engine';

// 120 bpm, PPQ 960: one quarter note = 960 ticks = 500 ms.
const tickToMs = (tick: number): number => (tick / 960) * 500;
const msToTick = (ms: number): number => (ms / 500) * 960;
const BAR = 3840; // 4/4 bar in ticks (2000 ms)

function onset(timeSec: number): DetectedOnset {
  return {
    timeSec,
    kind: 'attack',
    strength: 1,
    pitchMidi: 40,
    pitchConfidence: 0.9,
    salience: new Array<number>(61).fill(0),
    rmsDb: -20,
  };
}

/** Linear clock: hard anchor, ignores small residuals (the engine smooths them). */
class LinearClock implements ClockPort {
  private songMs = 0;
  private t = 0;
  private speed = 1;
  anchor(songMs: number, inputTimeSec: number, speed: number): void {
    this.songMs = songMs;
    this.t = inputTimeSec;
    this.speed = speed;
  }
  observe(songMs: number, inputTimeSec: number): void {
    if (Math.abs(songMs - this.toSongMs(inputTimeSec)) > 120) {
      this.anchor(songMs, inputTimeSec, this.speed);
    }
  }
  toSongMs(inputTimeSec: number): number {
    return this.songMs + (inputTimeSec - this.t) * 1000 * this.speed;
  }
}

class RecordingMatcher implements MatcherPort {
  calls: string[] = [];
  pushed: Array<{ songMs: number; pass: number }> = [];
  private pass = 0;
  setRange(range: TickRange | null): void {
    this.calls.push(range ? `setRange ${range.startTick}-${range.endTick}` : 'setRange null');
  }
  setOptions(o: Partial<MatchOptions>): void {
    this.calls.push(`setOptions ${JSON.stringify(o)}`);
  }
  startPass(pass: number, startSongMs?: number): NoteResult[] {
    this.pass = pass;
    this.calls.push(`startPass ${pass} ${Math.round(startSongMs ?? -1)}`);
    return [];
  }
  push(d: TimedDetection): NoteResult[] {
    this.pushed.push({ songMs: Math.round(d.songMs), pass: this.pass });
    return [];
  }
  advanceTo(songMs: number): NoteResult[] {
    this.calls.push(`advanceTo ${Math.round(songMs)}`);
    return [];
  }
  flush(): NoteResult[] {
    this.calls.push('flush');
    return [];
  }
  getResults(): NoteResult[] {
    return [];
  }
  getExtras(): ExtraNote[] {
    return [];
  }
  getLiveStats(): LiveStats {
    return {
      judged: 0,
      hits: 0,
      accuracyPct: 0,
      streak: 0,
      bestStreak: 0,
      lastOffsetMs: null,
      meanAbsOffsetMs: null,
    };
  }
  reset(): void {
    this.calls.push('reset');
  }
}

function makePipeline(overrides: Partial<ConstructorParameters<typeof RealtimePipeline>[0]> = {}): {
  pipeline: RealtimePipeline;
  matcher: RecordingMatcher;
} {
  const matcher = new RecordingMatcher();
  const pipeline = new RealtimePipeline({
    totalTicks: BAR * 4,
    matcher,
    createClock: () => new LinearClock(),
    tickToMs,
    msToTick,
    range: null,
    startTick: 0,
    looping: false,
    speed: 1,
    latencyMs: 0,
    hitWindowMs: 150,
    detectionDelayMs: 150,
    ...overrides,
  });
  return { pipeline, matcher };
}

describe('RealtimePipeline', () => {
  it('initialises the matcher for the first pass', () => {
    const { matcher } = makePipeline({
      range: { startTick: BAR, endTick: BAR * 3 },
      startTick: BAR,
    });
    expect(matcher.calls).toEqual([
      'reset',
      'setOptions {"speed":1}',
      `setRange ${BAR}-${BAR * 3}`,
      'startPass 0 2000',
    ]);
  });

  it('buffers detections until playback is anchored and drops count-in strums', () => {
    const { pipeline, matcher } = makePipeline({ latencyMs: 20 });
    // count-in strum, then the first note (heard at t = 2.0, detected 20 ms later)
    expect(pipeline.onOnset(onset(0.5))).toEqual([]);
    pipeline.onOnset(onset(2.02));
    expect(matcher.pushed).toEqual([]);
    expect(pipeline.isAnchored).toBe(false);

    const update = pipeline.onPosition(0, true, 2.0);
    expect(update.outcome).toBe('anchored');
    expect(pipeline.isAnchored).toBe(true);
    expect(matcher.pushed).toEqual([{ songMs: 0, pass: 0 }]);
  });

  it('maps detections with latency compensation and speed', () => {
    const { pipeline, matcher } = makePipeline({ latencyMs: 30, speed: 0.5 });
    pipeline.onPosition(0, false, 10);
    pipeline.onOnset(onset(11.03)); // 1 s of real time at half speed = 500 song ms
    expect(matcher.pushed).toEqual([{ songMs: 500, pass: 0 }]);
  });

  it('periodically finalises up to the detection frontier', () => {
    const { pipeline, matcher } = makePipeline({ latencyMs: 50 });
    pipeline.onPosition(0, false, 0);
    pipeline.tick(1.0);
    // 1.0 s - 50 ms latency - 150 ms detection delay
    expect(matcher.calls.at(-1)).toBe('advanceTo 800');
  });

  it('defers a loop wrap until in-flight detections of the old pass arrived', () => {
    const range = { startTick: 0, endTick: BAR };
    const { pipeline, matcher } = makePipeline({ range, looping: true });
    pipeline.onPosition(0, false, 10);
    pipeline.onPosition(960, false, 10.5);
    pipeline.onPosition(3648, false, 11.9);
    matcher.calls.length = 0;

    const wrap = pipeline.onPosition(0, true, 12.0);
    expect(wrap.outcome).toBe('wrap');
    expect(pipeline.passCount).toBe(1);

    // played just before the wrap, arrives after it -> still the old pass, old timeline
    pipeline.onOnset(onset(11.98));
    // played right after the wrap -> queued for the new pass
    pipeline.onOnset(onset(12.01));
    expect(matcher.pushed).toEqual([{ songMs: 1980, pass: 0 }]);

    expect(pipeline.tick(12.1)).toEqual([]);
    expect(matcher.calls).toEqual([]);

    pipeline.tick(12.2);
    expect(matcher.calls).toEqual(['advanceTo 2151', 'startPass 1 0']);
    expect(matcher.pushed).toEqual([
      { songMs: 1980, pass: 0 },
      { songMs: 10, pass: 1 },
    ]);
    expect(pipeline.passCount).toBe(2);
  });

  describe('with an audio element that starts late', () => {
    const audioStart = { latencySec: 0.3, holdSec: 0.9 };

    it('anchors on when the audio sounds, not on the extrapolated reports', () => {
      const { pipeline, matcher } = makePipeline({ audioStart, startTick: BAR });
      pipeline.markPlay(10);
      // WebKit reports the position moving from play() on, then holds it until the audio plays.
      expect(pipeline.onPosition(BAR + 40, false, 10.05).outcome).toBe('anchored');
      pipeline.onPosition(BAR + 400, false, 10.4);
      // Ahead of the audio by 200 ms: followed, this would move the first notes.
      pipeline.onPosition(BAR + 960, false, 10.6);
      // The first note of the take, played as the audio comes in.
      pipeline.onOnset(onset(10.3));
      pipeline.onOnset(onset(10.55));
      expect(matcher.pushed).toEqual([
        { songMs: 2000, pass: 0 },
        { songMs: 2250, pass: 0 },
      ]);
    });

    it('follows the reports again once they hold steady', () => {
      const { pipeline, matcher } = makePipeline({ audioStart });
      pipeline.markPlay(0);
      pipeline.onPosition(0, false, 0.02);
      // Settled: the audio is 200 ms behind the estimate.
      pipeline.onPosition(msToTick(800), false, 1.3);
      pipeline.onOnset(onset(1.3));
      expect(matcher.pushed).toEqual([{ songMs: 800, pass: 0 }]);
    });

    it('starts a loop pass when the audio plays the section start again', () => {
      const range = { startTick: 0, endTick: BAR };
      const { pipeline, matcher } = makePipeline({ audioStart, range, looping: true });
      pipeline.markPlay(10);
      pipeline.onPosition(0, false, 10);
      pipeline.onPosition(3648, false, 12.2);
      expect(pipeline.onPosition(0, true, 12.3).outcome).toBe('wrap');
      // The audio is silent for latencySec after the seek; the next note comes after it.
      pipeline.onOnset(onset(12.7));
      pipeline.tick(12.9);
      expect(matcher.pushed.at(-1)).toEqual({ songMs: 100, pass: 1 });
    });
  });

  it('treats a seek as a new pass that starts at the seek target', () => {
    const { pipeline, matcher } = makePipeline();
    pipeline.onPosition(0, false, 0);
    pipeline.onPosition(960, false, 0.5);
    const seek = pipeline.onPosition(BAR * 2 + 960, true, 0.6);
    expect(seek.outcome).toBe('seek');
    matcher.calls.length = 0;
    pipeline.tick(0.8);
    expect(matcher.calls).toEqual([
      'advanceTo 600',
      'startPass 1 4500',
      `setRange ${BAR * 2 + 960}-${BAR * 4}`,
    ]);
    const done = pipeline.finish('ended');
    expect(done.coveredRange).toEqual({ startTick: 0, endTick: BAR * 4 });
    expect(done.passes).toBe(2);
  });

  it('ignores jitter-sized seeks and keeps observing', () => {
    const { pipeline } = makePipeline();
    pipeline.onPosition(0, false, 0);
    expect(pipeline.onPosition(msToTick(1010), true, 1.0).outcome).toBe('observed');
  });

  it('on stop finalises what was reached and reports the covered part', () => {
    const { pipeline, matcher } = makePipeline();
    pipeline.onPosition(0, false, 0);
    pipeline.onPosition(1920, false, 1.0);
    pipeline.markStop(1.0);
    // a detection after the stop is not part of the take
    pipeline.onOnset(onset(1.2));
    matcher.calls.length = 0;
    const done = pipeline.finish('stopped');
    expect(matcher.calls).toEqual(['advanceTo 1000', 'flush']);
    expect(matcher.pushed).toEqual([]);
    expect(done.coveredRange).toEqual({ startTick: 0, endTick: 1920 });
    expect(done.anchored).toBe(true);
  });

  it('ignores the rewind the player reports after a stop', () => {
    const { pipeline, matcher } = makePipeline();
    pipeline.onPosition(0, false, 0);
    pipeline.onPosition(1920, false, 1.0);
    pipeline.markStop(1.0);
    expect(pipeline.onPosition(0, true, 1.05).outcome).toBe('observed');
    const done = pipeline.finish('stopped');
    expect(done.passes).toBe(1);
    expect(matcher.calls.filter((c) => c.startsWith('startPass'))).toEqual(['startPass 0 0']);
  });

  it('on natural end finalises the whole section', () => {
    const { pipeline, matcher } = makePipeline({ startTick: 960 });
    pipeline.onPosition(960, false, 0);
    matcher.calls.length = 0;
    const done = pipeline.finish('ended');
    expect(matcher.calls).toEqual(['advanceTo 8151']);
    expect(done.coveredRange).toEqual({ startTick: 960, endTick: BAR * 4 });
  });

  it('reports no covered range when it never started', () => {
    const { pipeline } = makePipeline();
    pipeline.onOnset(onset(0.3));
    const done = pipeline.finish('stopped');
    expect(done.anchored).toBe(false);
    expect(done.coveredRange).toBeNull();
  });

  it('re-anchors on speed changes and reports the time-weighted speed', () => {
    const { pipeline, matcher } = makePipeline();
    pipeline.onPosition(0, false, 0);
    pipeline.setSpeed(0.5, 1.0);
    expect(matcher.calls).toContain('setOptions {"speed":0.5}');
    expect(pipeline.songMsAt(2.0)).toBe(1500);
    pipeline.markStop(3.0);
    expect(pipeline.finish('stopped').averageSpeed).toBe(0.65);
  });

  it('drops detections far outside the practised section', () => {
    const range = { startTick: BAR, endTick: BAR * 2 };
    const { pipeline, matcher } = makePipeline({ range, startTick: BAR });
    pipeline.onPosition(BAR, false, 0);
    pipeline.onOnset(onset(-0.5)); // 500 ms before the section
    pipeline.onOnset(onset(0.1));
    pipeline.onOnset(onset(2.5)); // 500 ms after the section end
    expect(matcher.pushed).toEqual([{ songMs: 2100, pass: 0 }]);
  });
});

describe('FreeRecorder', () => {
  class CountingFollower implements FollowerPort {
    position = 0;
    push(): { currentEventId: number | null; matched: boolean } {
      this.position += 1;
      return { currentEventId: this.position, matched: true };
    }
  }

  it('stamps detections relative to the start, latency compensated', () => {
    const follower = new CountingFollower();
    const rec = new FreeRecorder(follower, 20);
    expect(rec.push(onset(1))).toBeNull(); // not started
    rec.begin(10);
    expect(rec.push(onset(9.5))).toBeNull(); // before the start
    const first = rec.push(onset(10.52));
    expect(first?.timeMs).toBeCloseTo(500, 6);
    expect(first?.currentEventId).toBe(1);
    expect(first?.matched).toBe(true);
    expect(rec.lastOnsetSec).toBe(10.52);
    rec.markStop(11);
    expect(rec.push(onset(11.2))).toBeNull();
    expect(rec.detections.map((d) => Math.round(d.timeMs))).toEqual([500]);
    expect(rec.position).toBe(1);
  });
});
