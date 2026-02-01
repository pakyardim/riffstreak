import { Module } from '@nestjs/common';
import { DbMainModule } from '@riffstreak/db-main';

import { PracticeSessionsController } from './practice-sessions.controller';
import { PracticeSessionsService } from './practice-sessions.service';

@Module({
  imports: [DbMainModule],
  controllers: [PracticeSessionsController],
  providers: [PracticeSessionsService],
})
export class PracticeSessionsModule {}
