import { asPrismaService, createPrismaMock, type PrismaMock } from '../../testing/prisma.mock';
import { MIN_SCORED_ATTEMPT_NOTES } from '../songs/songs.types';
import { PracticeStatsService, RECENT_ATTEMPTS_FOR_AVERAGE } from './practice-stats.service';

describe('PracticeStatsService', () => {
  let prisma: PrismaMock;
  let service: PracticeStatsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    service = new PracticeStatsService(asPrismaService(prisma));
  });

  it('aggregates counts, the recent average and the last 7 days', async () => {
    prisma.song.count.mockResolvedValue(4);
    prisma.songAttempt.count.mockResolvedValueOnce(57).mockResolvedValueOnce(9);
    prisma.songAttempt.findMany.mockResolvedValue([
      { accuracyPct: 90 },
      { accuracyPct: 80 },
      { accuracyPct: 40 },
    ]);
    const now = new Date('2026-11-26T12:00:00.000Z');

    const stats = await service.getStats(now);

    expect(stats).toEqual({
      songCount: 4,
      attemptCount: 57,
      avgAccuracyPct: 70,
      attemptsLast7Days: 9,
    });
    expect(prisma.songAttempt.findMany).toHaveBeenCalledWith({
      where: { totalNotes: { gte: MIN_SCORED_ATTEMPT_NOTES } },
      select: { accuracyPct: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: RECENT_ATTEMPTS_FOR_AVERAGE,
    });
    expect(prisma.songAttempt.count).toHaveBeenNthCalledWith(2, {
      where: { createdAt: { gte: new Date('2026-11-19T12:00:00.000Z') } },
    });
    expect(RECENT_ATTEMPTS_FOR_AVERAGE).toBe(30);
  });

  it('averages only scored attempts but counts every attempt', async () => {
    prisma.song.count.mockResolvedValue(1);
    // 3 attempts in total, one of them a 1-note take at 100% that the query leaves out.
    prisma.songAttempt.count.mockResolvedValueOnce(3).mockResolvedValueOnce(3);
    prisma.songAttempt.findMany.mockImplementation(
      async (args: { where?: { totalNotes?: { gte: number } } }) => {
        const rows = [
          { accuracyPct: 100, totalNotes: 1 },
          { accuracyPct: 40, totalNotes: 120 },
          { accuracyPct: 60, totalNotes: 8 },
        ];
        const min = args.where?.totalNotes?.gte ?? 0;
        return Promise.resolve(
          rows.filter((row) => row.totalNotes >= min).map(({ accuracyPct }) => ({ accuracyPct }))
        );
      }
    );

    const stats = await service.getStats();

    expect(stats).toMatchObject({ attemptCount: 3, avgAccuracyPct: 50, attemptsLast7Days: 3 });
    expect(prisma.songAttempt.count).toHaveBeenNthCalledWith(1);
  });

  it('returns a null average when there are no attempts', async () => {
    prisma.song.count.mockResolvedValue(0);
    prisma.songAttempt.count.mockResolvedValue(0);
    prisma.songAttempt.findMany.mockResolvedValue([]);

    await expect(service.getStats()).resolves.toEqual({
      songCount: 0,
      attemptCount: 0,
      avgAccuracyPct: null,
      attemptsLast7Days: 0,
    });
  });
});
