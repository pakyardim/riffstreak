import React from 'react';
import { Meter } from '@riffstreak/ui-shared';
import { cx } from './ui/cx';
import { useAudioInputLevel } from '../audio/audio-input-context';
import { formatLevelDb } from '../components/format-level-db';

/** Maps -60..0 dBFS to 0..100 %. */
export function levelToPct(db: number): number {
  return Math.min(100, Math.max(0, ((db + 60) / 60) * 100));
}

/**
 * Small input level meter (ui-shared segmented `Meter`). Reads the throttled level itself so
 * only this component re-renders ~10x per second, not the page around it.
 */
export const InputLevelMeter: React.FC<{
  className?: string;
  showValue?: boolean;
  label?: string;
}> = ({ className, showValue = false, label }) => {
  const levelDb = useAudioInputLevel();
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      {label || showValue ? (
        <div className="flex items-center justify-between text-callout text-secondary">
          <span>{label}</span>
          {showValue ? <span className="tabular">{formatLevelDb(levelDb)}</span> : null}
        </div>
      ) : null}
      <Meter levelDb={levelDb} aria-label="Input level" />
    </div>
  );
};
