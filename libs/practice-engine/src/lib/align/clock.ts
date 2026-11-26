/**
 * Maps input-clock seconds (the AudioContext the detections are timestamped with) to song ms.
 *
 * - `anchor()` is a hard reset of the mapping (start, seek, loop wrap, speed change).
 * - `observe()` feeds periodic player position reports: residuals below 2 ms are ignored, residuals
 *   below 120 ms are smoothed in (α ≈ 0.1) so jittery position callbacks do not shake the timeline,
 *   anything larger is treated as a discontinuity and re-anchors.
 *
 * Before the first anchor the mapping is the identity at speed 1 (song ms = input seconds · 1000).
 */
export interface SongClockOptions {
  /** Residuals (song ms) below this are ignored. Default 2. */
  ignoreResidualMs?: number;
  /** Residuals (song ms) up to this are smoothed; beyond it the clock re-anchors. Default 120. */
  maxSoftResidualMs?: number;
  /** Fraction of a soft residual applied per observation. Default 0.1. */
  smoothing?: number;
}

const DEFAULT_IGNORE_RESIDUAL_MS = 2;
const DEFAULT_MAX_SOFT_RESIDUAL_MS = 120;
const DEFAULT_SMOOTHING = 0.1;

export class SongClock {
  private anchorSongMs = 0;
  private anchorInputSec = 0;
  private currentSpeed = 1;
  private anchored = false;
  private readonly ignoreResidualMs: number;
  private readonly maxSoftResidualMs: number;
  private readonly smoothing: number;

  constructor(options: SongClockOptions = {}) {
    this.ignoreResidualMs = Math.max(0, options.ignoreResidualMs ?? DEFAULT_IGNORE_RESIDUAL_MS);
    this.maxSoftResidualMs = Math.max(
      this.ignoreResidualMs,
      options.maxSoftResidualMs ?? DEFAULT_MAX_SOFT_RESIDUAL_MS
    );
    const smoothing = options.smoothing ?? DEFAULT_SMOOTHING;
    this.smoothing = Math.min(1, Math.max(0, smoothing));
  }

  /** Hard anchor: `songMs` is the song position at input time `inputTimeSec`, playing at `speed`. */
  anchor(songMs: number, inputTimeSec: number, speed: number): void {
    if (!Number.isFinite(songMs) || !Number.isFinite(inputTimeSec)) return;
    this.anchorSongMs = songMs;
    this.anchorInputSec = inputTimeSec;
    if (Number.isFinite(speed) && speed > 0) this.currentSpeed = speed;
    this.anchored = true;
  }

  /** Soft correction from a position report. Anchors (at the current speed) if not anchored yet. */
  observe(songMs: number, inputTimeSec: number): void {
    if (!Number.isFinite(songMs) || !Number.isFinite(inputTimeSec)) return;
    if (!this.anchored) {
      this.anchor(songMs, inputTimeSec, this.currentSpeed);
      return;
    }
    const predicted = this.toSongMs(inputTimeSec);
    const residual = songMs - predicted;
    const abs = Math.abs(residual);
    if (abs < this.ignoreResidualMs) return;
    if (abs <= this.maxSoftResidualMs) {
      // Re-base at the observation time so precision does not degrade over long sessions.
      this.anchorSongMs = predicted + this.smoothing * residual;
      this.anchorInputSec = inputTimeSec;
      return;
    }
    this.anchor(songMs, inputTimeSec, this.currentSpeed);
  }

  /** Song ms at input time `inputTimeSec` (= anchorSongMs + (t − anchorT) · 1000 · speed). */
  toSongMs(inputTimeSec: number): number {
    return this.anchorSongMs + (inputTimeSec - this.anchorInputSec) * 1000 * this.currentSpeed;
  }

  /** Input-clock seconds at song position `songMs` (inverse of `toSongMs`). */
  toInputTimeSec(songMs: number): number {
    return this.anchorInputSec + (songMs - this.anchorSongMs) / (1000 * this.currentSpeed);
  }

  /** Forget the anchor (speed is kept). */
  reset(): void {
    this.anchorSongMs = 0;
    this.anchorInputSec = 0;
    this.anchored = false;
  }

  get speed(): number {
    return this.currentSpeed;
  }

  get isAnchored(): boolean {
    return this.anchored;
  }
}
