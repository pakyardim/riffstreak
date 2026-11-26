import React from 'react';
import { cx } from './cx';
import { formatOffsetMs } from '../practice-utils';

export interface TimingMeterProps {
  /** Last timing offset in real ms (+ = late), null when nothing was judged yet. */
  offsetMs: number | null;
  /** Offset that maps to the ends of the scale. */
  rangeMs: number;
  /** Offsets within ±this are "on time" (drawn as a soft green zone). */
  goodWindowMs: number;
  /** Needle colour (a CSS colour value, normally a token variable). */
  color?: string;
  className?: string;
}

/** Horizontal early ← 0 → late meter with a needle, like a tuner. */
export const TimingMeter: React.FC<TimingMeterProps> = ({
  offsetMs,
  rangeMs,
  goodWindowMs,
  color,
  className,
}) => {
  const range = Math.max(1, rangeMs);
  const needle = offsetMs == null ? 0 : Math.max(-1, Math.min(1, offsetMs / range));
  const zone = Math.max(0, Math.min(50, (goodWindowMs / range) * 50));
  return (
    <div className={cx('w-full', className)}>
      <div
        className="relative h-4"
        role="meter"
        aria-label="Timing of the last note"
        aria-valuemin={-range}
        aria-valuemax={range}
        aria-valuenow={offsetMs == null ? 0 : Math.round(offsetMs)}
        aria-valuetext={offsetMs == null ? 'No note judged yet' : formatOffsetMs(offsetMs)}
      >
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-fill" />
        <div
          className="absolute top-1/2 h-1 -translate-y-1/2 bg-[color-mix(in_srgb,var(--rs-green)_45%,transparent)]"
          style={{ left: `${50 - zone}%`, right: `${50 - zone}%` }}
        />
        <div className="absolute inset-y-0.5 left-1/2 w-px -translate-x-1/2 bg-tertiary" />
        <div
          className={cx(
            'absolute inset-y-0 w-[3px] -translate-x-1/2 rounded-full shadow-raised transition-[left,background-color] duration-200 ease-mac',
            offsetMs == null && 'opacity-0'
          )}
          style={{
            left: `${50 + needle * 50}%`,
            background: color ?? 'var(--rs-label-secondary)',
          }}
        />
      </div>
      <div className="mt-1 flex items-center justify-between text-subheadline text-tertiary">
        <span>Early</span>
        <span className="tabular text-secondary">
          {offsetMs == null ? '—' : formatOffsetMs(offsetMs)}
        </span>
        <span>Late</span>
      </div>
    </div>
  );
};
