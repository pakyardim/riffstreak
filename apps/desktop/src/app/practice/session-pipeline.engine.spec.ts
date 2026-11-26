/**
 * The realtime pipeline wired to the real engine (RealtimeMatcher, SongClock, reference timeline,
 * report), driven by a simulated alphaTab player and a simulated analysis worker.
 */
import {
  barRangeToTickRange,
  buildCalibrationScore,
  buildReference,
  buildReport,
  DEFAULT_MATCH_OPTIONS,
  msToTick,
  RealtimeMatcher,
  SALIENCE_MIN_MIDI,
  SALIENCE_SIZE,
  SongClock,
  tickToMs,
} from '@riffstreak/practice-engine';
import { describe, expect, it } from 'vitest';
import { RealtimePipeline } from './session-pipeline';
import type {
  DetectedOnset,
  NoteResult,
  ReferenceTrack,
  TickRange,
} from '@riffstreak/practice-engine';

function guitarOnset(timeSec: number, midi: number): DetectedOnset {
  const salience = new Array<number>(SALIENCE_SIZE).fill(0);
  salience[midi - SALIENCE_MIN_MIDI] = 1;
  return {
    timeSec,
    kind: 'attack',
    strength: 1,
    pitchMidi: midi,
    pitchConfidence: 0.95,
    salience,
    rmsDb: -18,
  };
}

interface Played {
  /** Input-clock time the note was struck (as heard), before input latency. */
  strikeSec: number;
  midi: number;
}

interface SimOptions {
  ref: ReferenceTrack;
  range: TickRange | null;
  looping: boolean;
  passes: number;
  /** Input-clock time the song (range start) is heard. */
  t0: number;
  latencyMs: number;
  /** How long after the strike the worker reports the onset. */
  analyzerDelaySec: number;
  /** Notes the user plays, given the pass and the expected song ms. Return null to skip. */
  play: (pass: number, songMs: number, midi: number) => number | null;
  /** The user presses Stop this many ms into the take. */
  stopAtMs?: number;
}

/** Runs a take: positions every 50 ms, ticks every 40 ms, onsets delivered on arrival. */
function simulate(o: SimOptions): { pipeline: RealtimePipeline; live: NoteResult[] } {
  const startTick = o.range?.startTick ?? 0;
  const endTick = o.range?.endTick ?? o.ref.totalTicks;
  const startMs = tickToMs(o.ref.tempoMap, startTick);
  const endMs = tickToMs(o.ref.tempoMap, endTick);
  const passMs = endMs - startMs;
  const pipeline = new RealtimePipeline({
    totalTicks: o.ref.totalTicks,
    matcher: new RealtimeMatcher(o.ref, DEFAULT_MATCH_OPTIONS),
    createClock: () => new SongClock(),
    tickToMs: (t) => tickToMs(o.ref.tempoMap, t),
    msToTick: (ms) => msToTick(o.ref.tempoMap, ms),
    range: o.range,
    startTick,
    looping: o.looping,
    speed: 1,
    latencyMs: o.latencyMs,
    hitWindowMs: DEFAULT_MATCH_OPTIONS.hitWindowMs,
  });

  const played: Played[] = [];
  const events = o.ref.events.filter((e) => e.tick >= startTick && e.tick < endTick);
  for (let pass = 0; pass < o.passes; pass++) {
    for (const e of events) {
      const midi = e.notes[0]?.midi ?? 40;
      const offset = o.play(pass, e.timeMs, midi);
      if (offset != null) {
        played.push({
          strikeSec: o.t0 + (pass * passMs + (e.timeMs - startMs) + offset) / 1000,
          midi,
        });
      }
    }
  }
  const arrivals = played
    .map((p) => ({
      at: p.strikeSec + o.latencyMs / 1000 + o.analyzerDelaySec,
      onset: guitarOnset(p.strikeSec + o.latencyMs / 1000, p.midi),
    }))
    .sort((a, b) => a.at - b.at);

  const live: NoteResult[] = [];
  const total = o.passes * passMs;
  let nextArrival = 0;
  let lastTick = -1;
  const deliver = (now: number): void => {
    while (nextArrival < arrivals.length && arrivals[nextArrival].at <= now) {
      live.push(...pipeline.onOnset(arrivals[nextArrival].onset));
      nextArrival++;
    }
  };
  for (let ms = 0; ms <= total + 400; ms += 10) {
    const now = o.t0 + ms / 1000;
    deliver(now);
    if (o.stopAtMs != null && ms >= o.stopAtMs) {
      pipeline.markStop(now);
      // keep the worker running while in-flight detections settle, like the hook does
      deliver(now + pipeline.settleDelayMs / 1000);
      break;
    }
    if (ms % 50 === 0 && ms < total) {
      const pass = Math.floor(ms / passMs);
      const songMs = startMs + (ms - pass * passMs);
      const tick = Math.round(msToTick(o.ref.tempoMap, songMs));
      // A loop wrap is reported as a seek back to the range start.
      const isSeek = lastTick >= 0 && tick < lastTick;
      live.push(...pipeline.onPosition(isSeek ? startTick : tick, isSeek, now).results);
      lastTick = tick;
    }
    if (ms % 40 === 0) {
      live.push(...pipeline.tick(now));
    }
  }
  return { pipeline, live };
}

describe('RealtimePipeline with the practice engine', () => {
  const score = buildCalibrationScore(80, 4);
  const ref = buildReference(score, 0);

  it('judges a clean take through latency and analyzer delay as all hits', () => {
    const { pipeline } = simulate({
      ref,
      range: null,
      looping: false,
      passes: 1,
      t0: 5,
      latencyMs: 30,
      analyzerDelaySec: 0.05,
      play: () => 0,
    });
    const done = pipeline.finish('ended');
    expect(done.results).toHaveLength(ref.events.length);
    expect(done.results.every((r) => r.verdict === 'hit')).toBe(true);
    for (const r of done.results) {
      expect(Math.abs(r.timingOffsetMs ?? 999)).toBeLessThan(15);
    }
    expect(done.coveredRange).toEqual({ startTick: 0, endTick: ref.totalTicks });

    const report = buildReport(ref, done.results, {
      mode: 'realtime',
      trackIndex: 0,
      speed: 1,
      range: null,
      startedAt: new Date(0).toISOString(),
      durationMs: 12000,
      passes: done.passes,
      extras: done.extras,
      tempoRatio: null,
      options: DEFAULT_MATCH_OPTIONS,
    });
    expect(report.accuracyPct).toBe(100);
    expect(report.totalNotes).toBe(ref.events.length);
  });

  it('counts each loop pass and keeps a late last note in the pass it belongs to', () => {
    const range = barRangeToTickRange(ref, 0, 1);
    const lastEventMs = Math.max(
      ...ref.events.filter((e) => e.tick < range.endTick).map((e) => e.timeMs)
    );
    const { pipeline } = simulate({
      ref,
      range,
      looping: true,
      passes: 2,
      t0: 2,
      latencyMs: 20,
      analyzerDelaySec: 0.06,
      // pass 0: the last note of the loop is 60 ms late (its detection arrives after the wrap);
      // pass 1: the first note is skipped.
      play: (pass, songMs) => {
        if (pass === 0 && songMs === lastEventMs) {
          return 60;
        }
        if (pass === 1 && songMs === 0) {
          return null;
        }
        return 0;
      },
    });
    const done = pipeline.finish('ended');
    const perPass = (p: number): NoteResult[] => done.results.filter((r) => r.pass === p);
    expect(done.passes).toBe(2);
    expect(perPass(0)).toHaveLength(8);
    expect(perPass(1)).toHaveLength(8);
    expect(perPass(0).every((r) => r.verdict === 'hit')).toBe(true);
    const late = perPass(0).find(
      (r) => r.playedSongMs != null && r.eventId === perPass(0).at(-1)?.eventId
    );
    expect(late?.timingOffsetMs).toBeGreaterThan(40);
    expect(perPass(1).filter((r) => r.verdict === 'missed')).toHaveLength(1);
    expect(perPass(1).filter((r) => r.verdict === 'hit')).toHaveLength(7);
    expect(done.coveredRange).toEqual(range);
  });

  it('only judges the part that was reached when the user stops early', () => {
    // 80 bpm: notes every 750 ms; Stop at 2.9 s -> 4 notes were due.
    const { pipeline } = simulate({
      ref,
      range: null,
      looping: false,
      passes: 1,
      t0: 1,
      latencyMs: 25,
      analyzerDelaySec: 0.05,
      play: () => 0,
      stopAtMs: 2900,
    });
    const done = pipeline.finish('stopped');
    expect(done.results).toHaveLength(4);
    expect(done.results.every((r) => r.verdict === 'hit')).toBe(true);
    expect(done.coveredRange?.startTick).toBe(0);
    expect(done.coveredRange?.endTick).toBe(Math.round(msToTick(ref.tempoMap, 2900)));
  });
});
