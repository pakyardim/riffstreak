import { Module } from '@nestjs/common';
import { DbMainModule } from '@riffstreak/db-main';

import { PracticeStatsController } from './practice-stats.controller';
import { PracticeStatsService } from './practice-stats.service';

@Module({
  imports: [DbMainModule],
  controllers: [PracticeStatsController],
  providers: [PracticeStatsService],
})
export class PracticeStatsModule {}
