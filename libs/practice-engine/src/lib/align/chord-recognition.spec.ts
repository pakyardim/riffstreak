/**
 * Chord-recognition harness: confusion numbers of `checkPitch` on what the app really gets —
 * Karplus-Strong strums (dsp-synth) analysed by the real StreamAnalyzer — over many shapes, strum
 * spreads (15–25 ms), up / down strokes, clean and distorted takes, 44.1 / 48 kHz.
 *
 * The chord rule in pitch-presence.ts was tuned on seeds 1000–1005 (scratch harness, all 36
 * combinations of drive 0/6/8 × spread 15/20/25 ms × up/down × 44.1/48 kHz) and checked on seeds
 * 300–305 and 400–402. The seeds used here (5000+, 5100+, 5200+) were never used for tuning, so
 * these numbers are held-out estimates.
 *
 * Negatives: other chords (same root with the other third, power chord of the same root, other
 * roots, the shape moved), the root alone on one string in every octave of the guitar's range,
 * root + fifth dyads, and single notes ±1 / ±2 / ±5 / ±7 / ±12 away.
 *
 * Set CHORD_REPORT=1 to print the numbers and the confusion table.
 */
import { DEFAULT_MATCH_OPTIONS, type DetectedOnset, type NoteVerdict } from '../types';
import { checkPitch } from './matching';
import { makeReference } from '../../test-fixtures/align-fixtures';
import {
  analyzedChord,
  analyzedNote,
  CHORD_SHAPES,
  type ChordShapeName,
  type RenderOptions,
} from '../../test-fixtures/align-dsp-fixtures';

interface Condition extends RenderOptions {
  label: string;
}

/** Every drive × direction × sample-rate combination once, spreads cycling 15 / 20 / 25 ms. */
const CONDITIONS: Condition[] = [];
{
  let i = 0;
  for (const drive of [0, 6, 8]) {
    for (const direction of ['down', 'up'] as const) {
      for (const sampleRate of [48000, 44100]) {
        const spreadMs = [15, 20, 25][i % 3];
        for (const seed of [5000 + i, 5100 + i, 5200 + i]) {
          CONDITIONS.push({
            drive,
            direction,
            sampleRate,
            spreadMs,
            seed,
            label: `d${drive} ${direction} ${spreadMs}ms ${sampleRate / 1000}k s${seed}`,
          });
        }
        i++;
      }
    }
  }
}

const SHAPE_NAMES = Object.keys(CHORD_SHAPES) as ChordShapeName[];
/** E2, the lowest open string in standard tuning. */
const LOWEST_STRING_MIDI = 40;
/** Highest note the harness plays on one string (E5, 12th fret of the high E string). */
const HIGHEST_SINGLE_MIDI = 76;
const POWER_SHAPES = SHAPE_NAMES.filter((n) => /5$/.test(n));
/** Major, minor and seventh chords (3+ distinct tones). */
const FULL_SHAPES = SHAPE_NAMES.filter((n) => !POWER_SHAPES.includes(n));
const shape = (name: ChordShapeName): number[] => [...CHORD_SHAPES[name]];

/** Same root, other third. */
const MAJOR_MINOR: Array<[ChordShapeName, ChordShapeName]> = [
  ['E', 'Em'],
  ['A', 'Am'],
  ['D', 'Dm'],
  ['F', 'Fm'],
  ['B', 'Bm'],
  ['C', 'Cm'],
  ['Gbar', 'Gm'],
];
/** Full chord expected, power chord of the same root played. */
const POWER_FOR_FULL: Array<[ChordShapeName, ChordShapeName]> = [
  ['Em', 'E5'],
  ['E', 'E5'],
  ['A', 'A5'],
  ['Am', 'A5'],
  ['G', 'G5'],
  ['D', 'D5'],
  ['Dm', 'D5'],
  ['C', 'C5'],
  ['F', 'F5'],
  ['Fm', 'F5'],
  ['B', 'B5'],
  ['Bm', 'B5'],
  ['Cm', 'C5'],
  ['Gbar', 'G5'],
  ['Gm', 'G5'],
];

const eventCache = new Map<string, ReturnType<typeof makeReference>['events'][number]>();
function verdict(expected: number[], onset: DetectedOnset): NoteVerdict {
  const key = expected.join(',');
  let event = eventCache.get(key);
  if (!event) {
    event = makeReference({ events: [{ beat: 0, midi: expected }] }).events[0];
    eventCache.set(key, event);
  }
  return checkPitch(event, onset, DEFAULT_MATCH_OPTIONS).verdict;
}

interface Rate {
  hits: number;
  total: number;
  examples: string[];
}
const rate = (): Rate => ({ hits: 0, total: 0, examples: [] });
const add = (r: Rate, hit: boolean, example: string): void => {
  r.total++;
  if (hit) {
    r.hits++;
    if (r.examples.length < 12) r.examples.push(example);
  }
};
const share = (r: Rate): number => (r.total > 0 ? r.hits / r.total : 0);
const pct = (r: Rate): string => `${r.hits}/${r.total} (${(100 * share(r)).toFixed(1)} %)`;

interface Confusion {
  correct: Rate;
  correctByShape: Map<ChordShapeName, Rate>;
  correctByCondition: Map<string, Rate>;
  misses: string[];
  rootOnly: Rate;
  rootOnlyByOctave: Map<string, Rate>;
  majorMinor: Rate;
  powerForFull: Rate;
  powerForFullByChord: Map<string, Rate>;
  /** Power chord or root + fifth dyad of the same root, for a full chord (hits / partials). */
  rootFifth: Rate;
  rootFifthPartial: Rate;
  rootFifthByChord: Map<string, Rate>;
  otherRoot: Rate;
  transposed: Rate;
  singleRight: Rate;
  singleWrong: Rate;
  /** played -> expected -> hit rate */
  table: Map<ChordShapeName, Map<ChordShapeName, Rate>>;
}

function buildConfusion(): Confusion {
  const c: Confusion = {
    correct: rate(),
    correctByShape: new Map(SHAPE_NAMES.map((n) => [n, rate()])),
    correctByCondition: new Map(CONDITIONS.map((k) => [k.label, rate()])),
    misses: [],
    rootOnly: rate(),
    rootOnlyByOctave: new Map(['lowest', '+1 oct', '+2 oct'].map((k) => [k, rate()])),
    majorMinor: rate(),
    powerForFull: rate(),
    powerForFullByChord: new Map(POWER_FOR_FULL.map(([e]) => [e, rate()])),
    rootFifth: rate(),
    rootFifthPartial: rate(),
    rootFifthByChord: new Map(FULL_SHAPES.map((n) => [n, rate()])),
    otherRoot: rate(),
    transposed: rate(),
    singleRight: rate(),
    singleWrong: rate(),
    table: new Map(SHAPE_NAMES.map((p) => [p, new Map(SHAPE_NAMES.map((e) => [e, rate()]))])),
  };
  for (const cond of CONDITIONS) {
    const onsets = new Map(SHAPE_NAMES.map((n) => [n, analyzedChord(shape(n), cond)]));
    for (const played of SHAPE_NAMES) {
      const onset = onsets.get(played) as DetectedOnset;
      const pl = shape(played);
      for (const expected of SHAPE_NAMES) {
        const ex = shape(expected);
        const v = verdict(ex, onset);
        const hit = v === 'hit';
        const row = c.table.get(played)?.get(expected) as Rate;
        add(row, hit, cond.label);
        const label = `${expected} <- ${played} ${cond.label}`;
        if (expected === played) {
          add(c.correct, hit, label);
          add(c.correctByShape.get(played) as Rate, hit, label);
          add(c.correctByCondition.get(cond.label) as Rate, hit, label);
          if (!hit) c.misses.push(`${label}: ${v}`);
          continue;
        }
        if (
          MAJOR_MINOR.some(
            ([a, b]) => (a === expected && b === played) || (b === expected && a === played)
          )
        ) {
          add(c.majorMinor, hit, label);
        }
        const pff = POWER_FOR_FULL.find(([e, p]) => e === expected && p === played);
        if (pff) {
          add(c.powerForFull, hit, label);
          add(c.powerForFullByChord.get(expected) as Rate, hit, label);
        }
        if (POWER_SHAPES.includes(played) && FULL_SHAPES.includes(expected) && pl[0] === ex[0]) {
          add(c.rootFifth, hit, label);
          add(c.rootFifthPartial, v === 'partial-chord', label);
          add(c.rootFifthByChord.get(expected) as Rate, hit, label);
        }
        // Other roots, unless what was played contains every expected pitch class.
        if (ex[0] % 12 !== pl[0] % 12 && !ex.every((t) => pl.some((p) => (p - t) % 12 === 0))) {
          add(c.otherRoot, hit, label);
        }
      }
      // The same shape moved by a semitone .. a fifth. Voicings below E2 (the lowest string in
      // standard tuning) cannot be in a tab for this guitar and are skipped.
      for (const d of [-7, -5, -2, -1, 1, 2, 5, 7]) {
        const moved = pl.map((m) => m + d);
        if (moved[0] < LOWEST_STRING_MIDI) continue;
        add(c.transposed, verdict(moved, onset) === 'hit', `${played}${d > 0 ? '+' : ''}${d}`);
      }
    }
    // The root alone (one string) in every octave, for every chord of 3+ notes.
    for (const expected of SHAPE_NAMES) {
      const ex = shape(expected);
      if (ex.length < 3) continue;
      for (const [k, octave] of ['lowest', '+1 oct', '+2 oct'].entries()) {
        const midi = ex[0] + 12 * k;
        if (midi > HIGHEST_SINGLE_MIDI) continue;
        const hit = verdict(ex, analyzedNote(midi, cond)) === 'hit';
        const label = `${expected} <- ${midi} ${cond.label}`;
        add(c.rootOnly, hit, label);
        add(c.rootOnlyByOctave.get(octave) as Rate, hit, label);
      }
    }
    // Root + fifth dyads (two strings) for every full chord of that root.
    for (const root of [...new Set(FULL_SHAPES.map((n) => shape(n)[0]))]) {
      const onset = analyzedChord([root, root + 7], cond);
      for (const expected of FULL_SHAPES) {
        const ex = shape(expected);
        if (ex[0] !== root) continue;
        const v = verdict(ex, onset);
        const label = `${expected} <- ${root}+${root + 7} ${cond.label}`;
        add(c.rootFifth, v === 'hit', label);
        add(c.rootFifthPartial, v === 'partial-chord', label);
        add(c.rootFifthByChord.get(expected) as Rate, v === 'hit', label);
      }
    }
    // Single notes: right ones are hits, ±1 / ±2 / ±5 / ±7 / ±12 are wrong.
    for (const midi of [40, 45, 50, 55, 59, 64, 69]) {
      const onset = analyzedNote(midi, cond);
      add(c.singleRight, verdict([midi], onset) === 'hit', `${midi} ${cond.label}`);
      for (const d of [-12, -7, -5, -2, -1, 1, 2, 5, 7, 12]) {
        add(
          c.singleWrong,
          verdict([midi + d], onset) === 'hit',
          `${midi + d} <- ${midi} ${cond.label}`
        );
      }
    }
  }
  return c;
}

function report(c: Confusion): string {
  const lines: string[] = [];
  lines.push(`correct chords        ${pct(c.correct)}`);
  lines.push(
    `  by shape: ${[...c.correctByShape]
      .map(([n, r]) => `${n} ${(100 * share(r)).toFixed(0)}`)
      .join(', ')}`
  );
  lines.push(
    `  by condition: ${[...c.correctByCondition]
      .map(([n, r]) => `${n} ${(100 * share(r)).toFixed(0)}`)
      .join(', ')}`
  );
  lines.push(
    `root alone accepted   ${pct(c.rootOnly)} (${[...c.rootOnlyByOctave]
      .map(([k, r]) => `${k} ${pct(r)}`)
      .join(', ')})`
  );
  lines.push(`major <-> minor       ${pct(c.majorMinor)} ${c.majorMinor.examples.join('; ')}`);
  lines.push(`power for full chord  ${pct(c.powerForFull)}`);
  lines.push(
    `  by chord: ${[...c.powerForFullByChord]
      .map(([n, r]) => `${n} ${(100 * share(r)).toFixed(0)}`)
      .join(', ')}`
  );
  lines.push(`root+fifth for full   ${pct(c.rootFifth)}, partial-chord ${pct(c.rootFifthPartial)}`);
  lines.push(
    `  by chord: ${[...c.rootFifthByChord]
      .map(([n, r]) => `${n} ${(100 * share(r)).toFixed(0)}`)
      .join(', ')}`
  );
  lines.push(`other roots accepted  ${pct(c.otherRoot)}`);
  lines.push(`transposed accepted   ${pct(c.transposed)}`);
  lines.push(`single notes right    ${pct(c.singleRight)}`);
  lines.push(`single notes wrong    ${pct(c.singleWrong)}`);
  lines.push('confusion (row = played, column = expected, % hits):');
  lines.push(`      ${SHAPE_NAMES.map((n) => n.padStart(5)).join('')}`);
  for (const played of SHAPE_NAMES) {
    const row = c.table.get(played) as Map<ChordShapeName, Rate>;
    lines.push(
      played.padEnd(6) +
        SHAPE_NAMES.map((e) => {
          const r = row.get(e) as Rate;
          return (r.hits === 0 ? '.' : (100 * share(r)).toFixed(0)).padStart(5);
        }).join('')
    );
  }
  return lines.join('\n');
}

describe('chord recognition on real analyzer output (held-out seeds)', () => {
  let c: Confusion;
  beforeAll(() => {
    c = buildConfusion();
    // Printed on request only (CHORD_REPORT=1); warn is the allowed console channel.
    if (process.env['CHORD_REPORT']) console.warn(report(c));
  }, 240_000);

  it('recognises correctly strummed chords', () => {
    // Open, barre and power chords, 15–25 ms strums, both directions, clean and distorted.
    expect(share(c.correct), c.misses.join('\n')).toBeGreaterThanOrEqual(0.96);
    for (const [name, r] of c.correctByShape) {
      expect(share(r), `${name}: ${pct(r)}`).toBeGreaterThanOrEqual(0.9);
    }
    // Each factor (drive, direction, spread, sample rate) over all its takes; one take of 24
    // chords (a single seed) may lose a few more.
    const byFactor = new Map<string, Rate>();
    for (const cond of CONDITIONS) {
      const r = c.correctByCondition.get(cond.label) as Rate;
      const factors = [`drive ${cond.drive}`, cond.direction ?? 'down', `${cond.spreadMs} ms`];
      for (const key of [...factors, `${cond.sampleRate} Hz`]) {
        const f = byFactor.get(key) ?? rate();
        f.hits += r.hits;
        f.total += r.total;
        byFactor.set(key, f);
      }
      expect(share(r), `${cond.label}: ${pct(r)}`).toBeGreaterThanOrEqual(0.85);
    }
    for (const [key, r] of byFactor) {
      expect(share(r), `${key}: ${pct(r)}`).toBeGreaterThanOrEqual(0.95);
    }
  });

  it('does not accept the root alone, in any octave, for a chord of three or more notes', () => {
    expect(share(c.rootOnly), c.rootOnly.examples.join('\n')).toBeLessThanOrEqual(0.02);
    for (const [octave, r] of c.rootOnlyByOctave) {
      expect(share(r), `${octave}: ${r.examples.join('\n')}`).toBeLessThanOrEqual(0.02);
    }
  });

  it('rarely accepts a power chord or root + fifth for the full chord, and never as a rule', () => {
    expect(share(c.rootFifth), report(c)).toBeLessThanOrEqual(0.12);
    // Low major thirds a tenth above a lower chord tone (G#3 over E2 in E / E7, A3 over F2 in F)
    // are hardly measurable; those chords may slip more often, but not as a rule.
    for (const [name, r] of c.rootFifthByChord) {
      const limit = ['E', 'E7', 'F'].includes(name) ? 0.4 : 0.25;
      expect(share(r), `${name}: ${pct(r)}\n${r.examples.join('\n')}`).toBeLessThanOrEqual(limit);
    }
  });

  it('rejects the same root with the other third (major vs minor)', () => {
    expect(share(c.majorMinor), c.majorMinor.examples.join('\n')).toBeLessThanOrEqual(0.03);
  });

  it('rejects chords of other roots and transposed chords', () => {
    expect(share(c.otherRoot), c.otherRoot.examples.join('\n')).toBeLessThanOrEqual(0.02);
    expect(share(c.transposed), c.transposed.examples.join('\n')).toBeLessThanOrEqual(0.02);
  });

  it('accepts right single notes and rejects notes ±1, ±2, ±5, ±7, ±12 away', () => {
    expect(share(c.singleRight)).toBe(1);
    expect(c.singleWrong.hits, c.singleWrong.examples.join('\n')).toBe(0);
  });

  it('rarely accepts a power chord for a full chord whose third is clearly audible', () => {
    // Every chord but E / E7 / F (masked low major thirds, see above): the third decides.
    const audible: ChordShapeName[] = [
      'Em',
      'A',
      'Am',
      'Dm',
      'G',
      'C',
      'D',
      'Bm',
      'B',
      'Cm',
      'Gbar',
      'Gm',
      'Fm',
    ];
    const r = rate();
    for (const name of audible) {
      const x = c.powerForFullByChord.get(name) as Rate;
      r.hits += x.hits;
      r.total += x.total;
    }
    expect(share(r), report(c)).toBeLessThanOrEqual(0.1);
  });
});
