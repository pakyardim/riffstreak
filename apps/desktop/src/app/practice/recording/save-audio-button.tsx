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

/**
 * Session report footer: keep the Logic Pro recording of this take. Not pressing it leaves the
 * take to expire after 24 hours.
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
      disabled={audio.silent}
      title={
        audio.silent
          ? 'Nothing audible came from Logic Pro during this take. Check that Logic Pro is playing your tone and that RiffStreak may record system audio.'
          : (audio.error ??
            `Keep the Logic Pro recording of this take (${length}). Otherwise it is deleted after 24 hours.`)
      }
    >
      Save Audio
    </MacButton>
  );
};
