/**
 * A reference on a recording's time axis. When the song plays from a recording (the original
 * audio, or it without the guitar) instead of the synthesizer, the band does not keep the tab's
 * tempo: every played bar is placed in the recording by a sync point (alphaTab's flat sync
 * points). Ticks keep their place in the score; their ms become where the recording plays them.
 */
import { PPQ, type ReferenceTrack, type TempoMap, type TempoPoint } from '../types';
import { bpmAt, tickToMs } from './timeline';

/** Where a played bar is in the recording: alphaTab's `FlatSyncPoint`. */
export interface RecordingSyncPoint {
  /** Score master-bar index. */
  barIndex: number;
  /** 0 the first time the bar is played, 1 on its first repeat, ... */
  barOccurence: number;
  /** 0 = start of the bar, 1 = its end. */
  barPosition: number;
  /** Position in the recording. */
  millisecondOffset: number;
}

/**
 * The tempo map that puts every tick where the recording plays it. Between two sync points the
 * recording keeps a steady tempo (alphaTab's backing-track player interpolates the same way), so
 * there is one tempo point per sync point; after the last one its tempo goes on. Returns null
 * with fewer than two usable points.
 */
export function recordingTempoMap(
  ref: Pick<ReferenceTrack, 'bars' | 'tempoMap'>,
  points: readonly RecordingSyncPoint[]
): TempoMap | null {
  const ppq = ref.tempoMap.ppq > 0 ? ref.tempoMap.ppq : PPQ;
  const byBar = new Map<string, number>();
  const occurrences = new Map<number, number>();
  ref.bars.forEach((bar, i) => {
    const occurrence = occurrences.get(bar.barIndex) ?? 0;
    occurrences.set(bar.barIndex, occurrence + 1);
    byBar.set(`${bar.barIndex}:${occurrence}`, i);
  });

  const anchors: Array<{ tick: number; ms: number }> = [];
  for (const p of points) {
    const i = byBar.get(`${p.barIndex}:${p.barOccurence}`);
    if (i == null || !Number.isFinite(p.millisecondOffset)) {
      continue;
    }
    const bar = ref.bars[i];
    const position = Math.min(1, Math.max(0, p.barPosition));
    anchors.push({
      tick: bar.startTick + position * (bar.endTick - bar.startTick),
      ms: p.millisecondOffset,
    });
  }
  anchors.sort((a, b) => a.tick - b.tick);
  // Time only moves forward: drop anchors that would make it stand still or go back.
  const steady: typeof anchors = [];
  for (const a of anchors) {
    const last = steady[steady.length - 1];
    if (!last || (a.tick > last.tick && a.ms > last.ms)) {
      steady.push(a);
    }
  }
  if (steady.length < 2) {
    return null;
  }

  const bpmBetween = (a: { tick: number; ms: number }, b: { tick: number; ms: number }): number =>
    ((b.tick - a.tick) / ppq) * (60000 / (b.ms - a.ms));
  const out: TempoPoint[] = [];
  const first = steady[0];
  if (first.tick > 0) {
    // Before the first sync point the recording follows the tab's tempo map, ending on it.
    const leadIn = tickToMs(ref.tempoMap, first.tick);
    out.push({ tick: 0, bpm: bpmAt(ref.tempoMap, 0), ms: first.ms - leadIn });
    for (const p of ref.tempoMap.points) {
      if (p.tick > 0 && p.tick < first.tick) {
        out.push({ tick: p.tick, bpm: p.bpm, ms: first.ms - (leadIn - p.ms) });
      }
    }
  }
  for (let i = 0; i < steady.length; i++) {
    const a = steady[i];
    const bpm = i + 1 < steady.length ? bpmBetween(a, steady[i + 1]) : out[out.length - 1].bpm;
    out.push({ tick: a.tick, bpm, ms: a.ms });
  }
  return { ppq, points: out };
}

/**
 * The reference with every ms on the recording's time axis (events, bars, total). Unchanged
 * without usable sync points.
 */
export function warpReference(
  ref: ReferenceTrack,
  points: readonly RecordingSyncPoint[]
): ReferenceTrack {
  const map = recordingTempoMap(ref, points);
  if (!map) {
    return ref;
  }
  const at = (tick: number): number => tickToMs(map, tick);
  return {
    ...ref,
    tempoMap: map,
    events: ref.events.map((e) => {
      const timeMs = at(e.tick);
      return { ...e, timeMs, durationMs: at(e.tick + e.durationTicks) - timeMs };
    }),
    bars: ref.bars.map((b) => ({
      ...b,
      startMs: at(b.startTick),
      endMs: at(b.endTick),
      bpm: bpmAt(map, b.startTick),
    })),
    totalMs: at(ref.totalTicks),
  };
}
