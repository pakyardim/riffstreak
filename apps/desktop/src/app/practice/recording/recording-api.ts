import { invoke, isTauri } from '@tauri-apps/api/core';
import type { SessionReport } from '@riffstreak/practice-engine';

/**
 * Take recordings (Tauri commands in src-tauri/src/recording). On macOS the app records what
 * Logic Pro plays during each take (the processed guitar tone). The session report keeps it
 * ("Save Audio": AAC in the app's data folder); takes that are not kept are deleted after 24 hours.
 */

export type RecordingPermission = 'authorized' | 'denied' | 'unknown' | 'unsupported';

/**
 * Which stems a take's audio holds: the guitar alone, or the guitar with what RiffStreak played
 * (backing track, metronome, count-in) as the player heard them.
 */
export type RecordingMix = 'guitar' | 'full';

export interface RecordingSupport {
  /** macOS 14.2 or later. */
  supported: boolean;
  permission: RecordingPermission;
  logicRunning: boolean;
  /** Logic Pro is sending audio to an output right now. */
  logicPlaying: boolean;
}

export interface RecordingStarted {
  sessionId: string;
  path: string;
  sampleRate: number;
  channels: number;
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
  /** No audible guitar was recorded (Logic played nothing, or the permission is missing). */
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
  start: (sessionId: string): Promise<RecordingStarted> =>
    invoke<RecordingStarted>('recording_start', { sessionId }),
  /** Finishes the running recording; null when nothing was recording. */
  stop: (): Promise<RecordingSummary | null> => invoke<RecordingSummary | null>('recording_stop'),
  keep: (path: string, name: string, take: TakeInfo, mix: RecordingMix): Promise<KeptRecording> =>
    invoke<KeptRecording>('recording_keep', { path, name, take, mix }),
  list: (): Promise<KeptRecording[]> => invoke<KeptRecording[]>('recording_list'),
  /** AAC in MPEG-4 (`audio/mp4`). */
  audio: (id: string): Promise<ArrayBuffer> => invoke<ArrayBuffer>('recording_audio', { id }),
  /** `mix` of an unkept take as a stereo WAV (`audio/wav`), to listen before keeping it. */
  takeAudio: (path: string, mix: RecordingMix): Promise<ArrayBuffer> =>
    invoke<ArrayBuffer>('recording_take_audio', { path, mix }),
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
