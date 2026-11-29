// @vitest-environment jsdom
import React, { act } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVE_SESSION_STORAGE_KEY,
  PENDING_SESSIONS_STORAGE_KEY,
  type PracticeSessionCheckpoint,
  type QueuedPracticeSession,
} from './practice-session-outbox';
import { CHECKPOINT_INTERVAL_MS, SessionProvider, useSession } from './session-context';
import {
  type AudioInputControls,
  AudioInputProvider,
  useAudioInputControls,
} from '../audio/audio-input-context';
import { IDLE_STOP_DELAY_MS } from '../audio/audio-input-engine';
import {
  AUDIO_SETTINGS_STORAGE_KEY,
  DEFAULT_AUDIO_INPUT_SETTINGS,
  type InputSourceKind,
} from '../audio/audio-types';
import { constantBlock, FakeWebAudio } from '../audio/testing/fake-web-audio';
import { PracticeSessionHero } from '../components/practice-session-hero';
import { NavigationProvider } from '../navigation';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
// These tests drive the server data mode (api-hub over fetch, YAMNet over `invoke`).
vi.mock('../api/data-mode', () => ({
  DATA_MODE: 'server',
  API_BASE_URL: 'http://localhost:3000/api',
}));

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const SESSIONS_URL = 'http://localhost:3000/api/practice-sessions';
/** ~ -10 dBFS: above the DI gate and the microphone activity threshold. */
const LOUD = 0.3;

type Session = ReturnType<typeof useSession>;

interface PostedSession {
  sessionId: string;
  durationSeconds: number;
  endedAt: string;
  keepalive: boolean;
}

let session: Session;
let audio: AudioInputControls;
let sessionRenders = 0;

const SessionProbe: React.FC = () => {
  session = useSession();
  sessionRenders++;
  return null;
};

const AudioProbe: React.FC = () => {
  audio = useAudioInputControls();
  return null;
};

/**
 * POST behaviour of the fake API. lost: the session is stored but the answer never arrives;
 * reject: 400.
 */
let postMode: 'ok' | 'offline' | 'hang' | 'lost' | 'reject' = 'ok';
let todayMode: 'ok' | 'offline' = 'ok';
/** Sessions stored by the fake API (sessionId -> seconds); `/today` sums and lists them. */
let stored = new Map<string, number>();
let posted: PostedSession[] = [];

const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (
    url.startsWith(`${SESSIONS_URL}/today?tzOffsetMinutes=`) &&
    url.endsWith('&includeSessionIds=true')
  ) {
    if (todayMode === 'offline') {
      return Promise.reject(new TypeError('Failed to fetch'));
    }
    const body = {
      totalSeconds: [...stored.values()].reduce((sum, seconds) => sum + seconds, 0),
      sessionIds: [...stored.keys()],
    };
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(body),
    } as Response);
  }
  if (url === SESSIONS_URL && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as Omit<PostedSession, 'keepalive'>;
    posted.push({ ...body, keepalive: init.keepalive === true });
    if (postMode === 'offline') {
      return Promise.reject(new TypeError('Failed to fetch'));
    }
    if (postMode === 'hang') {
      return new Promise<Response>(() => undefined);
    }
    if (postMode === 'reject') {
      return Promise.resolve({ ok: false, status: 400 } as Response);
    }
    // Idempotent by sessionId, like api-hub: a resend gets 200 and changes nothing.
    const duplicate = stored.has(body.sessionId);
    if (!duplicate) {
      stored.set(body.sessionId, body.durationSeconds);
    }
    if (postMode === 'lost') {
      return Promise.reject(new TypeError('Failed to fetch'));
    }
    return Promise.resolve({ ok: true, status: duplicate ? 200 : 201 } as Response);
  }
  return Promise.reject(new Error(`unexpected request ${url}`));
});

function todayRequests(): number {
  return fetchMock.mock.calls.filter(([input]) => String(input).includes('/today?')).length;
}

let fake: FakeWebAudio;
let root: Root | null = null;
let frame = 0;

function useSourceKind(sourceKind: InputSourceKind): void {
  localStorage.setItem(
    AUDIO_SETTINGS_STORAGE_KEY,
    JSON.stringify({ ...DEFAULT_AUDIO_INPUT_SETTINGS, sourceKind })
  );
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mount(): Promise<void> {
  const container = document.createElement('div');
  root = createRoot(container);
  act(() => {
    root?.render(
      <AudioInputProvider>
        <SessionProvider>
          <SessionProbe />
          <AudioProbe />
        </SessionProvider>
      </AudioInputProvider>
    );
  });
  await advance(0);
}

function unmount(): void {
  act(() => root?.unmount());
  root = null;
}

/** Feeds the input with a constant signal in 100 ms blocks while the clock runs. */
async function feed(seconds: number, amplitude: number): Promise<void> {
  const blockLength = fake.sampleRate / 10;
  for (let i = 0; i < seconds * 10; i++) {
    await act(async () => {
      fake.captureNode.emitBlock(constantBlock(blockLength, amplitude), frame);
      frame += blockLength;
      await vi.advanceTimersByTimeAsync(100);
    });
  }
}

function storedQueue(): QueuedPracticeSession[] {
  return JSON.parse(localStorage.getItem(PENDING_SESSIONS_STORAGE_KEY) ?? '[]');
}

function storedCheckpoint(): PracticeSessionCheckpoint | null {
  return JSON.parse(localStorage.getItem(ACTIVE_SESSION_STORAGE_KEY) ?? 'null');
}

describe('SessionProvider', () => {
  beforeEach(() => {
    actEnv.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    vi.setSystemTime(new Date('2026-11-26T10:00:00.000Z'));
    localStorage.clear();
    fake = new FakeWebAudio().install();
    frame = 0;
    postMode = 'ok';
    todayMode = 'ok';
    stored = new Map();
    posted = [];
    sessionRenders = 0;
    fetchMock.mockClear();
    vi.mocked(invoke).mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    if (root) {
      unmount();
    }
    fake.uninstall();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    localStorage.clear();
  });

  describe('saving practice time', () => {
    beforeEach(() => useSourceKind('interface'));

    it('saves the running session with a keepalive request when the window closes', async () => {
      postMode = 'hang'; // the page dies before the answer arrives
      await mount();
      expect(audio.status).toBe('running');
      await feed(30, LOUD);
      const playedSessionId = session.sessionId;

      act(() => {
        window.dispatchEvent(new Event('beforeunload'));
        window.dispatchEvent(new Event('pagehide'));
      });

      const sends = posted.filter((p) => p.sessionId === playedSessionId);
      expect(sends).toHaveLength(1);
      expect(sends[0].keepalive).toBe(true);
      expect(sends[0].durationSeconds).toBeGreaterThanOrEqual(29);
      expect(sends[0].durationSeconds).toBeLessThanOrEqual(30);
      // Unconfirmed, so still queued for the next start.
      expect(storedQueue().map((s) => s.sessionId)).toEqual([playedSessionId]);
    });

    it('checkpoints the running session and saves it on the next start after a crash', async () => {
      postMode = 'offline';
      await mount();
      await feed(12, LOUD);
      const playedSessionId = session.sessionId;
      const checkpoint = storedCheckpoint();
      expect(checkpoint?.sessionId).toBe(playedSessionId);
      expect(checkpoint?.durationMs).toBeGreaterThanOrEqual(10_000 - CHECKPOINT_INTERVAL_MS);

      // Crash / forced quit: none of the exit handlers run, so storage stays as it is now.
      const snapshot = { ...localStorage };
      unmount();
      localStorage.clear();
      for (const [key, value] of Object.entries(snapshot)) {
        localStorage.setItem(key, value);
      }
      expect(storedQueue()).toEqual([]);

      postMode = 'ok';
      posted = [];
      const recoveredSeconds = Math.round((checkpoint?.durationMs ?? 0) / 1000);
      await mount();
      await advance(0);

      expect(posted.map((p) => p.sessionId)).toEqual([playedSessionId]);
      expect(posted[0].durationSeconds).toBe(Math.round((checkpoint?.durationMs ?? 0) / 1000));
      expect(storedQueue()).toEqual([]);
      expect(storedCheckpoint()).toBeNull();
      // Today's total is loaded after the flush, so it includes the recovered session once.
      expect(stored.get(playedSessionId)).toBe(recoveredSeconds);
      expect(session.dailyTotalTimeMs).toBe(recoveredSeconds * 1000);
    });

    it('keeps a session whose save failed and retries it later', async () => {
      postMode = 'offline';
      await mount();
      await feed(20, LOUD);
      const playedSessionId = session.sessionId;

      act(() => session.stopSession());
      expect(posted.map((p) => p.sessionId)).toEqual([playedSessionId]);
      expect(storedQueue().map((s) => s.sessionId)).toEqual([playedSessionId]);
      // Still counted in today's total while it waits.
      expect(session.dailyTotalTimeMs).toBeGreaterThanOrEqual(19_000);

      postMode = 'ok';
      await advance(60_000);
      expect(posted.filter((p) => p.sessionId === playedSessionId)).toHaveLength(2);
      expect(storedQueue()).toEqual([]);
    });

    it('does not count a queued session twice once the server has it (lost answer)', async () => {
      stored.set('earlier0', 300);
      await mount();
      expect(session.dailyTotalTimeMs).toBe(300_000);

      postMode = 'lost';
      await feed(20, LOUD);
      const playedSessionId = session.sessionId;
      act(() => session.stopSession());
      await advance(0);
      const playedMs = (stored.get(playedSessionId) ?? 0) * 1000;
      expect(playedMs).toBeGreaterThanOrEqual(19_000);
      // Stored on the server, but still queued here because the answer was lost.
      expect(storedQueue().map((s) => s.sessionId)).toEqual([playedSessionId]);
      expect(session.dailyTotalTimeMs).toBe(300_000 + playedMs);

      // Reloading today's total (server total already includes it) must not add it again.
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      await advance(0);
      expect(storedQueue().map((s) => s.sessionId)).toEqual([playedSessionId]);
      expect(session.dailyTotalTimeMs).toBe(300_000 + playedMs);

      // The retry gets the idempotent 200: confirmed, reconciled, still counted once.
      postMode = 'ok';
      const before = todayRequests();
      await advance(60_000);
      expect(storedQueue()).toEqual([]);
      expect(todayRequests()).toBeGreaterThan(before);
      expect(session.dailyTotalTimeMs).toBe(300_000 + playedMs);
    });

    it("takes a session the API rejected back out of today's total", async () => {
      stored.set('earlier0', 120);
      postMode = 'reject';
      await mount();
      await feed(20, LOUD);
      const before = todayRequests();
      act(() => session.stopSession());
      // Counted while queued...
      expect(session.dailyTotalTimeMs).toBeGreaterThanOrEqual(120_000 + 19_000);
      await advance(0);
      // ...and removed (and reloaded from the server) once the API rejected it.
      expect(storedQueue()).toEqual([]);
      expect(todayRequests()).toBeGreaterThan(before);
      expect(session.dailyTotalTimeMs).toBe(120_000);
    });

    it("reloads today's total when the API becomes reachable again", async () => {
      stored.set('earlier0', 600);
      postMode = 'offline';
      todayMode = 'offline';
      await mount();
      expect(session.dailyTotalTimeMs).toBe(0);
      await feed(20, LOUD);
      const playedSessionId = session.sessionId;
      act(() => session.stopSession());
      const queuedMs = (storedQueue()[0]?.durationSeconds ?? 0) * 1000;
      expect(queuedMs).toBeGreaterThanOrEqual(19_000);
      expect(session.dailyTotalTimeMs).toBe(queuedMs);

      postMode = 'ok';
      todayMode = 'ok';
      await advance(60_000);
      expect(stored.has(playedSessionId)).toBe(true);
      expect(storedQueue()).toEqual([]);
      expect(session.dailyTotalTimeMs).toBe(600_000 + queuedMs);
    });

    it("retries loading today's total even when nothing is queued", async () => {
      stored.set('earlier0', 900);
      todayMode = 'offline';
      await mount();
      expect(session.dailyTotalTimeMs).toBe(0);

      todayMode = 'ok';
      await advance(60_000);
      expect(session.dailyTotalTimeMs).toBe(900_000);
    });

    it('re-renders session consumers about once a second while playing, not every tick', async () => {
      await mount();
      await feed(1, LOUD);
      const before = sessionRenders;
      await feed(5, LOUD);
      expect(sessionRenders - before).toBeLessThanOrEqual(7);
    });
  });

  describe('microphone mode', () => {
    beforeEach(() => {
      useSourceKind('microphone');
      (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    });

    it('ends and saves the session after 15 s without guitar even if the room stays loud', async () => {
      let guitar = true;
      vi.mocked(invoke).mockImplementation(() =>
        Promise.resolve({ is_guitar: guitar, confidence: 0.9 })
      );
      await mount();
      await feed(20, LOUD);
      const playedSessionId = session.sessionId;
      expect(posted).toHaveLength(0);

      // Guitar put down, but a fan / TV keeps the room above the activity threshold.
      guitar = false;
      await feed(17, LOUD);
      expect(posted.map((p) => p.sessionId)).toEqual([playedSessionId]);
      expect(posted[0].durationSeconds).toBeGreaterThanOrEqual(19);
      expect(posted[0].durationSeconds).toBeLessThanOrEqual(20);
    });
  });

  describe('shared input ownership', () => {
    it('keeps the input open while the tracker runs and closes it when stopped', async () => {
      await mount();
      await advance(IDLE_STOP_DELAY_MS * 4);
      expect(audio.status).toBe('running');
      const stream = fake.stream;

      act(() => session.stopSession());
      expect(session.status).toBe('stopped');
      expect(audio.status).toBe('idle');
      expect(stream.stopped).toBe(true);
    });

    it('closes an input a song take opened after the tracker was stopped once the take is over', async () => {
      await mount();
      act(() => session.stopSession());
      expect(audio.status).toBe('idle');

      // A song take (or calibration / Settings) starts the shared input and analyses its blocks.
      let unsubscribe: () => void = () => undefined;
      await act(async () => {
        await audio.start();
        unsubscribe = audio.subscribe(() => undefined);
      });
      expect(audio.status).toBe('running');
      await advance(IDLE_STOP_DELAY_MS * 4);
      expect(audio.status).toBe('running');

      // Take finished, page left: nothing uses the input any more.
      act(() => unsubscribe());
      await advance(IDLE_STOP_DELAY_MS);
      expect(audio.status).toBe('idle');
      expect(fake.stream.stopped).toBe(true);
      expect(session.status).toBe('stopped');
    });
  });

  describe('dashboard hero', () => {
    it('shows the live input level without keeping the input open once stopped', async () => {
      useSourceKind('interface');
      // jsdom has no canvas: the visualiser then stays idle.
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      const container = document.createElement('div');
      root = createRoot(container);
      act(() => {
        root?.render(
          <NavigationProvider initialRoute={{ name: 'dashboard' }}>
            <AudioInputProvider>
              <SessionProvider>
                <PracticeSessionHero />
                <SessionProbe />
                <AudioProbe />
              </SessionProvider>
            </AudioInputProvider>
          </NavigationProvider>
        );
      });
      await advance(0);
      await feed(0.1, 0.01); // -40 dBFS
      expect(container.textContent).toContain('-40 dB');

      act(() => session.stopSession());
      expect(audio.status).toBe('idle');
      await advance(IDLE_STOP_DELAY_MS * 2);
      expect(audio.status).toBe('idle');
      expect(container.textContent).toContain('Standby');
      expect(container.textContent).toContain('−∞ dB');
    });
  });

  describe('render cost', () => {
    it('does not re-render session consumers when only the input level changes', async () => {
      useSourceKind('interface');
      await mount();
      await advance(1000);
      const before = sessionRenders;
      // Quiet signal (below the DI gate) whose level changes every 100 ms.
      for (let i = 0; i < 20; i++) {
        await feed(0.1, i % 2 === 0 ? 0.001 : 0.003);
      }
      expect(sessionRenders).toBe(before);
    });
  });
});
