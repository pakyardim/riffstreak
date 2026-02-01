import { Module } from '@nestjs/common';
import { DbMainModule } from '@riffstreak/db-main';

import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PracticeSessionsModule } from './practice-sessions/practice-sessions.module';

@Module({
  imports: [DbMainModule, PracticeSessionsModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
