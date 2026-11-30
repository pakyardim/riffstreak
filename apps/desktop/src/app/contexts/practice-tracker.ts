/**
 * Pure timing rules of the practice-time tracker (kept out of the React provider so they can be
 * tested). All times are wall-clock milliseconds (Date.now()).
 */
import { detectPitchMpm } from '@riffstreak/practice-engine';

/** Microphone mode: an analysis window louder than this is sent to YAMNet. */
export const MIC_ACTIVITY_THRESHOLD_DB = -50;
/** Interface (DI) mode: an analysis window louder than this counts as playing. */
export const INTERFACE_GATE_DB = -45;
/** YAMNet confidence needed to accept "guitar". */
export const GUITAR_CONFIDENCE_THRESHOLD = 0.5;
/** No loud audio for this long ends (saves) the session. */
export const SILENCE_TIMEOUT_MS = 15_000;
/** Pauses up to this long after the last detection still count as practice time. */
export const PLAYING_COOLDOWN_MS = 15_000;
/** Analysis window length used for both modes (YAMNet expects ~0.5 s at 44.1 kHz). */
export const ANALYSIS_WINDOW_SEC = 0.5;
export const YAMNET_SAMPLE_RATE = 44_100;
export const YAMNET_WINDOW_SAMPLES = Math.round(YAMNET_SAMPLE_RATE * ANALYSIS_WINDOW_SEC);
/** "Playing right now" indicator: a detection within this window. */
export const PLAYING_INDICATOR_MS = 2_500;

/**
 * Local data mode has no YAMNet service. There a microphone window counts as guitar when at least
 * this share of its frames carries a clear, stable pitch in the guitar range: a fan, hum or room
 * noise has no clear pitch. (Singing or speech can still pass; YAMNet is the stricter check.)
 */
export const LOCAL_GUITAR_PITCHED_SHARE = 0.5;
export const LOCAL_GUITAR_MIN_HZ = 75;
export const LOCAL_GUITAR_MAX_HZ = 1400;
export const LOCAL_GUITAR_CLARITY = 0.85;
const LOCAL_GUITAR_FRAME = 2048;

export function looksLikeGuitar(window: Float32Array, sampleRate: number): boolean {
  const frames = Math.floor(window.length / LOCAL_GUITAR_FRAME);
  if (frames === 0) {
    return false;
  }
  let pitched = 0;
  for (let i = 0; i < frames; i++) {
    const frame = window.subarray(i * LOCAL_GUITAR_FRAME, (i + 1) * LOCAL_GUITAR_FRAME);
    const estimate = detectPitchMpm(frame, sampleRate, {
      minHz: LOCAL_GUITAR_MIN_HZ,
      maxHz: LOCAL_GUITAR_MAX_HZ,
      clarityThreshold: LOCAL_GUITAR_CLARITY,
    });
    if (estimate) {
      pitched++;
    }
  }
  return pitched / frames >= LOCAL_GUITAR_PITCHED_SHARE;
}

/**
 * Practice time to add for the interval (lastTickMs, nowMs]: the part of it that lies before
 * `lastPlayingMs + cooldownMs`. Using real elapsed time keeps the count right when timers are
 * throttled (background window).
 */
export function countPracticeMs(
  lastTickMs: number,
  nowMs: number,
  lastPlayingMs: number,
  cooldownMs: number = PLAYING_COOLDOWN_MS
): number {
  if (lastPlayingMs <= 0 || nowMs <= lastTickMs) {
    return 0;
  }
  const countUntil = Math.min(nowMs, lastPlayingMs + cooldownMs);
  return Math.max(0, countUntil - lastTickMs);
}

/**
 * The trailing pause counted after the last detection (it was counted "in case playing resumes").
 */
export function trailingGraceMs(
  nowMs: number,
  lastPlayingMs: number,
  cooldownMs: number = PLAYING_COOLDOWN_MS
): number {
  if (lastPlayingMs <= 0) {
    return 0;
  }
  return Math.min(cooldownMs, Math.max(0, nowMs - lastPlayingMs));
}

/** Duration to save when a session ends: the counted total minus the trailing grace period. */
export function finalSessionDurationMs(
  totalMs: number,
  nowMs: number,
  lastPlayingMs: number,
  cooldownMs: number = PLAYING_COOLDOWN_MS
): number {
  return Math.max(0, totalMs - trailingGraceMs(nowMs, lastPlayingMs, cooldownMs));
}

export function shouldEndSession(
  nowMs: number,
  lastActiveAudioMs: number,
  totalMs: number,
  silenceTimeoutMs: number = SILENCE_TIMEOUT_MS
): boolean {
  return totalMs > 0 && nowMs - lastActiveAudioMs > silenceTimeoutMs;
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const ss = seconds.toString().padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${ss}`;
  }
  return `${minutes}:${ss}`;
}

export function createSessionId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return random.padEnd(8, '0');
}

export function localDayKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}
