import { type NoteResult, type TimedDetection } from '../types';
import { RealtimeMatcher } from './realtime-matcher';
import { alignOffline } from './offline-aligner';
import {
  makeDetection,
  makeReference,
  performRealtime,
  quarterNotes,
} from '../../test-fixtures/align-fixtures';

/** Feeds detections like the app would: advance the clock, push, finally advance past the end. */
function run(matcher: RealtimeMatcher, detections: TimedDetection[], endMs: number): NoteResult[] {
  const out: NoteResult[] = [...matcher.advanceTo(-1000)];
  for (const d of detections) {
    out.push(...matcher.advanceTo(d.songMs - 1));
    out.push(...matcher.push(d));
  }
  out.push(...matcher.advanceTo(endMs));
  return out;
}

const byEvent = (results: NoteResult[]): NoteResult[] =>
  [...results].sort((a, b) => a.pass - b.pass || a.eventId - b.eventId);

describe('RealtimeMatcher', () => {
  const riff = makeReference({
    bpm: 120,
    events: quarterNotes(16, [[40], [43], [45], [47]]),
  });

  it('scores a perfect performance as all hits with zero offsets', () => {
    const m = new RealtimeMatcher(riff);
    const out = run(m, performRealtime(riff), riff.totalMs + 1000);
    expect(out).toHaveLength(16);
    expect(m.getResults().every((r) => r.verdict === 'hit' && r.timingOffsetMs === 0)).toBe(true);
    expect(m.getResults().every((r) => r.timingGrade === 'perfect')).toBe(true);
    expect(m.getExtras()).toHaveLength(0);
    const stats = m.getLiveStats();
    expect(stats.accuracyPct).toBe(100);
    expect(stats.streak).toBe(16);
    expect(stats.bestStreak).toBe(16);
  });

  it('returns a hit immediately from push and misses only once the window closed', () => {
    const m = new RealtimeMatcher(riff);
    m.advanceTo(0);
    const [hit] = m.push(makeDetection(20, [40]));
    expect(hit).toMatchObject({ eventId: 0, verdict: 'hit', timingOffsetMs: 20, playedMidi: [40] });
    // Event 1 at 500 ms: window closes at 650 ms.
    expect(m.advanceTo(640)).toHaveLength(0);
    const missed = m.advanceTo(651);
    expect(missed).toHaveLength(1);
    expect(missed[0]).toMatchObject({
      eventId: 1,
      verdict: 'missed',
      timingOffsetMs: null,
      playedMidi: null,
    });
  });

  it('reports offsets in real ms and scales windows with speed 0.5', () => {
    const m = new RealtimeMatcher(riff, { speed: 0.5 });
    const detections = [
      makeDetection(riff.events[0].timeMs + 20, [40]), // 40 real ms late
      makeDetection(riff.events[1].timeMs - 30, [43]), // 60 real ms early
      makeDetection(riff.events[2].timeMs + 80, [45]), // 160 real ms late: outside the window
    ];
    run(m, detections, 1600);
    const results = byEvent(m.getResults());
    expect(results[0]).toMatchObject({ verdict: 'hit', timingOffsetMs: 40, timingGrade: 'good' });
    expect(results[1]).toMatchObject({ verdict: 'hit', timingOffsetMs: -60, timingGrade: 'good' });
    expect(results[2].verdict).toBe('missed');
    expect(m.getExtras()).toHaveLength(1);
  });

  it('matches two onsets to two events 60 ms apart (fast 16ths)', () => {
    const ref = makeReference({
      bpm: 250, // 16th = 60 ms
      events: [
        { beat: 1, midi: [40], durationBeats: 0.25 },
        { beat: 1.25, midi: [42], durationBeats: 0.25 },
        { beat: 1.5, midi: [42], durationBeats: 0.25 },
        { beat: 1.75, midi: [42], durationBeats: 0.25 },
      ],
    });
    const m = new RealtimeMatcher(ref);
    run(m, performRealtime(ref, { offsetRealMs: (_e, i) => [5, -8, 12, 0][i] }), 5000);
    const results = byEvent(m.getResults());
    expect(results.map((r) => r.verdict)).toEqual(['hit', 'hit', 'hit', 'hit']);
    expect(results.map((r) => r.timingOffsetMs)).toEqual([5, -8, 12, 0]);
    expect(m.getExtras()).toHaveLength(0);
  });

  it('keeps a consistently late player in order through a run of identical 16ths', () => {
    const ref = makeReference({
      bpm: 250,
      events: Array.from({ length: 16 }, (_, k) => ({
        beat: 1 + k * 0.25,
        midi: [40],
        durationBeats: 0.25,
      })),
    });
    const m = new RealtimeMatcher(ref);
    run(m, performRealtime(ref, { offsetRealMs: 40 }), 8000);
    const results = byEvent(m.getResults());
    expect(results.every((r) => r.verdict === 'hit')).toBe(true);
    expect(results.every((r) => r.timingOffsetMs === 40)).toBe(true);
  });

  it('does not let an early onset steal the next event when it fits the previous one', () => {
    const ref = makeReference({
      bpm: 120,
      events: [
        { beat: 2, midi: [40], durationBeats: 0.2 },
        { beat: 2.2, midi: [45], durationBeats: 0.8 },
      ],
    });
    // A at 1000, B at 1100. The onset at 1080 is closer to B but has A's pitch.
    const m = new RealtimeMatcher(ref);
    run(m, [makeDetection(1080, [40]), makeDetection(1105, [45])], 3000);
    const [a, b] = byEvent(m.getResults());
    expect(a).toMatchObject({ verdict: 'hit', timingOffsetMs: 80, timingGrade: 'late' });
    expect(b).toMatchObject({ verdict: 'hit', timingOffsetMs: 5 });
  });

  it('turns extra strums between notes into extras, not hits', () => {
    const ref = makeReference({ bpm: 120, events: quarterNotes(3, [[40]]) }); // 0, 500, 1000 ms
    const m = new RealtimeMatcher(ref);
    run(
      m,
      [
        makeDetection(0, [40]),
        makeDetection(250, [40]), // between notes, outside both windows
        makeDetection(500, [40]),
        makeDetection(560, [40]), // re-strum: event 1 already judged
        makeDetection(1000, [40]),
      ],
      3000
    );
    const results = byEvent(m.getResults());
    expect(results.map((r) => [r.verdict, r.timingOffsetMs])).toEqual([
      ['hit', 0],
      ['hit', 0],
      ['hit', 0],
    ]);
    expect(m.getExtras().map((x) => x.songMs)).toEqual([250, 560]);
  });

  it('judges a wrong pitch when the window closes and keeps the best candidate', () => {
    const m = new RealtimeMatcher(riff);
    m.advanceTo(0);
    expect(m.push(makeDetection(-10, [41]))).toHaveLength(0); // held, not final
    expect(m.push(makeDetection(30, [46]))).toHaveLength(0); // not better (farther) → extra
    const out = m.advanceTo(151);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      eventId: 0,
      verdict: 'wrong-pitch',
      timingOffsetMs: -10,
      playedMidi: [41],
      matchedNoteCount: 0,
    });
    expect(m.getExtras()).toEqual([{ songMs: 30, midi: 46, pass: 0 }]);
  });

  it('upgrades to a hit when the right note follows a wrong one inside the window', () => {
    const m = new RealtimeMatcher(riff);
    m.advanceTo(0);
    m.push(makeDetection(-40, [41]));
    const [hit] = m.push(makeDetection(25, [40]));
    expect(hit).toMatchObject({ eventId: 0, verdict: 'hit', timingOffsetMs: 25 });
    expect(m.getExtras()).toEqual([{ songMs: -40, midi: 41, pass: 0 }]);
    expect(m.advanceTo(200)).toHaveLength(0);
  });

  it('scores incomplete chords as partial and complete ones as hits', () => {
    const ref = makeReference({
      bpm: 120,
      events: [
        { beat: 0, midi: [40, 47, 52] },
        { beat: 1, midi: [45, 52, 57] },
        { beat: 2, midi: [43, 47, 50, 55] },
      ],
    });
    const m = new RealtimeMatcher(ref);
    run(
      m,
      [
        makeDetection(0, [40, 47, 52]),
        makeDetection(490, [57], { pitchMidi: 57 }), // 1 of 3: partial
        makeDetection(510, [45, 51], { pitchMidi: 45 }), // still 1 of 3, farther → extra
        makeDetection(1000, [43, 47, 55], { pitchMidi: 43 }), // 3 of 4 >= 0.6
      ],
      3000
    );
    const results = byEvent(m.getResults());
    expect(results[0]).toMatchObject({ verdict: 'hit', matchedNoteCount: 3, expectedNoteCount: 3 });
    expect(results[1]).toMatchObject({
      verdict: 'partial-chord',
      matchedNoteCount: 1,
      timingOffsetMs: -10,
    });
    expect(results[2]).toMatchObject({ verdict: 'hit', matchedNoteCount: 3, expectedNoteCount: 4 });
    expect(m.getLiveStats().accuracyPct).toBeCloseTo((2.5 / 3) * 100, 9);
  });

  it('accepts pitch-change onsets for legato events, and for picked ones only as a fallback', () => {
    const ref = makeReference({
      bpm: 120,
      events: [
        { beat: 0, midi: [45], durationBeats: 0.5 },
        { beat: 0.5, midi: [47], durationBeats: 0.5, legato: true }, // hammer-on
        { beat: 1, midi: [45], durationBeats: 1 },
        { beat: 2, midi: [50], durationBeats: 1 },
      ],
    });
    const m = new RealtimeMatcher(ref);
    const out = run(
      m,
      [
        makeDetection(0, [45]),
        makeDetection(255, [47], { kind: 'pitch-change' }), // legato destination
        // The only onset near a picked note, without an attack and off pitch: the note was
        // played wrong (e.g. its attack was swallowed), so it is a wrong pitch, not a miss.
        makeDetection(520, [46], { kind: 'pitch-change' }),
        makeDetection(1010, [50], { kind: 'pitch-change' }), // slide into the right pitch: accepted
      ],
      3000
    );
    const results = byEvent(m.getResults());
    expect(results.map((r) => r.verdict)).toEqual(['hit', 'hit', 'wrong-pitch', 'hit']);
    expect(results[1].timingOffsetMs).toBe(5);
    expect(results[2]).toMatchObject({ playedMidi: [46], timingOffsetMs: 20 });
    expect(results[3].timingOffsetMs).toBe(10);
    expect(m.getExtras()).toHaveLength(0);
    // A pitch change on a picked note is never final at once: an attack could still follow.
    expect(out.filter((r) => r.eventId === 3)).toHaveLength(1);
  });

  describe('assignment of near-by candidates', () => {
    // Riff E3 A3 G3 E3 in 16ths at 140 bpm: 107 ms apart.
    const sixteenths = makeReference({
      bpm: 140,
      events: Array.from({ length: 8 }, (_, k) => ({
        beat: 1 + k * 0.25,
        midi: [[52, 57, 55, 52][k % 4]],
        durationBeats: 0.25,
      })),
    });

    it('does not let a wrong note played on time steal the next event as an early hit', () => {
      // The player anticipates: every first E3 is played as A3 (the next note), all on time.
      const m = new RealtimeMatcher(sixteenths);
      run(
        m,
        performRealtime(sixteenths, {
          pitches: (e, i) => (i % 4 === 0 ? [57] : e.notes.map((n) => n.midi)),
        }),
        5000
      );
      const results = byEvent(m.getResults());
      expect(results.map((r) => r.verdict)).toEqual([
        'wrong-pitch',
        'hit',
        'hit',
        'hit',
        'wrong-pitch',
        'hit',
        'hit',
        'hit',
      ]);
      expect(results.every((r) => r.timingOffsetMs === 0)).toBe(true);
      expect(results[0].playedMidi).toEqual([57]);
      expect(m.getExtras()).toHaveLength(0);
    });

    it('defers a hit while a nearer event is open and re-assigns the displaced detection', () => {
      // 16ths at 250 bpm (60 ms): the wrong A3 on E3's time is nearer to A3's event than the
      // wrong-pitch penalty, so it is held as a provisional A3 hit until the real A3 comes.
      const fast = makeReference({
        bpm: 250,
        events: [52, 57, 52, 57].map((midi, k) => ({
          beat: 1 + k * 0.25,
          midi: [midi],
          durationBeats: 0.25,
        })),
      });
      const m = new RealtimeMatcher(fast);
      m.advanceTo(0);
      expect(m.push(makeDetection(240, [57]))).toHaveLength(0); // provisional, not final
      const [hit] = m.push(makeDetection(300, [57])); // nearest open event: final at once
      expect(hit).toMatchObject({ eventId: 1, verdict: 'hit', timingOffsetMs: 0 });
      run(m, [makeDetection(360, [52]), makeDetection(420, [57])], 2000);
      const results = byEvent(m.getResults());
      expect(results.map((r) => [r.verdict, r.timingOffsetMs])).toEqual([
        ['wrong-pitch', 0],
        ['hit', 0],
        ['hit', 0],
        ['hit', 0],
      ]);
      expect(m.getExtras()).toHaveLength(0);
    });

    it('judges a wrong pitch-change onset on a picked note as wrong pitch, not missed', () => {
      // The attack of the 2nd 16th was swallowed by onset inhibition, so the analyzer reported
      // its (wrong, one fret sharp) pitch as a pitch change.
      const ref = makeReference({
        bpm: 140,
        events: [
          { beat: 1, midi: [47], durationBeats: 0.25 },
          { beat: 1.25, midi: [47], durationBeats: 0.25 },
        ],
      });
      const m = new RealtimeMatcher(ref);
      run(
        m,
        [
          makeDetection(ref.events[0].timeMs, [47]),
          makeDetection(ref.events[1].timeMs, [48], { kind: 'pitch-change' }),
        ],
        3000
      );
      const [, second] = byEvent(m.getResults());
      expect(second).toMatchObject({ verdict: 'wrong-pitch', playedMidi: [48], timingOffsetMs: 0 });
      expect(m.getExtras()).toHaveLength(0);
    });

    it('lets an attack win over a right-pitch pitch change for a picked note', () => {
      const ref = makeReference({
        bpm: 120,
        events: [
          { beat: 0, midi: [45] },
          { beat: 1, midi: [47] },
        ],
      });
      const m = new RealtimeMatcher(ref);
      run(
        m,
        [
          makeDetection(0, [45]),
          makeDetection(470, [47], { kind: 'pitch-change' }), // slide into the next note
          makeDetection(505, [47]), // ... then picked: this is the note
        ],
        3000
      );
      const [, second] = byEvent(m.getResults());
      expect(second).toMatchObject({ verdict: 'hit', timingOffsetMs: 5 });
      expect(m.getExtras().map((x) => x.songMs)).toEqual([470]);
    });

    describe('bend and release', () => {
      // D4 bent a whole step and released, then a picked D4 one beat later (120 bpm).
      const lick = makeReference({
        bpm: 120,
        events: [
          { beat: 1, midi: [62] },
          { beat: 2, midi: [62] },
        ],
      });
      const bend = [
        makeDetection(500, [62]),
        makeDetection(677, [64], { kind: 'pitch-change' }), // bend arrival
        makeDetection(889, [62], { kind: 'pitch-change' }), // release onto the ringing D4
      ];

      it('does not credit the release to the next picked note', () => {
        const m = new RealtimeMatcher(lick);
        run(m, bend, 3000);
        const results = byEvent(m.getResults());
        expect(results.map((r) => r.verdict)).toEqual(['hit', 'missed']);
        expect(m.getExtras().map((x) => x.midi)).toEqual([64, 62]);
      });

      it('scores the real pick of the next note on time', () => {
        const m = new RealtimeMatcher(lick);
        run(m, [...bend, makeDetection(1000, [62])], 3000);
        const results = byEvent(m.getResults());
        expect(results.map((r) => [r.verdict, r.timingOffsetMs])).toEqual([
          ['hit', 0],
          ['hit', 0],
        ]);
        expect(m.getExtras().map((x) => x.midi)).toEqual([64, 62]);
      });

      // With distortion the analyzer can report the bend arrival as a weak "attack" that is off
      // the semitone grid (62.7, 63.0) or has no pitch, and the release as a very weak attack.
      const weakAttack = (ms: number, pitch: number | null): TimedDetection =>
        makeDetection(ms, pitch === null ? [] : [pitch], {
          strength: 0.08,
          pitchMidi: pitch,
          pitchConfidence: pitch === null ? 0 : 0.6,
        });
      const distortedBends: Array<[string, TimedDetection[]]> = [
        [
          'arrival 63.0',
          [weakAttack(625, 63), makeDetection(865, [62.1], { kind: 'pitch-change' })],
        ],
        [
          'arrival 62.7',
          [weakAttack(598, 62.7), makeDetection(924, [62.1], { kind: 'pitch-change' })],
        ],
        [
          'arrival without pitch',
          [weakAttack(615, null), makeDetection(878, [62], { kind: 'pitch-change' })],
        ],
        ['release as a weak attack', [weakAttack(615, null), weakAttack(878, 62.1)]],
      ];
      for (const [label, glide] of distortedBends) {
        it(`does not credit a distorted bend release to the next picked note (${label})`, () => {
          const dets = [makeDetection(500, [62], { strength: 0.7 }), ...glide];
          const m = new RealtimeMatcher(lick);
          run(m, dets, 3000);
          expect(byEvent(m.getResults()).map((r) => r.verdict)).toEqual(['hit', 'missed']);
          expect(m.getExtras()).toHaveLength(2);

          const picked = new RealtimeMatcher(lick);
          run(picked, [...dets, makeDetection(1000, [62], { strength: 0.7 })], 3000);
          expect(byEvent(picked.getResults()).map((r) => [r.verdict, r.timingOffsetMs])).toEqual([
            ['hit', 0],
            ['hit', 0],
          ]);
        });
      }

      // Eighths at 120 bpm: the next D4 is 250 ms after the pick, so the bend arrival is already
      // held (provisionally, as a wrong pitch) for it when the release comes. The release takes
      // that event from the arrival, and is no picked note itself: missed + two extras, as offline.
      for (const [label, arrival, release] of [
        ['clean, release before the next note', 108, 227],
        ['clean, release after the next note', 147, 365],
        ['distorted arrival 63.0', 125, 365],
      ] as const) {
        it(`does not credit the release when the next note is close (${label})`, () => {
          const eighths = makeReference({
            bpm: 240,
            events: [
              { beat: 1, midi: [62] },
              { beat: 2, midi: [62] },
            ],
          });
          const t0 = eighths.events[0].timeMs;
          const arrivalDet =
            label === 'distorted arrival 63.0'
              ? makeDetection(t0 + arrival, [63], { strength: 0.08, pitchConfidence: 0.6 })
              : makeDetection(t0 + arrival, [64], { kind: 'pitch-change' });
          const dets = [
            makeDetection(t0, [62], { strength: 0.7 }),
            arrivalDet,
            makeDetection(t0 + release, [62.1], { kind: 'pitch-change' }),
          ];
          const m = new RealtimeMatcher(eighths);
          run(m, dets, 3000);
          expect(byEvent(m.getResults()).map((r) => r.verdict)).toEqual(['hit', 'missed']);
          expect(m.getExtras()).toHaveLength(2);
          const offline = alignOffline(
            eighths.events,
            dets.map((d) => ({ timeMs: d.songMs, onset: d.onset }))
          );
          expect(offline.results.map((r) => r.verdict)).toEqual(['hit', 'missed']);

          const picked = new RealtimeMatcher(eighths);
          run(picked, [...dets, makeDetection(t0 + 250, [62], { strength: 0.7 })], 3000);
          expect(byEvent(picked.getResults()).map((r) => [r.verdict, r.timingOffsetMs])).toEqual([
            ['hit', 0],
            ['hit', 0],
          ]);
        });
      }

      it('treats a strong attack in between as a new note, not a bend step', () => {
        // D4, then E4 picked (an extra here), then a pull-off back to D4 for the next note.
        const m = new RealtimeMatcher(lick);
        run(
          m,
          [
            makeDetection(500, [62], { strength: 0.7 }),
            makeDetection(700, [64], { strength: 0.6 }),
            makeDetection(990, [62], { kind: 'pitch-change' }),
          ],
          3000
        );
        expect(byEvent(m.getResults()).map((r) => r.verdict)).toEqual(['hit', 'hit']);
      });
    });

    describe('swallowed attacks around a wrong note', () => {
      // D4 E4 D4 C4, picked. The attacks of notes 2 and 3 are swallowed: note 2 comes as a wrong
      // pitch change (F4), note 3 as a pitch change back to D4. Note 3 is a new, correct note
      // (note 2 was matched), not a bend release, whatever the spacing.
      for (const gapMs of [94, 160, 214, 300, 500]) {
        it(`scores the return to D4 as a hit (${gapMs} ms apart)`, () => {
          const ref = makeReference({
            bpm: 60000 / (gapMs * 4),
            events: [62, 64, 62, 60].map((midi, k) => ({
              beat: 1 + k * 0.25,
              midi: [midi],
              durationBeats: 0.25,
            })),
          });
          const t = ref.events.map((e) => e.timeMs);
          const dets = [
            makeDetection(t[0], [62]),
            makeDetection(t[1], [65], { kind: 'pitch-change' }),
            makeDetection(t[2], [62], { kind: 'pitch-change' }),
            makeDetection(t[3], [60]),
          ];
          for (const finalizeDelayMs of [0, 60]) {
            const m = new RealtimeMatcher(ref, {}, { finalizeDelayMs });
            run(m, dets, t[3] + 2000);
            expect(byEvent(m.getResults()).map((r) => r.verdict)).toEqual([
              'hit',
              'wrong-pitch',
              'hit',
              'hit',
            ]);
            expect(m.getExtras()).toHaveLength(0);
          }
          const offline = alignOffline(
            ref.events,
            dets.map((d) => ({ timeMs: d.songMs + 1000, onset: d.onset }))
          );
          expect(offline.results.map((r) => r.verdict)).toEqual([
            'hit',
            'wrong-pitch',
            'hit',
            'hit',
          ]);
        });
      }
    });
  });

  it('ignores pitch for dead / percussive events', () => {
    const ref = makeReference({
      bpm: 120,
      events: [
        { beat: 0, midi: [40], dead: true },
        { beat: 1, midi: [40, 45], dead: true },
      ],
    });
    const m = new RealtimeMatcher(ref);
    run(m, [makeDetection(10, []), makeDetection(505, [62])], 2000);
    expect(byEvent(m.getResults()).map((r) => r.verdict)).toEqual(['hit', 'hit']);
  });

  it('lets a detection match only one event', () => {
    // Two events (e.g. two voices) at almost the same time; one strum.
    const ref = makeReference({
      bpm: 120,
      events: [
        { beat: 1, midi: [40] },
        { beat: 1.02, midi: [40] },
      ],
    });
    const m = new RealtimeMatcher(ref);
    run(m, [makeDetection(500, [40])], 2000);
    const results = byEvent(m.getResults());
    expect(results.map((r) => r.verdict)).toEqual(['hit', 'missed']);
  });

  it('filters by range and ignores detections far outside it', () => {
    const m = new RealtimeMatcher(riff);
    // Bars 2-3 (0-based 1..2) = beats 4..11 → ticks 3840..11520.
    m.setRange({ startTick: 3840, endTick: 11520 });
    const inRange = riff.events.filter((e) => e.tick >= 3840 && e.tick < 11520);
    run(
      m,
      [
        makeDetection(100, [40]), // count-in noodling, far before the range: ignored
        ...performRealtime(riff, { events: inRange }),
      ],
      riff.totalMs
    );
    const results = m.getResults();
    expect(results).toHaveLength(8);
    expect(results.every((r) => r.verdict === 'hit')).toBe(true);
    expect(results.map((r) => r.eventId)).toEqual(inRange.map((e) => e.id));
    expect(m.getExtras()).toHaveLength(0);
  });

  it('judges every event once per pass and keeps results across loop passes', () => {
    const m = new RealtimeMatcher(riff);
    const range = { startTick: 3840, endTick: 11520 }; // 8 events, 2000..5500 ms
    m.setRange(range);
    const loopEvents = riff.events.filter((e) => e.tick >= 3840 && e.tick < 11520);
    for (let pass = 0; pass < 3; pass++) {
      m.startPass(pass);
      const perf = performRealtime(riff, {
        events: loopEvents,
        offsetRealMs: pass === 1 ? 30 : 0,
        skip: (_e, i) => pass === 2 && i === 3,
      });
      m.advanceTo(1990);
      for (const d of perf) {
        m.advanceTo(d.songMs - 1);
        m.push(d);
      }
      // A second identical strum on the last note must not be judged again in this pass.
      m.push(makeDetection(5520, [47]));
      m.advanceTo(5990);
    }
    m.startPass(3);
    const results = m.getResults();
    expect(results).toHaveLength(24);
    for (let pass = 0; pass < 3; pass++) {
      expect(results.filter((r) => r.pass === pass)).toHaveLength(8);
    }
    expect(results.filter((r) => r.pass === 1).every((r) => r.timingOffsetMs === 30)).toBe(true);
    expect(results.filter((r) => r.verdict === 'missed')).toHaveLength(1);
    expect(results.find((r) => r.verdict === 'missed')).toMatchObject({ pass: 2, eventId: 7 });
    expect(m.getExtras().map((x) => x.pass)).toEqual([0, 1, 2]);
  });

  it('is robust to stale detections and position reports around a loop wrap', () => {
    const m = new RealtimeMatcher(riff);
    m.setRange({ startTick: 3840, endTick: 11520 }); // 2000..5500 ms, region ends at 6000 ms
    const loopEvents = riff.events.filter((e) => e.tick >= 3840 && e.tick < 11520);
    m.startPass(0, 2000);
    run(m, performRealtime(riff, { events: loopEvents }), 5990);
    expect(m.getResults()).toHaveLength(8);

    m.startPass(1);
    // Last note of the previous pass, delivered after the wrap with the old mapping.
    expect(m.push(makeDetection(5980, [47]))).toHaveLength(0);
    // A position report computed before the clock was re-anchored.
    expect(m.advanceTo(5995)).toHaveLength(0);
    m.advanceTo(1990);
    for (const d of performRealtime(riff, { events: loopEvents })) {
      m.advanceTo(d.songMs - 1);
      m.push(d);
    }
    m.advanceTo(5990);
    const pass1 = m.getResults().filter((r) => r.pass === 1);
    expect(pass1).toHaveLength(8);
    expect(pass1.every((r) => r.verdict === 'hit')).toBe(true);
  });

  it('finalises reached events when a pass ends early and skips events before the pass start', () => {
    const m = new RealtimeMatcher(riff);
    m.advanceTo(4900); // playback started mid-song: earlier events are not judged
    m.push(makeDetection(5000, [45]));
    m.advanceTo(5600); // event at 5500 reached, its window is still open
    const flushed = m.startPass(1);
    expect(flushed.map((r) => [r.eventId, r.verdict])).toEqual([[11, 'missed']]);
    expect(m.getResults().map((r) => r.eventId)).toEqual([10, 11]);
  });

  it('waits for the configured finalize delay before judging misses', () => {
    const m = new RealtimeMatcher(riff, undefined, { finalizeDelayMs: 80 });
    m.advanceTo(0);
    expect(m.advanceTo(200)).toHaveLength(0); // 150 window + 80 delay not yet over
    expect(m.advanceTo(231)).toHaveLength(1);
  });

  it('applies option changes and resets', () => {
    const m = new RealtimeMatcher(riff);
    m.setOptions({ hitWindowMs: 50 });
    expect(m.options.hitWindowMs).toBe(50);
    m.advanceTo(0);
    m.push(makeDetection(60, [40])); // outside the narrower window
    expect(m.getExtras()).toHaveLength(1);
    m.reset();
    expect(m.getResults()).toHaveLength(0);
    expect(m.getExtras()).toHaveLength(0);
    expect(m.currentPass).toBe(0);
  });
});
