import React from 'react';
import { Card } from '@riffstreak/ui-shared';
import { formatPct, formatPracticeSeconds } from './format';
import type { Resource } from './use-today-data';
import type { PracticeStatsDto, PracticeSummaryDto } from '../../api/songs-api';

const DASH = '—';

const StatTile: React.FC<{ label: string; value: string; detail: string }> = ({
  label,
  value,
  detail,
}) => (
  <Card padding="regular" className="min-w-0">
    <p className="section-label truncate">{label}</p>
    <p className="mt-1.5 truncate text-title-1 text-label tabular">{value}</p>
    <p className="mt-0.5 truncate text-callout text-secondary">{detail}</p>
  </Card>
);

export const StatTiles: React.FC<{
  stats: Resource<PracticeStatsDto>;
  summary: Resource<PracticeSummaryDto>;
  /** Today's live practice not yet in the summary, in seconds. */
  unsavedTodaySeconds: number;
}> = ({ stats, summary, unsavedTodaySeconds }) => {
  const s = stats.state === 'ready' ? stats.data : null;
  const weekSeconds =
    summary.state === 'ready' ? summary.data.totalSeconds + unsavedTodaySeconds : null;

  return (
    <section aria-label="Statistics" className="grid grid-cols-2 gap-3 @4xl:grid-cols-4">
      <StatTile
        label="Practice time"
        value={weekSeconds === null ? DASH : formatPracticeSeconds(weekSeconds)}
        detail="Last 7 days"
      />
      <StatTile
        label="Song runs"
        value={s ? s.attemptsLast7Days.toLocaleString() : DASH}
        detail={s ? `Last 7 days · ${s.attemptCount.toLocaleString()} in total` : 'Last 7 days'}
      />
      <StatTile
        label="Average accuracy"
        value={s ? formatPct(s.avgAccuracyPct) : DASH}
        detail={s?.attemptCount === 0 ? 'No runs yet' : 'Across all runs'}
      />
      <StatTile
        label="Library"
        value={s ? s.songCount.toLocaleString() : DASH}
        detail={s?.songCount === 1 ? 'Song' : 'Songs'}
      />
    </section>
  );
};
