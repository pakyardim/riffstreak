/**
 * Streaming guitar analyzer: turns raw input blocks into onset + level events.
 *
 * Runs inside the analysis Web Worker (no DOM / Node APIs). Accepts arbitrary block sizes and
 * keeps its own ring buffer; every `hopSize` samples (256 @ 48 kHz, scaled with the rate) it
 * computes one STFT frame (2048 @ 48 kHz) for the onset detector and one continuous pitch
 * estimate for legato detection. Onsets are emitted once, about 50 ms after they happened:
 * the time is refined on the waveform, then pitch (MPM) and harmonic salience are measured on
 * the sustained part of the note (skipping the pick transient). Hot paths do not allocate.
 *
 * Positions inside the analyzer are counted from the start of the current continuous stream;
 * event times are absolute (`startFrame`-based) seconds, i.e. on the AudioContext clock.
 */
import {
  type AnalyzerEvent,
  type AnalyzerOptions,
  type DetectedOnset,
  type OnsetKind,
  SALIENCE_SIZE,
} from '../types';
import { FFT, hann, nextPowerOfTwo, tukey } from './fft';
import { OnsetDetector, type PitchChangeCandidate } from './onset';
import { McLeodPitchDetector, midiToHz } from './pitch';
import { HarmonicSalience } from './salience';

export const DEFAULT_ANALYZER_OPTIONS: Readonly<Required<Omit<AnalyzerOptions, 'sampleRate'>>> = {
  noiseGateDb: -55,
  minInterOnsetMs: 45,
  sensitivity: 0.5,
  levelIntervalMs: 50,
  minMidi: 35,
  maxMidi: 90,
};

/** Floor for all dB values (digital silence). */
export const MIN_DB = -120;

/** Skip this much of the pick transient before measuring pitch / salience. */
const TRANSIENT_SKIP_MS = 5;
/** Shortest usable measurement window when the next onset follows quickly. */
const MIN_MEASURE_MS = 12;
/** Peak envelope release time constant. */
const ENVELOPE_RELEASE_MS = 100;
/** DC blocker corner frequency. */
const DC_BLOCK_HZ = 20;
/** MPM clarity needed to report a pitch at an onset. */
const ONSET_PITCH_CLARITY = 0.5;
/** Strength reported for pitch-change onsets, scaled by the pitch clarity. */
const PITCH_CHANGE_STRENGTH = 0.3;
/** Continuous tracking only above gate + this margin. */
const TRACK_LEVEL_MARGIN_DB = 6;
const SALIENCE_TAPER = 0.25;

interface PendingOnset {
  frame: number;
  kind: OnsetKind;
  strength: number;
}

interface Measurement {
  pitchMidi: number | null;
  pitchConfidence: number;
  salience: number[];
  rmsDb: number;
}

function toDb(amplitude: number): number {
  if (!(amplitude > 0)) return MIN_DB;
  const db = 20 * Math.log10(amplitude);
  return db < MIN_DB ? MIN_DB : db;
}

export class StreamAnalyzer {
  readonly sampleRate: number;
  readonly options: Readonly<Required<AnalyzerOptions>>;
  /** Samples between analysis frames. */
  readonly hopSize: number;
  /** STFT size used for onset detection. */
  readonly fftSize: number;
  /** Samples used to measure pitch + salience after an onset. */
  readonly pitchWindowSize: number;
  /** Nominal delay between an attack and its onset event (ms). */
  readonly latencyMs: number;

  private readonly skipFrames: number;
  private readonly minMeasureFrames: number;
  private readonly minInterOnsetFrames: number;
  private readonly levelIntervalFrames: number;
  private readonly minHz: number;
  private readonly maxHz: number;
  private readonly trackLevelDb: number;

  private readonly ring: Float32Array;
  private readonly subBlock: number;
  private readonly envRing: Float32Array;
  private readonly envRelease: number;
  private readonly dcR: number;

  private readonly fft: FFT;
  private readonly window: Float32Array;
  private readonly magScale: number;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  private readonly mags: Float32Array;

  private readonly salFft: FFT;
  private readonly salWindow: Float32Array;
  private readonly salRe: Float32Array;
  private readonly salIm: Float32Array;
  private readonly salMags: Float32Array;
  private readonly salience: HarmonicSalience;

  private readonly mpm: McLeodPitchDetector;
  private readonly scratch: Float32Array;
  private readonly detector: OnsetDetector;

  // Stream state.
  private started = false;
  private streamStart = 0;
  private written = 0;
  private nextHop = 0;
  private nextLevel = 0;
  private dcX1 = 0;
  private dcY1 = 0;
  private dcPrimed = false;
  private subPeak = 0;
  private envLast = 0;
  private levelSumSq = 0;
  private levelPeak = 0;
  private levelCount = 0;
  private lastOnset = -1e12;
  private pending: PendingOnset[] = [];

  constructor(options: AnalyzerOptions) {
    const sr = options.sampleRate;
    if (!Number.isFinite(sr) || sr < 8000 || sr > 384000) {
      throw new RangeError(`StreamAnalyzer: unsupported sampleRate ${sr}`);
    }
    const d = DEFAULT_ANALYZER_OPTIONS;
    const minMidi = clamp(options.minMidi ?? d.minMidi, 20, 100);
    const maxMidi = clamp(options.maxMidi ?? d.maxMidi, minMidi + 1, 110);
    this.options = {
      sampleRate: sr,
      noiseGateDb: clamp(options.noiseGateDb ?? d.noiseGateDb, MIN_DB, 0),
      minInterOnsetMs: clamp(options.minInterOnsetMs ?? d.minInterOnsetMs, 10, 1000),
      sensitivity: clamp(options.sensitivity ?? d.sensitivity, 0, 1),
      levelIntervalMs: clamp(options.levelIntervalMs ?? d.levelIntervalMs, 5, 5000),
      minMidi,
      maxMidi,
    };
    this.sampleRate = sr;

    this.hopSize = Math.max(32, Math.pow(2, Math.round(Math.log2((sr * 256) / 48000))));
    this.fftSize = this.hopSize * 8;
    this.pitchWindowSize = this.fftSize;
    this.skipFrames = Math.round((TRANSIENT_SKIP_MS / 1000) * sr);
    this.minMeasureFrames = Math.round((MIN_MEASURE_MS / 1000) * sr);
    this.minInterOnsetFrames = (this.options.minInterOnsetMs / 1000) * sr;
    this.levelIntervalFrames = Math.max(1, Math.round((this.options.levelIntervalMs / 1000) * sr));
    this.latencyMs = ((this.skipFrames + this.pitchWindowSize) / sr) * 1000;
    this.minHz = midiToHz(minMidi - 1);
    this.maxHz = midiToHz(maxMidi + 1);
    this.trackLevelDb = this.options.noiseGateDb + TRACK_LEVEL_MARGIN_DB;

    const ringSize = nextPowerOfTwo(Math.max(Math.ceil(sr * 0.5), this.fftSize * 8));
    this.ring = new Float32Array(ringSize);
    this.subBlock = Math.max(4, this.hopSize / 8);
    this.envRing = new Float32Array(ringSize / this.subBlock);
    this.envRelease = Math.exp(-this.subBlock / ((ENVELOPE_RELEASE_MS / 1000) * sr));
    this.dcR = Math.exp((-2 * Math.PI * DC_BLOCK_HZ) / sr);

    this.fft = new FFT(this.fftSize);
    this.window = hann(this.fftSize);
    let wsum = 0;
    for (let i = 0; i < this.fftSize; i++) wsum += this.window[i];
    this.magScale = 2 / wsum;
    this.re = new Float32Array(this.fftSize);
    this.im = new Float32Array(this.fftSize);
    this.mags = new Float32Array((this.fftSize >> 1) + 1);

    const salSize = this.pitchWindowSize * 2;
    this.salFft = new FFT(salSize);
    this.salWindow = tukey(this.pitchWindowSize, SALIENCE_TAPER);
    this.salRe = new Float32Array(salSize);
    this.salIm = new Float32Array(salSize);
    this.salMags = new Float32Array((salSize >> 1) + 1);
    this.salience = new HarmonicSalience(sr, salSize);

    this.mpm = new McLeodPitchDetector(this.pitchWindowSize);
    this.scratch = new Float32Array(this.pitchWindowSize);
    this.detector = new OnsetDetector({
      sampleRate: sr,
      fftSize: this.fftSize,
      hopSize: this.hopSize,
      noiseGateDb: this.options.noiseGateDb,
      minInterOnsetMs: this.options.minInterOnsetMs,
      sensitivity: this.options.sensitivity,
    });
  }

  /**
   * Feeds one block of mono samples. `startFrame` is the absolute frame index (AudioContext
   * clock) of `samples[0]`. A `startFrame` that does not continue the previous block (gap,
   * overlap, clock restart) finalises pending onsets and restarts the analysis history.
   * Returns the events that became ready, ordered by time within the batch (onsets are reported
   * ~50 ms late, so a later batch can contain an onset older than an earlier level event).
   */
  push(samples: Float32Array, startFrame: number): AnalyzerEvent[] {
    const events: AnalyzerEvent[] = [];
    const frame = Math.round(startFrame);
    if (!Number.isFinite(frame)) return events;
    if (!this.started) {
      this.beginStream(frame);
    } else if (frame !== this.streamStart + this.written) {
      this.flushPending(events);
      this.beginStream(frame);
    }

    const ring = this.ring;
    const ringSize = ring.length;
    const subBlock = this.subBlock;
    const dcR = this.dcR;
    if (this.dcPrimed === false && samples.length > 0) {
      // Start the DC blocker from the first sample so a constant offset causes no transient.
      const first = samples[0];
      this.dcX1 = first >= -64 && first <= 64 ? first : 0;
      this.dcPrimed = true;
    }
    for (let i = 0; i < samples.length; i++) {
      let x = samples[i];
      // NaN / Infinity / garbage: hold the previous input instead of creating a click.
      if (!(x >= -64 && x <= 64)) x = this.dcX1;
      const y = x - this.dcX1 + dcR * this.dcY1;
      this.dcX1 = x;
      this.dcY1 = y;
      // Positions are plain (double) counters; `%` keeps the indexing exact beyond 2^31 frames.
      ring[this.written % ringSize] = y;
      const a = y < 0 ? -y : y;
      this.levelSumSq += y * y;
      this.levelCount++;
      if (a > this.levelPeak) this.levelPeak = a;
      if (a > this.subPeak) this.subPeak = a;
      this.written++;
      if (this.written % subBlock === 0) this.closeSubBlock();
      if (this.written === this.nextLevel) this.emitLevel(events);
      if (this.written === this.nextHop) {
        this.processHop(events);
        this.nextHop += this.hopSize;
      }
    }
    if (events.length > 1) events.sort(compareEvents);
    return events;
  }

  /** Drops all state (history, pending onsets); the next push starts a new stream. */
  reset(): void {
    this.started = false;
    this.pending = [];
    this.detector.reset();
  }

  // ---------------------------------------------------------------------------------------------
  // Stream bookkeeping
  // ---------------------------------------------------------------------------------------------

  private beginStream(startFrame: number): void {
    this.started = true;
    this.streamStart = startFrame;
    this.written = 0;
    this.nextHop = this.hopSize;
    this.nextLevel = this.levelIntervalFrames;
    this.dcX1 = 0;
    this.dcY1 = 0;
    this.dcPrimed = false;
    this.subPeak = 0;
    this.envLast = 0;
    this.levelSumSq = 0;
    this.levelPeak = 0;
    this.levelCount = 0;
    this.lastOnset = -1e12;
    this.pending = [];
    this.ring.fill(0);
    this.envRing.fill(0);
    this.detector.reset();
  }

  private closeSubBlock(): void {
    const index = this.written / this.subBlock - 1;
    const decayed = this.envLast * this.envRelease;
    const v = this.subPeak > decayed ? this.subPeak : decayed;
    this.envRing[index % this.envRing.length] = v;
    this.envLast = v;
    this.subPeak = 0;
  }

  private emitLevel(events: AnalyzerEvent[]): void {
    const rms = this.levelCount > 0 ? Math.sqrt(this.levelSumSq / this.levelCount) : 0;
    events.push({
      type: 'level',
      level: {
        timeSec: (this.streamStart + this.written) / this.sampleRate,
        rmsDb: toDb(rms),
        peakDb: toDb(this.levelPeak),
      },
    });
    this.levelSumSq = 0;
    this.levelPeak = 0;
    this.levelCount = 0;
    this.nextLevel += this.levelIntervalFrames;
  }

  /** Oldest stream position still held in the ring buffer. */
  private get oldestAvailable(): number {
    return Math.max(0, this.written - this.ring.length + 1);
  }

  private sampleAt(pos: number): number {
    return pos >= 0 ? this.ring[pos % this.ring.length] : 0;
  }

  /** Linear interpolation for fractional positions. */
  private sampleAtFrac(pos: number): number {
    const i = Math.floor(pos);
    const f = pos - i;
    return this.sampleAt(i) * (1 - f) + this.sampleAt(i + 1) * f;
  }

  private envAt(subIndex: number): number {
    return subIndex >= 0 ? this.envRing[subIndex % this.envRing.length] : 0;
  }

  // ---------------------------------------------------------------------------------------------
  // Per-hop analysis
  // ---------------------------------------------------------------------------------------------

  private processHop(events: AnalyzerEvent[]): void {
    const P = this.written;
    const N = this.fftSize;
    // Until the first full STFT frame exists there is no real "before" to compare with: a stream
    // that starts in the middle of a note (or on a noisy line) must not produce an onset at 0.
    if (P >= N) {
      const hop = this.hopSize;
      let hopSq = 0;
      for (let j = P - hop; j < P; j++) {
        const s = this.sampleAt(j);
        hopSq += s * s;
      }
      const hopDb = toDb(Math.sqrt(hopSq / hop));
      const re = this.re;
      const im = this.im;
      const win = this.window;
      const start = P - N;
      for (let i = 0; i < N; i++) {
        re[i] = this.sampleAt(start + i) * win[i];
        im[i] = 0;
      }
      this.fft.forward(re, im);
      const mags = this.mags;
      const scale = this.magScale;
      for (let k = 0; k <= N >> 1; k++) {
        mags[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]) * scale;
      }
      const attack = this.detector.processSpectrum(mags, P, hopDb, toDb(this.envLast));
      if (attack) this.acceptAttack(attack.frame, attack.strength, events);
    }
    this.finalizeDue(P, events);
    this.trackPitch(P, events);
  }

  private acceptAttack(peakFrame: number, strength: number, events: AnalyzerEvent[]): void {
    const onset = this.refineOnset(peakFrame);
    if (onset - this.lastOnset < this.minInterOnsetFrames) return;
    // A new attack cuts the measurement window of earlier, still pending onsets.
    while (this.pending.length > 0 && this.pending[0].frame < onset) {
      const p = this.pending[0];
      if (p.frame + this.skipFrames + this.pitchWindowSize <= onset) break;
      this.pending.shift();
      this.finalize(p, onset, events);
    }
    this.pending.push({ frame: onset, kind: 'attack', strength });
    this.lastOnset = onset;
    this.detector.registerAttack(onset, onset + this.skipFrames + this.pitchWindowSize);
  }

  /**
   * Refines an attack time on the waveform: inside the region the STFT peak points at, find the
   * first sample where the peak envelope crosses half way (in dB) between the level before the
   * attack and the attack peak.
   */
  private refineOnset(peakFrame: number): number {
    const B = this.subBlock;
    const P = this.written;
    let regionStart = peakFrame - (this.fftSize >> 1) - 2 * this.hopSize;
    regionStart = Math.max(regionStart, this.lastOnset + B, this.oldestAvailable + this.subBlock);
    const s0 = Math.ceil(regionStart / B);
    const s1 = Math.floor(P / B) - 1;
    if (s1 <= s0) return Math.max(0, Math.min(peakFrame, regionStart));

    let peakS = s0;
    let peakV = this.envAt(s0);
    for (let s = s0 + 1; s <= s1; s++) {
      const v = this.envAt(s);
      if (v > peakV) {
        peakV = v;
        peakS = s;
      }
    }
    let baseS = s0;
    let baseV = this.envAt(s0);
    for (let s = s0 + 1; s <= peakS; s++) {
      const v = this.envAt(s);
      if (v < baseV) {
        baseV = v;
        baseS = s;
      }
    }
    const peakDb = toDb(peakV);
    const baseDb = Math.max(toDb(baseV), peakDb - 40);
    if (peakDb - baseDb < 3) {
      // The attack is masked by a louder ringing note, or the input is saturated so the peak
      // level hardly moves. The frame whose novelty peaked already contained the attack, so the
      // search ends there (later ripple of a saturated note is not the attack).
      const sMax = Math.min(s1, Math.floor(peakFrame / B));
      const byEnergy = this.energyStep(s0 * B, sMax * B);
      if (byEnergy >= 0) return byEnergy;
      // Not enough audio around the attack for the energy step: steepest envelope rise.
      let bestS = Math.min(peakS, sMax);
      let bestRise = -Infinity;
      for (let s = s0 + 2; s <= sMax; s++) {
        const rise = toDb(this.envAt(s)) - toDb(this.envAt(s - 2));
        if (rise > bestRise) {
          bestRise = rise;
          bestS = s - 1;
        }
      }
      return bestS * B;
    }
    const thr = Math.pow(10, (baseDb + 0.5 * (peakDb - baseDb)) / 20);
    for (let s = baseS; s <= peakS; s++) {
      if (this.envAt(s) >= thr) {
        const first = s * B;
        for (let j = first; j < first + B; j++) {
          const v = this.sampleAt(j);
          if ((v < 0 ? -v : v) >= thr) return j;
        }
        return first;
      }
    }
    return peakS * B;
  }

  /**
   * Position in [from, to] (sub-block grid) where the energy of the next W samples exceeds the
   * energy of the previous W samples the most (W = half an STFT frame, longer than the period of
   * the lowest string). Even when a saturated amp pins the peak level, a pick drives it harder and
   * raises the energy. Returns -1 when the ring buffer does not hold W samples on both sides.
   */
  private energyStep(from: number, to: number): number {
    const W = this.fftSize >> 1;
    const B = this.subBlock;
    const lo = Math.ceil(Math.max(from, this.oldestAvailable + W) / B) * B;
    const hi = Math.min(to, this.written - W);
    if (hi < lo) return -1;
    let before = 0;
    let after = 0;
    for (let j = lo - W; j < lo; j++) {
      const v = this.sampleAt(j);
      before += v * v;
    }
    for (let j = lo; j < lo + W; j++) {
      const v = this.sampleAt(j);
      after += v * v;
    }
    const eps = W * 1e-12;
    let best = lo;
    let bestRatio = (after + eps) / (before + eps);
    for (let t = lo + B; t <= hi; t += B) {
      // Slide both windows by one sub-block.
      for (let j = t - B; j < t; j++) {
        const leaving = this.sampleAt(j - W);
        const moving = this.sampleAt(j);
        const entering = this.sampleAt(j + W);
        before += moving * moving - leaving * leaving;
        after += entering * entering - moving * moving;
      }
      const ratio = (Math.max(after, 0) + eps) / (Math.max(before, 0) + eps);
      if (ratio > bestRatio) {
        bestRatio = ratio;
        best = t;
      }
    }
    return best;
  }

  private trackPitch(P: number, events: AnalyzerEvent[]): void {
    const W = this.pitchWindowSize;
    if (P < W) return;
    const scratch = this.scratch;
    let sq = 0;
    for (let i = 0; i < W; i++) {
      const v = this.sampleAt(P - W + i);
      scratch[i] = v;
      sq += v * v;
    }
    const levelDb = toDb(Math.sqrt(sq / W));
    if (P < this.detector.pitchSuppressedUntil || levelDb < this.trackLevelDb) {
      this.detector.processPitch(P, NaN, 0, levelDb, 0);
      return;
    }
    const ok = this.mpm.detect(scratch, 0, W, this.sampleRate, this.minHz, this.maxHz, 0.5);
    const current = this.detector.currentPitch;
    const presence = Number.isNaN(current)
      ? 0
      : this.mpm.nsdfAt(this.sampleRate / midiToHz(current));
    const change = this.detector.processPitch(
      P,
      ok ? this.mpm.midi : NaN,
      this.mpm.clarity,
      levelDb,
      presence
    );
    if (change) this.acceptPitchChange(change, events);
  }

  private acceptPitchChange(change: PitchChangeCandidate, events: AnalyzerEvent[]): void {
    const tc = this.refineChange(change);
    if (tc - this.lastOnset < this.minInterOnsetFrames) return;
    if (this.pending.length > 0) return; // an attack owns this moment
    const end = this.written;
    const start = Math.max(tc + (this.skipFrames >> 1), end - this.pitchWindowSize);
    const m = this.measure(start, end);
    let pitchMidi = m.pitchMidi;
    let confidence = m.pitchConfidence;
    if (pitchMidi === null || Math.abs(pitchMidi - change.toMidi) > 1) {
      pitchMidi = change.toMidi;
      confidence = change.clarity;
    }
    const onset: DetectedOnset = {
      timeSec: (this.streamStart + tc) / this.sampleRate,
      kind: 'pitch-change',
      strength: PITCH_CHANGE_STRENGTH * change.clarity,
      pitchMidi,
      pitchConfidence: confidence,
      salience: m.salience,
      rmsDb: m.rmsDb,
    };
    events.push({ type: 'onset', onset });
    this.lastOnset = tc;
    this.detector.registerPitchChange(tc);
  }

  /**
   * Change point between the old and the new period: minimises the backward period mismatch
   * (old pitch) before t plus the forward period mismatch (new pitch) after t.
   */
  private refineChange(change: PitchChangeCandidate): number {
    const sr = this.sampleRate;
    const T1 = sr / midiToHz(change.fromMidi);
    const T2 = sr / midiToHz(change.toMidi);
    const W = this.pitchWindowSize;
    const a = Math.ceil(
      Math.max(
        change.firstFrame - 2 * W,
        this.lastOnset + this.skipFrames,
        this.oldestAvailable + T1 + 2
      )
    );
    const b = Math.floor(Math.min(change.firstFrame, this.written - T2 - 2));
    if (b <= a) return Math.max(a, change.firstFrame - (W >> 1));
    let totalNew = 0;
    for (let n = a; n <= b; n++) {
      const e = this.sampleAt(n) - this.sampleAtFrac(n + T2);
      totalNew += e * e;
    }
    let cumOld = 0;
    let cumNew = 0;
    let best = a;
    let bestCost = totalNew;
    for (let t = a + 1; t <= b; t++) {
      const n = t - 1;
      const x = this.sampleAt(n);
      const eo = x - this.sampleAtFrac(n - T1);
      const en = x - this.sampleAtFrac(n + T2);
      cumOld += eo * eo;
      cumNew += en * en;
      const cost = cumOld + (totalNew - cumNew);
      if (cost < bestCost) {
        bestCost = cost;
        best = t;
      }
    }
    return best;
  }

  private finalizeDue(P: number, events: AnalyzerEvent[]): void {
    while (this.pending.length > 0) {
      const p = this.pending[0];
      const due = p.frame + this.skipFrames + this.pitchWindowSize;
      if (due > P) break;
      this.pending.shift();
      this.finalize(p, due, events);
    }
  }

  private flushPending(events: AnalyzerEvent[]): void {
    while (this.pending.length > 0) {
      const p = this.pending.shift() as PendingOnset;
      this.finalize(p, this.written, events);
    }
  }

  private finalize(p: PendingOnset, endLimit: number, events: AnalyzerEvent[]): void {
    const end = Math.min(endLimit, this.written, p.frame + this.skipFrames + this.pitchWindowSize);
    let start = p.frame + this.skipFrames;
    if (end - start < this.minMeasureFrames) start = p.frame;
    const m = this.measure(start, end);
    events.push({
      type: 'onset',
      onset: {
        timeSec: (this.streamStart + p.frame) / this.sampleRate,
        kind: p.kind,
        strength: p.strength,
        pitchMidi: m.pitchMidi,
        pitchConfidence: m.pitchConfidence,
        salience: m.salience,
        rmsDb: m.rmsDb,
      },
    });
    if (p.kind === 'attack' && p.frame === this.lastOnset) this.detector.setNotePitch(m.pitchMidi);
  }

  /** Pitch, salience and level of stream positions [start, end) (at most one pitch window). */
  private measure(start: number, end: number): Measurement {
    const W = this.pitchWindowSize;
    let s = Math.max(start, this.oldestAvailable, 0);
    if (end - s > W) s = end - W;
    const len = Math.max(0, end - s);
    const salience = new Array<number>(SALIENCE_SIZE).fill(0);
    if (len < 64) return { pitchMidi: null, pitchConfidence: 0, salience, rmsDb: MIN_DB };

    const scratch = this.scratch;
    let sq = 0;
    for (let i = 0; i < len; i++) {
      const v = this.sampleAt(s + i);
      scratch[i] = v;
      sq += v * v;
    }
    const rmsDb = toDb(Math.sqrt(sq / len));
    if (rmsDb < this.options.noiseGateDb - 10) {
      return { pitchMidi: null, pitchConfidence: 0, salience, rmsDb };
    }

    let pitchMidi: number | null = null;
    let pitchConfidence = 0;
    if (
      this.mpm.detect(scratch, 0, len, this.sampleRate, this.minHz, this.maxHz, ONSET_PITCH_CLARITY)
    ) {
      pitchMidi = this.mpm.midi;
      pitchConfidence = this.mpm.clarity;
    }

    const re = this.salRe;
    const im = this.salIm;
    if (len === W) {
      const w = this.salWindow;
      for (let i = 0; i < len; i++) re[i] = scratch[i] * w[i];
    } else {
      const edge = (SALIENCE_TAPER * len) / 2;
      for (let i = 0; i < len; i++) {
        let w = 1;
        if (i < edge) w = 0.5 - 0.5 * Math.cos((Math.PI * i) / edge);
        else if (i > len - 1 - edge) w = 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - i)) / edge);
        re[i] = scratch[i] * w;
      }
    }
    re.fill(0, len);
    im.fill(0);
    this.salFft.forward(re, im);
    const mags = this.salMags;
    for (let k = 0; k < mags.length; k++) mags[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
    this.salience.computeInto(mags, salience);
    return { pitchMidi, pitchConfidence, salience, rmsDb };
  }
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v) || v < lo) return lo;
  return v > hi ? hi : v;
}

function eventTime(e: AnalyzerEvent): number {
  return e.type === 'onset' ? e.onset.timeSec : e.level.timeSec;
}

function compareEvents(a: AnalyzerEvent, b: AnalyzerEvent): number {
  return eventTime(a) - eventTime(b);
}
