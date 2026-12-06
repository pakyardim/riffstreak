import React, {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import { cn, IconButton } from '@riffstreak/ui-shared';
import {
  Cable,
  CalendarDays,
  Guitar,
  History,
  ListMusic,
  Mic,
  Music2,
  PanelLeft,
  Settings,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  type AudioInputControls,
  useAudioInputControls,
  useAudioInputLevel,
} from '../../audio/audio-input-context';
import { useSession } from '../../contexts/session-context';
import { type AppRoute, type OpenSong, useNavigation } from '../../navigation';
import { NavItem } from '../nav-item';
import type { AudioInputStatus } from '../../audio/audio-types';

/** Sidebar width (DESIGN_SYSTEM.md "Layout"). */
export const SIDEBAR_WIDTH = 232;
/** localStorage key for the sidebar collapsed state (per-viewer convenience). */
export const SIDEBAR_STORAGE_KEY = 'riffstreak.sidebarCollapsed.v1';
/**
 * Extra leading room a page toolbar gets while the sidebar is hidden: the traffic lights
 * (x 18..70) plus the sidebar toggle (x 78..106) plus a gap, minus the toolbar's own 16 px.
 */
const TOOLBAR_INSET_COLLAPSED = 98;
const SIDEBAR_ID = 'app-sidebar';

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Only the macOS window is transparent with native sidebar vibrancy (tauri.conf.json); Windows
 * and Linux get an opaque window (tauri.windows/linux.conf.json) and the browser fallback styles.
 */
export function hasNativeVibrancy(): boolean {
  return isTauri() && /Mac/i.test(navigator.userAgent);
}

function loadCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // Storage unavailable (private mode, blocked): the state just isn't remembered.
  }
}

interface ShellLayoutValue {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
}

const ShellLayoutContext = createContext<ShellLayoutValue>({
  sidebarCollapsed: false,
  toggleSidebar: () => undefined,
});

/** Sidebar state for pages that want to react to it (e.g. the player using the extra width). */
export const useShellLayout = (): ShellLayoutValue => useContext(ShellLayoutContext);

// ---------------------------------------------------------------------------
// Input status (bottom of the sidebar)
// ---------------------------------------------------------------------------

function statusText(status: AudioInputStatus, isPlaying: boolean): string {
  switch (status) {
    case 'running':
      return isPlaying ? 'Playing' : 'Listening';
    case 'starting':
      return 'Starting…';
    case 'error':
      return 'Input unavailable';
    default:
      return 'Input off';
  }
}

function deviceLabel(controls: AudioInputControls): string {
  if (controls.status === 'error') {
    return 'Input unavailable';
  }
  if (controls.usingFallbackDevice) {
    return 'System default';
  }
  const id = controls.activeDeviceId || controls.settings.deviceId;
  const device = id ? controls.devices.find((d) => d.deviceId === id) : undefined;
  if (device?.label) {
    return device.label;
  }
  return controls.settings.deviceId ? 'Selected device' : 'System default';
}

/** Maps the input level to the dot's opacity, so it breathes with the signal. */
function levelOpacity(levelDb: number): number {
  if (!Number.isFinite(levelDb)) {
    return 0.35;
  }
  const fraction = Math.min(1, Math.max(0, (levelDb + 60) / 50));
  return 0.35 + 0.65 * fraction;
}

/** Live level dot. Isolated so only this re-renders at the ~10 Hz level rate. */
const LevelDot: React.FC<{ status: AudioInputStatus }> = ({ status }) => {
  // Passive: showing the level must never keep the microphone open by itself.
  const levelDb = useAudioInputLevel({ passive: true });
  const running = status === 'running';
  const clipping = running && levelDb >= -3;
  return (
    <span
      aria-hidden
      data-testid="input-level-dot"
      className={cn(
        'size-2 shrink-0 rounded-full transition-opacity duration-75',
        running && (clipping ? 'bg-red' : 'bg-green'),
        status === 'starting' && 'bg-yellow',
        status === 'error' && 'bg-red',
        status === 'idle' && 'bg-tertiary'
      )}
      style={running ? { opacity: clipping ? 1 : levelOpacity(levelDb) } : undefined}
    />
  );
};

const InputStatusRow: React.FC<{ onOpenSettings: () => void }> = ({ onOpenSettings }) => {
  const controls = useAudioInputControls();
  const { isPlaying } = useSession();
  const isInterface = controls.settings.sourceKind === 'interface';
  const Icon = isInterface ? Cable : Mic;
  const source = isInterface ? 'Audio Interface' : 'Microphone';
  const device = deviceLabel(controls);
  const state = statusText(controls.status, isPlaying);

  return (
    <button
      type="button"
      onClick={onOpenSettings}
      title={`${source} · ${device} · ${state}. Open input settings`}
      aria-label={`Input: ${source}, ${device}, ${state}. Open input settings`}
      className="flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left transition-colors duration-150 ease-mac hover:bg-fill-secondary active:bg-fill"
    >
      <Icon aria-hidden className="size-4 shrink-0 stroke-[1.75] text-secondary" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-callout text-label">{source}</span>
        <span
          className={cn(
            'block truncate text-subheadline',
            controls.status === 'error' ? 'text-red-text' : 'text-secondary'
          )}
        >
          {device}
        </span>
      </span>
      <LevelDot status={controls.status} />
    </button>
  );
};

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

const SectionLabel: React.FC<{ id: string; children: ReactNode }> = ({ id, children }) => (
  <h2 id={id} className="section-label px-2 pt-4 pb-1">
    {children}
  </h2>
);

/** An open song under Library: a source-list row with a close button (like a Finder tab). */
const SongTabRow: React.FC<{
  song: OpenSong;
  active: boolean;
  shortcut?: string;
  onOpen: () => void;
  onClose: () => void;
}> = ({ song, active, shortcut, onOpen, onClose }) => (
  <div
    className={cn(
      'group relative flex h-7 items-center rounded-control transition-colors duration-150 ease-mac',
      active ? 'bg-accent-soft' : 'hover:bg-fill-secondary'
    )}
  >
    <button
      type="button"
      onClick={onOpen}
      onAuxClick={(e) => {
        // Middle click closes, like a browser tab.
        if (e.button === 1) {
          e.preventDefault();
          onClose();
        }
      }}
      aria-current={active ? 'page' : undefined}
      title={shortcut ? `${song.title} (${shortcut})` : song.title}
      className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-control pr-7 pl-7 text-left text-body text-label"
    >
      <Music2
        aria-hidden
        className={cn(
          'size-3.5 shrink-0 stroke-[1.75]',
          active ? 'text-accent-text' : 'text-tertiary'
        )}
      />
      <span className={cn('truncate', active && 'font-medium')}>{song.title}</span>
    </button>
    <button
      type="button"
      onClick={onClose}
      aria-label={`Close ${song.title}`}
      title={`Close ${song.title}`}
      className={cn(
        'absolute right-1 grid size-5 place-items-center rounded-[4px] text-secondary transition-opacity duration-150 hover:bg-fill hover:text-label focus-visible:opacity-100',
        active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
      )}
    >
      <X aria-hidden className="size-3 stroke-[2]" />
    </button>
  </div>
);

const Sidebar: React.FC<{
  route: AppRoute;
  navigate: (route: AppRoute) => void;
  openSongs: OpenSong[];
  closeSong: (songId: string) => void;
  collapsed: boolean;
  vibrancy: boolean;
}> = ({ route, navigate, openSongs, closeSong, collapsed, vibrancy }) => (
  <aside
    id={SIDEBAR_ID}
    aria-label="Sidebar"
    inert={collapsed}
    aria-hidden={collapsed || undefined}
    style={{ width: collapsed ? 0 : SIDEBAR_WIDTH }}
    className={cn(
      'relative shrink-0 overflow-hidden transition-[width] duration-200 ease-mac',
      // Tauri: transparent so the native 'sidebar' vibrancy shows. Browser: translucent fallback.
      vibrancy ? 'bg-transparent' : 'vibrant-sidebar',
      !collapsed && 'border-r border-separator'
    )}
  >
    {/* Fixed inner width so rows don't reflow while the sidebar animates. */}
    <div className="flex h-full flex-col" style={{ width: SIDEBAR_WIDTH }}>
      {/* Traffic-light inset (the toggle button floats here, see AppShell). */}
      <div data-tauri-drag-region className="h-[52px] shrink-0" />

      <div data-tauri-drag-region className="flex h-7 shrink-0 items-center gap-2 px-4">
        <span
          aria-hidden
          className="grid size-5 shrink-0 place-items-center rounded-[5px] bg-accent text-on-accent"
        >
          <Guitar className="size-3.5" strokeWidth={2} />
        </span>
        <span data-tauri-drag-region className="text-headline text-label">
          RiffStreak
        </span>
      </div>

      <nav aria-label="Main" className="shrink-0 px-2.5">
        <SectionLabel id="sidebar-practice">Practice</SectionLabel>
        <ul aria-labelledby="sidebar-practice" className="space-y-px">
          <li>
            <NavItem
              icon={<CalendarDays />}
              label="Today"
              shortcut="⌘1"
              active={route.name === 'dashboard'}
              onClick={() => navigate({ name: 'dashboard' })}
            />
          </li>
          <li>
            <NavItem
              icon={<ListMusic />}
              label="Library"
              shortcut="⌘2"
              active={route.name === 'library'}
              onClick={() => navigate({ name: 'library' })}
            />
            {openSongs.length > 0 ? (
              <ul aria-label="Open songs" className="mt-px space-y-px">
                {openSongs.map((song, i) => (
                  <li key={song.songId}>
                    <SongTabRow
                      song={song}
                      active={route.name === 'song' && route.songId === song.songId}
                      shortcut={i < 6 ? `⌘${i + 4}` : undefined}
                      onOpen={() => navigate({ name: 'song', songId: song.songId })}
                      onClose={() => closeSong(song.songId)}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
          <li>
            <NavItem
              icon={<History />}
              label="History"
              shortcut="⌘3"
              active={route.name === 'history'}
              onClick={() => navigate({ name: 'history' })}
            />
          </li>
        </ul>

        <SectionLabel id="sidebar-tone">Tone</SectionLabel>
        <ul aria-labelledby="sidebar-tone" className="space-y-px">
          <li>
            <NavItem
              icon={<SlidersHorizontal />}
              label="Guitar Tone"
              shortcut="⌘T"
              active={route.name === 'tone'}
              onClick={() => navigate({ name: 'tone' })}
            />
          </li>
        </ul>

        <SectionLabel id="sidebar-app">App</SectionLabel>
        <ul aria-labelledby="sidebar-app" className="space-y-px">
          <li>
            <NavItem
              icon={<Settings />}
              label="Settings"
              shortcut="⌘,"
              active={route.name === 'settings'}
              onClick={() => navigate({ name: 'settings' })}
            />
          </li>
        </ul>
      </nav>

      <div data-tauri-drag-region className="min-h-0 flex-1" />

      <div className="shrink-0 px-2.5 pb-2.5">
        <InputStatusRow onOpenSettings={() => navigate({ name: 'settings' })} />
      </div>
    </div>
  </aside>
);

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

/**
 * Window chrome around every page (DESIGN_SYSTEM.md "Window chrome" + "Layout"): a 232 px
 * source-list sidebar (native vibrancy in Tauri) and an opaque content column. Each page renders
 * its own <Toolbar> as the first child and then its own scroll container.
 *
 * Shortcuts: ⌘1 Today, ⌘2 Library, ⌘3 History, ⌘4… open songs, ⌘T Guitar Tone, ⌘W close the song on screen, ⌘, Settings,
 * ⌃⌘S show / hide the sidebar.
 */
export const AppShell: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { route, navigate, openSongs, closeSong } = useNavigation();
  const [vibrancy] = useState(hasNativeVibrancy);
  const [collapsed, setCollapsed] = useState(loadCollapsed);

  const toggleSidebar = useCallback(() => setCollapsed((prev) => !prev), []);

  useEffect(() => {
    saveCollapsed(collapsed);
  }, [collapsed]);

  // Transparent page background on macOS so the vibrancy behind the sidebar is visible.
  useLayoutEffect(() => {
    if (vibrancy) {
      document.documentElement.setAttribute('data-rs-runtime', 'tauri');
    }
  }, [vibrancy]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }
      if (!e.metaKey || e.altKey || e.repeat) {
        return;
      }
      if (e.ctrlKey) {
        if (e.code === 'KeyS') {
          e.preventDefault();
          toggleSidebar();
        }
        return;
      }
      if (e.shiftKey) {
        return;
      }
      if (e.key === '1') {
        e.preventDefault();
        navigate({ name: 'dashboard' });
      } else if (e.key === '2') {
        e.preventDefault();
        navigate({ name: 'library' });
      } else if (e.key === ',') {
        e.preventDefault();
        navigate({ name: 'settings' });
      } else if (e.key === '3') {
        e.preventDefault();
        navigate({ name: 'history' });
      } else if (e.key === 't') {
        e.preventDefault();
        navigate({ name: 'tone' });
      } else if (/^[4-9]$/.test(e.key)) {
        // ⌘4.. open song tabs in sidebar order.
        const song = openSongs[Number(e.key) - 4];
        if (song) {
          e.preventDefault();
          navigate({ name: 'song', songId: song.songId });
        }
      } else if (e.key === 'w' && route.name === 'song') {
        e.preventDefault();
        closeSong(route.songId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, toggleSidebar, openSongs, closeSong, route]);

  const layout = useMemo(
    () => ({ sidebarCollapsed: collapsed, toggleSidebar }),
    [collapsed, toggleSidebar]
  );

  return (
    <ShellLayoutContext.Provider value={layout}>
      <div className="relative flex h-full w-full overflow-hidden text-label">
        <Sidebar
          route={route}
          navigate={navigate}
          openSongs={openSongs}
          closeSong={closeSong}
          collapsed={collapsed}
          vibrancy={vibrancy}
        />

        {/* Same spot in both states, right of the traffic lights (like Notes / Reminders). */}
        <IconButton
          label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
          icon={<PanelLeft className="stroke-[1.75]" />}
          aria-expanded={!collapsed}
          aria-controls={SIDEBAR_ID}
          onClick={toggleSidebar}
          className="absolute top-3 left-[78px] z-20"
        />

        <main
          className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-window"
          style={
            {
              '--rs-toolbar-inset': `${collapsed ? TOOLBAR_INSET_COLLAPSED : 0}px`,
            } as React.CSSProperties
          }
        >
          {children}
        </main>
      </div>
    </ShellLayoutContext.Provider>
  );
};
