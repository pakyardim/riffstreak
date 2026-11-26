import {
  type AudioInputDevice,
  type AudioInputSettings,
  DEFAULT_AUDIO_INPUT_SETTINGS,
  type InputChannel,
  type InputSourceKind,
} from './audio-types';

/** dBFS value used for silence / no signal. */
export const SILENT_DB = -100;

export const MIN_INPUT_GAIN = 0.25;
export const MAX_INPUT_GAIN = 8;

/** Range offered by the latency slider (ms). */
export const LATENCY_SLIDER_MIN_MS = -150;
export const LATENCY_SLIDER_MAX_MS = 300;
/** Hard limits for a stored latency offset (typed values beyond the slider are allowed). */
export const LATENCY_MIN_MS = -500;
export const LATENCY_MAX_MS = 1000;

const CHANNELS: readonly InputChannel[] = ['mix', 'left', 'right'];
const SOURCE_KINDS: readonly InputSourceKind[] = ['microphone', 'interface'];

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Coerces anything (e.g. parsed localStorage JSON) into valid settings, field by field. */
export function sanitizeAudioSettings(raw: unknown): AudioInputSettings {
  const base = DEFAULT_AUDIO_INPUT_SETTINGS;
  if (!isRecord(raw)) {
    return { ...base };
  }
  const deviceId = typeof raw['deviceId'] === 'string' ? raw['deviceId'] : base.deviceId;
  const channel = CHANNELS.includes(raw['channel'] as InputChannel)
    ? (raw['channel'] as InputChannel)
    : base.channel;
  const sourceKind = SOURCE_KINDS.includes(raw['sourceKind'] as InputSourceKind)
    ? (raw['sourceKind'] as InputSourceKind)
    : base.sourceKind;
  const gainRaw = raw['gain'];
  const gain =
    typeof gainRaw === 'number' && Number.isFinite(gainRaw) && gainRaw > 0
      ? clamp(gainRaw, MIN_INPUT_GAIN, MAX_INPUT_GAIN)
      : base.gain;
  const latencyRaw = raw['latencyOffsetMs'];
  const latencyOffsetMs =
    typeof latencyRaw === 'number' && Number.isFinite(latencyRaw)
      ? clamp(Math.round(latencyRaw), LATENCY_MIN_MS, LATENCY_MAX_MS)
      : base.latencyOffsetMs;
  return { deviceId, channel, sourceKind, gain, latencyOffsetMs };
}

export function settingsEqual(a: AudioInputSettings, b: AudioInputSettings): boolean {
  return (
    a.deviceId === b.deviceId &&
    a.channel === b.channel &&
    a.sourceKind === b.sourceKind &&
    a.gain === b.gain &&
    a.latencyOffsetMs === b.latencyOffsetMs
  );
}

type ReadableStorage = Pick<Storage, 'getItem'>;
type WritableStorage = Pick<Storage, 'setItem'>;

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadAudioSettings(
  key: string,
  storage: ReadableStorage | null = defaultStorage()
): AudioInputSettings {
  if (!storage) {
    return { ...DEFAULT_AUDIO_INPUT_SETTINGS };
  }
  try {
    const raw = storage.getItem(key);
    return sanitizeAudioSettings(raw ? (JSON.parse(raw) as unknown) : null);
  } catch {
    return { ...DEFAULT_AUDIO_INPUT_SETTINGS };
  }
}

export function saveAudioSettings(
  key: string,
  settings: AudioInputSettings,
  storage: WritableStorage | null = defaultStorage()
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(key, JSON.stringify(settings));
  } catch {
    // Storage full / blocked: settings still apply for this session.
  }
}

/** Linear amplitude (0..1+) to dBFS, floored at SILENT_DB. */
export function amplitudeToDb(amplitude: number): number {
  if (!(amplitude > 0)) {
    return SILENT_DB;
  }
  return Math.max(SILENT_DB, 20 * Math.log10(amplitude));
}

/** Mean square to dBFS (RMS level), floored at SILENT_DB. */
export function meanSquareToDb(meanSquare: number): number {
  if (!(meanSquare > 0)) {
    return SILENT_DB;
  }
  return Math.max(SILENT_DB, 10 * Math.log10(meanSquare));
}

export interface BlockMeasure {
  sumSquares: number;
  peak: number;
}

export function measureBlock(block: Float32Array): BlockMeasure {
  let sumSquares = 0;
  let peak = 0;
  for (let i = 0; i < block.length; i++) {
    const s = block[i];
    sumSquares += s * s;
    const a = s < 0 ? -s : s;
    if (a > peak) {
      peak = a;
    }
  }
  return { sumSquares, peak };
}

export function gainToDb(gain: number): number {
  return 20 * Math.log10(gain);
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export type InputLevelHint = 'too-quiet' | 'good' | 'clipping';

/** Peak level (dBFS) at/above which we call the input clipped. */
export const CLIP_THRESHOLD_DB = -1;
/** Peak level (dBFS) below which a played note is considered too quiet. */
export const QUIET_THRESHOLD_DB = -36;

/** Classifies a recent peak-hold level for the settings page hint. */
export function classifyInputLevel(peakHoldDb: number): InputLevelHint {
  if (peakHoldDb >= CLIP_THRESHOLD_DB) {
    return 'clipping';
  }
  if (peakHoldDb < QUIET_THRESHOLD_DB) {
    return 'too-quiet';
  }
  return 'good';
}

/**
 * Streaming linear-interpolation resampler (good enough for feeding a classifier;
 * not for listening). Keeps the fractional read position and the last input sample
 * between calls so consecutive blocks join seamlessly.
 */
export class LinearResampler {
  private readonly step: number;
  /** Read position relative to the start of the next input block (may be negative: -1..0). */
  private position = 0;
  private previous = 0;
  private hasPrevious = false;

  constructor(
    readonly inputRate: number,
    readonly outputRate: number
  ) {
    if (!(inputRate > 0) || !(outputRate > 0)) {
      throw new Error('Sample rates must be positive');
    }
    this.step = inputRate / outputRate;
  }

  get isPassthrough(): boolean {
    return this.inputRate === this.outputRate;
  }

  process(input: Float32Array): Float32Array {
    if (this.isPassthrough) {
      return input.slice();
    }
    if (input.length === 0) {
      return new Float32Array(0);
    }
    // Virtual signal: index -1 is the previous block's last sample, 0..n-1 the new block.
    const n = input.length;
    let pos = this.hasPrevious ? this.position : Math.max(0, this.position);
    const capacity = Math.ceil((n - pos) / this.step) + 1;
    const out = new Float32Array(Math.max(0, capacity));
    let count = 0;
    while (pos <= n - 1) {
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const a = i0 < 0 ? this.previous : input[i0];
      const b = i0 + 1 < n ? input[i0 + 1] : input[n - 1];
      out[count++] = a + (b - a) * frac;
      pos += this.step;
    }
    this.previous = input[n - 1];
    this.hasPrevious = true;
    // Continue relative to the next block, whose index 0 follows index n-1 of this one.
    this.position = pos - n;
    return count === out.length ? out : out.subarray(0, count);
  }

  reset(): void {
    this.position = 0;
    this.previous = 0;
    this.hasPrevious = false;
  }
}

/** Fixed-size Float32 accumulator: push arbitrary blocks, get full windows out. */
export class WindowAccumulator {
  private buffer: Float32Array;
  private length = 0;

  constructor(readonly windowSize: number) {
    if (!(windowSize > 0)) {
      throw new Error('windowSize must be positive');
    }
    this.buffer = new Float32Array(windowSize);
  }

  get filled(): number {
    return this.length;
  }

  /** Appends samples and returns every completed window (each a fresh array). */
  push(samples: Float32Array): Float32Array[] {
    const windows: Float32Array[] = [];
    let offset = 0;
    while (offset < samples.length) {
      const take = Math.min(this.windowSize - this.length, samples.length - offset);
      this.buffer.set(samples.subarray(offset, offset + take), this.length);
      this.length += take;
      offset += take;
      if (this.length === this.windowSize) {
        windows.push(this.buffer);
        this.buffer = new Float32Array(this.windowSize);
        this.length = 0;
      }
    }
    return windows;
  }

  reset(): void {
    this.length = 0;
  }
}

/** Chrome adds pseudo devices that duplicate a real one; '' already means "system default". */
const PSEUDO_DEVICE_IDS = new Set(['default', 'communications']);

export function toInputDevices(devices: readonly MediaDeviceInfo[]): AudioInputDevice[] {
  const inputs = devices.filter(
    (d) => d.kind === 'audioinput' && d.deviceId !== '' && !PSEUDO_DEVICE_IDS.has(d.deviceId)
  );
  return inputs.map((d, i) => ({
    deviceId: d.deviceId,
    label: d.label.trim() || `Audio input ${i + 1}`,
  }));
}

export function devicesEqual(
  a: readonly AudioInputDevice[],
  b: readonly AudioInputDevice[]
): boolean {
  return (
    a.length === b.length &&
    a.every((d, i) => d.deviceId === b[i].deviceId && d.label === b[i].label)
  );
}

function errorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err && typeof err.name === 'string') {
    return err.name;
  }
  return '';
}

export function isDeviceUnavailableError(err: unknown): boolean {
  const name = errorName(err);
  return name === 'OverconstrainedError' || name === 'NotFoundError';
}

/** User-readable explanation for getUserMedia / AudioContext failures. */
export function describeAudioError(err: unknown): string {
  switch (errorName(err)) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Microphone access was denied. Allow RiffStreak to use the microphone (macOS: System Settings › Privacy & Security › Microphone) and try again.';
    case 'NotFoundError':
      return 'No audio input device was found. Connect a microphone or audio interface.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The audio input is busy or unavailable. Another app may be using it exclusively.';
    case 'OverconstrainedError':
      return 'The selected input device is not available.';
    default: {
      const message = err instanceof Error ? err.message : String(err);
      return message ? `Could not start audio input: ${message}` : 'Could not start audio input.';
    }
  }
}

export interface InputMeterReading {
  /** RMS level over the last interval (dBFS). */
  rmsDb: number;
  /** Sample peak over the last interval (dBFS). */
  peakDb: number;
  /** Peak hold: holds the highest peak for a moment, then falls slowly. */
  peakHoldDb: number;
  /** A peak reached the clip threshold within the last couple of seconds. */
  clippedRecently: boolean;
  hint: InputLevelHint;
}

export const SILENT_METER_READING: InputMeterReading = {
  rmsDb: SILENT_DB,
  peakDb: SILENT_DB,
  peakHoldDb: SILENT_DB,
  clippedRecently: false,
  hint: 'too-quiet',
};

export interface InputLevelTrackerOptions {
  /** Reading interval in ms of audio. Default 50. */
  intervalMs?: number;
  /** How long a peak is held before it starts falling. Default 1500. */
  holdMs?: number;
  /** Fall rate of the peak hold after the hold time. Default 20 dB/s. */
  decayDbPerSec?: number;
  /** How long a clip keeps the "clipping" hint. Default 2000. */
  clipMemoryMs?: number;
}

/**
 * Turns audio blocks into meter readings (RMS, peak, peak hold, clip memory) on the audio
 * timeline, so readings don't depend on main-thread timing.
 */
export class InputLevelTracker {
  private readonly intervalSec: number;
  private readonly holdSec: number;
  private readonly decayDbPerSec: number;
  private readonly clipMemorySec: number;
  private sumSquares = 0;
  private count = 0;
  private peak = 0;
  private windowStartSec: number | null = null;
  private holdDb = SILENT_DB;
  private holdUntilSec = 0;
  private lastClipSec = Number.NEGATIVE_INFINITY;
  private lastReadingSec: number | null = null;

  constructor(options: InputLevelTrackerOptions = {}) {
    this.intervalSec = (options.intervalMs ?? 50) / 1000;
    this.holdSec = (options.holdMs ?? 1500) / 1000;
    this.decayDbPerSec = options.decayDbPerSec ?? 20;
    this.clipMemorySec = (options.clipMemoryMs ?? 2000) / 1000;
  }

  push(block: Float32Array, startFrame: number, sampleRate: number): InputMeterReading | null {
    const { sumSquares, peak } = measureBlock(block);
    this.sumSquares += sumSquares;
    this.count += block.length;
    if (peak > this.peak) {
      this.peak = peak;
    }
    if (this.windowStartSec === null) {
      this.windowStartSec = startFrame / sampleRate;
    }
    const endSec = (startFrame + block.length) / sampleRate;
    if (endSec - this.windowStartSec < this.intervalSec || this.count === 0) {
      return null;
    }

    const rmsDb = meanSquareToDb(this.sumSquares / this.count);
    const peakDb = amplitudeToDb(this.peak);
    if (peakDb >= this.holdDb) {
      this.holdDb = peakDb;
      this.holdUntilSec = endSec + this.holdSec;
    } else if (endSec > this.holdUntilSec) {
      const elapsed = this.lastReadingSec === null ? 0 : Math.max(0, endSec - this.lastReadingSec);
      this.holdDb = Math.max(peakDb, this.holdDb - this.decayDbPerSec * elapsed);
    }
    if (peakDb >= CLIP_THRESHOLD_DB) {
      this.lastClipSec = endSec;
    }
    const clippedRecently = endSec - this.lastClipSec <= this.clipMemorySec;

    this.sumSquares = 0;
    this.count = 0;
    this.peak = 0;
    this.windowStartSec = null;
    this.lastReadingSec = endSec;

    return {
      rmsDb,
      peakDb,
      peakHoldDb: this.holdDb,
      clippedRecently,
      hint: clippedRecently ? 'clipping' : classifyInputLevel(this.holdDb),
    };
  }

  reset(): void {
    this.sumSquares = 0;
    this.count = 0;
    this.peak = 0;
    this.windowStartSec = null;
    this.holdDb = SILENT_DB;
    this.holdUntilSec = 0;
    this.lastClipSec = Number.NEGATIVE_INFINITY;
    this.lastReadingSec = null;
  }
}
