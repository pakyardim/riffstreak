/**
 * Practice-session fixes checked against the real alphaTab 1.9 synthesizer and renderer
 * (headless: a fake audio output that is pumped by hand, the SVG render engine).
 */
import * as alphaTab from '@coderline/alphatab';
import { buildReference, sliceReference } from '@riffstreak/practice-engine';
import { describe, expect, it } from 'vitest';
import { allowedSettingsPatch, isSpeedLocked } from './practice-utils';
import {
  resetPlayerAfterAbortedCountIn,
  resolveStartTick,
  START_TIMEOUT_SLACK_SEC,
  startTimeoutSec,
} from './session-helpers';
import { staveProfileForTrack } from './stave-profile';
import type { CountInPlayer } from './session-helpers';

const SAMPLE_RATE = 44100;

function loadTex(tex: string): alphaTab.model.Score {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, new alphaTab.Settings());
  return importer.readScore();
}

class Emitter<T = void> {
  private listeners: Array<(arg: T) => void> = [];
  on(listener: (arg: T) => void): () => void {
    this.listeners.push(listener);
    return () => this.off(listener);
  }
  off(listener: (arg: T) => void): void {
    this.listeners = this.listeners.filter((l) => l !== listener);
  }
  trigger(arg: T): void {
    for (const l of [...this.listeners]) {
      l(arg);
    }
  }
}

/** ISynthOutput that only counts samples; `pump` plays them back in 10 ms steps. */
class FakeOutput implements alphaTab.synth.ISynthOutput {
  readonly sampleRate = SAMPLE_RATE;
  readonly ready = new Emitter();
  readonly samplesPlayed = new Emitter<number>();
  readonly sampleRequest = new Emitter();
  queued = 0;
  open(): void {
    setTimeout(() => this.ready.trigger(), 0);
  }
  play(): void {
    // driven by pump()
  }
  pause(): void {
    // driven by pump()
  }
  destroy(): void {
    // nothing to release
  }
  activate(): void {
    // nothing to activate
  }
  resetSamples(): void {
    this.queued = 0;
  }
  addSamples(samples: Float32Array): void {
    this.queued += samples.length / 2;
  }
  enumerateOutputDevices(): Promise<alphaTab.synth.ISynthOutputDevice[]> {
    return Promise.resolve([]);
  }
  setOutputDevice(): Promise<void> {
    return Promise.resolve();
  }
  getOutputDevice(): Promise<alphaTab.synth.ISynthOutputDevice | null> {
    return Promise.resolve(null);
  }
}

interface Player {
  synth: alphaTab.synth.AlphaSynth;
  midi: alphaTab.midi.MidiFile;
  /** Plays `ms` of audio (stops early when `until` returns true). Returns the ms played. */
  pump(ms: number, until?: () => boolean): number;
  /** The api surface `resetPlayerAfterAbortedCountIn` uses, mapped onto the bare synth. */
  api: CountInPlayer;
}

async function createPlayer(score: alphaTab.model.Score): Promise<Player> {
  const settings = new alphaTab.Settings();
  const midi = new alphaTab.midi.MidiFile();
  new alphaTab.midi.MidiFileGenerator(
    score,
    settings,
    new alphaTab.midi.AlphaSynthMidiFileHandler(midi)
  ).generate();
  const out = new FakeOutput();
  const synth = new alphaTab.synth.AlphaSynth(out, 500);
  await new Promise((resolve) => setTimeout(resolve, 5));
  synth.loadMidiFile(midi);
  const pump = (ms: number, until?: () => boolean): number => {
    const step = SAMPLE_RATE / 100;
    let played = 0;
    while (played < ms && !until?.()) {
      while (out.queued < 4096) {
        const before = out.queued;
        out.sampleRequest.trigger();
        if (out.queued === before) {
          break;
        }
      }
      out.queued = Math.max(0, out.queued - step);
      out.samplesPlayed.trigger(step);
      played += 10;
    }
    return played;
  };
  const api: CountInPlayer = {
    get countInVolume() {
      return synth.countInVolume;
    },
    set countInVolume(v: number) {
      synth.countInVolume = v;
    },
    get playbackRange() {
      return synth.playbackRange;
    },
    set playbackRange(v) {
      synth.playbackRange = v;
    },
    loadMidiForScore: () => synth.loadMidiFile(midi),
  };
  return { synth, midi, pump, api };
}

/**
 * Subscribes to the synth's position reports. alphaTab only reports positions of the song itself
 * (not of the count-in); its emitters also fire once on subscription with the cached position,
 * which is skipped here.
 */
function onSongPosition(p: Player, listener: (tick: number) => void): () => void {
  let registering = true;
  const off = p.synth.positionChanged.on((e) => {
    if (!registering) {
      listener(e.currentTick);
    }
  });
  registering = false;
  return off;
}

/** Seconds from play() until the song itself starts. */
function measureCountInSec(p: Player, startTick: number, speed: number): number {
  p.synth.playbackSpeed = speed;
  p.synth.tickPosition = startTick;
  p.synth.countInVolume = 1;
  p.synth.play();
  let started = false;
  const off = onSongPosition(p, () => {
    started = true;
  });
  const ms = p.pump(120_000, () => started);
  off();
  return ms / 1000;
}

const QUARTERS = (bars: number, bpm: number): string =>
  `\\tempo ${bpm} . :4 ${Array.from({ length: bars }, () => '0.6 0.6 0.6 0.6').join(' | ')}`;

describe('start tick (alphaTab reports positions one tick late)', () => {
  const score = loadTex(
    `\\tempo 120 . :16 ${Array.from({ length: 2 }, () => Array(16).fill('0.6').join(' ')).join(' | ')}`
  );
  const ref = buildReference(score, 0);

  it('starts an untouched song at tick 0, so the first note is part of the take', async () => {
    const p = await createPlayer(score);
    // loadMidiFile seeks to 0 and alphaTab reports tick 1.
    expect(p.synth.tickPosition).toBe(1);
    const start = resolveStartTick(p.synth.tickPosition, ref, null);
    expect(start).toBe(0);
    const events = sliceReference(ref, { startTick: start, endTick: ref.totalTicks });
    expect(events[0].id).toBe(0);
  });

  it('starts on the clicked note and does not creep one tick per take', async () => {
    const p = await createPlayer(score);
    const clicked = ref.events[5];
    p.synth.tickPosition = clicked.tick; // what click-to-seek does
    expect(p.synth.tickPosition).toBe(clicked.tick + 1);
    let start = resolveStartTick(p.synth.tickPosition, ref, null);
    expect(start).toBe(clicked.tick);
    for (let take = 0; take < 3; take++) {
      // finishSession puts the cursor back on the take's start; the next take reads it again.
      p.synth.tickPosition = start;
      start = resolveStartTick(p.synth.tickPosition, ref, null);
    }
    expect(start).toBe(clicked.tick);
    expect(sliceReference(ref, { startTick: start, endTick: ref.totalTicks })[0]).toBe(clicked);
  });

  it('keeps a cursor on the last note instead of restarting from the beginning', async () => {
    const p = await createPlayer(score);
    const last = ref.events[ref.events.length - 1];
    p.synth.tickPosition = last.tick;
    expect(resolveStartTick(p.synth.tickPosition, ref, null)).toBe(last.tick);
  });
});

describe('start timeout covers alphaTab count-ins', () => {
  const cases: Array<{ label: string; tex: string; startTick: number; speed: number }> = [
    {
      label: '4/4 60 bpm, beat 4, 25 %',
      tex: QUARTERS(3, 60),
      startTick: 3840 + 2880,
      speed: 0.25,
    },
    { label: '4/4 60 bpm, beat 4, 40 %', tex: QUARTERS(3, 60), startTick: 3840 + 2880, speed: 0.4 },
    { label: '4/4 60 bpm, beat 1, 25 %', tex: QUARTERS(3, 60), startTick: 3840, speed: 0.25 },
    {
      label: '2/2 100 bpm, beat 2, 30 %',
      tex: '\\tempo 100 \\ts 2 2 . :2 0.6 0.6 | 0.6 0.6 | 0.6 0.6',
      startTick: 3840 + 1920,
      speed: 0.3,
    },
    {
      label: '6/8 80 bpm, 6th eighth, 25 %',
      tex: '\\tempo 80 \\ts 6 8 . :8 0.6 0.6 0.6 0.6 0.6 0.6 | 0.6 0.6 0.6 0.6 0.6 0.6 | 0.6 0.6 0.6 0.6 0.6 0.6',
      startTick: 2880 + 5 * 480,
      speed: 0.25,
    },
  ];

  for (const c of cases) {
    it(`does not abort during the count-in (${c.label})`, async () => {
      const score = loadTex(c.tex);
      const ref = buildReference(score, 0);
      const p = await createPlayer(score);
      const countInSec = measureCountInSec(p, c.startTick, c.speed);
      const timeout = startTimeoutSec(ref, c.startTick, c.speed);
      // At least half of the slack must remain for worklet start-up and buffering.
      expect(countInSec).toBeLessThan(timeout - START_TIMEOUT_SLACK_SEC / 2);
    });
  }

  it('the old one-bar-of-quarters bound was too short for a slow take started on beat 4', async () => {
    const score = loadTex(QUARTERS(3, 60));
    const p = await createPlayer(score);
    const countInSec = measureCountInSec(p, 3840 + 2880, 0.25);
    const oldTimeout = (4 * 60) / 60 / 0.25 + 6;
    expect(countInSec).toBeGreaterThan(oldTimeout);
  });
});

describe('stopping a take during its count-in', () => {
  const score = loadTex(QUARTERS(5, 120));
  const start = 2 * 3840; // bar 3

  /** Plays a take from `start`; returns the ticks of notes from BEFORE the start that sounded. */
  function nextTakeEarlyNotes(p: Player): number[] {
    p.synth.tickPosition = start;
    const early: number[] = [];
    p.synth.midiEventsPlayedFilter = [alphaTab.midi.MidiEventType.NoteOn];
    const off = p.synth.midiEventsPlayed.on((e) => {
      for (const ev of e.events) {
        if (ev.tick < start) {
          early.push(ev.tick);
        }
      }
    });
    p.synth.countInVolume = 1;
    p.synth.play();
    let started = false;
    const offPos = onSongPosition(p, () => {
      started = true;
    });
    p.pump(10_000, () => started);
    p.pump(300);
    off();
    offPos();
    p.synth.stop();
    return early;
  }

  function stopDuringCountIn(p: Player): void {
    p.synth.tickPosition = start;
    p.synth.countInVolume = 1;
    p.synth.play();
    p.pump(800);
    p.synth.stop();
  }

  it('alphaTab alone replays every note before the start point on the next take', async () => {
    const p = await createPlayer(score);
    stopDuringCountIn(p);
    expect(nextTakeEarlyNotes(p).length).toBeGreaterThan(1);
  });

  it('after resetting the sequencer the next take starts cleanly', async () => {
    const p = await createPlayer(score);
    stopDuringCountIn(p);
    expect(resetPlayerAfterAbortedCountIn(p.api)).toBe(true);
    expect(nextTakeEarlyNotes(p)).toEqual([]);
  });

  it('keeps the loop range across the reset', async () => {
    const p = await createPlayer(score);
    p.synth.playbackRange = { startTick: start, endTick: start + 3840 - 1 };
    stopDuringCountIn(p);
    resetPlayerAfterAbortedCountIn(p.api);
    expect(p.synth.playbackRange?.startTick).toBe(start);
    expect(p.synth.playbackRange?.endTick).toBe(start + 3840 - 1);
    expect(nextTakeEarlyNotes(p)).toEqual([]);
  });

  it('does nothing when count-in is off (the sequencer never left the song)', async () => {
    const p = await createPlayer(score);
    p.synth.countInVolume = 0;
    expect(resetPlayerAfterAbortedCountIn(p.api)).toBe(false);
  });
});

describe('speed changes during the count-in', () => {
  it('alphaTab moves the song start when the speed changes mid count-in, so speed is locked', async () => {
    const score = loadTex(QUARTERS(5, 120));
    const start = 2 * 3840;
    const p = await createPlayer(score);
    p.synth.tickPosition = start;
    p.synth.countInVolume = 1;
    p.synth.play();
    p.pump(1500);
    const ticks: number[] = [];
    const off = onSongPosition(p, (tick) => ticks.push(tick));
    p.synth.playbackSpeed = 0.5;
    p.pump(6000, () => ticks.length > 0);
    off();
    // The song did not start where the take starts.
    expect(Math.abs(ticks[0] - start)).toBeGreaterThan(960);

    expect(isSpeedLocked('preparing')).toBe(true);
    expect(isSpeedLocked('count-in')).toBe(true);
    expect(isSpeedLocked('running')).toBe(false);
    expect(isSpeedLocked('idle')).toBe(false);
    expect(allowedSettingsPatch({ speed: 0.5, loopEnabled: true }, 'count-in')).toEqual({
      loopEnabled: true,
    });
    expect(allowedSettingsPatch({ speed: 0.5 }, 'running')).toEqual({ speed: 0.5 });
  });
});

describe('sheet for parts without tablature', () => {
  function renderedBeats(score: alphaTab.model.Score, profile: alphaTab.StaveProfile): number {
    const settings = new alphaTab.Settings();
    settings.core.engine = 'svg';
    settings.display.staveProfile = profile;
    const renderer = new alphaTab.rendering.ScoreRenderer(settings);
    renderer.width = 1000;
    renderer.error.on(() => undefined);
    renderer.renderScore(score, [0]);
    const lookup = renderer.boundsLookup;
    if (!lookup) {
      return 0;
    }
    let beats = 0;
    for (const system of lookup.staffSystems) {
      for (const masterBar of system.bars) {
        for (const bar of masterBar.bars) {
          beats += bar.beats.length;
        }
      }
    }
    return beats;
  }

  const piano = loadTex(
    '\\track "Piano" \\staff {score} \\tuning piano . C4.4 D4 E4 F4 | G4 A4 B4 C5'
  );
  const guitar = loadTex('. 0.6.4 2.6 3.6 0.5 | 2.5 3.5 0.4 2.4');

  it('the Tab profile alone draws nothing for a staff without tuning', () => {
    expect(renderedBeats(piano, alphaTab.StaveProfile.Tab)).toBe(0);
  });

  it('draws a staff without tuning as notation and a stringed staff as tab', () => {
    expect(staveProfileForTrack(piano.tracks[0])).not.toBe(alphaTab.StaveProfile.Tab);
    expect(renderedBeats(piano, staveProfileForTrack(piano.tracks[0]))).toBe(8);
    expect(staveProfileForTrack(guitar.tracks[0])).toBe(alphaTab.StaveProfile.Tab);
    expect(renderedBeats(guitar, staveProfileForTrack(guitar.tracks[0]))).toBe(8);
  });
});
