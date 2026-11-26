import { Controller, Get } from '@nestjs/common';

import { type PracticeStatsDto, PracticeStatsService } from './practice-stats.service';

@Controller('practice-stats')
export class PracticeStatsController {
  constructor(private readonly practiceStatsService: PracticeStatsService) {}

  @Get()
  async getStats(): Promise<PracticeStatsDto> {
    return this.practiceStatsService.getStats();
  }
}
