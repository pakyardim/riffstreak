import { NotFoundException } from '@nestjs/common';

import {
  asPrismaService,
  attemptRow,
  createPrismaMock,
  prismaKnownError,
  type PrismaMock,
} from '../../testing/prisma.mock';
import { AttemptsService } from './attempts.service';
import type { CreateAttemptDto } from './dto/create-attempt.dto';
import { ATTEMPT_FULL_SELECT, ATTEMPT_SUMMARY_SELECT } from './song.mapper';

const REPORT = { version: 1, accuracyPct: 87.5, results: [{ eventId: 0, verdict: 'hit' }] };

function createDto(overrides: Partial<CreateAttemptDto> = {}): CreateAttemptDto {
  return {
    mode: 'realtime',
    trackIndex: 0,
    speed: 0.8,
    barStart: null,
    barEnd: null,
    durationMs: 61000.4,
    accuracyPct: 87.5,
    pitchAccuracyPct: 92,
    timingAccuracyPct: 80,
    totalNotes: 120,
    report: REPORT,
    ...overrides,
  };
}

describe('AttemptsService', () => {
  let prisma: PrismaMock;
  let service: AttemptsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    service = new AttemptsService(asPrismaService(prisma));
  });

  describe('create', () => {
    it('stores the attempt and returns it without echoing the report', async () => {
      prisma.song.findUnique.mockResolvedValue({ id: 'song-1' });
      prisma.songAttempt.create.mockResolvedValue(attemptRow({ barStart: 2, barEnd: 5 }));

      const dto = await service.create('song-1', createDto({ barStart: 2, barEnd: 5 }));

      expect(prisma.song.findUnique).toHaveBeenCalledWith({
        where: { id: 'song-1' },
        select: { id: true },
      });
      expect(prisma.songAttempt.create).toHaveBeenCalledWith({
        data: {
          songId: 'song-1',
          mode: 'realtime',
          trackIndex: 0,
          speed: 0.8,
          barStart: 2,
          barEnd: 5,
          durationMs: 61000,
          accuracyPct: 87.5,
          pitchAccuracyPct: 92,
          timingAccuracyPct: 80,
          totalNotes: 120,
          report: REPORT,
        },
        select: ATTEMPT_SUMMARY_SELECT,
      });
      expect(dto).toEqual({
        id: 'attempt-1',
        songId: 'song-1',
        mode: 'realtime',
        trackIndex: 0,
        speed: 0.8,
        barStart: 2,
        barEnd: 5,
        durationMs: 61000,
        accuracyPct: 87.5,
        pitchAccuracyPct: 92,
        timingAccuracyPct: 80,
        totalNotes: 120,
        createdAt: '2026-11-22T10:00:00.000Z',
      });
      expect(dto).not.toHaveProperty('report');
    });

    it('strips NUL / control characters from the report before storing it', async () => {
      prisma.song.findUnique.mockResolvedValue({ id: 'song-1' });
      prisma.songAttempt.create.mockResolvedValue(attemptRow());
      const report = {
        version: 1,
        title: 'Riff\u0000',
        results: [{ eventId: 0, verdict: 'hit', label: 'G\u0000', 'k\u0001': 1 }],
      };

      await service.create('song-1', createDto({ report }));

      expect(prisma.songAttempt.create.mock.calls[0][0].data.report).toEqual({
        version: 1,
        title: 'Riff',
        results: [{ eventId: 0, verdict: 'hit', label: 'G', k: 1 }],
      });
    });

    it('throws 404 when the song does not exist', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      await expect(service.create('missing', createDto())).rejects.toBeInstanceOf(
        NotFoundException
      );
      expect(prisma.songAttempt.create).not.toHaveBeenCalled();
    });

    it('throws 404 when the song is deleted concurrently (foreign key violation)', async () => {
      prisma.song.findUnique.mockResolvedValue({ id: 'song-1' });
      prisma.songAttempt.create.mockRejectedValue(prismaKnownError('P2003'));
      await expect(service.create('song-1', createDto())).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('list', () => {
    it('lists newest first without reports by default (limit 20)', async () => {
      prisma.song.findUnique.mockResolvedValue({ id: 'song-1' });
      prisma.songAttempt.findMany.mockResolvedValue([attemptRow({ id: 'a2' }), attemptRow()]);

      const attempts = await service.list('song-1', {});

      expect(prisma.songAttempt.findMany).toHaveBeenCalledWith({
        where: { songId: 'song-1' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 20,
        select: ATTEMPT_SUMMARY_SELECT,
      });
      expect(attempts.map((attempt) => attempt.id)).toEqual(['a2', 'attempt-1']);
      expect(attempts[0]).not.toHaveProperty('report');
      expect(attempts[0].createdAt).toBe('2026-11-22T10:00:00.000Z');
    });

    it('includes reports with full=true and honours the limit', async () => {
      prisma.song.findUnique.mockResolvedValue({ id: 'song-1' });
      prisma.songAttempt.findMany.mockResolvedValue([attemptRow({ report: REPORT })]);

      const attempts = await service.list('song-1', { limit: 5, full: true });

      expect(prisma.songAttempt.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 5, select: ATTEMPT_FULL_SELECT })
      );
      expect(attempts[0].report).toEqual(REPORT);
    });

    it('throws 404 when the song does not exist', async () => {
      prisma.song.findUnique.mockResolvedValue(null);
      await expect(service.list('missing', {})).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.songAttempt.findMany).not.toHaveBeenCalled();
    });
  });

  describe('get', () => {
    it('returns one attempt of the song with its report', async () => {
      prisma.songAttempt.findFirst.mockResolvedValue(attemptRow({ report: REPORT }));

      const attempt = await service.get('song-1', 'attempt-1');

      expect(prisma.songAttempt.findFirst).toHaveBeenCalledWith({
        where: { id: 'attempt-1', songId: 'song-1' },
        select: ATTEMPT_FULL_SELECT,
      });
      expect(attempt.report).toEqual(REPORT);
    });

    it('throws 404 for an unknown attempt or one of another song', async () => {
      prisma.songAttempt.findFirst.mockResolvedValue(null);
      await expect(service.get('song-1', 'nope')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
