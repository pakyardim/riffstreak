import { ApiError } from './api-types';
import type { DataBackend } from './data-backend';

/** api-hub over HTTP (server data mode). `baseUrl` is e.g. `http://localhost:3000/api`. */
export function createHttpBackend(baseUrl: string): DataBackend {
  const unreachable = (): ApiError =>
    new ApiError(`Cannot reach the RiffStreak API (${baseUrl}). Is api-hub running?`, null);

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, init);
    } catch {
      throw unreachable();
    }
    if (!res.ok) {
      let message = `Request failed (${res.status})`;
      try {
        const body = (await res.json()) as { message?: string | string[] };
        if (body?.message) {
          message = Array.isArray(body.message) ? body.message.join(', ') : body.message;
        }
      } catch {
        // ignore non-JSON error bodies
      }
      throw new ApiError(message, res.status);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  }

  function jsonInit(method: string, body: unknown): RequestInit {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  }

  const song = (id: string): string => `/songs/${encodeURIComponent(id)}`;

  return {
    songs: {
      list: () => request('/songs'),
      get: (id) => request(song(id)),
      async getFile(id) {
        let res: Response;
        try {
          res = await fetch(`${baseUrl}${song(id)}/file`);
        } catch {
          throw unreachable();
        }
        if (!res.ok) {
          throw new ApiError(`Could not download song file (${res.status})`, res.status);
        }
        return new Uint8Array(await res.arrayBuffer());
      },
      upload(file, fileName, summary, meta) {
        const form = new FormData();
        form.append('file', file, fileName);
        form.append('summary', JSON.stringify(summary));
        if (meta?.title) form.append('title', meta.title);
        if (meta?.artist) form.append('artist', meta.artist);
        return request('/songs', { method: 'POST', body: form });
      },
      update: (id, patch) => request(song(id), jsonInit('PATCH', patch)),
      remove: (id) => request(song(id), { method: 'DELETE' }),
      createAttempt: (songId, attempt) =>
        request(`${song(songId)}/attempts`, jsonInit('POST', attempt)),
      listAttempts(songId, opts) {
        const q = new URLSearchParams();
        if (opts?.limit) q.set('limit', String(opts.limit));
        if (opts?.full) q.set('full', 'true');
        const qs = q.toString();
        return request(`${song(songId)}/attempts${qs ? `?${qs}` : ''}`);
      },
      getAttempt: (songId, attemptId) =>
        request(`${song(songId)}/attempts/${encodeURIComponent(attemptId)}`),
      stats: () => request('/practice-stats'),
    },
    practiceSessions: {
      async save(payload, opts) {
        // Network failures reject: PracticeSessionOutbox keeps the session queued.
        const res = await fetch(`${baseUrl}/practice-sessions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          keepalive: opts?.keepalive ?? false,
        });
        return res.status;
      },
      today: (tz) =>
        request(`/practice-sessions/today?tzOffsetMinutes=${tz}&includeSessionIds=true`),
      summary: (days, tz) =>
        request(`/practice-sessions/summary?days=${days}&tzOffsetMinutes=${tz}`),
    },
    describe() {
      let host = baseUrl;
      try {
        host = new URL(baseUrl).host;
      } catch {
        // keep the raw value
      }
      return {
        label: host,
        detail: 'Songs and practice history are stored by the RiffStreak API (api-hub).',
      };
    },
  };
}
