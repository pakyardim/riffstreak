import { Injectable, NotFoundException } from '@nestjs/common';
import { type Prisma, PrismaService } from '@riffstreak/db-main';

import { cleanDbJson } from '../common/db-text';
import { isPrismaError, PRISMA_FOREIGN_KEY_VIOLATION } from '../common/prisma-errors';
import type { CreateAttemptDto } from './dto/create-attempt.dto';
import { DEFAULT_ATTEMPT_LIMIT, type ListAttemptsQueryDto } from './dto/list-attempts-query.dto';
import { ATTEMPT_FULL_SELECT, ATTEMPT_SUMMARY_SELECT, toAttemptDto } from './song.mapper';
import { songNotFound } from './song-not-found';
import type { AttemptDto } from './songs.types';

@Injectable()
export class AttemptsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records a finished practice run. Returns the attempt without its report: the client already
   * has it, and echoing a multi-megabyte loop-session report would double the transfer.
   */
  async create(songId: string, dto: CreateAttemptDto): Promise<AttemptDto> {
    await this.assertSongExists(songId);
    const hasRange = dto.barStart != null && dto.barEnd != null;
    try {
      const attempt = await this.prisma.songAttempt.create({
        data: {
          songId,
          mode: dto.mode,
          trackIndex: dto.trackIndex,
          speed: dto.speed,
          barStart: hasRange ? dto.barStart : null,
          barEnd: hasRange ? dto.barEnd : null,
          durationMs: Math.round(dto.durationMs),
          accuracyPct: dto.accuracyPct,
          pitchAccuracyPct: dto.pitchAccuracyPct,
          timingAccuracyPct: dto.timingAccuracyPct,
          totalNotes: dto.totalNotes,
          report: cleanDbJson(dto.report) as Prisma.InputJsonObject,
        },
        select: ATTEMPT_SUMMARY_SELECT,
      });
      return toAttemptDto(attempt);
    } catch (error) {
      // The song was deleted between the existence check and the insert.
      if (isPrismaError(error, PRISMA_FOREIGN_KEY_VIOLATION)) {
        throw songNotFound(songId);
      }
      throw error;
    }
  }

  /** Attempts of a song, newest first. Reports are only loaded with `full`. */
  async list(songId: string, query: ListAttemptsQueryDto): Promise<AttemptDto[]> {
    await this.assertSongExists(songId);
    const take = query.limit ?? DEFAULT_ATTEMPT_LIMIT;
    const where = { songId };
    const orderBy: Prisma.SongAttemptOrderByWithRelationInput[] = [
      { createdAt: 'desc' },
      { id: 'desc' },
    ];
    const rows = query.full
      ? await this.prisma.songAttempt.findMany({
          where,
          orderBy,
          take,
          select: ATTEMPT_FULL_SELECT,
        })
      : await this.prisma.songAttempt.findMany({
          where,
          orderBy,
          take,
          select: ATTEMPT_SUMMARY_SELECT,
        });
    return rows.map((row) => toAttemptDto(row));
  }

  /** One attempt of a song, with its full report (history: reopen an old session report). */
  async get(songId: string, attemptId: string): Promise<AttemptDto> {
    const row = await this.prisma.songAttempt.findFirst({
      where: { id: attemptId, songId },
      select: ATTEMPT_FULL_SELECT,
    });
    if (!row) {
      throw new NotFoundException(`Attempt ${attemptId} not found`);
    }
    return toAttemptDto(row);
  }

  private async assertSongExists(songId: string): Promise<void> {
    const song = await this.prisma.song.findUnique({ where: { id: songId }, select: { id: true } });
    if (!song) {
      throw songNotFound(songId);
    }
  }
}
