import { Module } from '@nestjs/common';
import { DbMainModule } from '@riffstreak/db-main';

import { AttemptsController } from './attempts.controller';
import { AttemptsService } from './attempts.service';
import { SongsController } from './songs.controller';
import { SongsService } from './songs.service';

@Module({
  imports: [DbMainModule],
  controllers: [SongsController, AttemptsController],
  providers: [SongsService, AttemptsService],
})
export class SongsModule {}
