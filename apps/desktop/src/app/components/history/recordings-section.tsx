import React, { useEffect, useState } from 'react';
import { Card, cn, IconButton } from '@riffstreak/ui-shared';
import { FolderOpen, Trash2 } from 'lucide-react';
import { formatBarRange, formatDuration, formatSpeed } from '../../practice/practice-utils';
import { PlayButton, Scrubber } from '../../practice/recording/playback-controls';
import {
  type KeptRecording,
  recordingApi,
  recordingError,
} from '../../practice/recording/recording-api';
import {
  type AudioPlayer,
  type AudioSource,
  useAudioPlayer,
} from '../../practice/recording/use-audio-player';

/** How long the delete button waits for the confirming second click. */
const DELETE_CONFIRM_MS = 3000;

/** A kept recording as the player loads it. */
function keptSource(recording: KeptRecording): AudioSource {
  return {
    key: recording.id,
    load: async () => new Blob([await recordingApi.audio(recording.id)], { type: 'audio/mp4' }),
  };
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function details(recording: KeptRecording): string {
  const started = new Date(recording.takeStartedAt);
  const bits = [
    Number.isNaN(started.getTime()) ? null : dateFormat.format(started),
    formatDuration(recording.durationSecs * 1000),
    recording.accuracyPct != null ? `${Math.round(recording.accuracyPct)}%` : null,
    recording.speed != null && recording.speed !== 1 ? formatSpeed(recording.speed) : null,
    recording.barRange ? formatBarRange(recording.barRange) : null,
    recording.mix === 'full' ? 'with backing' : null,
  ];
  return bits.filter(Boolean).join(' · ');
}

const RecordingRow: React.FC<{
  recording: KeptRecording;
  player: AudioPlayer;
  onReveal: () => void;
  onDelete: () => void;
}> = ({ recording, player, onReveal, onDelete }) => {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!confirming) {
      return undefined;
    }
    const timer = window.setTimeout(() => setConfirming(false), DELETE_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  const source = keptSource(recording);
  // The loaded recording shows a scrubber in place of its details.
  const loaded = player.state?.key === recording.id && player.state.phase !== 'loading';
  return (
    <li className="flex items-center gap-3 px-3.5 py-2.5">
      <PlayButton player={player} source={source} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-body text-label">
          {recording.songTitle}
          {recording.artist ? <span className="text-secondary"> · {recording.artist}</span> : null}
        </p>
        {loaded ? (
          <Scrubber player={player} source={source} durationSecs={recording.durationSecs} />
        ) : (
          <p className="tabular truncate text-callout text-secondary">{details(recording)}</p>
        )}
      </div>
      <IconButton label="Show in Finder" icon={<FolderOpen />} onClick={onReveal} />
      <IconButton
        label={confirming ? 'Click again to delete' : 'Delete'}
        icon={<Trash2 />}
        className={cn(
          confirming && 'bg-[color-mix(in_srgb,var(--rs-red)_14%,transparent)] text-red-text'
        )}
        onClick={() => {
          if (confirming) {
            setConfirming(false);
            onDelete();
          } else {
            setConfirming(true);
          }
        }}
      />
    </li>
  );
};

/**
 * Take recordings kept with "Save Audio" (stored on this computer), newest first. Hidden outside
 * the desktop app and while there are none for the selected song.
 */
export const RecordingsSection: React.FC<{ songId: string | null }> = ({ songId }) => {
  const [recordings, setRecordings] = useState<KeptRecording[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const player = useAudioPlayer();

  useEffect(() => {
    if (!recordingApi.available()) {
      return undefined;
    }
    let cancelled = false;
    recordingApi
      .list()
      .then((list) => {
        if (!cancelled) setRecordings(list);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(recordingError(e, 'Could not load your recordings.'));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const shown = (recordings ?? []).filter((r) => songId == null || r.songId === songId);
  if (shown.length === 0 && !error) {
    return null;
  }

  const remove = (recording: KeptRecording): void => {
    player.release(recording.id);
    recordingApi
      .remove(recording.id)
      .then(() => setRecordings((list) => list?.filter((r) => r.id !== recording.id) ?? null))
      .catch((e: unknown) => setError(recordingError(e, 'Could not delete the recording.')));
  };

  const problem = error ?? player.error;
  return (
    <section>
      <div className="mb-2 flex items-baseline gap-2 px-0.5">
        <h2 className="text-headline text-label">Recordings</h2>
        <span className="text-callout text-secondary">{shown.length}</span>
      </div>
      {problem ? <p className="mb-2 px-0.5 text-callout text-red-text">{problem}</p> : null}
      {shown.length > 0 ? (
        <Card padding="none" className="overflow-hidden">
          <ul className="divide-y divide-separator">
            {shown.map((r) => (
              <RecordingRow
                key={r.id}
                recording={r}
                player={player}
                onReveal={() => {
                  recordingApi
                    .reveal(r.id)
                    .catch((e: unknown) => setError(recordingError(e, 'Could not show the file.')));
                }}
                onDelete={() => remove(r)}
              />
            ))}
          </ul>
        </Card>
      ) : null}
    </section>
  );
};
