/**
 * Internal helpers to build alphaTab scores programmatically (MIDI import, calibration score).
 * Not re-exported from the package index.
 */
import * as alphaTab from '@coderline/alphatab';

import { PPQ } from '../types';

/** Ticks of a whole note. */
export const WHOLE_TICKS = PPQ * 4;
/** 1/64 note: the finest straight grid. */
export const STRAIGHT_GRID_TICKS = WHOLE_TICKS / 64;
/** 1/32 triplet: the finest tuplet grid. */
export const TRIPLET_GRID_TICKS = WHOLE_TICKS / 48;

export type TrackKind = 'stringed' | 'pitched' | 'percussion';

export interface TrackSpec {
  name: string;
  /** Short name shown on following systems (max ~10 chars). */
  shortName?: string;
  kind: TrackKind;
  /** General MIDI program 0..127 (ignored by the synth for percussion). */
  program: number;
  primaryChannel: number;
  secondaryChannel: number;
  /** Stringed tracks: open-string pitches, LOWEST string first. */
  tuning?: readonly number[];
  capo?: number;
  /** PlaybackInformation.volume, 0..16. */
  volume?: number;
  /** PlaybackInformation.balance, 0..16 (8 = centre). */
  balance?: number;
}

/** A note value alphaTab can express: base duration + dots + optional 3:2 tuplet. */
export interface NoteValue {
  duration: alphaTab.model.Duration;
  dots: number;
  /** True for a 3:2 tuplet (triplet). */
  triplet: boolean;
  /** Actual (played) length in ticks. */
  ticks: number;
}

export function createScore(title: string, artist = ''): alphaTab.model.Score {
  const score = new alphaTab.model.Score();
  score.title = title;
  score.artist = artist;
  return score;
}

/** Appends a master bar with the given time signature. Must be called before adding bars to staves. */
export function appendMasterBar(
  score: alphaTab.model.Score,
  numerator: number,
  denominator: number
): alphaTab.model.MasterBar {
  const masterBar = new alphaTab.model.MasterBar();
  masterBar.timeSignatureNumerator = numerator;
  masterBar.timeSignatureDenominator = denominator;
  score.addMasterBar(masterBar);
  return masterBar;
}

/**
 * Adds a tempo change. `ratioPosition` is relative to the bar's full time-signature length
 * (0 = bar start), as alphaTab defines it.
 */
export function addTempoAutomation(
  masterBar: alphaTab.model.MasterBar,
  ratioPosition: number,
  bpm: number
): void {
  // reference 2 = quarter note beats (value used as-is).
  const automation = alphaTab.model.Automation.buildTempoAutomation(
    false,
    ratioPosition,
    bpm,
    2,
    true
  );
  masterBar.tempoAutomations.push(automation);
}

export function createTrack(score: alphaTab.model.Score, spec: TrackSpec): alphaTab.model.Track {
  const track = new alphaTab.model.Track();
  track.name = spec.name;
  track.shortName = (spec.shortName ?? spec.name).slice(0, 10);
  track.playbackInfo.program = clampInt(spec.program, 0, 127);
  track.playbackInfo.primaryChannel = clampInt(spec.primaryChannel, 0, 15);
  track.playbackInfo.secondaryChannel = clampInt(spec.secondaryChannel, 0, 15);
  if (spec.volume !== undefined) track.playbackInfo.volume = clampInt(spec.volume, 0, 16);
  if (spec.balance !== undefined) track.playbackInfo.balance = clampInt(spec.balance, 0, 16);

  const staff = new alphaTab.model.Staff();
  track.addStaff(staff);
  if (spec.kind === 'percussion') {
    staff.isPercussion = true;
    staff.showTablature = false;
    staff.showStandardNotation = true;
    staff.stringTuning = new alphaTab.model.Tuning('', [], false);
  } else if (spec.kind === 'stringed') {
    const lowToHigh =
      spec.tuning && spec.tuning.length > 0 ? spec.tuning : [40, 45, 50, 55, 59, 64];
    // alphaTab stores tunings top tab line first, i.e. highest string first.
    const tuning = new alphaTab.model.Tuning('', [...lowToHigh].reverse(), false);
    tuning.finish();
    staff.stringTuning = tuning;
    staff.capo = Math.max(0, Math.round(spec.capo ?? 0));
    // Guitar and bass are notated an octave above sounding pitch (alphaTab's own convention).
    staff.displayTranspositionPitch = -12;
    staff.showTablature = true;
    staff.showStandardNotation = true;
  } else {
    staff.stringTuning = new alphaTab.model.Tuning('', [], false);
    staff.showTablature = false;
    staff.showStandardNotation = true;
  }
  score.addTrack(track);
  return track;
}

/** Appends a bar (with one empty voice) to the staff and returns the voice. */
export function appendBar(
  staff: alphaTab.model.Staff,
  clef: alphaTab.model.Clef = alphaTab.model.Clef.G2
): alphaTab.model.Voice {
  const bar = new alphaTab.model.Bar();
  bar.clef = staff.isPercussion ? alphaTab.model.Clef.Neutral : clef;
  staff.addBar(bar);
  const voice = new alphaTab.model.Voice();
  bar.addVoice(voice);
  return voice;
}

export function appendBeat(voice: alphaTab.model.Voice, value: NoteValue): alphaTab.model.Beat {
  const beat = new alphaTab.model.Beat();
  beat.duration = value.duration;
  beat.dots = value.dots;
  if (value.triplet) {
    beat.tupletNumerator = 3;
    beat.tupletDenominator = 2;
  }
  voice.addBeat(beat);
  return beat;
}

export function addStringNote(
  beat: alphaTab.model.Beat,
  string: number,
  fret: number
): alphaTab.model.Note {
  const note = new alphaTab.model.Note();
  note.string = string;
  note.fret = fret;
  beat.addNote(note);
  return note;
}

export function addPitchedNote(beat: alphaTab.model.Beat, midi: number): alphaTab.model.Note {
  const note = new alphaTab.model.Note();
  note.octave = Math.floor(midi / 12);
  note.tone = ((midi % 12) + 12) % 12;
  beat.addNote(note);
  return note;
}

export function addPercussionNote(
  beat: alphaTab.model.Beat,
  articulation: number
): alphaTab.model.Note {
  const note = new alphaTab.model.Note();
  note.percussionArticulation = articulation;
  beat.addNote(note);
  return note;
}

/** Maps a MIDI velocity (1..127) to the closest alphaTab dynamic marking. */
export function velocityToDynamic(velocity: number): alphaTab.model.DynamicValue {
  const D = alphaTab.model.DynamicValue;
  if (velocity <= 20) return D.PPP;
  if (velocity <= 36) return D.PP;
  if (velocity <= 52) return D.P;
  if (velocity <= 68) return D.MP;
  if (velocity <= 84) return D.MF;
  if (velocity <= 100) return D.F;
  if (velocity <= 116) return D.FF;
  return D.FFF;
}

/** Straight note values, longest first (dotted values included). */
const STRAIGHT_VALUES: NoteValue[] = buildValues(false);
/** 3:2 tuplet note values, longest first. */
const TRIPLET_VALUES: NoteValue[] = buildValues(true);

function buildValues(triplet: boolean): NoteValue[] {
  const D = alphaTab.model.Duration;
  const bases: alphaTab.model.Duration[] = [
    D.Whole,
    D.Half,
    D.Quarter,
    D.Eighth,
    D.Sixteenth,
    D.ThirtySecond,
    D.SixtyFourth,
  ];
  // Straight spans are multiples of a 64th (60 ticks), tuplet spans multiples of a 32nd triplet
  // (80 ticks); only values on those grids are used so greedy splitting never leaves a remainder.
  const grid = triplet ? TRIPLET_GRID_TICKS : STRAIGHT_GRID_TICKS;
  const values: NoteValue[] = [];
  for (const duration of bases) {
    const base = WHOLE_TICKS / duration;
    for (const dots of [1, 0]) {
      let ticks = dots === 1 ? base * 1.5 : base;
      if (triplet) ticks = (ticks * 2) / 3;
      if (!Number.isInteger(ticks) || ticks % grid !== 0) continue;
      values.push({ duration, dots, triplet, ticks });
    }
  }
  return values.sort((a, b) => b.ticks - a.ticks);
}

/**
 * Splits a straight span into note values. `offsetInBar` keeps the notation readable: long values
 * only start on suitably strong positions (halves and longer on a beat, quarters on an eighth, ...).
 * Every span that is a multiple of a 64th (60 ticks) is representable.
 */
export function splitStraight(offsetInBar: number, length: number): NoteValue[] {
  const out: NoteValue[] = [];
  let pos = offsetInBar;
  let remaining = length;
  while (remaining > 0) {
    let chosen: NoteValue | null = null;
    for (const v of STRAIGHT_VALUES) {
      if (v.ticks > remaining) continue;
      if (pos % alignmentFor(v.ticks) !== 0) continue;
      chosen = v;
      break;
    }
    if (!chosen) {
      chosen = STRAIGHT_VALUES.find((v) => v.ticks <= remaining) ?? null;
    }
    if (!chosen) {
      throw new Error(`Cannot express a duration of ${remaining} ticks`);
    }
    out.push(chosen);
    pos += chosen.ticks;
    remaining -= chosen.ticks;
  }
  return out;
}

function alignmentFor(ticks: number): number {
  if (ticks >= PPQ * 2) return PPQ;
  if (ticks >= PPQ) return PPQ / 2;
  if (ticks >= PPQ / 2) return PPQ / 4;
  if (ticks >= PPQ / 4) return PPQ / 8;
  return PPQ / 16;
}

/** Splits a span inside a triplet window into 3:2 tuplet values (span must be a multiple of 80). */
export function splitTriplet(length: number): NoteValue[] {
  const out: NoteValue[] = [];
  let remaining = length;
  while (remaining > 0) {
    const chosen = TRIPLET_VALUES.find((v) => v.ticks <= remaining);
    if (!chosen) {
      throw new Error(`Cannot express a tuplet duration of ${remaining} ticks`);
    }
    out.push(chosen);
    remaining -= chosen.ticks;
  }
  return out;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}
