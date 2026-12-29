import { Injectable } from '@nestjs/common';
import { demoFrame } from './demo.js';
import { rank, type Frame } from './engine.js';
import { parseFilters } from './model.js';
import { LiveService } from './live.service.js';

@Injectable()
export class RankingsService {
  constructor(private readonly live: LiveService) {}
  private readonly started = Math.floor(Date.now() / 1000);
  private demo?: Frame;
  private second = -1;

  snapshot(query: Record<string, string>) {
    const now = Math.floor(Date.now() / 1000);
    const seq = now - this.started;
    const filters = parseFilters(query);
    if (query.source === 'replay' && query.show === '1') {
      const t = seq % 60;
      filters.mode = t < 20 ? 'price' : t < 30 ? 'volume' : t < 40 ? 'value' : t < 50 ? 'power' : 'multi';
    }
    if (query.source === 'live') {
      return rank(this.live.frame(now), filters, seq);
    }
    if (!this.demo || this.second !== seq) {
      this.second = seq;
      this.demo = demoFrame(seq, false);
    }
    return rank({ ...this.demo, source: query.source === 'replay' ? 'replay' : 'demo' }, filters, seq);
  }
}
