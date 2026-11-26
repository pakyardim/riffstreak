import React from 'react';
import { Badge, Card, cn } from '@riffstreak/ui-shared';
import { Flame } from 'lucide-react';
import { dateKey, formatPracticeSeconds, parseDateKey } from './format';
import type { Resource } from './use-today-data';
import type { PracticeSummaryDto } from '../../api/songs-api';

const CHART_HEIGHT = 112;
/** Bars scale to at least this much, so a 2-minute day doesn't fill the chart. */
const MIN_SCALE_SECONDS = 15 * 60;

interface WeekChartProps {
  summary: Resource<PracticeSummaryDto>;
  /** Today's live total (saved sessions + the running one), in seconds. */
  liveTodaySeconds: number;
}

interface Bar {
  key: string;
  date: Date;
  seconds: number;
  isToday: boolean;
}

function buildBars(summary: PracticeSummaryDto, liveTodaySeconds: number): Bar[] {
  const todayKey = dateKey(new Date());
  return summary.days.map((d) => {
    const isToday = d.date === todayKey;
    return {
      key: d.date,
      date: parseDateKey(d.date),
      seconds: isToday ? Math.max(d.totalSeconds, liveTodaySeconds) : d.totalSeconds,
      isToday,
    };
  });
}

/** Streak including today's live practice (the server counts from yesterday until a session is saved). */
function liveStreak(summary: PracticeSummaryDto, bars: Bar[]): number {
  const today = bars.find((b) => b.isToday);
  const serverToday = summary.days.find((d) => d.date === today?.key)?.totalSeconds ?? 0;
  return today && today.seconds > 0 && serverToday === 0
    ? summary.streakDays + 1
    : summary.streakDays;
}

export const WeekChart: React.FC<WeekChartProps> = ({ summary, liveTodaySeconds }) => {
  const ready = summary.state === 'ready' ? summary.data : null;
  const bars = ready ? buildBars(ready, liveTodaySeconds) : [];
  const total = bars.reduce((sum, b) => sum + b.seconds, 0);
  const streak = ready ? liveStreak(ready, bars) : 0;
  const scale = Math.max(MIN_SCALE_SECONDS, ...bars.map((b) => b.seconds));
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  const fullDay = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });

  return (
    <Card padding="large" className="flex flex-col">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-headline text-label">This week</h2>
          <p className="mt-0.5 text-callout text-secondary tabular">
            {ready ? `${formatPracticeSeconds(total)} in the last 7 days` : '—'}
          </p>
        </div>
        {streak >= 2 && (
          <Badge tone="accent" icon={<Flame aria-hidden />}>
            {streak}-day streak
          </Badge>
        )}
      </div>

      {ready ? (
        <ol
          className="mt-5 grid grid-cols-7 items-end gap-2"
          aria-label="Practice time per day, last 7 days"
        >
          {bars.map((bar) => {
            const label = `${fullDay.format(bar.date)}: ${formatPracticeSeconds(bar.seconds)}`;
            const height = bar.seconds > 0 ? Math.max(4, (bar.seconds / scale) * CHART_HEIGHT) : 3;
            return (
              <li key={bar.key} className="flex flex-col items-center gap-1.5" title={label}>
                <span className="sr-only">{label}</span>
                <div
                  className="flex w-full items-end justify-center"
                  style={{ height: CHART_HEIGHT }}
                  aria-hidden
                >
                  <div
                    className={cn(
                      'w-full max-w-7 rounded-[4px] transition-[height] duration-200 ease-mac',
                      bar.seconds === 0 && 'bg-fill',
                      bar.seconds > 0 && (bar.isToday ? 'bg-accent' : 'bg-accent/35')
                    )}
                    style={{ height }}
                  />
                </div>
                <span
                  aria-hidden
                  className={cn(
                    'text-subheadline',
                    bar.isToday ? 'font-semibold text-accent-text' : 'text-secondary'
                  )}
                >
                  {weekday.format(bar.date)}
                </span>
              </li>
            );
          })}
        </ol>
      ) : (
        <div
          className="mt-5 grid place-items-center text-callout text-tertiary"
          style={{ height: CHART_HEIGHT + 22 }}
        >
          {summary.state === 'loading' ? 'Loading…' : 'Practice history is unavailable.'}
        </div>
      )}

      {ready && total === 0 && (
        <p className="mt-3 text-callout text-secondary">
          Nothing recorded yet this week. Press Start and play: practice time is counted while you
          play.
        </p>
      )}
    </Card>
  );
};
