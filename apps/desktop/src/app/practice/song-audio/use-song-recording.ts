import { useCallback, useEffect, useRef, useState } from 'react';
import { songAudioApi } from './song-audio-api';
import { renderTabForAlignment } from './tab-render';
import type { AlphaTabApi } from '../alphatab-view';
import type { SongAudioCandidate, SongAudioInfo, SongAudioStep } from './song-audio-api';
import type * as alphaTab from '@coderline/alphatab';

/** Where a new recording comes from. */
export type RecordingChoice =
  | { kind: 'youtube'; candidate: SongAudioCandidate }
  | { kind: 'file'; file: File };

/** `render`: the page renders the tab for the aligner before the native steps start. */
export type PrepareStep = 'render' | SongAudioStep;

export interface SongRecordingState {
  /** `unavailable`: not in the desktop app. */
  status: 'unavailable' | 'loading' | 'none' | 'ready';
  info: SongAudioInfo | null;
  /** A recording being made (the earlier one, if any, plays until it is done). */
  preparing: PrepareStep | null;
  error: string | null;
}

export interface UseSongRecordingResult extends SongRecordingState {
  prepare(choice: RecordingChoice): void;
  remove(): void;
  clearError(): void;
}

function message(e: unknown, fallback: string): string {
  if (typeof e === 'string' && e) {
    return e;
  }
  return e instanceof Error && e.message ? e.message : fallback;
}

/** The song's recording (see song-audio-api.ts): reads it, makes it, deletes it. */
export function useSongRecording(
  songId: string,
  api: AlphaTabApi | null,
  score: alphaTab.model.Score
): UseSongRecordingResult {
  const available = songAudioApi.available();
  const [state, setState] = useState<SongRecordingState>({
    status: available ? 'loading' : 'unavailable',
    info: null,
    preparing: null,
    error: null,
  });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!available) {
      return undefined;
    }
    let cancelled = false;
    songAudioApi
      .info(songId)
      .then((info) => {
        if (!cancelled) {
          setState((s) => ({ ...s, status: info ? 'ready' : 'none', info }));
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setState((s) => ({
            ...s,
            status: 'none',
            error: message(e, 'The recording could not be read.'),
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [available, songId]);

  useEffect(() => {
    if (!available) {
      return undefined;
    }
    let off: (() => void) | null = null;
    let disposed = false;
    songAudioApi
      .onProgress((id, step) => {
        if (id === songId) {
          setState((s) => (s.preparing ? { ...s, preparing: step } : s));
        }
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          off = unlisten;
        }
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      off?.();
    };
  }, [available, songId]);

  const busy = useRef(false);
  const prepare = useCallback(
    (choice: RecordingChoice) => {
      if (!api || busy.current) {
        return;
      }
      busy.current = true;
      setState((s) => ({ ...s, preparing: 'render', error: null }));
      void (async () => {
        try {
          const [tab, upload] = await Promise.all([
            renderTabForAlignment(api, score),
            choice.kind === 'file'
              ? choice.file.arrayBuffer().then((b) => new Uint8Array(b))
              : Promise.resolve(null),
          ]);
          const info = await songAudioApi.prepare({
            songId,
            source:
              choice.kind === 'youtube'
                ? {
                    kind: 'youtube',
                    id: choice.candidate.id,
                    title: choice.candidate.title,
                    channel: choice.candidate.channel,
                  }
                : { kind: 'upload', name: choice.file.name, bytes: upload ?? new Uint8Array(0) },
            bars: tab.bars,
            tab: tab.samples,
            tabSampleRate: tab.sampleRate,
          });
          if (mounted.current) {
            setState({ status: 'ready', info, preparing: null, error: null });
          }
        } catch (e) {
          if (mounted.current) {
            setState((s) => ({
              ...s,
              preparing: null,
              error: message(e, 'The recording could not be made.'),
            }));
          }
        } finally {
          busy.current = false;
        }
      })();
    },
    [api, score, songId]
  );

  const remove = useCallback(() => {
    songAudioApi
      .remove(songId)
      .then(() => {
        if (mounted.current) {
          setState((s) => ({ ...s, status: 'none', info: null }));
        }
      })
      .catch((e: unknown) => {
        if (mounted.current) {
          setState((s) => ({ ...s, error: message(e, 'The recording could not be deleted.') }));
        }
      });
  }, [songId]);

  const clearError = useCallback(() => setState((s) => ({ ...s, error: null })), []);

  return { ...state, prepare, remove, clearError };
}
