import React from 'react';
import { PlaybackControls } from './playback-controls';
import { recordingApi } from './recording-api';
import { SaveAudioButton } from './save-audio-button';
import { type AudioSource, useAudioPlayer } from './use-audio-player';
import type { TakeAudio } from './use-take-recording';

interface TakeAudioCardProps {
  audio: TakeAudio;
  /** Keeps the take ("Save Audio"); absent when it can only be listened to. */
  onSave?: () => void;
  onReveal: () => void;
}

/** Where the take's audio comes from: the temporary WAV until it is kept, then the kept file. */
function takeSource(audio: TakeAudio): AudioSource {
  const { saved, path } = audio;
  return {
    // The take path stays the key after saving, so audio already loaded keeps playing.
    key: path || (saved?.id ?? ''),
    load: async () =>
      saved
        ? new Blob([await recordingApi.audio(saved.id)], { type: 'audio/mp4' })
        : new Blob([await recordingApi.takeAudio(path)], { type: 'audio/wav' }),
  };
}

/**
 * Session report: listen to the take's Logic Pro recording and keep it. Unkept takes are
 * deleted after 24 hours.
 */
export const TakeAudioCard: React.FC<TakeAudioCardProps> = ({ audio, onSave, onReveal }) => {
  const player = useAudioPlayer();

  let note: React.ReactNode;
  if (audio.silent) {
    note =
      'Nothing audible came from Logic Pro during this take. Check that Logic Pro plays your tone and that RiffStreak may record system audio (Settings → Take Recording).';
  } else if (audio.saved) {
    note = `Saved as “${audio.saved.fileName}”. Find it under History → Recordings.`;
  } else {
    note = 'Not kept yet. Takes you don’t save are deleted after 24 hours.';
  }
  const problem = audio.error ? `Audio not saved: ${audio.error}` : player.error;

  return (
    <div className="rounded-card border border-separator bg-content-secondary px-3.5 py-3">
      {audio.silent ? null : (
        <div className="flex items-center gap-3">
          <PlaybackControls
            className="flex-1"
            player={player}
            source={takeSource(audio)}
            durationSecs={audio.durationSecs}
          />
          {onSave || audio.saved ? (
            <SaveAudioButton
              audio={audio}
              onSave={onSave ?? (() => undefined)}
              onReveal={onReveal}
            />
          ) : null}
        </div>
      )}
      <p
        className={
          audio.silent ? 'text-callout text-secondary' : 'mt-2 text-subheadline text-tertiary'
        }
      >
        {note}
      </p>
      {problem ? (
        <p role="alert" className="mt-1 text-callout text-red-text">
          {problem}
        </p>
      ) : null}
    </div>
  );
};
