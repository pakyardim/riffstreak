import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { importSongFile, SongImportError, summarizeScore } from '@riffstreak/practice-engine';
import { EmptyState, MacButton, SearchField, Toolbar } from '@riffstreak/ui-shared';
import { isTauri } from '@tauri-apps/api/core';
import { CloudOff, FileMusic, LoaderCircle, Plus, RefreshCw, Search } from 'lucide-react';
import { ApiError, songsApi } from '../api/songs-api';
import { DeleteSongSheet } from '../components/library/delete-song-sheet';
import {
  DropOverlay,
  ImportErrorBanner,
  ImportProgressBanner,
} from '../components/library/library-banners';
import { SongTile } from '../components/library/song-tile';
import { useNavigation } from '../navigation';
import { sharedAttemptOutbox } from '../practice/attempt-outbox';
import {
  isSupportedSongFile,
  isTypingTarget,
  MAX_SONG_FILE_BYTES,
  SONG_FILE_ACCEPT,
  titleFromFileName,
} from '../practice/practice-utils';
import type { SongListItemDto } from '../api/songs-api';

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; songs: SongListItemDto[] };

type UploadState =
  | { status: 'idle' }
  | { status: 'reading'; fileName: string }
  | { status: 'uploading'; fileName: string }
  | { status: 'error'; fileName: string; message: string };

interface DeleteState {
  song: SongListItemDto | null;
  deleting: boolean;
  error: string | null;
}

const SEARCH_FIELD_ID = 'library-search';

function errorText(e: unknown, fallback: string): string {
  if (e instanceof SongImportError || e instanceof ApiError || e instanceof Error) {
    return e.message || fallback;
  }
  return fallback;
}

function songCountLabel(total: number, shown: number, filtering: boolean): string {
  const noun = total === 1 ? 'song' : 'songs';
  return filtering ? `${shown} of ${total} ${noun}` : `${total} ${noun}`;
}

export const LibraryPage: React.FC = () => {
  const { navigate, closeSong } = useNavigation();
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [upload, setUpload] = useState<UploadState>({ status: 'idle' });
  const [dragging, setDragging] = useState(false);
  const [query, setQuery] = useState('');
  const [pendingDelete, setPendingDelete] = useState<DeleteState>({
    song: null,
    deleting: false,
    error: null,
  });
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // In the Tauri window, file drops are intercepted natively unless the window was created with
  // `dragDropEnabled: false` (then the HTML5 handlers below receive them). Without file-system
  // access a natively dropped path cannot be read, so point the user to the file picker instead.
  useEffect(() => {
    if (!isTauri()) {
      return undefined;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;
    import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload;
          if (payload.type === 'enter' || payload.type === 'over') {
            setDragging(true);
          } else if (payload.type === 'leave') {
            setDragging(false);
          } else {
            setDragging(false);
            const name = payload.paths[0]?.replace(/^.*[\\/]/, '') ?? 'file';
            setUpload({
              status: 'error',
              fileName: name,
              message:
                'Dropping files onto the window isn’t available here. Use Add Song to choose the file instead.',
            });
          }
        })
      )
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch((e: unknown) => console.warn('[library] native drag & drop unavailable', e));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Attempts that could not be saved after earlier takes (API down) are sent again; refresh the
  // attempt counts when any of them got through.
  useEffect(() => {
    sharedAttemptOutbox((songId, request) => songsApi.createAttempt(songId, request))
      .flush()
      .then((saved) => {
        if (saved > 0 && mounted.current) {
          setReloadKey((k) => k + 1);
        }
      })
      .catch((e: unknown) => console.warn('[library] could not send queued attempts', e));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setList((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }));
    songsApi
      .list()
      .then((songs) => {
        if (!cancelled) {
          setList({ status: 'ready', songs });
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setList({ status: 'error', message: errorText(e, 'Could not load your songs.') });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const handleFile = useCallback(
    async (file: File) => {
      if (!isSupportedSongFile(file.name)) {
        setUpload({
          status: 'error',
          fileName: file.name,
          message:
            'Unsupported file type. Use MIDI (.mid), Guitar Pro (.gp, .gpx, .gp3–.gp5) or MusicXML.',
        });
        return;
      }
      if (file.size > MAX_SONG_FILE_BYTES) {
        setUpload({
          status: 'error',
          fileName: file.name,
          message: 'The file is larger than 10 MB.',
        });
        return;
      }
      setUpload({ status: 'reading', fileName: file.name });
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        // Let the "Reading…" state paint before the synchronous import.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const imported = importSongFile(bytes, file.name);
        const summary = summarizeScore(imported.score, imported.format);
        if (!summary.tracks.some((t) => !t.isPercussion && t.noteCount > 0)) {
          throw new Error(
            'This file has no playable track — it only contains drums or empty tracks.'
          );
        }
        if (!mounted.current) {
          return;
        }
        setUpload({ status: 'uploading', fileName: file.name });
        const title = summary.title.trim() || titleFromFileName(file.name);
        const artist = summary.artist.trim() || undefined;
        const song = await songsApi.upload(file, file.name, summary, { title, artist });
        if (!mounted.current) {
          return;
        }
        setUpload({ status: 'idle' });
        navigate({ name: 'song', songId: song.id, title: song.title });
      } catch (e) {
        if (mounted.current) {
          setUpload({
            status: 'error',
            fileName: file.name,
            message: errorText(e, 'Could not add this file.'),
          });
        }
      }
    },
    [navigate]
  );

  const busy = upload.status === 'reading' || upload.status === 'uploading';

  const onDrop = (e: React.DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (busy) {
      return;
    }
    const file = e.dataTransfer.files[0];
    if (file) {
      void handleFile(file);
    }
  };

  const deleteSong = useCallback(
    async (id: string) => {
      await songsApi.remove(id);
      closeSong(id);
      setList((prev) =>
        prev.status === 'ready'
          ? { status: 'ready', songs: prev.songs.filter((s) => s.id !== id) }
          : prev
      );
    },
    [closeSong]
  );

  const confirmDelete = async (): Promise<void> => {
    const song = pendingDelete.song;
    if (!song) {
      return;
    }
    setPendingDelete({ song, deleting: true, error: null });
    try {
      await deleteSong(song.id);
      if (mounted.current) {
        setPendingDelete({ song: null, deleting: false, error: null });
      }
    } catch (e) {
      if (mounted.current) {
        setPendingDelete({
          song,
          deleting: false,
          error: errorText(e, 'Could not delete the song.'),
        });
      }
    }
  };

  const cancelDelete = useCallback(
    () => setPendingDelete({ song: null, deleting: false, error: null }),
    []
  );

  const songs = list.status === 'ready' ? list.songs : [];
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return songs;
    }
    return songs.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.artist ?? s.summary.artist ?? '').toLowerCase().includes(q) ||
        s.fileName.toLowerCase().includes(q)
    );
  }, [songs, query]);
  const empty = list.status === 'ready' && songs.length === 0;
  const filtering = query.trim().length > 0;
  const chooseFile = useCallback(() => fileInput.current?.click(), []);
  const sheetOpen = pendingDelete.song != null;

  // ⌘F focuses the search field, ⌘O opens the file picker (like Music / Finder).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // A sheet is modal: no page shortcuts while the Delete sheet is open.
      if (!e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || e.repeat || sheetOpen) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'f') {
        const field = document.getElementById(SEARCH_FIELD_ID);
        if (field) {
          e.preventDefault();
          field.focus();
        }
      } else if (key === 'o' && !busy && !isTypingTarget(e.target)) {
        e.preventDefault();
        chooseFile();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, chooseFile, sheetOpen]);

  const addSongButton = (variant: 'default' | 'prominent' = 'default'): React.ReactElement => (
    <MacButton
      variant={variant}
      icon={<Plus />}
      onClick={chooseFile}
      disabled={busy}
      title="Add a Guitar Pro, MIDI or MusicXML file (⌘O)"
    >
      Add Song
    </MacButton>
  );

  let body: React.ReactNode;
  if (list.status === 'loading') {
    body = (
      <div
        role="status"
        className="flex flex-1 items-center justify-center gap-2 text-body text-secondary"
      >
        <LoaderCircle className="size-4 animate-spin" aria-hidden />
        Loading songs…
      </div>
    );
  } else if (list.status === 'error') {
    body = (
      <EmptyState
        className="flex-1"
        icon={<CloudOff />}
        title="Library unavailable"
        message={list.message}
        action={
          <MacButton icon={<RefreshCw />} onClick={() => setReloadKey((k) => k + 1)}>
            Retry
          </MacButton>
        }
      />
    );
  } else if (empty) {
    body = (
      <EmptyState
        className="flex-1"
        icon={<FileMusic />}
        title="Add your first song"
        message={
          <>
            RiffStreak reads Guitar Pro files (.gp, .gpx, .gp3–.gp5) and MIDI files. Export them
            from Guitar Pro, or download them from sites like Songsterr. MusicXML works too.
            <span className="mt-2 block text-callout text-tertiary">
              Or drag a file anywhere onto this window.
            </span>
          </>
        }
        action={addSongButton('prominent')}
      />
    );
  } else if (filtered.length === 0) {
    body = (
      <EmptyState
        className="flex-1"
        icon={<Search />}
        title={`No results for “${query.trim()}”`}
        message="Check the spelling or search for another title or artist."
        action={<MacButton onClick={() => setQuery('')}>Clear Search</MacButton>}
      />
    );
  } else {
    body = (
      <ul
        aria-label="Songs"
        className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-x-5 gap-y-7"
      >
        {filtered.map((song) => (
          <li key={song.id} className="min-w-0">
            <SongTile
              song={song}
              onOpen={() => navigate({ name: 'song', songId: song.id, title: song.title })}
              onRequestDelete={() => setPendingDelete({ song, deleting: false, error: null })}
            />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) {
          setDragging(false);
        }
      }}
      onDrop={onDrop}
    >
      <Toolbar
        title="Library"
        subtitle={
          list.status === 'ready'
            ? songCountLabel(songs.length, filtered.length, filtering)
            : undefined
        }
        trailing={
          <>
            {songs.length > 0 ? (
              <SearchField
                id={SEARCH_FIELD_ID}
                value={query}
                onChange={setQuery}
                placeholder="Search"
                aria-label="Search songs by title or artist"
                className="w-48 lg:w-56"
              />
            ) : null}
            {addSongButton()}
          </>
        }
      />

      <input
        ref={fileInput}
        type="file"
        accept={SONG_FILE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            void handleFile(file);
          }
        }}
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[1080px] flex-col gap-5 px-8 py-6">
          {upload.status === 'reading' || upload.status === 'uploading' ? (
            <ImportProgressBanner phase={upload.status} fileName={upload.fileName} />
          ) : null}
          {upload.status === 'error' ? (
            <ImportErrorBanner
              fileName={upload.fileName}
              message={upload.message}
              onDismiss={() => setUpload({ status: 'idle' })}
            />
          ) : null}
          {body}
        </div>
      </div>

      <DropOverlay visible={dragging} />

      <DeleteSongSheet
        song={pendingDelete.song}
        deleting={pendingDelete.deleting}
        error={pendingDelete.error}
        onCancel={cancelDelete}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
};
