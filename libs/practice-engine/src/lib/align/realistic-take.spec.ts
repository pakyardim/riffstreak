/**
 * End-to-end: synthesised guitar takes -> real StreamAnalyzer -> RealtimeMatcher -> buildReport.
 * The headline numbers a guitarist sees must say "wrong" when the notes are wrong.
 */
import { type ReferenceTrack, type SessionReport } from '../types';
import { buildReport } from '../scoring/report';
import { RealtimeMatcher } from './realtime-matcher';
import { alignOffline } from './offline-aligner';
import { makeReference, makeReportContext } from '../../test-fixtures/align-fixtures';
import { analyzeTake, CHORDS, type TakeNote } from '../../test-fixtures/align-dsp-fixtures';

/** Plays `notes` (song timeline = take timeline) and scores them in realtime mode. */
function scoreTake(ref: ReferenceTrack, notes: TakeNote[]): SessionReport {
  const endSec = ref.totalMs / 1000 + 0.6;
  const onsets = analyzeTake(notes, endSec);
  const matcher = new RealtimeMatcher(ref);
  matcher.advanceTo(-200);
  for (const onset of onsets) {
    const songMs = onset.timeSec * 1000;
    matcher.advanceTo(songMs - 1);
    matcher.push({ songMs, onset });
  }
  matcher.advanceTo(endSec * 1000 + 1000);
  return buildReport(ref, matcher.getResults(), makeReportContext({ extras: matcher.getExtras() }));
}

describe('realistic takes (synth -> analyzer -> matcher -> report)', () => {
  // Eighth notes at 120 bpm, mid register.
  const line = [50, 52, 55, 57, 59, 62, 64, 67, 69, 67, 64, 62, 59, 57, 55, 52];
  const melodyRef = makeReference({
    bpm: 120,
    events: line.map((midi, k) => ({ beat: 1 + k * 0.5, midi: [midi], durationBeats: 0.5 })),
  });
  const playMelody = (transpose: number): SessionReport =>
    scoreTake(
      melodyRef,
      melodyRef.events.map((e) => ({
        midis: e.notes.map((n) => n.midi + transpose),
        startSec: e.timeMs / 1000,
        durationSec: 0.23,
      }))
    );

  it('scores a correct melody as correct and on time', () => {
    const report = playMelody(0);
    expect(report.accuracyPct).toBeGreaterThanOrEqual(93);
    expect(report.earlyPct + report.latePct).toBe(0);
  });

  for (const transpose of [1, 2, 5, 7, 12, -1, -2, -5, -7, -12]) {
    it(`scores a melody played ${transpose > 0 ? '+' : ''}${transpose} semitones off as wrong`, () => {
      const report = playMelody(transpose);
      expect(report.accuracyPct).toBeLessThanOrEqual(7);
      expect(report.wrongPitch).toBeGreaterThanOrEqual(line.length - 1);
    });
  }

  it('tells the player they played an octave up', () => {
    const pitch = playMelody(12).suggestions.find((s) => s.kind === 'pitch');
    expect(pitch?.detail).toContain('octave up');
  });

  // Quarter-note chords at 100 bpm.
  const chordRef = (names: Array<keyof typeof CHORDS>): ReferenceTrack =>
    makeReference({
      bpm: 100,
      events: names.map((name, k) => ({ beat: 1 + k, midi: [...CHORDS[name]] })),
    });
  const strum = (ref: ReferenceTrack, pitches: (k: number) => number[]): TakeNote[] =>
    ref.events.map((e, k) => ({ midis: pitches(k), startSec: e.timeMs / 1000, durationSec: 0.55 }));

  const riff: Array<keyof typeof CHORDS> = ['E5', 'A5', 'G5', 'D5', 'E5', 'A5', 'G5', 'D5'];

  it('scores a power-chord riff played correctly as mostly hits', () => {
    const ref = chordRef(riff);
    const report = scoreTake(
      ref,
      strum(ref, (k) => [...CHORDS[riff[k]]])
    );
    expect(report.hits).toBeGreaterThanOrEqual(6);
  });

  it('does not score a power-chord riff played as root notes only as hits', () => {
    const ref = chordRef(riff);
    const report = scoreTake(
      ref,
      strum(ref, (k) => [CHORDS[riff[k]][0]])
    );
    expect(report.hits).toBe(0);
    expect(report.partialChords).toBe(riff.length);
  });

  const progression: Array<keyof typeof CHORDS> = ['E', 'A', 'G', 'C', 'E', 'A', 'G', 'C'];

  it('scores an open-chord progression played correctly as mostly hits', () => {
    const ref = chordRef(progression);
    const report = scoreTake(
      ref,
      strum(ref, (k) => [...CHORDS[progression[k]]])
    );
    expect(report.hits).toBeGreaterThanOrEqual(6);
  });

  it('does not score open chords replaced by the next chord of the progression as hits', () => {
    const ref = chordRef(progression);
    const report = scoreTake(
      ref,
      strum(ref, (k) => [...CHORDS[progression[(k + 1) % progression.length]]])
    );
    expect(report.hits).toBeLessThanOrEqual(1);
  });

  describe('bends on real audio (clean and distorted)', () => {
    // D4 picked and bent up and back, then D4 one beat later (picked or not), then E4.
    const LEAD_SEC = 0.5;
    const lick = makeReference({
      bpm: 120,
      events: [
        { beat: 0, midi: [62] },
        { beat: 1, midi: [62] },
        { beat: 2, midi: [64] },
      ],
    });
    const shapes: Array<[number, number, number, number]> = [
      // [bend up at s, release at s, glide ms, target midi]
      [0.12, 0.34, 60, 64],
      [0.1, 0.4, 60, 64],
      [0.12, 0.36, 40, 65],
      [0.1, 0.3, 90, 63],
    ];
    const verdicts = (drive: number, seed: number, shape: number[], pickSecond: boolean) => {
      const [up, down, glideMs, target] = shape;
      const notes: TakeNote[] = [
        {
          midis: [62],
          startSec: LEAD_SEC,
          durationSec: pickSecond ? 0.495 : undefined,
          legato: [
            { atSec: up, midi: target, glideMs },
            { atSec: down, midi: 62, glideMs },
          ],
        },
      ];
      if (pickSecond) notes.push({ midis: [62], startSec: LEAD_SEC + 0.5, durationSec: 0.45 });
      notes.push({ midis: [64], startSec: LEAD_SEC + 1, durationSec: 0.4 });
      const onsets = analyzeTake(notes, LEAD_SEC + 2, { drive, seed });
      const matcher = new RealtimeMatcher(lick);
      matcher.advanceTo(-LEAD_SEC * 1000);
      for (const onset of onsets) {
        const songMs = (onset.timeSec - LEAD_SEC) * 1000;
        matcher.advanceTo(songMs - 1);
        matcher.push({ songMs, onset });
      }
      matcher.advanceTo(4000);
      const realtime = [...matcher.getResults()]
        .sort((a, b) => a.eventId - b.eventId)
        .map((r) => r.verdict);
      const offline = alignOffline(
        lick.events,
        onsets.map((onset) => ({ timeMs: onset.timeSec * 1000, onset }))
      ).results.map((r) => r.verdict);
      return { realtime, offline };
    };

    for (const drive of [0, 8, 12]) {
      it(`does not credit the release to the next note, in realtime and offline (drive ${drive})`, () => {
        const errors: string[] = [];
        for (const seed of [1, 2]) {
          for (const shape of shapes) {
            for (const pickSecond of [false, true]) {
              const want = ['hit', pickSecond ? 'hit' : 'missed', 'hit'];
              const { realtime, offline } = verdicts(drive, seed, shape, pickSecond);
              const label = `seed ${seed} bend ${shape.join('/')} picked ${pickSecond}`;
              if (realtime.join() !== want.join()) errors.push(`${label}: realtime ${realtime}`);
              if (offline.join() !== want.join()) errors.push(`${label}: offline ${offline}`);
            }
          }
        }
        expect(errors).toEqual([]);
      });
    }
  });

  describe('bends at fast tempos (eighths and sixteenths at 100 / 120 / 140 bpm)', () => {
    // D4 picked and bent a whole step up and back within one note, then D4 (picked or not), then
    // E4. The release lands before the next note or just after it, within its hit window (at 120
    // bpm eighths the next event is 250 ms after the pick). A release that comes after the next
    // event's hit window has closed cannot be undone in realtime (see realtime-matcher.ts).
    const LEAD_SEC = 0.5;
    const shapes: Array<[number, number]> = [
      // [bend up, release] as shares of the note spacing
      [0.4, 0.9],
      [0.35, 1.2],
    ];
    const run = (spacingSec: number, drive: number, shape: [number, number], picked: boolean) => {
      const ref = makeReference({
        bpm: 60 / spacingSec,
        events: [
          { beat: 0, midi: [62] },
          { beat: 1, midi: [62] },
          { beat: 2, midi: [64] },
        ],
      });
      const glideMs = Math.min(60, 250 * spacingSec);
      const notes: TakeNote[] = [
        {
          midis: [62],
          startSec: LEAD_SEC,
          durationSec: picked ? spacingSec - 0.005 : undefined,
          legato: [
            { atSec: shape[0] * spacingSec, midi: 64, glideMs },
            { atSec: shape[1] * spacingSec, midi: 62, glideMs },
          ],
        },
      ];
      if (picked) {
        notes.push({ midis: [62], startSec: LEAD_SEC + spacingSec, durationSec: spacingSec * 0.9 });
      }
      notes.push({ midis: [64], startSec: LEAD_SEC + 2 * spacingSec, durationSec: 0.4 });
      const onsets = analyzeTake(notes, LEAD_SEC + 3 * spacingSec + 0.5, { drive });
      const matcher = new RealtimeMatcher(ref);
      matcher.advanceTo(-LEAD_SEC * 1000);
      for (const onset of onsets) {
        const songMs = (onset.timeSec - LEAD_SEC) * 1000;
        matcher.advanceTo(songMs - 1);
        matcher.push({ songMs, onset });
      }
      matcher.advanceTo(ref.totalMs + 3000);
      const realtime = [...matcher.getResults()]
        .sort((a, b) => a.eventId - b.eventId)
        .map((r) => r.verdict);
      const aligned = alignOffline(
        ref.events,
        onsets.map((onset) => ({ timeMs: onset.timeSec * 1000, onset }))
      );
      // Extras up to the last note's hit window (the synth's string keeps ringing after it).
      const lastMs = ref.events[2].timeMs + 150;
      const extras = (list: Array<{ songMs: number; midi: number | null }>) =>
        list
          .filter((x) => x.songMs <= lastMs)
          .map((x) => x.midi)
          .join();
      return {
        realtime,
        offline: aligned.results.map((r) => r.verdict),
        realtimeExtras: extras(matcher.getExtras()),
        offlineExtras: extras(aligned.extras),
      };
    };

    for (const bpm of [100, 120, 140]) {
      for (const [division, perBeat] of [
        ['eighths', 2],
        ['sixteenths', 4],
      ] as const) {
        it(`${division} at ${bpm} bpm: the release is an extra, not the next note`, () => {
          const spacingSec = 60 / bpm / perBeat;
          const errors: string[] = [];
          for (const drive of [0, 8, 12]) {
            for (const shape of shapes) {
              for (const picked of [false, true]) {
                const want = ['hit', picked ? 'hit' : 'missed', 'hit'];
                const r = run(spacingSec, drive, shape, picked);
                const label = `drive ${drive} bend ${shape.join('/')} picked ${picked}`;
                if (r.realtime.join() !== want.join())
                  errors.push(`${label}: realtime ${r.realtime}`);
                if (r.offline.join() !== want.join()) errors.push(`${label}: offline ${r.offline}`);
                // The glide steps and the release (when the analyzer reports them) are extras in
                // both modes.
                if (r.realtimeExtras !== r.offlineExtras) {
                  errors.push(`${label}: extras ${r.realtimeExtras} vs ${r.offlineExtras}`);
                }
              }
            }
          }
          expect(errors).toEqual([]);
        });
      }
    }
  });
});
