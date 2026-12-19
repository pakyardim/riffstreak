import { invoke } from '@tauri-apps/api/core';
import { describe, expect, it, vi } from 'vitest';
import {
  prepareBody,
  rankCandidates,
  recordingFileFor,
  searchQuery,
  songAudioApi,
  type SongAudioCandidate,
} from './song-audio-api';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));

const bar = {
  barIndex: 0,
  barOccurence: 0,
  startTick: 0,
  endTick: 3840,
  startMs: 0,
  endMs: 2000,
  numerator: 4,
  denominator: 4,
};

function readHeader(body: Uint8Array): { header: Record<string, unknown>; rest: Uint8Array } {
  const length = new DataView(body.buffer, body.byteOffset).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + length)));
  return { header, rest: body.subarray(4 + length) };
}

describe('prepareBody', () => {
  it('puts the header, then the tab samples for a YouTube source', () => {
    const body = prepareBody({
      songId: 'song-1',
      source: { kind: 'youtube', id: 'abc', title: 'Take Me Out', channel: 'Franz Ferdinand' },
      bars: [bar],
      tab: new Int16Array([1, -2]),
      tabSampleRate: 44100,
    });
    const { header, rest } = readHeader(body);
    expect(header).toEqual({
      songId: 'song-1',
      source: { kind: 'youtube', id: 'abc', title: 'Take Me Out', channel: 'Franz Ferdinand' },
      bars: [bar],
      tabSampleRate: 44100,
    });
    expect(Array.from(rest)).toEqual([1, 0, 0xfe, 0xff]);
  });

  it('puts an uploaded file between the header and the tab, sized in the header', () => {
    const body = prepareBody({
      songId: 's',
      source: { kind: 'upload', name: 'song.mp3', bytes: new Uint8Array([9, 8, 7]) },
      bars: [bar],
      tab: new Int16Array([3]),
      tabSampleRate: 44100,
    });
    const { header, rest } = readHeader(body);
    expect(header.source).toEqual({ kind: 'upload', name: 'song.mp3', size: 3 });
    expect(Array.from(rest)).toEqual([9, 8, 7, 3, 0]);
  });
});

describe('recordingFileFor', () => {
  it('plays the file each backing mode asks for', () => {
    expect(recordingFileFor('full')).toBe('original');
    expect(recordingFileFor('mute-mine')).toBe('no-guitar');
    expect(recordingFileFor('mine-only')).toBe('guitar');
    expect(recordingFileFor('none')).toBeNull();
  });

  it('mixes the guitar in at the part volume under a full backing', () => {
    expect(recordingFileFor('full', 1)).toBe('original');
    expect(recordingFileFor('full', 0.35)).toBe('mix-35');
    expect(recordingFileFor('full', 0.004)).toBe('no-guitar');
    expect(recordingFileFor('mute-mine', 0.35)).toBe('no-guitar');
    expect(recordingFileFor('mine-only', 0.35)).toBe('guitar');
  });
});

describe('songAudioApi', () => {
  it('makes a mix before reading or cutting it', async () => {
    const calls = vi.mocked(invoke);
    calls.mockReset();
    calls.mockResolvedValue(new ArrayBuffer(0));
    await songAudioApi.file('s', 'mix-35');
    await songAudioApi.segment('s', 'mix-40', 0, 1000, 1, 48_000);
    await songAudioApi.file('s', 'original');
    expect(calls.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['song_audio_mix', { songId: 's', percent: 35 }],
      ['song_audio_file', { songId: 's', which: 'mix-35' }],
      ['song_audio_mix', { songId: 's', percent: 40 }],
      [
        'song_audio_segment',
        { songId: 's', which: 'mix-40', startMs: 0, endMs: 1000, speed: 1, sampleRate: 48_000 },
      ],
      ['song_audio_file', { songId: 's', which: 'original' }],
    ]);
  });
});

describe('rankCandidates', () => {
  const song = { title: 'Take Me Out', artist: 'Franz Ferdinand', durationMs: 237_000 };
  const c = (
    id: string,
    title: string,
    channel: string,
    durationSecs: number | null
  ): SongAudioCandidate => ({ id, title, channel, durationSecs });

  it('puts the studio recording before live takes, covers and lessons', () => {
    const ranked = rankCandidates(
      [
        c('live', 'Franz Ferdinand - Take Me Out (Live at Glastonbury)', 'BBC Music', 250),
        c('lesson', 'Take Me Out guitar lesson', 'Marty Music', 900),
        c('cover', 'Take Me Out - cover', 'Some Band', 236),
        c('topic', 'Take Me Out', 'Franz Ferdinand - Topic', 237),
        c('video', 'Franz Ferdinand - Take Me Out (Official Video)', 'Franz Ferdinand', 268),
      ],
      song
    );
    expect(ranked.map((x) => x.id).slice(0, 2)).toEqual(['topic', 'video']);
    expect(ranked.map((x) => x.id).slice(2)).toEqual(
      expect.arrayContaining(['live', 'lesson', 'cover'])
    );
  });

  it('prefers the length of the tab between two uploads of the artist', () => {
    const ranked = rankCandidates(
      [
        c('long', 'Take Me Out (Extended)', 'Franz Ferdinand', 420),
        c('right', 'Take Me Out', 'Franz Ferdinand', 238),
      ],
      song
    );
    expect(ranked[0].id).toBe('right');
  });

  it('does not count words of the song title as another version', () => {
    const ranked = rankCandidates(
      [
        c('lesson', 'Guitar Man lesson', 'Teacher', 200),
        c('song', 'Guitar Man', 'Bread - Topic', 200),
      ],
      { title: 'Guitar Man', artist: 'Bread', durationMs: 200_000 }
    );
    expect(ranked[0].id).toBe('song');
  });
});

describe('searchQuery', () => {
  it('searches for artist and title', () => {
    expect(searchQuery({ title: 'Take Me Out', artist: 'Franz Ferdinand' })).toBe(
      'Franz Ferdinand - Take Me Out'
    );
    expect(searchQuery({ title: 'Take Me Out', artist: null })).toBe('Take Me Out');
  });
});
