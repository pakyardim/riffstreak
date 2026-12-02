import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type KeptRecording,
  recordingApi,
  recordingError,
  type RecordingInput,
  type RecordingMix,
  type RecordingSource,
  type TakeInfo,
} from './recording-api';
import type { PracticeSessionStatus } from '../use-practice-session';

/** What the REC indicator shows while a take runs. */
export type LiveRecording =
  | { state: 'off' }
  | { state: 'starting' }
  | { state: 'recording'; source: RecordingSource }
  /** Recording was wanted but could not start (no permission, input missing, ...). */
  | { state: 'failed'; reason: string };

/** The recording of the last finished take, as the session report offers it. */
export interface TakeAudio {
  /** Temporary WAV (deleted after 24 hours unless kept). */
  path: string;
  durationSecs: number;
  /** Where the guitar came from; null for a kept recording (not stored with it). */
  source: RecordingSource | null;
  silent: boolean;
  /** A 'full' mix (with RiffStreak's backing track) can be played and kept. */
  hasBacking: boolean;
  saving: boolean;
  saved: KeptRecording | null;
  error: string | null;
}

/** A recording kept earlier, shown like a take's audio (e.g. a report reopened from History). */
export function keptTakeAudio(recording: KeptRecording): TakeAudio {
  return {
    path: '',
    durationSecs: recording.durationSecs,
    source: null,
    silent: false,
    hasBacking: false,
    saving: false,
    saved: recording,
    error: null,
  };
}

export interface UseTakeRecordingResult {
  live: LiveRecording;
  /** Audio of the last finished take, until the next take starts. */
  lastTake: TakeAudio | null;
  /** Keeps `mix` of `lastTake` in the recordings library under `name`. */
  keep(name: string, take: TakeInfo, mix: RecordingMix): void;
  /** Shows the kept recording in Finder. */
  reveal(): void;
}

const LIVE_STATUSES: ReadonlySet<PracticeSessionStatus> = new Set([
  'preparing',
  'count-in',
  'running',
]);

/**
 * What a practice-session status change means for the recording: every take starts in
 * 'preparing' (Restart goes through 'idle' first) and ends when it leaves the live statuses
 * (stopped, finished by itself, discarded or failed to start).
 */
export function takeTransition(
  previous: PracticeSessionStatus,
  next: PracticeSessionStatus
): 'begin' | 'end' | null {
  if (next === 'preparing' && previous !== 'preparing') {
    return 'begin';
  }
  if (LIVE_STATUSES.has(previous) && !LIVE_STATUSES.has(next)) {
    return 'end';
  }
  return null;
}

function newTakeId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `take-${random}`;
}

/**
 * Records every take while `isEnabled()` (read when each take starts, so a change in Settings
 * applies to the next take): Logic Pro when it runs, otherwise the audio input `input()`. Starts
 * with the take, stops when it ends, and hands the finished take's audio to the session report.
 * Calls to the native recorder are queued, so a take that ends while its recording is still
 * starting is stopped right after.
 */
export function useTakeRecording(
  status: PracticeSessionStatus,
  isEnabled: () => boolean,
  input: () => RecordingInput | null
): UseTakeRecordingResult {
  const isEnabledRef = useRef(isEnabled);
  isEnabledRef.current = isEnabled;
  const inputRef = useRef(input);
  inputRef.current = input;
  const [live, setLive] = useState<LiveRecording>({ state: 'off' });
  const [lastTake, setLastTake] = useState<TakeAudio | null>(null);
  const lastTakeRef = useRef(lastTake);
  lastTakeRef.current = lastTake;
  /** Id of the take whose recording was requested and not yet stopped. */
  const takeRef = useRef<string | null>(null);
  const previousStatus = useRef(status);
  const mounted = useRef(true);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const enqueue = useCallback((work: () => Promise<void>) => {
    queue.current = queue.current
      .then(work)
      .catch((e: unknown) => console.warn('[recording]', recordingError(e, 'failed')));
  }, []);

  useEffect(() => {
    const previous = previousStatus.current;
    previousStatus.current = status;
    const change = takeTransition(previous, status);
    if (change === 'begin') {
      setLastTake(null);
      if (takeRef.current != null) {
        // A take that never reported its end: finish its file before the next one starts.
        takeRef.current = null;
        enqueue(async () => {
          await recordingApi.stop();
        });
      }
      if (!recordingApi.available() || !isEnabledRef.current()) {
        takeRef.current = null;
        setLive({ state: 'off' });
        return;
      }
      const id = newTakeId();
      takeRef.current = id;
      setLive({ state: 'starting' });
      const takeInput = inputRef.current();
      enqueue(async () => {
        if (takeRef.current !== id) {
          return; // The take already ended.
        }
        try {
          const started = await recordingApi.start(id, takeInput);
          if (mounted.current && takeRef.current === id) {
            setLive({ state: 'recording', source: started.source });
          }
        } catch (e) {
          if (mounted.current && takeRef.current === id) {
            setLive({ state: 'failed', reason: recordingError(e, 'Recording did not start.') });
          }
        }
      });
    } else if (change === 'end') {
      const id = takeRef.current;
      takeRef.current = null;
      setLive({ state: 'off' });
      if (id == null) {
        return;
      }
      enqueue(async () => {
        const summary = await recordingApi.stop();
        if (!mounted.current || summary?.sessionId !== id) {
          return;
        }
        setLastTake({
          path: summary.path,
          durationSecs: summary.durationSecs,
          source: summary.source,
          silent: summary.silent,
          hasBacking: summary.hasBacking,
          saving: false,
          saved: null,
          error: null,
        });
      });
    }
  }, [status, enqueue]);

  // Leaving the page mid-take: finish the file (it expires like any unkept take).
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (takeRef.current != null) {
        takeRef.current = null;
        enqueue(async () => {
          await recordingApi.stop();
        });
      }
    };
  }, [enqueue]);

  const keep = useCallback((name: string, take: TakeInfo, mix: RecordingMix) => {
    const current = lastTakeRef.current;
    if (!current || current.saving || current.saved || current.silent) {
      return;
    }
    const update = (patch: Partial<TakeAudio>): void => {
      if (mounted.current) {
        setLastTake((t) => (t?.path === current.path ? { ...t, ...patch } : t));
      }
    };
    update({ saving: true, error: null });
    recordingApi
      .keep(current.path, name, take, current.hasBacking ? mix : 'guitar')
      .then((saved) => update({ saving: false, saved }))
      .catch((e: unknown) =>
        update({ saving: false, error: recordingError(e, 'Could not save the audio.') })
      );
  }, []);

  const reveal = useCallback(() => {
    const saved = lastTakeRef.current?.saved;
    if (saved) {
      recordingApi
        .reveal(saved.id)
        .catch((e: unknown) => console.warn('[recording] reveal failed', recordingError(e, '')));
    }
  }, []);

  return { live, lastTake, keep, reveal };
}
