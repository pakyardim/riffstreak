import { DEFAULT_MATCH_OPTIONS, type NoteResult } from '../types';
import { gradeTiming } from '../align/matching';
import { RealtimeMatcher } from '../align/realtime-matcher';
import { buildReport, timingTendencyOf } from './report';
import {
  makeDetection,
  makeReference,
  makeReportContext as reportContext,
  performRealtime,
  quarterNotes,
} from '../../test-fixtures/align-fixtures';

const options = { ...DEFAULT_MATCH_OPTIONS };

/** 8 bars of 4/4 quarter notes at 100 bpm. */
const song = makeReference({ bpm: 100, events: quarterNotes(32, [[40], [43], [45], [47], [50]]) });

function result(
  eventId: number,
  verdict: NoteResult['verdict'],
  offset: number | null,
  extra: Partial<NoteResult> = {}
): NoteResult {
  const e = song.events[eventId];
  return {
    eventId,
    barIndex: e.barIndex,
    playbackBarIndex: e.playbackBarIndex,
    beatId: e.beatId,
    pass: 0,
    verdict,
    timingOffsetMs: verdict === 'missed' ? null : offset,
    timingGrade: verdict === 'missed' || offset === null ? null : gradeTiming(offset, options),
    expectedMidi: e.notes.map((n) => n.midi),
    playedMidi: verdict === 'missed' ? null : e.notes.map((n) => n.midi),
    matchedNoteCount: verdict === 'hit' ? e.notes.length : 0,
    expectedNoteCount: e.notes.length,
    playedSongMs: verdict === 'missed' || offset === null ? null : e.timeMs + offset,
    ...extra,
  };
}

describe('buildReport', () => {
  it('reports a perfect performance as 100 %', () => {
    const m = new RealtimeMatcher(song);
    m.advanceTo(-500);
    for (const d of performRealtime(song)) m.push(d);
    m.advanceTo(song.totalMs + 1000);
    const report = buildReport(song, m.getResults(), reportContext({ extras: m.getExtras() }));
    expect(report).toMatchObject({
      version: 1,
      mode: 'realtime',
      totalNotes: 32,
      hits: 32,
      partialChords: 0,
      wrongPitch: 0,
      missed: 0,
      extras: 0,
      accuracyPct: 100,
      pitchAccuracyPct: 100,
      timingAccuracyPct: 100,
      meanOffsetMs: 0,
      meanAbsOffsetMs: 0,
      stdOffsetMs: 0,
      earlyPct: 0,
      latePct: 0,
      bestStreak: 32,
      tempoRatio: null,
      barRange: null,
      worstBars: [],
    });
    expect(report.bars).toHaveLength(8);
    expect(report.bars.every((b) => b.accuracyPct === 100 && b.tendency === 'steady')).toBe(true);
    expect(report.suggestions.map((s) => s.kind)).toEqual(['great-job']);
  });

  it('computes totals, shares, offsets and streaks exactly', () => {
    const results: NoteResult[] = [
      result(0, 'hit', 10),
      result(1, 'hit', -20),
      result(2, 'hit', 80), // late
      result(3, 'partial-chord', 5), // breaks the streak
      result(4, 'hit', -90), // early
      result(5, 'hit', 0),
      result(6, 'hit', 30),
      result(7, 'wrong-pitch', 12),
      result(8, 'missed', null),
      result(9, 'missed', null),
    ];
    const extras = [{ songMs: 100, midi: 50, pass: 0 }];
    const r = buildReport(song, results, reportContext({ extras }));
    const offsets = [10, -20, 80, -90, 0, 30];
    const meanOffset = offsets.reduce((a, b) => a + b, 0) / 6;
    const std = Math.sqrt(offsets.reduce((a, o) => a + (o - meanOffset) ** 2, 0) / 6);
    expect(r.totalNotes).toBe(10);
    expect(r.hits).toBe(6);
    expect(r.partialChords).toBe(1);
    expect(r.wrongPitch).toBe(1);
    expect(r.missed).toBe(2);
    expect(r.extras).toBe(1);
    expect(r.accuracyPct).toBeCloseTo(65, 9); // (6 + 0.5) / 10
    expect(r.pitchAccuracyPct).toBeCloseTo(81.25, 9); // 6.5 / 8 played
    expect(r.timingAccuracyPct).toBeCloseTo((4 / 6) * 100, 9);
    expect(r.earlyPct).toBeCloseTo((1 / 6) * 100, 9);
    expect(r.latePct).toBeCloseTo((1 / 6) * 100, 9);
    expect(r.meanOffsetMs).toBeCloseTo(meanOffset, 9);
    expect(r.meanAbsOffsetMs).toBeCloseTo(230 / 6, 9);
    expect(r.stdOffsetMs).toBeCloseTo(std, 9);
    expect(r.bestStreak).toBe(3);
    expect(r.results.map((x) => x.eventId)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('builds per-bar stats with tendencies and picks the worst bars', () => {
    const results: NoteResult[] = [
      // bar 0: perfect
      result(0, 'hit', 0),
      result(1, 'hit', 5),
      result(2, 'hit', -5),
      result(3, 'hit', 0),
      // bar 1: two misses, hits late
      result(4, 'hit', 40),
      result(5, 'missed', null),
      result(6, 'missed', null),
      result(7, 'hit', 30),
      // bar 2: one wrong pitch, early hits
      result(8, 'hit', -50),
      result(9, 'wrong-pitch', -10),
      result(10, 'hit', -30),
      result(11, 'hit', -40),
      // bar 3: only one note judged (excluded from worst bars)
      result(12, 'missed', null),
      // bar 4: all hits but one far off the beat
      result(16, 'hit', 0),
      result(17, 'hit', 120),
      result(18, 'hit', 0),
      result(19, 'hit', 0),
      // bar 5: partial chord
      result(20, 'partial-chord', 0),
      result(21, 'hit', 0),
    ];
    const r = buildReport(song, results, reportContext());
    const bar = (i: number) => r.bars.find((b) => b.barIndex === i);
    expect(r.bars.map((b) => b.barIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(bar(1)).toMatchObject({
      barNumber: 2,
      notes: 4,
      hits: 2,
      missed: 2,
      accuracyPct: 50,
      meanOffsetMs: 35,
      meanAbsOffsetMs: 35,
      tendency: 'late',
    });
    expect(bar(2)).toMatchObject({
      wrongPitch: 1,
      accuracyPct: 75,
      meanOffsetMs: -40,
      tendency: 'early',
    });
    expect(bar(3)).toMatchObject({ notes: 1, missed: 1, meanOffsetMs: null, tendency: null });
    expect(bar(5)).toMatchObject({ partial: 1, accuracyPct: 75 });
    expect(r.worstBars.map((b) => b.barIndex)).toEqual([1, 2, 5]);
  });

  it('merges repeated occurrences and loop passes by score bar index', () => {
    // Playback bars: A B A B C (bars 0-1 repeated once).
    const repeated = makeReference({
      bpm: 120,
      barOrder: [0, 1, 0, 1, 2],
      events: quarterNotes(20, [[40], [45]]),
    });
    const m = new RealtimeMatcher(repeated);
    for (let pass = 0; pass < 2; pass++) {
      m.startPass(pass);
      m.advanceTo(-500);
      for (const d of performRealtime(repeated, {
        skip: (e) => pass === 1 && e.playbackBarIndex === 2,
      })) {
        m.push(d);
      }
      m.advanceTo(repeated.totalMs + 500);
    }
    const r = buildReport(repeated, m.getResults(), reportContext({ passes: 2 }));
    expect(r.passes).toBe(2);
    expect(r.totalNotes).toBe(40);
    expect(r.bars.map((b) => [b.barIndex, b.notes, b.hits, b.missed])).toEqual([
      [0, 16, 12, 4],
      [1, 16, 16, 0],
      [2, 8, 8, 0],
    ]);
    expect(r.worstBars.map((b) => b.barIndex)).toEqual([0]);
  });

  it('derives the practiced bar range from the tick range', () => {
    const r = buildReport(
      song,
      [result(8, 'hit', 0)],
      reportContext({
        range: { startTick: 2 * 3840, endTick: 4 * 3840 },
      })
    );
    expect(r.barRange).toEqual([2, 3]);
  });

  it('flags a late tendency when everything is 50 ms late', () => {
    const m = new RealtimeMatcher(song);
    m.advanceTo(-500);
    for (const d of performRealtime(song, { offsetRealMs: 50 })) m.push(d);
    m.advanceTo(song.totalMs + 1000);
    const r = buildReport(song, m.getResults(), reportContext());
    expect(r.meanOffsetMs).toBeCloseTo(50, 9);
    expect(r.bars.every((b) => b.tendency === 'late')).toBe(true);
    expect(r.timingAccuracyPct).toBe(100); // still inside the good window
    expect(r.suggestions.some((s) => s.kind === 'timing-late')).toBe(true);
    expect(r.suggestions.some((s) => s.kind === 'calibrate')).toBe(false);
  });

  it('scales offsets at speed 0.5 and suggests speeding up when accurate', () => {
    const m = new RealtimeMatcher(song, { speed: 0.5 });
    m.advanceTo(-500);
    // 10 song ms late at half speed = 20 real ms.
    for (const d of performRealtime(song, { offsetRealMs: 20, speed: 0.5 })) m.push(d);
    m.advanceTo(song.totalMs + 1000);
    const r = buildReport(
      song,
      m.getResults(),
      reportContext({ speed: 0.5, options: { ...options, speed: 0.5 } })
    );
    expect(r.meanOffsetMs).toBeCloseTo(20, 9);
    expect(r.speed).toBe(0.5);
    const speedUp = r.suggestions.find((s) => s.kind === 'speed-up');
    expect(speedUp?.recommendedSpeed).toBe(0.6);
    expect(r.suggestions[0].kind).toBe('speed-up');
  });

  it('counts every loop pass', () => {
    const m = new RealtimeMatcher(song);
    const range = { startTick: 4 * 3840, endTick: 6 * 3840 }; // bars 5-6
    m.setRange(range);
    const loopEvents = song.events.filter(
      (e) => e.tick >= range.startTick && e.tick < range.endTick
    );
    for (let pass = 0; pass < 3; pass++) {
      m.startPass(pass);
      m.advanceTo(loopEvents[0].timeMs - 200);
      for (const d of performRealtime(song, { events: loopEvents, offsetRealMs: pass * 10 })) {
        m.push(d);
      }
      m.advanceTo(loopEvents[loopEvents.length - 1].timeMs + 400);
    }
    m.push(makeDetection(loopEvents[0].timeMs + 1, [41])); // stray note after the last pass
    const r = buildReport(
      song,
      m.getResults(),
      reportContext({ passes: 3, range, extras: m.getExtras() })
    );
    expect(r.totalNotes).toBe(24);
    expect(r.hits).toBe(24);
    expect(r.passes).toBe(3);
    expect(r.barRange).toEqual([4, 5]);
    expect(r.bars.map((b) => [b.barIndex, b.notes])).toEqual([
      [4, 12],
      [5, 12],
    ]);
    expect(r.meanOffsetMs).toBeCloseTo(10, 9);
    expect(r.bestStreak).toBe(24);
  });

  it('handles an empty session', () => {
    const r = buildReport(song, [], reportContext());
    expect(r).toMatchObject({
      totalNotes: 0,
      accuracyPct: 0,
      pitchAccuracyPct: 0,
      timingAccuracyPct: 0,
      meanOffsetMs: null,
      stdOffsetMs: null,
      bestStreak: 0,
      bars: [],
      worstBars: [],
      suggestions: [],
    });
  });

  it('maps mean offsets to tendencies with a ±20 ms dead band', () => {
    expect(timingTendencyOf(null)).toBeNull();
    expect(timingTendencyOf(-21)).toBe('early');
    expect(timingTendencyOf(20)).toBe('steady');
    expect(timingTendencyOf(25)).toBe('late');
  });
});
