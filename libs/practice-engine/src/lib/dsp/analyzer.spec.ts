import {
  addNoise,
  addNoiseBursts,
  distort,
  levelsOf,
  mixInto,
  onsetsOf,
  pluck,
  pushInBlocks,
  renderNotes,
  renderPicking,
  strumNotes,
  type NoteSpec,
  type PickedNote,
} from '../../test-fixtures/dsp-synth';
import { type AnalyzerEvent, type DetectedOnset, SALIENCE_MIN_MIDI, SALIENCE_SIZE } from '../types';
import { StreamAnalyzer } from './analyzer';

/** Arbitrary AudioContext frame offset: event times must be absolute (startFrame based). */
const BASE_FRAME = 1_234_567;

function analyze(
  signal: Float32Array,
  sampleRate: number,
  blockSize = 512,
  options: Partial<ConstructorParameters<typeof StreamAnalyzer>[0]> = {}
): { events: AnalyzerEvent[]; onsets: DetectedOnset[]; analyzer: StreamAnalyzer } {
  const analyzer = new StreamAnalyzer({ sampleRate, ...options });
  const events = pushInBlocks(analyzer, signal, blockSize, BASE_FRAME);
  return { events, onsets: onsetsOf(events), analyzer };
}

/** Onset time in seconds from the start of the signal. */
const rel = (o: DetectedOnset, sampleRate: number): number => o.timeSec - BASE_FRAME / sampleRate;

const sal = (o: DetectedOnset, midi: number): number => o.salience[midi - SALIENCE_MIN_MIDI];

function singleNote(midi: number, sampleRate: number, atSec = 0.3, totalSec = 1.2): Float32Array {
  const out = new Float32Array(Math.round(totalSec * sampleRate));
  mixInto(
    out,
    pluck({ midi, sampleRate, durationSec: totalSec - atSec, amplitude: 0.4 }),
    Math.round(atSec * sampleRate)
  );
  return out;
}

describe('StreamAnalyzer', () => {
  describe('single notes', () => {
    const notes: Array<[string, number]> = [
      ['E2', 40],
      ['A2', 45],
      ['D3', 50],
      ['G3', 55],
      ['B3', 59],
      ['E4', 64],
      ['A3 (12th fret A string)', 57],
      ['A4', 69],
    ];
    for (const sampleRate of [44100, 48000, 96000]) {
      for (const [name, midi] of notes) {
        it(`${name} @ ${sampleRate} Hz: pitch within 0.35 st, onset error < 12 ms`, () => {
          const { onsets } = analyze(singleNote(midi, sampleRate), sampleRate);
          expect(onsets).toHaveLength(1);
          const o = onsets[0];
          expect(o.kind).toBe('attack');
          expect(Math.abs(rel(o, sampleRate) - 0.3) * 1000).toBeLessThan(12);
          expect(o.pitchMidi).not.toBeNull();
          expect(Math.abs((o.pitchMidi as number) - midi)).toBeLessThan(0.35);
          expect(o.pitchConfidence).toBeGreaterThan(0.8);
          expect(o.salience).toHaveLength(SALIENCE_SIZE);
          expect(Math.max(...o.salience)).toBeCloseTo(1, 6);
          expect(sal(o, midi)).toBeGreaterThan(sal(o, midi + 12));
          expect(o.rmsDb).toBeGreaterThan(-40);
          expect(o.strength).toBeGreaterThan(0.3);
        });
      }
    }

    it('drop-tuning B1 is tracked', () => {
      const { onsets } = analyze(singleNote(35, 48000), 48000);
      expect(onsets).toHaveLength(1);
      expect(Math.abs((onsets[0].pitchMidi as number) - 35)).toBeLessThan(0.35);
    });

    it('distorted single notes keep the right pitch', () => {
      for (const midi of [40, 45, 50, 55, 59, 64, 69]) {
        const { onsets } = analyze(distort(singleNote(midi, 48000), 10), 48000);
        expect(onsets, `midi ${midi}`).toHaveLength(1);
        expect(Math.abs(rel(onsets[0], 48000) - 0.3) * 1000).toBeLessThan(12);
        expect(Math.abs((onsets[0].pitchMidi as number) - midi)).toBeLessThan(0.35);
      }
    });
  });

  describe('sequences', () => {
    const line = [40, 43, 45, 47, 50, 52, 55, 57];
    const eighth = 60 / 150 / 2; // 150 bpm eighth notes = 200 ms
    const starts = line.map((_, i) => 0.2 + i * eighth);

    function checkSequence(onsets: DetectedOnset[], sampleRate: number, checkPitch: boolean): void {
      expect(onsets).toHaveLength(8);
      onsets.forEach((o, i) => {
        expect(o.kind).toBe('attack');
        expect(Math.abs(rel(o, sampleRate) - starts[i]) * 1000).toBeLessThan(12);
        if (checkPitch) expect(Math.abs((o.pitchMidi as number) - line[i])).toBeLessThan(0.35);
      });
    }

    it('8 notes at 150 bpm eighths (one string) -> exactly 8 onsets with the right pitches', () => {
      for (const sampleRate of [44100, 48000, 96000]) {
        const notes: NoteSpec[] = line.map((midi, i) => ({
          midi,
          startSec: starts[i],
          amplitude: 0.35,
          durationSec: eighth,
        }));
        checkSequence(
          analyze(renderNotes(notes, 2.2, sampleRate), sampleRate).onsets,
          sampleRate,
          true
        );
      }
    });

    it('8 notes on different strings, all ringing -> exactly 8 onsets', () => {
      const notes: NoteSpec[] = line.map((midi, i) => ({
        midi,
        startSec: starts[i],
        amplitude: 0.35,
      }));
      const { onsets } = analyze(renderNotes(notes, 2.2, 48000), 48000);
      checkSequence(onsets, 48000, false);
      // Every played note is present in the salience even though the estimate may be an octave off.
      onsets.forEach((o, i) => expect(sal(o, line[i])).toBeGreaterThan(0.3));
    });

    it('distorted 8-note line -> exactly 8 onsets', () => {
      const notes: NoteSpec[] = line.map((midi, i) => ({
        midi,
        startSec: starts[i],
        amplitude: 0.35,
        durationSec: eighth,
      }));
      const { onsets } = analyze(distort(renderNotes(notes, 2.2, 48000), 10), 48000);
      checkSequence(onsets, 48000, true);
    });

    it('palm-muted chugs (16ths at 120 bpm), clean and distorted -> every chug found', () => {
      const notes: NoteSpec[] = Array.from({ length: 12 }, (_, i) => ({
        midi: 40,
        startSec: 0.2 + i * 0.125,
        amplitude: 0.4,
        decaySec: 0.25,
        brightness: 0.3,
        durationSec: 0.1,
      }));
      const sig = renderNotes(notes, 2, 48000);
      for (const x of [sig, distort(sig, 12)]) {
        const { onsets } = analyze(x, 48000);
        expect(onsets).toHaveLength(12);
        onsets.forEach((o, i) => {
          expect(Math.abs(rel(o, 48000) - notes[i].startSec) * 1000).toBeLessThan(12);
          expect(Math.abs((o.pitchMidi as number) - 40)).toBeLessThan(0.35);
        });
      }
    });

    it('result does not depend on the block size', () => {
      const notes: NoteSpec[] = line.map((midi, i) => ({
        midi,
        startSec: starts[i],
        amplitude: 0.35,
        durationSec: eighth,
      }));
      const sig = renderNotes(notes, 2.2, 48000);
      const ref = analyze(sig, 48000, 512).onsets;
      for (const block of [128, 300, 1024, 4096]) {
        const got = analyze(sig, 48000, block).onsets;
        expect(got).toHaveLength(ref.length);
        got.forEach((o, i) => {
          expect(o.timeSec).toBeCloseTo(ref[i].timeSec, 9);
          expect(o.pitchMidi).toBeCloseTo(ref[i].pitchMidi as number, 6);
        });
      }
    });
  });

  describe('high gain: picks over ringing strings', () => {
    /** 16 picks cycling through `pattern` ([midi, string]); a re-pick cuts its string's note. */
    function picks(pattern: Array<[number, number]>, ioiSec: number): PickedNote[] {
      return Array.from({ length: 16 }, (_, i) => ({
        midi: pattern[i % pattern.length][0],
        string: pattern[i % pattern.length][1],
        startSec: 0.3 + i * ioiSec,
        amplitude: 0.35,
      }));
    }

    function expectEachPickOnce(
      onsets: DetectedOnset[],
      notes: PickedNote[],
      sampleRate: number,
      label: string
    ): void {
      expect(onsets, label).toHaveLength(notes.length);
      notes.forEach((n, i) => {
        expect(onsets[i].kind, `${label} #${i}`).toBe('attack');
        const errMs = Math.abs(rel(onsets[i], sampleRate) - n.startSec) * 1000;
        expect(errMs, `${label} #${i}`).toBeLessThan(12);
      });
    }

    const riffs: Array<[string, Array<[number, number]>]> = [
      ['same string re-picked (E2)', [[40, 6]]],
      ['same string re-picked (A2)', [[45, 5]]],
      [
        'pedal riff: open E2 + fretted A string, both ringing',
        [
          [40, 6],
          [47, 5],
          [40, 6],
          [48, 5],
          [40, 6],
          [50, 5],
          [40, 6],
          [48, 5],
        ],
      ],
      [
        'two strings ringing (E2 / B2)',
        [
          [40, 6],
          [47, 5],
        ],
      ],
      [
        'octave jumps on one string (E2 / E3)',
        [
          [40, 6],
          [52, 6],
        ],
      ],
      [
        'octave jumps on one string (A2 / A3)',
        [
          [45, 5],
          [57, 5],
        ],
      ],
    ];

    for (const [name, pattern] of riffs) {
      it(`${name}: every pick is one attack (16ths at 140 and 120 bpm, drive 10 and 12)`, () => {
        for (const ioi of [0.107, 0.125]) {
          const notes = picks(pattern, ioi);
          const clean = renderPicking(notes, 0.3 + 16 * ioi + 0.3, 48000);
          for (const drive of [10, 12]) {
            const { onsets } = analyze(distort(clean, drive), 48000);
            expectEachPickOnce(onsets, notes, 48000, `ioi ${ioi} drive ${drive}`);
          }
        }
      });
    }

    it('the pedal riff works at 44.1 and 96 kHz too', () => {
      const notes = picks(riffs[2][1], 0.107);
      for (const sampleRate of [44100, 96000]) {
        const sig = distort(renderPicking(notes, 2.3, sampleRate), 10);
        expectEachPickOnce(analyze(sig, sampleRate).onsets, notes, sampleRate, `${sampleRate} Hz`);
      }
    });

    it('distorted legato and vibrato still add no attacks', () => {
      const legato = renderNotes(
        [
          {
            midi: 45,
            startSec: 0.3,
            amplitude: 0.4,
            legato: [
              { atSec: 0.3, midi: 47 },
              { atSec: 0.6, midi: 45 },
            ],
          },
        ],
        1.6,
        48000
      );
      const kinds = analyze(distort(legato, 10), 48000).onsets.map((o) => o.kind);
      expect(kinds).toEqual(['attack', 'pitch-change', 'pitch-change']);
      // 6 Hz vibrato, +-0.3 semitone.
      const steps = Array.from({ length: 300 }, (_, i) => ({
        atSec: 0.05 + i * 0.004,
        midi: 55 + 0.3 * Math.sin(2 * Math.PI * 6 * i * 0.004),
        glideMs: 4,
      }));
      const vibrato = renderNotes(
        [{ midi: 55, startSec: 0.2, amplitude: 0.4, decaySec: 5, legato: steps }],
        1.6,
        48000
      );
      for (const drive of [10, 20]) {
        expect(analyze(distort(vibrato, drive), 48000).onsets, `drive ${drive}`).toHaveLength(1);
      }
    });
  });

  describe('entries after silence', () => {
    it('a fast phrase starting from digital silence: the 2nd note is an attack too', () => {
      for (const ioi of [0.094, 0.107]) {
        for (const interval of [0, 2]) {
          for (const drive of [0, 8]) {
            for (let trial = 0; trial < 4; trial++) {
              const base = 40 + trial * 3;
              const notes: NoteSpec[] = [0, 1, 2, 3].map((k) => ({
                midi: k === 1 ? base + interval : base,
                startSec: 0.4 + k * ioi,
                amplitude: 0.35,
                durationSec: ioi,
                seed: 50 + trial * 7 + k,
              }));
              const clean = renderNotes(notes, 1.2, 48000);
              const { onsets } = analyze(drive > 0 ? distort(clean, drive) : clean, 48000);
              const label = `ioi ${ioi} +${interval} st drive ${drive} base ${base}`;
              expect(onsets, label).toHaveLength(4);
              onsets.forEach((o, i) => {
                expect(o.kind, `${label} #${i}`).toBe('attack');
                const errMs = Math.abs(rel(o, 48000) - notes[i].startSec) * 1000;
                expect(errMs, `${label} #${i}`).toBeLessThan(12);
              });
            }
          }
        }
      }
    });
  });

  describe('chords', () => {
    const eMajor = [40, 47, 52, 56, 59, 64];

    it('strummed E major (15 ms spread) -> one onset; chord tones above their neighbours', () => {
      for (const seed of [1, 2, 3]) {
        const sig = renderNotes(
          strumNotes({ midis: eMajor, startSec: 0.3, spreadMs: 15, seed }),
          1.5,
          48000
        );
        const { onsets } = analyze(sig, 48000);
        expect(onsets).toHaveLength(1);
        const o = onsets[0];
        expect(Math.abs(rel(o, 48000) - 0.3) * 1000).toBeLessThan(12);
        for (const m of eMajor) {
          expect(sal(o, m), `midi ${m}`).toBeGreaterThan(sal(o, m - 1));
          expect(sal(o, m), `midi ${m}`).toBeGreaterThan(sal(o, m + 1));
          expect(sal(o, m)).toBeGreaterThan(0.3);
        }
      }
    });

    it('slow 30 ms strum, upstroke and distorted strums still give one onset', () => {
      const variants = [
        renderNotes(strumNotes({ midis: eMajor, startSec: 0.3, spreadMs: 30 }), 1.5, 48000),
        renderNotes(
          strumNotes({ midis: eMajor, startSec: 0.3, spreadMs: 20, direction: 'up' }),
          1.5,
          48000
        ),
        distort(
          renderNotes(strumNotes({ midis: [40, 47, 52], startSec: 0.3, spreadMs: 10 }), 1.5, 48000),
          10
        ),
      ];
      for (const sig of variants) expect(analyze(sig, 48000).onsets).toHaveLength(1);
    });

    it('chord changes are separate onsets', () => {
      const notes = [
        ...strumNotes({ midis: eMajor, startSec: 0.3, spreadMs: 15, durationSec: 0.5, seed: 4 }),
        ...strumNotes({
          midis: [45, 52, 57, 61, 64],
          startSec: 0.8,
          spreadMs: 15,
          durationSec: 0.5,
          seed: 5,
        }),
        ...strumNotes({ midis: [43, 47, 50, 55, 59, 67], startSec: 1.3, spreadMs: 15, seed: 6 }),
      ];
      const { onsets } = analyze(renderNotes(notes, 2.2, 48000), 48000);
      expect(onsets.map((o) => Math.round(rel(o, 48000) * 10) / 10)).toEqual([0.3, 0.8, 1.3]);
    });
  });

  describe('sustain, legato and noise', () => {
    it('a long sustained note does not retrigger (clean, distorted, chord)', () => {
      const note = renderNotes(
        [{ midi: 40, startSec: 0.2, amplitude: 0.4, decaySec: 6 }],
        4,
        48000
      );
      const chord = renderNotes(
        strumNotes({ midis: [40, 47, 52, 56, 59, 64], startSec: 0.2, spreadMs: 20, decaySec: 5 }),
        4,
        48000
      );
      // Two slightly detuned unison strings beat against each other.
      const beating = renderNotes(
        [
          { midi: 64, startSec: 0.2, amplitude: 0.3, decaySec: 5 },
          { midi: 64.06, startSec: 0.205, amplitude: 0.3, decaySec: 5 },
        ],
        4,
        48000
      );
      for (const sig of [note, distort(note, 10), chord, distort(chord, 8), beating]) {
        const { onsets } = analyze(sig, 48000);
        expect(onsets).toHaveLength(1);
      }
    });

    it('hammer-on A3 -> B3 without a new attack -> one pitch-change onset', () => {
      for (const sampleRate of [44100, 48000, 96000]) {
        const sig = renderNotes(
          [{ midi: 57, startSec: 0.3, amplitude: 0.4, legato: [{ atSec: 0.3, midi: 59 }] }],
          1.4,
          sampleRate
        );
        const { onsets } = analyze(sig, sampleRate);
        expect(onsets.map((o) => o.kind)).toEqual(['attack', 'pitch-change']);
        const pc = onsets[1];
        expect(Math.abs(rel(pc, sampleRate) - 0.6) * 1000).toBeLessThan(15);
        expect(Math.abs((pc.pitchMidi as number) - 59)).toBeLessThan(0.35);
        expect(pc.strength).toBeLessThan(onsets[0].strength);
        expect(sal(pc, 59)).toBeGreaterThan(sal(pc, 57));
      }
    });

    it('hammer-on + pull-off on a low string -> two pitch-change onsets', () => {
      const sig = renderNotes(
        [
          {
            midi: 45,
            startSec: 0.3,
            amplitude: 0.4,
            legato: [
              { atSec: 0.3, midi: 47 },
              { atSec: 0.6, midi: 45 },
            ],
          },
        ],
        1.6,
        48000
      );
      const { onsets } = analyze(sig, 48000);
      expect(onsets.map((o) => o.kind)).toEqual(['attack', 'pitch-change', 'pitch-change']);
      expect(Math.abs(rel(onsets[1], 48000) - 0.6) * 1000).toBeLessThan(15);
      expect(Math.abs(rel(onsets[2], 48000) - 0.9) * 1000).toBeLessThan(15);
      expect(Math.abs((onsets[1].pitchMidi as number) - 47)).toBeLessThan(0.35);
      expect(Math.abs((onsets[2].pitchMidi as number) - 45)).toBeLessThan(0.35);
    });

    it('vibrato does not produce onsets', () => {
      const legato = Array.from({ length: 30 }, (_, i) => ({
        atSec: 0.1 + i * 0.03,
        midi: 57 + (i % 2 === 0 ? 0.35 : -0.35),
        glideMs: 25,
      }));
      const sig = renderNotes(
        [{ midi: 57, startSec: 0.2, amplitude: 0.4, decaySec: 5, legato }],
        1.5,
        48000
      );
      expect(analyze(sig, 48000).onsets).toHaveLength(1);
    });

    it('a stream that starts inside a ringing note or on a noisy line has no onset at 0', () => {
      const ringing = singleNote(45, 48000, 0.3, 1.5).subarray(Math.round(0.5 * 48000));
      expect(analyze(ringing, 48000).onsets).toHaveLength(0);
      expect(analyze(addNoise(new Float32Array(48000 * 2), -30, 5), 48000).onsets).toHaveLength(0);
    });

    it('silence and low noise produce no onsets', () => {
      expect(analyze(new Float32Array(48000 * 2), 48000).onsets).toHaveLength(0);
      expect(analyze(addNoise(new Float32Array(48000 * 2), -70), 48000).onsets).toHaveLength(0);
      expect(analyze(addNoise(new Float32Array(48000 * 2), -62, 7), 48000).onsets).toHaveLength(0);
    });

    it('string noise bursts below the gate do not trigger', () => {
      const sig = addNoise(
        addNoiseBursts(new Float32Array(48000 * 2), 48000, [0.3, 0.7, 1.1, 1.5], 30, -62),
        -75
      );
      expect(analyze(sig, 48000).onsets).toHaveLength(0);
      // ... but the same bursts above the gate do.
      const loud = addNoiseBursts(
        new Float32Array(48000 * 2),
        48000,
        [0.3, 0.7, 1.1, 1.5],
        30,
        -30
      );
      expect(analyze(loud, 48000).onsets).toHaveLength(4);
    });

    it('a quiet note just above the gate is detected; below it is not', () => {
      const quiet = new Float32Array(48000);
      mixInto(
        quiet,
        pluck({ midi: 52, sampleRate: 48000, durationSec: 0.7, amplitude: 0.006 }),
        9600
      );
      expect(analyze(quiet, 48000).onsets).toHaveLength(1);
      expect(analyze(quiet, 48000, 512, { noiseGateDb: -30 }).onsets).toHaveLength(0);
    });

    it('DC offset and NaN samples are harmless', () => {
      const sig = singleNote(45, 48000);
      for (let i = 0; i < sig.length; i++) sig[i] += 0.05;
      sig[1000] = NaN;
      sig[2000] = Infinity;
      const { onsets, events } = analyze(sig, 48000);
      expect(onsets).toHaveLength(1);
      expect(Math.abs((onsets[0].pitchMidi as number) - 45)).toBeLessThan(0.35);
      for (const l of levelsOf(events)) expect(Number.isFinite(l.rmsDb)).toBe(true);
    });
  });

  describe('timing and stream handling', () => {
    it('emits each attack 40-60 ms after it happened', () => {
      const sampleRate = 48000;
      const notes: NoteSpec[] = [0.2, 0.5, 0.8].map((t, i) => ({
        midi: 45 + i * 5,
        startSec: t,
        amplitude: 0.4,
        durationSec: 0.3,
      }));
      const sig = renderNotes(notes, 1.3, sampleRate);
      const analyzer = new StreamAnalyzer({ sampleRate });
      const delays: number[] = [];
      for (let i = 0; i < sig.length; i += 128) {
        const block = sig.slice(i, i + 128);
        for (const o of onsetsOf(analyzer.push(block, i))) {
          delays.push(((i + block.length) / sampleRate - o.timeSec) * 1000);
        }
      }
      expect(delays).toHaveLength(3);
      for (const d of delays) {
        expect(d).toBeGreaterThanOrEqual(40);
        expect(d).toBeLessThanOrEqual(60);
      }
      expect(analyzer.latencyMs).toBeGreaterThan(40);
      expect(analyzer.latencyMs).toBeLessThan(55);
    });

    it('level events every levelIntervalMs with correct levels', () => {
      const sampleRate = 48000;
      const sine = new Float32Array(sampleRate);
      for (let i = 0; i < sine.length; i++)
        sine[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
      for (const block of [128, 4096]) {
        const levels = levelsOf(analyze(sine, sampleRate, block).events);
        expect(levels).toHaveLength(20);
        for (let i = 1; i < levels.length; i++) {
          expect((levels[i].timeSec - levels[i - 1].timeSec) * 1000).toBeCloseTo(50, 6);
        }
        expect(levels[0].timeSec).toBeCloseTo((BASE_FRAME + 2400) / sampleRate, 9);
        const last = levels[levels.length - 1];
        expect(last.rmsDb).toBeCloseTo(-23, 0); // 0.1 / sqrt(2)
        expect(last.peakDb).toBeCloseTo(-20, 0);
      }
      const fast = levelsOf(analyze(sine, sampleRate, 512, { levelIntervalMs: 20 }).events);
      expect(fast).toHaveLength(50);
      const silent = levelsOf(analyze(new Float32Array(4800), sampleRate).events);
      expect(silent.every((l) => l.rmsDb === -120 && l.peakDb === -120)).toBe(true);
    });

    it('events come out ordered by time', () => {
      const notes: NoteSpec[] = [0.2, 0.45, 0.7].map((t) => ({
        midi: 50,
        startSec: t,
        amplitude: 0.4,
        durationSec: 0.24,
      }));
      const analyzer = new StreamAnalyzer({ sampleRate: 48000 });
      const sig = renderNotes(notes, 1.2, 48000);
      for (let i = 0; i < sig.length; i += 2048) {
        const ev = analyzer.push(sig.slice(i, i + 2048), i);
        const t = ev.map((e) => (e.type === 'onset' ? e.onset.timeSec : e.level.timeSec));
        for (let k = 1; k < t.length; k++) expect(t[k]).toBeGreaterThanOrEqual(t[k - 1]);
      }
    });

    it('a gap in startFrame restarts the history and keeps absolute times', () => {
      const sampleRate = 48000;
      const notes: NoteSpec[] = [
        { midi: 45, startSec: 0.2, amplitude: 0.4, durationSec: 0.3 },
        { midi: 50, startSec: 0.97, amplitude: 0.4 }, // 30 ms before the gap: still pending
      ];
      const first = renderNotes(notes, 1, sampleRate);
      const second = singleNote(55, sampleRate, 0.3, 1);
      const analyzer = new StreamAnalyzer({ sampleRate });
      const events = pushInBlocks(analyzer, first, 512, 0);
      const gapStart = sampleRate * 5; // the context skipped 4 s
      const afterGap = pushInBlocks(analyzer, second, 512, gapStart);
      const onsets = [...onsetsOf(events), ...onsetsOf(afterGap)];
      expect(onsets).toHaveLength(3);
      expect(onsets[0].timeSec).toBeCloseTo(0.2, 2);
      expect(onsets[1].timeSec).toBeCloseTo(0.97, 2); // flushed with a truncated window
      expect(onsets[2].timeSec).toBeCloseTo(5.3, 2);
      expect(Math.abs((onsets[2].pitchMidi as number) - 55)).toBeLessThan(0.35);
    });

    it('reset() starts over', () => {
      const sig = singleNote(50, 48000);
      const analyzer = new StreamAnalyzer({ sampleRate: 48000 });
      const a = onsetsOf(pushInBlocks(analyzer, sig.subarray(0, 20000), 512, 0));
      analyzer.reset();
      const b = onsetsOf(pushInBlocks(analyzer, sig, 512, 0));
      expect(a).toHaveLength(1);
      expect(b).toHaveLength(1);
      expect(b[0].timeSec).toBeCloseTo(0.3, 3);
    });

    it('rejects unsupported sample rates and clamps options', () => {
      expect(() => new StreamAnalyzer({ sampleRate: 1000 })).toThrow(RangeError);
      expect(() => new StreamAnalyzer({ sampleRate: NaN })).toThrow(RangeError);
      const a = new StreamAnalyzer({ sampleRate: 48000, sensitivity: 7, minMidi: 30, maxMidi: 20 });
      expect(a.options.sensitivity).toBe(1);
      expect(a.options.maxMidi).toBeGreaterThan(a.options.minMidi);
      expect(a.hopSize).toBe(256);
      expect(a.fftSize).toBe(2048);
      expect(new StreamAnalyzer({ sampleRate: 96000 }).fftSize).toBe(4096);
      expect(new StreamAnalyzer({ sampleRate: 44100 }).hopSize).toBe(256);
    });
  });

  it('performance: 10 s of 48 kHz audio in 512-sample blocks', () => {
    const sampleRate = 48000;
    const sig = new Float32Array(sampleRate * 10);
    for (let i = 0; i < 36; i++) {
      const midi = 40 + ((i * 5) % 24);
      mixInto(
        sig,
        pluck({ midi, sampleRate, durationSec: 0.25, amplitude: 0.3, muteAtSec: 0.24 }),
        Math.round((0.1 + i * 0.245) * sampleRate)
      );
    }
    const strum = renderNotes(
      strumNotes({ midis: [40, 47, 52, 56, 59, 64], startSec: 0, spreadMs: 15 }),
      0.5,
      sampleRate
    );
    mixInto(sig, strum, Math.round(9.3 * sampleRate));
    addNoise(sig, -70);

    const analyzer = new StreamAnalyzer({ sampleRate });
    let worst = 0;
    let onsets = 0;
    const t0 = performance.now();
    for (let i = 0; i < sig.length; i += 512) {
      const b0 = performance.now();
      onsets += onsetsOf(analyzer.push(sig.subarray(i, i + 512), i)).length;
      worst = Math.max(worst, performance.now() - b0);
    }
    const elapsed = performance.now() - t0;
    const blocks = Math.ceil(sig.length / 512);
    // eslint-disable-next-line no-console -- the timing is part of the test output on purpose
    console.log(
      `[dsp perf] 10 s @ 48 kHz: ${elapsed.toFixed(0)} ms total, ` +
        `${((elapsed / blocks) * 1000).toFixed(0)} us/block avg, ${worst.toFixed(2)} ms worst block, ${onsets} onsets`
    );
    expect(onsets).toBe(37);
    expect(elapsed).toBeLessThan(3000);
    expect(elapsed / blocks).toBeLessThan(2);
  });
});
