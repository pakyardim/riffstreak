import { useEffect, useRef, useState } from 'react';
import * as alphaTab from '@coderline/alphatab';
import { songAudioApi } from './song-audio-api';
import { typeBackingTrackBlobs } from './typed-backing-track';
import type { AlphaTabApi } from '../alphatab-view';
import type { SongAudioFile, SongAudioInfo } from './song-audio-api';

export interface RecordingBackingConfig {
  api: AlphaTabApi | null;
  score: alphaTab.model.Score;
  songId: string;
  /** The song's recording; null: none (the synth plays). */
  info: SongAudioInfo | null;
  /** The file to play; null: the synth plays the tab. */
  file: SongAudioFile | null;
  /** Files worth keeping in memory for a quick switch (e.g. the original for "Listen"). */
  preload: readonly SongAudioFile[];
  /** 0..1 */
  volume: number;
}

export interface RecordingBacking {
  /** alphaTab plays a file of the recording (in place of its synth). */
  active: boolean;
  /** The sync points the player has (a recording made again applies once the player stops). */
  syncPoints: SongAudioInfo['syncPoints'] | null;
  /** Reading a file of the recording. */
  loading: boolean;
  error: string | null;
}

function isPlaying(api: AlphaTabApi): boolean {
  return api.playerState === alphaTab.synth.PlayerState.Playing;
}

/**
 * Plays a song's recording in alphaTab (its backing-track player, an audio element) in place of
 * the synthesizer: the score gets the file as its backing track and the recording's sync points,
 * which keep the cursor, the loop range and the ticks on the recording. Switching files keeps the
 * position. A switch asked while the player plays waits until it stops (the audio element would
 * go quiet while alphaTab keeps going).
 */
export function useRecordingBacking(cfg: RecordingBackingConfig): RecordingBacking {
  const { api, score, songId, info, file, preload, volume } = cfg;
  const bytesRef = useRef(new Map<SongAudioFile, Promise<Uint8Array>>());
  /** What the backing-track player holds. */
  const [loaded, setLoaded] = useState<{ which: SongAudioFile; info: SongAudioInfo } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Bumped when the player stops, to apply a switch that waited. */
  const [stoppedVersion, setStoppedVersion] = useState(0);

  // WebKit plays the FLAC files only from a typed Blob.
  useEffect(() => (api ? typeBackingTrackBlobs(api) : undefined), [api]);

  // A new recording (or none): forget the files of the earlier one.
  useEffect(() => {
    bytesRef.current = new Map();
  }, [songId, info]);

  const bytesOf = (which: SongAudioFile): Promise<Uint8Array> => {
    let bytes = bytesRef.current.get(which);
    if (bytes === undefined) {
      bytes = songAudioApi.file(songId, which).then((b) => new Uint8Array(b));
      const cache = bytesRef.current;
      if (which.startsWith('mix-')) {
        // A guitar level replaces the last one (each is a song's worth of audio).
        for (const key of cache.keys()) {
          if (key.startsWith('mix-')) {
            cache.delete(key);
          }
        }
      }
      bytes.catch(() => cache.delete(which));
      cache.set(which, bytes);
    }
    return bytes;
  };

  useEffect(() => {
    if (!info) {
      return;
    }
    for (const which of preload) {
      bytesOf(which).catch(() => undefined);
    }
    // bytesOf only reads refs and props listed here.
  }, [info, preload, songId]);

  useEffect(() => {
    if (!api) {
      return undefined;
    }
    let registering = true;
    const off = api.playerStateChanged.on((e) => {
      if (!registering && e.state !== alphaTab.synth.PlayerState.Playing) {
        setStoppedVersion((v) => v + 1);
      }
    });
    registering = false;
    return off;
  }, [api]);

  useEffect(() => {
    if (!api) {
      return undefined;
    }
    const wanted = info ? file : null;
    if (wanted == null) {
      setLoading(false);
      if (score.backingTrack) {
        if (isPlaying(api)) {
          return undefined;
        }
        score.backingTrack = undefined;
        score.applyFlatSyncPoints([]);
        api.masterVolume = 1;
        // Back to the synthesizer (PlayerMode.EnabledAutomatic picks it without a backing track).
        api.updateSettings();
      }
      setLoaded(null);
      return undefined;
    }
    if (loaded?.which === wanted && loaded.info === info && score.backingTrack) {
      return undefined;
    }
    if (isPlaying(api)) {
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    bytesOf(wanted)
      .then((bytes) => {
        if (cancelled || !info) {
          return;
        }
        if (isPlaying(api)) {
          // Started while reading: switch once it stops.
          setLoading(false);
          return;
        }
        if (score.backingTrack) {
          const tick = api.tickPosition;
          if (loaded?.info !== info) {
            score.applyFlatSyncPoints(info.syncPoints);
            api.updateSyncPoints();
          }
          score.backingTrack.rawAudioFile = bytes;
          api.player?.loadBackingTrack(score);
          api.tickPosition = tick;
        } else {
          const track = new alphaTab.model.BackingTrack();
          track.rawAudioFile = bytes;
          score.backingTrack = track;
          score.applyFlatSyncPoints(info.syncPoints);
          // A new backing-track player loads the MIDI, the audio and the sync points when ready.
          api.updateSettings();
        }
        setLoaded({ which: wanted, info });
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setLoading(false);
          setError(
            e instanceof Error ? e.message : String(e || 'The recording could not be read.')
          );
        }
      });
    return () => {
      cancelled = true;
    };
    // bytesOf only reads refs and props listed here.
  }, [api, score, info, file, loaded, stoppedVersion]);

  const active = loaded != null && info != null && file != null && score.backingTrack != null;
  useEffect(() => {
    if (api && active) {
      api.masterVolume = volume;
    }
  }, [api, active, volume, loaded]);

  return { active, syncPoints: active && loaded ? loaded.info.syncPoints : null, loading, error };
}
