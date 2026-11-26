import type { AnalyzerOptions, DetectedOnset, LevelFrame } from '@riffstreak/practice-engine';

/**
 * Contract for the shared audio input layer (implemented in audio-input-context.tsx and
 * use-onset-stream.ts). Both the practice-time tracker and the song player use ONE input
 * stream / AudioContext through this layer.
 */

/** Microphone = room sound (YAMNet decides if it's guitar). Interface = direct guitar signal (DI). */
export type InputSourceKind = 'microphone' | 'interface';

/** Which channel of the device carries the guitar. Audio interfaces often put input 1 on the left. */
export type InputChannel = 'mix' | 'left' | 'right';

export type AudioInputStatus = 'idle' | 'starting' | 'running' | 'error';

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

export interface AudioInputSettings {
  /** '' = system default input. */
  deviceId: string;
  channel: InputChannel;
  sourceKind: InputSourceKind;
  /** Input gain applied before analysis (linear, 0.25..8). Default 1. */
  gain: number;
  /** Round-trip latency compensation in ms, from the calibration screen. Default 0. */
  latencyOffsetMs: number;
}

export const DEFAULT_AUDIO_INPUT_SETTINGS: AudioInputSettings = {
  deviceId: '',
  channel: 'mix',
  sourceKind: 'microphone',
  gain: 1,
  latencyOffsetMs: 0,
};

/** localStorage key for AudioInputSettings (wrap access in try/catch). */
export const AUDIO_SETTINGS_STORAGE_KEY = 'riffstreak.audioInput.v1';

/**
 * Receives mono Float32 blocks (gain + channel selection already applied).
 * `startFrame` = AudioContext frame index of block[0]; `sampleRate` of the AudioContext.
 * The block buffer may be reused after the callback returns — copy if you keep it.
 */
export type AudioBlockListener = (
  block: Float32Array,
  startFrame: number,
  sampleRate: number
) => void;

export interface AudioInputContextValue {
  status: AudioInputStatus;
  error: string | null;
  devices: AudioInputDevice[];
  settings: AudioInputSettings;
  updateSettings(patch: Partial<AudioInputSettings>): void;
  /** Re-enumerate devices (labels appear after permission is granted). */
  refreshDevices(): Promise<void>;
  /** Starts (or restarts after a device change) the shared input. Idempotent. */
  start(): Promise<void>;
  stop(): void;
  audioContext: AudioContext | null;
  /** Raw stream from getUserMedia (for visualisers). */
  mediaStream: MediaStream | null;
  sampleRate: number | null;
  /** Throttled (~10 Hz) input level in dBFS, -100 when silent/stopped. */
  levelDb: number;
  /** Subscribe to processed input blocks. Returns an unsubscribe function. */
  subscribe(listener: AudioBlockListener): () => void;
  /** Current input-clock time in seconds (audioContext.currentTime), 0 if not running. */
  now(): number;
}

export interface UseOnsetStreamOptions {
  /** When false the worker is idle and no callbacks fire. */
  enabled: boolean;
  analyzer?: Partial<Omit<AnalyzerOptions, 'sampleRate'>>;
  onOnset?: (onset: DetectedOnset) => void;
  onLevel?: (level: LevelFrame) => void;
}

export interface UseOnsetStreamResult {
  /** Worker ready and receiving audio. */
  active: boolean;
  error: string | null;
  /** Clears analyzer state (call at session start). */
  reset(): void;
}
