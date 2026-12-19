import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { BackingMode } from '../../api/songs-api';
import type { RecordingSyncPoint } from '@riffstreak/practice-engine';

/**
 * A song's recording (Tauri commands in src-tauri/src/song_audio.rs): the original audio, the
 * song without the guitar and the guitar alone (BS-RoFormer), with sync points that place every
 * played bar of the tab in it. The practice page plays one of them in place of alphaTab's synth.
 */

/**
 * The three files of a recording, and `mix-NN`: the song with its guitar at NN percent (0..99)
 * and everything else as loud as in the original, made from the separated files when first asked
 * for. (no-guitar is quieter than the original: it was turned down so it would not clip.)
 */
export type SongAudioFile = 'original' | 'no-guitar' | 'guitar' | `mix-${number}`;

export interface SongAudioTools {
  ffmpeg: boolean;
  ytDlp: boolean;
  /** The Python env with audio-separator (tools/backing/install.sh). */
  separator: boolean;
  /** The Python env with synctoolbox. */
  aligner: boolean;
  /** The separation model is downloaded (else the first separation downloads it, ~600 MB). */
  model: boolean;
}

/** A YouTube search result. */
export interface SongAudioCandidate {
  id: string;
  title: string;
  channel: string;
  durationSecs: number | null;
}

export type SongAudioSource =
  | { kind: 'youtube'; id: string; title: string; channel: string }
  | { kind: 'upload'; name: string; size: number }
  | { kind: 'file'; path: string };

/** `recording.json` of a song. */
export interface SongAudioInfo {
  version: number;
  songId: string;
  createdAtMs: number;
  source: SongAudioSource;
  durationMs: number | null;
  syncPoints: RecordingSyncPoint[];
  separation?: {
    residualDb?: number;
    seconds?: number;
  } | null;
  alignment?: {
    firstBarMs?: number;
    onsetShiftMs?: number;
    barRatio?: [number, number, number];
    seconds?: number;
  } | null;
}

/** Steps of `song_audio_prepare`, in order. */
export type SongAudioStep = 'queued' | 'download' | 'decode' | 'separate' | 'align';

export const SONG_AUDIO_STEP_LABELS: Record<SongAudioStep, string> = {
  queued: 'Waiting for another song…',
  download: 'Downloading…',
  decode: 'Decoding…',
  separate: 'Separating the guitar…',
  align: 'Placing the tab on the recording…',
};

/** One played bar of the tab (what the sync points refer to), as tools/backing/align.py reads it. */
export interface TabBar {
  barIndex: number;
  barOccurence: number;
  startTick: number;
  endTick: number;
  startMs: number;
  endMs: number;
  numerator: number;
  denominator: number;
}

export interface PrepareRequest {
  songId: string;
  source:
    | { kind: 'youtube'; id: string; title: string; channel: string }
    | { kind: 'upload'; name: string; bytes: Uint8Array };
  bars: TabBar[];
  /** The tab rendered by alphaTab's synth: mono, 16-bit. */
  tab: Int16Array;
  tabSampleRate: number;
}

/**
 * Body of `song_audio_prepare`, little endian: u32 header length, the header (JSON), an uploaded
 * file's bytes, then the tab's samples.
 */
export function prepareBody(request: PrepareRequest): Uint8Array {
  const upload = request.source.kind === 'upload' ? request.source.bytes : new Uint8Array(0);
  const source =
    request.source.kind === 'upload'
      ? { kind: 'upload', name: request.source.name, size: upload.length }
      : request.source;
  const header = new TextEncoder().encode(
    JSON.stringify({
      songId: request.songId,
      source,
      bars: request.bars,
      tabSampleRate: request.tabSampleRate,
    })
  );
  const tabBytes = new Uint8Array(
    request.tab.buffer,
    request.tab.byteOffset,
    request.tab.byteLength
  );
  const body = new Uint8Array(4 + header.length + upload.length + tabBytes.length);
  new DataView(body.buffer).setUint32(0, header.length, true);
  body.set(header, 4);
  body.set(upload, 4 + header.length);
  // Int16Array is little endian on every machine RiffStreak runs on (Apple silicon, x86).
  body.set(tabBytes, 4 + header.length + upload.length);
  return body;
}

export const songAudioApi = {
  available: (): boolean => isTauri(),
  tools: (): Promise<SongAudioTools> => invoke<SongAudioTools>('song_audio_tools'),
  info: (songId: string): Promise<SongAudioInfo | null> =>
    invoke<SongAudioInfo | null>('song_audio_info', { songId }),
  search: (query: string): Promise<SongAudioCandidate[]> =>
    invoke<SongAudioCandidate[]>('song_audio_search', { query }),
  /** Downloads / separates / aligns; resolves to the new `recording.json` (takes minutes). */
  prepare: (request: PrepareRequest): Promise<SongAudioInfo> =>
    invoke<SongAudioInfo>('song_audio_prepare', prepareBody(request)),
  /** One of the files as stored (FLAC). */
  file: async (songId: string, which: SongAudioFile): Promise<ArrayBuffer> => {
    await ensureMix(songId, which);
    return invoke<ArrayBuffer>('song_audio_file', { songId, which });
  },
  /** `startMs..endMs` of a file at `speed` (pitch kept): interleaved stereo, 16-bit. */
  segment: async (
    songId: string,
    which: SongAudioFile,
    startMs: number,
    endMs: number,
    speed: number,
    sampleRate: number
  ): Promise<ArrayBuffer> => {
    await ensureMix(songId, which);
    return invoke<ArrayBuffer>('song_audio_segment', {
      songId,
      which,
      startMs,
      endMs,
      speed,
      sampleRate,
    });
  },
  remove: (songId: string): Promise<void> => invoke<void>('song_audio_delete', { songId }),
  onProgress: (handler: (songId: string, step: SongAudioStep) => void): Promise<() => void> =>
    listen<{ songId: string; step: SongAudioStep }>('song-audio-progress', (e) =>
      handler(e.payload.songId, e.payload.step)
    ),
};

/** Makes a mix file (quick: about a third of a second for a song) unless it is there. */
async function ensureMix(songId: string, which: SongAudioFile): Promise<void> {
  const percent = mixPercent(which);
  if (percent != null) {
    await invoke<void>('song_audio_mix', { songId, percent });
  }
}

function mixPercent(which: SongAudioFile): number | null {
  const match = /^mix-(\d+)$/.exec(which);
  return match ? Number(match[1]) : null;
}

/**
 * The file that plays a backing mode; null: nothing of the recording is heard. `partVolume`
 * (0..1) is the song's guitar under a full backing.
 */
export function recordingFileFor(backing: BackingMode, partVolume = 1): SongAudioFile | null {
  switch (backing) {
    case 'full': {
      const percent = Math.min(100, Math.max(0, Math.round(partVolume * 100)));
      return percent === 100 ? 'original' : `mix-${percent}`;
    }
    case 'mute-mine':
      return 'mix-0';
    case 'mine-only':
      return 'guitar';
    default:
      return null;
  }
}

/** Words that mark a video as something other than the studio recording. */
const OTHER_VERSIONS =
  /\b(live|cover|lesson|tutorial|karaoke|backing|instrumental|remix|reaction|acoustic|slowed|sped|8d|nightcore|bass boosted|drum|guitar)\b/i;

/**
 * Search results, best first: the studio recording (an artist's or "- Topic" channel, close to the
 * tab's length) before live takes, covers and lessons. YouTube's order breaks ties.
 */
export function rankCandidates(
  candidates: readonly SongAudioCandidate[],
  song: { title: string; artist: string | null; durationMs: number | null }
): SongAudioCandidate[] {
  const artist = song.artist?.toLowerCase().trim() ?? '';
  const title = song.title.toLowerCase().trim();
  const score = (c: SongAudioCandidate, order: number): number => {
    let s = -order * 0.5;
    const name = c.title.toLowerCase();
    const channel = c.channel.toLowerCase();
    if (channel.endsWith(' - topic')) {
      s += 6;
    }
    if (
      artist &&
      (channel.includes(artist) || channel.replace(/\s+/g, '').includes(artist.replace(/\s+/g, '')))
    ) {
      s += 4;
    }
    if (/official (audio|video)/i.test(c.title)) {
      s += 2;
    }
    if (title && !name.includes(title)) {
      s -= 3;
    }
    // The tab's own title never matters here ("Guitar" in a song title is not a lesson).
    const extra = name.replace(title, ' ');
    if (OTHER_VERSIONS.test(extra)) {
      s -= 8;
    }
    if (song.durationMs && c.durationSecs) {
      // Intros, outros and fades differ; a different edit is minutes off.
      const off = Math.abs(c.durationSecs * 1000 - song.durationMs) / song.durationMs;
      s -= Math.min(8, off * 20);
    }
    return s;
  };
  return candidates
    .map((c, i) => ({ c, s: score(c, i) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
}

/** "Artist - Title" for the search box. */
export function searchQuery(song: { title: string; artist: string | null }): string {
  return [song.artist, song.title].filter((s) => s?.trim()).join(' - ');
}
