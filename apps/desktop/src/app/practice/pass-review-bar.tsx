import React from 'react';
import { IconButton, MacButton } from '@riffstreak/ui-shared';
import { ChevronLeft, ChevronRight, Repeat } from 'lucide-react';
import { resultTone } from './practice-utils';
import { RESULT_TONE_VAR } from './ui/tones';
import type { PassStat } from './pass-stats';
import type { NoteResult } from '@riffstreak/practice-engine';

export interface PassReviewBarProps {
  passes: readonly PassStat[];
  /** 0-based pass shown on the tab. */
  pass: number;
  /** Every result of that pass (same colours as the markers on the tab). */
  results: readonly NoteResult[];
  onPassChange: (pass: number) => void;
  onBack: () => void;
}

const Count: React.FC<{ color: string; children: React.ReactNode }> = ({ color, children }) => (
  <span className="flex items-center gap-1.5">
    <span aria-hidden className="size-2 rounded-full" style={{ background: color }} />
    {children}
  </span>
);

/**
 * Strip above the tab while one loop pass of the last take is shown on it (the report is hidden
 * meanwhile). Left / right arrows switch passes, Esc goes back to the report.
 */
export const PassReviewBar: React.FC<PassReviewBarProps> = ({
  passes,
  pass,
  results,
  onPassChange,
  onBack,
}) => {
  const index = passes.findIndex((p) => p.pass === pass);
  const stat = passes[index];
  if (!stat) {
    return null;
  }
  const prev = passes[index - 1];
  const next = passes[index + 1];
  let onTime = 0;
  let close = 0;
  let wrong = 0;
  for (const r of results) {
    const tone = resultTone(r);
    if (tone === 'good') {
      onTime += 1;
    } else if (tone === 'warn') {
      close += 1;
    } else if (r.verdict !== 'missed') {
      wrong += 1;
    }
  }
  const missed = results.filter((r) => r.verdict === 'missed').length;
  return (
    <div
      role="status"
      className="flex min-h-9 shrink-0 items-center gap-3 border-b border-separator bg-accent-soft px-4 py-1.5 text-callout text-label"
    >
      <Repeat aria-hidden className="size-3.5 shrink-0 text-accent-text" />
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          size="small"
          label="Previous pass"
          tooltip="Previous pass (←)"
          icon={<ChevronLeft />}
          disabled={!prev}
          onClick={() => prev && onPassChange(prev.pass)}
        />
        <span className="tabular min-w-[88px] text-center font-medium">
          Pass {stat.pass + 1} of {passes.length}
        </span>
        <IconButton
          size="small"
          label="Next pass"
          tooltip="Next pass (→)"
          icon={<ChevronRight />}
          disabled={!next}
          onClick={() => next && onPassChange(next.pass)}
        />
      </div>
      <span className="tabular shrink-0 font-semibold">{Math.round(stat.accuracyPct)}%</span>
      <div className="tabular flex min-w-0 flex-1 flex-wrap items-center gap-x-3 text-secondary">
        <Count color={RESULT_TONE_VAR.good}>{onTime} right</Count>
        <Count color={RESULT_TONE_VAR.warn}>{close} early, late or partial</Count>
        <Count color={RESULT_TONE_VAR.bad}>{wrong} wrong note</Count>
        <Count color={RESULT_TONE_VAR.bad}>{missed} missed</Count>
        {!stat.complete ? <span className="text-tertiary">stopped part-way</span> : null}
      </div>
      <MacButton size="small" onClick={onBack} title="Back to the session report (Esc)">
        Back to Report
      </MacButton>
    </div>
  );
};
