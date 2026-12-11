/**
 * Reference timeline: what the user is supposed to play, in alphaTab's playback order.
 *
 * The timeline comes from alphaTab's own MidiFileGenerator (run headless) so ticks, repeats,
 * alternate endings, jumps and tempo changes match the player exactly.
 */
import * as alphaTab from '@coderline/alphatab';

import {
  type ExpectedEvent,
  type ExpectedNote,
  PPQ,
  type ReferenceBar,
  type ReferenceTrack,
  type TickRange,
} from '../types';
import { bpmAt, generatePlaybackTimeline, tickToMs } from './timeline';

export { msToTick, tickToMs } from './timeline';

interface Candidate {
  /** Absolute playback tick of the beat start. */
  tick: number;
  beat: alphaTab.model.Beat;
  durationTicks: number;
  playbackBarIndex: number;
  /** Insertion order, keeps sorting stable. */
  order: number;
}

/**
 * Builds the reference timeline for one staff of one track.
 *
 * - One ExpectedEvent per distinct playback tick at which the staff attacks notes (beats of all
 *   voices starting together are merged). Rests and tie destinations produce no notes; a beat
 *   whose notes are all tied produces no event.
 * - One ReferenceBar per played master bar (repeats unrolled).
 * - Tempo map from the tempo changes alphaTab applies during playback.
 *
 * Throws RangeError for an unknown track / staff.
 */
export function buildReference(
  score: alphaTab.model.Score,
  trackIndex: number,
  staffIndex = 0
): ReferenceTrack {
  const track = score.tracks[trackIndex];
  if (!track) {
    throw new RangeError(`buildReference: track ${trackIndex} does not exist`);
  }
  const staff = track.staves[staffIndex];
  if (!staff) {
    throw new RangeError(`buildReference: track ${trackIndex} has no staff ${staffIndex}`);
  }

  const { tickLookup, masterBars, tempoMap, totalTicks } = generatePlaybackTimeline(score);

  const bars: ReferenceBar[] = masterBars.map((mb, index) => ({
    index,
    barIndex: mb.masterBar.index,
    barNumber: mb.masterBar.index + 1,
    startTick: mb.start,
    endTick: mb.end,
    startMs: tickToMs(tempoMap, mb.start),
    endMs: tickToMs(tempoMap, mb.end),
    timeSignature: [mb.masterBar.timeSignatureNumerator, mb.masterBar.timeSignatureDenominator],
    bpm: bpmAt(tempoMap, mb.start),
  }));

  const candidates: Candidate[] = [];
  masterBars.forEach((mb, playbackBarIndex) => {
    const staffBar = staff.bars[mb.masterBar.index];
    const simileSource = staffBar ? simileSourceBar(staffBar) : null;
    if (simileSource) {
      // Simile ("%") bars replay an earlier bar; alphaTab's lookup only registers a placeholder
      // for them, so take the beats of the bar that is actually played, timed the way the MIDI
      // generator plays them (triplet feel included).
      for (const voice of simileSource.voices) {
        for (const played of playedBeatTiming(voice)) {
          if (played.beat.isRest) continue;
          candidates.push({
            tick: mb.start + played.start,
            beat: played.beat,
            durationTicks: Math.max(0, played.duration),
            playbackBarIndex,
            order: candidates.length,
          });
        }
      }
      return;
    }

    const seen = new Set<number>();
    for (let lookup = mb.firstBeat; lookup !== null; lookup = lookup.nextBeat) {
      for (const item of lookup.highlightedBeats) {
        // A beat is highlighted in every slice it spans; it starts in the slice whose start
        // equals its playback start.
        if (item.playbackStart !== lookup.start) continue;
        const beat = item.beat;
        if (seen.has(beat.id)) continue;
        const beatStaff = beat.voice.bar.staff;
        if (beatStaff.index !== staffIndex || beatStaff.track.index !== trackIndex) continue;
        seen.add(beat.id);
        if (beat.isRest) continue;
        const range = tickLookup.getRelativeBeatPlaybackRange(beat);
        const durationTicks = range ? range.endTick - range.startTick : beat.playbackDuration;
        candidates.push({
          tick: mb.start + item.playbackStart,
          beat,
          durationTicks: Math.max(0, durationTicks),
          playbackBarIndex,
          order: candidates.length,
        });
      }
    }
  });

  candidates.sort(
    (a, b) => a.tick - b.tick || a.beat.voice.index - b.beat.voice.index || a.order - b.order
  );

  const events: ExpectedEvent[] = [];
  let k = 0;
  while (k < candidates.length) {
    const tick = candidates[k].tick;
    let end = k + 1;
    while (end < candidates.length && candidates[end].tick === tick) end++;
    const group = candidates.slice(k, end);
    k = end;

    const notes: ExpectedNote[] = [];
    const noteKeys = new Set<string>();
    let durationTicks = 0;
    for (const c of group) {
      durationTicks = Math.max(durationTicks, c.durationTicks);
      for (const note of c.beat.notes) {
        if (note.isTieDestination) continue;
        const expected = toExpectedNote(note, staff);
        const key = `${expected.string}:${expected.fret}:${expected.midi}`;
        if (noteKeys.has(key)) continue;
        noteKeys.add(key);
        notes.push(expected);
      }
    }
    if (notes.length === 0) continue;
    notes.sort((a, b) => a.midi - b.midi || a.string - b.string);

    const first = group[0];
    const timeMs = tickToMs(tempoMap, tick);
    events.push({
      id: events.length,
      tick,
      durationTicks,
      timeMs,
      durationMs: tickToMs(tempoMap, tick + durationTicks) - timeMs,
      barIndex: bars[first.playbackBarIndex]?.barIndex ?? first.beat.voice.bar.index,
      playbackBarIndex: first.playbackBarIndex,
      beatId: first.beat.id,
      notes,
      isLegato: notes.every((n) => n.isLegatoDestination),
      isPercussive: notes.every((n) => n.isDead),
    });
  }

  return {
    trackIndex,
    staffIndex,
    // alphaTab gives percussion staves a dummy 6-string tuning; they have no real strings.
    tuning: staff.isStringed && !staff.isPercussion ? [...staff.tuning].reverse() : [],
    events,
    bars,
    tempoMap,
    totalTicks,
    totalMs: tickToMs(tempoMap, totalTicks),
  };
}

/** The bar a simile-marked bar replays (alphaTab's playback rule), or null for normal bars. */
function simileSourceBar(bar: alphaTab.model.Bar): alphaTab.model.Bar | null {
  let current = bar;
  let guard = 0;
  while (guard++ < 64) {
    let next: alphaTab.model.Bar | null = null;
    switch (current.simileMark) {
      case alphaTab.model.SimileMark.Simple:
        next = current.previousBar;
        break;
      case alphaTab.model.SimileMark.FirstOfDouble:
      case alphaTab.model.SimileMark.SecondOfDouble:
        next = current.previousBar?.previousBar ?? null;
        break;
      default:
        next = null;
    }
    if (!next) break;
    current = next;
  }
  return current === bar ? null : current;
}

interface PlayedBeat {
  beat: alphaTab.model.Beat;
  /** Start relative to the bar, in ticks. */
  start: number;
  duration: number;
}

/**
 * Start and length of every beat of a voice as alphaTab's MidiFileGenerator plays them
 * (`_generateBeat`): a whole-bar rest lasts the bar, and with triplet feel (swing / dotted /
 * Scottish) the second beat of each matching pair is moved and both lengths change.
 */
function playedBeatTiming(voice: alphaTab.model.Voice): PlayedBeat[] {
  const bar = voice.bar;
  const masterBar = bar.masterBar;
  const out: PlayedBeat[] = [];
  let pending: TripletFeelDurations | null = null;
  for (const beat of voice.beats) {
    let start = beat.playbackStart;
    let duration = beat.playbackDuration;
    if (bar.isEmpty && voice.beats.length === 1) {
      duration = masterBar.calculateDuration();
    } else if (masterBar.tripletFeel !== alphaTab.model.TripletFeel.NoTripletFeel) {
      if (pending) {
        start -= pending.secondBeatStartOffset;
        duration = pending.secondBeatDuration;
        pending = null;
      } else {
        pending = tripletFeelDurations(beat, start, duration);
        if (pending) duration = pending.firstBeatDuration;
      }
    }
    out.push({ beat, start, duration });
  }
  return out;
}

interface TripletFeelDurations {
  firstBeatDuration: number;
  secondBeatDuration: number;
  secondBeatStartOffset: number;
}

/** Port of alphaTab's MidiFileGenerator._calculateTripletFeelInfo (ticks at PPQ 960). */
function tripletFeelDurations(
  beat: alphaTab.model.Beat,
  beatStart: number,
  audioDuration: number
): TripletFeelDurations | null {
  const masterBar = beat.voice.bar.masterBar;
  const TF = alphaTab.model.TripletFeel;
  const quarter = PPQ;
  const eighth = quarter / 2;
  const sixteenth = quarter / 4;
  const thirtySecond = quarter / 8;
  const triplet = (ticks: number): number => Math.trunc((ticks * 2) / 3);
  const dotted = (ticks: number): number => ticks + Math.trunc(ticks / 2);

  let interval: number;
  let first: number;
  let second: number;
  switch (masterBar.tripletFeel) {
    case TF.Triplet8th:
      [interval, first, second] = [eighth, triplet(quarter), triplet(eighth)];
      break;
    case TF.Dotted8th:
      [interval, first, second] = [eighth, dotted(eighth), sixteenth];
      break;
    case TF.Scottish8th:
      [interval, first, second] = [eighth, sixteenth, dotted(eighth)];
      break;
    case TF.Triplet16th:
      [interval, first, second] = [sixteenth, triplet(eighth), triplet(sixteenth)];
      break;
    case TF.Dotted16th:
      [interval, first, second] = [sixteenth, dotted(sixteenth), thirtySecond];
      break;
    case TF.Scottish16th:
      [interval, first, second] = [sixteenth, thirtySecond, dotted(sixteenth)];
      break;
    default:
      return null;
  }
  if (audioDuration !== interval) return null;
  const anacrusisOffset = masterBar.isAnacrusis
    ? Math.max(0, masterBar.calculateDuration(false) - masterBar.calculateDuration())
    : 0;
  if ((beatStart + anacrusisOffset) % (interval * 2) !== 0) return null;
  const next = beat.nextBeat;
  if (
    next?.voice !== beat.voice ||
    next.playbackDuration !== interval ||
    next.playbackStart !== beatStart + interval
  ) {
    return null;
  }
  return {
    firstBeatDuration: first,
    secondBeatDuration: second,
    secondBeatStartOffset: audioDuration - first,
  };
}

function isLegatoDestination(note: alphaTab.model.Note): boolean {
  if (note.isHammerPullDestination) return true;
  if (note.slideOrigin?.slideOutType === alphaTab.model.SlideOutType.Legato) {
    return true;
  }
  if (note.isLeftHandTapped) return true;
  return note.beat.isLegatoDestination;
}

function toExpectedNote(note: alphaTab.model.Note, staff: alphaTab.model.Staff): ExpectedNote {
  const percussive = staff.isPercussion || note.isPercussion;
  let midi = note.realValue;
  if (!percussive && (note.hasBend || note.bendOrigin !== null)) {
    // Pre-bent notes (or bends continued from a previous note) start above the fretted pitch.
    midi += note.initialBendValue;
  }
  const stringed = !percussive && note.isStringed;
  return {
    midi,
    string: stringed ? note.string : 0,
    fret: stringed ? note.fret : 0,
    isDead: note.isDead || percussive,
    isGhost: note.isGhost,
    isHarmonic: note.isHarmonic,
    isLegatoDestination: isLegatoDestination(note),
  };
}

/**
 * The reference as the input hears it when the guitar sounds `semitones` away from the score:
 * e.g. +4 for a guitar in E standard playing a C standard song (Logic Pro or a pedal shifts what
 * the player hears, but the input still gets the guitar's own pitch). Every pitched note moves;
 * strings, frets and timing stay. Returns `ref` itself for 0.
 */
export function transposeReference(ref: ReferenceTrack, semitones: number): ReferenceTrack {
  const shift = Math.round(semitones);
  if (!shift) return ref;
  return {
    ...ref,
    events: ref.events.map((event) => ({
      ...event,
      notes: event.notes.map((note) => (note.isDead ? note : { ...note, midi: note.midi + shift })),
    })),
  };
}

/** Events with `range.startTick <= tick < range.endTick` (all events when range is null). */
export function sliceReference(ref: ReferenceTrack, range: TickRange | null): ExpectedEvent[] {
  if (!range) return ref.events.slice();
  return ref.events.filter((e) => e.tick >= range.startTick && e.tick < range.endTick);
}

/**
 * Tick range for score bars `firstBarIndex..lastBarIndex` (inclusive, order-insensitive).
 *
 * With repeats and alternate endings a bar is played more than once, so the range is the shortest
 * playback window from an occurrence of the first bar to an occurrence of the last one: for each
 * occurrence of the last bar, the latest occurrence of the first bar at or before it. Windows that
 * play only bars inside the requested range win over windows that pass through other bars (e.g.
 * B..C of `|: A | B :| C` is the second pass of B followed by C, not B A B C); ties go to the
 * earliest window.
 */
export function barRangeToTickRange(
  ref: ReferenceTrack,
  firstBarIndex: number,
  lastBarIndex: number
): TickRange {
  const bars = ref.bars;
  if (bars.length === 0) return { startTick: 0, endTick: 0 };
  const first = Math.min(firstBarIndex, lastBarIndex);
  const last = Math.max(firstBarIndex, lastBarIndex);
  const isInside = (p: number): boolean => bars[p].barIndex >= first && bars[p].barIndex <= last;

  // outsideBefore[p] = played bars outside the range among bars[0..p-1].
  const outsideBefore = new Array<number>(bars.length + 1);
  outsideBefore[0] = 0;
  for (let p = 0; p < bars.length; p++) {
    outsideBefore[p + 1] = outsideBefore[p] + (isInside(p) ? 0 : 1);
  }

  let best: { start: number; end: number; inside: boolean; ticks: number } | null = null;
  let latestFirst = -1;
  for (let p = 0; p < bars.length; p++) {
    if (bars[p].barIndex === first) latestFirst = p;
    if (bars[p].barIndex !== last || latestFirst < 0) continue;
    const window = {
      start: latestFirst,
      end: p,
      inside: outsideBefore[p + 1] - outsideBefore[latestFirst] === 0,
      ticks: bars[p].endTick - bars[latestFirst].startTick,
    };
    if (
      !best ||
      (window.inside && !best.inside) ||
      (window.inside === best.inside && window.ticks < best.ticks)
    ) {
      best = window;
    }
  }
  if (best) {
    return { startTick: bars[best.start].startTick, endTick: bars[best.end].endTick };
  }

  // The last bar is never played after the first one (or one of them is never played): take the
  // contiguous run of played bars inside the range that starts at the first bar (or the first
  // played bar inside the range).
  let startPos = bars.findIndex((b) => b.barIndex === first);
  if (startPos < 0) startPos = bars.findIndex((_, p) => isInside(p));
  if (startPos < 0) startPos = bars.findIndex((b) => b.barIndex >= first);
  if (startPos < 0) startPos = bars.length - 1;
  let endPos = startPos;
  for (let p = startPos + 1; p < bars.length && isInside(p); p++) endPos = p;
  return { startTick: bars[startPos].startTick, endTick: bars[endPos].endTick };
}

/**
 * Score bar range `[min, max]` (inclusive) of a tick range: the bars played at the range's
 * start and at its end. Bars replayed in between by repeats do not widen the result, so a
 * selection from B to C in `|: A | B :| C` maps to [B, C], not [A, C].
 */
export function tickRangeToBarRange(ref: ReferenceTrack, range: TickRange): [number, number] {
  const bars = ref.bars;
  if (bars.length === 0) return [0, 0];
  const from = Math.min(range.startTick, range.endTick);
  const to = Math.max(range.startTick, range.endTick);
  // Out-of-song range: snap to the nearest bar (positions are clamped to the first / last bar).
  if (from >= bars[bars.length - 1].endTick) {
    const lastBar = bars[bars.length - 1].barIndex;
    return [lastBar, lastBar];
  }
  // The end is exclusive: the last tick inside the range decides the last bar.
  const lastTick = to - from >= 1 ? to - 1 : from;
  const a = bars[playbackBarAt(ref, from)].barIndex;
  const b = bars[playbackBarAt(ref, lastTick)].barIndex;
  return [Math.min(a, b), Math.max(a, b)];
}

/** Position in `ref.bars` of the played bar containing `tick` (clamped to the first / last). */
function playbackBarAt(ref: ReferenceTrack, tick: number): number {
  const bars = ref.bars;
  let lo = 0;
  let hi = bars.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].startTick <= tick) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Beat.id -> Beat over every track, staff, bar and voice (for rendering overlays). */
export function buildBeatLookup(score: alphaTab.model.Score): Map<number, alphaTab.model.Beat> {
  const lookup = new Map<number, alphaTab.model.Beat>();
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        for (const voice of bar.voices) {
          for (const beat of voice.beats) {
            lookup.set(beat.id, beat);
          }
        }
      }
    }
  }
  return lookup;
}
