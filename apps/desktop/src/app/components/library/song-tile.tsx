import React, { useCallback, useRef, useState } from 'react';
import { Badge, type BadgeTone, cn, IconButton } from '@riffstreak/ui-shared';
import { Ellipsis, Play, Trash2 } from 'lucide-react';
import { SongArtwork } from './song-artwork';
import { SongMenu, type SongMenuItem } from './song-menu';
import { FORMAT_LABELS, formatPct, formatRelativeTime } from '../../practice/practice-utils';
import type { SongListItemDto } from '../../api/songs-api';
import type { SongFormat } from '@riffstreak/practice-engine';

const FORMAT_TONE: Record<SongFormat, BadgeTone> = {
  'guitar-pro': 'accent',
  midi: 'blue',
  musicxml: 'neutral',
};

const FORMAT_SHORT: Record<SongFormat, string> = {
  'guitar-pro': 'GP',
  midi: 'MIDI',
  musicxml: 'XML',
};

export function songArtist(song: Pick<SongListItemDto, 'artist' | 'summary'>): string {
  return (song.artist || song.summary.artist || '').trim();
}

export interface SongTileProps {
  song: SongListItemDto;
  onOpen: () => void;
  onRequestDelete: () => void;
}

/** Music-app style library tile: artwork, title, artist, format and best accuracy. */
export const SongTile: React.FC<SongTileProps> = ({ song, onOpen, onRequestDelete }) => {
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const overflowButton = useRef<HTMLButtonElement>(null);
  const artist = songArtist(song);
  const played = song.attemptCount > 0 && song.bestAccuracyPct != null;

  const closeMenu = useCallback(() => setMenuAnchor(null), []);

  const menuItems: SongMenuItem[] = [
    { label: 'Open', icon: <Play />, onSelect: onOpen },
    { label: 'Delete…', icon: <Trash2 />, destructive: true, onSelect: onRequestDelete },
  ];

  const openMenuAt = (el: HTMLElement | null, alignRight = false): void => {
    if (!el) {
      return;
    }
    const r = el.getBoundingClientRect();
    setMenuAnchor({ x: alignRight ? r.right - 168 : r.left, y: r.bottom + 4 });
  };

  const tooltip = [
    song.title,
    artist || null,
    played
      ? `Best ${formatPct(song.bestAccuracyPct)} · last practiced ${formatRelativeTime(song.lastPracticedAt)}`
      : 'Not practiced yet',
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <div
      className="group relative min-w-0"
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuAnchor({ x: e.clientX, y: e.clientY });
      }}
    >
      <button
        ref={openButton}
        type="button"
        onClick={onOpen}
        title={tooltip}
        aria-label={`Open ${song.title}${artist ? ` by ${artist}` : ''}`}
        onKeyDown={(e) => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            openMenuAt(openButton.current);
          } else if (e.key === 'Delete' || (e.metaKey && e.key === 'Backspace')) {
            e.preventDefault();
            onRequestDelete();
          }
        }}
        className="flex w-full flex-col rounded-card text-left"
      >
        <SongArtwork
          title={song.title}
          className="transition-[filter] duration-150 ease-mac group-hover:brightness-[1.04]"
        />
        <span className="mt-2 block w-full truncate text-headline text-label">{song.title}</span>
        <span className="mt-0.5 block w-full truncate text-callout text-secondary">
          {artist || 'Unknown artist'}
        </span>
        <span className="mt-1.5 flex w-full items-center justify-between gap-2">
          <Badge tone={FORMAT_TONE[song.format]}>
            <span title={FORMAT_LABELS[song.format]}>{FORMAT_SHORT[song.format]}</span>
          </Badge>
          <span
            className={cn(
              'truncate text-subheadline tabular',
              played ? 'text-secondary' : 'text-tertiary'
            )}
          >
            {played ? `Best ${formatPct(song.bestAccuracyPct)}` : 'Not practiced'}
          </span>
        </span>
      </button>

      <IconButton
        ref={overflowButton}
        size="small"
        label={`More actions for ${song.title}`}
        icon={<Ellipsis />}
        aria-haspopup="menu"
        aria-expanded={menuAnchor != null}
        onClick={() => openMenuAt(overflowButton.current, true)}
        className={cn(
          'absolute right-2 top-2 rounded-full bg-content text-label shadow-raised hover:bg-content hover:text-label',
          'opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100',
          menuAnchor != null && 'opacity-100'
        )}
      />

      <SongMenu
        anchor={menuAnchor}
        items={menuItems}
        onClose={closeMenu}
        aria-label={`Actions for ${song.title}`}
      />
    </div>
  );
};
