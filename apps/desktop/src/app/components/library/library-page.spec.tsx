// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  remove: vi.fn(),
  upload: vi.fn(),
  createAttempt: vi.fn(),
}));

vi.mock('../../api/songs-api', () => ({
  ApiError: class ApiError extends Error {},
  songsApi: api,
}));

// The real engine pulls in alphaTab; the library page only needs these at upload time.
vi.mock('@riffstreak/practice-engine', () => ({
  importSongFile: vi.fn(),
  summarizeScore: vi.fn(),
  SongImportError: class SongImportError extends Error {},
}));

vi.mock('../../practice/attempt-outbox', () => ({
  sharedAttemptOutbox: () => ({ flush: () => Promise.resolve(0) }),
}));

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }));

import { NavigationProvider } from '../../navigation';
import { LibraryPage } from '../../pages/library-page';
import type { SongListItemDto } from '../../api/songs-api';

const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

function song(id: string, title: string, artist: string | null, best: number | null) {
  return {
    id,
    title,
    artist,
    format: 'guitar-pro',
    fileName: `${title}.gp`,
    fileSize: 1000,
    summary: { title, artist: artist ?? '', tracks: [], barCount: 10, durationMs: 1000 },
    settings: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    attemptCount: best == null ? 0 : 3,
    bestAccuracyPct: best,
    lastAccuracyPct: best,
    lastPracticedAt: best == null ? null : '2026-01-02T00:00:00.000Z',
  } as unknown as SongListItemDto;
}

let container: HTMLDivElement;
let root: Root;

async function render(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(() => {
    root.render(
      <NavigationProvider initialRoute={{ name: 'library' }}>
        <LibraryPage />
      </NavigationProvider>
    );
    return Promise.resolve();
  });
}

function buttonByText(text: string, scope: ParentNode = document): HTMLButtonElement {
  const match = Array.from(scope.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === text
  );
  if (!match) throw new Error(`No button "${text}"`);
  return match;
}

beforeEach(() => {
  actEnv.IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

describe('LibraryPage', () => {
  it('shows a tile per song with the song count, format and best accuracy', async () => {
    api.list.mockResolvedValue([
      song('1', 'Back in Black', 'AC/DC', 91.6),
      song('2', 'Wonderwall', null, null),
    ]);
    await render();
    expect(container.querySelector('h1')?.textContent).toBe('Library');
    expect(container.textContent).toContain('2 songs');
    expect(container.querySelectorAll('li')).toHaveLength(2);
    expect(container.textContent).toContain('Best 92%');
    expect(container.textContent).toContain('Not practiced');
    expect(container.textContent).toContain('Unknown artist');
    expect(container.textContent).toContain('GP');
    expect(container.querySelector('[aria-label="Open Back in Black by AC/DC"]')).not.toBeNull();
  });

  it('filters by title or artist', async () => {
    api.list.mockResolvedValue([
      song('1', 'Back in Black', 'AC/DC', 80),
      song('2', 'Wonderwall', 'Oasis', null),
    ]);
    await render();
    const input = container.querySelector<HTMLInputElement>('input[type="search"]');
    expect(input).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(() => {
      setValue?.call(input, 'oasis');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(container.textContent).toContain('1 of 2 songs');
    await act(() => {
      setValue?.call(input, 'nothing here');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
      return Promise.resolve();
    });
    expect(container.textContent).toContain('No results for “nothing here”');
  });

  it('explains supported formats when the library is empty', async () => {
    api.list.mockResolvedValue([]);
    await render();
    expect(container.textContent).toContain('Add your first song');
    expect(container.textContent).toContain('Songsterr');
    expect(container.querySelectorAll('input[type="search"]')).toHaveLength(0);
    // Toolbar button + empty state button both open the picker.
    expect(
      Array.from(container.querySelectorAll('button')).filter((b) => b.textContent === 'Add Song')
    ).toHaveLength(2);
  });

  it('offers Retry when the API is unreachable', async () => {
    api.list.mockRejectedValueOnce(new Error('Cannot reach the RiffStreak API'));
    await render();
    expect(container.textContent).toContain('Library unavailable');
    expect(container.textContent).toContain('Cannot reach the RiffStreak API');
    api.list.mockResolvedValueOnce([song('1', 'Layla', 'Derek and the Dominos', null)]);
    await act(() => {
      buttonByText('Retry', container).click();
      return Promise.resolve();
    });
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Layla');
  });

  it('deletes a song after confirming in a sheet', async () => {
    api.list.mockResolvedValue([song('1', 'Layla', null, null)]);
    api.remove.mockResolvedValue(undefined);
    await render();
    await act(() => {
      container.querySelector<HTMLButtonElement>('[aria-label="More actions for Layla"]')?.click();
      return Promise.resolve();
    });
    const menu = document.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    await act(() => {
      buttonByText('Delete…', menu as ParentNode).click();
      return Promise.resolve();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('Delete “Layla”?');
    expect(api.remove).not.toHaveBeenCalled();
    await act(() => {
      buttonByText('Delete', dialog as ParentNode).click();
      return Promise.resolve();
    });
    expect(api.remove).toHaveBeenCalledWith('1');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain('Add your first song');
  });
});
