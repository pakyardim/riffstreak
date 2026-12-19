import { invoke, isTauri } from '@tauri-apps/api/core';
import type { InputChannel } from '../../audio/audio-types';
import type { SessionReport } from '@riffstreak/practice-engine';

/**
 * Take recordings (Tauri commands in src-tauri/src/recording). On macOS the app records what
 * Logic Pro plays during each take (the processed guitar tone), or the app's audio input while
 * Logic Pro is not running. The session report keeps it ("Save Audio": AAC in the app's data
 * folder); takes that are not kept are deleted after 24 hours.
 */

export type RecordingPermission = 'authorized' | 'denied' | 'unknown' | 'unsupported';

/** What a kept recording holds: the guitar alone, or more of the take with it. */
export type RecordingMix = 'guitar' | 'full';

/**
 * Gain of each stem in a take's stereo mix (0..1): your guitar, then the take's other stems in
 * order (see TakeStemKind). The sum is turned down as a whole if it would clip.
 */
export interface RecordingGains {
  guitar: number;
  stems: number[];
}

export const GUITAR_ONLY: RecordingGains = { guitar: 1, stems: [] };

export interface RecordingSupport {
  /** macOS 14.2 or later. */
  supported: boolean;
  permission: RecordingPermission;
  logicRunning: boolean;
  /** Logic Pro is sending audio to an output right now. */
  logicPlaying: boolean;
}

/** Where a take's guitar comes from: Logic Pro, or the audio input (Core Audio's name for it). */
export type RecordingSource = { kind: 'logic' } | { kind: 'input'; name: string };

/** What the UI calls a take's source: "Logic Pro" or the input's name. */
export function recordingSourceName(source: RecordingSource): string {
  return source.kind === 'logic' ? 'Logic Pro' : source.name;
}

/** The audio input the practice page listens to, recorded while Logic Pro is not running. */
export interface RecordingInput {
  /** The input's label as the web view lists it; '' for the system default input. */
  deviceName: string;
  channel: InputChannel;
}

export interface RecordingStarted {
  sessionId: string;
  path: string;
  sampleRate: number;
  channels: number;
  source: RecordingSource;
}

export interface RecordingSummary {
  sessionId: string;
  /** Temporary WAV, deleted after 24 hours unless kept. */
  path: string;
  durationSecs: number;
  sampleRate: number;
  channels: number;
  peakDb: number;
  droppedFrames: number;
  source: RecordingSource;
  /** No audible guitar was recorded (nothing played, or a permission is missing). */
  silent: boolean;
  /** RiffStreak's own output was recorded too, so the take has a 'full' mix. */
  hasBacking: boolean;
}

/** What a kept recording was: stored next to its audio. */
export interface TakeInfo {
  songId: string | null;
  songTitle: string;
  artist: string | null;
  /** SessionReport.startedAt */
  takeStartedAt: string;
  accuracyPct: number | null;
  mode: string | null;
  speed: number | null;
  barRange: [number, number] | null;
}

export interface KeptRecording extends TakeInfo {
  /** File name without extension; identifies the recording. */
  id: string;
  fileName: string;
  keptAtMs: number;
  durationSecs: number;
  mix: RecordingMix;
  /** The gains it was mixed with (missing for recordings kept before stems). */
  gains?: RecordingGains;
}

/** What `recordingInputOf` reads from the shared audio input. */
export interface ListenedInput {
  mediaStream: MediaStream | null;
  /** deviceId of the open input ('' when unknown). */
  activeDeviceId: string;
  devices: ReadonlyArray<{ deviceId: string; label: string }>;
  settings: { deviceId: string; channel: InputChannel };
}

/**
 * The input the practice page listens to, for `recordingApi.start`: the open track's label (the
 * device really in use, also after a fallback to the default), else the chosen device's label.
 */
export function recordingInputOf(audio: ListenedInput): RecordingInput {
  const trackLabel = audio.mediaStream?.getAudioTracks()[0]?.label ?? '';
  const deviceId = audio.activeDeviceId || audio.settings.deviceId;
  const listed = deviceId ? audio.devices.find((d) => d.deviceId === deviceId)?.label : undefined;
  return { deviceName: trackLabel || listed || '', channel: audio.settings.channel };
}

/** Tauri rejects with the command's error string. */
export function recordingError(e: unknown, fallback: string): string {
  if (typeof e === 'string' && e) {
    return e;
  }
  return e instanceof Error && e.message ? e.message : fallback;
}

export const recordingApi = {
  /** Running inside the desktop app (the commands exist). */
  available: (): boolean => isTauri(),
  support: (): Promise<RecordingSupport> => invoke<RecordingSupport>('recording_support'),
  /** Shows the system prompt when the user has not answered yet. */
  requestPermission: (): Promise<RecordingPermission> =>
    invoke<RecordingPermission>('recording_request_permission'),
  openPrivacySettings: (): Promise<void> => invoke<void>('recording_open_privacy_settings'),
  /** Records Logic Pro when it runs, otherwise `input` (none: Logic Pro or an error). */
  start: (sessionId: string, input: RecordingInput | null): Promise<RecordingStarted> =>
    invoke<RecordingStarted>('recording_start', { sessionId, input }),
  /** Finishes the running recording; null when nothing was recording. */
  stop: (): Promise<RecordingSummary | null> => invoke<RecordingSummary | null>('recording_stop'),
  keep: (
    path: string,
    name: string,
    take: TakeInfo,
    gains: RecordingGains
  ): Promise<KeptRecording> => invoke<KeptRecording>('recording_keep', { path, name, take, gains }),
  list: (): Promise<KeptRecording[]> => invoke<KeptRecording[]>('recording_list'),
  /** AAC in MPEG-4 (`audio/mp4`). */
  audio: (id: string): Promise<ArrayBuffer> => invoke<ArrayBuffer>('recording_audio', { id }),
  /** The mix with `gains` of an unkept take as a stereo WAV (`audio/wav`), to listen to it. */
  takeAudio: (path: string, gains: RecordingGains): Promise<ArrayBuffer> =>
    invoke<ArrayBuffer>('recording_take_audio', { path, gains }),
  /**
   * Puts the backing rendered without the metronome in place of the take's recorded app audio
   * (`backingBody`); with no samples the take keeps the guitar only.
   */
  replaceBacking: (body: Uint8Array): Promise<{ hasBacking: boolean; stems: number }> =>
    invoke<{ hasBacking: boolean; stems: number }>('recording_replace_backing', body),
  reveal: (id: string): Promise<void> => invoke<void>('recording_reveal', { id }),
  remove: (id: string): Promise<void> => invoke<void>('recording_delete', { id }),
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** The kept recording of the take that started at `startedAt` (SessionReport.startedAt), if any. */
export async function findKeptRecording(
  songId: string,
  startedAt: string
): Promise<KeptRecording | null> {
  if (!recordingApi.available()) {
    return null;
  }
  const kept = await recordingApi.list().catch((): KeptRecording[] => []);
  return kept.find((r) => r.songId === songId && r.takeStartedAt === startedAt) ?? null;
}

/** "Song – 2026-12-02 21.14": the kept file's name (local time, sorts by date). */
export function recordingName(songTitle: string, startedAt: string): string {
  const date = new Date(startedAt);
  const title = songTitle.trim() || 'Practice';
  if (Number.isNaN(date.getTime())) {
    return title;
  }
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${title} – ${day} ${pad(date.getHours())}.${pad(date.getMinutes())}`;
}

/** The details saved next to the audio of a take. */
export function takeInfoFromReport(
  report: SessionReport,
  song: { id: string | null; title: string; artist: string | null }
): TakeInfo {
  return {
    songId: song.id,
    songTitle: song.title,
    artist: song.artist,
    takeStartedAt: report.startedAt,
    accuracyPct: report.accuracyPct,
    mode: report.mode,
    speed: report.speed,
    barRange: report.barRange,
  };
}
