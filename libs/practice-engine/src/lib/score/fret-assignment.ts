/**
 * Fret assignment: chooses a (string, fret) position for every note of a sequence of
 * notes/chords so the result is comfortable to play.
 *
 * Dynamic programming (Viterbi) over the playable shapes of each event:
 * - static cost of a shape: fret height (lower frets preferred, open strings cheapest),
 *   stretch within a chord, pitch/string order inversions;
 * - transition cost between shapes: movement of the fretting hand.
 *
 * Strings are numbered 1 = lowest (see `types.ts`). `tuning[0]` is the lowest open string.
 */

export interface FretAssignmentOptions {
  /** Highest usable fret (absolute, counted from the nut). Default 24. */
  maxFret?: number;
  /** Capo fret. Returned frets are relative to the capo (alphaTab convention). Default 0. */
  capo?: number;
}

export interface FretPosition {
  /** 1 = lowest string. */
  string: number;
  /** Fret relative to the capo (0 = open string / capo). */
  fret: number;
}

export interface PlacedNote extends FretPosition {
  /** Pitch actually placed (differs from `sourceMidi` when transposed into range). */
  midi: number;
  /** Pitch requested by the caller. */
  sourceMidi: number;
  /** Index of the note in the caller's `midi` array for this event. */
  sourceIndex: number;
}

export interface FretAssignmentResult {
  /**
   * One entry per input event, in input order. Each entry lists the placed notes in the order of
   * the event's `midi` array; notes that could not be placed (more notes than strings, or a clash
   * that no string combination resolves, or duplicate pitches) are omitted.
   */
  positions: PlacedNote[][];
  /** Number of notes moved by whole octaves because they were outside the instrument's range. */
  transposedCount: number;
  /** Number of notes that could not be placed at all. */
  droppedCount: number;
}

const DEFAULT_MAX_FRET = 24;
/** Shapes kept per event after static scoring (bounds the DP cost for big chords). */
const MAX_SHAPES_PER_EVENT = 32;
/** Cost of leaving a chord note out (only used when no full assignment exists). */
const SKIP_COST = 1000;

interface Shape {
  /** Index into the event's note list -> position, or null when the note is skipped. */
  notes: Array<FretPosition | null>;
  staticCost: number;
  /** Lowest fretted (non-open) fret, or null when every note is an open string. */
  handFret: number | null;
  skipped: number;
}

interface PreparedEvent {
  /** Distinct, in-range pitches to place. */
  pitches: number[];
  /** For each pitch, the indexes of the source notes it stands for (duplicates collapse). */
  sources: Array<Array<{ index: number; midi: number }>>;
  shapes: Shape[];
}

/**
 * Assigns playable positions to every note of every event.
 *
 * Returns, per event, the positions in the order of the event's `midi` array. Notes that cannot
 * be placed are left out (use `assignFretsDetailed` to learn which). Unplayable pitches are moved by
 * octaves into the instrument's range.
 */
export function assignFrets(
  events: Array<{ midi: number[] }>,
  tuning: number[],
  options?: FretAssignmentOptions
): FretPosition[][] {
  return assignFretsDetailed(events, tuning, options).positions.map((notes) =>
    notes.map((n) => ({ string: n.string, fret: n.fret }))
  );
}

/** Same as `assignFrets` but reports transposed / dropped notes and the source mapping. */
export function assignFretsDetailed(
  events: Array<{ midi: number[] }>,
  tuning: number[],
  options?: FretAssignmentOptions
): FretAssignmentResult {
  if (tuning.length === 0) {
    throw new RangeError('assignFrets: tuning must contain at least one string');
  }
  const capo = Math.max(0, Math.round(options?.capo ?? 0));
  const maxFret = Math.max(capo, Math.round(options?.maxFret ?? DEFAULT_MAX_FRET));
  const maxRelFret = maxFret - capo;
  const open = tuning.map((t) => t + capo);
  const lowest = Math.min(...open);
  const highest = Math.max(...open) + maxRelFret;

  let transposedCount = 0;
  let droppedCount = 0;

  const prepared: PreparedEvent[] = events.map((event) => {
    const byPitch = new Map<number, Array<{ index: number; midi: number }>>();
    event.midi.forEach((raw, index) => {
      if (!Number.isFinite(raw)) {
        droppedCount++;
        return;
      }
      let p = Math.round(raw);
      if (p < lowest || p > highest) {
        while (p < lowest) p += 12;
        while (p > highest) p -= 12;
        if (p < lowest) {
          // Range narrower than an octave: nothing fits.
          droppedCount++;
          return;
        }
        transposedCount++;
      }
      const list = byPitch.get(p);
      if (list) {
        list.push({ index, midi: raw });
      } else {
        byPitch.set(p, [{ index, midi: raw }]);
      }
    });
    // Duplicate pitches (after transposition) collapse into one note; the extras are dropped.
    for (const list of byPitch.values()) {
      droppedCount += list.length - 1;
    }
    let pitches = [...byPitch.keys()].sort((a, b) => a - b);
    if (pitches.length > open.length) {
      const kept = reduceChord(pitches, open.length);
      droppedCount += pitches.length - kept.length;
      pitches = kept;
    }
    const sources = pitches.map((p) => byPitch.get(p) ?? []);
    const shapes = enumerateShapes(pitches, open, maxRelFret);
    return { pitches, sources, shapes };
  });

  // Viterbi.
  const n = prepared.length;
  const costs: number[][] = [];
  const back: number[][] = [];
  const hands: Array<Array<number | null>> = [];
  for (let i = 0; i < n; i++) {
    const shapes = prepared[i].shapes;
    const c: number[] = new Array(shapes.length).fill(Infinity);
    const b: number[] = new Array(shapes.length).fill(-1);
    const h: Array<number | null> = new Array(shapes.length).fill(null);
    for (let j = 0; j < shapes.length; j++) {
      const shape = shapes[j];
      if (i === 0 || prepared[i - 1].shapes.length === 0) {
        // First event, or the previous event had nothing to place: no hand position history.
        c[j] = shape.staticCost;
        h[j] = shape.handFret;
        continue;
      }
      const prevShapes = prepared[i - 1].shapes;
      for (let k = 0; k < prevShapes.length; k++) {
        const prevHand = hands[i - 1][k];
        const total = costs[i - 1][k] + transitionCost(prevHand, prevShapes[k], shape);
        if (total < c[j]) {
          c[j] = total;
          b[j] = k;
          h[j] = shape.handFret ?? prevHand;
        }
      }
      c[j] += shape.staticCost;
    }
    costs.push(c);
    back.push(b);
    hands.push(h);
  }

  // Backtrack. Events without shapes (nothing to place) break the chain; each segment between
  // such events is traced back independently.
  const chosen: number[] = new Array(n).fill(-1);
  let i = n - 1;
  while (i >= 0) {
    if (prepared[i].shapes.length === 0) {
      i--;
      continue;
    }
    let j = argMin(costs[i]);
    while (i >= 0 && j >= 0) {
      chosen[i] = j;
      const prev = back[i][j];
      i--;
      if (prev < 0) break;
      j = prev;
    }
  }

  const positions: PlacedNote[][] = prepared.map((ev, idx) => {
    if (chosen[idx] < 0) {
      droppedCount += ev.pitches.length;
      return [];
    }
    const shape = ev.shapes[chosen[idx]];
    const placed: PlacedNote[] = [];
    shape.notes.forEach((pos, k) => {
      const src = ev.sources[k];
      if (!pos) {
        droppedCount++;
        return;
      }
      const first = src[0];
      placed.push({
        string: pos.string,
        fret: pos.fret,
        midi: ev.pitches[k],
        sourceMidi: first.midi,
        sourceIndex: first.index,
      });
    });
    placed.sort((a, b) => a.sourceIndex - b.sourceIndex);
    return placed;
  });

  return { positions, transposedCount, droppedCount };
}

/**
 * Keeps at most `max` pitches of a chord: always the lowest (bass) and the highest (melody),
 * then fills from the top down (upper chord tones carry more of the harmony than doubled roots).
 */
function reduceChord(sortedPitches: number[], max: number): number[] {
  if (max <= 0) return [];
  if (sortedPitches.length <= max) return sortedPitches;
  if (max === 1) return [sortedPitches[sortedPitches.length - 1]];
  const kept = new Set<number>([sortedPitches[0], sortedPitches[sortedPitches.length - 1]]);
  for (let k = sortedPitches.length - 2; k > 0 && kept.size < max; k--) {
    kept.add(sortedPitches[k]);
  }
  return [...kept].sort((a, b) => a - b);
}

/** All (string, fret) candidates for one pitch, lowest string first. */
function candidatesFor(pitch: number, open: number[], maxRelFret: number): FretPosition[] {
  const out: FretPosition[] = [];
  for (let s = 0; s < open.length; s++) {
    const fret = pitch - open[s];
    if (fret >= 0 && fret <= maxRelFret) {
      out.push({ string: s + 1, fret });
    }
  }
  return out;
}

function enumerateShapes(pitches: number[], open: number[], maxRelFret: number): Shape[] {
  if (pitches.length === 0) return [];
  const candidates = pitches.map((p) => candidatesFor(p, open, maxRelFret));
  const shapes: Shape[] = [];
  const current: Array<FretPosition | null> = new Array(pitches.length).fill(null);
  const usedStrings = new Set<number>();
  // Upper bound on enumerated shapes before pruning, to stay fast on dense chords.
  const hardLimit = 5000;

  const visit = (k: number, skipped: number): void => {
    if (shapes.length >= hardLimit) return;
    if (k === pitches.length) {
      if (skipped === pitches.length) return;
      shapes.push(scoreShape(pitches, current.slice(), skipped));
      return;
    }
    for (const cand of candidates[k]) {
      if (usedStrings.has(cand.string)) continue;
      usedStrings.add(cand.string);
      current[k] = cand;
      visit(k + 1, skipped);
      usedStrings.delete(cand.string);
      current[k] = null;
    }
  };
  visit(0, 0);

  if (shapes.length === 0) {
    // No assignment places every note: allow skipping notes (expensive) and search again.
    const visitWithSkips = (k: number, skipped: number): void => {
      if (shapes.length >= hardLimit) return;
      if (k === pitches.length) {
        if (skipped === pitches.length) return;
        shapes.push(scoreShape(pitches, current.slice(), skipped));
        return;
      }
      for (const cand of candidates[k]) {
        if (usedStrings.has(cand.string)) continue;
        usedStrings.add(cand.string);
        current[k] = cand;
        visitWithSkips(k + 1, skipped);
        usedStrings.delete(cand.string);
        current[k] = null;
      }
      current[k] = null;
      visitWithSkips(k + 1, skipped + 1);
    };
    visitWithSkips(0, 0);
  }

  shapes.sort((a, b) => a.staticCost - b.staticCost);
  if (shapes.length > MAX_SHAPES_PER_EVENT) {
    shapes.length = MAX_SHAPES_PER_EVENT;
  }
  return shapes;
}

function scoreShape(pitches: number[], notes: Array<FretPosition | null>, skipped: number): Shape {
  let cost = skipped * SKIP_COST;
  let minFret = Infinity;
  let maxFret = -Infinity;
  for (const pos of notes) {
    if (!pos) continue;
    if (pos.fret > 0) {
      minFret = Math.min(minFret, pos.fret);
      maxFret = Math.max(maxFret, pos.fret);
      // Prefer lower positions; frets above 12 are a little less comfortable still.
      cost += 0.15 * pos.fret + (pos.fret > 12 ? 0.1 * (pos.fret - 12) : 0);
    } else {
      // Open strings need no fretting finger.
      cost -= 0.05;
    }
  }
  const hasFretted = Number.isFinite(minFret);
  if (hasFretted) {
    const span = maxFret - minFret;
    if (span === 4) cost += 1;
    else if (span === 5) cost += 2.5;
    else if (span > 5) cost += 4 + 10 * (span - 5);
  }
  // Higher pitches should sit on higher strings; crossing voicings are awkward.
  for (let a = 0; a < notes.length; a++) {
    const pa = notes[a];
    if (!pa) continue;
    for (let b = a + 1; b < notes.length; b++) {
      const pb = notes[b];
      if (!pb) continue;
      if (pitches[a] < pitches[b] && pa.string > pb.string) cost += 3;
    }
  }
  // Chords: a skipped string between used ones (muted inner string) is slightly harder.
  const used = notes
    .filter((p): p is FretPosition => p !== null)
    .map((p) => p.string)
    .sort((x, y) => x - y);
  for (let k = 1; k < used.length; k++) {
    const gap = used[k] - used[k - 1] - 1;
    if (gap > 0) cost += 0.4 * gap;
  }
  return {
    notes,
    staticCost: cost,
    handFret: hasFretted ? minFret : null,
    skipped,
  };
}

function meanString(shape: Shape): number {
  let sum = 0;
  let count = 0;
  for (const p of shape.notes) {
    if (p) {
      sum += p.string;
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Hand movement cost. `prevHand` is the hand position carried through open-string shapes
 * (playing an open string does not move the fretting hand).
 */
function transitionCost(prevHand: number | null, prev: Shape, next: Shape): number {
  let cost = 0;
  if (prevHand !== null && next.handFret !== null) {
    const jump = Math.abs(next.handFret - prevHand);
    // Moves within the hand's reach (about 3 frets) are cheap, bigger shifts cost more.
    cost += 0.3 * jump + (jump > 3 ? jump - 3 : 0);
  }
  // Small preference for staying on nearby strings (less right-hand travel).
  cost += 0.05 * Math.abs(meanString(next) - meanString(prev));
  return cost;
}

function argMin(values: number[]): number {
  let best = -1;
  let bestValue = Infinity;
  for (let k = 0; k < values.length; k++) {
    if (values[k] < bestValue) {
      bestValue = values[k];
      best = k;
    }
  }
  return best;
}
