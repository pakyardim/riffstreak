/**
 * Song summary: the metadata stored with a song (library list, track picker, defaults).
 */
import type * as alphaTab from '@coderline/alphatab';

import type { SongFormat, SongSummary, TrackSummary } from '../types';
import { generatePlaybackTimeline, tickToMs } from './timeline';

/** Highest open string below this (D3) means a bass-range instrument. */
const BASS_TOP_STRING_LIMIT = 50;

export function summarizeScore(score: alphaTab.model.Score, format: SongFormat): SongSummary {
  const tracks = score.tracks.map(summarizeTrack);

  let durationMs = 0;
  if (score.masterBars.length > 0 && score.tracks.length > 0) {
    const timeline = generatePlaybackTimeline(score);
    durationMs = tickToMs(timeline.tempoMap, timeline.totalTicks);
  }

  const firstBar = score.masterBars[0];
  const timeSignature: [number, number] = firstBar
    ? [firstBar.timeSignatureNumerator, firstBar.timeSignatureDenominator]
    : [4, 4];

  return {
    title: cleanText(score.title),
    artist: cleanText(score.artist),
    format,
    tracks,
    barCount: score.masterBars.length,
    durationMs,
    initialTempo: score.tempo,
    timeSignature,
    suggestedTrackIndex: suggestTrack(tracks),
  };
}

/** Collapses whitespace (alphaTab's MusicXML importer turns spaces into no-break spaces). */
function cleanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function summarizeTrack(track: alphaTab.model.Track): TrackSummary {
  const staff = track.staves[0];
  const isPercussion = track.isPercussion || (staff?.isPercussion ?? false);
  const stringed = !!staff && staff.isStringed && !isPercussion;
  const tuning = stringed ? [...staff.tuning].reverse() : [];
  const stringCount = tuning.length;
  const program = track.playbackInfo.program;
  const isBassProgram = program >= 32 && program <= 39;
  const topString = stringCount > 0 ? tuning[stringCount - 1] : 0;
  const bassRange = stringCount > 0 && (topString < BASS_TOP_STRING_LIMIT || isBassProgram);

  return {
    index: track.index,
    name: cleanText(track.name) || `Track ${track.index + 1}`,
    isPercussion,
    stringCount,
    tuning,
    capo: stringed ? staff.capo : 0,
    noteCount: staff ? countAttackedNotes(staff) : 0,
    isGuitarLike: stringed && stringCount >= 6 && stringCount <= 8 && !bassRange,
  };
}

/** Notes that need a new attack: not rests, not tie destinations. Repeats are not unrolled. */
function countAttackedNotes(staff: alphaTab.model.Staff): number {
  let count = 0;
  for (const bar of staff.bars) {
    for (const voice of bar.voices) {
      for (const beat of voice.beats) {
        if (beat.isRest) continue;
        for (const note of beat.notes) {
          if (!note.isTieDestination) count++;
        }
      }
    }
  }
  return count;
}

/**
 * The track to practise by default. Stringed tracks (they have tab) come before every track
 * without strings, whatever the track order: guitar-like, then other stringed (bass, ukulele...),
 * then other pitched tracks, then percussion. Tracks with notes come first; when no track has
 * notes the same order applies to the empty ones.
 */
function suggestTrack(tracks: TrackSummary[]): number {
  const rank = (t: TrackSummary): number => {
    if (t.isPercussion) return 3;
    if (t.isGuitarLike) return 0;
    if (t.stringCount > 0) return 1;
    return 2;
  };
  const best = (candidates: TrackSummary[]): TrackSummary | undefined => {
    let pick: TrackSummary | undefined;
    for (const t of candidates) {
      if (!pick || rank(t) < rank(pick)) pick = t;
    }
    return pick;
  };
  const pick = best(tracks.filter((t) => t.noteCount > 0)) ?? best(tracks);
  return pick ? pick.index : 0;
}
