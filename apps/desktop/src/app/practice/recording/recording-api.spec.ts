import { describe, expect, it, vi } from 'vitest';
import {
  recordingError,
  recordingInputOf,
  recordingName,
  recordingSourceName,
  takeInfoFromReport,
} from './recording-api';
import type { SessionReport } from '@riffstreak/practice-engine';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }));

describe('recordingName', () => {
  it('names the file after the song and the local start time', () => {
    const startedAt = new Date(2026, 11, 2, 21, 4).toISOString();
    expect(recordingName('Enter Sandman', startedAt)).toBe('Enter Sandman – 2026-12-02 21.04');
  });

  it('falls back to a generic title and skips a broken date', () => {
    expect(recordingName('  ', new Date(2026, 0, 9, 7, 30).toISOString())).toBe(
      'Practice – 2026-01-09 07.30'
    );
    expect(recordingName('Riff', 'not a date')).toBe('Riff');
  });
});

describe('takeInfoFromReport', () => {
  it('copies what the recordings list shows from the report', () => {
    const report = {
      startedAt: '2026-12-02T18:14:00.000Z',
      accuracyPct: 91.5,
      mode: 'free',
      speed: 0.75,
      barRange: [3, 8],
    } as unknown as SessionReport;
    expect(takeInfoFromReport(report, { id: 'song-1', title: 'Blackened', artist: null })).toEqual({
      songId: 'song-1',
      songTitle: 'Blackened',
      artist: null,
      takeStartedAt: '2026-12-02T18:14:00.000Z',
      accuracyPct: 91.5,
      mode: 'free',
      speed: 0.75,
      barRange: [3, 8],
    });
  });
});

describe('recordingError', () => {
  it('uses the string a Tauri command rejects with', () => {
    expect(recordingError('Logic Pro is not running.', 'x')).toBe('Logic Pro is not running.');
    expect(recordingError(new Error('boom'), 'x')).toBe('boom');
    expect(recordingError(undefined, 'fallback')).toBe('fallback');
  });
});

describe('recordingInputOf', () => {
  const devices = [
    { deviceId: 'umc', label: 'UMC202HD 192k' },
    { deviceId: 'mic', label: 'MacBook Pro Microphone' },
  ];
  const stream = (label: string): MediaStream =>
    ({ getAudioTracks: () => [{ label }] }) as unknown as MediaStream;

  it('names the device the open track really uses', () => {
    expect(
      recordingInputOf({
        mediaStream: stream('MacBook Pro Microphone'),
        activeDeviceId: 'mic',
        devices,
        // The chosen interface is unplugged, so the input fell back to the default.
        settings: { deviceId: 'umc', channel: 'right' },
      })
    ).toEqual({ deviceName: 'MacBook Pro Microphone', channel: 'right' });
  });

  it('falls back to the chosen device, then to the default input', () => {
    const closed = { mediaStream: null, activeDeviceId: '', devices };
    expect(recordingInputOf({ ...closed, settings: { deviceId: 'umc', channel: 'mix' } })).toEqual({
      deviceName: 'UMC202HD 192k',
      channel: 'mix',
    });
    expect(recordingInputOf({ ...closed, settings: { deviceId: '', channel: 'left' } })).toEqual({
      deviceName: '',
      channel: 'left',
    });
  });
});

describe('recordingSourceName', () => {
  it('names Logic Pro or the input', () => {
    expect(recordingSourceName({ kind: 'logic' })).toBe('Logic Pro');
    expect(recordingSourceName({ kind: 'input', name: 'UMC202HD 192k' })).toBe('UMC202HD 192k');
  });
});
