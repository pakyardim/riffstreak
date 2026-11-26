import * as React from 'react';

import { cn } from '../../lib/utils';

// ---------------------------------------------------------------------------
// ProgressRing
// ---------------------------------------------------------------------------

export type RingTone = 'accent' | 'green' | 'yellow' | 'red' | 'auto';

function toneForValue(v: number): Exclude<RingTone, 'auto'> {
  if (v >= 85) return 'green';
  if (v >= 60) return 'yellow';
  return 'red';
}

const RING_COLOR: Record<Exclude<RingTone, 'auto'>, string> = {
  accent: 'var(--rs-accent)',
  green: 'var(--rs-green)',
  yellow: 'var(--rs-yellow)',
  red: 'var(--rs-red)',
};

export interface ProgressRingProps {
  /** 0..100, or null to render an empty ring. */
  value: number | null;
  size?: number;
  thickness?: number;
  tone?: RingTone;
  /** Center content; defaults to the rounded value with a % sign. */
  children?: React.ReactNode;
  /** Render the center label. Default true; pass false for small rings that only show a fill. */
  showValue?: boolean;
  className?: string;
  'aria-label'?: string;
}

export const ProgressRing: React.FC<ProgressRingProps> = ({
  value,
  size = 96,
  thickness = 9,
  tone = 'auto',
  children,
  showValue = true,
  className,
  ...aria
}) => {
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const v = value === null || !Number.isFinite(value) ? 0 : Math.max(0, Math.min(100, value));
  const color = RING_COLOR[tone === 'auto' ? toneForValue(v) : tone];
  return (
    <div
      className={cn('relative inline-grid place-items-center', className)}
      style={{ width: size, height: size }}
      role="img"
      aria-label={aria['aria-label'] ?? (value === null ? 'No data' : `${Math.round(v)} percent`)}
    >
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--rs-fill)"
          strokeWidth={thickness}
        />
        {value !== null && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={thickness}
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - v / 100)}
            style={{ transition: 'stroke-dashoffset 300ms cubic-bezier(0.2,0,0,1), stroke 300ms' }}
          />
        )}
      </svg>
      {showValue && (
        <div className="absolute inset-0 grid place-items-center text-center">
          {children ?? (
            <span
              className="tabular font-semibold text-label"
              style={{ fontSize: Math.round(size * 0.24) }}
            >
              {value === null ? '—' : `${Math.round(v)}%`}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Meter (segmented input level meter)
// ---------------------------------------------------------------------------

function meterSegmentColor(position: number): string {
  if (position > 0.93) return 'var(--rs-red)';
  if (position > 0.8) return 'var(--rs-yellow)';
  return 'var(--rs-green)';
}

export interface MeterProps {
  levelDb: number;
  peakDb?: number;
  minDb?: number;
  maxDb?: number;
  segments?: number;
  className?: string;
  'aria-label'?: string;
}

export const Meter: React.FC<MeterProps> = ({
  levelDb,
  peakDb,
  minDb = -60,
  maxDb = 0,
  segments = 30,
  className,
  ...aria
}) => {
  const frac = (db: number) =>
    Number.isFinite(db) ? Math.max(0, Math.min(1, (db - minDb) / (maxDb - minDb))) : 0;
  const lit = Math.round(frac(levelDb) * segments);
  const peakIdx =
    peakDb === undefined ? -1 : Math.min(segments - 1, Math.round(frac(peakDb) * segments) - 1);
  return (
    <div
      role="meter"
      aria-label={aria['aria-label'] ?? 'Input level'}
      aria-valuemin={minDb}
      aria-valuemax={maxDb}
      aria-valuenow={Number.isFinite(levelDb) ? Math.round(levelDb) : minDb}
      className={cn('flex h-1.5 w-full gap-[2px]', className)}
    >
      {Array.from({ length: segments }, (_, i) => {
        const pos = (i + 1) / segments;
        const color = meterSegmentColor(pos);
        const on = i < lit || i === peakIdx;
        return (
          <span
            key={i}
            className="flex-1 rounded-[1px] transition-opacity duration-75"
            style={{ background: on ? color : 'var(--rs-fill)' }}
          />
        );
      })}
    </div>
  );
};

// ---------------------------------------------------------------------------
// LcdDisplay (Logic-style control bar display)
// ---------------------------------------------------------------------------

export interface LcdSegment {
  label: string;
  value: React.ReactNode;
  /** Narrow segments for short values. */
  width?: number;
  tone?: 'default' | 'accent' | 'green' | 'yellow' | 'red';
  title?: string;
}

const LCD_TONE = {
  default: 'var(--rs-display-label)',
  accent: 'var(--rs-accent)',
  green: 'var(--rs-green)',
  yellow: 'var(--rs-yellow)',
  red: 'var(--rs-red)',
} as const;

export const LcdDisplay: React.FC<{ segments: LcdSegment[]; className?: string }> = ({
  segments,
  className,
}) => (
  <div
    className={cn(
      'inline-flex h-[38px] items-stretch overflow-hidden rounded-menu bg-display shadow-[inset_0_1px_2px_rgb(0_0_0/0.5),0_0_0_0.5px_rgb(0_0_0/0.3)]',
      className
    )}
  >
    {segments.map((s, i) => (
      <div
        key={s.label}
        title={s.title}
        className={cn(
          'flex flex-col items-center justify-center px-3',
          i > 0 && 'border-l border-display-separator'
        )}
        style={{ minWidth: s.width }}
      >
        <span
          className="font-mono text-[15px] font-medium leading-[18px] tracking-tight tabular"
          style={{ color: LCD_TONE[s.tone ?? 'default'] }}
        >
          {s.value}
        </span>
        <span className="text-[9px] font-semibold uppercase leading-[11px] tracking-[0.06em] text-display-secondary">
          {s.label}
        </span>
      </div>
    ))}
  </div>
);
