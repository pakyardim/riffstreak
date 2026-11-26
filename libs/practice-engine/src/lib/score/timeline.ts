/**
 * Internal helpers shared by reference.ts and summary.ts: headless MIDI generation to obtain
 * alphaTab's own playback timeline (repeats unrolled, tempo changes), and tempo-map math.
 *
 * Not re-exported from the package index; `tickToMs` / `msToTick` are re-exported via reference.ts.
 */
import * as alphaTab from '@coderline/alphatab';

import { PPQ, type TempoMap, type TempoPoint } from '../types';

export interface PlaybackTimeline {
  tickLookup: alphaTab.midi.MidiTickLookup;
  /** Master bar lookups in playback order (repeats unrolled). */
  masterBars: alphaTab.midi.MasterBarTickLookup[];
  tempoMap: TempoMap;
  /** End tick of the last played master bar. */
  totalTicks: number;
}

const DEFAULT_BPM = 120;

/**
 * Runs alphaTab's MidiFileGenerator without a synthesizer and returns its tick lookup, so every
 * timing derived from it matches what alphaTab's player does (repeats, alternate endings,
 * jumps, tempo automations, triplet feel).
 */
export function generatePlaybackTimeline(
  score: alphaTab.model.Score,
  settings: alphaTab.Settings = new alphaTab.Settings()
): PlaybackTimeline {
  const midiFile = new alphaTab.midi.MidiFile();
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midiFile);
  const generator = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
  generator.generate();
  const tickLookup = generator.tickLookup;
  const masterBars = tickLookup.masterBars;
  const tempoMap = buildTempoMap(masterBars, score.tempo);
  const totalTicks = masterBars.length > 0 ? masterBars[masterBars.length - 1].end : 0;
  return { tickLookup, masterBars, tempoMap, totalTicks };
}

function sanitizeBpm(bpm: number): number {
  return Number.isFinite(bpm) && bpm > 0 ? bpm : DEFAULT_BPM;
}

/** Builds a TempoMap from the tempo changes alphaTab recorded per played master bar. */
export function buildTempoMap(
  masterBars: readonly alphaTab.midi.MasterBarTickLookup[],
  initialBpm: number
): TempoMap {
  const raw: Array<{ tick: number; bpm: number }> = [];
  for (const mb of masterBars) {
    for (const change of mb.tempoChanges) {
      const bpm = sanitizeBpm(change.tempo);
      const last = raw[raw.length - 1];
      if (last && Math.abs(last.tick - change.tick) < 1e-6) {
        last.bpm = bpm;
      } else {
        raw.push({ tick: change.tick, bpm });
      }
    }
  }
  if (raw.length === 0 || raw[0].tick > 0) {
    raw.unshift({ tick: 0, bpm: sanitizeBpm(initialBpm) });
  }
  const points: TempoPoint[] = [];
  for (const r of raw) {
    const last = points[points.length - 1];
    if (last?.bpm === r.bpm) continue;
    const ms = last ? last.ms + ((r.tick - last.tick) * 60000) / (last.bpm * PPQ) : 0;
    points.push({ tick: r.tick, bpm: r.bpm, ms });
  }
  return { ppq: PPQ, points };
}

/** Index of the last point with `key(point) <= value`, or 0 when `value` precedes all points. */
function findSegment(points: readonly TempoPoint[], value: number, key: 'tick' | 'ms'): number {
  let lo = 0;
  let hi = points.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][key] <= value) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Converts a playback tick to song ms (speed 1). Ticks before the first point extrapolate. */
export function tickToMs(map: TempoMap, tick: number): number {
  const ppq = map.ppq > 0 ? map.ppq : PPQ;
  if (map.points.length === 0) {
    return (tick * 60000) / (DEFAULT_BPM * ppq);
  }
  const p = map.points[findSegment(map.points, tick, 'tick')];
  return p.ms + ((tick - p.tick) * 60000) / (p.bpm * ppq);
}

/** Converts song ms (speed 1) to a playback tick (fractional). Inverse of `tickToMs`. */
export function msToTick(map: TempoMap, ms: number): number {
  const ppq = map.ppq > 0 ? map.ppq : PPQ;
  if (map.points.length === 0) {
    return (ms * DEFAULT_BPM * ppq) / 60000;
  }
  const p = map.points[findSegment(map.points, ms, 'ms')];
  return p.tick + ((ms - p.ms) * p.bpm * ppq) / 60000;
}

/** Tempo (bpm) in effect at `tick`. */
export function bpmAt(map: TempoMap, tick: number): number {
  if (map.points.length === 0) return DEFAULT_BPM;
  return map.points[findSegment(map.points, tick, 'tick')].bpm;
}
