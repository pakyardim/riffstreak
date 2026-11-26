import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AudioInputEngine,
  type AudioInputEngineState,
  IDLE_STOP_DELAY_MS,
} from './audio-input-engine';
import { DEFAULT_AUDIO_INPUT_SETTINGS } from './audio-types';
import { FakeWebAudio } from './testing/fake-web-audio';

describe('AudioInputEngine', () => {
  let fake: FakeWebAudio;
  let engine: AudioInputEngine;
  let state: Partial<AudioInputEngineState>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    fake = new FakeWebAudio().install();
    state = {};
    engine = new AudioInputEngine(DEFAULT_AUDIO_INPUT_SETTINGS, (patch) => {
      state = { ...state, ...patch };
    });
    engine.attach(false);
  });

  afterEach(() => {
    engine.detach();
    fake.uninstall();
    vi.useRealTimers();
  });

  async function startRunning(): Promise<void> {
    await engine.start();
    expect(state.status).toBe('running');
  }

  describe('now()', () => {
    it('keeps reporting the AudioContext clock while a device relaunch is starting', async () => {
      await startRunning();
      const context = fake.contexts[0];
      context.currentTime = 42.5;
      expect(engine.now()).toBe(42.5);

      // The open interface drops out: the engine reopens it (getUserMedia held pending).
      const gum = fake.holdNextGetUserMedia();
      fake.stream.tracks[0].end();
      expect(state.status).toBe('starting');

      // The context (and its clock) keeps running during the relaunch.
      context.currentTime = 42.8;
      expect(engine.now()).toBe(42.8);

      gum.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(state.status).toBe('running');
      context.currentTime = 43;
      expect(engine.now()).toBe(43);
    });

    it('is 0 before the first start and after detach', async () => {
      expect(engine.now()).toBe(0);
      await startRunning();
      fake.contexts[0].currentTime = 3;
      engine.detach();
      expect(engine.now()).toBe(0);
    });
  });

  describe('input ownership', () => {
    it('stops a running input nobody holds or listens to after the idle delay', async () => {
      await startRunning();
      const stream = fake.stream;
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS - 1);
      expect(state.status).toBe('running');
      await vi.advanceTimersByTimeAsync(1);
      expect(state.status).toBe('idle');
      expect(stream.stopped).toBe(true);
    });

    it('keeps the input open while held and stops it after the last release', async () => {
      const release = engine.acquire();
      await startRunning();
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS * 3);
      expect(state.status).toBe('running');

      release();
      release(); // idempotent
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS);
      expect(state.status).toBe('idle');
    });

    it('keeps the input open while a block listener is subscribed (e.g. a song take)', async () => {
      // Tracker stopped: nothing holds the input. A take starts it and listens to its blocks.
      await startRunning();
      const unsubscribe = engine.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS * 3);
      expect(state.status).toBe('running');

      // Take over, page left: the microphone is released.
      unsubscribe();
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS);
      expect(state.status).toBe('idle');
      expect(fake.stream.stopped).toBe(true);
    });

    it('re-acquiring within the idle delay keeps the input open (page to page navigation)', async () => {
      const release = engine.acquire();
      await startRunning();
      release();
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS / 2);
      const releaseNext = engine.acquire();
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS * 2);
      expect(state.status).toBe('running');
      releaseNext();
    });

    it('stopIfUnused() stops right away only when nothing uses the input', async () => {
      const release = engine.acquire();
      await startRunning();
      expect(engine.stopIfUnused()).toBe(false);
      expect(state.status).toBe('running');

      release();
      expect(engine.stopIfUnused()).toBe(true);
      expect(state.status).toBe('idle');
      expect(engine.stopIfUnused()).toBe(false);
    });

    it('does not stop an input that is still starting (permission prompt open)', async () => {
      const gum = fake.holdNextGetUserMedia();
      const started = engine.start();
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS * 2);
      expect(state.status).toBe('starting');
      gum.resolve();
      await started;
      expect(state.status).toBe('running');
      // ...but once running and unused, the grace period applies.
      await vi.advanceTimersByTimeAsync(IDLE_STOP_DELAY_MS);
      expect(state.status).toBe('idle');
    });
  });
});
