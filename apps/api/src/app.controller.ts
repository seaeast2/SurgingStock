import { Controller, Get, Header, Query, Sse } from '@nestjs/common';
import { map, timer } from 'rxjs';
import { RankingsService } from './rankings/rankings.service.js';

@Controller()
export class AppController {
  constructor(private readonly service: RankingsService) {}

  @Get('health')
  health() {
    return { status: 'ok' };
  }

  @Get('rankings')
  @Header('Cache-Control', 'no-store')
  rankings(@Query() query: Record<string, string>) {
    return this.service.snapshot({ mode: 'day', ...query });
  }

  @Sse('rankings/stream')
  stream(@Query() query: Record<string, string>) {
    return timer(0, 1000).pipe(
      map(() => ({ data: this.service.snapshot({ mode: 'day', ...query }) })),
    );
  }
}
