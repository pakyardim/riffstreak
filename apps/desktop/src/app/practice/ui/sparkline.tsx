import React from 'react';
import type { AttemptDto } from '../../api/songs-api';

/** Accuracy history of a song, oldest left. `attempts` come newest first (API order). */
export const AccuracySparkline: React.FC<{ attempts: AttemptDto[]; className?: string }> = ({
  attempts,
  className,
}) => {
  const points = [...attempts].reverse();
  const width = 240;
  const height = 48;
  if (points.length < 2) {
    return (
      <p className="text-callout text-secondary">
        {points.length === 1 ? 'This is your first recorded attempt.' : 'No attempts recorded yet.'}
      </p>
    );
  }
  const step = width / (points.length - 1);
  const y = (pct: number): number =>
    height - 4 - (Math.min(100, Math.max(0, pct)) / 100) * (height - 8);
  const path = points
    .map((a, i) => `${i === 0 ? 'M' : 'L'}${(i * step).toFixed(1)},${y(a.accuracyPct).toFixed(1)}`)
    .join(' ');
  const last = points[points.length - 1];
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={className ?? 'h-12 w-full max-w-[240px]'}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Accuracy over the last ${points.length} attempts, latest ${Math.round(last.accuracyPct)} percent`}
    >
      <line
        x1={0}
        x2={width}
        y1={y(90)}
        y2={y(90)}
        stroke="var(--rs-separator)"
        strokeDasharray="3 3"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d={path}
        fill="none"
        stroke="var(--rs-accent)"
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx={(points.length - 1) * step}
        cy={y(last.accuracyPct)}
        r={3}
        fill="var(--rs-accent)"
      />
    </svg>
  );
};
