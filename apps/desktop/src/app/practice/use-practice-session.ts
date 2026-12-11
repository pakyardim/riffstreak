import { useCallback, useEffect, useRef, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';
import {
  alignOffline,
  buildReport,
  DEFAULT_MATCH_OPTIONS,
  msToTick,
  RealtimeMatcher,
  ScoreFollower,
  sliceReference,
  SongClock,
  tickToMs,
} from '@riffstreak/practice-engine';
import { AttemptSaveController, sharedAttemptOutbox } from './attempt-outbox';
import { EMPTY_LIVE_STATS, mergeLatestResults } from './practice-utils';
import {
  compactReportForSave,
  isFalseStart,
  trimTrailingMisses,
  resetPlayerAfterAbortedCountIn,
  resolveStartTick,
  startTimeoutSec,
} from './session-helpers';
import { FreeRecorder, RealtimePipeline } from './session-pipeline';
import { ApiError, songsApi } from '../api/songs-api';
import { useAudioInputControls } from '../audio/audio-input-context';
import { useOnsetStream } from '../audio/use-onset-stream';
import type { AlphaTabApi } from './alphatab-view';
import type { AttemptSaveUpdate } from './attempt-outbox';
import type { AttemptDto, CreateAttemptRequest } from '../api/songs-api';
import type { AudioInputControls } from '../audio/audio-input-context';
import type {
  DetectedOnset,
  ExpectedEvent,
  ExtraNote,
  LiveStats,
  MatchOptions,
  NoteResult,
  PracticeMode,
  ReferenceTrack,
  SessionReport,
  SongClockOptions,
  TickRange,
} from '@riffstreak/practice-engine';

export type PracticeSessionStatus =
  | 'idle'
  /** Waiting for the shared audio input + analysis worker. */
  | 'preparing'
  /** Playback started, waiting for the song to actually start (count-in). */
  | 'count-in'
  | 'running'
  /** Stopped; waiting for in-flight detections, then evaluating. */
  | 'finishing'
  | 'finished';

export type AttemptSaveState = 'idle' | 'saving' | 'saved' | 'error';

export interface PracticeSessionOutcome {
  mode: PracticeMode;
  reason: 'ended' | 'stopped';
  results: NoteResult[];
  report: SessionReport | null;
}

export interface UsePracticeSessionOptions {
  /** Song the attempt is saved for; null/undefined = do not save (calibration). */
  songId?: string | null;
  reference: ReferenceTrack | null;
  api: AlphaTabApi | null;
  /** alphaTab's synth has its sound font and MIDI loaded. */
  playerReady: boolean;
  mode: PracticeMode;
  speed: number;
  /** Selected section (alphaTab playback range); null = whole song. */
  range: TickRange | null;
  looping: boolean;
  /**
   * Free mode only: start alphaTab playback (metronome click, song muted by the caller)
   * instead of practising in silence.
   */
  freeModePlayback: boolean;
  /**
   * Realtime takes: count in before `api.play()` instead of alphaTab (its backing-track player has
   * no count-in). Resolves to true when the song should start, false when `signal` aborted it.
   */
  countIn?: ((startTick: number, signal: AbortSignal) => Promise<boolean>) | null;
  /**
   * How closely the realtime clock follows the player's positions. The recording's audio element
   * reports a steady position but holds it while it starts (~0.3 s) and after each seek, so it is
   * followed closely; the synth's positions jitter and are smoothed (the default).
   */
  clockOptions?: SongClockOptions;
  /** The player's audio starts late after a play or a seek (see `RealtimePipelineConfig`). */
  audioStart?: { latencySec: number; holdSec: number };
  matchOptions?: Partial<MatchOptions>;
  /** Overrides the calibrated latency from the audio settings (calibration uses 0). */
  latencyOffsetMs?: number;
  /** Save the attempt through the API (default true when `songId` is set). */
  persistAttempt?: boolean;
  /** Build a SessionReport when the session ends (default true). */
  buildReportOnFinish?: boolean;
  /** Every batch of newly judged notes (realtime) or the aligned results (free). */
  onResults?: (results: NoteResult[]) => void;
  onFinished?: (outcome: PracticeSessionOutcome) => void;
}

export interface UsePracticeSessionResult {
  status: PracticeSessionStatus;
  /** preparing / count-in / running / finishing. */
  isActive: boolean;
  liveStats: LiveStats;
  lastResult: NoteResult | null;
  /** beatId -> latest result (latest loop pass wins). Re-read when `resultsVersion` changes. */
  resultsByBeat: ReadonlyMap<number, NoteResult>;
  resultsVersion: number;
  /** Free mode: detections recorded in this take. */
  detectedCount: number;
  /** Free mode: event the score follower thinks the player is at. */
  followerEvent: ExpectedEvent | null;
  /** Loop pass currently played (1-based). */
  pass: number;
  report: SessionReport | null;
  attempt: AttemptDto | null;
  attemptSaveState: AttemptSaveState;
  attemptError: string | null;
  error: string | null;
  notice: string | null;
  /** Analysis worker is running and receiving audio. */
  analysisActive: boolean;
  /** The report on screen has not been saved yet (it is saved only through `saveReport`). */
  reportUnsaved: boolean;
  start(): Promise<void>;
  /** Stop the take and score it (the report is shown, nothing is saved yet). */
  stop(): void;
  /** Throw the live take away: no report, nothing saved. */
  cancel(): void;
  /** Throw the live take (or the report on screen) away and start again from the same spot. */
  restart(): void;
  /** Save the attempt of the report on screen to the history and close the report. */
  saveReport(): void;
  retrySaveAttempt(): void;
  /** Close the report without saving its attempt. */
  dismissReport(): void;
  clearResults(): void;
}

interface RuntimeBase {
  reference: ReferenceTrack;
  mode: PracticeMode;
  opts: MatchOptions;
  startTick: number;
  /** Session section (null = whole song). */
  range: TickRange | null;
  startedAt: string;
  beginSec: number;
  stopSec: number | null;
  latencyMs: number;
  /** Give up when playback has not started this long after `beginSec` (count-in included). */
  startTimeoutSec: number;
}

interface RealtimeRuntime extends RuntimeBase {
  kind: 'realtime';
  pipeline: RealtimePipeline;
  /** The page's own count-in, running until the player starts. */
  countIn?: AbortController;
}

interface FreeRuntime extends RuntimeBase {
  kind: 'free';
  recorder: FreeRecorder;
  events: ExpectedEvent[];
  playback: boolean;
  lastFollowerId: number | null;
}

type Runtime = RealtimeRuntime | FreeRuntime;

interface UiSnapshot {
  stats: LiveStats;
  lastResult: NoteResult | null;
  version: number;
  detected: number;
  followerEvent: ExpectedEvent | null;
  pass: number;
}

const INITIAL_UI: UiSnapshot = {
  stats: EMPTY_LIVE_STATS,
  lastResult: null,
  version: 0,
  detected: 0,
  followerEvent: null,
  pass: 1,
};

/** Free mode ends by itself when the last note was reached and the player went quiet. */
const FREE_AUTO_FINISH_SILENCE_SEC = 2.5;
/** Free mode: when stopped early, keep this many events past the follower position. */
const FREE_STOP_LOOKAHEAD_EVENTS = 4;
const PREPARE_TIMEOUT_MS = 6000;
/** Restart: wait at most this long for alphaTab to report it stopped before playing again. */
const RESTART_WAIT_MS = 1500;

function errorMessage(e: unknown, fallback: string): string {
  if (e instanceof ApiError || e instanceof Error) {
    return e.message || fallback;
  }
  return fallback;
}

/** The take never reached the song: playback was started but its count-in had not finished. */
function stillCountingIn(rt: Runtime): boolean {
  return rt.kind === 'realtime' ? !rt.pipeline.isAnchored : rt.playback && !rt.recorder.started;
}

/**
 * Stop alphaTab after a take and put the cursor back on the take's start. A take stopped during
 * its count-in also resets alphaTab's sequencer (see `resetPlayerAfterAbortedCountIn`).
 */
function stopPlayer(api: AlphaTabApi, rt: Runtime): void {
  if (rt.kind === 'realtime') {
    rt.countIn?.abort();
  }
  // Stop unconditionally: the "playing" state may not have arrived from the synth worker yet.
  const playing = rt.kind === 'realtime' || rt.playback;
  if (playing) {
    api.stop();
    if (stillCountingIn(rt)) {
      resetPlayerAfterAbortedCountIn(api);
    }
  }
  // Back to where the take started (free mode moved the cursor along with the player).
  api.tickPosition = rt.startTick;
}

/**
 * Orchestrates one practice take: audio input + onset analysis, alphaTab playback,
 * realtime matching (SongClock + RealtimeMatcher) or free-mode recording (ScoreFollower +
 * offline alignment), the end-of-session report and saving the attempt.
 *
 * The shared audio input is started if needed but never stopped here, so the practice-time
 * tracker keeps running.
 */
export function usePracticeSession(options: UsePracticeSessionOptions): UsePracticeSessionResult {
  // Level-free view of the shared input: the host page must not re-render ~10x/s for the meter.
  const audio = useAudioInputControls();
  const audioRef = useRef<AudioInputControls>(audio);
  audioRef.current = audio;
  const configRef = useRef(options);
  configRef.current = options;

  const [status, setStatus] = useState<PracticeSessionStatus>('idle');
  const statusRef = useRef<PracticeSessionStatus>('idle');
  const [ui, setUi] = useState<UiSnapshot>(INITIAL_UI);
  const [report, setReport] = useState<SessionReport | null>(null);
  const [attempt, setAttempt] = useState<AttemptDto | null>(null);
  const [attemptSaveState, setAttemptSaveState] = useState<AttemptSaveState>('idle');
  const [attemptError, setAttemptError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Attempt of the report on screen, saved only when the user keeps the take. */
  const pendingSaveRef = useRef<{ songId: string; request: CreateAttemptRequest } | null>(null);
  const [reportUnsaved, setReportUnsaved] = useState(false);
  const restartTimerRef = useRef<number | null>(null);

  const runtimeRef = useRef<Runtime | null>(null);
  const resultsByBeatRef = useRef<Map<number, NoteResult>>(new Map());
  const uiRef = useRef<UiSnapshot>({ ...INITIAL_UI });
  const rafRef = useRef<number | null>(null);
  const finishTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  // Failed saves stay queued in the app-wide outbox (and localStorage) until they reach the API.
  const saveControllerRef = useRef<AttemptSaveController | null>(null);
  if (!saveControllerRef.current) {
    saveControllerRef.current = new AttemptSaveController(
      sharedAttemptOutbox((songId, request) => songsApi.createAttempt(songId, request)),
      (update: AttemptSaveUpdate) => {
        if (!mountedRef.current) {
          return;
        }
        if (update.state === 'saving') {
          setAttemptSaveState('saving');
          setAttemptError(null);
        } else if (update.state === 'saved') {
          setAttempt(update.attempt);
          setAttemptSaveState('saved');
        } else {
          const message = errorMessage(update.error, 'Could not save this attempt.');
          setAttemptError(
            update.queued ? `${message} It will be saved automatically later.` : message
          );
          setAttemptSaveState('error');
        }
      }
    );
  }

  const setPhase = useCallback((next: PracticeSessionStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const flushUi = useCallback(() => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setUi({ ...uiRef.current });
  }, []);

  const scheduleUi = useCallback(() => {
    if (rafRef.current != null) {
      return;
    }
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (mountedRef.current) {
        setUi({ ...uiRef.current });
      }
    });
  }, []);

  const handleResults = useCallback(
    (results: NoteResult[], stats?: LiveStats) => {
      if (results.length === 0) {
        return;
      }
      mergeLatestResults(resultsByBeatRef.current, results);
      const snapshot = uiRef.current;
      snapshot.version += 1;
      snapshot.lastResult = results[results.length - 1];
      if (stats) {
        snapshot.stats = stats;
      }
      configRef.current.onResults?.(results);
      scheduleUi();
    },
    [scheduleUi]
  );

  const onsetHandlerRef = useRef<(onset: DetectedOnset) => void>(() => undefined);
  onsetHandlerRef.current = (onset: DetectedOnset) => {
    const rt = runtimeRef.current;
    if (!rt) {
      return;
    }
    if (rt.kind === 'realtime') {
      const results = rt.pipeline.onOnset(onset);
      if (results.length > 0) {
        handleResults(results, rt.pipeline.liveStats);
      }
      return;
    }
    const pushed = rt.recorder.push(onset);
    if (!pushed) {
      return;
    }
    const snapshot = uiRef.current;
    snapshot.detected = rt.recorder.detections.length;
    if (pushed.currentEventId != null && pushed.currentEventId !== rt.lastFollowerId) {
      rt.lastFollowerId = pushed.currentEventId;
      const event = rt.reference.events[pushed.currentEventId] ?? null;
      snapshot.followerEvent = event;
      const api = configRef.current.api;
      if (event && api && !rt.playback) {
        // Silent free mode: move alphaTab's cursor (and scroll) without playing.
        api.tickPosition = event.tick;
      }
    }
    scheduleUi();
  };
  const handleOnset = useCallback((onset: DetectedOnset) => onsetHandlerRef.current(onset), []);

  const streamEnabled =
    status === 'preparing' ||
    status === 'count-in' ||
    status === 'running' ||
    status === 'finishing';
  const onsetStream = useOnsetStream({ enabled: streamEnabled, onOnset: handleOnset });
  const onsetStreamRef = useRef(onsetStream);
  onsetStreamRef.current = onsetStream;

  const saveAttempt = useCallback((songId: string, request: CreateAttemptRequest) => {
    saveControllerRef.current?.save(songId, request);
  }, []);

  // Send attempts that could not be saved earlier (API was down) once a song is opened.
  const persistsAttempts = Boolean(options.songId) && options.persistAttempt !== false;
  useEffect(() => {
    if (persistsAttempts) {
      void sharedAttemptOutbox((songId, request) =>
        songsApi.createAttempt(songId, request)
      ).flush();
    }
  }, [persistsAttempts]);

  const completeSession = useCallback(
    (reason: 'ended' | 'stopped') => {
      finishTimerRef.current = null;
      const rt = runtimeRef.current;
      runtimeRef.current = null;
      if (!rt || !mountedRef.current) {
        return;
      }
      const cfg = configRef.current;
      const ref = rt.reference;
      try {
        let results: NoteResult[];
        let extras: ExtraNote[];
        let passes = 1;
        let covered: TickRange | null;
        let speed = rt.opts.speed;
        let tempoRatio: number | null = null;
        let anchored = true;

        if (rt.kind === 'realtime') {
          const out = rt.pipeline.finish(reason);
          handleResults(out.newResults, rt.pipeline.liveStats);
          results = out.results;
          extras = out.extras;
          passes = out.passes;
          covered = out.coveredRange;
          speed = out.averageSpeed;
          anchored = out.anchored;
          uiRef.current.stats = rt.pipeline.liveStats;
        } else {
          let events = rt.events;
          if (reason === 'stopped' && events.length > 0) {
            const lastId = rt.recorder.position + FREE_STOP_LOOKAHEAD_EVENTS;
            const cut = events.filter((e) => e.id <= lastId);
            events = cut.length > 0 ? cut : events;
          }
          anchored = rt.recorder.started;
          const detections = rt.recorder.detections;
          if (events.length > 0 && detections.length > 0) {
            const aligned = alignOffline(events, detections, rt.opts);
            results = aligned.results;
            extras = aligned.extras;
            tempoRatio = aligned.tempoRatio;
          } else {
            results = [];
            extras = [];
          }
          const first = events[0];
          const last = events[events.length - 1];
          covered =
            first && last
              ? {
                  startTick: rt.range?.startTick ?? Math.min(rt.startTick, first.tick),
                  endTick:
                    reason === 'ended'
                      ? (rt.range?.endTick ?? ref.totalTicks)
                      : last.tick + Math.max(1, last.durationTicks),
                }
              : null;
          resultsByBeatRef.current.clear();
          handleResults(results);
        }

        // Stopped by hand: the notes the cursor passed after the player went quiet (before
        // pressing Stop) are not counted, neither in the score nor as red marks on the tab.
        if (reason === 'stopped' && cfg.buildReportOnFinish !== false) {
          const trimmed = trimTrailingMisses(results);
          if (trimmed.dropped > 0) {
            results = trimmed.results;
            resultsByBeatRef.current.clear();
            mergeLatestResults(resultsByBeatRef.current, results);
            uiRef.current.version += 1;
            const lastKept = results[results.length - 1];
            const lastEvent = lastKept ? ref.events[lastKept.eventId] : undefined;
            if (covered && lastEvent && passes <= 1) {
              covered = {
                startTick: covered.startTick,
                endTick: Math.min(
                  covered.endTick,
                  lastEvent.tick + Math.max(1, lastEvent.durationTicks)
                ),
              };
            }
          }
        }
        flushUi();

        if (cfg.buildReportOnFinish === false) {
          setPhase('finished');
          cfg.onFinished?.({ mode: rt.mode, reason, results, report: null });
          return;
        }
        if (results.length === 0) {
          setNotice(
            anchored
              ? 'No notes were judged. Make sure the input level meter moves when you play.'
              : 'Stopped before the song started.'
          );
          setPhase('idle');
          cfg.onFinished?.({ mode: rt.mode, reason, results, report: null });
          return;
        }

        const stopSec = rt.stopSec ?? audioRef.current.now();
        const durationMs = Math.max(0, Math.round((stopSec - rt.beginSec) * 1000));
        if (reason === 'stopped' && isFalseStart(durationMs, results.length)) {
          // A false start: keep the colours on the tab, skip the report, save nothing.
          setNotice('Short take: not scored or saved. Press R to restart from the same spot.');
          setPhase('idle');
          cfg.onFinished?.({ mode: rt.mode, reason, results, report: null });
          return;
        }
        const wholeSong =
          covered == null || (covered.startTick <= 0 && covered.endTick >= ref.totalTicks);
        const sessionReport = buildReport(ref, results, {
          mode: rt.mode,
          trackIndex: ref.trackIndex,
          speed,
          range: wholeSong ? null : covered,
          startedAt: rt.startedAt,
          durationMs,
          passes,
          extras,
          tempoRatio,
          options: { ...rt.opts, speed },
        });
        setReport(sessionReport);
        setPhase('finished');
        cfg.onFinished?.({ mode: rt.mode, reason, results, report: sessionReport });

        // Not saved yet: the user keeps the take with "Save" (see saveReport) or throws it away.
        const songId = cfg.songId;
        pendingSaveRef.current = null;
        setReportUnsaved(false);
        if (songId && cfg.persistAttempt !== false) {
          setReportUnsaved(true);
          pendingSaveRef.current = {
            songId,
            request: {
              mode: sessionReport.mode,
              trackIndex: sessionReport.trackIndex,
              speed: sessionReport.speed,
              barStart: sessionReport.barRange?.[0] ?? null,
              barEnd: sessionReport.barRange?.[1] ?? null,
              durationMs: Math.round(sessionReport.durationMs),
              accuracyPct: sessionReport.accuracyPct,
              pitchAccuracyPct: sessionReport.pitchAccuracyPct,
              timingAccuracyPct: sessionReport.timingAccuracyPct,
              totalNotes: sessionReport.totalNotes,
              // Capped per-note results: long loop sessions must stay under the API's body limit.
              report: compactReportForSave(sessionReport),
            },
          };
        }
      } catch (e) {
        setError(errorMessage(e, 'Could not evaluate this session.'));
        setPhase('idle');
      }
    },
    [flushUi, handleResults, setPhase]
  );

  const finishSession = useCallback(
    (reason: 'ended' | 'stopped') => {
      const phase = statusRef.current;
      if (phase === 'preparing') {
        setPhase('idle');
        return;
      }
      if (phase !== 'count-in' && phase !== 'running') {
        return;
      }
      const rt = runtimeRef.current;
      if (!rt) {
        setPhase('idle');
        return;
      }
      setPhase('finishing');
      const now = audioRef.current.now();
      rt.stopSec = now;
      const api = configRef.current.api;
      if (rt.kind === 'realtime') {
        rt.pipeline.markStop(now);
      } else {
        rt.recorder.markStop(now);
      }
      if (api) {
        try {
          stopPlayer(api, rt);
        } catch (e) {
          console.warn('[practice] could not stop playback', e);
        }
      }
      const delay =
        rt.kind === 'realtime' ? rt.pipeline.settleDelayMs : Math.max(0, rt.latencyMs) + 200;
      finishTimerRef.current = window.setTimeout(() => completeSession(reason), delay);
    },
    [completeSession, setPhase]
  );

  const beginSession = useCallback(() => {
    if (statusRef.current !== 'preparing') {
      return;
    }
    const cfg = configRef.current;
    const api = cfg.api;
    const ref = cfg.reference;
    if (!api || !ref) {
      setError('The song is not ready yet.');
      setPhase('idle');
      return;
    }
    const audioNow = audioRef.current;
    onsetStreamRef.current.reset();
    const latencyMs = cfg.latencyOffsetMs ?? audioNow.settings.latencyOffsetMs;
    const opts: MatchOptions = { ...DEFAULT_MATCH_OPTIONS, ...cfg.matchOptions, speed: cfg.speed };
    // alphaTab reports positions one tick late: snap the cursor back onto its note / bar start.
    const startTick = resolveStartTick(api.tickPosition, ref, cfg.range);
    const base: RuntimeBase = {
      reference: ref,
      mode: cfg.mode,
      opts,
      startTick,
      range: cfg.range,
      startedAt: new Date().toISOString(),
      beginSec: audioNow.now(),
      stopSec: null,
      latencyMs,
      startTimeoutSec: startTimeoutSec(ref, startTick, cfg.speed),
    };

    try {
      if (cfg.mode === 'realtime') {
        const matcher = new RealtimeMatcher(ref, opts);
        const pipeline = new RealtimePipeline({
          totalTicks: ref.totalTicks,
          matcher,
          createClock: () => new SongClock(cfg.clockOptions),
          tickToMs: (t) => tickToMs(ref.tempoMap, t),
          msToTick: (ms) => msToTick(ref.tempoMap, ms),
          range: cfg.range,
          startTick,
          looping: cfg.looping,
          speed: cfg.speed,
          latencyMs,
          hitWindowMs: opts.hitWindowMs,
          audioStart: cfg.audioStart,
        });
        const rt: RealtimeRuntime = { ...base, kind: 'realtime', pipeline };
        runtimeRef.current = rt;
        api.tickPosition = startTick;
        const notReady = (): void => {
          runtimeRef.current = null;
          setError('The player is not ready yet. Wait until the sounds have loaded.');
          setPhase('idle');
        };
        if (cfg.countIn) {
          const abort = new AbortController();
          rt.countIn = abort;
          setPhase('count-in');
          void cfg
            .countIn(startTick, abort.signal)
            .catch((e: unknown) => {
              console.warn('[practice] count-in failed', e);
              return !abort.signal.aborted;
            })
            .then((go) => {
              if (!go || abort.signal.aborted || runtimeRef.current !== rt) {
                return;
              }
              rt.countIn = undefined;
              pipeline.markPlay(audioRef.current.now());
              if (!api.play()) {
                notReady();
              }
            });
          return;
        }
        pipeline.markPlay(audioNow.now());
        if (!api.play()) {
          notReady();
          return;
        }
        setPhase('count-in');
        return;
      }

      const sessionRange: TickRange | null =
        cfg.range ?? (startTick > 0 ? { startTick, endTick: ref.totalTicks } : null);
      const follower = new ScoreFollower(ref, sessionRange, opts);
      const recorder = new FreeRecorder(follower, latencyMs);
      const events = sliceReference(ref, sessionRange);
      if (events.length === 0) {
        setError('There are no notes to play in the selected bars.');
        setPhase('idle');
        return;
      }
      runtimeRef.current = {
        ...base,
        range: sessionRange,
        kind: 'free',
        recorder,
        events,
        playback: cfg.freeModePlayback,
        lastFollowerId: null,
      };
      uiRef.current.followerEvent = events[0];
      api.tickPosition = events[0].tick;
      if (cfg.freeModePlayback) {
        api.tickPosition = startTick;
        if (!api.play()) {
          runtimeRef.current = null;
          setError('The player is not ready yet. Wait until the sounds have loaded.');
          setPhase('idle');
          return;
        }
        setPhase('count-in');
      } else {
        recorder.begin(audioNow.now());
        setPhase('running');
      }
      scheduleUi();
    } catch (e) {
      runtimeRef.current = null;
      setError(errorMessage(e, 'Could not start the session.'));
      setPhase('idle');
    }
  }, [scheduleUi, setPhase]);

  // Start once the analysis worker is live (so the first notes are not lost).
  useEffect(() => {
    if (status === 'preparing' && onsetStream.active) {
      beginSession();
    }
  }, [status, onsetStream.active, beginSession]);

  // Give up if audio never comes up.
  useEffect(() => {
    if (status !== 'preparing') {
      return undefined;
    }
    if (audio.status === 'error') {
      setError(audio.error ?? 'The audio input could not be started.');
      setPhase('idle');
      return undefined;
    }
    const timer = window.setTimeout(() => {
      if (statusRef.current === 'preparing') {
        setError(
          onsetStream.error ??
            'Audio analysis did not start. Check the audio input in Settings and try again.'
        );
        setPhase('idle');
      }
    }, PREPARE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [status, audio.status, audio.error, onsetStream.error, setPhase]);

  // Player events + periodic matcher advance while a take is live.
  const live = status === 'count-in' || status === 'running';
  const api = options.api;
  useEffect(() => {
    if (!api || !live) {
      return undefined;
    }
    const playing = alphaTab.synth.PlayerState.Playing;
    // alphaTab's player emitters fire immediately on subscription with the cached (stale) state /
    // position; those must not anchor the clock or end the take.
    let registering = true;
    const offPosition = api.playerPositionChanged.on((e) => {
      const rt = runtimeRef.current;
      // Also skip the seek caused by setting tickPosition right before play(): it is reported
      // while the player is still paused (the worker sends it before the "playing" state).
      const phase = statusRef.current;
      if (
        !rt ||
        registering ||
        api.playerState !== playing ||
        (phase !== 'count-in' && phase !== 'running')
      ) {
        return;
      }
      const now = audioRef.current.now();
      if (rt.kind === 'realtime') {
        const update = rt.pipeline.onPosition(e.currentTick, e.isSeek, now);
        if (update.outcome === 'anchored' && statusRef.current === 'count-in') {
          rt.beginSec = now;
          setPhase('running');
        }
        uiRef.current.pass = rt.pipeline.passCount;
        if (update.results.length > 0) {
          handleResults(update.results, rt.pipeline.liveStats);
        }
      } else if (rt.playback && !rt.recorder.started) {
        rt.recorder.begin(now);
        rt.beginSec = now;
        setPhase('running');
      }
    });
    const offFinished = api.playerFinished.on(() => {
      if (registering) {
        return;
      }
      const rt = runtimeRef.current;
      // playerFinished also fires on every loop wrap.
      if (rt?.kind === 'realtime' && !api.isLooping) {
        finishSession('ended');
      }
    });
    const offState = api.playerStateChanged.on((e) => {
      if (registering) {
        return;
      }
      const rt = runtimeRef.current;
      if (rt?.kind === 'realtime' && e.state !== playing) {
        finishSession(e.stopped ? 'ended' : 'stopped');
      }
    });
    registering = false;
    const timer = window.setInterval(() => {
      const rt = runtimeRef.current;
      if (!rt) {
        return;
      }
      const now = audioRef.current.now();
      if (stillCountingIn(rt) && now - rt.beginSec > rt.startTimeoutSec) {
        runtimeRef.current = null;
        try {
          stopPlayer(api, rt);
        } catch (e) {
          console.warn('[practice] could not stop playback', e);
        }
        setError('Playback did not start. Wait until the sounds have loaded and try again.');
        setPhase('idle');
        return;
      }
      if (rt.kind === 'realtime') {
        const results = rt.pipeline.tick(now);
        const pass = rt.pipeline.passCount;
        if (pass !== uiRef.current.pass) {
          uiRef.current.pass = pass;
          scheduleUi();
        }
        if (results.length > 0) {
          handleResults(results, rt.pipeline.liveStats);
        }
        return;
      }
      const lastEvent = rt.events[rt.events.length - 1];
      const lastOnset = rt.recorder.lastOnsetSec;
      if (
        rt.recorder.started &&
        lastEvent &&
        lastOnset != null &&
        rt.recorder.position >= lastEvent.id &&
        now - lastOnset > FREE_AUTO_FINISH_SILENCE_SEC
      ) {
        finishSession('ended');
      }
    }, 40);
    return () => {
      offPosition();
      offFinished();
      offState();
      window.clearInterval(timer);
    };
  }, [api, live, finishSession, handleResults, scheduleUi, setPhase]);

  // Speed / loop changes during a realtime take.
  useEffect(() => {
    const rt = runtimeRef.current;
    if (rt?.kind === 'realtime') {
      rt.pipeline.setSpeed(options.speed, audioRef.current.now());
    }
  }, [options.speed]);
  useEffect(() => {
    const rt = runtimeRef.current;
    if (rt?.kind === 'realtime') {
      rt.pipeline.setLooping(options.looping);
    }
  }, [options.looping]);

  // The alphaTab instance went away mid-take (page left / re-mounted): abandon the take.
  useEffect(() => {
    if (!api && runtimeRef.current && statusRef.current !== 'finishing') {
      runtimeRef.current = null;
      setPhase('idle');
    }
  }, [api, setPhase]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      saveControllerRef.current?.detach();
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
      }
      if (finishTimerRef.current != null) {
        window.clearTimeout(finishTimerRef.current);
      }
      if (restartTimerRef.current != null) {
        window.clearTimeout(restartTimerRef.current);
      }
      const rt = runtimeRef.current;
      runtimeRef.current = null;
      const player = configRef.current.api;
      if (rt && player) {
        try {
          player.stop();
        } catch {
          // the api may already be destroyed
        }
      }
    };
  }, []);

  const clearResults = useCallback(() => {
    resultsByBeatRef.current.clear();
    uiRef.current = { ...INITIAL_UI, version: uiRef.current.version + 1 };
    flushUi();
  }, [flushUi]);

  const start = useCallback(async () => {
    const phase = statusRef.current;
    if (
      phase === 'preparing' ||
      phase === 'count-in' ||
      phase === 'running' ||
      phase === 'finishing'
    ) {
      return;
    }
    const cfg = configRef.current;
    setNotice(null);
    if (!cfg.api || !cfg.reference) {
      setError('The song is not ready yet.');
      return;
    }
    const needsPlayer = cfg.mode === 'realtime' || cfg.freeModePlayback;
    if (needsPlayer && !cfg.playerReady) {
      setError('Sounds are still loading — try again in a moment.');
      return;
    }
    if (cfg.reference.events.length === 0) {
      setError('This track has no notes to play.');
      return;
    }
    setError(null);
    setReport(null);
    // Starting another take throws away a report that was not saved.
    pendingSaveRef.current = null;
    setReportUnsaved(false);
    setAttempt(null);
    setAttemptSaveState('idle');
    setAttemptError(null);
    // The report shows the next take from now on; an unsaved attempt stays queued in the outbox.
    saveControllerRef.current?.detach();
    resultsByBeatRef.current.clear();
    uiRef.current = { ...INITIAL_UI, version: uiRef.current.version + 1 };
    flushUi();
    setPhase('preparing');
    try {
      await audioRef.current.start();
    } catch (e) {
      if (statusRef.current === 'preparing') {
        setError(errorMessage(e, 'The audio input could not be started.'));
        setPhase('idle');
      }
    }
  }, [flushUi, setPhase]);

  const stop = useCallback(() => finishSession('stopped'), [finishSession]);

  const retrySaveAttempt = useCallback(() => {
    saveControllerRef.current?.retry();
  }, []);

  const dismissReport = useCallback(() => {
    pendingSaveRef.current = null;
    setReportUnsaved(false);
    setReport(null);
    if (statusRef.current === 'finished') {
      setPhase('idle');
    }
  }, [setPhase]);

  const saveReport = useCallback(() => {
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    setReportUnsaved(false);
    if (pending) {
      saveAttempt(pending.songId, pending.request);
    }
    setReport(null);
    if (statusRef.current === 'finished') {
      setPhase('idle');
    }
  }, [saveAttempt, setPhase]);

  /** Drop the live take (or the report) without scoring or saving it. */
  const abandonTake = useCallback(() => {
    if (finishTimerRef.current != null) {
      window.clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }
    const phase = statusRef.current;
    const rt = runtimeRef.current;
    // Cleared first: the player's "stopped" event must not finish (score) this take.
    runtimeRef.current = null;
    const player = configRef.current.api;
    // While finishing, the player was already stopped and put back on the take's start.
    if (rt && player && phase !== 'finishing') {
      try {
        stopPlayer(player, rt);
      } catch (e) {
        console.warn('[practice] could not stop playback', e);
      }
    }
    pendingSaveRef.current = null;
    setReportUnsaved(false);
    setReport(null);
    setNotice(null);
    resultsByBeatRef.current.clear();
    uiRef.current = { ...INITIAL_UI, version: uiRef.current.version + 1 };
    flushUi();
    setPhase('idle');
  }, [flushUi, setPhase]);

  const cancel = useCallback(() => {
    if (restartTimerRef.current != null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (statusRef.current !== 'idle') {
      abandonTake();
    }
  }, [abandonTake]);

  const restart = useCallback(() => {
    if (restartTimerRef.current != null) {
      return;
    }
    abandonTake();
    // alphaTab stops asynchronously (its synth runs in a worker): playing again before it
    // reported the stop would let that late "stopped" event end the new take.
    const player = configRef.current.api;
    const deadline = performance.now() + RESTART_WAIT_MS;
    const attempt = (): void => {
      restartTimerRef.current = null;
      if (!mountedRef.current || statusRef.current !== 'idle') {
        return;
      }
      const stillPlaying = player?.playerState === alphaTab.synth.PlayerState.Playing;
      if (stillPlaying && performance.now() < deadline) {
        restartTimerRef.current = window.setTimeout(attempt, 30);
        return;
      }
      void start();
    };
    restartTimerRef.current = window.setTimeout(attempt, 60);
  }, [abandonTake, start]);

  return {
    status,
    isActive: streamEnabled,
    liveStats: ui.stats,
    lastResult: ui.lastResult,
    resultsByBeat: resultsByBeatRef.current,
    resultsVersion: ui.version,
    detectedCount: ui.detected,
    followerEvent: ui.followerEvent,
    pass: ui.pass,
    report,
    attempt,
    attemptSaveState,
    attemptError,
    error,
    notice,
    analysisActive: onsetStream.active,
    reportUnsaved,
    start,
    stop,
    cancel,
    restart,
    saveReport,
    retrySaveAttempt,
    dismissReport,
    clearResults,
  };
}
