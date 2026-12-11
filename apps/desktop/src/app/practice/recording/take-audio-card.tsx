import React, { useState } from 'react';
import { SegmentedControl } from '@riffstreak/ui-shared';
import { PlaybackControls } from './playback-controls';
import { recordingApi, type RecordingMix } from './recording-api';
import { SaveAudioButton } from './save-audio-button';
import { type AudioSource, useAudioPlayer } from './use-audio-player';
import type { TakeAudio } from './use-take-recording';

interface TakeAudioCardProps {
  audio: TakeAudio;
  /** Keeps the take in `mix` ("Save Audio"); absent when it can only be listened to. */
  onSave?: (mix: RecordingMix) => void;
  onReveal: () => void;
}

const MIX_OPTIONS: Array<{ value: RecordingMix; label: string; title: string }> = [
  {
    value: 'full',
    label: 'With backing',
    title: 'What you heard: your guitar with the backing track and metronome',
  },
  { value: 'guitar', label: 'Guitar only', title: 'Only your guitar' },
];

/** Where `mix` of the take comes from: the temporary WAV until it is kept, then the kept file. */
export function takeSource(audio: TakeAudio, mix: RecordingMix): AudioSource {
  const { saved, path } = audio;
  return {
    // The take path stays in the key after saving, so audio already loaded keeps playing.
    key: `${path || (saved?.id ?? '')}#${mix}`,
    load: async () =>
      saved
        ? new Blob([await recordingApi.audio(saved.id)], { type: 'audio/mp4' })
        : new Blob([await recordingApi.takeAudio(path, mix)], { type: 'audio/wav' }),
  };
}

/** Why a take recorded no audible guitar, and what to check. */
function silentNote(audio: TakeAudio): string {
  if (audio.source?.kind === 'input') {
    return `Nothing audible came from “${audio.source.name}” during this take. Check the device and channel in Settings → Input.`;
  }
  return 'Nothing audible came from Logic Pro during this take. Check that Logic Pro plays your tone and that RiffStreak may record system audio (Settings → Take Recording).';
}

/**
 * Session report: listen to the take's recording (the guitar from Logic Pro or the audio input,
 * with or without RiffStreak's backing track) and keep it. Unkept takes are deleted after 24
 * hours.
 */
export const TakeAudioCard: React.FC<TakeAudioCardProps> = ({ audio, onSave, onReveal }) => {
  const player = useAudioPlayer();
  const [chosen, setChosen] = useState<RecordingMix>('full');
  let mix: RecordingMix = 'guitar';
  if (audio.saved) {
    mix = audio.saved.mix;
  } else if (audio.hasBacking && !audio.preparingBacking) {
    // While the backing is rendered again, only the guitar is final (the recorded backing
    // still has the metronome).
    mix = chosen;
  }
  const source = takeSource(audio, mix);

  // Switching mixes mid-playback carries on from the same moment in the other mix.
  const changeMix = (next: RecordingMix): void => {
    const playing = player.state?.key === source.key ? player.state : null;
    setChosen(next);
    if (playing?.phase === 'playing') {
      player.seek(takeSource(audio, next), playing.position);
    }
  };

  let note: string;
  if (audio.silent) {
    note = silentNote(audio);
  } else if (audio.preparingBacking) {
    note = 'Preparing the backing track without the metronome…';
  } else if (audio.saved) {
    const withBacking = audio.saved.mix === 'full' ? ', with the backing track' : '';
    note = `Saved as “${audio.saved.fileName}”${withBacking}. Find it under History → Recordings.`;
  } else {
    note = 'Not kept yet. Takes you don’t save are deleted after 24 hours.';
  }
  const problem = audio.error ? `Audio not saved: ${audio.error}` : player.error;

  return (
    <div className="rounded-card border border-separator bg-content-secondary px-3.5 py-3">
      {!audio.silent && audio.hasBacking ? (
        <SegmentedControl<RecordingMix>
          className="mb-2.5"
          size="small"
          aria-label="Mix"
          value={audio.preparingBacking ? chosen : mix}
          onChange={changeMix}
          options={MIX_OPTIONS}
          disabled={audio.saving || audio.saved != null || audio.preparingBacking}
        />
      ) : null}
      {audio.silent ? null : (
        <div className="flex items-center gap-3">
          <PlaybackControls
            className="flex-1"
            player={player}
            source={source}
            durationSecs={audio.durationSecs}
          />
          {onSave || audio.saved ? (
            <SaveAudioButton audio={audio} onSave={() => onSave?.(mix)} onReveal={onReveal} />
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
