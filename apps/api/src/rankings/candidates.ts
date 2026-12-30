import { symbol, type Fields } from './ls-client.js';
import type { Market } from './model.js';

export const boards = ['t1441', 't1466', 't1463'] as const;
export type Source = (typeof boards)[number] | 't8407';
export type Pool = { time: number; rows: Fields[] };
type Candidate = { row: Fields; time: number; order: number; sources: Set<Source> };

export function setting(value: string | undefined, fallback: number, min: number, max: number) {
  const n = Number(value);
  return value?.trim() && Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

// One discovery ledger per trading day. A missed poll or an exit never rewrites the first time.
export class Candidates {
  readonly firstSeen = new Map<string, Partial<Record<Source, number>>>();
  readonly cooling = new Map<string, number>();
  private previous = new Map<string, Candidate>();

  clear() {
    this.firstSeen.clear();
    this.cooling.clear();
    this.previous.clear();
  }

  choose(
    pools: ReadonlyMap<Source, Pool>,
    master: ReadonlyMap<string, Market>,
    now: number,
    limit: number,
    grace: number,
  ) {
    const merged = new Map<string, Candidate>();
    const sources: Source[] = [...boards, 't8407'];
    for (const source of sources) {
      const pool = pools.get(source);
      if (!pool) continue;
      for (const [i, row] of pool.rows.entries()) {
        const code = symbol(row.shcode);
        if (!/^[0-9A-Z]{6}$/.test(code) || !master.has(code)) continue;
        const time = source === 't8407' ? Number(row.detectedAt ?? pool.time) : pool.time;
        const seen = this.firstSeen.get(code) ?? {};
        seen[source] ??= time;
        this.firstSeen.set(code, seen);
        const order = i * sources.length + sources.indexOf(source);
        const entry = merged.get(code);
        if (!entry) merged.set(code, { row, time, order, sources: new Set([source]) });
        else {
          entry.sources.add(source);
          entry.order = Math.min(entry.order, order);
          if (source !== 't8407' && time > entry.time) Object.assign(entry, { row, time });
        }
        this.cooling.delete(code);
      }
    }
    // Reserve at most 10% for temporary exits; never evict the entire active list.
    const retained = new Map<string, Candidate>();
    for (const [code, c] of this.previous) {
      if (!grace || merged.has(code) || !master.has(code)) continue;
      const until = this.cooling.get(code) ?? now + grace;
      if (now >= until) continue;
      retained.set(code, c);
      this.cooling.set(code, until);
    }
    const priority = ([code, c]: [string, Candidate]) =>
      c.order - 4 * (c.sources.size - 1) - (this.previous.has(code) ? 1 : 0);
    const active = [...merged].sort((a, b) => priority(a) - priority(b) || a[1].order - b[1].order);
    const reserve = Math.min(
      retained.size,
      Math.max(limit - active.length, Math.floor(limit / 10)),
    );
    const chosen = new Map(active.slice(0, limit - reserve));
    for (const [code, c] of retained) {
      if (chosen.size >= limit) break;
      chosen.set(code, c);
    }
    for (const code of this.cooling.keys()) if (!chosen.has(code)) this.cooling.delete(code);
    this.previous = chosen;
    return chosen;
  }
}
