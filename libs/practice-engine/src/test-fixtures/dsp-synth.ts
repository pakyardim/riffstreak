/**
 * Synthetic guitar audio for DSP tests: Karplus-Strong plucked strings (with legato pitch steps,
 * palm-mute damping and finger muting), strummed chords, tanh distortion and noise.
 * Deterministic (seeded PRNG) so tests are reproducible.
 */
import type { AnalyzerEvent, DetectedOnset, LevelFrame } from '../lib/types';

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** mulberry32: small, fast, deterministic PRNG returning [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface LegatoStep {
  /** Time (seconds from the note start) at which the string length changes. */
  atSec: number;
  midi: number;
  /** Length of the delay glide that avoids a click. Default 3 ms. */
  glideMs?: number;
}

export interface PluckOptions {
  midi: number;
  sampleRate: number;
  durationSec: number;
  /** Peak amplitude of the excitation burst. Default 0.5. */
  amplitude?: number;
  /** Time for the fundamental to decay by 60 dB. Default 3 s. */
  decaySec?: number;
  /** 0..1, low = dark/soft excitation, high = bright pick attack. Default 0.7. */
  brightness?: number;
  /** Relative pick position along the string (comb filter on the excitation). Default 0.18. */
  pickPosition?: number;
  /** Hammer-ons / pull-offs / slides without a new excitation. */
  legato?: LegatoStep[];
  /** Finger mute (fast fade-out, ~15 ms) starting at this time from the note start. */
  muteAtSec?: number;
  seed?: number;
}

/**
 * One Karplus-Strong plucked string (extended with fractional delay and gliding length).
 * The string is simulated at <= 48 kHz and upsampled for higher rates, so the timbre (loop
 * damping) does not depend on the sample rate.
 */
export function pluck(opts: PluckOptions): Float32Array {
  const factor = opts.sampleRate >= 72000 ? Math.round(opts.sampleRate / 48000) : 1;
  if (factor === 1) return pluckAt(opts);
  const base = pluckAt({ ...opts, sampleRate: opts.sampleRate / factor });
  return upsample(base, factor, Math.max(1, Math.round(opts.durationSec * opts.sampleRate)));
}

/** Integer-factor upsampling: zero stuffing + Hann-windowed sinc low-pass (64 taps per phase). */
export function upsample(input: Float32Array, factor: number, outLength: number): Float32Array {
  const out = new Float32Array(outLength);
  const half = 32 * factor;
  const kernel = new Float64Array(2 * half + 1);
  for (let i = -half; i <= half; i++) {
    const x = i / factor;
    const sinc = i === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.5 + 0.5 * Math.cos((Math.PI * i) / (half + 1));
    kernel[i + half] = sinc * w;
  }
  for (let n = 0; n < outLength; n++) {
    let acc = 0;
    // Input sample j sits at output position j * factor.
    const jLo = Math.ceil((n - half) / factor);
    const jHi = Math.floor((n + half) / factor);
    for (let j = Math.max(0, jLo); j <= Math.min(input.length - 1, jHi); j++) {
      acc += input[j] * kernel[n - j * factor + half];
    }
    out[n] = acc;
  }
  return out;
}

function pluckAt(opts: PluckOptions): Float32Array {
  const sr = opts.sampleRate;
  const total = Math.max(1, Math.round(opts.durationSec * sr));
  const out = new Float32Array(total);
  const amplitude = opts.amplitude ?? 0.5;
  const decaySec = opts.decaySec ?? 3;
  const brightness = Math.min(1, Math.max(0.01, opts.brightness ?? 0.7));
  const rng = createRng(opts.seed ?? Math.round(opts.midi * 7919));

  const steps = (opts.legato ?? []).slice().sort((a, b) => a.atSec - b.atSec);
  const allMidis = [opts.midi, ...steps.map((s) => s.midi)];
  const lowestHz = Math.min(...allMidis.map(midiToHz));
  const hist = new Float64Array(Math.ceil(sr / lowestHz) + 8);
  const histMask = hist.length;

  const loopDelay = (midi: number): number => sr / midiToHz(midi) - 0.5;
  const loopGain = (midi: number): number => {
    const f0 = midiToHz(midi);
    // Averaging filter already attenuates by cos(pi f0 / sr) per period.
    const g = Math.pow(10, -3 / (f0 * decaySec)) / Math.cos((Math.PI * f0) / sr);
    return Math.min(0.99999, g);
  };

  // Excitation: one period of low-passed noise with a pick-position comb.
  const period = Math.round(sr / midiToHz(opts.midi));
  const excitation = new Float64Array(period);
  let lp = 0;
  const lpCoef = 1 - brightness * 0.95;
  for (let i = 0; i < period; i++) {
    const white = rng() * 2 - 1;
    lp = lp * lpCoef + white * (1 - lpCoef);
    excitation[i] = lp;
  }
  const combDelay = Math.max(1, Math.round((opts.pickPosition ?? 0.18) * period));
  const shaped = new Float64Array(period);
  for (let i = 0; i < period; i++) {
    shaped[i] = excitation[i] - (i >= combDelay ? excitation[i - combDelay] : 0);
  }
  let mean = 0;
  for (let i = 0; i < period; i++) mean += shaped[i];
  mean /= period;
  let peak = 1e-9;
  for (let i = 0; i < period; i++) {
    shaped[i] -= mean;
    peak = Math.max(peak, Math.abs(shaped[i]));
  }
  for (let i = 0; i < period; i++) shaped[i] *= amplitude / peak;

  let delay = loopDelay(opts.midi);
  let gain = loopGain(opts.midi);
  let stepIndex = 0;
  let glideFrom = delay;
  let glideTo = delay;
  let glideStart = -1;
  let glideLen = 1;
  let gainTo = gain;
  let prevDelayed = 0;
  const muteStart = opts.muteAtSec !== undefined ? Math.round(opts.muteAtSec * sr) : -1;
  const muteTau = 0.015 * sr;

  for (let n = 0; n < total; n++) {
    if (stepIndex < steps.length && n >= Math.round(steps[stepIndex].atSec * sr)) {
      const step = steps[stepIndex];
      glideFrom = delay;
      glideTo = loopDelay(step.midi);
      gainTo = loopGain(step.midi);
      glideStart = n;
      glideLen = Math.max(1, Math.round(((step.glideMs ?? 3) / 1000) * sr));
      stepIndex++;
    }
    if (glideStart >= 0) {
      const p = (n - glideStart) / glideLen;
      if (p >= 1) {
        delay = glideTo;
        gain = gainTo;
        glideStart = -1;
      } else {
        // Smoothstep glide of the read position.
        const s = p * p * (3 - 2 * p);
        delay = glideFrom + (glideTo - glideFrom) * s;
      }
    }
    const di = Math.floor(delay);
    const df = delay - di;
    const a = hist[(((n - di) % histMask) + histMask) % histMask];
    const b = hist[(((n - di - 1) % histMask) + histMask) % histMask];
    const delayed = n - di >= 0 ? a * (1 - df) + b * df : 0;
    const input = n < period ? shaped[n] : 0;
    let y = input + gain * 0.5 * (delayed + prevDelayed);
    prevDelayed = delayed;
    if (muteStart >= 0 && n >= muteStart) {
      y *= Math.exp(-(n - muteStart) / muteTau);
      if (n - muteStart > 12 * muteTau) y = 0;
    }
    hist[n % histMask] = y;
    out[n] = y;
  }
  return out;
}

/** Adds `src * gain` into `target` starting at sample `offset` (clipped to the target). */
export function mixInto(target: Float32Array, src: Float32Array, offset: number, gain = 1): void {
  const start = Math.max(0, offset);
  const end = Math.min(target.length, offset + src.length);
  for (let i = start; i < end; i++) target[i] += src[i - offset] * gain;
}

export interface NoteSpec {
  midi: number;
  startSec: number;
  /** Ring time before a finger mute. Omit to let the note ring to the end. */
  durationSec?: number;
  amplitude?: number;
  decaySec?: number;
  brightness?: number;
  legato?: LegatoStep[];
  seed?: number;
}

/** Renders a list of notes (each its own string voice) into one buffer. */
export function renderNotes(notes: NoteSpec[], totalSec: number, sampleRate: number): Float32Array {
  const out = new Float32Array(Math.round(totalSec * sampleRate));
  notes.forEach((note, i) => {
    const offset = Math.round(note.startSec * sampleRate);
    const remaining = totalSec - note.startSec;
    if (remaining <= 0) return;
    const voice = pluck({
      midi: note.midi,
      sampleRate,
      durationSec: remaining,
      amplitude: note.amplitude,
      decaySec: note.decaySec,
      brightness: note.brightness,
      legato: note.legato,
      muteAtSec: note.durationSec,
      seed: note.seed ?? 1000 + i * 31 + note.midi,
    });
    mixInto(out, voice, offset);
  });
  return out;
}

export interface PickedNote {
  midi: number;
  /** String the note is played on: a new pick on a string stops the note it was ringing. */
  string: number;
  startSec: number;
  amplitude?: number;
  brightness?: number;
  seed?: number;
}

/**
 * Picked notes on guitar strings: every note rings until the next pick on its own string (which
 * cuts it, like the pick / fretting hand does), while notes on other strings keep ringing.
 */
export function renderPicking(
  notes: PickedNote[],
  totalSec: number,
  sampleRate: number
): Float32Array {
  const specs: NoteSpec[] = notes.map((n, i) => {
    let next = Infinity;
    for (const m of notes) {
      if (m.string === n.string && m.startSec > n.startSec) next = Math.min(next, m.startSec);
    }
    return {
      midi: n.midi,
      startSec: n.startSec,
      durationSec: Number.isFinite(next) ? next - n.startSec : undefined,
      amplitude: n.amplitude,
      brightness: n.brightness,
      seed: n.seed ?? 500 + i * 17 + n.midi,
    };
  });
  return renderNotes(specs, totalSec, sampleRate);
}

export interface StrumOptions {
  midis: number[];
  startSec: number;
  /** Time between the first and the last string. Default 15 ms. */
  spreadMs?: number;
  /** 'down' plays midis in the given order (low to high for a downstroke). */
  direction?: 'down' | 'up';
  amplitude?: number;
  decaySec?: number;
  durationSec?: number;
  seed?: number;
}

/** Strummed chord: one string voice per pitch, evenly spread over `spreadMs`. */
export function strumNotes(opts: StrumOptions): NoteSpec[] {
  const spread = (opts.spreadMs ?? 15) / 1000;
  const order = opts.direction === 'up' ? opts.midis.slice().reverse() : opts.midis.slice();
  const rng = createRng(opts.seed ?? 77);
  return order.map((midi, i) => ({
    midi,
    startSec: opts.startSec + (order.length > 1 ? (spread * i) / (order.length - 1) : 0),
    amplitude: (opts.amplitude ?? 0.3) * (0.8 + 0.4 * rng()),
    decaySec: opts.decaySec,
    durationSec: opts.durationSec,
    seed: (opts.seed ?? 77) * 13 + i,
  }));
}

/** Soft clipping like a high-gain amp: tanh(drive * x) / tanh(drive) * outLevel. */
export function distort(signal: Float32Array, drive = 8, outLevel = 0.6): Float32Array {
  const out = new Float32Array(signal.length);
  const norm = outLevel / Math.tanh(drive);
  for (let i = 0; i < signal.length; i++) out[i] = Math.tanh(drive * signal[i]) * norm;
  return out;
}

export function dbToAmp(db: number): number {
  return Math.pow(10, db / 20);
}

/** Adds white noise with the given RMS level (dBFS) in place and returns the signal. */
export function addNoise(signal: Float32Array, rmsDb: number, seed = 4242): Float32Array {
  const rng = createRng(seed);
  // Uniform noise in [-a, a] has RMS a / sqrt(3).
  const a = dbToAmp(rmsDb) * Math.sqrt(3);
  for (let i = 0; i < signal.length; i++) signal[i] += (rng() * 2 - 1) * a;
  return signal;
}

/** Short noise bursts (pick scrapes / string noise) at the given RMS level. */
export function addNoiseBursts(
  signal: Float32Array,
  sampleRate: number,
  burstTimesSec: number[],
  burstMs: number,
  rmsDb: number,
  seed = 99
): Float32Array {
  const rng = createRng(seed);
  const a = dbToAmp(rmsDb) * Math.sqrt(3);
  const len = Math.round((burstMs / 1000) * sampleRate);
  for (const t of burstTimesSec) {
    const start = Math.round(t * sampleRate);
    for (let i = 0; i < len && start + i < signal.length; i++) {
      const env = Math.sin((Math.PI * i) / len);
      signal[start + i] += (rng() * 2 - 1) * a * env;
    }
  }
  return signal;
}

export function silence(seconds: number, sampleRate: number): Float32Array {
  return new Float32Array(Math.round(seconds * sampleRate));
}

export interface StreamTarget {
  push(samples: Float32Array, startFrame: number): AnalyzerEvent[];
}

/** Feeds `signal` to the analyzer in blocks (copying each block like a worklet would). */
export function pushInBlocks(
  target: StreamTarget,
  signal: Float32Array,
  blockSize: number,
  startFrame = 0
): AnalyzerEvent[] {
  const events: AnalyzerEvent[] = [];
  for (let i = 0; i < signal.length; i += blockSize) {
    const block = signal.slice(i, Math.min(signal.length, i + blockSize));
    const out = target.push(block, startFrame + i);
    for (const e of out) events.push(e);
  }
  return events;
}

export function onsetsOf(events: AnalyzerEvent[]): DetectedOnset[] {
  const out: DetectedOnset[] = [];
  for (const e of events) if (e.type === 'onset') out.push(e.onset);
  return out;
}

export function levelsOf(events: AnalyzerEvent[]): LevelFrame[] {
  const out: LevelFrame[] = [];
  for (const e of events) if (e.type === 'level') out.push(e.level);
  return out;
}
