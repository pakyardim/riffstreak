/**
 * Latency calibration score: a steady pulse of quarter notes on the open low E string.
 * The calibration screen plays it, the user plays along, and the mean offset between
 * expected and detected onsets becomes the latency compensation.
 */
import * as alphaTab from '@coderline/alphatab';

import {
  addStringNote,
  addTempoAutomation,
  appendBar,
  appendBeat,
  appendMasterBar,
  createScore,
  createTrack,
} from './model-builder';
import { STANDARD_TUNINGS } from './tuning';

const MIN_BPM = 30;
const MAX_BPM = 300;
const MAX_BARS = 64;
/** General MIDI "Electric Guitar (clean)": a clear attack that is easy to play along to. */
const CALIBRATION_PROGRAM = 27;

/**
 * One guitar track (standard tuning), 4/4, `bars` bars of quarter notes on string 1 fret 0
 * (open low E), tempo `bpm` (default 80 bpm, 6 bars). Out-of-range arguments are clamped
 * (bpm 30..300, bars 1..64).
 */
export function buildCalibrationScore(bpm = 80, bars = 6): alphaTab.model.Score {
  const tempo = clamp(Number.isFinite(bpm) ? bpm : 80, MIN_BPM, MAX_BPM);
  const barCount = Math.round(clamp(Number.isFinite(bars) ? bars : 6, 1, MAX_BARS));

  const score = createScore('Latency calibration');
  for (let i = 0; i < barCount; i++) {
    const masterBar = appendMasterBar(score, 4, 4);
    if (i === 0) {
      addTempoAutomation(masterBar, 0, tempo);
    }
  }

  const track = createTrack(score, {
    name: 'Calibration',
    shortName: 'Calib.',
    kind: 'stringed',
    program: CALIBRATION_PROGRAM,
    primaryChannel: 0,
    secondaryChannel: 1,
    tuning: STANDARD_TUNINGS.guitar6,
  });
  const staff = track.staves[0];
  const quarter = {
    duration: alphaTab.model.Duration.Quarter,
    dots: 0,
    triplet: false,
    ticks: 960,
  };
  for (let i = 0; i < barCount; i++) {
    const voice = appendBar(staff);
    for (let beatIndex = 0; beatIndex < 4; beatIndex++) {
      const beat = appendBeat(voice, quarter);
      addStringNote(beat, 1, 0);
    }
  }

  score.finish(new alphaTab.Settings());
  return score;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
