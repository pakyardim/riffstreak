import { Module } from '@nestjs/common';
import { DbMainModule } from '@riffstreak/db-main';

import { AppController } from './app.controller';
import { AppService } from './app.service';

@Module({
  imports: [DbMainModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
