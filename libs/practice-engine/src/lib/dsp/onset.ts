/**
 * Onset detection for guitar: pick attacks and legato pitch changes.
 *
 * Attacks: novelty = log-magnitude spectral flux (half-wave rectified, "SuperFlux" style: the
 * reference frame is `FLUX_LAG` hops back and max-filtered across 3 bins so vibrato / slow bends
 * do not count) + a peak-envelope energy rise term (measured from the noise gate at the lowest,
 * and capped, so an entry after silence does not dwarf every later attack). Peaks are picked with
 * an adaptive threshold (moving median + offset scaled by `sensitivity`), a short look-ahead (so a
 * strum's spread of string attacks collapses into one peak), an inhibition term that decays after
 * each onset, a noise gate and a minimum inter-onset interval. A peak without any energy rise
 * (partials moved but no energy came in - typically a hammer-on / pull-off) needs a clearly higher
 * novelty to count as an attack, so clean legato is left to the pitch-change tracker while picked
 * notes stay attacks. "Energy rise" is the larger of the peak-envelope and the RMS-level rise,
 * expanded according to how compressed the input is (crest factor): a high-gain amp pins the peak
 * level, so a pick over a still-ringing string only shows as a small RMS rise.
 *
 * Pitch changes (hammer-ons, pull-offs, slides): a continuous monophonic pitch track (fed by the
 * analyzer) is compared with the pitch of the current note; a move of >= 0.75 semitone that holds
 * for >= 30 ms while the old pitch's periodicity has gone, with no attack around it, is a
 * 'pitch-change' onset. Octave-like jumps (tracker errors) are ignored.
 *
 * The detector works on features only (magnitude spectra, levels, pitch estimates) and positions
 * given as frame indices; the analyzer owns the audio and refines onset times on the waveform.
 * Returned candidate objects are reused between calls (copy what you need).
 */

export interface OnsetDetectorOptions {
  sampleRate: number;
  /** STFT size; magnitude frames have fftSize / 2 + 1 bins (amplitude-normalised). */
  fftSize: number;
  /** One magnitude frame is pushed every hopSize samples. */
  hopSize: number;
  /** Signal below this level never produces onsets. Default -55 dBFS. */
  noiseGateDb?: number;
  /** Minimum time between two onsets. Default 45 ms. */
  minInterOnsetMs?: number;
  /** 0..1, higher = more onsets. Default 0.5. */
  sensitivity?: number;
}

export interface AttackCandidate {
  /** Frame index (end of the STFT frame, analyzer frame units) where the novelty peaked. */
  frame: number;
  /** Raw novelty value at the peak. */
  novelty: number;
  /** Novelty relative to a firm pick attack (roughly 0..1, > 1 for very hard attacks). */
  strength: number;
}

export interface PitchChangeCandidate {
  /** End frame of the first pitch window that showed the new pitch. */
  firstFrame: number;
  /** End frame of the window that confirmed it. */
  confirmFrame: number;
  fromMidi: number;
  toMidi: number;
  /** Mean clarity of the new pitch estimates. */
  clarity: number;
}

/** Hops between the current frame and the flux reference frame. */
const FLUX_LAG = 2;
const FLUX_MIN_HZ = 60;
const FLUX_MAX_HZ = 8000;
/** Magnitudes this far below the frame maximum are compressed away (dB). */
const RELATIVE_FLOOR_DB = -50;
/** Absolute compression floor relative to the noise gate amplitude (dB). */
const GATE_FLOOR_DB = -12;
/** Weight of the energy-rise term (per 12 dB of envelope rise). */
const ENERGY_WEIGHT = 0.35;
/** Envelope rises below this are ignored (dB) - ripple of low notes. */
const ENERGY_DEADBAND_DB = 2;
/**
 * The energy term stops growing above this rise (dB): an entry after silence or a quiet passage
 * must not get a novelty many times that of any later attack (it would inhibit the next notes).
 */
const ENERGY_MAX_RISE_DB = 24;
/**
 * Crest factor (peak envelope over frame RMS, dB) at and above which the input counts as
 * uncompressed. Clean plucked strings stay above it (except nearly sinusoidal high notes, whose
 * legato / vibrato barely move the spectrum anyway).
 */
const CREST_CLEAN_DB = 6.5;
/** Crest factor at and below which the input counts as fully saturated (high-gain amp). */
const CREST_SATURATED_DB = 4.5;
/**
 * The crest estimate follows drops at once and recovers at this rate (dB / s), so the compression
 * of the ringing note is still known when the next pick lands (a decaying note's tail is less
 * saturated than its body).
 */
const CREST_RECOVERY_DB_PER_SEC = 4;
/**
 * Energy rise of a pick on a saturated signal relative to the same pick played clean (a dB or so
 * instead of several). The "no energy rise" test expands the rise by up to 1 / this before
 * comparing it with {@link NO_RISE_DB}. (Legato and vibrato add no energy: their rise stays near
 * 0 however much it is expanded.)
 */
const SATURATED_RISE_RATIO = 0.15;
/** Fixed part of the adaptive threshold at sensitivity 0.5. */
const THRESHOLD_OFFSET = 0.06;
/** Multiplier of the moving median in the adaptive threshold. */
const THRESHOLD_MEDIAN_FACTOR = 1.5;
/** Threshold offset for novelty peaks without an energy rise (spectral change only). */
const NO_RISE_THRESHOLD_OFFSET = 0.2;
/** Envelope rise (dB) below which a peak counts as "no energy rise". */
const NO_RISE_DB = 2.5;
/** Novelty of a firm pick attack (strength = 1). */
const REFERENCE_NOVELTY = 3;
/** Inhibition after an onset: fraction of its novelty, decaying with this time constant. */
const INHIBIT_FRACTION = 0.4;
const INHIBIT_TAU_MS = 70;
/** A peak whose envelope rose by at least this much (dB) is an entry after silence / a rest. */
const ENTRY_RISE_DB = 20;
/**
 * Inhibition scale after an entry for peaks with an energy rise (picks). The entry's flux was
 * measured against (near) silence, so it reflects the whole new spectrum rather than the strength
 * of the transient, and would otherwise suppress the next ~150 ms (the second note of a fast
 * phrase). Peaks without an energy rise (the new note being bent / wobbling) keep the inhibition
 * of a firm attack ({@link REFERENCE_NOVELTY}).
 */
const ENTRY_INHIBIT_NOVELTY = 0.75;
const PRE_MAX_MS = 20;
const POST_MAX_MS = 15;
const MEDIAN_SPAN_MS = 130;

const PITCH_CHANGE_SEMITONES = 0.75;
const PITCH_HOLD_MS = 30;
const PITCH_SAME_NOTE_SEMITONES = 0.5;
const PITCH_CLARITY = 0.8;
/** The old pitch counts as "still sounding" when the NSDF at its period is above this. */
const OLD_PITCH_PRESENT = 0.8;
const PITCH_LEVEL_MARGIN_DB = 6;
const PITCH_MAX_MISSES = 3;
const SILENCE_RESET_MS = 150;
const OCTAVE_LIKE = [12, 19, 24, 28, 31];

const HISTORY = 128;

export class OnsetDetector {
  readonly sampleRate: number;
  readonly fftSize: number;
  readonly hopSize: number;
  readonly noiseGateDb: number;
  readonly minInterOnsetFrames: number;

  private readonly binLo: number;
  private readonly binHi: number;
  private readonly absFloor: number;
  private readonly thresholdOffset: number;
  private readonly noRiseOffset: number;
  private readonly preFrames: number;
  private readonly postFrames: number;
  private readonly medianFrames: number;
  private readonly inhibitTauFrames: number;
  private readonly pitchHoldFrames: number;
  private readonly silenceResetFrames: number;

  /** Max-filtered magnitude frames for the last FLUX_LAG + 1 hops (ring). */
  private readonly specHistory: Float32Array[];
  private readonly specMax: Float64Array;
  private readonly envHistory: Float64Array;
  private readonly novelty: Float64Array;
  private readonly levels: Float64Array;
  private readonly frames: Float64Array;
  private readonly rises: Float64Array;
  private readonly medianScratch: Float64Array;
  /** Power of the last fftSize / hopSize hops (ring): level rise and crest factor of the frame. */
  private readonly hopPowers: Float64Array;
  private readonly gatePower: number;
  private readonly crestRecoveryDb: number;
  private crestDb = CREST_CLEAN_DB;
  private count = 0;
  private lastRiseDb = 0;

  private lastPeakIndex = -1e9;
  /** Inhibition scale of the previous onset for peaks with / without an energy rise. */
  private lastPeakNovelty = 0;
  private lastPeakNoRiseNovelty = 0;
  private lastOnsetFrame = -1e12;
  private readonly attack: AttackCandidate = { frame: 0, novelty: 0, strength: 0 };

  // Pitch-change tracking.
  private stableMidi = NaN;
  private suppressUntil = -1e12;
  private candActive = false;
  private candFirst = 0;
  private candLast = 0;
  private candSum = 0;
  private candCount = 0;
  private candClarity = 0;
  private misses = 0;
  private quietSince = -1e12;
  private readonly change: PitchChangeCandidate = {
    firstFrame: 0,
    confirmFrame: 0,
    fromMidi: 0,
    toMidi: 0,
    clarity: 0,
  };

  constructor(options: OnsetDetectorOptions) {
    const { sampleRate, fftSize, hopSize } = options;
    if (!(sampleRate > 0) || !(fftSize >= 64) || !(hopSize >= 1)) {
      throw new RangeError('OnsetDetector: invalid sampleRate / fftSize / hopSize');
    }
    this.sampleRate = sampleRate;
    this.fftSize = fftSize;
    this.hopSize = hopSize;
    this.noiseGateDb = options.noiseGateDb ?? -55;
    const sensitivity = Math.min(1, Math.max(0, options.sensitivity ?? 0.5));
    this.minInterOnsetFrames = ((options.minInterOnsetMs ?? 45) / 1000) * sampleRate;
    const binHz = sampleRate / fftSize;
    const nyquistBin = fftSize >> 1;
    this.binLo = Math.max(1, Math.round(FLUX_MIN_HZ / binHz));
    this.binHi = Math.min(
      nyquistBin - 1,
      Math.round(Math.min(FLUX_MAX_HZ, sampleRate * 0.45) / binHz)
    );
    this.absFloor = Math.pow(10, (this.noiseGateDb + GATE_FLOOR_DB) / 20);
    const sensScale = Math.pow(2, 2 * (0.5 - sensitivity));
    this.thresholdOffset = THRESHOLD_OFFSET * sensScale;
    this.noRiseOffset = NO_RISE_THRESHOLD_OFFSET * sensScale;
    const hopMs = (hopSize / sampleRate) * 1000;
    this.preFrames = Math.max(1, Math.round(PRE_MAX_MS / hopMs));
    this.postFrames = Math.max(1, Math.round(POST_MAX_MS / hopMs));
    this.medianFrames = Math.max(5, Math.round(MEDIAN_SPAN_MS / hopMs));
    this.inhibitTauFrames = INHIBIT_TAU_MS / hopMs;
    this.pitchHoldFrames = (PITCH_HOLD_MS / 1000) * sampleRate;
    this.silenceResetFrames = (SILENCE_RESET_MS / 1000) * sampleRate;

    const nBins = this.binHi - this.binLo + 1;
    this.specHistory = [];
    for (let i = 0; i <= FLUX_LAG; i++) this.specHistory.push(new Float32Array(nBins));
    this.specMax = new Float64Array(FLUX_LAG + 1);
    this.envHistory = new Float64Array(FLUX_LAG + 1);
    this.novelty = new Float64Array(HISTORY);
    this.levels = new Float64Array(HISTORY);
    this.frames = new Float64Array(HISTORY);
    this.rises = new Float64Array(HISTORY);
    this.medianScratch = new Float64Array(HISTORY);
    this.hopPowers = new Float64Array(Math.max(2, Math.round(fftSize / hopSize)));
    this.gatePower = Math.pow(10, this.noiseGateDb / 10);
    this.crestRecoveryDb = (CREST_RECOVERY_DB_PER_SEC * hopSize) / sampleRate;
    this.reset();
  }

  /** Lag (in frames) between a novelty peak and its confirmation. */
  get confirmationDelayFrames(): number {
    return this.postFrames * this.hopSize;
  }

  /** Pitch of the note currently tracked for legato detection (NaN if unknown). */
  get currentPitch(): number {
    return this.stableMidi;
  }

  /** Frames before this position are not used for pitch-change tracking. */
  get pitchSuppressedUntil(): number {
    return this.suppressUntil;
  }

  reset(): void {
    for (const s of this.specHistory) s.fill(0);
    this.specMax.fill(0);
    this.envHistory.fill(-120);
    this.novelty.fill(0);
    this.levels.fill(-120);
    this.frames.fill(0);
    this.rises.fill(0);
    this.hopPowers.fill(0);
    this.crestDb = CREST_CLEAN_DB;
    this.count = 0;
    this.lastRiseDb = 0;
    this.lastPeakIndex = -1e9;
    this.lastPeakNovelty = 0;
    this.lastPeakNoRiseNovelty = 0;
    this.lastOnsetFrame = -1e12;
    this.stableMidi = NaN;
    this.suppressUntil = -1e12;
    this.clearCandidate();
    this.misses = 0;
    this.quietSince = -1e12;
  }

  /**
   * Computes the novelty of one STFT frame (without peak picking). `magnitudes` must be
   * amplitude-normalised (a sinusoid of amplitude A gives a peak of about A); `envDb` is the
   * waveform peak envelope at the end of the frame.
   */
  computeNovelty(magnitudes: Float32Array, envDb: number): number {
    const lo = this.binLo;
    const hi = this.binHi;
    const slot = this.count % (FLUX_LAG + 1);
    const refSlot = (this.count + 1) % (FLUX_LAG + 1); // oldest = FLUX_LAG frames back
    const current = this.specHistory[slot];
    const reference = this.specHistory[refSlot];
    const hasReference = this.count >= FLUX_LAG;

    let frameMax = 0;
    for (let k = lo; k <= hi; k++) if (magnitudes[k] > frameMax) frameMax = magnitudes[k];
    const refMax = hasReference ? this.specMax[refSlot] : 0;
    const floor = Math.max(
      this.absFloor,
      Math.pow(10, RELATIVE_FLOOR_DB / 20) * Math.max(frameMax, refMax)
    );
    const invFloor = 1 / floor;

    // Positive flux against the max-filtered reference frame (SuperFlux).
    let flux = 0;
    const n = hi - lo;
    for (let i = 0; i <= n; i++) {
      const k = lo + i;
      const m = magnitudes[k];
      if (hasReference) {
        const up = Math.log(1 + m * invFloor) - Math.log(1 + reference[i] * invFloor);
        if (up > 0) flux += up;
      }
      let mf = m;
      if (magnitudes[k - 1] > mf) mf = magnitudes[k - 1];
      if (magnitudes[k + 1] > mf) mf = magnitudes[k + 1];
      current[i] = mf;
    }
    flux /= n + 1;
    this.specMax[slot] = frameMax;

    // Envelope rise; anything below the gate (digital silence included) counts as the gate level.
    let riseDb = 0;
    if (hasReference) {
      const ref = Math.max(this.envHistory[refSlot], this.noiseGateDb);
      riseDb = Math.max(0, envDb - ref);
    }
    this.envHistory[slot] = envDb;
    this.lastRiseDb = riseDb;
    const capped = Math.min(riseDb, ENERGY_MAX_RISE_DB);
    const rise = capped > ENERGY_DEADBAND_DB ? (capped - ENERGY_DEADBAND_DB) / 12 : 0;
    return flux + ENERGY_WEIGHT * rise;
  }

  /**
   * Energy rise (dB) used to tell a pick from legato for the frame just passed to
   * {@link computeNovelty}: the larger of the peak-envelope rise and the level (RMS) rise of the
   * newer half of the STFT frame over the older half, expanded on a compressed signal.
   *
   * A high-gain amp pins the peak level, so a pick over a ringing note barely moves the peak
   * envelope; it still drives the amp harder (the waveform spends more time at the rails), which
   * raises the RMS level by a dB or more, while legato / vibrato add no energy and do not raise it.
   * What is left of a pick's rise shrinks further the harder the input is saturated, so rises below
   * {@link NO_RISE_DB} are expanded by up to 1 / {@link SATURATED_RISE_RATIO}, depending on the
   * crest factor (never beyond NO_RISE_DB, so the entry test keeps seeing real rises only).
   */
  private pickRiseDb(levelDb: number, envDb: number): number {
    const powers = this.hopPowers;
    const len = powers.length; // >= 2
    powers[this.count % len] = Math.pow(10, levelDb / 10);
    const half = len >> 1;
    let recent = 0;
    let older = 0;
    for (let k = 0; k < len; k++) {
      const p = powers[(this.count + len - k) % len];
      if (k < half) recent += p;
      else older += p;
    }
    // Like the envelope rise, a level below the gate counts as the gate level.
    const olderMean = Math.max(older / (len - half), this.gatePower);
    const levelRise = 10 * Math.log10(recent / half / olderMean);
    const rise = Math.max(this.lastRiseDb, levelRise, 0);

    if (envDb < this.noiseGateDb) {
      // Silence / noise floor: nothing is compressed (and the next entry is judged as clean).
      this.crestDb = CREST_CLEAN_DB;
      return rise;
    }
    const frameDb = 10 * Math.log10((recent + older) / len + 1e-30);
    this.crestDb = Math.min(envDb - frameDb, this.crestDb + this.crestRecoveryDb);
    let ratio = 1;
    if (this.crestDb <= CREST_SATURATED_DB) ratio = SATURATED_RISE_RATIO;
    else if (this.crestDb < CREST_CLEAN_DB) {
      const t = (CREST_CLEAN_DB - this.crestDb) / (CREST_CLEAN_DB - CREST_SATURATED_DB);
      ratio = Math.pow(SATURATED_RISE_RATIO, t);
    }
    return Math.max(rise, Math.min(NO_RISE_DB, rise / ratio));
  }

  /**
   * Feeds one STFT frame. `frame` = position of the frame END (analyzer frame units),
   * `levelDb` = RMS of the newest hop, `envDb` = peak envelope at the frame end.
   * Returns a confirmed attack (delayed by the look-ahead) or null.
   */
  processSpectrum(
    magnitudes: Float32Array,
    frame: number,
    levelDb: number,
    envDb: number
  ): AttackCandidate | null {
    const nov = this.computeNovelty(magnitudes, envDb);
    return this.pushNovelty(nov, frame, levelDb, this.pickRiseDb(levelDb, envDb));
  }

  /**
   * Peak picking on a novelty stream (one value per hop). `riseDb` = energy rise of the frame in
   * dB ({@link processSpectrum} passes the compression-aware rise of {@link pickRiseDb}); a
   * novelty peak without any energy rise (e.g. a legato pitch change, which moves partials but
   * adds no energy) needs clearly more spectral evidence to count as an attack. A rise of at
   * least {@link ENTRY_RISE_DB} marks an entry after silence (Infinity = unknown, not an entry).
   */
  pushNovelty(
    novelty: number,
    frame: number,
    levelDb: number,
    riseDb = Infinity
  ): AttackCandidate | null {
    const i = this.count;
    this.novelty[i % HISTORY] = novelty;
    this.levels[i % HISTORY] = levelDb;
    this.frames[i % HISTORY] = frame;
    this.rises[i % HISTORY] = riseDb;
    this.count++;

    const c = i - this.postFrames;
    if (c < 1) return null;
    const v = this.novelty[c % HISTORY];
    if (!(v > 0)) return null;

    // Local maximum: strictly above the past, not below the look-ahead.
    const preStart = Math.max(0, c - this.preFrames, i - HISTORY + 1);
    for (let j = preStart; j < c; j++) if (this.novelty[j % HISTORY] >= v) return null;
    for (let j = c + 1; j <= i; j++) if (this.novelty[j % HISTORY] > v) return null;

    // Adaptive threshold: offset + factor * moving median.
    const mStart = Math.max(0, c - this.medianFrames, i - HISTORY + 1);
    let n = 0;
    for (let j = mStart; j <= i; j++) this.medianScratch[n++] = this.novelty[j % HISTORY];
    const median = medianOf(this.medianScratch, n);
    let rise = 0;
    for (let j = Math.max(0, c - this.preFrames, i - HISTORY + 1); j <= i; j++) {
      const r = this.rises[j % HISTORY];
      if (r > rise) rise = r;
    }
    const hasRise = rise >= NO_RISE_DB;
    const offset = hasRise ? this.thresholdOffset : this.noRiseOffset;
    if (v < offset + THRESHOLD_MEDIAN_FACTOR * median) return null;

    // Inhibition after the previous onset.
    const since = c - this.lastPeakIndex;
    const scale = hasRise ? this.lastPeakNovelty : this.lastPeakNoRiseNovelty;
    const inhibit = INHIBIT_FRACTION * scale * Math.exp(-since / this.inhibitTauFrames);
    if (v < inhibit) return null;

    // Noise gate on the level around the peak.
    let level = -Infinity;
    for (let j = Math.max(0, c - 1); j <= i; j++) {
      const l = this.levels[j % HISTORY];
      if (l > level) level = l;
    }
    if (level < this.noiseGateDb) return null;

    const peakFrame = this.frames[c % HISTORY];
    if (peakFrame - this.lastOnsetFrame < this.minInterOnsetFrames) return null;
    if ((c - this.lastPeakIndex) * this.hopSize < this.minInterOnsetFrames) return null;

    this.lastPeakIndex = c;
    // An entry (big level jump, e.g. after a rest) gets a huge novelty from the empty reference
    // spectrum: capped, it cannot hide the next pick of a fast phrase, while spectral-only
    // movement of the new note (bend, vibrato, a fast hammer-on that the pitch-change tracker
    // reports) stays inhibited as after a firm attack. (Infinity = rise unknown, not an entry.)
    const entry = rise >= ENTRY_RISE_DB && rise !== Infinity;
    this.lastPeakNovelty = entry ? Math.min(v, ENTRY_INHIBIT_NOVELTY) : v;
    this.lastPeakNoRiseNovelty = entry ? Math.max(v, REFERENCE_NOVELTY) : v;
    this.attack.frame = peakFrame;
    this.attack.novelty = v;
    this.attack.strength = v / REFERENCE_NOVELTY;
    return this.attack;
  }

  /**
   * The analyzer accepted an attack at `onsetFrame` (refined on the waveform). Pitch-change
   * tracking is suspended until `suppressUntilFrame` (the end of that note's pitch window) and the
   * reference pitch becomes unknown until {@link setNotePitch} is called.
   */
  registerAttack(onsetFrame: number, suppressUntilFrame: number): void {
    this.lastOnsetFrame = onsetFrame;
    this.suppressUntil = Math.max(this.suppressUntil, suppressUntilFrame);
    this.stableMidi = NaN;
    this.clearCandidate();
  }

  /** The analyzer accepted a pitch-change onset at `onsetFrame`. */
  registerPitchChange(onsetFrame: number): void {
    this.lastOnsetFrame = Math.max(this.lastOnsetFrame, onsetFrame);
  }

  /** Pitch measured for the current note (null if unpitched). */
  setNotePitch(midi: number | null): void {
    this.stableMidi = midi === null ? NaN : midi;
    this.clearCandidate();
  }

  /** Time of the latest accepted onset (frame units). */
  get lastOnset(): number {
    return this.lastOnsetFrame;
  }

  /**
   * Feeds one continuous pitch estimate for the window ending at `frame`.
   * `midi` = NaN when no pitch was found; `oldPitchPresence` = NSDF of the current window at the
   * period of the current note's pitch (0 if unknown); `levelDb` = level of the window.
   */
  processPitch(
    frame: number,
    midi: number,
    clarity: number,
    levelDb: number,
    oldPitchPresence: number
  ): PitchChangeCandidate | null {
    if (levelDb < this.noiseGateDb) {
      if (this.quietSince < -1e11) this.quietSince = frame;
      if (frame - this.quietSince >= this.silenceResetFrames) this.stableMidi = NaN;
    } else {
      this.quietSince = -1e12;
    }
    if (frame < this.suppressUntil) {
      this.clearCandidate();
      return null;
    }
    if (
      levelDb < this.noiseGateDb + PITCH_LEVEL_MARGIN_DB ||
      !(clarity >= PITCH_CLARITY) ||
      !Number.isFinite(midi)
    ) {
      this.miss();
      return null;
    }
    if (Number.isNaN(this.stableMidi)) {
      // Unknown reference (unpitched attack, or the tracker lost the note): adopt it silently.
      this.stableMidi = midi;
      this.clearCandidate();
      return null;
    }
    const d = midi - this.stableMidi;
    const ad = Math.abs(d);
    if (ad < PITCH_SAME_NOTE_SEMITONES) {
      // Same note: follow slow drift (bends / vibrato / tuning) and drop any candidate.
      this.stableMidi += 0.1 * d;
      this.clearCandidate();
      return null;
    }
    if (ad < PITCH_CHANGE_SEMITONES) {
      this.clearCandidate();
      return null;
    }
    for (const k of OCTAVE_LIKE) {
      if (Math.abs(ad - k) < 0.6) {
        this.miss();
        return null;
      }
    }
    if (oldPitchPresence >= OLD_PITCH_PRESENT) {
      // The previous pitch is still clearly periodic: another string ringing, not a new note.
      this.miss();
      return null;
    }

    if (
      this.candActive &&
      Math.abs(midi - this.candSum / this.candCount) <= PITCH_SAME_NOTE_SEMITONES
    ) {
      this.candSum += midi;
      this.candClarity += clarity;
      this.candCount++;
      this.candLast = frame;
      this.misses = 0;
    } else {
      this.candActive = true;
      this.candFirst = frame;
      this.candLast = frame;
      this.candSum = midi;
      this.candClarity = clarity;
      this.candCount = 1;
      this.misses = 0;
    }
    if (this.candLast - this.candFirst >= this.pitchHoldFrames && this.candCount >= 3) {
      const to = this.candSum / this.candCount;
      this.change.firstFrame = this.candFirst;
      this.change.confirmFrame = frame;
      this.change.fromMidi = this.stableMidi;
      this.change.toMidi = to;
      this.change.clarity = this.candClarity / this.candCount;
      this.stableMidi = to;
      this.clearCandidate();
      return this.change;
    }
    return null;
  }

  private miss(): void {
    if (!this.candActive) return;
    this.misses++;
    if (this.misses > PITCH_MAX_MISSES) this.clearCandidate();
  }

  private clearCandidate(): void {
    this.candActive = false;
    this.candCount = 0;
    this.candSum = 0;
    this.candClarity = 0;
    this.misses = 0;
  }
}

/** Median of the first n values (partially sorts `values` in place; n is small). */
function medianOf(values: Float64Array, n: number): number {
  if (n <= 0) return 0;
  for (let i = 1; i < n; i++) {
    const v = values[i];
    let j = i - 1;
    while (j >= 0 && values[j] > v) {
      values[j + 1] = values[j];
      j--;
    }
    values[j + 1] = v;
  }
  const mid = n >> 1;
  return n % 2 === 1 ? values[mid] : 0.5 * (values[mid - 1] + values[mid]);
}
