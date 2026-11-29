import type {
  PracticeMode,
  SessionReport,
  SongFormat,
  SongSummary,
} from '@riffstreak/practice-engine';

/** Base URL of apps/api-hub. */
export const API_BASE_URL = 'http://localhost:3000/api';

/** Per-song practice preferences, stored server side in Song.settings. */
export interface SongPracticeSettings {
  trackIndex?: number;
  speed?: number;
  mode?: PracticeMode;
  metronome?: boolean;
  countIn?: boolean;
  backing?: BackingMode;
  /** Gain of the song's tracks (0..1); the metronome is not affected. */
  backingVolume?: number;
  /** Inclusive score bar index range of the last loop, null = whole song. */
  loopBars?: [number, number] | null;
  loopEnabled?: boolean;
}

/** What the synth plays while you practice. */
export type BackingMode = 'full' | 'mute-mine' | 'mine-only' | 'none';

export interface SongListItemDto {
  id: string;
  title: string;
  artist: string | null;
  format: SongFormat;
  fileName: string;
  fileSize: number;
  summary: SongSummary;
  settings: SongPracticeSettings | null;
  createdAt: string;
  updatedAt: string;
  attemptCount: number;
  bestAccuracyPct: number | null;
  lastAccuracyPct: number | null;
  lastPracticedAt: string | null;
}

export type SongDto = Omit<
  SongListItemDto,
  'attemptCount' | 'bestAccuracyPct' | 'lastAccuracyPct' | 'lastPracticedAt'
>;

export interface CreateAttemptRequest {
  mode: PracticeMode;
  trackIndex: number;
  speed: number;
  barStart: number | null;
  barEnd: number | null;
  durationMs: number;
  accuracyPct: number;
  pitchAccuracyPct: number;
  timingAccuracyPct: number;
  totalNotes: number;
  report: SessionReport;
}

export interface AttemptDto {
  id: string;
  songId: string;
  mode: PracticeMode;
  trackIndex: number;
  speed: number;
  barStart: number | null;
  barEnd: number | null;
  durationMs: number;
  accuracyPct: number;
  pitchAccuracyPct: number;
  timingAccuracyPct: number;
  totalNotes: number;
  createdAt: string;
  /** Present only when requested with `full: true`. */
  report?: SessionReport;
}

export interface PracticeStatsDto {
  songCount: number;
  attemptCount: number;
  avgAccuracyPct: number | null;
  attemptsLast7Days: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, init);
  } catch {
    throw new ApiError(
      'Cannot reach the RiffStreak API (http://localhost:3000). Is api-hub running?',
      null
    );
  }
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { message?: string | string[] };
      if (body?.message)
        message = Array.isArray(body.message) ? body.message.join(', ') : body.message;
    } catch {
      // ignore non-JSON error bodies
    }
    throw new ApiError(message, res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

export const songsApi = {
  list(): Promise<SongListItemDto[]> {
    return request('/songs');
  },

  get(id: string): Promise<SongDto> {
    return request(`/songs/${encodeURIComponent(id)}`);
  },

  async getFile(id: string): Promise<Uint8Array> {
    let res: Response;
    try {
      res = await fetch(`${API_BASE_URL}/songs/${encodeURIComponent(id)}/file`);
    } catch {
      throw new ApiError(
        'Cannot reach the RiffStreak API (http://localhost:3000). Is api-hub running?',
        null
      );
    }
    if (!res.ok) throw new ApiError(`Could not download song file (${res.status})`, res.status);
    return new Uint8Array(await res.arrayBuffer());
  },

  upload(
    file: File | Blob,
    fileName: string,
    summary: SongSummary,
    meta?: { title?: string; artist?: string }
  ): Promise<SongDto> {
    const form = new FormData();
    form.append('file', file, fileName);
    form.append('summary', JSON.stringify(summary));
    if (meta?.title) form.append('title', meta.title);
    if (meta?.artist) form.append('artist', meta.artist);
    return request('/songs', { method: 'POST', body: form });
  },

  update(
    id: string,
    patch: { title?: string; artist?: string | null; settings?: SongPracticeSettings }
  ): Promise<SongDto> {
    return request(`/songs/${encodeURIComponent(id)}`, jsonInit('PATCH', patch));
  },

  remove(id: string): Promise<void> {
    return request(`/songs/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  createAttempt(songId: string, attempt: CreateAttemptRequest): Promise<AttemptDto> {
    return request(`/songs/${encodeURIComponent(songId)}/attempts`, jsonInit('POST', attempt));
  },

  listAttempts(songId: string, opts?: { limit?: number; full?: boolean }): Promise<AttemptDto[]> {
    const q = new URLSearchParams();
    if (opts?.limit) q.set('limit', String(opts.limit));
    if (opts?.full) q.set('full', 'true');
    const qs = q.toString();
    return request(`/songs/${encodeURIComponent(songId)}/attempts${qs ? `?${qs}` : ''}`);
  },

  /** One saved attempt with its full session report. */
  getAttempt(songId: string, attemptId: string): Promise<AttemptDto> {
    return request(
      `/songs/${encodeURIComponent(songId)}/attempts/${encodeURIComponent(attemptId)}`
    );
  },

  stats(): Promise<PracticeStatsDto> {
    return request('/practice-stats');
  },
};

export interface PracticeDayTotalDto {
  /** Local calendar date, YYYY-MM-DD. */
  date: string;
  totalSeconds: number;
}

export interface PracticeSummaryDto {
  days: PracticeDayTotalDto[];
  streakDays: number;
  totalSeconds: number;
}

export const practiceSessionsApi = {
  /** Daily practice totals for the last `days` local days (oldest first) plus the streak. */
  summary(days = 7): Promise<PracticeSummaryDto> {
    const tz = new Date().getTimezoneOffset();
    return request(`/practice-sessions/summary?days=${days}&tzOffsetMinutes=${tz}`);
  },
};
