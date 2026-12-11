import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MacButton, SearchField, Switch } from '@riffstreak/ui-shared';
import { FileAudio, LoaderCircle, Search, TriangleAlert, Youtube } from 'lucide-react';
import {
  rankCandidates,
  searchQuery,
  songAudioApi,
  SONG_AUDIO_STEP_LABELS,
  type SongAudioCandidate,
  type SongAudioInfo,
  type SongAudioTools,
} from './song-audio-api';
import { InlineNotice, InspectorSection } from '../ui/inspector';
import type { PrepareStep, UseSongRecordingResult } from './use-song-recording';

export interface RecordingPanelProps {
  recording: UseSongRecordingResult;
  song: { title: string; artist: string | null; durationMs: number | null };
  /** The user wants the recording to play (settings.backingSource). */
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  /** Why the tab's sounds play although the recording is on (free mode, Metronome Only). */
  inactiveReason: string | null;
  /** A take or "Listen" plays: the recording cannot be switched or replaced now. */
  busy: boolean;
  /** The tab is rendered (the aligner needs alphaTab's synth). */
  canPrepare: boolean;
  loadingFile: boolean;
  playError: string | null;
}

const STEP_LABELS: Record<PrepareStep, string> = {
  render: 'Rendering the tab…',
  ...SONG_AUDIO_STEP_LABELS,
};

const DELETE_CONFIRM_MS = 3000;

function formatSecs(secs: number | null): string {
  if (secs == null || !Number.isFinite(secs)) {
    return '';
  }
  const s = Math.round(secs);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function sourceLabel(info: SongAudioInfo): string {
  const source = info.source;
  if (source.kind === 'youtube') {
    return `YouTube: ${source.title}${source.channel ? ` (${source.channel})` : ''}`;
  }
  if (source.kind === 'upload') {
    return source.name;
  }
  return source.path.split('/').pop() ?? source.path;
}

/**
 * Inspector section of the song's recording: make one (a YouTube video or an audio file; the
 * guitar is separated and the tab placed on it, a couple of minutes), play it in place of the
 * tab's sounds, delete it.
 */
export const RecordingPanel: React.FC<RecordingPanelProps> = ({
  recording,
  song,
  enabled,
  onEnabledChange,
  inactiveReason,
  busy,
  canPrepare,
  loadingFile,
  playError,
}) => {
  const [finding, setFinding] = useState(false);
  const [tools, setTools] = useState<SongAudioTools | null>(null);
  const [query, setQuery] = useState(() => searchQuery(song));
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<SongAudioCandidate[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!finding || tools) {
      return;
    }
    songAudioApi
      .tools()
      .then(setTools)
      .catch(() => setTools(null));
  }, [finding, tools]);

  useEffect(() => {
    if (!confirmingDelete) {
      return undefined;
    }
    const timer = window.setTimeout(() => setConfirmingDelete(false), DELETE_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirmingDelete]);

  const search = useCallback(() => {
    const q = query.trim();
    if (!q) {
      return;
    }
    setSearching(true);
    setSearchError(null);
    songAudioApi
      .search(q)
      .then((found) => setCandidates(rankCandidates(found, song)))
      .catch((e: unknown) => setSearchError(typeof e === 'string' ? e : 'The search failed.'))
      .finally(() => setSearching(false));
  }, [query, song]);

  const { status, info, preparing, error, prepare, remove, clearError } = recording;
  if (status === 'unavailable') {
    return null;
  }

  const choose = (choice: Parameters<typeof prepare>[0]): void => {
    setFinding(false);
    setCandidates(null);
    prepare(choice);
  };

  const toolsMissing = tools != null && (!tools.ffmpeg || !tools.separator || !tools.aligner);
  const canSearch = tools == null || tools.ytDlp;

  const finder = (
    <div className="flex flex-col gap-2">
      {toolsMissing ? (
        <InlineNotice tone="yellow" icon={<TriangleAlert />}>
          The separation tools are not installed. Run <code>tools/backing/install.sh</code> in the
          RiffStreak folder, then try again.
        </InlineNotice>
      ) : null}
      {canSearch ? (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
        >
          <SearchField
            value={query}
            onChange={setQuery}
            placeholder="Artist - Title"
            aria-label="Search YouTube"
            className="w-auto min-w-0 flex-1"
          />
          <MacButton type="submit" size="small" icon={<Search />} disabled={searching}>
            Search
          </MacButton>
        </form>
      ) : (
        <InlineNotice tone="neutral" icon={<Youtube />}>
          Install yt-dlp (<code>brew install yt-dlp</code>) to find the song on YouTube.
        </InlineNotice>
      )}
      {searching ? (
        <div className="flex items-center gap-1.5 text-callout text-secondary">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
          Searching YouTube…
        </div>
      ) : null}
      {searchError ? (
        <InlineNotice tone="red" icon={<TriangleAlert />}>
          {searchError}
        </InlineNotice>
      ) : null}
      {candidates?.length === 0 ? (
        <p className="text-callout text-secondary">Nothing found.</p>
      ) : null}
      {candidates && candidates.length > 0 ? (
        <ul className="flex flex-col gap-1" aria-label="YouTube results">
          {candidates.slice(0, 6).map((c, i) => (
            <li key={c.id}>
              <button
                type="button"
                disabled={!canPrepare || toolsMissing}
                onClick={() => choose({ kind: 'youtube', candidate: c })}
                className="flex w-full flex-col items-start gap-0.5 rounded-control px-2 py-1.5 text-left hover:bg-fill-secondary disabled:opacity-40"
                title={`Use this video (${c.title})`}
              >
                <span className="line-clamp-2 text-callout text-label">
                  {i === 0 ? <span className="font-medium">Best match · </span> : null}
                  {c.title}
                </span>
                <span className="tabular text-subheadline text-secondary">
                  {[c.channel, formatSecs(c.durationSecs)].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-1.5">
        <MacButton
          size="small"
          icon={<FileAudio />}
          disabled={!canPrepare || toolsMissing}
          onClick={() => fileInput.current?.click()}
        >
          Choose a File…
        </MacButton>
        <MacButton size="small" variant="borderless" onClick={() => setFinding(false)}>
          Cancel
        </MacButton>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept="audio/*,video/*,.flac,.m4a,.mp3,.wav,.ogg,.opus,.webm"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            choose({ kind: 'file', file });
          }
        }}
      />
    </div>
  );

  return (
    <InspectorSection title="Recording">
      <div className="flex flex-col gap-3">
        {status === 'loading' ? <p className="text-callout text-secondary">Checking…</p> : null}

        {status === 'ready' && info ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="rs-recording-switch" className="text-body text-label">
                Play the recording
              </label>
              <Switch
                id="rs-recording-switch"
                size="small"
                checked={enabled}
                disabled={busy}
                onChange={onEnabledChange}
              />
            </div>
            <p className="text-callout text-secondary" title={sourceLabel(info)}>
              <span className="line-clamp-2">{sourceLabel(info)}</span>
            </p>
            {enabled ? (
              <p className="text-subheadline text-secondary">
                Backing picks the file: Full Mix plays the original, Mute My Part the song without
                the guitar, My Part Only the guitar alone.
              </p>
            ) : null}
            {enabled && inactiveReason ? (
              <InlineNotice tone="neutral" icon={<TriangleAlert />}>
                {inactiveReason}
              </InlineNotice>
            ) : null}
            {enabled && loadingFile ? (
              <div className="flex items-center gap-1.5 text-callout text-secondary">
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
                Loading the recording…
              </div>
            ) : null}
            {playError ? (
              <InlineNotice tone="red" icon={<TriangleAlert />}>
                {playError}
              </InlineNotice>
            ) : null}
          </>
        ) : null}

        {status === 'none' && !preparing && !finding ? (
          <p className="text-callout text-secondary">
            Play the song&apos;s real recording in place of the tab&apos;s sounds, with or without
            its guitar. The tab follows the recording.
          </p>
        ) : null}

        {preparing ? (
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1.5 text-callout text-label">
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
              {STEP_LABELS[preparing]}
            </div>
            <p className="text-subheadline text-secondary">
              Takes about two minutes. You can keep practising meanwhile.
            </p>
          </div>
        ) : null}

        {error ? (
          <InlineNotice tone="red" icon={<TriangleAlert />}>
            <span className="break-words">{error}</span>{' '}
            <button type="button" className="underline" onClick={clearError}>
              Dismiss
            </button>
          </InlineNotice>
        ) : null}

        {finding ? finder : null}

        {!finding && !preparing && status !== 'loading' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <MacButton
              size="small"
              disabled={!canPrepare || busy}
              onClick={() => {
                setFinding(true);
                setTools(null);
              }}
            >
              {info ? 'Replace…' : 'Add Recording…'}
            </MacButton>
            {info ? (
              <MacButton
                size="small"
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  if (confirmingDelete) {
                    setConfirmingDelete(false);
                    remove();
                  } else {
                    setConfirmingDelete(true);
                  }
                }}
              >
                {confirmingDelete ? 'Click Again to Delete' : 'Delete'}
              </MacButton>
            ) : null}
          </div>
        ) : null}
      </div>
    </InspectorSection>
  );
};
