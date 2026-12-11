import { afterEach, describe, expect, it, vi } from 'vitest';
import { audioMimeType, typeBackingTrackBlobs } from './typed-backing-track';
import type { AlphaTabApi } from '../alphatab-view';

const bytes = (text: string, at = 0): Uint8Array => {
  const out = new Uint8Array(16);
  out.set(
    Array.from(text, (c) => c.charCodeAt(0)),
    at
  );
  return out;
};

describe('audioMimeType', () => {
  it('knows the files RiffStreak plays from their first bytes', () => {
    expect(audioMimeType(bytes('fLaC'))).toBe('audio/flac');
    const wav = bytes('RIFF');
    wav.set(
      Array.from('WAVE', (c) => c.charCodeAt(0)),
      8
    );
    expect(audioMimeType(wav)).toBe('audio/wav');
    expect(audioMimeType(bytes('OggS'))).toBe('audio/ogg');
    expect(audioMimeType(bytes('ftyp', 4))).toBe('audio/mp4');
    expect(audioMimeType(bytes('ID3'))).toBe('audio/mpeg');
    expect(audioMimeType(new Uint8Array([0xff, 0xfb, 0x90]))).toBe('audio/mpeg');
    expect(audioMimeType(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe('typeBackingTrackBlobs', () => {
  afterEach(() => vi.restoreAllMocks());

  function fakeApi() {
    const element = { src: '', playbackRate: 0.75 };
    const output = {
      audioElement: element,
      loadBackingTrack: vi.fn(),
      destroy: vi.fn(),
    };
    const player = { output };
    const facade = { createBackingTrackPlayer: vi.fn(() => player) };
    return { api: { uiFacade: facade } as unknown as AlphaTabApi, facade, output, element };
  }

  it('loads a typed Blob, keeps the speed and frees it with the player', () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blobs.push(b as Blob);
      return `blob:${blobs.length}`;
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const { api, output, element } = fakeApi();
    const original = output.loadBackingTrack;
    const destroy = output.destroy;
    const undo = typeBackingTrackBlobs(api);

    const player = api.uiFacade.createBackingTrackPlayer() as unknown as { output: typeof output };
    player.output.loadBackingTrack({ rawAudioFile: bytes('fLaC') });
    expect(original).not.toHaveBeenCalled();
    expect(blobs[0].type).toBe('audio/flac');
    expect(element).toEqual({ src: 'blob:1', playbackRate: 0.75 });

    player.output.loadBackingTrack({ rawAudioFile: bytes('fLaC') });
    expect(revoke).toHaveBeenCalledWith('blob:1');
    expect(element.src).toBe('blob:2');

    player.output.destroy();
    expect(revoke).toHaveBeenCalledWith('blob:2');
    expect(destroy).toHaveBeenCalled();

    undo();
    expect(api.uiFacade.createBackingTrackPlayer()).toBe(player);
  });

  it('leaves files it does not know to alphaTab', () => {
    const { api, output } = fakeApi();
    const original = output.loadBackingTrack;
    typeBackingTrackBlobs(api);
    const player = api.uiFacade.createBackingTrackPlayer() as unknown as { output: typeof output };
    const track = { rawAudioFile: new Uint8Array([1, 2, 3]) };
    player.output.loadBackingTrack(track);
    expect(original).toHaveBeenCalledWith(track);
  });
});
