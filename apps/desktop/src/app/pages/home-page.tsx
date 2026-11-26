import React from 'react';
import { Toolbar } from '@riffstreak/ui-shared';
import { PracticeSessionHero } from '../components/practice-session-hero';
import { ApiNotice } from '../components/today/api-notice';
import { dateKey, formatLongDate } from '../components/today/format';
import { KeepPracticing } from '../components/today/keep-practicing';
import { StatTiles } from '../components/today/stat-tiles';
import { useTodayData } from '../components/today/use-today-data';
import { WeekChart } from '../components/today/week-chart';
import { useSession } from '../contexts/session-context';

/**
 * Today: practice time tracker, this week's practice, songs to pick up and a few totals.
 * Breakpoints are container queries on the scroll column, so the layout follows the content
 * width (which changes by the sidebar width) rather than the window width.
 */
export const HomePage: React.FC = () => {
  const { dailyTotalTimeMs, totalTimeMs } = useSession();
  const { summary, songs, stats, unavailable, retrying, retry } = useTodayData();

  const now = new Date();
  const liveTodaySeconds = Math.floor((dailyTotalTimeMs + totalTimeMs) / 1000);
  const serverTodaySeconds =
    summary.state === 'ready'
      ? (summary.data.days.find((d) => d.date === dateKey(now))?.totalSeconds ?? 0)
      : 0;
  const unsavedTodaySeconds = Math.max(0, liveTodaySeconds - serverTodaySeconds);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Toolbar title="Today" subtitle={formatLongDate(now)} />
      <div className="@container min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1080px] space-y-5 px-8 py-6">
          {unavailable && <ApiNotice onRetry={retry} retrying={retrying} />}

          <PracticeSessionHero />

          <div className="grid grid-cols-1 gap-5 @5xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <WeekChart summary={summary} liveTodaySeconds={liveTodaySeconds} />
            <KeepPracticing songs={songs} />
          </div>

          <StatTiles stats={stats} summary={summary} unsavedTodaySeconds={unsavedTodaySeconds} />
        </div>
      </div>
    </div>
  );
};
