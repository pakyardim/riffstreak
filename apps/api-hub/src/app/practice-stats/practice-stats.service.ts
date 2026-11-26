import { Injectable } from '@nestjs/common';
import { PrismaService } from '@riffstreak/db-main';

import { SCORED_ATTEMPT_WHERE } from '../songs/song.mapper';

/** Mirror of `PracticeStatsDto` in apps/desktop/src/app/api/songs-api.ts. */
export interface PracticeStatsDto {
  songCount: number;
  /** All attempts, however short. */
  attemptCount: number;
  /**
   * Mean accuracy of the most recent scored attempts (>= MIN_SCORED_ATTEMPT_NOTES notes), null
   * when there are none.
   */
  avgAccuracyPct: number | null;
  attemptsLast7Days: number;
}

/** How many of the most recent scored attempts `avgAccuracyPct` averages. */
export const RECENT_ATTEMPTS_FOR_AVERAGE = 30;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class PracticeStatsService {
  constructor(private readonly prisma: PrismaService) {}

  async getStats(now: Date = new Date()): Promise<PracticeStatsDto> {
    const since = new Date(now.getTime() - SEVEN_DAYS_MS);
    const [songCount, attemptCount, recent, attemptsLast7Days] = await Promise.all([
      this.prisma.song.count(),
      this.prisma.songAttempt.count(),
      this.prisma.songAttempt.findMany({
        where: SCORED_ATTEMPT_WHERE,
        select: { accuracyPct: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: RECENT_ATTEMPTS_FOR_AVERAGE,
      }),
      this.prisma.songAttempt.count({ where: { createdAt: { gte: since } } }),
    ]);
    const avgAccuracyPct =
      recent.length > 0
        ? recent.reduce((sum, attempt) => sum + attempt.accuracyPct, 0) / recent.length
        : null;
    return { songCount, attemptCount, avgAccuracyPct, attemptsLast7Days };
  }
}
