/**
 * Reaction GIFs for the session report coach: one for an off-tempo take (rushing / dragging)
 * and one for a great take. By default they are Fletcher GIFs linked from Giphy (loaded from
 * Giphy, nothing bundled); the user can swap in another link (Giphy page links are turned into
 * their image URL), a file from disk (kept in IndexedDB on this Mac, GIFs are too big for
 * localStorage), or turn a slot off.
 */
import { useEffect, useState } from 'react';

export type CoachGifSlot = 'off-tempo' | 'great';

export type CoachGif =
  | { kind: 'url'; url: string }
  | { kind: 'file'; name: string; blob: Blob }
  /** The user turned this slot off (no GIF, not even the default). */
  | { kind: 'none' };

/** Whiplash (Terrence Fletcher) GIFs on Giphy, used until the user picks their own. */
export const DEFAULT_COACH_GIFS: Record<CoachGifSlot, string> = {
  'off-tempo': 'https://media.giphy.com/media/tJapB7SU6lvWTk2cld/giphy.gif',
  great: 'https://media.giphy.com/media/DvP4Zo3ifCAxYnJO8A/giphy.gif',
};

/** What a slot shows: the stored choice, or the default when nothing is stored. */
export function resolveCoachGifUrl(
  slot: CoachGifSlot,
  stored: CoachGif | null
): { src: string | null; custom: boolean } | { blob: Blob; custom: true } {
  if (!stored) {
    return { src: DEFAULT_COACH_GIFS[slot], custom: false };
  }
  if (stored.kind === 'none') {
    return { src: null, custom: true };
  }
  if (stored.kind === 'url') {
    return { src: stored.url, custom: true };
  }
  return { blob: stored.blob, custom: true };
}

/** A picked file larger than this is refused (it is read into memory for every report). */
export const MAX_COACH_GIF_BYTES = 15 * 1024 * 1024;

const DB_NAME = 'riffstreak-coach';
const STORE = 'gifs';
const CHANGE_EVENT = 'riffstreak:coach-gif-changed';

/**
 * Accepts a direct image link, or a Giphy page / embed link (turned into its GIF).
 * Returns null when the text is not an http(s) URL.
 */
export function normalizeGifUrl(input: string): string | null {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'giphy.com') {
    // giphy.com/gifs/some-title-ID, giphy.com/embed/ID, giphy.com/stickers/title-ID
    const m = url.pathname.match(/^\/(?:gifs|stickers|embed)\/(?:[^/]*-)?([A-Za-z0-9]+)\/?$/);
    if (m) {
      return `https://media.giphy.com/media/${m[1]}/giphy.gif`;
    }
  }
  return url.toString();
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open storage.'));
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = op(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Storage request failed.'));
    });
  } finally {
    db.close();
  }
}

export async function loadCoachGif(slot: CoachGifSlot): Promise<CoachGif | null> {
  try {
    const value = await run<unknown>('readonly', (s) => s.get(slot));
    if (value && typeof value === 'object' && 'kind' in value) {
      return value as CoachGif;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCoachGif(slot: CoachGifSlot, gif: CoachGif | null): Promise<void> {
  if (gif) {
    await run('readwrite', (s) => s.put(gif, slot));
  } else {
    await run('readwrite', (s) => s.delete(slot));
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: slot }));
}

export interface CoachGifState {
  src: string | null;
  /** The user changed this slot (picked a GIF or turned it off); false = the default. */
  custom: boolean;
}

/** Image URL to show for a slot (object URLs for files are revoked when no longer used). */
export function useCoachGifSrc(slot: CoachGifSlot | null): string | null {
  return useCoachGif(slot).src;
}

export function useCoachGif(slot: CoachGifSlot | null): CoachGifState {
  const [state, setState] = useState<CoachGifState>({ src: null, custom: false });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const onChange = (e: Event): void => {
      if ((e as CustomEvent<CoachGifSlot>).detail === slot) {
        setVersion((v) => v + 1);
      }
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CHANGE_EVENT, onChange);
  }, [slot]);

  useEffect(() => {
    if (!slot) {
      setState({ src: null, custom: false });
      return undefined;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    void loadCoachGif(slot).then((gif) => {
      if (cancelled) {
        return;
      }
      const resolved = resolveCoachGifUrl(slot, gif);
      if ('blob' in resolved) {
        objectUrl = URL.createObjectURL(resolved.blob);
        setState({ src: objectUrl, custom: true });
      } else {
        setState(resolved);
      }
    });
    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [slot, version]);

  return state;
}
