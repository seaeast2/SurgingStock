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
    const filters = { mode: 'day', ...query };
    const interval = Number(query.rollInterval);
    const rolling = Number.isSafeInteger(interval) && interval >= 1;
    // Each viewer advances independently on the existing one-second stream.
    let index = 0;
    let elapsed = 0;
    return timer(0, 1000).pipe(
      map(() => {
        const data = this.service.snapshot(filters, rolling ? index : query.focus);
        if (rolling) {
          const size = data.items.length;
          if (index >= size) index = elapsed = 0;
          if (size && ++elapsed >= interval) {
            index = (index + 1) % size;
            elapsed = 0;
          }
        }
        return { data };
      }),
    );
  }
}
