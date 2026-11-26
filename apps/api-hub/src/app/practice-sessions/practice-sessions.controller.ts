import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpStatus,
  Post,
  Query,
  Res,
} from '@nestjs/common';

import { CreatePracticeSessionDto } from './dto/create-practice-session.dto';
import {
  type DailyTotalDto,
  type PracticeSessionRow,
  PracticeSessionsService,
} from './practice-sessions.service';
import { MAX_SUMMARY_DAYS, type PracticeSummaryDto } from './practice-summary';

const MAX_TZ_OFFSET_MINUTES = 14 * 60;

/** `?tzOffsetMinutes=` (a `Date.getTimezoneOffset()` value); undefined when absent. */
function parseTzOffset(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const tz = Number(raw);
  if (!Number.isInteger(tz) || Math.abs(tz) > MAX_TZ_OFFSET_MINUTES) {
    throw new BadRequestException(
      `tzOffsetMinutes must be an integer between -${MAX_TZ_OFFSET_MINUTES} and ${MAX_TZ_OFFSET_MINUTES}`
    );
  }
  return tz;
}

@Controller('practice-sessions')
export class PracticeSessionsController {
  constructor(private readonly practiceSessionsService: PracticeSessionsService) {}

  /**
   * 201 with the new row, or 200 with the stored row when this `sessionId` was already saved
   * (a retry whose first answer was lost), so clients can resend safely.
   */
  @Post()
  async create(
    @Body() createPracticeSessionDto: CreatePracticeSessionDto,
    @Res({ passthrough: true }) res: { status(code: number): unknown }
  ): Promise<PracticeSessionRow> {
    const { session, created } =
      await this.practiceSessionsService.create(createPracticeSessionDto);
    if (!created) {
      res.status(HttpStatus.OK);
    }
    return session;
  }

  /** GET /api/practice-sessions/today?tzOffsetMinutes=-180&includeSessionIds=true */
  @Get('today')
  async getDailyTotal(
    @Query('tzOffsetMinutes') tzOffsetMinutes?: string,
    @Query('includeSessionIds') includeSessionIds?: string
  ): Promise<DailyTotalDto> {
    return this.practiceSessionsService.getDailyTotal(
      parseTzOffset(tzOffsetMinutes),
      includeSessionIds === 'true' || includeSessionIds === '1'
    );
  }

  /** GET /api/practice-sessions/summary?days=7&tzOffsetMinutes=-180 */
  @Get('summary')
  async getSummary(
    @Query('days') days?: string,
    @Query('tzOffsetMinutes') tzOffsetMinutes?: string
  ): Promise<PracticeSummaryDto> {
    const d = Number.parseInt(days ?? '7', 10);
    if (!Number.isFinite(d) || d < 1 || d > MAX_SUMMARY_DAYS) {
      throw new BadRequestException(`days must be between 1 and ${MAX_SUMMARY_DAYS}`);
    }
    return this.practiceSessionsService.getSummary(d, parseTzOffset(tzOffsetMinutes) ?? 0);
  }
}
