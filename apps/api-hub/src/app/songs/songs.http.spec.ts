import type { AddressInfo } from 'node:net';

import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaService } from '@riffstreak/db-main';

import {
  attemptRow,
  createPrismaMock,
  driverAdapterError,
  type PrismaMock,
  songRow,
  VALID_SUMMARY,
} from '../../testing/prisma.mock';
import { UNSTORABLE_INPUT_MESSAGE } from '../common/unstorable-input.filter';
import { configureApp } from '../configure-app';
import { PracticeStatsModule } from '../practice-stats/practice-stats.module';
import { SongsModule } from './songs.module';
import { MAX_SONG_FILE_BYTES, MAX_SONG_TEXT_LENGTH } from './songs.types';

/** Like Prisma, return only the selected columns of the row built from `data`. */
function selectedColumns(
  row: Record<string, unknown>,
  select: Record<string, boolean>
): Record<string, unknown> {
  return Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]));
}

/**
 * HTTP-level tests: real Nest app (routing, multipart, body limits, ValidationPipe, headers)
 * on an ephemeral port, with a mocked PrismaService.
 */
describe('songs HTTP API', () => {
  let app: NestExpressApplication;
  let prisma: PrismaMock;
  let baseUrl: string;

  beforeAll(async () => {
    prisma = createPrismaMock();
    const moduleRef = await Test.createTestingModule({
      imports: [SongsModule, PracticeStatsModule],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      logger: false,
    });
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}/api`;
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
  });

  function songForm(
    bytes: Uint8Array<ArrayBuffer>,
    fileName: string,
    summary: unknown = VALID_SUMMARY
  ) {
    const form = new FormData();
    form.append('file', new Blob([bytes]), fileName);
    form.append('summary', typeof summary === 'string' ? summary : JSON.stringify(summary));
    return form;
  }

  describe('POST /songs', () => {
    it('stores a multipart upload and decodes a UTF-8 file name', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow({ ...data, id: 'uploaded' }))
      );

      const res = await fetch(`${baseUrl}/songs`, {
        method: 'POST',
        body: songForm(new Uint8Array([1, 2, 3]), 'Şarkı.gp'),
      });

      expect(res.status).toBe(201);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ id: 'uploaded', fileName: 'Şarkı.gp', format: 'guitar-pro' });
      expect(body).not.toHaveProperty('fileData');
      const data = prisma.song.create.mock.calls[0][0].data;
      expect(data.fileName).toBe('Şarkı.gp');
      expect(data.fileSize).toBe(3);
    });

    it('rejects a request without a file', async () => {
      const form = new FormData();
      form.append('summary', JSON.stringify(VALID_SUMMARY));
      const res = await fetch(`${baseUrl}/songs`, { method: 'POST', body: form });
      expect(res.status).toBe(400);
      expect(prisma.song.create).not.toHaveBeenCalled();
    });

    it('rejects an invalid summary', async () => {
      const res = await fetch(`${baseUrl}/songs`, {
        method: 'POST',
        body: songForm(new Uint8Array([1]), 'a.mid', { ...VALID_SUMMARY, format: 'wav' }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { message: string };
      expect(body.message).toContain('summary.format');
    });

    it('stores metadata with NUL bytes (NUL-padded MIDI names) instead of failing with 500', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow({ ...data, id: 'uploaded' }))
      );
      const summary = {
        ...VALID_SUMMARY,
        format: 'midi',
        title: 'My Song\u0000',
        tracks: [{ ...VALID_SUMMARY.tracks[0], name: 'Guitar\u0000' }],
      };
      const form = songForm(new Uint8Array([1, 2]), 'song.mid', summary);
      form.append('title', 'My Song\u0000');

      const res = await fetch(`${baseUrl}/songs`, { method: 'POST', body: form });

      expect(res.status).toBe(201);
      const data = prisma.song.create.mock.calls[0][0].data;
      expect(data.title).toBe('My Song');
      expect(data.summary).toMatchObject({ title: 'My Song', tracks: [{ name: 'Guitar' }] });
      expect(JSON.stringify(data.summary)).not.toContain('\\u0000');
    });

    it('accepts a title / artist longer than the limit and truncates them', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow({ ...data, id: 'uploaded' }))
      );
      const form = songForm(new Uint8Array([3, 4]), 'long.gp');
      form.append('title', 'T'.repeat(MAX_SONG_TEXT_LENGTH + 50));
      form.append('artist', 'A'.repeat(MAX_SONG_TEXT_LENGTH + 1));

      const res = await fetch(`${baseUrl}/songs`, { method: 'POST', body: form });

      expect(res.status).toBe(201);
      expect(prisma.song.create.mock.calls[0][0].data).toMatchObject({
        title: 'T'.repeat(MAX_SONG_TEXT_LENGTH),
        artist: 'A'.repeat(MAX_SONG_TEXT_LENGTH),
      });
    });

    it('rejects files over 10 MB with 413', async () => {
      const res = await fetch(`${baseUrl}/songs`, {
        method: 'POST',
        body: songForm(new Uint8Array(MAX_SONG_FILE_BYTES + 1), 'huge.gp'),
      });
      expect(res.status).toBe(413);
      expect(prisma.song.create).not.toHaveBeenCalled();
    });
  });

  describe('songs', () => {
    it('GET /songs lists songs with aggregates', async () => {
      prisma.song.findMany.mockResolvedValue([songRow()]);
      prisma.songAttempt.groupBy.mockResolvedValue([]);
      const res = await fetch(`${baseUrl}/songs`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Array<Record<string, unknown>>;
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({ id: 'song-1', attemptCount: 0, lastPracticedAt: null });
    });

    it('GET /songs/:id returns 404 for an unknown song', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      const res = await fetch(`${baseUrl}/songs/missing`);
      expect(res.status).toBe(404);
    });

    it('GET /songs/:id/file streams the bytes with download headers', async () => {
      prisma.song.findUnique.mockResolvedValue({
        fileName: 'Şarkı.gp',
        fileData: new Uint8Array([10, 20, 30, 40]),
      });
      const res = await fetch(`${baseUrl}/songs/song-1/file`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-length')).toBe('4');
      expect(res.headers.get('content-disposition')).toBe(
        `attachment; filename="_ark_.gp"; filename*=UTF-8''%C5%9Eark%C4%B1.gp`
      );
      expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([10, 20, 30, 40]);
    });

    it('PATCH /songs/:id validates the body', async () => {
      const res = await fetch(`${baseUrl}/songs/song-1`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '', settings: 'nope' }),
      });
      expect(res.status).toBe(400);
      expect(prisma.song.update).not.toHaveBeenCalled();
    });

    it('PATCH /songs/:id updates settings', async () => {
      prisma.song.update.mockResolvedValue(songRow({ settings: { speed: 0.6 } }));
      const res = await fetch(`${baseUrl}/songs/song-1`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { speed: 0.6 } }),
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { settings: unknown }).settings).toEqual({ speed: 0.6 });
    });

    it('DELETE /songs/:id returns 204', async () => {
      prisma.song.delete.mockResolvedValue({ id: 'song-1' });
      const res = await fetch(`${baseUrl}/songs/song-1`, { method: 'DELETE' });
      expect(res.status).toBe(204);
    });

    it('maps Postgres "cannot store this text" errors to 400 instead of 500', async () => {
      prisma.song.findUnique.mockRejectedValue(
        driverAdapterError('22021', 'invalid byte sequence for encoding "UTF8": 0x00')
      );
      const res = await fetch(`${baseUrl}/songs/%00`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { message: string }).message).toBe(UNSTORABLE_INPUT_MESSAGE);

      prisma.song.update.mockRejectedValue(
        driverAdapterError('22P05', 'unsupported Unicode escape sequence')
      );
      const patch = await fetch(`${baseUrl}/songs/song-1`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { speed: 1 } }),
      });
      expect(patch.status).toBe(400);
    });

    it('still answers 500 for other database errors', async () => {
      prisma.song.findUnique.mockRejectedValue(
        driverAdapterError('53100', 'could not extend file: No space left on device')
      );
      const res = await fetch(`${baseUrl}/songs/song-1`);
      expect(res.status).toBe(500);
    });
  });

  describe('attempts', () => {
    const attempt = {
      mode: 'free',
      trackIndex: 0,
      speed: 1,
      barStart: 0,
      barEnd: 7,
      durationMs: 30000,
      accuracyPct: 64.2,
      pitchAccuracyPct: 70,
      timingAccuracyPct: 55,
      totalNotes: 90,
    };

    function mockAttemptCreate(): void {
      prisma.song.findUnique.mockResolvedValue({ id: 'song-1' });
      prisma.songAttempt.create.mockImplementation(
        async ({
          data,
          select,
        }: {
          data: Record<string, unknown>;
          select: Record<string, boolean>;
        }) => Promise.resolve(selectedColumns(attemptRow({ ...data, id: 'created' }), select))
      );
    }

    it('accepts long loop-session reports above 10 MB (JSON body limit 25 MB)', async () => {
      mockAttemptCreate();
      // ~80 minutes of loop passes: 60k NoteResult-shaped entries, ~16 MB of JSON.
      const results = Array.from({ length: 60_000 }, (_, i) => ({
        eventId: i,
        verdict: 'hit',
        expectedMidi: 64,
        detectedMidi: 64,
        pitchCents: 3.2134567,
        timingMs: -12.3456789,
        expectedTimeMs: 1234.5678 + i,
        detectedTimeMs: 1222.3333 + i,
        barIndex: i % 64,
        string: 3,
        fret: 5,
        pass: Math.floor(i / 500),
        note: 'x'.repeat(60),
      }));
      const body = JSON.stringify({ ...attempt, report: { version: 1, results } });
      expect(body.length).toBeGreaterThan(10 * 1024 * 1024);
      expect(body.length).toBeLessThan(25 * 1024 * 1024);

      const res = await fetch(`${baseUrl}/songs/song-1/attempts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });

      expect(res.status).toBe(201);
      const saved = prisma.songAttempt.create.mock.calls[0][0].data as {
        report: { results: unknown[] };
      };
      expect(saved.report.results).toHaveLength(60_000);
      const json = (await res.json()) as Record<string, unknown>;
      expect(json).toMatchObject({ id: 'created', mode: 'free', barStart: 0, barEnd: 7 });
      // The multi-megabyte report is not echoed back.
      expect(json).not.toHaveProperty('report');
    });

    it('rejects bodies over 25 MB with 413', async () => {
      mockAttemptCreate();
      const res = await fetch(`${baseUrl}/songs/song-1/attempts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...attempt, report: { pad: 'x'.repeat(25 * 1024 * 1024 + 1) } }),
      });
      expect(res.status).toBe(413);
      expect(prisma.songAttempt.create).not.toHaveBeenCalled();
    });

    it('rejects an invalid attempt with 400', async () => {
      const res = await fetch(`${baseUrl}/songs/song-1/attempts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...attempt, speed: 3, report: {} }),
      });
      expect(res.status).toBe(400);
      expect(prisma.songAttempt.create).not.toHaveBeenCalled();
    });

    it('returns 404 for attempts of an unknown song', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      const res = await fetch(`${baseUrl}/songs/missing/attempts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...attempt, report: {} }),
      });
      expect(res.status).toBe(404);
    });

    it('GET /songs/:id/attempts parses limit and full', async () => {
      prisma.song.findUnique.mockResolvedValue({ id: 'song-1' });
      prisma.songAttempt.findMany.mockResolvedValue([attemptRow({ report: { version: 1 } })]);
      const res = await fetch(`${baseUrl}/songs/song-1/attempts?limit=3&full=true`);
      expect(res.status).toBe(200);
      expect(prisma.songAttempt.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 3, select: expect.objectContaining({ report: true }) })
      );
      const body = (await res.json()) as Array<Record<string, unknown>>;
      expect(body[0].report).toEqual({ version: 1 });
    });

    it('GET /songs/:id/attempts rejects an invalid limit', async () => {
      const res = await fetch(`${baseUrl}/songs/song-1/attempts?limit=0`);
      expect(res.status).toBe(400);
    });
  });

  it('GET /practice-stats returns the stats DTO', async () => {
    prisma.song.count.mockResolvedValue(2);
    prisma.songAttempt.count.mockResolvedValue(5);
    prisma.songAttempt.findMany.mockResolvedValue([{ accuracyPct: 50 }, { accuracyPct: 100 }]);
    const res = await fetch(`${baseUrl}/practice-stats`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      songCount: 2,
      attemptCount: 5,
      avgAccuracyPct: 75,
      attemptsLast7Days: 5,
    });
  });
});
