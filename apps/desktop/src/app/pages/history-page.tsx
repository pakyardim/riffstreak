import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Card,
  cn,
  EmptyState,
  MacButton,
  PopupButton,
  Toolbar,
} from '@riffstreak/ui-shared';
import { ChevronRight, CloudOff, Flame, LoaderCircle, RefreshCw } from 'lucide-react';
import { practiceSessionsApi, songsApi } from '../api/songs-api';
import {
  groupByDay,
  HISTORY_ATTEMPTS_PER_SONG,
  mergeAttempts,
  type HistoryAttempt,
} from '../components/history/history-data';
import { RecordingsSection } from '../components/history/recordings-section';
import { formatPracticeSeconds, parseDateKey } from '../components/today/format';
import { useNavigation } from '../navigation';
import { formatBarRange, formatDuration, formatSpeed } from '../practice/practice-utils';
import {
  findKeptRecording,
  type KeptRecording,
  recordingApi,
} from '../practice/recording/recording-api';
import { keptTakeAudio } from '../practice/recording/use-take-recording';
import { SessionReportPanel } from '../practice/session-report';
import { heatColor } from '../practice/ui/tones';
import type { AttemptDto, PracticeSummaryDto, SongListItemDto } from '../api/songs-api';
import type { SessionReport } from '@riffstreak/practice-engine';

const PRACTICE_DAYS = 30;
const CHART_HEIGHT = 72;
const MIN_SCALE_SECONDS = 15 * 60;
const ALL_SONGS = '__all__';

type Load =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | {
      state: 'ready';
      songs: SongListItemDto[];
      attempts: HistoryAttempt[];
      summary: PracticeSummaryDto | null;
    };

async function loadHistory(): Promise<Extract<Load, { state: 'ready' }>> {
  const [songs, summary] = await Promise.all([
    songsApi.list(),
    practiceSessionsApi.summary(PRACTICE_DAYS).catch(() => null),
  ]);
  const lists = await Promise.all(
    songs.map(
      async (s) =>
        [s.id, await songsApi.listAttempts(s.id, { limit: HISTORY_ATTEMPTS_PER_SONG })] as const
    )
  );
  return {
    state: 'ready',
    songs,
    summary,
    attempts: mergeAttempts(songs, new Map<string, AttemptDto[]>(lists)),
  };
}

/** Practice time per day, last 30 days. */
const PracticeTimeChart: React.FC<{ summary: PracticeSummaryDto }> = ({ summary }) => {
  const scale = Math.max(MIN_SCALE_SECONDS, ...summary.days.map((d) => d.totalSeconds));
  const fullDay = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const practisedDays = summary.days.filter((d) => d.totalSeconds > 0).length;
  return (
    <Card padding="large">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-headline text-label">Practice time</h2>
          <p className="tabular mt-0.5 text-callout text-secondary">
            {formatPracticeSeconds(summary.totalSeconds)} in the last {PRACTICE_DAYS} days ·{' '}
            {practisedDays} day{practisedDays === 1 ? '' : 's'} with practice
          </p>
        </div>
        {summary.streakDays >= 2 ? (
          <Badge tone="accent" icon={<Flame aria-hidden />}>
            {summary.streakDays}-day streak
          </Badge>
        ) : null}
      </div>
      <ol
        className="mt-4 flex items-end gap-[3px]"
        style={{ height: CHART_HEIGHT }}
        aria-label={`Practice time per day, last ${PRACTICE_DAYS} days`}
      >
        {summary.days.map((d) => {
          const label = `${fullDay.format(parseDateKey(d.date))}: ${formatPracticeSeconds(d.totalSeconds)}`;
          const h = d.totalSeconds > 0 ? Math.max(4, (d.totalSeconds / scale) * CHART_HEIGHT) : 3;
          return (
            <li key={d.date} title={label} className="flex h-full flex-1 items-end">
              <span className="sr-only">{label}</span>
              <span
                aria-hidden
                className={cn(
                  'w-full rounded-[3px]',
                  d.totalSeconds > 0 ? 'bg-accent/60' : 'bg-fill'
                )}
                style={{ height: h }}
              />
            </li>
          );
        })}
      </ol>
    </Card>
  );
};

const AttemptRow: React.FC<{ attempt: HistoryAttempt; showSong: boolean; onOpen: () => void }> = ({
  attempt,
  showSong,
  onOpen,
}) => {
  const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(
    new Date(attempt.createdAt)
  );
  const bars =
    attempt.barStart != null && attempt.barEnd != null
      ? formatBarRange([attempt.barStart, attempt.barEnd])
      : 'whole song';
  const pct = Math.round(attempt.accuracyPct);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-150 ease-mac hover:bg-fill-secondary active:bg-fill"
      >
        <span className="tabular w-[4.5rem] shrink-0 text-callout whitespace-nowrap text-secondary">
          {time}
        </span>
        <span className="min-w-0 flex-1">
          {showSong ? (
            <span className="block truncate text-body text-label">{attempt.songTitle}</span>
          ) : null}
          <span className="block truncate text-subheadline text-secondary">
            {attempt.mode === 'realtime' ? 'Realtime' : 'Free play'} · {formatSpeed(attempt.speed)}{' '}
            · {bars} · {formatDuration(attempt.durationMs)}
          </span>
        </span>
        <span
          className="tabular w-12 shrink-0 text-right text-headline"
          style={{ color: heatColor(attempt.accuracyPct) }}
        >
          {pct}%
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-tertiary" />
      </button>
    </li>
  );
};

/** Every saved attempt across songs, by day, plus practice time; click one to reopen its report. */
export const HistoryPage: React.FC = () => {
  const { navigate } = useNavigation();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [songFilter, setSongFilter] = useState<string>(ALL_SONGS);
  const [open, setOpen] = useState<{
    attempt: HistoryAttempt;
    report: SessionReport;
    /** The take's audio, when it was kept with "Save Audio". */
    recording: KeptRecording | null;
  } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoad({ state: 'loading' });
    loadHistory()
      .then((data) => {
        if (!cancelled) setLoad(data);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLoad({
            state: 'error',
            message: e instanceof Error ? e.message : 'Could not load your history.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const attempts = useMemo(() => {
    if (load.state !== 'ready') return [];
    return songFilter === ALL_SONGS
      ? load.attempts
      : load.attempts.filter((a) => a.songId === songFilter);
  }, [load, songFilter]);
  const days = useMemo(() => groupByDay(attempts), [attempts]);

  const openAttempt = useCallback(async (attempt: HistoryAttempt) => {
    setOpening(attempt.id);
    setOpenError(null);
    try {
      const full = await songsApi.getAttempt(attempt.songId, attempt.id);
      if (full.report) {
        const recording = await findKeptRecording(attempt.songId, full.report.startedAt);
        setOpen({ attempt, report: full.report, recording });
      } else {
        setOpenError('This attempt has no saved report.');
      }
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : 'Could not open this report.');
    } finally {
      setOpening(null);
    }
  }, []);

  const dayTitle = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  let body: React.ReactNode;
  if (load.state === 'loading') {
    body = (
      <div className="grid place-items-center py-24 text-callout text-secondary">
        <span className="flex items-center gap-2">
          <LoaderCircle className="size-4 animate-spin" aria-hidden /> Loading history…
        </span>
      </div>
    );
  } else if (load.state === 'error') {
    body = (
      <EmptyState
        icon={<CloudOff />}
        title="Could not load your history"
        message={`${load.message} Is api-hub running?`}
        action={
          <MacButton icon={<RefreshCw />} onClick={() => setReloadKey((k) => k + 1)}>
            Retry
          </MacButton>
        }
      />
    );
  } else {
    const songOptions = [
      { value: ALL_SONGS, label: 'All songs' },
      ...load.songs.map((s) => ({ value: s.id, label: s.title })),
    ];
    body = (
      <div className="space-y-6">
        {load.summary ? <PracticeTimeChart summary={load.summary} /> : null}

        <RecordingsSection songId={songFilter === ALL_SONGS ? null : songFilter} />

        <section>
          <div className="mb-2 flex items-center justify-between gap-3 px-0.5">
            <h2 className="text-headline text-label">
              Saved takes
              <span className="ml-2 text-callout font-normal text-secondary">
                {attempts.length}
              </span>
            </h2>
            {load.songs.length > 1 ? (
              <PopupButton
                aria-label="Filter by song"
                value={songFilter}
                onChange={setSongFilter}
                options={songOptions}
              />
            ) : null}
          </div>
          {openError ? <p className="mb-2 px-0.5 text-callout text-red-text">{openError}</p> : null}
          {days.length === 0 ? (
            <Card padding="large">
              <p className="text-callout text-secondary">
                No saved takes yet. After a take, press Save in the session report and it shows up
                here.
              </p>
            </Card>
          ) : (
            <div className="space-y-4">
              {days.map((day) => (
                <div key={day.key}>
                  <div className="mb-1 flex items-baseline justify-between px-0.5">
                    <h3 className="text-subheadline font-semibold text-secondary">
                      {dayTitle.format(parseDateKey(day.key))}
                    </h3>
                    <span className="tabular text-subheadline text-tertiary">
                      {day.attempts.length} take{day.attempts.length === 1 ? '' : 's'} · best{' '}
                      {Math.round(day.bestAccuracyPct)}%
                    </span>
                  </div>
                  <Card padding="none" className="overflow-hidden">
                    <ul className={cn('divide-y divide-separator', opening && 'opacity-70')}>
                      {day.attempts.map((a) => (
                        <AttemptRow
                          key={a.id}
                          attempt={a}
                          showSong={songFilter === ALL_SONGS}
                          onOpen={() => void openAttempt(a)}
                        />
                      ))}
                    </ul>
                  </Card>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Toolbar title="History" subtitle="Your saved takes and practice time" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[760px] px-8 py-6">{body}</div>
      </div>
      {open ? (
        <SessionReportPanel
          report={open.report}
          songId={open.attempt.songId}
          songTitle={open.attempt.songTitle}
          artist={open.attempt.songArtist}
          attemptSaveState="saved"
          attemptError={null}
          takeAudio={open.recording ? keptTakeAudio(open.recording) : null}
          onRevealAudio={() => {
            if (open.recording) {
              recordingApi.reveal(open.recording.id).catch(() => undefined);
            }
          }}
          onRetrySave={() => undefined}
          onTryAgain={() => {
            setOpen(null);
            navigate({
              name: 'song',
              songId: open.attempt.songId,
              title: open.attempt.songTitle,
            });
          }}
          onClose={() => setOpen(null)}
          onPractice={() => {
            setOpen(null);
            navigate({
              name: 'song',
              songId: open.attempt.songId,
              title: open.attempt.songTitle,
            });
          }}
        />
      ) : null}
    </div>
  );
};
