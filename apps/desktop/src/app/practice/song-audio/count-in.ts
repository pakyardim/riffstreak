import { tickToMs, type ReferenceTrack } from '@riffstreak/practice-engine';

/**
 * Count-in clicks before a take that plays the song's recording: alphaTab's backing-track player
 * has no count-in (its audio starts at once), so the page clicks one bar itself, at the tempo the
 * recording has where the take starts, and starts the player on the next downbeat.
 */

export interface CountInPlan {
  clicks: number;
  /** Time between clicks at the take's speed. */
  beatMs: number;
}

/** One bar of clicks at the start bar's beat (its time signature's denominator). */
export function countInPlan(
  ref: Pick<ReferenceTrack, 'bars' | 'tempoMap'>,
  startTick: number,
  speed: number
): CountInPlan | null {
  const bar =
    ref.bars.find((b) => startTick >= b.startTick && startTick < b.endTick) ?? ref.bars[0];
  if (!bar) {
    return null;
  }
  const numerator = Math.max(1, bar.timeSignature[0] || 4);
  const denominator = Math.max(1, bar.timeSignature[1] || 4);
  const beatTicks = (ref.tempoMap.ppq * 4) / denominator;
  // The bar's own length in the recording (bars before a tempo change keep their tempo).
  const barMs = tickToMs(ref.tempoMap, bar.endTick) - tickToMs(ref.tempoMap, bar.startTick);
  const barBeats = (bar.endTick - bar.startTick) / beatTicks;
  const beatMs = barBeats > 0 ? barMs / barBeats : 500;
  if (!(beatMs > 0) || !Number.isFinite(beatMs)) {
    return null;
  }
  return { clicks: numerator, beatMs: beatMs / Math.max(0.1, speed) };
}

/**
 * WebKit's audio element sounds ~0.32 s after play() (measured on an M4 Pro, macOS 26: 0.29 to
 * 0.34 s from a seek, at any rate): the player starts this early so the song comes in on the beat
 * after the clicks.
 */
export const AUDIO_START_LEAD_MS = 320;

/**
 * Follows the recording's positions closely (see `UsePracticeSessionOptions.clockOptions`): its
 * audio element holds the position while it starts or after a seek, then reports it steadily.
 */
export const RECORDING_CLOCK_OPTIONS = { maxSoftResidualMs: 25, smoothing: 0.3 } as const;

/**
 * The recording's audio element after a play or a seek: it sounds `AUDIO_START_LEAD_MS` later,
 * and its position is extrapolated, then held, until ~0.8 s after (see RealtimePipeline).
 */
export const RECORDING_AUDIO_START = {
  latencySec: AUDIO_START_LEAD_MS / 1000,
  holdSec: 1,
} as const;

const CLICK_GAIN = 0.5;
const ACCENT_HZ = 1760;
const BEAT_HZ = 1320;

let shared: AudioContext | null = null;

function context(): AudioContext {
  if (!shared || shared.state === 'closed') {
    shared = new AudioContext();
  }
  return shared;
}

function click(ctx: AudioContext, at: number, accent: boolean): AudioScheduledSourceNode {
  const osc = ctx.createOscillator();
  osc.frequency.value = accent ? ACCENT_HZ : BEAT_HZ;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(CLICK_GAIN, at + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.06);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + 0.07);
  return osc;
}

/**
 * Clicks `plan` and resolves `leadMs` before the song should start (one beat after the last
 * click). Resolves to false when `signal` aborts it first (the clicks still scheduled are dropped).
 */
export async function playCountIn(
  plan: CountInPlan,
  signal: AbortSignal,
  leadMs = AUDIO_START_LEAD_MS
): Promise<boolean> {
  const ctx = context();
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  if (signal.aborted) {
    return false;
  }
  const beat = plan.beatMs / 1000;
  const first = ctx.currentTime + 0.05;
  const sources: AudioScheduledSourceNode[] = [];
  for (let i = 0; i < plan.clicks; i++) {
    sources.push(click(ctx, first + i * beat, i === 0));
  }
  const startAt = first + plan.clicks * beat;
  return new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve(true);
      },
      Math.max(0, (startAt - ctx.currentTime) * 1000 - leadMs)
    );
    function onAbort(): void {
      window.clearTimeout(timer);
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          // Already stopped.
        }
      }
      resolve(false);
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
