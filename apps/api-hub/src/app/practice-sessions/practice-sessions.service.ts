import { Injectable } from '@nestjs/common';
import { PrismaService } from '@riffstreak/db-main';

import { cleanDbText } from '../common/db-text';
import { isPrismaError, PRISMA_UNIQUE_VIOLATION } from '../common/prisma-errors';
import { CreatePracticeSessionDto } from './dto/create-practice-session.dto';
import {
  localDayStart,
  type PracticeSummaryDto,
  STREAK_LOOKBACK_DAYS,
  summarizePractice,
} from './practice-summary';

/** A PracticeSession row. */
export interface PracticeSessionRow {
  id: string;
  sessionId: string;
  durationSeconds: number;
  endedAt: Date;
  createdAt: Date;
}

export interface CreatePracticeSessionResult {
  session: PracticeSessionRow;
  /** false: a session with this sessionId was already stored (a client retry); it is returned unchanged. */
  created: boolean;
}

/** GET /practice-sessions/today. */
export interface DailyTotalDto {
  totalSeconds: number;
  /**
   * With `includeSessionIds`: the sessions counted in `totalSeconds`, so a client holding
   * unconfirmed sessions (an outbox) can tell which of them already reached the server and must
   * not be added again.
   */
  sessionIds?: string[];
}

@Injectable()
export class PracticeSessionsService {
  constructor(private prisma: PrismaService) {}

  /**
   * Idempotent by `sessionId` (unique): clients resend a session whose answer they never got, so a
   * duplicate returns the stored row instead of failing. The first write wins.
   */
  async create(dto: CreatePracticeSessionDto): Promise<CreatePracticeSessionResult> {
    const sessionId = cleanDbText(dto.sessionId);
    try {
      const session = await this.prisma.practiceSession.create({
        data: {
          sessionId,
          durationSeconds: dto.durationSeconds,
          endedAt: new Date(dto.endedAt),
        },
      });
      return { session, created: true };
    } catch (error) {
      if (!isPrismaError(error, PRISMA_UNIQUE_VIOLATION)) {
        throw error;
      }
      const existing = await this.prisma.practiceSession.findUnique({ where: { sessionId } });
      if (!existing) {
        // Deleted between the failed insert and the lookup: report the original conflict.
        throw error;
      }
      return { session: existing, created: false };
    }
  }

  /** Daily totals for the last `days` local days plus the current streak. */
  async getSummary(
    days: number,
    tzOffsetMinutes: number,
    now = new Date()
  ): Promise<PracticeSummaryDto> {
    const span = Math.max(days, STREAK_LOOKBACK_DAYS);
    const sessions = await this.prisma.practiceSession.findMany({
      select: { durationSeconds: true, endedAt: true },
      where: { endedAt: { gte: localDayStart(now, tzOffsetMinutes, span - 1) } },
    });
    return summarizePractice(sessions, now, days, tzOffsetMinutes);
  }

  /**
   * Sessions that ended today, in the client's local day (`Date.getTimezoneOffset()` minutes;
   * defaults to the server's own zone, which is the client's: api-hub runs on the same machine).
   * Uses `endedAt`, like the summary, so a session queued offline yesterday and sent today still
   * counts for yesterday. `includeSessionIds` also lists the counted sessions (same query, so the
   * list always matches the total).
   */
  async getDailyTotal(
    tzOffsetMinutes: number = new Date().getTimezoneOffset(),
    includeSessionIds = false,
    now = new Date()
  ): Promise<DailyTotalDto> {
    const where = { endedAt: { gte: localDayStart(now, tzOffsetMinutes, 0) } };
    if (!includeSessionIds) {
      const result = await this.prisma.practiceSession.aggregate({
        _sum: { durationSeconds: true },
        where,
      });
      return { totalSeconds: result._sum.durationSeconds || 0 };
    }
    const sessions = await this.prisma.practiceSession.findMany({
      select: { sessionId: true, durationSeconds: true },
      where,
    });
    return {
      totalSeconds: sessions.reduce((sum, s) => sum + Math.max(0, s.durationSeconds), 0),
      sessionIds: sessions.map((s) => s.sessionId),
    };
  }
}
