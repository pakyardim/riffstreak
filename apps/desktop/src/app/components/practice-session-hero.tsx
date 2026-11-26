import React from 'react';
import { Badge, type BadgeTone, Card, MacButton, Meter, cn } from '@riffstreak/ui-shared';
import { AlertTriangle, Cable, Mic, Play, Square } from 'lucide-react';
import { formatLevelDb } from './format-level-db';
import { useAudioInputControls, useAudioInputLevel } from '../audio/audio-input-context';
import { useSession } from '../contexts/session-context';
import { useNavigation } from '../navigation';

/**
 * Live input meter + dB readout. Reads the level itself so only this row re-renders ~10x/s, and
 * passively, so showing it never keeps the input open while the tracker is stopped.
 */
const InputLevel: React.FC = () => {
  const levelDb = useAudioInputLevel({ passive: true });
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      <Meter levelDb={levelDb} className="min-w-24 flex-1" />
      <span className="w-14 shrink-0 text-right text-callout text-secondary tabular">
        {formatLevelDb(levelDb)}
      </span>
    </div>
  );
};

interface TrackerState {
  label: string;
  tone: BadgeTone;
  live: boolean;
}

const DOT_COLOR: Record<BadgeTone, string> = {
  neutral: 'bg-tertiary',
  accent: 'bg-accent',
  green: 'bg-green',
  yellow: 'bg-yellow',
  red: 'bg-red',
  blue: 'bg-blue',
};

export const PracticeSessionHero: React.FC<{ className?: string }> = ({ className }) => {
  const {
    status,
    totalTimeMs,
    dailyTotalTimeMs,
    formatTime,
    stopSession,
    startSession,
    sourceKind,
    isPlaying,
    error,
  } = useSession();
  const { devices, activeDeviceId, settings, usingFallbackDevice } = useAudioInputControls();
  const { navigate } = useNavigation();

  const isStopped = status === 'stopped';
  const isInterface = sourceKind === 'interface';
  const SourceIcon = isInterface ? Cable : Mic;
  const deviceId = activeDeviceId || settings.deviceId;
  const deviceLabel =
    devices.find((d) => d.deviceId === deviceId)?.label ??
    (settings.deviceId ? 'Selected device' : 'System default input');

  let state: TrackerState;
  if (status === 'stopped') {
    state = { label: 'Standby', tone: 'neutral', live: false };
  } else if (status === 'error') {
    state = { label: 'Unavailable', tone: 'red', live: false };
  } else if (status === 'initializing') {
    state = { label: 'Starting…', tone: 'neutral', live: false };
  } else {
    state = { label: isPlaying ? 'Playing' : 'Live', tone: 'green', live: true };
  }

  let statusText: string;
  if (status === 'stopped') {
    statusText = 'Press Start to count your practice time.';
  } else if (status === 'error') {
    statusText = 'Audio input unavailable';
  } else if (status === 'initializing') {
    statusText = 'Opening audio input…';
  } else if (isPlaying) {
    statusText = 'Counting while you play.';
  } else {
    statusText = isInterface ? 'Waiting for your guitar signal…' : 'Listening for your guitar…';
  }

  return (
    <Card padding="none" className={cn('overflow-hidden', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 p-6">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-headline text-label">Practice time today</h2>
            <Badge
              tone={state.tone}
              icon={
                <span aria-hidden className={cn('size-1.5 rounded-full', DOT_COLOR[state.tone])} />
              }
            >
              {state.label}
            </Badge>
          </div>
          <p
            className="mt-1.5 text-[44px] font-semibold leading-[48px] tracking-tight text-label tabular"
            aria-live="off"
          >
            {formatTime(dailyTotalTimeMs + totalTimeMs)}
          </p>
          <p className="mt-1 text-callout text-secondary">
            <span className="tabular">This session {formatTime(totalTimeMs)}</span>
            <span aria-hidden> · </span>
            <span>{statusText}</span>
          </p>
        </div>

        {isStopped ? (
          <MacButton
            variant="prominent"
            size="large"
            icon={<Play aria-hidden className="fill-current" />}
            onClick={startSession}
            className="min-w-28"
          >
            Start
          </MacButton>
        ) : (
          <MacButton
            size="large"
            icon={<Square aria-hidden className="fill-current" />}
            onClick={stopSession}
            className="min-w-28"
          >
            Stop
          </MacButton>
        )}
      </div>

      {(error || usingFallbackDevice) && (
        <div
          role="status"
          className={cn(
            'flex items-start gap-2 border-t border-separator px-6 py-2.5 text-callout',
            error ? 'text-red-text' : 'text-secondary'
          )}
        >
          <AlertTriangle
            aria-hidden
            className={cn('mt-px size-3.5 shrink-0', error ? 'text-red-text' : 'text-yellow')}
          />
          <span>
            {error ??
              'Your selected input device is not connected. Using the system default input.'}
          </span>
        </div>
      )}

      <div className="border-t border-separator bg-content-secondary px-6 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex min-w-0 max-w-[45%] items-center gap-2">
            <SourceIcon aria-hidden className="size-4 shrink-0 text-secondary" strokeWidth={1.75} />
            <span className="shrink-0 text-body text-label">
              {isInterface ? 'Audio Interface' : 'Microphone'}
            </span>
            <span className="truncate text-callout text-secondary" title={deviceLabel}>
              {deviceLabel}
            </span>
          </div>
          <InputLevel />
          <MacButton
            variant="borderless"
            size="small"
            onClick={() => navigate({ name: 'settings' })}
          >
            Change Input
          </MacButton>
        </div>
        <p className="mt-1 text-subheadline text-tertiary">
          {isInterface
            ? 'Time counts whenever your guitar signal is above the noise gate.'
            : 'Sound recognition tells your guitar apart from other noise in the room.'}
        </p>
      </div>
    </Card>
  );
};
