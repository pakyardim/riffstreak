import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

/**
 * Minimal in-app navigation (no URL routing needed inside the Tauri window).
 *
 * Opened songs stay open as sidebar tabs under Library until the user closes them: their player
 * pages stay mounted (hidden while another page is shown), so switching back keeps the tab view,
 * the selection and any session report exactly as they were.
 *
 * Page components (contract):
 * - pages/home-page.tsx      `export const HomePage: React.FC`
 * - pages/library-page.tsx   `export const LibraryPage: React.FC`
 * - pages/song-player-page.tsx `export const SongPlayerPage: React.FC<{ songId: string; active?: boolean }>`
 * - pages/history-page.tsx   `export const HistoryPage: React.FC`
 * - pages/settings-page.tsx  `export const SettingsPage: React.FC`
 * - practice/calibration-panel.tsx `export const CalibrationPanel: React.FC<{ onDone?: (latencyMs: number) => void }>`
 *   (rendered inside the settings page; saves the result itself via useAudioInput().updateSettings)
 */
export type AppRoute =
  | { name: 'dashboard' }
  | { name: 'library' }
  | { name: 'history' }
  /** `title` (optional) labels the sidebar tab until the page has loaded the song. */
  | { name: 'song'; songId: string; title?: string }
  | { name: 'settings' }
  /** Gitar Tonu (logic-mcp) embedded: tone chat, saved tones, song downloads. */
  | { name: 'tone' };

export interface OpenSong {
  songId: string;
  title: string;
}

interface NavigationContextValue {
  route: AppRoute;
  navigate(route: AppRoute): void;
  /** Songs open as sidebar tabs, in the order they were opened. */
  openSongs: OpenSong[];
  /** Close a song tab; when it is the page on screen, the next tab (or the Library) is shown. */
  closeSong(songId: string): void;
  /** Update a tab's label (the page knows the real title once the song is loaded). */
  setSongTitle(songId: string, title: string): void;
}

/** localStorage key for the open song tabs (per-viewer convenience). */
export const OPEN_SONGS_STORAGE_KEY = 'riffstreak.openSongs.v1';
/** Each open song keeps a player (alphaTab + synth) alive; beyond this the oldest is closed. */
export const MAX_OPEN_SONGS = 6;
const UNTITLED = 'Song';

function loadOpenSongs(): OpenSong[] {
  try {
    const raw = window.localStorage.getItem(OPEN_SONGS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter(
        (s): s is OpenSong =>
          typeof s === 'object' &&
          s !== null &&
          typeof (s as OpenSong).songId === 'string' &&
          typeof (s as OpenSong).title === 'string'
      )
      .slice(-MAX_OPEN_SONGS);
  } catch {
    return [];
  }
}

function saveOpenSongs(songs: OpenSong[]): void {
  try {
    window.localStorage.setItem(OPEN_SONGS_STORAGE_KEY, JSON.stringify(songs));
  } catch {
    // Storage unavailable: the tabs just aren't remembered across launches.
  }
}

/** Adds (or relabels) a song tab; the oldest tab goes when there are too many. */
export function withOpenSong(songs: OpenSong[], songId: string, title?: string): OpenSong[] {
  const existing = songs.find((s) => s.songId === songId);
  if (existing) {
    return title && title !== existing.title
      ? songs.map((s) => (s.songId === songId ? { ...s, title } : s))
      : songs;
  }
  const next = [...songs, { songId, title: title || UNTITLED }];
  return next.length > MAX_OPEN_SONGS ? next.slice(next.length - MAX_OPEN_SONGS) : next;
}

/** Page to show after closing the tab on screen: its right neighbour, else its left one. */
export function routeAfterClosing(songs: OpenSong[], songId: string): AppRoute {
  const index = songs.findIndex((s) => s.songId === songId);
  const rest = songs.filter((s) => s.songId !== songId);
  const next = rest[Math.min(Math.max(index, 0), rest.length - 1)];
  return next ? { name: 'song', songId: next.songId } : { name: 'library' };
}

const NavigationContext = createContext<NavigationContextValue | undefined>(undefined);

export const NavigationProvider: React.FC<{
  children: ReactNode;
  initialRoute?: AppRoute;
  /** Tests: start with these tabs instead of the remembered ones. */
  initialOpenSongs?: OpenSong[];
}> = ({ children, initialRoute = { name: 'dashboard' }, initialOpenSongs }) => {
  const [route, setRoute] = useState<AppRoute>(initialRoute);
  const [openSongs, setOpenSongs] = useState<OpenSong[]>(() => {
    const base = initialOpenSongs ?? loadOpenSongs();
    return initialRoute.name === 'song'
      ? withOpenSong(base, initialRoute.songId, initialRoute.title)
      : base;
  });

  useEffect(() => {
    saveOpenSongs(openSongs);
  }, [openSongs]);

  const navigate = useCallback((next: AppRoute) => {
    if (next.name === 'song') {
      setOpenSongs((prev) => withOpenSong(prev, next.songId, next.title));
    }
    setRoute(next);
  }, []);

  const closeSong = useCallback(
    (songId: string) => {
      setRoute((current) =>
        current.name === 'song' && current.songId === songId
          ? routeAfterClosing(openSongs, songId)
          : current
      );
      setOpenSongs((prev) => prev.filter((s) => s.songId !== songId));
    },
    [openSongs]
  );

  const setSongTitle = useCallback((songId: string, title: string) => {
    const clean = title.trim();
    if (!clean) {
      return;
    }
    setOpenSongs((prev) =>
      prev.some((s) => s.songId === songId) ? withOpenSong(prev, songId, clean) : prev
    );
  }, []);

  const value = useMemo(
    () => ({ route, navigate, openSongs, closeSong, setSongTitle }),
    [route, navigate, openSongs, closeSong, setSongTitle]
  );
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
};

export const useNavigation = (): NavigationContextValue => {
  const ctx = useContext(NavigationContext);
  if (!ctx) throw new Error('useNavigation must be used within a NavigationProvider');
  return ctx;
};
