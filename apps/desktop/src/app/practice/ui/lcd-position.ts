import type * as alphaTab from '@coderline/alphatab';

/** The parts of alphaTab's model the LCD reads (structural, so tests can pass plain objects). */
export interface ScoreLike {
  tempo: number;
  masterBars: ReadonlyArray<Pick<alphaTab.model.MasterBar, 'tempoAutomations'>>;
}

export interface BeatLike {
  playbackStart: number;
  voice?: {
    bar?: {
      masterBar?: Pick<
        alphaTab.model.MasterBar,
        'index' | 'timeSignatureNumerator' | 'timeSignatureDenominator'
      > | null;
    } | null;
  } | null;
}

/** alphaTab's MIDI resolution: ticks per quarter note. */
const TICKS_PER_QUARTER = 960;

export interface Position {
  /** 0-based master bar index. */
  barIndex: number;
  /** 1-based beat in the bar (time signature denominator units). */
  beat: number;
  /** 0..1 position inside the bar (for tempo changes within a bar). */
  ratio: number;
}

/** Tempo at the start of every master bar, following the score's tempo automations. */
export function tempoAtBarStarts(score: ScoreLike): number[] {
  const out: number[] = [];
  let tempo = score.tempo;
  for (const mb of score.masterBars) {
    out.push(tempo);
    const autos = mb.tempoAutomations ?? [];
    if (autos.length > 0) {
      tempo = autos[autos.length - 1].value;
    }
  }
  return out;
}

export function tempoAt(score: ScoreLike, starts: number[], pos: Position | null): number {
  if (!pos) {
    return score.tempo;
  }
  let tempo = starts[pos.barIndex] ?? score.tempo;
  const autos = score.masterBars[pos.barIndex]?.tempoAutomations ?? [];
  for (const a of autos) {
    if (a.ratioPosition <= pos.ratio + 1e-6) {
      tempo = a.value;
    }
  }
  return tempo;
}

export function positionOf(beat: BeatLike): Position | null {
  const mb = beat.voice?.bar?.masterBar;
  if (!mb) {
    return null;
  }
  const den = mb.timeSignatureDenominator || 4;
  const num = mb.timeSignatureNumerator || 4;
  const unit = (TICKS_PER_QUARTER * 4) / den;
  const barTicks = unit * num;
  const start = Math.max(0, beat.playbackStart);
  return {
    barIndex: mb.index,
    beat: Math.min(num, Math.floor(start / unit) + 1),
    ratio: barTicks > 0 ? Math.min(1, start / barTicks) : 0,
  };
}

/** Same bar and beat (the LCD only shows those, so other changes need no re-render). */
export function samePosition(a: Position | null, b: Position | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.barIndex === b.barIndex && a.beat === b.beat;
}
