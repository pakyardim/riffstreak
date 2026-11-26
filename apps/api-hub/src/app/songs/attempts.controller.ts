import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';

import { AttemptsService } from './attempts.service';
import { CreateAttemptDto } from './dto/create-attempt.dto';
import { ListAttemptsQueryDto } from './dto/list-attempts-query.dto';
import type { AttemptDto } from './songs.types';

@Controller('songs/:songId/attempts')
export class AttemptsController {
  constructor(private readonly attemptsService: AttemptsService) {}

  @Post()
  async create(
    @Param('songId') songId: string,
    @Body() dto: CreateAttemptDto
  ): Promise<AttemptDto> {
    return this.attemptsService.create(songId, dto);
  }

  @Get()
  async list(
    @Param('songId') songId: string,
    @Query() query: ListAttemptsQueryDto
  ): Promise<AttemptDto[]> {
    return this.attemptsService.list(songId, query);
  }

  /** GET /api/songs/:songId/attempts/:attemptId (with the full report). */
  @Get(':attemptId')
  async get(
    @Param('songId') songId: string,
    @Param('attemptId') attemptId: string
  ): Promise<AttemptDto> {
    return this.attemptsService.get(songId, attemptId);
  }
}
