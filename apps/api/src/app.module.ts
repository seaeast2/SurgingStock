import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { RankingsService } from './rankings/rankings.service.js';
import { LiveService } from './rankings/live.service.js';

@Module({
  controllers: [AppController],
  providers: [RankingsService, LiveService],
})
export class AppModule {}
