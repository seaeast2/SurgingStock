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
      const offset = Number(query.from);
      const elapsed = Number.isSafeInteger(offset) && offset > 0 ? Math.max(0, now - offset) : seq;
      const t = elapsed % 60;
      filters.mode =
        t < 20 ? 'price' : t < 30 ? 'volume' : t < 40 ? 'value' : t < 50 ? 'power' : 'multi';
      return rank(demoFrame(elapsed, true), filters, seq);
    }
    if (query.source === 'live') {
      const snapshot = rank(this.live.frame(now, filters.mode === 'day'), filters, seq);
      void this.live.loadChart(
        snapshot.items.map((r) => r.code),
        now,
      );
      return snapshot;
    }
    if (!this.demo || this.second !== seq) {
      this.second = seq;
      this.demo = demoFrame(seq, false);
    }
    return rank(
      { ...this.demo, source: query.source === 'replay' ? 'replay' : 'demo' },
      filters,
      seq,
    );
  }
}
