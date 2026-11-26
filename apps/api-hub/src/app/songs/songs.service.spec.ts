import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@riffstreak/db-main';

import {
  asPrismaService,
  createPrismaMock,
  prismaKnownError,
  type PrismaMock,
  songRow,
  VALID_SUMMARY,
} from '../../testing/prisma.mock';
import type { UploadSongDto } from './dto/upload-song.dto';
import { SONG_META_SELECT } from './song.mapper';
import { sha256Hex, SongsService } from './songs.service';
import {
  MAX_SONG_TEXT_LENGTH,
  MIN_SCORED_ATTEMPT_NOTES,
  type UploadedSongFile,
} from './songs.types';

function uploadedFile(bytes: number[], originalname = 'probe.gp'): UploadedSongFile {
  const buffer = Buffer.from(bytes);
  return { originalname, mimetype: 'application/octet-stream', size: buffer.length, buffer };
}

function uploadDto(overrides: Partial<UploadSongDto> = {}): UploadSongDto {
  return { summary: JSON.stringify(VALID_SUMMARY), ...overrides };
}

describe('SongsService', () => {
  let prisma: PrismaMock;
  let service: SongsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    service = new SongsService(asPrismaService(prisma));
  });

  describe('create', () => {
    it('stores a new song with sha256 hash, bytes and summary, without returning bytes', async () => {
      const file = uploadedFile([1, 2, 3, 4]);
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow({ ...data, id: 'new-song' }))
      );

      const dto = await service.create(file, uploadDto());

      const expectedHash = sha256Hex(file.buffer);
      expect(prisma.song.findUnique).toHaveBeenCalledWith({
        where: { fileHash: expectedHash },
        select: SONG_META_SELECT,
      });
      const createArgs = prisma.song.create.mock.calls[0][0];
      expect(createArgs.select).toBe(SONG_META_SELECT);
      expect(createArgs.data).toMatchObject({
        title: 'Probe Song',
        artist: 'The Testers',
        format: 'guitar-pro',
        fileName: 'probe.gp',
        fileHash: expectedHash,
        fileSize: 4,
        summary: VALID_SUMMARY,
      });
      expect(Array.from(createArgs.data.fileData as Uint8Array)).toEqual([1, 2, 3, 4]);
      expect(dto).toEqual({
        id: 'new-song',
        title: 'Probe Song',
        artist: 'The Testers',
        format: 'guitar-pro',
        fileName: 'probe.gp',
        fileSize: 4,
        summary: VALID_SUMMARY,
        settings: null,
        createdAt: '2026-11-20T10:00:00.000Z',
        updatedAt: '2026-11-21T10:00:00.000Z',
      });
      expect(dto).not.toHaveProperty('fileData');
      expect(dto).not.toHaveProperty('fileHash');
    });

    it('returns the existing song when the same bytes were uploaded before (dedupe)', async () => {
      prisma.song.findUnique.mockResolvedValue(songRow({ id: 'existing', title: 'Old title' }));

      const dto = await service.create(uploadedFile([9, 9, 9]), uploadDto({ title: 'New title' }));

      expect(dto.id).toBe('existing');
      expect(dto.title).toBe('Old title');
      expect(prisma.song.create).not.toHaveBeenCalled();
    });

    it('returns the winning row when a concurrent upload hits the unique constraint', async () => {
      prisma.song.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(songRow({ id: 'winner' }));
      prisma.song.create.mockRejectedValue(prismaKnownError('P2002'));

      const dto = await service.create(uploadedFile([5, 6]), uploadDto());

      expect(dto.id).toBe('winner');
      expect(prisma.song.findUnique).toHaveBeenCalledTimes(2);
    });

    it('rethrows unexpected database errors', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      const failure = new Error('connection lost');
      prisma.song.create.mockRejectedValue(failure);

      await expect(service.create(uploadedFile([1]), uploadDto())).rejects.toBe(failure);
    });

    it('prefers explicit title/artist fields over the summary', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow(data))
      );

      await service.create(uploadedFile([1]), uploadDto({ title: '  My Title ', artist: ' Me ' }));

      expect(prisma.song.create.mock.calls[0][0].data).toMatchObject({
        title: 'My Title',
        artist: 'Me',
      });
    });

    it('falls back to the file name stem for the title and null for the artist', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow(data))
      );
      const summary = JSON.stringify({ ...VALID_SUMMARY, title: '   ', artist: '' });
      // Browsers send UTF-8 bytes which multer decodes as latin1.
      const latin1Name = Buffer.from('Şarkı Çalış.mid', 'utf8').toString('latin1');

      await service.create(uploadedFile([1, 2], latin1Name), { summary });

      expect(prisma.song.create.mock.calls[0][0].data).toMatchObject({
        title: 'Şarkı Çalış',
        artist: null,
        fileName: 'Şarkı Çalış.mid',
      });
    });

    it('strips NUL / control characters from file metadata before storing (Postgres rejects them)', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow(data))
      );
      // MIDI header / track names as some sequencers write them: NUL padded.
      const summary = {
        ...VALID_SUMMARY,
        title: 'My Song\u0000',
        artist: '\u0000Band\u0001',
        tracks: [{ ...VALID_SUMMARY.tracks[0], name: 'Guitar\u0000\u0000' }],
        extra: { 'note\u0000': ['a\u0007b'] },
      };

      await service.create(uploadedFile([1, 2, 3], 'nul\u0000.mid'), {
        summary: JSON.stringify(summary),
        title: 'My Song\u0000',
      });

      const data = prisma.song.create.mock.calls[0][0].data;
      expect(data).toMatchObject({ title: 'My Song', artist: 'Band', fileName: 'nul.mid' });
      expect(data.summary).toMatchObject({
        title: 'My Song',
        artist: 'Band',
        tracks: [{ name: 'Guitar' }],
        extra: { note: ['ab'] },
      });
      expect(JSON.stringify(data)).not.toMatch(/\\u00(0[0-8bcef]|1[0-9a-f])/);
    });

    it('falls back when the explicit title is only control characters', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow(data))
      );

      await service.create(uploadedFile([1]), uploadDto({ title: '\u0000 \u0000' }));

      expect(prisma.song.create.mock.calls[0][0].data.title).toBe('Probe Song');
    });

    it('truncates an overlong title / artist instead of rejecting it', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      prisma.song.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(songRow(data))
      );

      await service.create(
        uploadedFile([1]),
        uploadDto({ title: 't'.repeat(500), artist: 'a'.repeat(301) })
      );

      const data = prisma.song.create.mock.calls[0][0].data;
      expect(data.title).toBe('t'.repeat(MAX_SONG_TEXT_LENGTH));
      expect(data.artist).toBe('a'.repeat(MAX_SONG_TEXT_LENGTH));
    });

    it('rejects an empty file', async () => {
      await expect(service.create(uploadedFile([]), uploadDto())).rejects.toBeInstanceOf(
        BadRequestException
      );
      expect(prisma.song.findUnique).not.toHaveBeenCalled();
    });

    it.each([
      ['not json', 'summary must be a valid JSON string'],
      ['[1,2]', 'summary must be a JSON object'],
      [JSON.stringify({ ...VALID_SUMMARY, title: 3 }), 'summary.title must be a string'],
      [JSON.stringify({ ...VALID_SUMMARY, format: 'mp3' }), 'summary.format must be one of'],
      [JSON.stringify({ ...VALID_SUMMARY, tracks: 'x' }), 'summary.tracks must be an array'],
      [JSON.stringify({ ...VALID_SUMMARY, tracks: [1] }), 'summary.tracks must be an array'],
    ])('rejects an invalid summary %s', async (summary, message) => {
      const promise = service.create(uploadedFile([1]), { summary });
      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrow(message);
      expect(prisma.song.create).not.toHaveBeenCalled();
    });
  });

  describe('list', () => {
    it('maps attempt aggregates onto songs without loading file bytes', async () => {
      prisma.song.findMany.mockResolvedValue([
        songRow({ id: 'a', createdAt: new Date('2026-11-25T00:00:00.000Z') }),
        songRow({ id: 'b', settings: { speed: 0.7, loopBars: [2, 4] } }),
      ]);
      const lastA = new Date('2026-11-24T08:00:00.000Z');
      prisma.songAttempt.groupBy
        .mockResolvedValueOnce([{ songId: 'a', _count: { _all: 3 }, _max: { createdAt: lastA } }])
        .mockResolvedValueOnce([{ songId: 'a', _max: { accuracyPct: 95.5, createdAt: lastA } }]);
      prisma.songAttempt.findMany.mockResolvedValue([{ songId: 'a', accuracyPct: 71.25 }]);

      const items = await service.list();

      const findManyArgs = prisma.song.findMany.mock.calls[0][0];
      expect(findManyArgs.select).toBe(SONG_META_SELECT);
      expect(findManyArgs.select).not.toHaveProperty('fileData');
      expect(findManyArgs.orderBy).toEqual({ createdAt: 'desc' });
      expect(prisma.songAttempt.groupBy).toHaveBeenNthCalledWith(1, {
        by: ['songId'],
        _count: { _all: true },
        _max: { createdAt: true },
      });
      expect(prisma.songAttempt.groupBy).toHaveBeenNthCalledWith(2, {
        by: ['songId'],
        where: { totalNotes: { gte: MIN_SCORED_ATTEMPT_NOTES } },
        _max: { accuracyPct: true, createdAt: true },
      });
      expect(prisma.songAttempt.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            totalNotes: { gte: MIN_SCORED_ATTEMPT_NOTES },
            OR: [{ songId: 'a', createdAt: lastA }],
          },
        })
      );

      expect(items.map((item) => item.id)).toEqual(['a', 'b']);
      expect(items[0]).toMatchObject({
        attemptCount: 3,
        bestAccuracyPct: 95.5,
        lastAccuracyPct: 71.25,
        lastPracticedAt: '2026-11-24T08:00:00.000Z',
        createdAt: '2026-11-25T00:00:00.000Z',
      });
      expect(items[1]).toMatchObject({
        attemptCount: 0,
        bestAccuracyPct: null,
        lastAccuracyPct: null,
        lastPracticedAt: null,
        settings: { speed: 0.7, loopBars: [2, 4] },
      });
      for (const item of items) {
        expect(item).not.toHaveProperty('fileData');
      }
    });

    it('ignores attempts with too few notes for best / last accuracy but still counts them', async () => {
      // Song "a": a full play-through at 40%, then a take stopped after one correct note (100%).
      // Song "b": only trivial takes.
      const fullRun = new Date('2026-11-24T08:00:00.000Z');
      const trivialRun = new Date('2026-11-24T09:00:00.000Z');
      prisma.song.findMany.mockResolvedValue([songRow({ id: 'a' }), songRow({ id: 'b' })]);
      prisma.songAttempt.groupBy
        .mockResolvedValueOnce([
          { songId: 'a', _count: { _all: 2 }, _max: { createdAt: trivialRun } },
          { songId: 'b', _count: { _all: 4 }, _max: { createdAt: trivialRun } },
        ])
        .mockResolvedValueOnce([{ songId: 'a', _max: { accuracyPct: 40, createdAt: fullRun } }]);
      prisma.songAttempt.findMany.mockResolvedValue([{ songId: 'a', accuracyPct: 40 }]);

      const [a, b] = await service.list();

      expect(MIN_SCORED_ATTEMPT_NOTES).toBe(8);
      expect(a).toMatchObject({
        attemptCount: 2,
        bestAccuracyPct: 40,
        lastAccuracyPct: 40,
        lastPracticedAt: trivialRun.toISOString(),
      });
      expect(b).toMatchObject({
        attemptCount: 4,
        bestAccuracyPct: null,
        lastAccuracyPct: null,
        lastPracticedAt: trivialRun.toISOString(),
      });
      expect(prisma.songAttempt.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { totalNotes: { gte: 8 }, OR: [{ songId: 'a', createdAt: fullRun }] },
        })
      );
    });

    it('keeps the newest attempt when two share the latest timestamp', async () => {
      const at = new Date('2026-11-24T08:00:00.000Z');
      prisma.song.findMany.mockResolvedValue([songRow({ id: 'a' })]);
      prisma.songAttempt.groupBy
        .mockResolvedValueOnce([{ songId: 'a', _count: { _all: 2 }, _max: { createdAt: at } }])
        .mockResolvedValueOnce([{ songId: 'a', _max: { accuracyPct: 90, createdAt: at } }]);
      prisma.songAttempt.findMany.mockResolvedValue([
        { songId: 'a', accuracyPct: 60 },
        { songId: 'a', accuracyPct: 90 },
      ]);

      const [item] = await service.list();

      expect(item.lastAccuracyPct).toBe(60);
    });

    it('skips the latest-attempt query when there are no attempts', async () => {
      prisma.song.findMany.mockResolvedValue([songRow()]);
      prisma.songAttempt.groupBy.mockResolvedValue([]);

      const items = await service.list();

      expect(prisma.songAttempt.findMany).not.toHaveBeenCalled();
      expect(items[0].attemptCount).toBe(0);
    });
  });

  describe('findOne / getFile', () => {
    it('returns the song DTO', async () => {
      prisma.song.findUnique.mockResolvedValue(songRow());
      await expect(service.findOne('song-1')).resolves.toMatchObject({ id: 'song-1' });
      expect(prisma.song.findUnique).toHaveBeenCalledWith({
        where: { id: 'song-1' },
        select: SONG_META_SELECT,
      });
    });

    it('throws 404 for an unknown song', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      await expect(service.findOne('nope')).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.getFile('nope')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('returns the file bytes and name', async () => {
      const data = new Uint8Array([7, 8, 9]);
      prisma.song.findUnique.mockResolvedValue({ fileName: 'x.gp5', fileData: data });
      await expect(service.getFile('song-1')).resolves.toEqual({ fileName: 'x.gp5', data });
      expect(prisma.song.findUnique).toHaveBeenCalledWith({
        where: { id: 'song-1' },
        select: { fileName: true, fileData: true },
      });
    });
  });

  describe('update', () => {
    it('updates title, clears a blank artist and replaces settings', async () => {
      prisma.song.update.mockResolvedValue(songRow({ title: 'Renamed', artist: null }));

      const dto = await service.update('song-1', {
        title: ' Renamed ',
        artist: '  ',
        settings: { speed: 0.9, mode: 'free' },
      });

      expect(prisma.song.update).toHaveBeenCalledWith({
        where: { id: 'song-1' },
        data: { title: 'Renamed', artist: null, settings: { speed: 0.9, mode: 'free' } },
        select: SONG_META_SELECT,
      });
      expect(dto.title).toBe('Renamed');
    });

    it('strips characters Postgres cannot store from title, artist and settings', async () => {
      prisma.song.update.mockResolvedValue(songRow());

      await service.update('song-1', {
        title: 'Re\u0000named ',
        artist: '\u0000',
        settings: { speed: 0.9, mode: 'free', backing: 'full\u0000' as 'full' },
      });

      expect(prisma.song.update.mock.calls[0][0].data).toEqual({
        title: 'Renamed',
        artist: null,
        settings: { speed: 0.9, mode: 'free', backing: 'full' },
      });
    });

    it('rejects a title that is empty once cleaned', async () => {
      await expect(service.update('song-1', { title: '\u0000\u0000' })).rejects.toBeInstanceOf(
        BadRequestException
      );
      expect(prisma.song.update).not.toHaveBeenCalled();
    });

    it('clears settings with DbNull when settings is null', async () => {
      prisma.song.update.mockResolvedValue(songRow());
      await service.update('song-1', { settings: null });
      expect(prisma.song.update.mock.calls[0][0].data).toEqual({ settings: Prisma.DbNull });
    });

    it('returns the current song for an empty patch', async () => {
      prisma.song.findUnique.mockResolvedValue(songRow());
      await expect(service.update('song-1', {})).resolves.toMatchObject({ id: 'song-1' });
      expect(prisma.song.update).not.toHaveBeenCalled();
    });

    it('maps a missing record to 404', async () => {
      prisma.song.update.mockRejectedValue(prismaKnownError('P2025'));
      await expect(service.update('nope', { title: 'x' })).rejects.toBeInstanceOf(
        NotFoundException
      );
    });
  });

  describe('remove', () => {
    it('deletes the song', async () => {
      prisma.song.delete.mockResolvedValue({ id: 'song-1' });
      await expect(service.remove('song-1')).resolves.toBeUndefined();
      expect(prisma.song.delete).toHaveBeenCalledWith({
        where: { id: 'song-1' },
        select: { id: true },
      });
    });

    it('maps a missing record to 404', async () => {
      prisma.song.delete.mockRejectedValue(prismaKnownError('P2025'));
      await expect(service.remove('nope')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
