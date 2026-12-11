import React from 'react';
import { MacButton } from '@riffstreak/ui-shared';
import { AudioLines, CircleCheck, LoaderCircle } from 'lucide-react';
import { formatDuration } from '../practice-utils';
import type { TakeAudio } from './use-take-recording';

interface SaveAudioButtonProps {
  audio: TakeAudio;
  onSave: () => void;
  onReveal: () => void;
  className?: string;
}

function saveTitle(audio: TakeAudio, length: string): string {
  if (audio.silent) {
    return 'Nothing audible was recorded during this take.';
  }
  if (audio.preparingBacking) {
    return 'Preparing the backing track without the metronome…';
  }
  return (
    audio.error ??
    `Keep the recording of this take (${length}). Otherwise it is deleted after 24 hours.`
  );
}

/**
 * Session report: keep the recording of this take (from Logic Pro or the audio input). Not
 * pressing it leaves the take to expire after 24 hours.
 */
export const SaveAudioButton: React.FC<SaveAudioButtonProps> = ({
  audio,
  onSave,
  onReveal,
  className,
}) => {
  const length = formatDuration(audio.durationSecs * 1000);
  if (audio.saved) {
    return (
      <MacButton
        className={className}
        icon={<CircleCheck className="text-green" />}
        onClick={onReveal}
        title={`Saved as “${audio.saved.fileName}”. Show in Finder`}
      >
        Audio Saved
      </MacButton>
    );
  }
  if (audio.saving) {
    return (
      <MacButton className={className} icon={<LoaderCircle className="animate-spin" />} disabled>
        Saving…
      </MacButton>
    );
  }
  return (
    <MacButton
      className={className}
      icon={<AudioLines />}
      onClick={onSave}
      disabled={audio.silent || audio.preparingBacking}
      title={saveTitle(audio, length)}
    >
      Save Audio
    </MacButton>
  );
};
