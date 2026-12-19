import { useEffect } from 'react';
import { planBacking, sameTickRange, toAlphaTabPlaybackRange } from './practice-utils';
import type { AlphaTabApi } from './alphatab-view';
import type { BackingMode } from '../api/songs-api';
import type * as alphaTab from '@coderline/alphatab';
import type { TickRange } from '@riffstreak/practice-engine';

export interface AlphaTabPlaybackConfig {
  api: AlphaTabApi | null;
  score: alphaTab.model.Score | null;
  playerReady: boolean;
  /** Bumped whenever alphaTab (re)loaded the MIDI — mute states are re-applied then. */
  midiVersion: number;
  trackIndex: number;
  backing: BackingMode;
  /** Gain of the song's tracks, 0..1 (default 1). The metronome is not affected. */
  backingVolume?: number;
  /** Gain of your track under a full backing, 0..1 (default 1): it plays quietly under yours. */
  partVolume?: number;
  metronome: boolean;
  countIn: boolean;
  speed: number;
  /** Section on the playback timeline (exclusive end); null = whole song. */
  range: TickRange | null;
  looping: boolean;
  metronomeVolume?: number;
  /**
   * The song's recording plays (alphaTab's backing-track player): it has no metronome and no
   * count-in (the page counts in itself), and its volume is the master volume.
   */
  recording?: boolean;
}

/**
 * Mix gain of the metronome / count-in click. Above 1 so the click cuts through the full
 * backing mix (alphaTab does not clamp it; the click is a short percussion hit).
 */
export const DEFAULT_METRONOME_VOLUME = 1.8;

/** Apply a track mix to alphaTab's synth. */
export function applyBacking(
  api: AlphaTabApi,
  score: alphaTab.model.Score,
  backing: BackingMode,
  myTrack: number,
  volume = 1,
  partVolume = 1
): void {
  const tracks = score.tracks;
  if (tracks.length === 0) {
    return;
  }
  const plan = planBacking(
    backing,
    tracks.map((t) => t.index),
    myTrack
  );
  const byIndex = (indexes: number[]): alphaTab.model.Track[] =>
    tracks.filter((t) => indexes.includes(t.index));
  api.changeTrackSolo(tracks, false);
  api.changeTrackVolume(tracks, volume);
  const mine = tracks.filter((t) => t.index === myTrack);
  if (backing === 'full' && partVolume !== 1 && mine.length > 0) {
    api.changeTrackVolume(mine, volume * partVolume);
  }
  const mute = byIndex(plan.mute);
  const unmute = byIndex(plan.unmute);
  if (unmute.length > 0) {
    api.changeTrackMute(unmute, false);
  }
  if (mute.length > 0) {
    api.changeTrackMute(mute, true);
  }
}

/**
 * Keeps alphaTab's player (speed, metronome, count-in, track mix, playback range, looping)
 * in sync with the practice settings.
 */
export function useAlphaTabPlayback(cfg: AlphaTabPlaybackConfig): void {
  const {
    api,
    score,
    playerReady,
    midiVersion,
    trackIndex,
    backing,
    backingVolume = 1,
    partVolume = 1,
    metronome,
    countIn,
    speed,
    range,
    looping,
    metronomeVolume = DEFAULT_METRONOME_VOLUME,
    recording = false,
  } = cfg;

  useEffect(() => {
    if (api) {
      api.playbackSpeed = speed;
    }
  }, [api, speed, playerReady]);

  useEffect(() => {
    if (api) {
      api.metronomeVolume = metronome && !recording ? metronomeVolume : 0;
    }
  }, [api, metronome, metronomeVolume, playerReady, recording]);

  useEffect(() => {
    if (api) {
      api.countInVolume = countIn && !recording ? metronomeVolume : 0;
    }
  }, [api, countIn, metronomeVolume, playerReady, recording]);

  useEffect(() => {
    if (api && score) {
      applyBacking(api, score, backing, trackIndex, backingVolume, partVolume);
    }
  }, [api, score, backing, backingVolume, partVolume, trackIndex, midiVersion, playerReady]);

  useEffect(() => {
    if (!api?.tickCache) {
      return;
    }
    // A drag selection comes back unchanged (same range), so it is never overwritten here.
    const wanted = toAlphaTabPlaybackRange(range);
    if (!sameTickRange(api.playbackRange, wanted)) {
      api.playbackRange = wanted;
    }
  }, [api, range, midiVersion, playerReady]);

  useEffect(() => {
    if (api) {
      api.isLooping = looping;
    }
  }, [api, looping, playerReady]);
}
