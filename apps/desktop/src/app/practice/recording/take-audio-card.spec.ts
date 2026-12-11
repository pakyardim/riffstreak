import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { takeSource } from './take-audio-card';
import type { KeptRecording } from './recording-api';
import type { TakeAudio } from './use-take-recording';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));

const invokeMock = vi.mocked(invoke);

const take: TakeAudio = {
  path: '/cache/recordings/session-a-1.wav',
  durationSecs: 30,
  source: { kind: 'logic' },
  silent: false,
  hasBacking: true,
  preparingBacking: false,
  saving: false,
  saved: null,
  error: null,
};

const kept: KeptRecording = {
  id: 'Song – 2026-12-02 19.00',
  fileName: 'Song – 2026-12-02 19.00.m4a',
  keptAtMs: 1,
  durationSecs: 30,
  mix: 'full',
  songId: 's',
  songTitle: 'Song',
  artist: null,
  takeStartedAt: '2026-12-02T18:00:00.000Z',
  accuracyPct: 80,
  mode: 'realtime',
  speed: 1,
  barRange: null,
};

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(new ArrayBuffer(8));
});

describe('takeSource', () => {
  it('plays the chosen mix of the unkept take', async () => {
    const source = takeSource(take, 'guitar');
    expect(source.key).toBe('/cache/recordings/session-a-1.wav#guitar');
    const blob = await source.load();
    expect(blob.type).toBe('audio/wav');
    expect(invokeMock).toHaveBeenCalledWith('recording_take_audio', {
      path: take.path,
      mix: 'guitar',
    });
  });

  it('plays the kept file once saved, under the same key', async () => {
    const source = takeSource({ ...take, saved: kept }, 'full');
    expect(source.key).toBe(takeSource(take, 'full').key);
    const blob = await source.load();
    expect(blob.type).toBe('audio/mp4');
    expect(invokeMock).toHaveBeenCalledWith('recording_audio', { id: kept.id });
  });

  it('keys a recording reopened from History by its id', () => {
    const reopened: TakeAudio = { ...take, path: '', hasBacking: false, saved: kept };
    expect(takeSource(reopened, 'full').key).toBe(`${kept.id}#full`);
  });
});
