import type { SessionReport } from '@riffstreak/practice-engine';

/**
 * "Tough love" one-liners from an over-the-top band teacher, picked from the take's timing.
 * Original lines plus a short nod to the "rushing or dragging" scene everyone knows. Text only:
 * no film stills or clips (those are not ours to ship).
 */
export type CoachMood = 'dragging' | 'rushing' | 'both' | 'perfect' | 'rough' | 'fine';

export interface CoachQuip {
  mood: CoachMood;
  line: string;
}

const LINES: Record<CoachMood, string[]> = {
  dragging: [
    'You were dragging. The band left without you three bars ago.',
    'Dragging. I have seen glaciers with better time.',
    'Late again. The click is not a suggestion.',
    'Behind the beat. Were you waiting for an invitation?',
  ],
  rushing: [
    'You were rushing. The song is not trying to escape.',
    'Rushing! Where are you going, the bar ends when it ends.',
    'Ahead of the beat. Patience. The note will still be there.',
    'Too early. You played bar five before I finished counting four.',
  ],
  both: [
    'Were you rushing or were you dragging?',
    'Early, then late, then early. Pick a tempo. Any tempo.',
    'Your timing has range. That is not a compliment.',
  ],
  perfect: [
    'That was my tempo. Do not let it go to your head.',
    'Acceptable. Barely. Again, and this time smile.',
    'Clean. I am almost impressed. Almost.',
  ],
  rough: [
    'Again. From the top. And this time, play the song I gave you.',
    'I have heard better from a guitar falling down the stairs.',
    'Rough take. Slow it down, nobody is timing you. Except me.',
  ],
  fine: [
    'Not bad. Not good either. Again.',
    'Decent. Now do it ten times in a row.',
    'Getting there. Tighten it up.',
  ],
};

/** Share of hits (percent) that must be off on one side before the coach calls it out. */
const SIDE_THRESHOLD_PCT = 25;
/** One side must lead the other by this much to be "the" problem. */
const SIDE_LEAD_PCT = 12;

export function coachMood(
  report: Pick<SessionReport, 'accuracyPct' | 'earlyPct' | 'latePct' | 'timingAccuracyPct'>
): CoachMood {
  const { earlyPct, latePct, accuracyPct } = report;
  if (accuracyPct >= 95 && earlyPct + latePct < 15) {
    return 'perfect';
  }
  const late = latePct >= SIDE_THRESHOLD_PCT && latePct - earlyPct >= SIDE_LEAD_PCT;
  const early = earlyPct >= SIDE_THRESHOLD_PCT && earlyPct - latePct >= SIDE_LEAD_PCT;
  if (late) {
    return 'dragging';
  }
  if (early) {
    return 'rushing';
  }
  if (earlyPct >= SIDE_THRESHOLD_PCT && latePct >= SIDE_THRESHOLD_PCT) {
    return 'both';
  }
  return accuracyPct < 50 ? 'rough' : 'fine';
}

/** Stable per take (seeded by its start time), so re-rendering never swaps the joke. */
function seed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function pickCoachQuip(
  report: Pick<
    SessionReport,
    'accuracyPct' | 'earlyPct' | 'latePct' | 'timingAccuracyPct' | 'startedAt'
  >
): CoachQuip {
  const mood = coachMood(report);
  const options = LINES[mood];
  return { mood, line: options[seed(report.startedAt) % options.length] };
}

/** localStorage key: the user turned the coach off (per-viewer convenience). */
export const COACH_MUTED_STORAGE_KEY = 'riffstreak.coachMuted.v1';

export function readCoachMuted(): boolean {
  try {
    return window.localStorage.getItem(COACH_MUTED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeCoachMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(COACH_MUTED_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // Storage unavailable: the choice just isn't remembered.
  }
}
