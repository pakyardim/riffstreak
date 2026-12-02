// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type AudioPlayer, type AudioSource, useAudioPlayer } from './use-audio-player';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The parts of HTMLAudioElement the player uses (jsdom cannot play media). */
class FakeAudio extends EventTarget {
  static created: FakeAudio[] = [];
  src = '';
  paused = true;
  ended = false;
  currentTime = 0;
  duration = Number.NaN;

  constructor() {
    super();
    FakeAudio.created.push(this);
  }

  play(): Promise<void> {
    this.paused = false;
    this.duration = 30;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }

  pause(): void {
    if (!this.paused) {
      this.paused = true;
      this.dispatchEvent(new Event('pause'));
    }
  }

  removeAttribute(name: string): void {
    if (name === 'src') {
      this.src = '';
    }
  }

  load(): void {
    // Nothing to reload.
  }
}

let root: Root | null = null;
const players: AudioPlayer[] = [];
let blobCount = 0;

const Probe: React.FC<{ index: number }> = ({ index }) => {
  players[index] = useAudioPlayer();
  return null;
};

async function mount(count: number): Promise<void> {
  await act(() => {
    root = createRoot(document.createElement('div'));
    root.render(
      <>
        {Array.from({ length: count }, (_, i) => (
          <Probe key={i} index={i} />
        ))}
      </>
    );
    return Promise.resolve();
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
    }
  });
}

function source(key: string, load = vi.fn(() => Promise.resolve(new Blob([key])))): AudioSource {
  return { key, load };
}

beforeEach(() => {
  FakeAudio.created = [];
  players.length = 0;
  blobCount = 0;
  vi.stubGlobal('Audio', FakeAudio);
  URL.createObjectURL = vi.fn(() => `blob:${++blobCount}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
});

describe('useAudioPlayer', () => {
  it('loads a recording once, then pauses and resumes it', async () => {
    await mount(1);
    const take = source('take');
    act(() => players[0].toggle(take));
    expect(players[0].state).toMatchObject({ key: 'take', phase: 'loading' });
    await flush();
    expect(players[0].state).toMatchObject({ key: 'take', phase: 'playing', duration: 30 });
    expect(FakeAudio.created[0].src).toBe('blob:1');

    act(() => players[0].toggle(take));
    expect(players[0].state?.phase).toBe('paused');
    act(() => players[0].toggle(take));
    expect(players[0].state?.phase).toBe('playing');
    expect(take.load).toHaveBeenCalledTimes(1);
  });

  it('plays one recording at a time across the app', async () => {
    await mount(2);
    act(() => players[0].toggle(source('a')));
    await flush();
    act(() => players[1].toggle(source('b')));
    await flush();
    expect(players[0].state?.phase).toBe('paused');
    expect(players[1].state?.phase).toBe('playing');
  });

  it('ignores a slow load once another recording was picked', async () => {
    await mount(1);
    let finishSlow: (blob: Blob) => void = () => undefined;
    const slow = source(
      'slow',
      vi.fn(
        () =>
          new Promise<Blob>((resolve) => {
            finishSlow = resolve;
          })
      )
    );
    act(() => players[0].toggle(slow));
    act(() => players[0].toggle(source('fast')));
    await flush();
    await act(() => {
      finishSlow(new Blob(['late']));
      return Promise.resolve();
    });
    await flush();
    expect(players[0].state).toMatchObject({ key: 'fast', phase: 'playing' });
    expect(FakeAudio.created[0].src).toBe('blob:1');
  });

  it('seeks in the loaded recording, or starts another one at that time', async () => {
    await mount(1);
    const a = source('a');
    act(() => players[0].toggle(a));
    await flush();
    act(() => players[0].seek(a, 12));
    expect(FakeAudio.created[0].currentTime).toBe(12);
    expect(players[0].state?.position).toBe(12);

    act(() => players[0].seek(source('b'), 5));
    await flush();
    expect(players[0].state).toMatchObject({ key: 'b', phase: 'playing', position: 5 });
  });

  it('stops and frees a recording before it is deleted', async () => {
    await mount(1);
    act(() => players[0].toggle(source('a')));
    await flush();
    act(() => players[0].release('a'));
    expect(players[0].state).toBeNull();
    expect(FakeAudio.created[0].paused).toBe(true);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:1');
  });

  it('says why a recording cannot be played', async () => {
    await mount(1);
    act(() =>
      players[0].toggle(
        source(
          'gone',
          vi.fn(() => Promise.reject('This take has expired.'))
        )
      )
    );
    await flush();
    expect(players[0].state).toBeNull();
    expect(players[0].error).toBe('This take has expired.');
  });
});
