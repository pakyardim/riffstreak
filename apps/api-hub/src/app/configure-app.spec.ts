import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@riffstreak/db-main';

import { createPrismaMock, type PrismaMock, songRow } from '../testing/prisma.mock';
import {
  configureApp,
  DEFAULT_CORS_ORIGINS,
  DEFAULT_LISTEN_HOST,
  type HttpSecurityOptions,
  httpSecurityOptionsFromEnv,
  isLoopbackHostname,
  parseCorsOrigins,
  resolveListenHost,
} from './configure-app';
import { PracticeSessionsModule } from './practice-sessions/practice-sessions.module';
import { SongsModule } from './songs/songs.module';

const EVIL_ORIGIN = 'http://evil.example';

async function startApp(
  prisma: PrismaMock,
  security?: HttpSecurityOptions
): Promise<{ app: NestExpressApplication; baseUrl: string; port: number }> {
  const moduleRef = await Test.createTestingModule({
    imports: [SongsModule, PracticeSessionsModule],
  })
    .overrideProvider(PrismaService)
    .useValue(prisma)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bodyParser: false,
    logger: false,
  });
  configureApp(app, security);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, port, baseUrl: `http://127.0.0.1:${port}/api` };
}

/** fetch cannot override Host, so DNS-rebinding requests are sent with node:http. */
async function getWithHost(port: number, path: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, headers: { Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('configureApp security (default options)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaMock;
  let baseUrl: string;
  let port: number;

  beforeAll(async () => {
    prisma = createPrismaMock();
    ({ app, baseUrl, port } = await startApp(prisma));
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    for (const model of Object.values(prisma)) {
      for (const fn of Object.values(model as Record<string, jest.Mock>)) {
        fn.mockReset();
      }
    }
    prisma.song.findMany.mockResolvedValue([songRow()]);
    prisma.songAttempt.groupBy.mockResolvedValue([]);
  });

  it('does not let a foreign website pass the CORS preflight for DELETE', async () => {
    const res = await fetch(`${baseUrl}/songs/song-1`, {
      method: 'OPTIONS',
      headers: { Origin: EVIL_ORIGIN, 'Access-Control-Request-Method': 'DELETE' },
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(prisma.song.delete).not.toHaveBeenCalled();
  });

  it('refuses requests from a foreign origin before they reach a handler', async () => {
    const list = await fetch(`${baseUrl}/songs`, { headers: { Origin: EVIL_ORIGIN } });
    expect(list.status).toBe(403);
    expect(list.headers.get('access-control-allow-origin')).toBeNull();
    expect(prisma.song.findMany).not.toHaveBeenCalled();

    // A multipart form POST is a "simple" request (no preflight): it must not be processed.
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array([1])]), 'x.mid');
    form.append('summary', '{}');
    const upload = await fetch(`${baseUrl}/songs`, {
      method: 'POST',
      body: form,
      headers: { Origin: 'null' },
    });
    expect(upload.status).toBe(403);
    expect(prisma.song.findUnique).not.toHaveBeenCalled();
    expect(prisma.song.create).not.toHaveBeenCalled();
  });

  it.each([...DEFAULT_CORS_ORIGINS])('allows the desktop app origin %s', async (origin) => {
    const preflight = await fetch(`${baseUrl}/songs/song-1`, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'DELETE' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('DELETE');

    const res = await fetch(`${baseUrl}/songs`, { headers: { Origin: origin } });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(origin);
    expect(res.headers.get('access-control-expose-headers')).toBe('Content-Disposition');
    expect(res.headers.get('vary')).toContain('Origin');
  });

  it('serves requests without an Origin header (curl, server-side clients)', async () => {
    const res = await fetch(`${baseUrl}/songs`);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('rejects a non-loopback Host header (DNS rebinding) and accepts loopback names', async () => {
    expect(await getWithHost(port, '/api/songs', `rebind.evil.example:${port}`)).toBe(403);
    expect(await getWithHost(port, '/api/songs', `localhost.evil.example:${port}`)).toBe(403);
    expect(prisma.song.findMany).not.toHaveBeenCalled();

    expect(await getWithHost(port, '/api/songs', `localhost:${port}`)).toBe(200);
    expect(await getWithHost(port, '/api/songs', `127.0.0.1:${port}`)).toBe(200);
    expect(await getWithHost(port, '/api/songs', `[::1]:${port}`)).toBe(200);
  });

  it('keeps the practice-sessions endpoints working for the desktop app', async () => {
    const origin = 'tauri://localhost';
    prisma.practiceSession.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 'ps-1', ...data })
    );
    const created = await fetch(`${baseUrl}/practice-sessions`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'session-1\u0000',
        durationSeconds: 120,
        endedAt: '2026-11-26T10:00:00.000Z',
      }),
    });
    expect(created.status).toBe(201);
    expect(created.headers.get('access-control-allow-origin')).toBe(origin);
    // NUL bytes are stripped before they reach Postgres.
    expect(prisma.practiceSession.create).toHaveBeenCalledWith({
      data: {
        sessionId: 'session-1',
        durationSeconds: 120,
        endedAt: new Date('2026-11-26T10:00:00.000Z'),
      },
    });

    prisma.practiceSession.findMany.mockResolvedValue([]);
    const summary = await fetch(`${baseUrl}/practice-sessions/summary?days=7&tzOffsetMinutes=0`, {
      headers: { Origin: origin },
    });
    expect(summary.status).toBe(200);
    expect(((await summary.json()) as { days: unknown[] }).days).toHaveLength(7);

    prisma.practiceSession.aggregate.mockResolvedValue({ _sum: { durationSeconds: 300 } });
    const today = await fetch(`${baseUrl}/practice-sessions/today`, {
      headers: { Origin: origin },
    });
    expect(today.status).toBe(200);
    expect(await today.json()).toEqual({ totalSeconds: 300 });
  });
});

describe('configureApp security (custom options)', () => {
  it('uses the configured origins instead of the defaults', async () => {
    const prisma = createPrismaMock();
    prisma.song.findMany.mockResolvedValue([]);
    prisma.songAttempt.groupBy.mockResolvedValue([]);
    const { app, baseUrl } = await startApp(prisma, {
      corsOrigins: ['https://custom.example'],
      loopbackHostsOnly: true,
    });
    try {
      const custom = await fetch(`${baseUrl}/songs`, {
        headers: { Origin: 'https://custom.example' },
      });
      expect(custom.status).toBe(200);
      expect(custom.headers.get('access-control-allow-origin')).toBe('https://custom.example');

      const dev = await fetch(`${baseUrl}/songs`, { headers: { Origin: 'http://localhost:4200' } });
      expect(dev.status).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('skips the Host check when the API is deliberately exposed (HOST=0.0.0.0)', async () => {
    const prisma = createPrismaMock();
    prisma.song.findMany.mockResolvedValue([]);
    prisma.songAttempt.groupBy.mockResolvedValue([]);
    const { app, port } = await startApp(prisma, httpSecurityOptionsFromEnv({ HOST: '0.0.0.0' }));
    try {
      expect(await getWithHost(port, '/api/songs', `192.168.1.20:${port}`)).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('security configuration helpers', () => {
  it('listens on loopback unless HOST overrides it', () => {
    expect(DEFAULT_LISTEN_HOST).toBe('127.0.0.1');
    expect(resolveListenHost(undefined)).toBe('127.0.0.1');
    expect(resolveListenHost('  ')).toBe('127.0.0.1');
    expect(resolveListenHost('0.0.0.0')).toBe('0.0.0.0');
  });

  it('parses CORS_ORIGINS and falls back to the desktop app origins', () => {
    expect(DEFAULT_CORS_ORIGINS).toEqual([
      'http://localhost:4200',
      'http://127.0.0.1:4200',
      'tauri://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
    ]);
    expect(parseCorsOrigins(undefined)).toEqual(DEFAULT_CORS_ORIGINS);
    expect(parseCorsOrigins(' , ')).toEqual(DEFAULT_CORS_ORIGINS);
    expect(
      parseCorsOrigins('https://a.example/, http://localhost:5173 ,https://a.example')
    ).toEqual(['https://a.example', 'http://localhost:5173']);
  });

  it('derives the options from the environment', () => {
    expect(httpSecurityOptionsFromEnv({})).toEqual({
      corsOrigins: [...DEFAULT_CORS_ORIGINS],
      loopbackHostsOnly: true,
    });
    expect(
      httpSecurityOptionsFromEnv({ CORS_ORIGINS: 'https://x.example', HOST: '0.0.0.0' })
    ).toEqual({ corsOrigins: ['https://x.example'], loopbackHostsOnly: false });
    expect(httpSecurityOptionsFromEnv({ HOST: '::1' }).loopbackHostsOnly).toBe(true);
  });

  it('recognises loopback host names only', () => {
    for (const name of [
      'localhost',
      'LOCALHOST',
      'localhost.',
      '127.0.0.1',
      '127.1.2.3',
      '::1',
      '[::1]',
    ]) {
      expect(isLoopbackHostname(name)).toBe(true);
    }
    for (const name of [
      '0.0.0.0',
      '192.168.1.2',
      'evil.example',
      'localhost.evil.example',
      '128.0.0.1',
      '::',
    ]) {
      expect(isLoopbackHostname(name)).toBe(false);
    }
  });
});
