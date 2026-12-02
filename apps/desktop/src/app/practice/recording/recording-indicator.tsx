import React from 'react';
import { cn } from '@riffstreak/ui-shared';
import { recordingSourceName } from './recording-api';
import type { LiveRecording } from './use-take-recording';

/**
 * Small "REC" lamp next to the transport LCD while a take is recorded (from Logic Pro, or the
 * audio input while Logic Pro is closed). When the recording could not start it stays grey, with
 * the reason in the tooltip.
 */
export const RecordingIndicator: React.FC<{ live: LiveRecording; className?: string }> = ({
  live,
  className,
}) => {
  if (live.state === 'off') {
    return null;
  }
  const failed = live.state === 'failed';
  let title: string;
  if (failed) {
    title = `Not recording: ${live.reason}`;
  } else if (live.state === 'starting') {
    title = 'Starting the recording…';
  } else {
    const closed = live.source.kind === 'input' ? ' (Logic Pro is not open)' : '';
    title = `Recording ${recordingSourceName(live.source)}${closed}. Keep it with Save Audio in the session report.`;
  }
  return (
    <span
      role="status"
      title={title}
      aria-label={failed ? `Not recording: ${live.reason}` : 'Recording'}
      className={cn(
        'flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-caption font-semibold tracking-wide',
        failed
          ? 'bg-fill text-tertiary line-through'
          : 'bg-[color-mix(in_srgb,var(--rs-red)_14%,transparent)] text-red-text',
        className
      )}
    >
      <span
        aria-hidden
        className={cn(
          'size-2 rounded-full',
          failed ? 'bg-tertiary' : 'bg-red',
          live.state === 'recording' && 'animate-pulse'
        )}
      />
      REC
    </span>
  );
};
