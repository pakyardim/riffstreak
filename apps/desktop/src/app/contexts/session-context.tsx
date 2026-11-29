import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  computeDailyTotalSeconds,
  type LocalPracticeSession,
  parseServerDailyTotal,
  type ServerDailyTotal,
} from './daily-total';
import { PracticeSessionOutbox } from './practice-session-outbox';
import {
  ANALYSIS_WINDOW_SEC,
  countPracticeMs,
  createSessionId,
  finalSessionDurationMs,
  formatDuration,
  GUITAR_CONFIDENCE_THRESHOLD,
  INTERFACE_GATE_DB,
  localDayKey,
  looksLikeGuitar,
  MIC_ACTIVITY_THRESHOLD_DB,
  PLAYING_INDICATOR_MS,
  shouldEndSession,
  YAMNET_SAMPLE_RATE,
  YAMNET_WINDOW_SAMPLES,
} from './practice-tracker';
import { DATA_MODE } from '../api/data-mode';
import { dataBackend } from '../api/songs-api';
import { useAudioInputControls } from '../audio/audio-input-context';
import {
  LinearResampler,
  meanSquareToDb,
  measureBlock,
  WindowAccumulator,
} from '../audio/audio-utils';
import type { InputSourceKind } from '../audio/audio-types';

export type SessionStatus = 'initializing' | 'listening' | 'sending' | 'error' | 'stopped';

/**
 * Practice-time tracker state. It changes about once a second while playing and otherwise only
 * on status changes; the fast input level is not part of it (read useAudioInputLevel() where it
 * is displayed).
 */
interface SessionContextType {
  status: SessionStatus;
  /** Practice time counted in the current session (published in whole-second steps). */
  totalTimeMs: number;
  /**
   * Practice time of today's sessions (saved or waiting to be saved), excluding the current one.
   * The server's total plus local sessions it does not list yet, each counted once; reloaded from
   * the server whenever the outbox settles a session and when the API is reachable again.
   */
  dailyTotalTimeMs: number;
  mediaStream: MediaStream | null;
  sessionId: string;
  /** How playing is detected: YAMNet on the microphone, or a level gate on the DI signal. */
  sourceKind: InputSourceKind;
  /** Guitar detected within the last couple of seconds. */
  isPlaying: boolean;
  /** Audio input error, if the tracker can't listen. */
  error: string | null;
  startSession: () => void;
  stopSession: () => void;
  formatTime: (ms: number) => string;
}

interface YamnetResponse {
  is_guitar: boolean;
  confidence: number;
}

const TICK_MS = 100;
const DAY_CHECK_MS = 60_000;
/**
 * Unsent sessions (and a daily total that could not be loaded) are retried this often, and on
 * start, on 'online' and after each session.
 */
const RETRY_INTERVAL_MS = 60_000;
/** The running session is persisted this often, so a crash or forced quit loses at most this. */
export const CHECKPOINT_INTERVAL_MS = 5_000;
const MAX_YAMNET_IN_FLIGHT = 2;
const ERROR_LOG_INTERVAL_MS = 30_000;
/** YAMNet (apps/api-ml) runs next to api-hub; the local build checks for a clear pitch instead. */
const USE_YAMNET = DATA_MODE === 'server';

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const SessionContext = createContext<SessionContextType | undefined>(undefined);

/**
 * Practice-time tracker. Listens to the shared audio input continuously and counts the time you
 * play guitar:
 * - microphone: ~0.5 s windows above -50 dBFS are classified by YAMNet (server data mode: Tauri
 *   command `stream_audio_chunk`, 44.1 kHz float32) or by a pitch-clarity check (local data
 *   mode, `looksLikeGuitar`);
 * - interface (DI): windows above the noise gate count as playing (no classifier needed).
 * Pauses up to 15 s count; 15 s without detected playing ends the session and saves it.
 *
 * Saving is durable (PracticeSessionOutbox): finished sessions are queued in localStorage until
 * the API confirms them, the running session is checkpointed every few seconds and flushed on
 * pagehide / beforeunload / unmount, and a session left behind by a crash is saved on the next
 * start.
 *
 * While enabled the tracker holds the shared input open; stopping it releases the input, which
 * then closes unless a song take, meter or calibration still uses it (and closes after those).
 */
export const SessionProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const {
    status: inputStatus,
    error: inputError,
    sampleRate,
    subscribe,
    start: startInput,
    acquire: acquireInput,
    stopIfUnused: stopInputIfUnused,
    mediaStream,
    settings,
  } = useAudioInputControls();
  const sourceKind = settings.sourceKind;

  const [outbox] = useState(() => new PracticeSessionOutbox({
        send: (payload, opts) => dataBackend().practiceSessions.save(payload, opts),
      }));
  const [trackerEnabled, setTrackerEnabled] = useState(true);
  const [activity, setActivity] = useState<'listening' | 'sending'>('listening');
  const [totalTimeMs, setTotalTimeMs] = useState(0);
  const [dailyTotalTimeMs, setDailyTotalTimeMs] = useState(0);
  const [sessionId, setSessionId] = useState(createSessionId);
  const [isPlaying, setIsPlaying] = useState(false);

  const trackerEnabledRef = useRef(true);
  const sessionIdRef = useRef(sessionId);
  const totalRef = useRef(0);
  const lastTickRef = useRef(Date.now());
  /** Last time playing was detected or the session (re)started: drives the silence timeout. */
  const lastActiveAudioRef = useRef(Date.now());
  /** Last time guitar playing was detected (YAMNet positive or DI signal above the gate). */
  const lastPlayingRef = useRef(0);
  const lastCheckpointRef = useRef(0);
  const inFlightRef = useRef(0);
  const lastErrorLogRef = useRef(0);
  const dayKeyRef = useRef(localDayKey());
  /** Last `/today` answer. */
  const serverDailyRef = useRef<ServerDailyTotal | null>(null);
  /** Sessions the API confirmed during this run (may be newer than serverDailyRef). */
  const confirmedRef = useRef(new Map<string, LocalPracticeSession>());
  /** The last `/today` request failed: retried with the outbox. */
  const dailyStaleRef = useRef(true);
  const dailyFetchRef = useRef<{ running: boolean; again: boolean }>({
    running: false,
    again: false,
  });

  /** Recomputes today's total from the last server answer and the sessions known locally. */
  const recomputeDailyTotal = useCallback(() => {
    const day = localDayKey();
    for (const [id, confirmed] of confirmedRef.current) {
      if (localDayKey(new Date(confirmed.endedAt)) !== day) {
        confirmedRef.current.delete(id);
      }
    }
    setDailyTotalTimeMs(
      computeDailyTotalSeconds(
        serverDailyRef.current,
        outbox.pending(),
        confirmedRef.current.values(),
        day
      ) * 1000
    );
  }, [outbox]);

  /** Reloads today's total from the server; overlapping calls are coalesced into one more run. */
  const fetchDailyTotal = useCallback(async (): Promise<void> => {
    const state = dailyFetchRef.current;
    if (state.running) {
      state.again = true;
      return;
    }
    state.running = true;
    try {
      do {
        state.again = false;
        const day = localDayKey();
        try {
          const total = await dataBackend().practiceSessions.today(new Date().getTimezoneOffset());
          const parsed = parseServerDailyTotal(total, day);
          if (parsed) {
            serverDailyRef.current = parsed;
            dailyStaleRef.current = false;
          } else {
            dailyStaleRef.current = true;
          }
        } catch (err) {
          dailyStaleRef.current = true;
          console.warn('Failed to fetch daily practice total:', err);
        }
        recomputeDailyTotal();
      } while (state.again);
    } finally {
      state.running = false;
    }
  }, [recomputeDailyTotal]);

  /** Persists the running session so a quit / reload / crash can't lose it. */
  const checkpointSession = useCallback(
    (now: number) => {
      lastCheckpointRef.current = now;
      if (totalRef.current <= 0) {
        return;
      }
      outbox.saveCheckpoint({
        sessionId: sessionIdRef.current,
        durationMs: finalSessionDurationMs(totalRef.current, now, lastPlayingRef.current),
        updatedAt: now,
      });
    },
    [outbox]
  );

  /**
   * Ends the current session: queues it for saving (persisted first, so a failed POST or a quit
   * can't lose it) and starts a new one. `exiting`: the page is going away, send with keepalive.
   */
  const completeAndResetSession = useCallback(
    (exiting = false) => {
      const now = Date.now();
      const endedSessionId = sessionIdRef.current;
      const durationMs = finalSessionDurationMs(totalRef.current, now, lastPlayingRef.current);
      const durationSeconds = Math.round(durationMs / 1000);

      const nextId = createSessionId();
      sessionIdRef.current = nextId;
      setSessionId(nextId);
      totalRef.current = 0;
      setTotalTimeMs(0);
      lastPlayingRef.current = 0;
      lastCheckpointRef.current = now;
      setIsPlaying(false);

      if (durationSeconds > 0) {
        outbox.enqueue({
          sessionId: endedSessionId,
          durationSeconds,
          endedAt: new Date(now).toISOString(),
        });
      }
      // The queued session joins today's total right away (once, also after the server has it).
      recomputeDailyTotal();
      outbox.clearCheckpoint();
      if (exiting) {
        outbox.flushOnExit();
      } else {
        void outbox.flush();
      }
    },
    [outbox, recomputeDailyTotal]
  );

  /** pagehide / beforeunload / unmount: save the running session and send the queue. */
  const flushForExit = useCallback(() => {
    if (trackerEnabledRef.current && totalRef.current > 0) {
      completeAndResetSession(true);
    } else {
      outbox.flushOnExit();
    }
  }, [completeAndResetSession, outbox]);

  // Reconcile today's total with the server whenever the outbox settles a session (confirmed,
  // rejected or dropped) and when the API answers again after being unreachable.
  useEffect(
    () =>
      outbox.subscribe((event) => {
        if (event.type === 'saved') {
          confirmedRef.current.set(event.session.sessionId, event.session);
        }
        recomputeDailyTotal();
        void fetchDailyTotal();
      }),
    [outbox, recomputeDailyTotal, fetchDailyTotal]
  );

  // Startup: save the session a previous run left behind, send anything unsent, then load today's
  // total (after the flush, so fewer sessions are still waiting; each is counted once either way).
  useEffect(() => {
    outbox.recoverCheckpoint();
    recomputeDailyTotal();
    let active = true;
    void outbox.flush().finally(() => {
      if (active) {
        void fetchDailyTotal();
      }
    });
    return () => {
      active = false;
    };
  }, [outbox, fetchDailyTotal, recomputeDailyTotal]);

  // Page lifecycle: checkpoint when hidden, finish + send on exit, retry when back online.
  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        checkpointSession(Date.now());
      }
    };
    const onPageHide = (event: Event): void => {
      if ((event as PageTransitionEvent).persisted) {
        // Kept in the back/forward cache: the page may come back, only checkpoint.
        checkpointSession(Date.now());
        return;
      }
      flushForExit();
    };
    const onOnline = (): void => {
      void outbox.flush();
      void fetchDailyTotal();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', flushForExit);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', flushForExit);
      window.removeEventListener('online', onOnline);
      // Provider going away (window teardown, HMR): don't drop the running session.
      flushForExit();
    };
  }, [checkpointSession, fetchDailyTotal, flushForExit, outbox]);

  // The tracker holds the shared input open while enabled (and opens it when it is idle).
  useEffect(() => {
    if (!trackerEnabled) {
      return undefined;
    }
    return acquireInput();
  }, [trackerEnabled, acquireInput]);

  useEffect(() => {
    if (trackerEnabled && inputStatus === 'idle') {
      void startInput();
    }
  }, [trackerEnabled, inputStatus, startInput]);

  // Stopping the tracker closes the input now unless a take / meter still uses it. This runs after
  // the commit's cleanups, i.e. after the tracker's hold and block listener were released.
  useEffect(() => {
    if (!trackerEnabled) {
      stopInputIfUnused();
    }
  }, [trackerEnabled, stopInputIfUnused]);

  // Clock: counts practice time from real elapsed time; one interval for the provider's lifetime.
  useEffect(() => {
    lastTickRef.current = Date.now();
    let lastDayCheck = Date.now();
    let lastRetry = Date.now();
    let publishedSecond = Math.floor(totalRef.current / 1000);
    const timer = setInterval(() => {
      const now = Date.now();
      const lastTick = lastTickRef.current;
      lastTickRef.current = now;

      if (now - lastDayCheck >= DAY_CHECK_MS) {
        lastDayCheck = now;
        const day = localDayKey();
        if (day !== dayKeyRef.current) {
          dayKeyRef.current = day;
          recomputeDailyTotal();
          void fetchDailyTotal();
        }
      }
      if (now - lastRetry >= RETRY_INTERVAL_MS) {
        lastRetry = now;
        if (outbox.pending().length > 0) {
          void outbox.flush();
        }
        if (dailyStaleRef.current) {
          void fetchDailyTotal();
        }
      }

      if (!trackerEnabledRef.current) {
        return;
      }
      setIsPlaying(
        lastPlayingRef.current > 0 && now - lastPlayingRef.current < PLAYING_INDICATOR_MS
      );
      if (shouldEndSession(now, lastActiveAudioRef.current, totalRef.current)) {
        completeAndResetSession();
        publishedSecond = 0;
        return;
      }
      const added = countPracticeMs(lastTick, now, lastPlayingRef.current);
      if (added > 0) {
        totalRef.current += added;
        // Displays show whole seconds: publish once per second, not on every 100 ms tick.
        const second = Math.floor(totalRef.current / 1000);
        if (second !== publishedSecond) {
          publishedSecond = second;
          setTotalTimeMs(totalRef.current);
        }
      } else if (totalRef.current === 0) {
        publishedSecond = 0;
      }
      if (totalRef.current > 0 && now - lastCheckpointRef.current >= CHECKPOINT_INTERVAL_MS) {
        checkpointSession(now);
      }
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [checkpointSession, completeAndResetSession, fetchDailyTotal, outbox, recomputeDailyTotal]);

  // Audio analysis: ~0.5 s windows of the processed input.
  useEffect(() => {
    if (!trackerEnabled || !sampleRate) {
      return;
    }
    const inTauri = isTauri();

    const logError = (message: string, err: unknown): void => {
      const now = Date.now();
      if (now - lastErrorLogRef.current >= ERROR_LOG_INTERVAL_MS) {
        lastErrorLogRef.current = now;
        console.error(message, err);
      }
    };

    const classify = (chunk: Float32Array): void => {
      if (!USE_YAMNET) {
        if (looksLikeGuitar(chunk, YAMNET_SAMPLE_RATE)) {
          const now = Date.now();
          lastPlayingRef.current = now;
          lastActiveAudioRef.current = now;
        }
        return;
      }
      if (!inTauri || inFlightRef.current >= MAX_YAMNET_IN_FLIGHT) {
        return;
      }
      inFlightRef.current++;
      invoke<YamnetResponse>('stream_audio_chunk', {
        buffer: Array.from(chunk),
        sessionId: sessionIdRef.current,
      })
        .then((res) => {
          if (res?.is_guitar && res.confidence > GUITAR_CONFIDENCE_THRESHOLD) {
            // Only guitar keeps the session alive: a fan, TV or conversation must not hold it
            // open (and keep its time unsaved) indefinitely.
            const now = Date.now();
            lastPlayingRef.current = now;
            lastActiveAudioRef.current = now;
          }
        })
        .catch((err: unknown) => logError('Guitar detection (stream_audio_chunk) failed:', err))
        .finally(() => {
          inFlightRef.current--;
        });
    };

    let handleBlock: (block: Float32Array) => void;
    if (sourceKind === 'microphone') {
      // YAMNet service expects 44.1 kHz float32.
      const resampler = new LinearResampler(sampleRate, YAMNET_SAMPLE_RATE);
      const accumulator = new WindowAccumulator(YAMNET_WINDOW_SAMPLES);
      handleBlock = (block) => {
        for (const chunk of accumulator.push(resampler.process(block))) {
          const { sumSquares } = measureBlock(chunk);
          const db = meanSquareToDb(sumSquares / chunk.length);
          if (db > MIC_ACTIVITY_THRESHOLD_DB) {
            setActivity('sending');
            classify(chunk);
          } else {
            setActivity('listening');
          }
        }
      };
    } else {
      const accumulator = new WindowAccumulator(Math.round(sampleRate * ANALYSIS_WINDOW_SEC));
      handleBlock = (block) => {
        for (const chunk of accumulator.push(block)) {
          const { sumSquares } = measureBlock(chunk);
          const db = meanSquareToDb(sumSquares / chunk.length);
          if (db > INTERFACE_GATE_DB) {
            const now = Date.now();
            lastActiveAudioRef.current = now;
            lastPlayingRef.current = now;
          }
        }
      };
      setActivity('listening');
    }

    const unsubscribe = subscribe((block) => handleBlock(block));
    return () => {
      unsubscribe();
      setActivity('listening');
    };
  }, [trackerEnabled, sampleRate, sourceKind, subscribe]);

  const startSession = useCallback(() => {
    if (trackerEnabledRef.current) {
      return;
    }
    const nextId = createSessionId();
    sessionIdRef.current = nextId;
    setSessionId(nextId);
    totalRef.current = 0;
    setTotalTimeMs(0);
    lastPlayingRef.current = 0;
    lastActiveAudioRef.current = Date.now();
    lastTickRef.current = Date.now();
    trackerEnabledRef.current = true;
    setTrackerEnabled(true);
    void startInput();
  }, [startInput]);

  const stopSession = useCallback(() => {
    if (!trackerEnabledRef.current) {
      return;
    }
    if (totalRef.current > 0) {
      completeAndResetSession();
    }
    trackerEnabledRef.current = false;
    setTrackerEnabled(false);
    setIsPlaying(false);
    // The input is released (and closed when unused) by the effects above.
  }, [completeAndResetSession]);

  let status: SessionStatus;
  if (!trackerEnabled) {
    status = 'stopped';
  } else if (inputStatus === 'error') {
    status = 'error';
  } else if (inputStatus !== 'running') {
    status = 'initializing';
  } else {
    status = activity;
  }

  const value = useMemo<SessionContextType>(
    () => ({
      status,
      totalTimeMs,
      dailyTotalTimeMs,
      mediaStream,
      sessionId,
      sourceKind,
      isPlaying,
      error: inputStatus === 'error' ? inputError : null,
      startSession,
      stopSession,
      formatTime: formatDuration,
    }),
    [
      status,
      totalTimeMs,
      dailyTotalTimeMs,
      mediaStream,
      sessionId,
      sourceKind,
      isPlaying,
      inputStatus,
      inputError,
      startSession,
      stopSession,
    ]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
};

export const useSession = (): SessionContextType => {
  const context = useContext(SessionContext);
  if (context === undefined) {
    throw new Error('useSession must be used within a SessionProvider');
  }
  return context;
};
