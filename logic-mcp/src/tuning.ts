/** Tuning math: how far Gojira X must transpose so the guitar sounds in the song's tuning. */
const NOTES: Record<string, number> = {
  C: 0, "C#": 1, DB: 1, D: 2, "D#": 3, EB: 3, E: 4, F: 5, "F#": 6, GB: 6, G: 7, "G#": 8, AB: 8, A: 9, "A#": 10, BB: 10, B: 11,
};

export function noteIndex(note: string): number {
  const value = NOTES[note.trim().toUpperCase().replace("♯", "#").replace("♭", "B")];
  if (value === undefined) throw new Error(`Unknown note "${note}"`);
  return value;
}

export interface Tuning {
  /** Lowest string's note, e.g. "C#". */
  lowest: string;
  strings: number;
  /** True for drop tunings (lowest string a whole step below the standard fourth). */
  drop?: boolean;
  /** Note of the 6th string (the string a 6-string part's low string maps to), when known. */
  sixth?: string;
}

/** The note of the string that a standard 6-string's low E corresponds to. */
function sixStringReference(t: Tuning): number {
  if (t.sixth) return noteIndex(t.sixth);
  let n = noteIndex(t.lowest);
  if (t.drop) n += 2;
  if (t.strings >= 7) n += 5 * (t.strings - 6);
  return n % 12;
}

/**
 * Semitones (−6..+6, nearest) from the guitar's tuning to the song's tuning, comparing the
 * strings a 6-string part is played on. E.g. a 7-string in C# (C# F# B E A C# F#) playing an
 * E-standard song: its top six are F# standard, so the result is −2. A 7-string whose 6th string
 * is C# (C# standard on the top six) playing the same song: +3.
 */
export function transposeFor(guitar: Tuning, song: Tuning): number {
  let diff = (sixStringReference(song) - sixStringReference(guitar) + 12) % 12;
  if (diff > 6) diff -= 12;
  return diff;
}
