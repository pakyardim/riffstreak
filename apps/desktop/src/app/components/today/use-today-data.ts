import { useCallback, useEffect, useState } from 'react';
import {
  type PracticeStatsDto,
  type PracticeSummaryDto,
  type SongListItemDto,
  practiceSessionsApi,
  songsApi,
} from '../../api/songs-api';

export type Resource<T> =
  | { state: 'loading' }
  | { state: 'ready'; data: T }
  | { state: 'unavailable' };

export interface TodayData {
  summary: Resource<PracticeSummaryDto>;
  songs: Resource<SongListItemDto[]>;
  stats: Resource<PracticeStatsDto>;
  /** At least one request failed (shown once, as a single inline notice). */
  unavailable: boolean;
  /** A retry is in flight. */
  retrying: boolean;
  retry(): void;
}

const LOADING = { state: 'loading' } as const;

function settle<T>(result: PromiseSettledResult<T>): Resource<T> {
  return result.status === 'fulfilled'
    ? { state: 'ready', data: result.value }
    : { state: 'unavailable' };
}

/**
 * Loads everything the Today screen shows in one go: the 7-day practice summary, the song list
 * and the practice stats. Failures are kept per resource so each section can degrade quietly.
 */
export function useTodayData(): TodayData {
  const [summary, setSummary] = useState<Resource<PracticeSummaryDto>>(LOADING);
  const [songs, setSongs] = useState<Resource<SongListItemDto[]>>(LOADING);
  const [stats, setStats] = useState<Resource<PracticeStatsDto>>(LOADING);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      practiceSessionsApi.summary(7),
      songsApi.list(),
      songsApi.stats(),
    ]).then(([summaryResult, songsResult, statsResult]) => {
      if (cancelled) return;
      setSummary(settle(summaryResult));
      setSongs(settle(songsResult));
      setStats(settle(statsResult));
      setRetrying(false);
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setRetrying(true);
    setAttempt((n) => n + 1);
  }, []);

  const unavailable =
    summary.state === 'unavailable' ||
    songs.state === 'unavailable' ||
    stats.state === 'unavailable';

  return { summary, songs, stats, unavailable, retrying, retry };
}
