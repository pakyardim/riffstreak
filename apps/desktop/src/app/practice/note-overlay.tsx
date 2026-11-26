import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { buildBeatLookup } from '@riffstreak/practice-engine';
import { X } from 'lucide-react';
import { resultTone } from './practice-utils';
import { RESULT_TONE_VAR } from './ui/tones';
import type { AlphaTabApi } from './alphatab-view';
import type { ResultTone } from './practice-utils';
import type * as alphaTab from '@coderline/alphatab';
import type { NoteResult } from '@riffstreak/practice-engine';

export interface NoteOverlayProps {
  api: AlphaTabApi | null;
  score: alphaTab.model.Score;
  /** beatId -> latest result (latest loop pass wins). */
  resultsByBeat: ReadonlyMap<number, NoteResult>;
  /** Changes whenever `resultsByBeat` was mutated. */
  resultsVersion: number;
  /** Free mode live position (beat the score follower is at). */
  followerBeatId?: number | null;
  hidden?: boolean;
}

interface BeatBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface MarkerProps {
  x: number;
  y: number;
  w: number;
  h: number;
  tone: ResultTone;
}

/**
 * Marker shape follows the verdict as well as the colour, so results do not rely on hue alone
 * (red / green colour blindness): hit = solid underline, early / late / partial = dashed,
 * wrong / missed = dotted underline plus a small cross.
 */
const MARKER_BORDER: Record<ResultTone, string> = {
  good: 'solid',
  warn: 'dashed',
  bad: 'dotted',
};

const Marker = memo<MarkerProps>(({ x, y, w, h, tone }) => {
  const color = RESULT_TONE_VAR[tone];
  return (
    <div
      className="rs-note-marker absolute rounded-[3px]"
      data-tone={tone}
      style={{
        left: x,
        top: y,
        width: w,
        height: h,
        backgroundColor: `color-mix(in srgb, ${color} 16%, transparent)`,
        borderBottom: `2px ${MARKER_BORDER[tone]} ${color}`,
        mixBlendMode: 'multiply',
      }}
    >
      {tone === 'bad' ? (
        <X
          className="absolute -right-1 -top-1 size-2"
          strokeWidth={4}
          style={{ color }}
          aria-hidden
        />
      ) : null}
    </div>
  );
});
Marker.displayName = 'Marker';

const MIN_MARKER_WIDTH = 10;
const PAD_X = 3;
const PAD_Y = 2;

/**
 * Per-note result markers drawn over the alphaTab surface. Positions come from alphaTab's
 * bounds lookup and are recomputed after every (re)render; only the latest pass per beat is
 * shown, so the element count is bounded by the number of beats on the sheet.
 */
const NoteOverlayImpl: React.FC<NoteOverlayProps> = ({
  api,
  score,
  resultsByBeat,
  resultsVersion,
  followerBeatId = null,
  hidden = false,
}) => {
  const [layoutVersion, setLayoutVersion] = useState(0);
  const beatLookup = useMemo(() => buildBeatLookup(score), [score]);
  const boxCache = useRef<{
    layout: number;
    api: AlphaTabApi | null;
    boxes: Map<number, BeatBox | null>;
  }>({ layout: -1, api: null, boxes: new Map() });

  useEffect(() => {
    if (!api) {
      return undefined;
    }
    const bump = (): void => setLayoutVersion((v) => v + 1);
    const offRender = api.renderFinished.on(bump);
    const offPost = api.postRenderFinished.on(bump);
    bump();
    return () => {
      offRender();
      offPost();
    };
  }, [api]);

  const boxFor = (beatId: number): BeatBox | null => {
    const cache = boxCache.current;
    if (cache.layout !== layoutVersion || cache.api !== api) {
      cache.layout = layoutVersion;
      cache.api = api;
      cache.boxes = new Map();
    }
    if (cache.boxes.has(beatId)) {
      return cache.boxes.get(beatId) ?? null;
    }
    let box: BeatBox | null = null;
    const beat = beatLookup.get(beatId);
    const bounds = beat && api?.boundsLookup ? api.boundsLookup.findBeat(beat) : null;
    if (bounds) {
      const v = bounds.visualBounds;
      const w = Math.max(MIN_MARKER_WIDTH, v.w + PAD_X * 2);
      const cx = bounds.onNotesX > 0 ? bounds.onNotesX : v.x + v.w / 2;
      box = { x: cx - w / 2, y: v.y - PAD_Y, w, h: Math.max(8, v.h + PAD_Y * 2) };
    }
    cache.boxes.set(beatId, box);
    return box;
  };

  const markers = useMemo(() => {
    const out: Array<MarkerProps & { key: number }> = [];
    if (hidden || !api) {
      return out;
    }
    for (const [beatId, result] of resultsByBeat) {
      const box = boxFor(beatId);
      if (box) {
        out.push({ key: beatId, ...box, tone: resultTone(result) });
      }
    }
    return out;
    // `resultsByBeat` is mutated in place; `resultsVersion` / `layoutVersion` signal changes.
  }, [resultsVersion, layoutVersion, api, hidden, beatLookup, resultsByBeat]);

  const follower = followerBeatId != null && !hidden ? boxFor(followerBeatId) : null;

  return (
    <div className="pointer-events-none absolute left-0 top-0 z-[5] h-full w-full" aria-hidden>
      {markers.map(({ key, ...m }) => (
        <Marker key={key} {...m} />
      ))}
      {follower ? (
        <div
          className="absolute rounded-[5px] border-2 border-accent shadow-[0_0_0_3px_var(--rs-accent-soft)] transition-all duration-150 ease-mac"
          style={{
            left: follower.x - 3,
            top: follower.y - 3,
            width: follower.w + 6,
            height: follower.h + 6,
          }}
        />
      ) : null}
    </div>
  );
};

export const NoteOverlay = memo(NoteOverlayImpl);
NoteOverlay.displayName = 'NoteOverlay';
