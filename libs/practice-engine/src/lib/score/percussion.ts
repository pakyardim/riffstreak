/**
 * Percussion articulations for General MIDI drum keys (channel 10), as alphaTab defines them.
 *
 * alphaTab's importers register every articulation a drum track uses in
 * `Track.percussionArticulations` and store the list index in `Note.percussionArticulation`;
 * the Guitar Pro exporter relies on that. alphaTab's articulation table (PercussionMapper) is not
 * part of its public API, so the entries needed for GM drum keys are mirrored here with the exact
 * same ids, element names, staff lines, note heads and output keys as alphaTab 1.9.
 * (`percussion.spec.ts` checks the output keys against alphaTab's own fallback lookup.)
 *
 * Internal module, not re-exported from the package index.
 */
import * as alphaTab from '@coderline/alphatab';

type Glyph = alphaTab.model.MusicFontSymbol;
type Placement = alphaTab.model.TechniqueSymbolPlacement;

/** [id (= GM key), element, staffLine, outputMidi, headDefault, headHalf, headWhole, technique, placement] */
type ArticulationRow = [number, string, number, number, Glyph, Glyph, Glyph, Glyph?, Placement?];

const S = alphaTab.model.MusicFontSymbol;
const BLACK = S.NoteheadBlack;
const HALF = S.NoteheadHalf;
const WHOLE = S.NoteheadWhole;
const X = S.NoteheadXBlack;
const CIRCLE_X = S.NoteheadCircleX;
const DIAMOND = S.NoteheadDiamondWhite;
const HEAVY_X = S.NoteheadHeavyX;
const HEAVY_X_HAT = S.NoteheadHeavyXHat;
const TRIANGLE_BLACK = S.NoteheadTriangleUpBlack;
const TRIANGLE_HALF = S.NoteheadTriangleUpHalf;
const TRIANGLE_WHOLE = S.NoteheadTriangleUpWhole;
const SLASHED = S.NoteheadSlashedBlack2;
const PARENTHESIS = S.NoteheadParenthesis;
const CYMBAL_EDGE = S.PictEdgeOfCymbal;
const STACCATO = S.ArticStaccatoAbove;

const P = alphaTab.model.TechniqueSymbolPlacement;

const ROWS: readonly ArticulationRow[] = [
  [29, 'Ride Cymbal 2', 2, 59, X, X, X, STACCATO, P.Outside],
  [30, 'Reverse Cymbal', -3, 49, X, X, X],
  [31, 'Sticks', 3, 40, SLASHED, SLASHED, SLASHED],
  [33, 'Metronome', 3, 37, X, X, X],
  [34, 'Metronome', 3, 38, BLACK, BLACK, BLACK],
  [35, 'Acoustic Kick Drum', 8, 35, BLACK, HALF, WHOLE],
  [36, 'Kick Drum', 7, 36, BLACK, HALF, WHOLE],
  [37, 'Snare', 3, 37, X, X, X],
  [38, 'Snare', 3, 38, BLACK, HALF, WHOLE],
  [39, 'Hand Clap', 3, 39, BLACK, HALF, WHOLE],
  [40, 'Electric Snare', 3, 40, BLACK, HALF, WHOLE],
  [41, 'Very Low Floor Tom', 5, 41, BLACK, HALF, WHOLE],
  [42, 'Charley', -1, 42, X, X, X],
  [43, 'Tom Very Low', 6, 43, BLACK, HALF, WHOLE],
  [44, 'Charley', 9, 44, X, X, X],
  [45, 'Tom Low', 5, 45, BLACK, HALF, WHOLE],
  [46, 'Charley', -1, 46, CIRCLE_X, CIRCLE_X, CIRCLE_X],
  [47, 'Tom Medium', 4, 47, BLACK, HALF, WHOLE],
  [48, 'Tom High', 2, 48, BLACK, HALF, WHOLE],
  [49, 'Crash High', -2, 49, HEAVY_X, HEAVY_X, HEAVY_X],
  [50, 'Tom Very High', 1, 50, BLACK, HALF, WHOLE],
  [51, 'Ride', 0, 51, X, X, X],
  [52, 'China', -3, 52, HEAVY_X_HAT, HEAVY_X_HAT, HEAVY_X_HAT],
  [53, 'Ride', 0, 53, DIAMOND, DIAMOND, DIAMOND],
  [54, 'Tambourine', 3, 54, TRIANGLE_BLACK, TRIANGLE_BLACK, TRIANGLE_BLACK],
  [55, 'Splash', -2, 55, X, X, X],
  [56, 'Cowbell Medium', 0, 56, TRIANGLE_BLACK, TRIANGLE_HALF, TRIANGLE_WHOLE],
  [57, 'Crash Medium', -1, 57, HEAVY_X, HEAVY_X, HEAVY_X],
  [58, 'Vibraslap', 28, 58, BLACK, HALF, WHOLE],
  [59, 'Ride Cymbal 2', 2, 59, X, X, X, CYMBAL_EDGE, P.Above],
  [60, 'Bongo High', -4, 60, BLACK, HALF, WHOLE],
  [61, 'Bongo Low', -7, 61, BLACK, HALF, WHOLE],
  [62, 'Conga High', 19, 62, BLACK, HALF, WHOLE, PARENTHESIS, P.Inside],
  [63, 'Conga High', 14, 63, BLACK, HALF, WHOLE],
  [64, 'Conga Low', 17, 64, BLACK, HALF, WHOLE],
  [65, 'Timbale High', 9, 65, BLACK, HALF, WHOLE],
  [66, 'Timbale Low', 10, 66, BLACK, HALF, WHOLE],
  [67, 'Agogo High', 11, 67, BLACK, HALF, WHOLE],
  [68, 'Agogo Low', 12, 68, BLACK, HALF, WHOLE],
  [69, 'Cabasa', 23, 69, BLACK, HALF, WHOLE],
  [70, 'Left Maraca', -12, 70, BLACK, HALF, WHOLE],
  [71, 'Whistle High', -17, 71, BLACK, HALF, WHOLE],
  [72, 'Whistle Low', -11, 72, BLACK, HALF, WHOLE],
  [73, 'Guiro', 38, 73, BLACK, HALF, WHOLE],
  [74, 'Guiro', 37, 74, BLACK, HALF, WHOLE],
  [75, 'Claves', 20, 75, BLACK, HALF, WHOLE],
  [76, 'Woodblock High', -10, 76, TRIANGLE_BLACK, TRIANGLE_BLACK, TRIANGLE_BLACK],
  [77, 'Woodblock Low', -9, 77, TRIANGLE_BLACK, TRIANGLE_BLACK, TRIANGLE_BLACK],
  [78, 'Cuica', 29, 78, X, X, X],
  [79, 'Cuica', 30, 79, BLACK, HALF, WHOLE],
  [80, 'Triangle', 26, 80, X, X, X, PARENTHESIS, P.Inside],
  [81, 'Triangle', 27, 81, BLACK, HALF, WHOLE],
  [82, 'Shaker', -23, 82, BLACK, HALF, WHOLE],
  [83, 'Jingle Bell', -20, 53, BLACK, HALF, WHOLE],
  [84, 'Bell Tree', -18, 53, BLACK, HALF, WHOLE],
  [85, 'Castanets', 21, 85, BLACK, HALF, WHOLE],
  [86, 'Surdo', 36, 86, BLACK, HALF, WHOLE],
  [87, 'Surdo', 35, 87, X, X, X, PARENTHESIS, P.Inside],
];

const ROWS_BY_KEY: ReadonlyMap<number, ArticulationRow> = new Map(ROWS.map((r) => [r[0], r]));

/** GM2 / non-standard drum keys without an articulation -> closest available sound. */
const FALLBACK_KEYS: ReadonlyMap<number, number> = new Map([
  [27, 33], // High Q -> metronome click
  [28, 39], // Slap -> hand clap
  [32, 31], // Square click -> sticks
]);
const DEFAULT_FALLBACK_KEY = 38; // snare

/** Drum keys with a matching articulation. */
export function isKnownDrumKey(key: number): boolean {
  return ROWS_BY_KEY.has(key);
}

/** Articulation id used for a MIDI drum key (the key itself, or the closest known sound). */
export function drumKeyToArticulationId(key: number): number {
  if (ROWS_BY_KEY.has(key)) return key;
  return FALLBACK_KEYS.get(key) ?? DEFAULT_FALLBACK_KEY;
}

/** Output (synth) key alphaTab plays for an articulation id from this table. */
export function articulationOutputKey(id: number): number | null {
  return ROWS_BY_KEY.get(id)?.[3] ?? null;
}

/** All articulation ids in the table. */
export function knownArticulationIds(): number[] {
  return ROWS.map((r) => r[0]);
}

/** Creates the alphaTab articulation for an id from this table. */
export function createArticulation(id: number): alphaTab.model.InstrumentArticulation {
  const row = ROWS_BY_KEY.get(id) ?? ROWS_BY_KEY.get(DEFAULT_FALLBACK_KEY);
  if (!row) {
    throw new Error(`No percussion articulation for id ${id}`);
  }
  const [rowId, element, staffLine, output, head, half, whole, technique, placement] = row;
  return new alphaTab.model.InstrumentArticulation(
    element,
    staffLine,
    output,
    head,
    half,
    whole,
    technique ?? S.None,
    placement ?? P.Inside,
    rowId
  );
}
