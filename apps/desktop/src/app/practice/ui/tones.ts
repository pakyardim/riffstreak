import type { ResultTone } from '../practice-utils';

/**
 * Token-based colours for practice feedback (see docs/design/DESIGN_SYSTEM.md). Every value is a
 * CSS variable so light and dark appearance follow the system; nothing here is a raw colour.
 */

export type GradeTone = 'green' | 'yellow' | 'red';

/** Note verdict -> status colour: hit = green, partial / early / late = yellow, wrong / missed = red. */
export const RESULT_TONE_VAR: Record<ResultTone, string> = {
  good: 'var(--rs-note-good, var(--rs-green))',
  warn: 'var(--rs-note-warn, var(--rs-yellow))',
  bad: 'var(--rs-note-bad, var(--rs-red))',
};

export const RESULT_TONE_GRADE: Record<ResultTone, GradeTone> = {
  good: 'green',
  warn: 'yellow',
  bad: 'red',
};

/** Accuracy grade, same thresholds as the ui-shared ProgressRing ("auto" tone). */
export function accuracyTone(pct: number): GradeTone {
  if (pct >= 85) {
    return 'green';
  }
  if (pct >= 60) {
    return 'yellow';
  }
  return 'red';
}

export const GRADE_VAR: Record<GradeTone, string> = {
  green: 'var(--rs-green)',
  yellow: 'var(--rs-yellow)',
  red: 'var(--rs-red)',
};

/**
 * Text colour class for a grade that stays legible on light backgrounds: green and yellow use
 * the darker --rs-*-text tokens (the fills are too light for text in light mode).
 */
export const GRADE_TEXT_CLASS: Record<GradeTone, string> = {
  green: 'text-green-text',
  yellow: 'text-yellow-text',
  red: 'text-red-text',
};

/** Same as GRADE_TEXT_CLASS, as an inline colour value. */
export const GRADE_TEXT_VAR: Record<GradeTone, string> = {
  green: 'var(--rs-green-text)',
  yellow: 'var(--rs-yellow-text)',
  red: 'var(--rs-red)',
};

/**
 * Heatmap colour for a bar accuracy (0..100): red -> yellow -> green in five steps, mixed from
 * the status tokens.
 */
export function heatColor(pct: number): string {
  const p = Math.min(100, Math.max(0, pct));
  if (p >= 90) {
    return 'var(--rs-green)';
  }
  if (p >= 75) {
    return 'color-mix(in srgb, var(--rs-green) 55%, var(--rs-yellow))';
  }
  if (p >= 60) {
    return 'var(--rs-yellow)';
  }
  if (p >= 40) {
    return 'color-mix(in srgb, var(--rs-yellow) 45%, var(--rs-red))';
  }
  return 'var(--rs-red)';
}

/** Soft tint of a token colour, for backgrounds behind status icons and notices. */
export function tint(colorVar: string, pct: number): string {
  return `color-mix(in srgb, ${colorVar} ${pct}%, transparent)`;
}
