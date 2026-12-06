import React from 'react';
import { cn } from '@riffstreak/ui-shared';
import { AudioInputProvider } from './audio/audio-input-context';
import { AppShell } from './components/layout/app-shell';
import { SessionProvider } from './contexts/session-context';
import { NavigationProvider, useNavigation } from './navigation';
import { HistoryPage } from './pages/history-page';
import { HomePage } from './pages/home-page';
import { LibraryPage } from './pages/library-page';
import { SettingsPage } from './pages/settings-page';
import { SongPlayerPage } from './pages/song-player-page';
import { TonePage } from './pages/tone-page';

/**
 * The page on screen plus every open song. Open songs stay mounted (alphaTab, synth, session
 * state, scroll position); the hidden ones keep their full size (`invisible`, not
 * `display: none`) so alphaTab never re-lays out the tab at zero width.
 */
const Pages: React.FC = () => {
  const { route, openSongs } = useNavigation();
  const shownSongId = route.name === 'song' ? route.songId : null;
  // Guitar Tone stays mounted once opened, so its chat survives switching pages.
  const toneActive = route.name === 'tone';
  const [toneOpened, setToneOpened] = React.useState(toneActive);
  if (toneActive && !toneOpened) {
    setToneOpened(true);
  }
  return (
    <>
      {route.name === 'dashboard' ? <HomePage /> : null}
      {route.name === 'library' ? <LibraryPage /> : null}
      {route.name === 'history' ? <HistoryPage /> : null}
      {route.name === 'settings' ? <SettingsPage /> : null}
      {toneOpened ? (
        <div
          inert={!toneActive}
          aria-hidden={!toneActive || undefined}
          className={cn(
            'flex min-h-0 flex-col',
            toneActive ? 'flex-1' : 'pointer-events-none invisible absolute inset-0'
          )}
        >
          <TonePage active={toneActive} />
        </div>
      ) : null}
      {openSongs.map(({ songId }) => {
        const active = songId === shownSongId;
        return (
          <div
            key={songId}
            inert={!active}
            aria-hidden={!active || undefined}
            data-testid={`song-page-${songId}`}
            className={cn(
              'flex min-h-0 flex-col',
              active ? 'flex-1' : 'pointer-events-none invisible absolute inset-0'
            )}
          >
            <SongPlayerPage songId={songId} active={active} />
          </div>
        );
      })}
    </>
  );
};

export function App() {
  return (
    <NavigationProvider>
      <AudioInputProvider>
        <SessionProvider>
          <AppShell>
            <Pages />
          </AppShell>
        </SessionProvider>
      </AudioInputProvider>
    </NavigationProvider>
  );
}

export default App;
