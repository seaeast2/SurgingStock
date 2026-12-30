import { Injectable } from '@nestjs/common';
import { demoFrame } from './demo.js';
import { measure, rank, type Frame } from './engine.js';
import { evaluate, required } from './minutes.js';
import { parseFilters } from './model.js';
import { LiveService } from './live.service.js';

@Injectable()
export class RankingsService {
  constructor(private readonly live: LiveService) {}
  private readonly started = Math.floor(Date.now() / 1000);
  private demo?: Frame;
  private second = -1;

  snapshot(query: Record<string, string>, focus: string | number = query.focus) {
    const now = Math.floor(Date.now() / 1000);
    const seq = now - this.started;
    const filters = parseFilters(query);
    const snapshotFor = (frame: Frame) => rank(frame, filters, seq, focus);
    if (query.source === 'replay' && query.show === '1') {
      const offset = Number(query.from);
      const elapsed = Number.isSafeInteger(offset) && offset > 0 ? Math.max(0, now - offset) : seq;
      const t = elapsed % 60;
      filters.mode =
        t < 20 ? 'price' : t < 30 ? 'volume' : t < 40 ? 'value' : t < 50 ? 'power' : 'multi';
      return snapshotFor(demoFrame(elapsed, true));
    }
    if (query.source === 'live') {
      const frame = this.live.frame(now, filters.mode === 'day');
      const snapshot = snapshotFor(frame);
      const mode = this.live.minuteMode;
      if ((mode === 'shadow' || mode === 'preview') && frame.status === 'ready' &&
          (filters.mode === 'surge' || filters.mode === 'composite')) {
        const calculation = evaluate(frame, filters, true);
        if (mode === 'preview') {
          const confirmed = new Set(snapshot.items.map(r => r.code));
          const tracks = new Map(frame.tracks.map(t => [t.code, t]));
          const items = calculation.items.filter(r => !confirmed.has(r.code) &&
            calculation.data.get(r.code)!.bars > 0 &&
            required(measure(tracks.get(r.code)!, frame.time, filters), filters) !== null)
            .slice(0, 3).map(r => ({ code: r.code, name: r.name, one: r.one! }));
          if (items.length) snapshot.preview = { end: Math.floor(frame.time / 60) * 60, items };
        }
      }
      const codes = snapshot.items.map((r) => r.code);
      const index = codes.indexOf(snapshot.chart?.code ?? '');
      if (index > 0) codes.unshift(...codes.splice(index, 1));
      void this.live.loadChart(codes, now);
      return snapshot;
    }
    if (!this.demo || this.second !== seq) {
      this.second = seq;
      this.demo = demoFrame(seq, false);
    }
    return snapshotFor({ ...this.demo, source: query.source === 'replay' ? 'replay' : 'demo' });
  }
}
