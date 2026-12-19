import { useCallback, useEffect, useRef, useState } from 'react';
import { backingBody, type RenderedStem, type TakeStemKind } from './backing-render';
import {
  GUITAR_ONLY,
  type KeptRecording,
  recordingApi,
  recordingError,
  type RecordingGains,
  type RecordingInput,
  type RecordingSource,
  type TakeInfo,
} from './recording-api';
import type { PracticeSessionStatus } from '../use-practice-session';

/**
 * Renders the backing of the take that is starting again, without the metronome, in stems at the
 * recording's sample rate; resolves to none when the take played nothing of the song (the
 * metronome only).
 */
export type BackingRenderer = (sampleRate: number) => Promise<RenderedStem[]>;

/** A stem of a take besides your guitar, and its gain in what the take played (0..1). */
export interface TakeStem {
  kind: TakeStemKind;
  heard: number;
}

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
  /** What the take holds besides your guitar, in the order its mix gains list them. */
  stems: TakeStem[];
  /** The backing is being rendered again without the metronome; it cannot be kept yet. */
  preparingBacking: boolean;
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
    stems: [],
    preparingBacking: false,
    saving: false,
    saved: recording,
    error: null,
  };
}

export interface UseTakeRecordingResult {
  live: LiveRecording;
  /** Audio of the last finished take, until the next take starts. */
  lastTake: TakeAudio | null;
  /** Keeps the mix with `gains` of `lastTake` in the recordings library under `name`. */
  keep(name: string, take: TakeInfo, gains: RecordingGains): void;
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

/**
 * Replaces the take's recorded backing (with the metronome) by `renderer`'s stems. Resolves to the
 * stems the take holds then; on any failure the backing is dropped rather than kept with the
 * metronome.
 */
async function replaceBacking(
  path: string,
  sampleRate: number,
  renderer: BackingRenderer
): Promise<TakeStem[]> {
  try {
    const rendered = await renderer(sampleRate);
    const result = await recordingApi.replaceBacking(backingBody(path, rendered));
    return result.stems === rendered.length
      ? rendered.map((s) => ({ kind: s.kind, heard: s.played }))
      : [];
  } catch (e) {
    console.warn('[recording] backing without the metronome failed', recordingError(e, ''));
    await recordingApi.replaceBacking(backingBody(path, [])).catch(() => undefined);
    return [];
  }
}

/** The gains a take's mix starts with: as the take was heard. */
export function heardGains(stems: readonly TakeStem[]): RecordingGains {
  return { guitar: 1, stems: stems.map((s) => s.heard) };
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
  input: () => RecordingInput | null,
  /**
   * Read when each take starts. Without it the recorded backing is kept as it is (with the
   * metronome); a renderer replaces it with one rendered without the metronome.
   */
  backing?: () => BackingRenderer | null
): UseTakeRecordingResult {
  const isEnabledRef = useRef(isEnabled);
  isEnabledRef.current = isEnabled;
  const inputRef = useRef(input);
  inputRef.current = input;
  const backingRef = useRef(backing);
  backingRef.current = backing;
  /** Renderer of the take being recorded. */
  const rendererRef = useRef<BackingRenderer | null>(null);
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
      rendererRef.current = backingRef.current?.() ?? null;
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
      const renderer = rendererRef.current;
      takeRef.current = null;
      rendererRef.current = null;
      setLive({ state: 'off' });
      if (id == null) {
        return;
      }
      enqueue(async () => {
        const summary = await recordingApi.stop();
        if (!mounted.current || summary?.sessionId !== id) {
          return;
        }
        const preparing = summary.hasBacking && renderer != null && !summary.silent;
        setLastTake({
          path: summary.path,
          durationSecs: summary.durationSecs,
          source: summary.source,
          silent: summary.silent,
          stems: summary.hasBacking ? [{ kind: 'backing', heard: 1 }] : [],
          preparingBacking: preparing,
          saving: false,
          saved: null,
          error: null,
        });
        if (preparing) {
          // Not queued: the next take must not wait for the render.
          void replaceBacking(summary.path, summary.sampleRate, renderer).then((stems) => {
            if (mounted.current) {
              setLastTake((t) =>
                t?.path === summary.path ? { ...t, stems, preparingBacking: false } : t
              );
            }
          });
        }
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

  const keep = useCallback((name: string, take: TakeInfo, gains: RecordingGains) => {
    const current = lastTakeRef.current;
    if (!current || current.saving || current.saved || current.silent || current.preparingBacking) {
      return;
    }
    const update = (patch: Partial<TakeAudio>): void => {
      if (mounted.current) {
        setLastTake((t) => (t?.path === current.path ? { ...t, ...patch } : t));
      }
    };
    update({ saving: true, error: null });
    recordingApi
      .keep(current.path, name, take, current.stems.length > 0 ? gains : GUITAR_ONLY)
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
