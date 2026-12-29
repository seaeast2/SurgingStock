import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { RankingsService } from './rankings/rankings.service.js';

@Module({
  controllers: [AppController],
  providers: [RankingsService],
})
export class AppModule {}
