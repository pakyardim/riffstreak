import React from 'react';
import { Card, EmptyState, MacButton, ProgressRing } from '@riffstreak/ui-shared';
import { ChevronRight, Library, Music2 } from 'lucide-react';
import { formatPct, formatRelativeTime } from './format';
import { useNavigation } from '../../navigation';
import type { Resource } from './use-today-data';
import type { SongListItemDto } from '../../api/songs-api';

const MAX_SONGS = 4;

/** Most recently practiced songs first; songs never practiced follow, newest first. */
export function pickRecentSongs(songs: SongListItemDto[], max = MAX_SONGS): SongListItemDto[] {
  const time = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);
  return [...songs]
    .sort(
      (a, b) =>
        time(b.lastPracticedAt) - time(a.lastPracticedAt) || time(b.createdAt) - time(a.createdAt)
    )
    .slice(0, max);
}

const SongRow: React.FC<{ song: SongListItemDto; onOpen: () => void }> = ({ song, onOpen }) => {
  const practiced = song.lastPracticedAt !== null;
  const detail = practiced
    ? `Last ${formatPct(song.lastAccuracyPct)} · ${formatRelativeTime(song.lastPracticedAt ?? '')}`
    : 'Not practiced yet';
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="focus-ring-inset flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-150 ease-mac hover:bg-fill-secondary active:bg-fill"
      >
        <span
          aria-hidden
          className="grid size-9 shrink-0 place-items-center rounded-control bg-fill text-secondary"
        >
          <Music2 className="size-4" strokeWidth={1.75} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-headline text-label">{song.title}</span>
          <span className="block truncate text-callout text-secondary">
            {song.artist ?? 'Unknown artist'}
          </span>
        </span>
        <span className="hidden shrink-0 text-right @md:block">
          <span className="block text-callout text-secondary tabular">{detail}</span>
          <span className="block text-subheadline text-tertiary tabular">
            {song.bestAccuracyPct === null ? '' : `Best ${formatPct(song.bestAccuracyPct)}`}
          </span>
        </span>
        <ProgressRing
          value={song.bestAccuracyPct}
          size={30}
          thickness={3.5}
          showValue={false}
          aria-label={
            song.bestAccuracyPct === null
              ? 'No accuracy yet'
              : `Best accuracy ${Math.round(song.bestAccuracyPct)} percent`
          }
        />
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-tertiary" />
      </button>
    </li>
  );
};

export const KeepPracticing: React.FC<{ songs: Resource<SongListItemDto[]> }> = ({ songs }) => {
  const { navigate } = useNavigation();
  const list = songs.state === 'ready' ? pickRecentSongs(songs.data) : [];

  return (
    <Card padding="none" className="@container flex flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-4">
        <h2 className="text-headline text-label">Keep practicing</h2>
        {songs.state === 'ready' && songs.data.length > 0 && (
          <MacButton
            variant="borderless"
            size="small"
            onClick={() => navigate({ name: 'library' })}
          >
            Show All
          </MacButton>
        )}
      </div>

      {songs.state === 'ready' && list.length > 0 && (
        <ul className="divide-y divide-separator border-t border-separator">
          {list.map((song) => (
            <SongRow
              key={song.id}
              song={song}
              onOpen={() => navigate({ name: 'song', songId: song.id, title: song.title })}
            />
          ))}
        </ul>
      )}

      {songs.state === 'ready' && list.length === 0 && (
        <EmptyState
          className="py-8"
          icon={<Library />}
          title="No songs yet"
          message="Add a Guitar Pro or MIDI file to your library, then come back here to pick up where you left off."
          action={<MacButton onClick={() => navigate({ name: 'library' })}>Open Library</MacButton>}
        />
      )}

      {songs.state !== 'ready' && (
        <p className="grid flex-1 place-items-center px-4 py-10 text-callout text-tertiary">
          {songs.state === 'loading' ? 'Loading…' : 'Your songs are unavailable.'}
        </p>
      )}
    </Card>
  );
};
