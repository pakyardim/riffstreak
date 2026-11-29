import type { NoteResult } from '@riffstreak/practice-engine';

/** How one time through a looped section went. */
export interface PassStat {
  /** 0-based loop pass (shown 1-based). */
  pass: number;
  notes: number;
  hits: number;
  partialChords: number;
  missed: number;
  /** (hits + 0.5 * partial) / notes * 100, like the report headline. */
  accuracyPct: number;
  /** Average |timing offset| of the played notes, null when none were played. */
  meanAbsOffsetMs: number | null;
  /** false: the take was stopped part-way through this pass (fewer notes than a full pass). */
  complete: boolean;
}

export interface PassSummary {
  passes: PassStat[];
  /** Best complete pass (highest accuracy, earliest on a tie); null without a complete pass. */
  best: PassStat | null;
}

/** A pass with fewer than this share of a full pass's notes was cut short. */
const COMPLETE_SHARE = 0.9;

/** beatId -> result of one loop pass (a repeated beat inside the pass: the later result wins). */
export function resultsForPass(
  results: readonly NoteResult[],
  pass: number
): Map<number, NoteResult> {
  const map = new Map<number, NoteResult>();
  for (const r of results) {
    if (r.pass === pass) {
      map.set(r.beatId, r);
    }
  }
  return map;
}

export function summarizePasses(results: readonly NoteResult[]): PassSummary {
  const byPass = new Map<number, NoteResult[]>();
  for (const r of results) {
    const list = byPass.get(r.pass);
    if (list) {
      list.push(r);
    } else {
      byPass.set(r.pass, [r]);
    }
  }
  const fullSize = Math.max(0, ...[...byPass.values()].map((l) => l.length));
  const passes = [...byPass.entries()]
    .sort(([a], [b]) => a - b)
    .map(([pass, list]): PassStat => {
      const hits = list.filter((r) => r.verdict === 'hit').length;
      const partialChords = list.filter((r) => r.verdict === 'partial-chord').length;
      const missed = list.filter((r) => r.verdict === 'missed').length;
      const offsets = list
        .map((r) => r.timingOffsetMs)
        .filter((o): o is number => o != null && Number.isFinite(o));
      return {
        pass,
        notes: list.length,
        hits,
        partialChords,
        missed,
        accuracyPct: list.length > 0 ? ((hits + 0.5 * partialChords) / list.length) * 100 : 0,
        meanAbsOffsetMs:
          offsets.length > 0
            ? offsets.reduce((sum, o) => sum + Math.abs(o), 0) / offsets.length
            : null,
        complete: list.length >= fullSize * COMPLETE_SHARE,
      };
    });
  let best: PassStat | null = null;
  for (const p of passes) {
    if (p.complete && (!best || p.accuracyPct > best.accuracyPct)) {
      best = p;
    }
  }
  return { passes, best };
}
