import React, { useState } from 'react';
import { cn, IconButton, Slider } from '@riffstreak/ui-shared';
import { LoaderCircle, Pause, Play } from 'lucide-react';
import { formatDuration } from '../practice-utils';
import type { AudioPlayer, AudioPlayerState, AudioSource } from './use-audio-player';

interface ControlProps {
  player: AudioPlayer;
  source: AudioSource;
  disabled?: boolean;
  className?: string;
}

interface ScrubberProps extends ControlProps {
  /** Seconds; known before the file is loaded. */
  durationSecs: number;
}

function clock(seconds: number): string {
  return formatDuration(Math.floor(seconds) * 1000);
}

function stateOf(player: AudioPlayer, source: AudioSource): AudioPlayerState | null {
  return player.state?.key === source.key ? player.state : null;
}

/** Play / pause (a spinner while the file loads). */
export const PlayButton: React.FC<ControlProps> = ({ player, source, disabled, className }) => {
  const phase = stateOf(player, source)?.phase;
  let icon = <Play />;
  if (phase === 'loading') {
    icon = <LoaderCircle className="animate-spin" />;
  } else if (phase === 'playing') {
    icon = <Pause />;
  }
  return (
    <IconButton
      className={className}
      label={phase === 'playing' ? 'Pause' : 'Play'}
      icon={icon}
      active={phase === 'playing'}
      disabled={disabled}
      onClick={() => player.toggle(source)}
    />
  );
};

/** Position slider plus "0:12 / 1:45". */
export const Scrubber: React.FC<ScrubberProps> = ({
  player,
  source,
  durationSecs,
  disabled,
  className,
}) => {
  // While the thumb is dragged it shows the dragged time; the audio jumps on release.
  const [scrub, setScrub] = useState<number | null>(null);
  const mine = stateOf(player, source);
  const duration = mine?.duration ?? durationSecs;
  const position = scrub ?? mine?.position ?? 0;
  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
      <Slider
        className="min-w-0 flex-1"
        aria-label="Position"
        aria-valuetext={`${clock(position)} of ${clock(duration)}`}
        min={0}
        max={Math.max(duration, 0.1)}
        step={0.1}
        value={Math.min(position, duration)}
        disabled={disabled || mine?.phase === 'loading'}
        onChange={setScrub}
        onCommit={(seconds) => {
          // Also called on any key-up (e.g. Tab onto the slider): only a real move seeks.
          if (scrub == null) {
            return;
          }
          setScrub(null);
          player.seek(source, seconds);
        }}
      />
      <span className="tabular shrink-0 text-callout text-secondary">
        {clock(position)} / {clock(duration)}
      </span>
    </div>
  );
};

/** Play / pause, then the scrubber: one recording of an `AudioPlayer`. */
export const PlaybackControls: React.FC<ScrubberProps> = ({ className, ...props }) => (
  <div className={cn('flex min-w-0 items-center gap-2.5', className)}>
    <PlayButton {...props} />
    <Scrubber className="flex-1" {...props} />
  </div>
);
