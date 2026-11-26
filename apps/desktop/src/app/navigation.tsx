import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

/**
 * Minimal in-app navigation (no URL routing needed inside the Tauri window).
 *
 * Page components (contract):
 * - pages/home-page.tsx      `export const HomePage: React.FC`
 * - pages/library-page.tsx   `export const LibraryPage: React.FC`
 * - pages/song-player-page.tsx `export const SongPlayerPage: React.FC<{ songId: string }>`
 * - pages/settings-page.tsx  `export const SettingsPage: React.FC`
 * - practice/calibration-panel.tsx `export const CalibrationPanel: React.FC<{ onDone?: (latencyMs: number) => void }>`
 *   (rendered inside the settings page; saves the result itself via useAudioInput().updateSettings)
 */
export type AppRoute =
  | { name: 'dashboard' }
  | { name: 'library' }
  | { name: 'song'; songId: string }
  | { name: 'settings' };

interface NavigationContextValue {
  route: AppRoute;
  navigate(route: AppRoute): void;
}

const NavigationContext = createContext<NavigationContextValue | undefined>(undefined);

export const NavigationProvider: React.FC<{ children: ReactNode; initialRoute?: AppRoute }> = ({
  children,
  initialRoute = { name: 'dashboard' },
}) => {
  const [route, setRoute] = useState<AppRoute>(initialRoute);
  const navigate = useCallback((next: AppRoute) => setRoute(next), []);
  const value = useMemo(() => ({ route, navigate }), [route, navigate]);
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
};

export const useNavigation = (): NavigationContextValue => {
  const ctx = useContext(NavigationContext);
  if (!ctx) throw new Error('useNavigation must be used within a NavigationProvider');
  return ctx;
};
