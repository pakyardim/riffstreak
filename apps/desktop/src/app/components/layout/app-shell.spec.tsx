// @vitest-environment jsdom
import React, { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell, SIDEBAR_STORAGE_KEY } from './app-shell';
import { AudioInputProvider } from '../../audio/audio-input-context';
import { SessionProvider } from '../../contexts/session-context';
import { type AppRoute, NavigationProvider } from '../../navigation';
import { HomePage } from '../../pages/home-page';
import { SettingsPage } from '../../pages/settings-page';

// The real panel renders alphaTab, which needs a real browser (not jsdom).
vi.mock('../../practice/calibration-panel', () => ({
  CalibrationPanel: (): React.ReactElement => <div>calibration-panel</div>,
}));

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

interface Mounted {
  container: HTMLDivElement;
  unmount: () => void;
}

/**
 * Mounts the real providers + shell in StrictMode. jsdom has no getUserMedia / AudioContext and
 * the API is offline, so this also exercises the error / fallback paths.
 */
async function mountApp(route: AppRoute, page: ReactNode): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => {
    root.render(
      <React.StrictMode>
        <NavigationProvider initialRoute={route}>
          <AudioInputProvider>
            <SessionProvider>
              <AppShell>{page}</AppShell>
            </SessionProvider>
          </AudioInputProvider>
        </NavigationProvider>
      </React.StrictMode>
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function navButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('nav button')).find(
    (b) => b.textContent?.trim() === label
  );
  if (!button) throw new Error(`No sidebar row "${label}"`);
  return button;
}

function activeRows(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('nav [aria-current="page"]')).map(
    (el) => el.textContent?.trim() ?? ''
  );
}

function sidebarToggle(container: HTMLElement): HTMLButtonElement {
  const toggle = container.querySelector<HTMLButtonElement>('button[aria-controls="app-sidebar"]');
  if (!toggle) throw new Error('No sidebar toggle');
  return toggle;
}

describe('AppShell', () => {
  beforeEach(() => {
    actEnv.IS_REACT_ACT_ENVIRONMENT = true;
    window.localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline')))
    );
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders the source list (Practice: Today, Library; App: Settings) and the page', async () => {
    const { container, unmount } = await mountApp({ name: 'dashboard' }, <div>today-page</div>);
    const sidebar = container.querySelector('aside#app-sidebar');
    expect(sidebar).not.toBeNull();
    expect(sidebar?.textContent).toContain('RiffStreak');
    const sections = Array.from(container.querySelectorAll('nav h2')).map((h) => h.textContent);
    expect(sections).toEqual(['Practice', 'App']);
    for (const label of ['Today', 'Library', 'Settings']) {
      expect(navButton(container, label)).toBeTruthy();
    }
    expect(activeRows(container)).toEqual(['Today']);
    // The page fills the opaque content column.
    expect(container.querySelector('main')?.textContent).toContain('today-page');
    // Placeholders and fake profile copy are gone.
    for (const removed of ['Tuner', 'Challenges', 'Guitar Hero', 'Pro Plan', 'Dashboard']) {
      expect(container.textContent).not.toContain(removed);
    }
    unmount();
  });

  it('shows an open song as a tab under Library and selects it', async () => {
    const { container, unmount } = await mountApp(
      { name: 'song', songId: 'abc', title: 'Plug In Baby' },
      <div>player</div>
    );
    expect(activeRows(container)).toEqual(['Plug In Baby']);
    expect(container.querySelector('main')?.textContent).toContain('player');
    unmount();
  });

  it('keeps song tabs while switching pages, ⌘4 opens one and closing returns to Library', async () => {
    const { container, unmount } = await mountApp(
      { name: 'song', songId: 'abc', title: 'Plug In Baby' },
      <div>page</div>
    );
    act(() => navButton(container, 'Today').click());
    expect(activeRows(container)).toEqual(['Today']);
    expect(container.textContent).toContain('Plug In Baby');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', metaKey: true }));
    });
    expect(activeRows(container)).toEqual(['History']);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '4', metaKey: true }));
    });
    expect(activeRows(container)).toEqual(['Plug In Baby']);

    const close = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Close Plug In Baby"]'
    );
    act(() => close?.click());
    expect(activeRows(container)).toEqual(['Library']);
    expect(container.textContent).not.toContain('Plug In Baby');
    unmount();
  });

  it('navigates from the sidebar and with ⌘1 / ⌘2 / ⌘,', async () => {
    const { container, unmount } = await mountApp({ name: 'dashboard' }, <div>page</div>);
    act(() => navButton(container, 'Library').click());
    expect(activeRows(container)).toEqual(['Library']);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true }));
    });
    expect(activeRows(container)).toEqual(['Settings']);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', metaKey: true }));
    });
    expect(activeRows(container)).toEqual(['Today']);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', metaKey: true }));
    });
    expect(activeRows(container)).toEqual(['Library']);
    unmount();
  });

  it('shows the input status row (source, device, level dot) and opens Settings from it', async () => {
    const { container, unmount } = await mountApp({ name: 'dashboard' }, <div>page</div>);
    const row = container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Input:"]'
    ) as HTMLButtonElement;
    expect(row).not.toBeNull();
    // Default source is the microphone; jsdom has no getUserMedia, so the input is unavailable.
    expect(row.textContent).toContain('Microphone');
    expect(row.textContent).toContain('Input unavailable');
    expect(row.querySelector('[data-testid="input-level-dot"]')?.className).toContain('bg-red');
    act(() => row.click());
    expect(activeRows(container)).toEqual(['Settings']);
    unmount();
  });

  it('collapses the sidebar with the toggle or ⌃⌘S and remembers it', async () => {
    const first = await mountApp({ name: 'dashboard' }, <div>page</div>);
    const toggle = sidebarToggle(first.container);
    expect(toggle.getAttribute('aria-label')).toBe('Hide sidebar');
    act(() => toggle.click());

    const aside = first.container.querySelector<HTMLElement>('aside#app-sidebar');
    expect(aside?.hasAttribute('inert')).toBe(true);
    expect(aside?.style.width).toBe('0px');
    expect(toggle.getAttribute('aria-label')).toBe('Show sidebar');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    // Page toolbars get room for the traffic lights + toggle.
    const main = first.container.querySelector<HTMLElement>('main');
    expect(main?.style.getPropertyValue('--rs-toolbar-inset')).not.toBe('0px');
    expect(window.localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe('1');
    first.unmount();

    // Remembered on the next launch; ⌃⌘S shows it again.
    const second = await mountApp({ name: 'dashboard' }, <div>page</div>);
    const asideAgain = second.container.querySelector<HTMLElement>('aside#app-sidebar');
    expect(asideAgain?.hasAttribute('inert')).toBe(true);
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyS', key: 's', metaKey: true, ctrlKey: true })
      );
    });
    expect(asideAgain?.hasAttribute('inert')).toBe(false);
    expect(window.localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe('0');
    second.unmount();
  });

  it('uses the translucent sidebar fallback outside Tauri', async () => {
    const { container, unmount } = await mountApp({ name: 'dashboard' }, <div>page</div>);
    const aside = container.querySelector('aside#app-sidebar');
    expect(aside?.className).toContain('vibrant-sidebar');
    expect(document.documentElement.getAttribute('data-rs-runtime')).toBeNull();
    unmount();
  });

  it('renders the real Today and Settings pages inside the shell without crashing', async () => {
    const home = await mountApp({ name: 'dashboard' }, <HomePage />);
    expect(home.container.querySelector('main')?.childElementCount).toBeGreaterThan(0);
    home.unmount();

    const settings = await mountApp({ name: 'settings' }, <SettingsPage />);
    expect(settings.container.querySelector('main')?.childElementCount).toBeGreaterThan(0);
    expect(activeRows(settings.container)).toEqual(['Settings']);
    settings.unmount();
  });
});
