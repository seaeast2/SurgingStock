import { at, describe, kstDay, measure, selectRows, type Frame, type Track } from './engine.js';
import { numberField, type Fields } from './ls-client.js';
import { exchangeTime, type Schedule } from './session.js';
import type { Filters, Row } from './model.js';

export interface Bar {
  end: number;
  received: number;
  close: number;
  shares: number;
  won: number | null;
}

export function sessionStart(schedule: Schedule | undefined, now: number) {
  if (!schedule) return;
  const { regular, closingStart, extended } = schedule;
  if (now >= regular.start && now < closingStart) return regular.start;
  // Overlapping extended sessions must not share a six-minute window across an opening.
  return extended.filter(w => now >= w.start && now < w.end)
    .reduce<number | undefined>((start, w) => Math.max(start ?? 0, w.start), undefined);
}

// U, one-minute bars. A response spanning a minute boundary may contain a partial last bar.
export function completedBars(rows: Fields[], requested: number, received: number) {
  if (kstDay(requested) !== kstDay(received) || received < requested) return [];
  const date = new Date(kstDay(requested) * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
  const result = new Map<number, Bar | null>();
  for (const row of rows) {
    if (String(row.date) !== date) continue;
    const end = exchangeTime(String(row.time).slice(0, 6), requested);
    if (!end || end % 60 || end >= requested || end < requested - 1080) continue;
    const close = numberField(row.close), shares = numberField(row.jdiff_vol);
    if (!close || close <= 0 || shares === null || shares < 0 || !Number.isSafeInteger(shares)) continue;
    const raw = numberField(row.value), low = numberField(row.low), high = numberField(row.high);
    // Validate the million-won unit against the full price range, allowing one reporting unit.
    const value = raw === null ? null : raw * 1_000_000;
    const won = value !== null && value >= 0 && low && high && low > 0 && low <= close &&
      close <= high && value + 1_000_000 >= low * shares && value - 1_000_000 <= high * shares
      ? value : null;
    const old = result.get(end);
    if (old === null || (old && (old.close !== close || old.shares !== shares || old.won !== won)))
      result.set(end, null);
    else result.set(end, { end, received, close, shares, won });
  }
  return [...result.values()].filter((bar): bar is Bar => bar !== null).sort((a, b) => a.end - b.end);
}

export function required(row: Row | null, f: Filters) {
  if (!row) return 'trade';
  if (f.rising && row.gain === null) return 'period';
  if (row.one === null || (f.mode === 'surge' && row.five === null)) return 'price';
  if (row.volume === null) return 'volume';
  if ((f.minTurnover > 0 && row.won === null) || (f.mode === 'composite' && row.value === null))
    return 'value';
  if (f.mode === 'composite' && row.power === null) return 'power';
  return null;
}

type Point = { close: number; shares: number; won: number | null };
type Evaluation = {
  row: Row | null;
  reason: string | null;
  bars: number;
  sources: string[];
};

function boundary(track: Track, time: number) {
  return at(track.ticks, time);
}

// Only use actual cumulative differences over a full minute. No interpolation.
export function tradeMinute(track: Track, end: number): Point | undefined {
  const start = boundary(track, end - 60), last = boundary(track, end);
  if (!start || !last || last.volume == null || start.volume == null ||
      last.volume < start.volume || kstDay(last.time) !== kstDay(start.time)) return;
  const won = last.value !== null && start.value !== null && last.value >= start.value
    ? last.value - start.value : null;
  return { close: last.price, shares: last.volume - start.volume, won };
}

export function minuteObservation(track: Track, frame: Frame, f: Filters): Evaluation {
  const now = frame.time;
  const end = Math.floor(now / 60) * 60;
  const missing = (reason: string): Evaluation => ({ row: null, reason, bars: 0, sources: [] });
  if (frame.status !== 'ready' || frame.asOfKind === 'quote') return missing('session');
  const last = at(track.ticks, now);
  if (!last || now - last.time > 60) return missing('trade');
  const start = Math.max(frame.sessionStart ?? Infinity, track.interruptedAt ?? 0);
  if (end - 360 < start || kstDay(end - 360) !== kstDay(now) || last.time < start)
    return missing('session');
  const history = (track.minutes ?? []).filter(b => b.received <= now && b.end <= end && b.end > start);
  const points: Point[] = [];
  const sources: string[] = [];
  for (let i = 0; i < 6; i++) {
    const time = end - i * 60;
    const bar = history.find(b => b.end === time);
    const point = bar ?? tradeMinute(track, time);
    if (!point) return missing('minute');
    points.push(point);
    sources.push(bar ? 't8452' : 'US3');
  }
  const current = points[0];
  const prior = points.slice(1);
  const avgShares = prior.reduce((n, p) => n + p.shares, 0) / 5;
  const avgWon = prior.some(p => p.won === null) ? null : prior.reduce((n, p) => n + p.won!, 0) / 5;
  const baseTime = end - f.period;
  const base = baseTime < start ? null : points[f.period / 60]?.close ??
    history.find(b => b.end === baseTime)?.close ?? boundary(track, baseTime)?.price ?? null;
  const gain = (price: number) => ((current.close - price) / price) * 100;
  const row = describe(track, f, {
    time: end, price: current.close, power: boundary(track, end)?.power ?? null,
  }, boundary(track, end - 60)?.power ?? null, base, base ? gain(base) : null,
  gain(points[1].close), gain(points[5].close), current.shares, current.won, avgShares, avgWon);
  return { row, reason: required(row, f), bars: sources.filter(s => s === 't8452').length, sources };
}

export function evaluate(frame: Frame, settings: Filters, useBars: boolean) {
  const data = new Map<string, Evaluation>();
  const ready: Row[] = [];
  for (const track of frame.tracks) {
    if (settings.market !== 'all' && settings.market !== track.market) continue;
    let entry: Evaluation;
    if (useBars) entry = minuteObservation(track, frame, settings);
    else {
      const row = measure(track, frame.time, settings);
      entry = { row, reason: required(row, settings), bars: 0, sources: ['US3'] };
    }
    data.set(track.code, entry);
    if (entry.row && !entry.reason) ready.push(entry.row);
  }
  const positive = new Set<string>();
  const selection = selectRows(ready, settings, data.size - ready.length,
    rows => { for (const row of rows) if (row.score > 0) positive.add(row.code); }, undefined, false);
  return { data, positive, items: selection.items };
}
