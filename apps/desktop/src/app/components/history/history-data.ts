import { dateKey } from '../today/format';
import type { AttemptDto, SongListItemDto } from '../../api/songs-api';

/** An attempt with the song it belongs to (for the cross-song history list). */
export interface HistoryAttempt extends AttemptDto {
  songTitle: string;
  songArtist: string | null;
}

export interface HistoryDay {
  /** Local calendar date, YYYY-MM-DD. */
  key: string;
  attempts: HistoryAttempt[];
  bestAccuracyPct: number;
  totalDurationMs: number;
}

/** Attempts loaded per song for the history page (newest first). */
export const HISTORY_ATTEMPTS_PER_SONG = 100;

/** Merge per-song attempt lists, newest first, labelled with their song. */
export function mergeAttempts(
  songs: Array<Pick<SongListItemDto, 'id' | 'title' | 'artist'>>,
  attemptsBySong: ReadonlyMap<string, AttemptDto[]>
): HistoryAttempt[] {
  const out: HistoryAttempt[] = [];
  for (const song of songs) {
    for (const a of attemptsBySong.get(song.id) ?? []) {
      out.push({ ...a, songTitle: song.title, songArtist: song.artist });
    }
  }
  return out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** Group (already newest-first) attempts by local day. */
export function groupByDay(attempts: readonly HistoryAttempt[]): HistoryDay[] {
  const days: HistoryDay[] = [];
  for (const a of attempts) {
    const key = dateKey(new Date(a.createdAt));
    let day = days[days.length - 1];
    if (day?.key !== key) {
      day = { key, attempts: [], bestAccuracyPct: 0, totalDurationMs: 0 };
      days.push(day);
    }
    day.attempts.push(a);
    day.bestAccuracyPct = Math.max(day.bestAccuracyPct, a.accuracyPct);
    day.totalDurationMs += Math.max(0, a.durationMs);
  }
  return days;
}
