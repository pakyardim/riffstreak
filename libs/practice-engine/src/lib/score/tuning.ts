/**
 * String tunings used when a song source carries no tuning information (MIDI import),
 * plus a heuristic that picks a sensible tuning for a pitch range.
 *
 * All tunings are open-string MIDI pitches, LOWEST string first (string 1 = lowest),
 * matching the conventions in `types.ts`.
 */

export type StringedInstrument = 'guitar' | 'bass';

export interface TuningPreset {
  /** Stable identifier, e.g. `guitar6-drop-d`. */
  id: string;
  /** Human readable name, e.g. "Drop D". */
  name: string;
  instrument: StringedInstrument;
  /** Open-string MIDI pitches, lowest string first. */
  strings: readonly number[];
}

/** Standard tunings, lowest string first. */
export const STANDARD_TUNINGS = {
  /** E2 A2 D3 G3 B3 E4 */
  guitar6: [40, 45, 50, 55, 59, 64],
  /** B1 E2 A2 D3 G3 B3 E4 */
  guitar7: [35, 40, 45, 50, 55, 59, 64],
  /** F#1 B1 E2 A2 D3 G3 B3 E4 */
  guitar8: [30, 35, 40, 45, 50, 55, 59, 64],
  /** E1 A1 D2 G2 */
  bass4: [28, 33, 38, 43],
  /** B0 E1 A1 D2 G2 */
  bass5: [23, 28, 33, 38, 43],
} as const satisfies Record<string, readonly number[]>;

export type StandardTuningId = keyof typeof STANDARD_TUNINGS;

/**
 * Known tunings, in order of preference (most common first) per instrument.
 * `guessTuningForPitchRange` picks from this list.
 */
export const TUNING_PRESETS: readonly TuningPreset[] = [
  {
    id: 'guitar6-standard',
    name: 'Standard',
    instrument: 'guitar',
    strings: STANDARD_TUNINGS.guitar6,
  },
  {
    id: 'guitar6-drop-d',
    name: 'Drop D',
    instrument: 'guitar',
    strings: [38, 45, 50, 55, 59, 64],
  },
  {
    id: 'guitar6-eb-standard',
    name: 'Eb Standard',
    instrument: 'guitar',
    strings: [39, 44, 49, 54, 58, 63],
  },
  {
    id: 'guitar6-d-standard',
    name: 'D Standard',
    instrument: 'guitar',
    strings: [38, 43, 48, 53, 57, 62],
  },
  {
    id: 'guitar6-drop-c-sharp',
    name: 'Drop C#',
    instrument: 'guitar',
    strings: [37, 44, 49, 54, 58, 63],
  },
  {
    id: 'guitar6-drop-c',
    name: 'Drop C',
    instrument: 'guitar',
    strings: [36, 43, 48, 53, 57, 62],
  },
  {
    id: 'guitar7-standard',
    name: '7-string Standard',
    instrument: 'guitar',
    strings: STANDARD_TUNINGS.guitar7,
  },
  {
    id: 'guitar7-drop-a',
    name: '7-string Drop A',
    instrument: 'guitar',
    strings: [33, 40, 45, 50, 55, 59, 64],
  },
  {
    id: 'guitar8-standard',
    name: '8-string Standard',
    instrument: 'guitar',
    strings: STANDARD_TUNINGS.guitar8,
  },
  {
    id: 'guitar8-drop-e',
    name: '8-string Drop E',
    instrument: 'guitar',
    strings: [28, 35, 40, 45, 50, 55, 59, 64],
  },
  {
    id: 'bass4-standard',
    name: 'Bass Standard',
    instrument: 'bass',
    strings: STANDARD_TUNINGS.bass4,
  },
  {
    id: 'bass4-eb-standard',
    name: 'Bass Eb Standard',
    instrument: 'bass',
    strings: [27, 32, 37, 42],
  },
  {
    id: 'bass4-drop-d',
    name: 'Bass Drop D',
    instrument: 'bass',
    strings: [26, 33, 38, 43],
  },
  {
    id: 'bass5-standard',
    name: '5-string Bass Standard',
    instrument: 'bass',
    strings: STANDARD_TUNINGS.bass5,
  },
];

/** Highest fret assumed reachable when judging whether a tuning covers a pitch range. */
const RANGE_MAX_FRET = 24;

/**
 * Picks a tuning (lowest string first) that can play every pitch in `minMidi..maxMidi`.
 *
 * Preference:
 * 1. a preset whose lowest open string is exactly `minMidi` (songs very often use the open
 *    low string, so this is the strongest hint: drop D songs bottom out at D2, 7-string songs at B1);
 * 2. otherwise the preset with the highest lowest string that still reaches `minMidi`
 *    (fewest changes from standard), ties broken by preset order;
 * 3. if nothing reaches that low, the preset with the most range (pitches below it get transposed
 *    by octaves later, see `assignFrets`).
 *
 * The top of the range is also respected: a preset is only chosen when `maxMidi` is reachable
 * within 24 frets on its highest string, if any preset can manage that.
 *
 * Returns a fresh array; callers may mutate it.
 */
export function guessTuningForPitchRange(
  minMidi: number,
  maxMidi: number,
  isBass: boolean
): number[] {
  const instrument: StringedInstrument = isBass ? 'bass' : 'guitar';
  const presets = TUNING_PRESETS.filter((p) => p.instrument === instrument);
  const fallback = isBass ? STANDARD_TUNINGS.bass4 : STANDARD_TUNINGS.guitar6;

  if (!Number.isFinite(minMidi) || !Number.isFinite(maxMidi)) {
    return [...fallback];
  }
  const lo = Math.round(Math.min(minMidi, maxMidi));
  const hi = Math.round(Math.max(minMidi, maxMidi));

  const reachesTop = (p: TuningPreset): boolean =>
    p.strings[p.strings.length - 1] + RANGE_MAX_FRET >= hi;
  const topOk = presets.filter(reachesTop);
  const pool = topOk.length > 0 ? topOk : presets;

  const exact = pool.find((p) => p.strings[0] === lo);
  if (exact) {
    return [...exact.strings];
  }

  let best: TuningPreset | null = null;
  for (const p of pool) {
    if (p.strings[0] <= lo && (best === null || p.strings[0] > best.strings[0])) {
      best = p;
    }
  }
  if (best) {
    return [...best.strings];
  }

  let lowest = pool[0];
  for (const p of pool) {
    if (p.strings[0] < lowest.strings[0]) {
      lowest = p;
    }
  }
  return [...lowest.strings];
}

/** Finds the preset matching `strings` (lowest first) exactly, or null. */
export function findTuningPreset(strings: readonly number[]): TuningPreset | null {
  return (
    TUNING_PRESETS.find(
      (p) => p.strings.length === strings.length && p.strings.every((v, i) => v === strings[i])
    ) ?? null
  );
}
