import { useCallback, useEffect, useRef, useState } from 'react';
import { recordingError } from './recording-api';

/** Something the player can play: fetched once per `key`, then kept as a Blob URL. */
export interface AudioSource {
  /** Stable id for the audio (it may move from the take file to the kept file meanwhile). */
  key: string;
  load: () => Promise<Blob>;
}

export interface AudioPlayerState {
  key: string;
  phase: 'loading' | 'playing' | 'paused';
  /** Seconds. */
  position: number;
  /** Seconds, once the file is loaded. */
  duration: number | null;
}

export interface AudioPlayer {
  /** What the player has loaded or is loading; null when nothing. */
  state: AudioPlayerState | null;
  error: string | null;
  /** Plays `source` from the start, or pauses / resumes it when it is already loaded. */
  toggle: (source: AudioSource) => void;
  /** Jumps to `seconds` in `source` (loading and playing it when another one is loaded). */
  seek: (source: AudioSource, seconds: number) => void;
  /** Stops `key` if it is loaded and frees its Blob (before its file is deleted). */
  release: (key: string) => void;
}

/** The element playing anywhere in the app: starting another one pauses it. */
let audible: HTMLAudioElement | null = null;

/** One <audio> element per caller (a list, a report); only one plays at a time app-wide. */
export function useAudioPlayer(): AudioPlayer {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urls = useRef(new Map<string, string>());
  /** Bumped on each load, so a slow load that was superseded does not start. */
  const request = useRef(0);
  const loadedKey = useRef<string | null>(null);
  const loadingKey = useRef<string | null>(null);
  const [state, setState] = useState<AudioPlayerState | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** State follows the element; called from its events and after each change. */
  const sync = useCallback(() => {
    const element = audioRef.current;
    if (loadingKey.current != null) {
      setState({ key: loadingKey.current, phase: 'loading', position: 0, duration: null });
    } else if (!element || loadedKey.current == null) {
      setState(null);
    } else {
      setState({
        key: loadedKey.current,
        phase: element.paused ? 'paused' : 'playing',
        // Ended: show the start again, which is where the next play begins.
        position: element.ended ? 0 : element.currentTime,
        duration: Number.isFinite(element.duration) ? element.duration : null,
      });
    }
  }, []);

  const element = useCallback((): HTMLAudioElement => {
    if (!audioRef.current) {
      const created = new Audio();
      for (const event of ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'seeked']) {
        created.addEventListener(event, sync);
      }
      audioRef.current = created;
    }
    return audioRef.current;
  }, [sync]);

  useEffect(() => {
    const blobUrls = urls.current;
    return () => {
      const current = audioRef.current;
      if (current) {
        current.pause();
        if (audible === current) {
          audible = null;
        }
      }
      for (const url of blobUrls.values()) {
        URL.revokeObjectURL(url);
      }
      blobUrls.clear();
    };
  }, []);

  const play = useCallback((target: HTMLAudioElement) => {
    if (audible && audible !== target) {
      audible.pause();
    }
    audible = target;
    target.play().catch((e: unknown) => {
      setError(recordingError(e, 'Could not play this recording.'));
    });
  }, []);

  const open = useCallback(
    async (source: AudioSource, at: number) => {
      const target = element();
      const token = ++request.current;
      target.pause();
      loadingKey.current = source.key;
      sync();
      try {
        let url = urls.current.get(source.key);
        if (!url) {
          url = URL.createObjectURL(await source.load());
          urls.current.set(source.key, url);
        }
        if (token !== request.current) {
          return; // Another recording was picked meanwhile.
        }
        loadingKey.current = null;
        loadedKey.current = source.key;
        target.src = url;
        if (at > 0) {
          target.currentTime = at;
        }
        play(target);
        sync();
      } catch (e) {
        if (token === request.current) {
          loadingKey.current = null;
          loadedKey.current = null;
          sync();
          setError(recordingError(e, 'Could not play this recording.'));
        }
      }
    },
    [element, play, sync]
  );

  const toggle = useCallback(
    (source: AudioSource) => {
      setError(null);
      if (loadingKey.current === source.key) {
        return;
      }
      if (loadingKey.current == null && loadedKey.current === source.key) {
        const target = element();
        if (target.paused) {
          play(target);
        } else {
          target.pause();
        }
        return;
      }
      void open(source, 0);
    },
    [element, open, play]
  );

  const seek = useCallback(
    (source: AudioSource, seconds: number) => {
      setError(null);
      if (loadingKey.current == null && loadedKey.current === source.key) {
        element().currentTime = Math.max(0, seconds);
        sync();
      } else if (loadingKey.current !== source.key) {
        void open(source, seconds);
      }
    },
    [element, open, sync]
  );

  const release = useCallback(
    (key: string) => {
      if (loadedKey.current === key || loadingKey.current === key) {
        request.current++;
        loadedKey.current = null;
        loadingKey.current = null;
        const target = audioRef.current;
        if (target) {
          target.pause();
          target.removeAttribute('src');
          target.load();
        }
        sync();
      }
      const url = urls.current.get(key);
      if (url) {
        URL.revokeObjectURL(url);
        urls.current.delete(key);
      }
    },
    [sync]
  );

  return { state, error, toggle, seek, release };
}
