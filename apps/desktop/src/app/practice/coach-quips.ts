import type { SessionReport } from '@riffstreak/practice-engine';

/**
 * "Tough love" one-liners from an over-the-top band teacher (Fletcher, Whiplash), picked from
 * how the take went. The film's own lines come up about half the time; the rest are ours.
 */
export type CoachMood =
  | 'dragging'
  | 'rushing'
  | 'both'
  | 'out-of-tune'
  | 'perfect'
  | 'rough'
  | 'fine';

export interface CoachQuip {
  mood: CoachMood;
  line: string;
  /** A line from the film (vs. one of ours). */
  classic: boolean;
  /** GIF for this take: a scene of the film line, else one of the mood's GIFs. */
  gifUrl?: string;
  /** `gifUrl` is the exact scene of the line (wins over a GIF the user picked for the mood). */
  sceneGif: boolean;
}

const RUSHING_OR_DRAGGING = 'Were you rushing or were you dragging?';
const NOT_MY_TEMPO = 'Not quite my tempo.';

const MARS_BAR =
  "Do you think you're out of tune? What are you... there's no fucking Mars Bar down there, what are you looking at? Look up here, look at me. Do you think you were out of tune?";
const SABOTAGING =
  "Either you're deliberately out of tune and sabotaging my band, or you don't know you're out of tune, and that's even worse.";

const giphy = (id: string): string => `https://media.giphy.com/media/${id}/giphy.gif`;

/** Fletcher (Whiplash) GIFs on Giphy, by what they show. */
const GIF = {
  tempoHands: giphy('QCvy9LbHI0BUsLoLpk'), // official Peacock upload
  tempoHandsCaption: giphy('ISFvQeB4b8BmRQBnuo'),
  tempoGrimace: giphy('fSAPjQtwbj0zK'),
  tempoGetItOver: giphy('CFnJUSUhZOEqGrcMew'),
  waitASecond: giphy('psXggbzWEaSIpOKauo'),
  notTheWind: giphy('CD6ZFsEFyA8z7iaBNl'),
  stareTempo: giphy('1O4GuY4CndAP6ILRna'),
  stareIntense: giphy('tJapB7SU6lvWTk2cld'),
  stareDark: giphy('7OVintWkOnZZThqTP8'),
  stareShadow: giphy('czsOthSsKjGJtKYP6Q'),
  eyeCloseUp: giphy('ErpFhi8NocqYg'),
  answer: giphy('aKsalVFVKsFxf4MueH'), // official Peacock upload
  answerTwoShot: giphy('GRoorcTPhvm0jIUIuC'), // official Peacock upload
  leaningIn: giphy('e7N9oNgRAEjII'),
  bandRoom: giphy('F4FhaevJVLJml91lln'),
  smileFist: giphy('zDIf5eaWMrxGVPwHmJ'),
  calm: giphy('DvP4Zo3ifCAxYnJO8A'),
};

/** The scene a film line comes from (one is picked per take). */
const LINE_GIFS: Record<string, string[]> = {
  [NOT_MY_TEMPO]: [GIF.tempoHands, GIF.tempoHandsCaption, GIF.tempoGrimace, GIF.tempoGetItOver],
  [RUSHING_OR_DRAGGING]: [GIF.waitASecond, GIF.notTheWind],
  [MARS_BAR]: [GIF.answer, GIF.answerTwoShot, GIF.eyeCloseUp],
  [SABOTAGING]: [GIF.answer, GIF.answerTwoShot, GIF.leaningIn],
};

/** GIFs for each mood when the line has no scene of its own. */
const MOOD_GIFS: Record<CoachMood, string[]> = {
  dragging: [GIF.waitASecond, GIF.notTheWind, GIF.stareTempo, GIF.stareIntense, GIF.stareDark],
  rushing: [GIF.waitASecond, GIF.notTheWind, GIF.stareTempo, GIF.stareIntense, GIF.stareDark],
  both: [GIF.waitASecond, GIF.notTheWind, GIF.stareTempo, GIF.stareShadow],
  'out-of-tune': [GIF.answer, GIF.answerTwoShot, GIF.eyeCloseUp, GIF.leaningIn, GIF.stareDark],
  rough: [GIF.bandRoom, GIF.stareShadow, GIF.stareDark, GIF.stareIntense, GIF.leaningIn],
  perfect: [GIF.smileFist, GIF.calm],
  fine: [GIF.tempoHands, GIF.tempoHandsCaption, GIF.tempoGrimace, GIF.tempoGetItOver],
};

/** Every GIF the coach may show for a mood (tests). */
export function coachGifs(mood: CoachMood): string[] {
  const lines = [...(CLASSIC_LINES[mood] ?? [])];
  return [...new Set([...MOOD_GIFS[mood], ...lines.flatMap((l) => LINE_GIFS[l] ?? [])])];
}

/** The film's lines, per mood. */
const CLASSIC_LINES: Partial<Record<CoachMood, string[]>> = {
  dragging: [NOT_MY_TEMPO, RUSHING_OR_DRAGGING],
  rushing: [NOT_MY_TEMPO, RUSHING_OR_DRAGGING],
  both: [RUSHING_OR_DRAGGING, NOT_MY_TEMPO],
  'out-of-tune': [MARS_BAR, SABOTAGING],
  rough: [NOT_MY_TEMPO],
  fine: [NOT_MY_TEMPO],
};

/** Moods that always get a film line (never one of ours). */
const ALWAYS_CLASSIC: ReadonlySet<CoachMood> = new Set<CoachMood>(['fine']);

const OUR_LINES: Record<CoachMood, string[]> = {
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
    'Early, then late, then early. Pick a tempo. Any tempo.',
    'Your timing has range. That is not a compliment.',
  ],
  'out-of-tune': [
    'Those chords. Tune the guitar, or fret them properly. Ideally both.',
    'Half those strings were playing a different song.',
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
  // A take with a few mistakes always gets the film line (see ALWAYS_CLASSIC).
  fine: [],
};

/** Share of hits (percent) that must be off on one side before the coach calls it out. */
const SIDE_THRESHOLD_PCT = 25;
/** One side must lead the other by this much to be "the" problem. */
const SIDE_LEAD_PCT = 12;
/** Chords: at least this many chord events played, and under this share fully right. */
const MIN_CHORDS_JUDGED = 4;
const CHORD_OK_PCT = 65;
/** No chords to go by: pitch accuracy (of played notes) under this is out of tune. */
const PITCH_OK_PCT = 55;
const MIN_NOTES_PLAYED = 8;

type MoodInput = Pick<
  SessionReport,
  'accuracyPct' | 'earlyPct' | 'latePct' | 'timingAccuracyPct' | 'pitchAccuracyPct'
> & { results?: SessionReport['results'] };

/** Played chords (2+ notes expected) that were wrong or only partly right. */
export function chordAccuracy(
  results: SessionReport['results'] | undefined
): { judged: number; okPct: number } | null {
  const chords = (results ?? []).filter((r) => r.expectedNoteCount >= 2 && r.verdict !== 'missed');
  if (chords.length === 0) {
    return null;
  }
  const ok = chords.filter((r) => r.verdict === 'hit').length;
  return { judged: chords.length, okPct: (ok / chords.length) * 100 };
}

function outOfTune(report: MoodInput): boolean {
  const chords = chordAccuracy(report.results);
  if (chords && chords.judged >= MIN_CHORDS_JUDGED) {
    return chords.okPct < CHORD_OK_PCT;
  }
  const played = (report.results ?? []).filter((r) => r.verdict !== 'missed').length;
  return played >= MIN_NOTES_PLAYED && report.pitchAccuracyPct < PITCH_OK_PCT;
}

export function coachMood(report: MoodInput): CoachMood {
  const { earlyPct, latePct, accuracyPct } = report;
  if (accuracyPct >= 95 && earlyPct + latePct < 15) {
    return 'perfect';
  }
  if (outOfTune(report)) {
    return 'out-of-tune';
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

export function pickCoachQuip(report: MoodInput & Pick<SessionReport, 'startedAt'>): CoachQuip {
  const mood = coachMood(report);
  const h = seed(report.startedAt);
  const classics = CLASSIC_LINES[mood] ?? [];
  // About half the takes get a line from the film when the mood has one.
  // The GIF uses other bits of the seed than the line, so the pairs vary too.
  const gifIndex = (h >>> 9) % 997;
  const moodGifs = MOOD_GIFS[mood];
  const moodGif = moodGifs[gifIndex % moodGifs.length];
  const ours = OUR_LINES[mood];
  if (classics.length > 0 && (h % 2 === 0 || ALWAYS_CLASSIC.has(mood) || ours.length === 0)) {
    const line = classics[(h >>> 1) % classics.length];
    const scenes = LINE_GIFS[line];
    if (scenes && scenes.length > 0) {
      return {
        mood,
        line,
        classic: true,
        gifUrl: scenes[gifIndex % scenes.length],
        sceneGif: true,
      };
    }
    return { mood, line, classic: true, gifUrl: moodGif, sceneGif: false };
  }
  return {
    mood,
    line: ours[(h >>> 1) % ours.length],
    classic: false,
    gifUrl: moodGif,
    sceneGif: false,
  };
}

/** Every line a mood can produce (tests, settings preview). */
export function coachLines(mood: CoachMood): string[] {
  return [...(CLASSIC_LINES[mood] ?? []), ...OUR_LINES[mood]];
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
