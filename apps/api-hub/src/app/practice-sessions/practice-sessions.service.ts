import { Injectable } from '@nestjs/common';
import { PrismaService } from '@riffstreak/db-main';

import { CreatePracticeSessionDto } from './dto/create-practice-session.dto';

@Injectable()
export class PracticeSessionsService {
  constructor(private prisma: PrismaService) {}

  async create(dto: CreatePracticeSessionDto) {
    return this.prisma.practiceSession.create({
      data: {
        sessionId: dto.sessionId,
        durationSeconds: dto.durationSeconds,
        endedAt: new Date(dto.endedAt),
      },
    });
  }

  async getDailyTotal(): Promise<{ totalSeconds: number }> {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const result = await this.prisma.practiceSession.aggregate({
      _sum: {
        durationSeconds: true,
      },
      where: {
        createdAt: {
          gte: startOfDay,
        },
      },
    });

    return { totalSeconds: result._sum.durationSeconds || 0 };
  }
}
