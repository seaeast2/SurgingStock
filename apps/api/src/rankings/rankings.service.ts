import { Injectable } from '@nestjs/common';
import { demoFrame } from './demo.js';
import { rank, type Frame } from './engine.js';
import { parseFilters } from './model.js';

@Injectable()
export class RankingsService {
  private readonly started = Math.floor(Date.now() / 1000);
  private demo?: Frame;
  private second = -1;

  snapshot(query: Record<string, string>) {
    const now = Math.floor(Date.now() / 1000);
    const seq = now - this.started;
    const filters = parseFilters(query);
    if (query.source === 'live') {
      return rank({ source: 'live', status: 'unconfigured', time: now, asOf: null,
        cycle: 0, tracks: [] }, filters, seq);
    }
    if (!this.demo || this.second !== seq) {
      this.second = seq;
      this.demo = demoFrame(seq, false);
    }
    return rank({ ...this.demo, source: query.source === 'replay' ? 'replay' : 'demo' }, filters, seq);
  }
}
