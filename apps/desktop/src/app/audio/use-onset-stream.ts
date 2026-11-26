import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAudioInputControls } from './audio-input-context';
import type { UseOnsetStreamOptions, UseOnsetStreamResult } from './audio-types';
import type {
  AnalysisWorkerRequest,
  AnalysisWorkerResponse,
  AnalyzerOptions,
} from '@riffstreak/practice-engine';

function createAnalysisWorker(): Worker {
  return new Worker(new URL('./analysis.worker.ts', import.meta.url), {
    type: 'module',
    name: 'riffstreak-analysis',
  });
}

type AnalyzerOverrides = NonNullable<UseOnsetStreamOptions['analyzer']>;

/** Stable key for the analyzer options so a new object literal each render doesn't re-init. */
function optionsKey(options: UseOnsetStreamOptions['analyzer']): string {
  if (!options) {
    return '';
  }
  const entries = Object.entries(options)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

function parseOptionsKey(key: string): AnalyzerOverrides {
  if (!key) {
    return {};
  }
  return Object.fromEntries(JSON.parse(key) as Array<[string, unknown]>) as AnalyzerOverrides;
}

/**
 * Streams the shared audio input through the analysis worker (StreamAnalyzer) and calls
 * `onOnset` / `onLevel` with the detections. Onset `timeSec` is on the input AudioContext clock
 * (compare with useAudioInput().now()).
 *
 * The worker lives while `enabled` is true; callbacks are read from refs, so passing new
 * functions each render is fine.
 */
export function useOnsetStream(opts: UseOnsetStreamOptions): UseOnsetStreamResult {
  const { enabled, analyzer, onOnset, onLevel } = opts;
  const { subscribe, sampleRate, status } = useAudioInputControls();

  const onOnsetRef = useRef(onOnset);
  const onLevelRef = useRef(onLevel);
  useEffect(() => {
    onOnsetRef.current = onOnset;
    onLevelRef.current = onLevel;
  }, [onOnset, onLevel]);

  const analyzerKey = optionsKey(analyzer);
  const analyzerOptions = useMemo(() => parseOptionsKey(analyzerKey), [analyzerKey]);

  const workerRef = useRef<Worker | null>(null);
  /** Frame index right after the last block sent, to detect gaps (device restarts). */
  const nextFrameRef = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || !sampleRate) {
      return;
    }

    let worker: Worker;
    try {
      worker = createAnalysisWorker();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      setError(`Could not start the audio analysis worker: ${reason}`);
      return;
    }
    workerRef.current = worker;
    nextFrameRef.current = null;
    setError(null);

    const send = (message: AnalysisWorkerRequest, transfer?: Transferable[]): void => {
      if (transfer) {
        worker.postMessage(message, transfer);
      } else {
        worker.postMessage(message);
      }
    };

    worker.onmessage = (event: MessageEvent<AnalysisWorkerResponse>) => {
      const message = event.data;
      switch (message.type) {
        case 'ready':
          setReady(true);
          return;
        case 'error':
          setError(message.message);
          return;
        case 'events':
          for (const item of message.events) {
            if (item.type === 'onset') {
              onOnsetRef.current?.(item.onset);
            } else {
              onLevelRef.current?.(item.level);
            }
          }
          return;
      }
    };
    worker.onerror = (event: ErrorEvent) => {
      event.preventDefault();
      setError(`Audio analysis worker crashed: ${event.message || 'unknown error'}`);
      setReady(false);
    };

    const options: AnalyzerOptions = { ...analyzerOptions, sampleRate };
    send({ type: 'init', options });

    const unsubscribe = subscribe((block, startFrame) => {
      if (nextFrameRef.current !== null && startFrame !== nextFrameRef.current) {
        // Discontinuity (input restarted / device changed): don't let the analyzer bridge the gap.
        send({ type: 'reset' });
      }
      nextFrameRef.current = startFrame + block.length;
      // The block is shared with other listeners: send a copy and transfer that.
      const samples = block.slice();
      send({ type: 'audio', samples, startFrame }, [samples.buffer]);
    });

    return () => {
      unsubscribe();
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      if (workerRef.current === worker) {
        workerRef.current = null;
      }
      nextFrameRef.current = null;
      setReady(false);
    };
  }, [enabled, sampleRate, analyzerOptions, subscribe]);

  const reset = useCallback(() => {
    nextFrameRef.current = null;
    const request: AnalysisWorkerRequest = { type: 'reset' };
    workerRef.current?.postMessage(request);
  }, []);

  return {
    active: enabled && ready && status === 'running',
    error: enabled ? error : null,
    reset,
  };
}
