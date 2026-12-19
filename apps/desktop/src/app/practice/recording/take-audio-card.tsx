import React, { useRef, useState } from 'react';
import { Slider } from '@riffstreak/ui-shared';
import { PlaybackControls } from './playback-controls';
import { GUITAR_ONLY, recordingApi, type RecordingGains } from './recording-api';
import { SaveAudioButton } from './save-audio-button';
import { type AudioSource, useAudioPlayer } from './use-audio-player';
import { heardGains, type TakeAudio } from './use-take-recording';
import type { TakeStemKind } from './backing-render';

interface TakeAudioCardProps {
  audio: TakeAudio;
  /** Keeps the take mixed with `gains` ("Save Audio"); absent when it can only be listened to. */
  onSave?: (gains: RecordingGains) => void;
  onReveal: () => void;
}

const STEM_LABELS: Record<TakeStemKind, { label: string; title: string }> = {
  backing: { label: 'Backing', title: 'Everything RiffStreak played during the take' },
  song: { label: 'Song', title: 'The song without its own part' },
  part: {
    label: 'Original part',
    title: 'The song’s own part: the guitar of its recording, or your track in the tab',
  },
};

const GAIN_STEP = 5;

function gainsKey(gains: RecordingGains): string {
  return [gains.guitar, ...gains.stems].map((g) => Math.round(g * 100)).join(',');
}

/** Where the take's mix with `gains` comes from: the temporary WAV until it is kept, then the kept file. */
export function takeSource(audio: TakeAudio, gains: RecordingGains): AudioSource {
  const { saved, path } = audio;
  return {
    // The take path stays in the key after saving, so audio already loaded keeps playing.
    key: `${path || (saved?.id ?? '')}#${gainsKey(gains)}`,
    load: async () =>
      saved
        ? new Blob([await recordingApi.audio(saved.id)], { type: 'audio/mp4' })
        : new Blob([await recordingApi.takeAudio(path, gains)], { type: 'audio/wav' }),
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
 * with what RiffStreak played), set how loud each part of it is, and keep it. Unkept takes are
 * deleted after 24 hours.
 */
export const TakeAudioCard: React.FC<TakeAudioCardProps> = ({ audio, onSave, onReveal }) => {
  const player = useAudioPlayer();
  // The gains belong to this take's stems: a new take, or its stems rendered again, start over.
  const stemsKey = `${audio.path}|${audio.stems.map((s) => `${s.kind}:${s.heard}`).join(',')}`;
  const [dragged, setDragged] = useState<{ key: string; gains: RecordingGains } | null>(null);
  const [committed, setCommitted] = useState<{ key: string; gains: RecordingGains } | null>(
    null
  );
  const heard = heardGains(audio.stems);
  const shown = dragged?.key === stemsKey ? dragged.gains : heard;
  const chosen = committed?.key === stemsKey ? committed.gains : heard;
  const mixable = !audio.silent && audio.stems.length > 0;

  let gains: RecordingGains = GUITAR_ONLY;
  if (audio.saved) {
    gains = chosen;
  } else if (mixable && !audio.preparingBacking) {
    // While the backing is rendered again, only the guitar is final (the recorded backing
    // still has the metronome).
    gains = chosen;
  }
  const source = takeSource(audio, gains);

  /** Mixes heard before the current one: their files are let go after the next change. */
  const earlier = useRef<string[]>([]);
  const commit = (next: RecordingGains): void => {
    setCommitted({ key: stemsKey, gains: next });
    const nextSource = takeSource(audio, next);
    if (nextSource.key === source.key) {
      return;
    }
    // Changing the mix mid-playback carries on from the same moment in the new one.
    const playing = player.state?.key === source.key ? player.state : null;
    if (playing?.phase === 'playing') {
      player.seek(nextSource, playing.position);
    }
    for (const key of earlier.current) {
      if (key !== nextSource.key) {
        player.release(key);
      }
    }
    earlier.current = [source.key];
  };

  const setGain = (index: number, pct: number, done: boolean): void => {
    const value = pct / 100;
    const next: RecordingGains =
      index < 0
        ? { ...shown, guitar: value }
        : { ...shown, stems: shown.stems.map((g, i) => (i === index ? value : g)) };
    setDragged({ key: stemsKey, gains: next });
    if (done) {
      commit(next);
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

  const rows = [
    { index: -1, label: 'Your guitar', title: 'Your guitar', gain: shown.guitar },
    ...audio.stems.map((stem, index) => ({
      index,
      ...STEM_LABELS[stem.kind],
      gain: shown.stems[index] ?? 0,
    })),
  ];
  const lockedMix = audio.saving || audio.saved != null || audio.preparingBacking;

  return (
    <div className="rounded-card border border-separator bg-content-secondary px-3.5 py-3">
      {mixable && !audio.saved ? (
        <div className="mb-2.5 grid grid-cols-[auto_1fr_auto] items-center gap-x-2.5 gap-y-1">
          {rows.map((row) => {
            const pct = Math.round(row.gain * 100);
            return (
              <React.Fragment key={row.index}>
                <span className="text-callout text-secondary" title={row.title}>
                  {row.label}
                </span>
                <Slider
                  aria-label={`${row.label} volume`}
                  aria-valuetext={`${pct} percent`}
                  min={0}
                  max={100}
                  step={GAIN_STEP}
                  value={pct}
                  disabled={lockedMix}
                  onChange={(v) => setGain(row.index, v, false)}
                  onCommit={(v) => setGain(row.index, v, true)}
                />
                <span className="tabular w-9 text-right text-callout text-secondary">{pct}%</span>
              </React.Fragment>
            );
          })}
        </div>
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
            <SaveAudioButton audio={audio} onSave={() => onSave?.(gains)} onReveal={onReveal} />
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
