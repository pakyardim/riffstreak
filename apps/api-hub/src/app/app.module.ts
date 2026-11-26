import { Module } from '@nestjs/common';
import { DbMainModule } from '@riffstreak/db-main';

import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PracticeSessionsModule } from './practice-sessions/practice-sessions.module';
import { PracticeStatsModule } from './practice-stats/practice-stats.module';
import { SongsModule } from './songs/songs.module';

@Module({
  imports: [DbMainModule, PracticeSessionsModule, SongsModule, PracticeStatsModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
