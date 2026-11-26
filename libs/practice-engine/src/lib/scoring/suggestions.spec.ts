import {
  type MatchOptions,
  type ReferenceTrack,
  type SessionReport,
  type Suggestion,
} from '../types';
import { RealtimeMatcher } from '../align/realtime-matcher';
import { alignOffline } from '../align/offline-aligner';
import { buildReport } from './report';
import { buildSuggestions } from './suggestions';
import {
  makeReference,
  makeReportContext,
  melody,
  performFree,
  performRealtime,
  quarterNotes,
  type RealtimePerformance,
  seededRandom,
} from '../../test-fixtures/align-fixtures';

/** 8 bars of 4/4 quarter notes at 100 bpm (600 ms per beat). */
const song = makeReference({ bpm: 100, events: quarterNotes(32, [[40], [43], [45], [47], [50]]) });

function realtimeReport(
  ref: ReferenceTrack,
  perf: RealtimePerformance = {},
  options: Partial<MatchOptions> = {}
): SessionReport {
  const speed = options.speed ?? 1;
  const m = new RealtimeMatcher(ref, options);
  m.advanceTo(-1000);
  for (const d of performRealtime(ref, { ...perf, speed })) {
    m.advanceTo(d.songMs - 1);
    m.push(d);
  }
  m.advanceTo(ref.totalMs + 2000);
  return buildReport(
    ref,
    m.getResults(),
    makeReportContext({ speed, extras: m.getExtras(), options: { ...m.options } })
  );
}

const kinds = (s: Suggestion[]): string[] => s.map((x) => x.kind);

describe('buildSuggestions', () => {
  it('says great job for a perfect run at full speed', () => {
    const r = realtimeReport(song);
    expect(r.suggestions).toHaveLength(1);
    expect(r.suggestions[0]).toMatchObject({ kind: 'great-job', severity: 'info' });
    expect(r.suggestions[0].detail).toContain('100% accuracy');
  });

  it('suggests timing work for a player who is 50 ms late everywhere', () => {
    const r = realtimeReport(song, { offsetRealMs: 50 });
    const late = r.suggestions.find((s) => s.kind === 'timing-late');
    expect(late).toBeDefined();
    expect(late?.detail).toContain('50 ms behind the beat');
    expect(kinds(r.suggestions)).not.toContain('calibrate');
    expect(kinds(r.suggestions).indexOf('timing-late')).toBeLessThan(
      kinds(r.suggestions).indexOf('great-job')
    );
  });

  it('suggests latency calibration for a constant 120 ms lag with low spread', () => {
    const rnd = seededRandom(4);
    const r = realtimeReport(song, { offsetRealMs: () => 120 + (rnd() - 0.5) * 16 });
    expect(r.latePct).toBe(100);
    expect(r.suggestions[0]).toMatchObject({ kind: 'calibrate', severity: 'warn' });
    expect(r.suggestions[0].detail).toMatch(/about 12\d ms late/);
    expect(kinds(r.suggestions)).not.toContain('timing-late');
    expect(kinds(r.suggestions)).not.toContain('loop-section');
    expect(kinds(r.suggestions)).not.toContain('timing-inconsistent');
  });

  it('suggests calibration when notes are heard but nearly none land in the window', () => {
    const r = realtimeReport(song, { offsetRealMs: 400 });
    expect(r.missed).toBe(32);
    expect(r.extras).toBe(32);
    expect(r.suggestions[0].kind).toBe('calibrate');
  });

  it('suggests looping bars 5–6 when the misses are there', () => {
    const r = realtimeReport(song, { skip: (e) => e.barIndex === 4 || e.barIndex === 5 });
    expect(r.accuracyPct).toBe(75);
    const loop = r.suggestions[0];
    expect(loop.kind).toBe('loop-section');
    expect(loop.barRange).toEqual([4, 5]);
    expect(loop.recommendedSpeed).toBeLessThanOrEqual(0.85);
    expect(loop.recommendedSpeed).toBeGreaterThanOrEqual(0.7);
    expect(loop.title).toContain('bars 5–6');
    expect(loop.detail).toContain('8 missed');
    expect(r.worstBars.map((b) => b.barIndex)).toEqual([4, 5]);
  });

  it('recommends a loop speed below the current one when already slowed down', () => {
    const r = realtimeReport(song, { skip: (e) => e.barIndex === 2 }, { speed: 0.6 });
    const loop = r.suggestions.find((s) => s.kind === 'loop-section');
    expect(loop?.barRange).toEqual([2, 2]);
    expect(loop?.recommendedSpeed).toBe(0.5);
  });

  it('suggests speeding up by 10 % at 95 %+ accuracy below full speed', () => {
    const r = realtimeReport(song, {}, { speed: 0.75 });
    expect(r.suggestions[0]).toMatchObject({ kind: 'speed-up', recommendedSpeed: 0.85 });
    expect(r.suggestions[0].detail).toContain('75% speed');
  });

  it('suggests slowing down when mistakes are spread everywhere', () => {
    const r = realtimeReport(song, {
      pitches: (e, i) => (i % 2 === 0 ? [e.notes[0].midi + 1] : [e.notes[0].midi]),
    });
    expect(r.accuracyPct).toBe(50);
    const slow = r.suggestions.find((s) => s.kind === 'slow-down');
    expect(slow?.recommendedSpeed).toBe(0.8);
    expect(kinds(r.suggestions)).toContain('pitch');
  });

  it('explains consistent octave errors', () => {
    const r = realtimeReport(song, {
      pitches: (e, i) => (i % 4 === 1 ? [e.notes[0].midi + 12] : [e.notes[0].midi]),
    });
    const pitch = r.suggestions.find((s) => s.kind === 'pitch');
    expect(pitch?.detail).toContain('8 of 32 single notes (25%)');
    expect(pitch?.detail).toContain('the right note an octave up');
  });

  it('flags chords that are missing notes, with the bars where it happens', () => {
    const chords = makeReference({
      bpm: 100,
      events: quarterNotes(32, [
        [40, 47, 52],
        [45, 52, 57],
        [43, 47, 50, 55],
      ]),
    });
    const r = realtimeReport(chords, {
      pitches: (e) =>
        e.barIndex === 2 || e.barIndex === 3
          ? [e.notes[e.notes.length - 1].midi]
          : e.notes.map((n) => n.midi),
    });
    expect(r.partialChords).toBe(8);
    const chord = r.suggestions.find((s) => s.kind === 'chords');
    expect(chord).toBeDefined();
    expect(chord?.barRange).toEqual([2, 3]);
    expect(chord?.detail).toContain('8 of 32 chords');
    expect(chord?.recommendedSpeed).toBe(0.8);
  });

  it('flags hammer-ons that are not heard', () => {
    const legato = makeReference({
      bpm: 90,
      events: Array.from({ length: 16 }, (_, k) => [
        { beat: k * 2, midi: [45], durationBeats: 1 },
        { beat: k * 2 + 1, midi: [47], durationBeats: 1, legato: true },
      ]).flat(),
    });
    const r = realtimeReport(legato, { skip: (e, i) => e.isLegato && i % 4 === 1 });
    const s = r.suggestions.find((x) => x.kind === 'legato');
    expect(s).toBeDefined();
    expect(s?.detail).toContain('8 of 16 hammer-on / pull-off notes');
  });

  it('detects gradual rushing in realtime mode', () => {
    // Offsets drift from +10 ms to -70 ms over the song.
    const r = realtimeReport(song, { offsetRealMs: (_e, i) => 10 - (80 * i) / 31 });
    const drift = r.suggestions.find((s) => s.kind === 'tempo-drift');
    expect(drift?.title).toBe('You gradually sped up');
    expect(drift?.detail).toContain('from +10 ms to -70 ms');
    expect(kinds(r.suggestions)).toContain('timing-early');
  });

  it('flags rushing in a section with a bar range', () => {
    const r = realtimeReport(song, {
      offsetRealMs: (e) => (e.barIndex >= 5 ? -45 : 0),
    });
    const early = r.suggestions.find((s) => s.kind === 'timing-early');
    expect(early?.barRange).toEqual([5, 7]);
    expect(early?.detail).toContain('bars 6–8 by ~45 ms');
    // A step change is not gradual drift.
    expect(kinds(r.suggestions)).not.toContain('tempo-drift');
  });

  it('flags inconsistent timing', () => {
    const r = realtimeReport(song, { offsetRealMs: (_e, i) => ((i * 37) % 200) - 100 });
    expect(r.stdOffsetMs).toBeGreaterThan(45);
    const s = r.suggestions.find((x) => x.kind === 'timing-inconsistent');
    expect(s).toBeDefined();
    expect(s?.recommendedSpeed).toBe(0.9);
    // Random scatter must not be reported as a rushing / dragging section.
    expect(kinds(r.suggestions)).not.toContain('timing-early');
    expect(kinds(r.suggestions)).not.toContain('timing-late');
  });

  it('never returns more than 5 suggestions and orders them by importance', () => {
    const rnd = seededRandom(99);
    const chords = makeReference({
      bpm: 100,
      events: Array.from({ length: 40 }, (_, k) =>
        k % 2 === 0
          ? { beat: k, midi: [40, 47, 52] }
          : { beat: k, midi: [47], legato: true, durationBeats: 1 }
      ),
    });
    const r = realtimeReport(chords, {
      offsetRealMs: () => (rnd() - 0.5) * 220,
      skip: (e, i) => (e.isLegato && i % 3 !== 0) || (e.barIndex === 3 && i % 2 === 0),
      pitches: (e, i) =>
        i % 4 === 0 ? [e.notes[0].midi] : e.notes.map((n) => n.midi + (i % 3 === 0 ? 1 : 0)),
    });
    expect(r.suggestions.length).toBeLessThanOrEqual(5);
    expect(r.suggestions.length).toBeGreaterThanOrEqual(3);
    expect(new Set(kinds(r.suggestions)).size).toBe(r.suggestions.length);
    for (const s of r.suggestions) {
      expect(s.title.length).toBeGreaterThan(0);
      expect(s.detail).toMatch(/\d/); // concrete numbers
    }
  });

  describe('free mode', () => {
    const tune = makeReference({ bpm: 120, events: melody(64, 11) });

    function freeReport(perf: Parameters<typeof performFree>[1]): SessionReport {
      const { results, extras, tempoRatio } = alignOffline(
        tune.events,
        performFree(tune.events, perf)
      );
      return buildReport(tune, results, makeReportContext({ mode: 'free', extras, tempoRatio }));
    }

    it('does not penalise playing 20 % slower and suggests pushing the tempo', () => {
      const r = freeReport({ stretch: 1.25, jitterMs: 10 });
      expect(r.accuracyPct).toBe(100);
      expect(r.timingAccuracyPct).toBe(100);
      expect(r.tempoRatio).toBeCloseTo(0.8, 1);
      expect(r.suggestions[0]).toMatchObject({ kind: 'speed-up', recommendedSpeed: 0.9 });
      expect(r.suggestions[0].detail).toContain('80% of the song tempo');
    });

    it('says great job at (or above) the reference tempo', () => {
      const r = freeReport({ stretch: 0.95, jitterMs: 10 });
      expect(kinds(r.suggestions)).toEqual(['great-job']);
    });

    it('reports a gradual tempo increase', () => {
      const span = tune.events[tune.events.length - 1].timeMs - tune.events[0].timeMs;
      const stretch = (x: number): number => (span / 0.25) * Math.log(1 + (0.25 * x) / span);
      const r = freeReport({ stretch, jitterMs: 6 });
      expect(r.timingAccuracyPct).toBeGreaterThanOrEqual(95);
      const drift = r.suggestions.find((s) => s.kind === 'tempo-drift');
      expect(drift?.title).toBe('You sped up as you went');
      expect(drift?.detail).toMatch(/rose by about 1\d%/);
    });

    it('reports missing and extra notes', () => {
      const r = freeReport({ stretch: 1.1, jitterMs: 10, skip: (e) => e.barIndex === 3 });
      expect(r.missed).toBe(8);
      expect(r.suggestions[0]).toMatchObject({ kind: 'loop-section', barRange: [3, 3] });
    });
  });

  it('works on a report built by hand', () => {
    const report = realtimeReport(song, { skip: (e) => e.barIndex === 7 });
    const { suggestions, ...rest } = report;
    expect(buildSuggestions(rest, song)).toEqual(suggestions);
  });
});
