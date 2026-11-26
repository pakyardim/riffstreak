import { describe, expect, it } from 'vitest';
import {
  compactReportForSave,
  countInUpperBoundMs,
  isFalseStart,
  MAX_SAVED_RESULTS,
  resetPlayerAfterAbortedCountIn,
  resolveStartTick,
  trimTrailingMisses,
  snapReportedTick,
  startTimeoutSec,
} from './session-helpers';
import type { CountInPlayer } from './session-helpers';
import type {
  ExpectedEvent,
  NoteResult,
  ReferenceBar,
  ReferenceTrack,
  SessionReport,
  TickRange,
} from '@riffstreak/practice-engine';

const BAR = 3840;

function bar(index: number, timeSignature: [number, number] = [4, 4], bpm = 120): ReferenceBar {
  return {
    index,
    barIndex: index,
    barNumber: index + 1,
    startTick: index * BAR,
    endTick: (index + 1) * BAR,
    startMs: 0,
    endMs: 0,
    timeSignature,
    bpm,
  };
}

function event(id: number, tick: number): ExpectedEvent {
  return {
    id,
    tick,
    durationTicks: 240,
    timeMs: 0,
    durationMs: 0,
    barIndex: Math.floor(tick / BAR),
    playbackBarIndex: Math.floor(tick / BAR),
    beatId: id,
    notes: [],
    isLegato: false,
    isPercussive: false,
  };
}

/** Two 4/4 bars of 16ths at 120 bpm. */
function reference(): Pick<ReferenceTrack, 'events' | 'bars' | 'tempoMap'> {
  return {
    events: Array.from({ length: 32 }, (_, i) => event(i, i * 240)),
    bars: [bar(0), bar(1)],
    tempoMap: { ppq: 960, points: [{ tick: 0, bpm: 120, ms: 0 }] },
  };
}

describe('start tick', () => {
  const ref = reference();

  it('snaps alphaTab positions (reported one tick late) back onto the note', () => {
    expect(snapReportedTick(1, ref)).toBe(0);
    expect(snapReportedTick(0, ref)).toBe(0);
    expect(snapReportedTick(961, ref)).toBe(960);
    expect(snapReportedTick(962, ref)).toBe(960);
    // Exact (locally cached) positions stay where they are.
    expect(snapReportedTick(960, ref)).toBe(960);
    expect(snapReportedTick(Number.NaN, ref)).toBe(0);
  });

  it('removes the extra tick between notes', () => {
    expect(snapReportedTick(1000, ref)).toBe(999);
  });

  it('uses the section start, otherwise the snapped cursor, and restarts past the last note', () => {
    const range: TickRange = { startTick: BAR, endTick: 2 * BAR };
    expect(resolveStartTick(5000, ref, range)).toBe(BAR);
    expect(resolveStartTick(1, ref, null)).toBe(0);
    expect(resolveStartTick(241, ref, null)).toBe(240);
    const last = ref.events[ref.events.length - 1];
    expect(resolveStartTick(last.tick + 1, ref, null)).toBe(last.tick);
    expect(resolveStartTick(last.tick + 200, ref, null)).toBe(0);
  });
});

describe('start timeout', () => {
  it('allows up to 2 * numerator - 1 clicks of one denominator unit', () => {
    const ref = reference();
    // 4/4 at 120 bpm: 7 quarter-note clicks = 3.5 s.
    expect(countInUpperBoundMs(ref, BAR + 2880)).toBeCloseTo(3500);
    expect(startTimeoutSec(ref, BAR + 2880, 0.25)).toBeCloseTo(3.5 / 0.25 + 6);
  });

  it('uses half-note clicks in 2/2 and the slower of the start bar and the first bar', () => {
    const cut: Pick<ReferenceTrack, 'bars' | 'tempoMap'> = {
      bars: [bar(0, [2, 2], 100), bar(1, [2, 2], 100)],
      tempoMap: { ppq: 960, points: [{ tick: 0, bpm: 100, ms: 0 }] },
    };
    // 3 half-note clicks at 100 bpm = 3.6 s.
    expect(countInUpperBoundMs(cut, BAR + 1920)).toBeCloseTo(3600);
    const slowStart: Pick<ReferenceTrack, 'bars' | 'tempoMap'> = {
      bars: [bar(0, [4, 4], 60), bar(1, [4, 4], 120)],
      tempoMap: {
        ppq: 960,
        points: [
          { tick: 0, bpm: 60, ms: 0 },
          { tick: BAR, bpm: 120, ms: 4000 },
        ],
      },
    };
    expect(countInUpperBoundMs(slowStart, BAR)).toBeCloseTo(7000);
  });
});

describe('aborted count-in', () => {
  function fakePlayer(
    countInVolume: number,
    range: TickRange | null
  ): CountInPlayer & {
    calls: string[];
  } {
    const calls: string[] = [];
    let current = range;
    return {
      calls,
      countInVolume,
      get playbackRange() {
        return current;
      },
      set playbackRange(v: TickRange | null) {
        calls.push(`range ${v ? `${v.startTick}-${v.endTick}` : 'null'}`);
        current = v;
      },
      loadMidiForScore() {
        calls.push('reload');
        current = null; // a reloaded sequencer has no range
      },
    };
  }

  it('reloads the MIDI and re-applies the playback range', () => {
    const p = fakePlayer(1, { startTick: 100, endTick: 200 });
    expect(resetPlayerAfterAbortedCountIn(p)).toBe(true);
    expect(p.calls).toEqual(['reload', 'range 100-200']);
  });

  it('skips the reload when count-in is off', () => {
    const p = fakePlayer(0, null);
    expect(resetPlayerAfterAbortedCountIn(p)).toBe(false);
    expect(p.calls).toEqual([]);
  });
});

describe('saved report size', () => {
  function result(i: number, pass: number): NoteResult {
    return {
      eventId: i % 64,
      barIndex: Math.floor((i % 64) / 8),
      playbackBarIndex: Math.floor((i % 64) / 8),
      beatId: i % 64,
      pass,
      verdict: 'hit',
      timingOffsetMs: 12.345678901,
      timingGrade: 'good',
      expectedMidi: [40, 47, 52],
      playedMidi: [40, 47, 52],
      matchedNoteCount: 3,
      expectedNoteCount: 3,
      playedSongMs: 123456.789012,
    };
  }

  function report(results: NoteResult[]): SessionReport {
    return {
      version: 1,
      mode: 'realtime',
      trackIndex: 0,
      speed: 1,
      barRange: [0, 7],
      startedAt: '2026-11-26T10:00:00.000Z',
      durationMs: 3_600_000,
      passes: Math.max(1, ...results.map((r) => r.pass + 1)),
      totalNotes: results.length,
      hits: results.length,
      partialChords: 0,
      wrongPitch: 0,
      missed: 0,
      extras: 0,
      accuracyPct: 100,
      pitchAccuracyPct: 100,
      timingAccuracyPct: 100,
      meanOffsetMs: 12,
      meanAbsOffsetMs: 12,
      stdOffsetMs: 0,
      earlyPct: 0,
      latePct: 0,
      bestStreak: results.length,
      tempoRatio: null,
      bars: [],
      worstBars: [],
      suggestions: [],
      results,
    };
  }

  it('keeps an hour-long loop session far below the 10 MB body limit', () => {
    // ~95 minutes at 8 notes/s: over 10 MB of results before compaction.
    const results = Array.from({ length: 45_000 }, (_, i) => result(i, Math.floor(i / 64)));
    const full = report(results);
    expect(JSON.stringify(full).length).toBeGreaterThan(10 * 1024 * 1024);

    const saved = compactReportForSave(full);
    expect(saved.results).toHaveLength(MAX_SAVED_RESULTS);
    // Latest passes are kept.
    expect(saved.results[saved.results.length - 1]).toBe(results[results.length - 1]);
    expect(saved.results[0]).toBe(results[results.length - MAX_SAVED_RESULTS]);
    // Totals computed from every result are untouched.
    expect(saved.totalNotes).toBe(45_000);
    expect(saved.accuracyPct).toBe(full.accuracyPct);
    expect(JSON.stringify(saved).length).toBeLessThan(2 * 1024 * 1024);
    // The report shown in the app keeps everything.
    expect(full.results).toHaveLength(45_000);
  });

  it('leaves normal reports as they are', () => {
    const small = report([result(0, 0), result(1, 0)]);
    expect(compactReportForSave(small)).toBe(small);
  });
});

describe('isFalseStart', () => {
  it('skips the report for a few seconds or a few notes', () => {
    expect(isFalseStart(3000, 20)).toBe(true);
    expect(isFalseStart(30_000, 2)).toBe(true);
    expect(isFalseStart(0, 0)).toBe(true);
  });

  it('keeps a real take', () => {
    expect(isFalseStart(8000, 4)).toBe(false);
    expect(isFalseStart(45_000, 60)).toBe(false);
  });
});

describe('trimTrailingMisses', () => {
  const note = (pass: number, eventId: number, verdict: NoteResult['verdict']): NoteResult => ({
    eventId,
    barIndex: 0,
    playbackBarIndex: 0,
    beatId: eventId,
    pass,
    verdict,
    timingOffsetMs: verdict === 'missed' ? null : 0,
    timingGrade: null,
    expectedMidi: [40],
    playedMidi: verdict === 'missed' ? null : [40],
    matchedNoteCount: verdict === 'missed' ? 0 : 1,
    expectedNoteCount: 1,
    playedSongMs: null,
  });

  it('drops the missed notes after the last played one (stopped late)', () => {
    const out = trimTrailingMisses([
      note(0, 0, 'hit'),
      note(0, 1, 'missed'),
      note(0, 2, 'wrong-pitch'),
      note(0, 3, 'missed'),
      note(0, 4, 'missed'),
    ]);
    expect(out.dropped).toBe(2);
    expect(out.results.map((r) => r.eventId)).toEqual([0, 1, 2]);
  });

  it('uses playback order across loop passes', () => {
    const out = trimTrailingMisses([
      note(1, 0, 'missed'),
      note(0, 5, 'hit'),
      note(1, 1, 'missed'),
      note(0, 6, 'missed'),
    ]);
    expect(out.results.map((r) => `${r.pass}:${r.eventId}`)).toEqual(['0:5']);
  });

  it('returns nothing when nothing was played and keeps a fully played take', () => {
    expect(trimTrailingMisses([note(0, 0, 'missed')]).results).toEqual([]);
    expect(trimTrailingMisses([note(0, 0, 'hit'), note(0, 1, 'hit')]).dropped).toBe(0);
  });
});
