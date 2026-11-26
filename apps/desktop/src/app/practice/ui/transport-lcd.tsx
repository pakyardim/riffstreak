import React, { memo, useEffect, useMemo, useState } from 'react';
import { LcdDisplay } from '@riffstreak/ui-shared';
import { positionOf, samePosition, tempoAt, tempoAtBarStarts } from './lcd-position';
import { accuracyTone } from './tones';
import type { AlphaTabApi } from '../alphatab-view';
import type { Position } from './lcd-position';
import type * as alphaTab from '@coderline/alphatab';
import type { LcdSegment } from '@riffstreak/ui-shared';

export interface TransportLcdProps {
  api: AlphaTabApi | null;
  score: alphaTab.model.Score | null;
  speed: number;
  /** Live accuracy (0..100), null when nothing was judged (or the mode judges after the take). */
  accuracyPct: number | null;
  /** 1-based bar the free-mode score follower is at (overrides the cursor while set). */
  followerBarNumber?: number | null;
  /** Bar to show before the cursor reported a position (1-based). */
  fallbackBarNumber?: number;
  className?: string;
}

/**
 * Logic-style LCD: Bar.Beat (from alphaTab's played-beat cursor), Tempo (current score tempo ×
 * speed), Speed and live Accuracy coloured by grade. Re-renders on its own, at most once per beat.
 */
const TransportLcdImpl: React.FC<TransportLcdProps> = ({
  api,
  score,
  speed,
  accuracyPct,
  followerBarNumber = null,
  fallbackBarNumber,
  className,
}) => {
  const [pos, setPos] = useState<Position | null>(null);
  const starts = useMemo(() => (score ? tempoAtBarStarts(score) : []), [score]);

  useEffect(() => {
    setPos(null);
    if (!api) {
      return undefined;
    }
    return api.playedBeatChanged.on((beat) => {
      const next = positionOf(beat);
      setPos((prev) => (samePosition(prev, next) ? prev : next));
    });
  }, [api]);

  let barValue = '—';
  if (followerBarNumber != null) {
    barValue = String(followerBarNumber);
  } else if (pos) {
    barValue = `${pos.barIndex + 1}.${pos.beat}`;
  } else if (fallbackBarNumber != null) {
    barValue = String(fallbackBarNumber);
  }

  const tempo = score ? Math.round(tempoAt(score, starts, pos) * speed) : null;
  const segments: LcdSegment[] = [
    {
      label: followerBarNumber != null ? 'Bar' : 'Bar · Beat',
      value: barValue,
      width: 76,
      title: followerBarNumber != null ? 'Bar you are playing' : 'Playback position',
    },
    {
      label: 'Tempo',
      value: tempo != null && Number.isFinite(tempo) ? tempo : '—',
      width: 58,
      title: 'Song tempo × speed, in bpm',
    },
    { label: 'Speed', value: `${Math.round(speed * 100)}%`, width: 58 },
    {
      label: 'Accuracy',
      value: accuracyPct == null ? '—' : `${Math.round(accuracyPct)}%`,
      width: 70,
      tone: accuracyPct == null ? 'default' : accuracyTone(accuracyPct),
      title: 'Accuracy of the current take',
    },
  ];
  return <LcdDisplay segments={segments} className={className} />;
};

export const TransportLcd = memo(TransportLcdImpl);
TransportLcd.displayName = 'TransportLcd';
