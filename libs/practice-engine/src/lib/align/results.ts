/** Internal NoteResult builders shared by the realtime matcher and the offline aligner. */
import { type ExpectedEvent, type MatchOptions, type NoteResult } from '../types';
import { gradeTiming, type PitchCheckResult } from './matching';

export function buildMatchedResult(
  event: ExpectedEvent,
  pass: number,
  check: PitchCheckResult,
  offsetRealMs: number,
  playedSongMs: number,
  opts: MatchOptions
): NoteResult {
  return {
    eventId: event.id,
    barIndex: event.barIndex,
    playbackBarIndex: event.playbackBarIndex,
    beatId: event.beatId,
    pass,
    verdict: check.verdict,
    timingOffsetMs: offsetRealMs,
    timingGrade: gradeTiming(offsetRealMs, opts),
    expectedMidi: event.notes.map((n) => n.midi),
    playedMidi: check.playedMidi,
    matchedNoteCount: check.matched,
    expectedNoteCount: event.notes.length,
    playedSongMs,
  };
}

export function buildMissedResult(event: ExpectedEvent, pass: number): NoteResult {
  return {
    eventId: event.id,
    barIndex: event.barIndex,
    playbackBarIndex: event.playbackBarIndex,
    beatId: event.beatId,
    pass,
    verdict: 'missed',
    timingOffsetMs: null,
    timingGrade: null,
    expectedMidi: event.notes.map((n) => n.midi),
    playedMidi: null,
    matchedNoteCount: 0,
    expectedNoteCount: event.notes.length,
    playedSongMs: null,
  };
}
