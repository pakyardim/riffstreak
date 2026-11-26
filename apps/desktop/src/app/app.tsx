import React from 'react';
import { AudioInputProvider } from './audio/audio-input-context';
import { AppShell } from './components/layout/app-shell';
import { SessionProvider } from './contexts/session-context';
import { NavigationProvider, useNavigation } from './navigation';
import { HomePage } from './pages/home-page';
import { LibraryPage } from './pages/library-page';
import { SettingsPage } from './pages/settings-page';
import { SongPlayerPage } from './pages/song-player-page';

const CurrentPage: React.FC = () => {
  const { route } = useNavigation();
  switch (route.name) {
    case 'dashboard':
      return <HomePage />;
    case 'library':
      return <LibraryPage />;
    case 'song':
      // key: a different song gets a fresh player (alphaTab instance, session state).
      return <SongPlayerPage key={route.songId} songId={route.songId} />;
    case 'settings':
      return <SettingsPage />;
  }
};

export function App() {
  return (
    <NavigationProvider>
      <AudioInputProvider>
        <SessionProvider>
          <AppShell>
            <CurrentPage />
          </AppShell>
        </SessionProvider>
      </AudioInputProvider>
    </NavigationProvider>
  );
}

export default App;
