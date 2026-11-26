import { DEFAULT_MATCH_OPTIONS, type NoteResult } from '../types';
import { alignOffline, type OfflineDetection } from './offline-aligner';
import {
  makeOnset,
  makeReference,
  melody,
  performFree,
  quarterNotes,
  seededRandom,
} from '../../test-fixtures/align-fixtures';

const good = DEFAULT_MATCH_OPTIONS.goodWindowMs;

function summary(results: NoteResult[]) {
  const hits = results.filter((r) => r.verdict === 'hit');
  const onTime = hits.filter((r) => Math.abs(r.timingOffsetMs ?? Infinity) <= good);
  return {
    hits: hits.length,
    missed: results.filter((r) => r.verdict === 'missed').length,
    wrong: results.filter((r) => r.verdict === 'wrong-pitch').length,
    timingAccuracy: hits.length > 0 ? onTime.length / hits.length : 0,
    maxAbsOffset: Math.max(0, ...hits.map((r) => Math.abs(r.timingOffsetMs ?? 0))),
  };
}

describe('alignOffline', () => {
  // 64 beats of eighth notes at 120 bpm = 128 notes over 32 s.
  const ref = makeReference({ bpm: 120, events: melody(64, 11) });
  const events = ref.events;

  it('aligns a clean take at the reference tempo', () => {
    const { results, extras, tempoRatio } = alignOffline(events, performFree(events));
    expect(results).toHaveLength(events.length);
    expect(summary(results)).toMatchObject({ hits: events.length, missed: 0, wrong: 0 });
    expect(summary(results).maxAbsOffset).toBeLessThan(1);
    expect(extras).toHaveLength(0);
    expect(tempoRatio).toBeCloseTo(1, 3);
    expect(results.every((r) => r.pass === 0)).toBe(true);
    // playedSongMs maps back onto the song timeline.
    for (const r of results) {
      expect(r.playedSongMs as number).toBeCloseTo(events[r.eventId].timeMs, 0);
    }
  });

  it('does not penalise a steady player who is 20 % slower', () => {
    const dets = performFree(events, { stretch: 1.25, jitterMs: 12, seed: 5 });
    const { results, extras, tempoRatio } = alignOffline(events, dets);
    const s = summary(results);
    expect(s.hits).toBe(events.length);
    expect(s.timingAccuracy).toBe(1);
    expect(s.maxAbsOffset).toBeLessThan(30);
    expect(extras).toHaveLength(0);
    expect(tempoRatio).toBeGreaterThan(0.78);
    expect(tempoRatio).toBeLessThan(0.82);
  });

  it('handles a faster player', () => {
    const dets = performFree(events, { stretch: 0.8, jitterMs: 10, seed: 9 });
    const { results, tempoRatio } = alignOffline(events, dets);
    expect(summary(results)).toMatchObject({ hits: events.length, timingAccuracy: 1 });
    expect(tempoRatio).toBeCloseTo(1.25, 1);
  });

  it('follows gradual tempo drift (rushing) without flagging every note', () => {
    const span = events[events.length - 1].timeMs - events[0].timeMs;
    // Tempo rises linearly from 100 % to 120 % over the take.
    const stretch = (r: number): number => (span / 0.2) * Math.log(1 + (0.2 * r) / span);
    const dets = performFree(events, { stretch, jitterMs: 8, seed: 2 });
    const { results, tempoRatio } = alignOffline(events, dets);
    const s = summary(results);
    expect(s.hits).toBe(events.length);
    expect(s.timingAccuracy).toBeGreaterThanOrEqual(0.97);
    expect(tempoRatio).toBeGreaterThan(1.03);
    expect(tempoRatio).toBeLessThan(1.15);
  });

  it('reports missed notes', () => {
    const skipped = new Set([5, 17, 18, 40, 77, 120]);
    const dets = performFree(events, {
      stretch: 1.1,
      jitterMs: 10,
      skip: (_e, i) => skipped.has(i),
    });
    const { results, extras } = alignOffline(events, dets);
    const missed = results.filter((r) => r.verdict === 'missed').map((r) => r.eventId);
    expect(missed).toEqual([...skipped]);
    expect(summary(results).hits).toBe(events.length - skipped.size);
    expect(extras).toHaveLength(0);
  });

  it('reports extra notes without breaking the alignment', () => {
    const base = performFree(events, { stretch: 0.9, jitterMs: 10 });
    const rnd = seededRandom(21);
    const extraDets: OfflineDetection[] = [];
    for (let k = 10; k < events.length - 1; k += 15) {
      // An off-scale note half way between two played notes.
      const t = (base[k].timeMs + base[k + 1].timeMs) / 2 + (rnd() - 0.5) * 20;
      extraDets.push({ timeMs: t, onset: makeOnset([61]) });
    }
    const { results, extras } = alignOffline(events, [...base, ...extraDets]);
    expect(summary(results)).toMatchObject({ hits: events.length, missed: 0 });
    expect(extras).toHaveLength(extraDets.length);
    expect(extras.every((x) => x.midi === 61)).toBe(true);
  });

  it('flags local timing errors relative to the local fit', () => {
    const late = new Set([12, 44, 45, 90]);
    const early = new Set([70]);
    const dets = performFree(events, {
      stretch: 1.15,
      jitterMs: 6,
      offsetMs: (_e, i) => {
        if (late.has(i)) return 110;
        return early.has(i) ? -100 : 0;
      },
    });
    const { results } = alignOffline(events, dets);
    for (const r of results) {
      expect(r.verdict).toBe('hit');
      const offset = r.timingOffsetMs as number;
      if (late.has(r.eventId)) {
        expect(r.timingGrade).toBe('late');
        expect(offset).toBeGreaterThan(90);
        expect(offset).toBeLessThan(130);
      } else if (early.has(r.eventId)) {
        expect(r.timingGrade).toBe('early');
        expect(offset).toBeLessThan(-80);
      } else {
        expect(Math.abs(offset)).toBeLessThanOrEqual(good);
      }
    }
  });

  it('marks wrong pitches played in time', () => {
    const wrongAt = new Set([8, 30, 31, 99]);
    const dets = performFree(events, {
      stretch: 1.2,
      jitterMs: 8,
      pitches: (e, i) => (wrongAt.has(i) ? [e.notes[0].midi + 1] : [e.notes[0].midi]),
    });
    const { results, extras } = alignOffline(events, dets);
    const wrong = results.filter((r) => r.verdict === 'wrong-pitch').map((r) => r.eventId);
    expect(wrong).toEqual([...wrongAt]);
    expect(extras).toHaveLength(0);
    for (const id of wrongAt) {
      expect(results[id].playedMidi).toEqual([events[id].notes[0].midi + 1]);
    }
  });

  it('aligns repeated identical notes (chugging) using timing, with a missed note', () => {
    const chug = makeReference({
      bpm: 140,
      events: [
        ...Array.from({ length: 32 }, (_, k) => ({
          beat: k * 0.5,
          midi: [40],
          durationBeats: 0.5,
        })),
        { beat: 16, midi: [43] },
        { beat: 17, midi: [45] },
      ],
    });
    const dets = performFree(chug.events, {
      stretch: 1.3,
      jitterMs: 15,
      skip: (_e, i) => i === 13,
    });
    const { results, extras } = alignOffline(chug.events, dets);
    expect(results.filter((r) => r.verdict === 'missed').map((r) => r.eventId)).toEqual([13]);
    expect(summary(results).hits).toBe(chug.events.length - 1);
    expect(summary(results).timingAccuracy).toBe(1);
    expect(extras).toHaveLength(0);
  });

  it('copes with noodling before the start and a take that stops half way', () => {
    const half = events.length / 2;
    const played = performFree(events, {
      startDelayMs: 4000,
      stretch: 1.1,
      jitterMs: 10,
      skip: (_e, i) => i >= half,
    });
    const noodle: OfflineDetection[] = [500, 900, 1300].map((t, k) => ({
      timeMs: t,
      onset: makeOnset([70 + k]),
    }));
    const { results, extras } = alignOffline(events, [...noodle, ...played]);
    const s = summary(results);
    expect(s.hits).toBe(half);
    expect(s.missed).toBe(events.length - half);
    expect(results.slice(0, half).every((r) => r.verdict === 'hit')).toBe(true);
    expect(extras).toHaveLength(3);
  });

  it('handles chords, legato and dead notes', () => {
    const mixed = makeReference({
      bpm: 100,
      events: [
        { beat: 0, midi: [40, 47, 52] },
        { beat: 1, midi: [45, 52, 57] },
        { beat: 2, midi: [45], durationBeats: 0.5 },
        { beat: 2.5, midi: [47], durationBeats: 0.5, legato: true },
        { beat: 3, midi: [40], dead: true },
        { beat: 4, midi: [43, 47, 50, 55] },
        { beat: 5, midi: [40, 47, 52] },
        { beat: 6, midi: [45] },
      ],
    });
    const dets = performFree(mixed.events, {
      stretch: 1.2,
      pitches: (e, i) => {
        if (i === 1) return [57]; // one of three chord notes
        return e.isPercussive ? [] : e.notes.map((n) => n.midi);
      },
    });
    const { results } = alignOffline(mixed.events, dets);
    expect(results.map((r) => r.verdict)).toEqual([
      'hit',
      'partial-chord',
      'hit',
      'hit',
      'hit',
      'hit',
      'hit',
      'hit',
    ]);
  });

  it('scores transposed takes as wrong pitches (realistic salience leakage)', () => {
    const short = events.slice(0, 48);
    for (const transpose of [1, 2, 5, 7, 12, -12]) {
      const dets = performFree(short, {
        stretch: 1.1,
        jitterMs: 8,
        pitches: (e) => e.notes.map((n) => n.midi + transpose),
      });
      const { results } = alignOffline(short, dets);
      const hits = summary(results).hits;
      // Free mode may legitimately pair a few transposed notes with a neighbouring event of
      // that pitch (a scale step / octave makes runs of the melody line up shifted by a note).
      expect(hits, `transposed ${transpose}`).toBeLessThanOrEqual(
        [1, 5].includes(transpose) ? 0 : 6
      );
    }
  });

  it('judges an off-pitch pitch change on a picked note as wrong pitch (swallowed attack)', () => {
    const short = events.slice(0, 32);
    const dets = performFree(short, { stretch: 1.1, jitterMs: 6 });
    const k = 12;
    const wrong = short[k].notes[0].midi + 1;
    dets[k] = {
      timeMs: dets[k].timeMs,
      onset: makeOnset([wrong], { timeSec: dets[k].timeMs / 1000, kind: 'pitch-change' }),
    };
    const { results, extras } = alignOffline(short, dets);
    expect(results[k]).toMatchObject({ verdict: 'wrong-pitch', playedMidi: [wrong] });
    expect(summary(results).hits).toBe(short.length - 1);
    expect(extras).toHaveLength(0);
  });

  it('does not credit a bend release to the next picked note', () => {
    // Quarter notes at 120 bpm; notes 6 and 7 are both D4 and note 6 is bent up and released.
    const pattern = [55, 57, 59, 60, 59, 57, 62, 62, 60, 59, 57, 55, 57, 59, 60, 62];
    const lick = makeReference({
      bpm: 120,
      events: quarterNotes(
        16,
        pattern.map((m) => [m])
      ),
    });
    const perform = (pickSecond: boolean): OfflineDetection[] => {
      const dets = performFree(lick.events, {
        startDelayMs: 1000,
        skip: (_e, i) => i === 7 && !pickSecond,
      });
      const bentAt = dets[6].timeMs;
      return [
        ...dets,
        { timeMs: bentAt + 177, onset: makeOnset([64], { kind: 'pitch-change' }) },
        { timeMs: bentAt + 389, onset: makeOnset([62], { kind: 'pitch-change' }) },
      ].sort((a, b) => a.timeMs - b.timeMs);
    };

    const notPicked = alignOffline(lick.events, perform(false));
    expect(notPicked.results[7].verdict).toBe('missed');
    expect(notPicked.extras.map((x) => x.midi)).toEqual([64, 62]);
    expect(summary(notPicked.results).hits).toBe(15);

    const picked = alignOffline(lick.events, perform(true));
    expect(picked.results[7]).toMatchObject({ verdict: 'hit' });
    expect(Math.abs(picked.results[7].timingOffsetMs as number)).toBeLessThan(5);
    expect(picked.extras.map((x) => x.midi)).toEqual([64, 62]);
  });

  it('does not credit a distorted bend release to the next picked note', () => {
    // With distortion the bend arrival can come as a weak, off-grid "attack" (62.7 / 63.0 / no
    // pitch) and the release as a very weak attack. Same lick as above.
    const pattern = [55, 57, 59, 60, 59, 57, 62, 62, 60, 59, 57, 55, 57, 59, 60, 62];
    const lick = makeReference({
      bpm: 120,
      events: quarterNotes(
        16,
        pattern.map((m) => [m])
      ),
    });
    const weak = (pitch: number | null, kind: 'attack' | 'pitch-change' = 'attack') =>
      makeOnset(pitch === null ? [] : [pitch], {
        kind,
        strength: kind === 'attack' ? 0.08 : 0.28,
        pitchMidi: pitch,
        pitchConfidence: pitch === null ? 0 : 0.6,
      });
    const glides: Array<[number | null, number, 'attack' | 'pitch-change']> = [
      [63, 62.1, 'pitch-change'],
      [62.7, 62.1, 'pitch-change'],
      [null, 62, 'pitch-change'],
      [null, 62.1, 'attack'],
    ];
    for (const [arrival, release, releaseKind] of glides) {
      for (const pickSecond of [false, true]) {
        const dets = performFree(lick.events, {
          startDelayMs: 1000,
          skip: (_e, i) => i === 7 && !pickSecond,
        });
        const bentAt = dets[6].timeMs;
        const all = [
          ...dets,
          { timeMs: bentAt + 120, onset: weak(arrival) },
          { timeMs: bentAt + 370, onset: weak(release, releaseKind) },
        ].sort((a, b) => a.timeMs - b.timeMs);
        const { results, extras } = alignOffline(lick.events, all);
        const label = `${arrival} -> ${release} ${releaseKind}, picked ${pickSecond}`;
        expect(results[7].verdict, label).toBe(pickSecond ? 'hit' : 'missed');
        expect(summary(results).hits, label).toBe(pickSecond ? 16 : 15);
        expect(extras, label).toHaveLength(2);
      }
    }
  });

  it('handles empty inputs', () => {
    expect(alignOffline([], [])).toEqual({ results: [], extras: [], tempoRatio: 1 });
    const onlyEvents = alignOffline(events.slice(0, 3), []);
    expect(onlyEvents.results.map((r) => r.verdict)).toEqual(['missed', 'missed', 'missed']);
    const onlyDets = alignOffline([], [{ timeMs: 10, onset: makeOnset([40]) }]);
    expect(onlyDets.extras).toEqual([{ songMs: 10, midi: 40, pass: 0 }]);
  });

  it('aligns ~2000 notes in reasonable time and uses a band beyond the memory guard', () => {
    const long = makeReference({ bpm: 160, events: melody(1100, 4) }); // 2200 notes
    const dets = performFree(long.events, {
      stretch: 1.12,
      jitterMs: 12,
      skip: (_e, i) => i % 97 === 0,
    });
    const started = Date.now();
    const { results, extras, tempoRatio } = alignOffline(long.events, dets);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(10_000);
    const s = summary(results);
    const skippedCount = long.events.filter((_e, i) => i % 97 === 0).length;
    expect(s.missed).toBe(skippedCount);
    expect(s.hits).toBe(long.events.length - skippedCount);
    expect(extras).toHaveLength(0);
    expect(tempoRatio).toBeCloseTo(1 / 1.12, 2);
  });

  it('keeps quarter-note riffs with repeated pitch patterns in order at a slow tempo', () => {
    const riff = makeReference({ bpm: 90, events: quarterNotes(48, [[40], [40], [43], [45]]) });
    const dets = performFree(riff.events, { stretch: 1.5, jitterMs: 20, seed: 13 });
    const { results, tempoRatio } = alignOffline(riff.events, dets);
    expect(summary(results)).toMatchObject({ hits: 48, timingAccuracy: 1 });
    expect(tempoRatio).toBeCloseTo(1 / 1.5, 2);
  });
});
