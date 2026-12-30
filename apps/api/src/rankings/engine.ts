import { signals } from './model.js';
import type {
  Chart,
  Feed,
  Filters,
  Market,
  Mode,
  NumberOrNull as N,
  Row,
  Snapshot,
  Status,
} from './model.js';

// Exchange times are epoch seconds. One closing sample per second is sufficient.
export interface Tick {
  time: number;
  price: number;
  change: N;
  volume: N;
  value: N;
  power: N;
  previous: N;
}
export interface Track {
  code: string;
  name: string;
  market: Market;
  ticks: Tick[];
  day?: [number, N][];
  history?: [number, number][];
  admission?: { id: number; at: number; subscribed?: number; firstTrade?: number };
  minutes?: import('./minutes.js').Bar[];
  interruptedAt?: number;
}
export interface Frame {
  paper?: boolean;
  rankingDelayed?: boolean;
  delayReason?: Snapshot['delayReason'];
  asOfKind?: Snapshot['asOfKind'];
  time: number;
  asOf: N;
  cycle: number;
  source: Feed;
  status: Status;
  scanDelayed?: boolean;
  sessionStart?: number;
  tracks: Track[];
}
export const kstDay = (time: number) => Math.floor((time + 32400) / 86400);

export function append(track: Track, tick: Tick) {
  const { ticks } = track;
  const last = ticks.at(-1);
  if (last && last.time > tick.time) return;
  const minute = Math.floor(tick.time / 60);
  const day = (track.day ??= []);
  if (last && kstDay(last.time) !== kstDay(tick.time)) day.length = 0;
  if (
    last &&
    (tick.time - last.time > 60 ||
      kstDay(last.time) !== kstDay(tick.time) ||
      (tick.volume !== null && last.volume !== null && tick.volume < last.volume) ||
      (tick.value !== null && last.value !== null && tick.value < last.value))
  ) {
    track.interruptedAt = tick.time;
    ticks.length = 0;
    day.push([tick.time - 1, null]);
  }
  if (ticks.at(-1)?.time === tick.time) ticks.pop();
  ticks.push(tick);
  if (day.at(-1)?.[1] != null && Math.floor(day.at(-1)![0] / 60) === minute) day.pop();
  day.push([tick.time, tick.price]);
  while (ticks.length > 1 && ticks[1].time <= tick.time - 900) ticks.shift();
}

export function at(ticks: Tick[], time: number) {
  let lo = 0,
    hi = ticks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ticks[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  const tick = ticks[lo - 1];
  return tick && time - tick.time <= 60 ? tick : undefined;
}

function subtract(a: N | undefined, b: N | undefined): N {
  return a == null || b == null ? null : a - b;
}
function ratio(a: N, b: N): N {
  return a === null || b === null || b <= 0 ? null : a / b;
}
function delta(a: Tick | undefined, b: Tick | undefined, key: 'volume' | 'value', span = 1) {
  const diff = subtract(a?.[key], b?.[key]);
  return diff === null || diff < 0 ? null : diff / span;
}

export function measure(track: Track, now: number, f: Filters): Row | null {
  const { ticks } = track;
  const cur = at(ticks, now);
  if (!cur || cur.price <= 0) return null;
  const { price } = cur;
  const start = (seconds: number) => at(ticks, now - seconds);
  const prev = start(60);
  const old = start(360);
  const ret = (p?: Tick) => (p && p.price > 0 ? ((price - p.price) / p.price) * 100 : null);
  const selected = start(f.period);
  const gain = ret(selected);
  const shares = delta(cur, prev, 'volume');
  const won = delta(cur, prev, 'value');
  const avgShares = delta(prev, old, 'volume', 5);
  const avgWon = delta(prev, old, 'value', 5);
  return describe(track, f, cur, prev?.power ?? null, selected?.price ?? null,
    gain, ret(prev), ret(start(300)), shares, won, avgShares, avgWon);
}

// A minute observation has no cumulative counter. Never append it to Track.ticks.
export function describe(
  track: Track, f: Filters, cur: Pick<Tick, 'time' | 'price' | 'power'> & Partial<Tick>,
  beforePower: N, base: N, gain: N, one: N, five: N,
  shares: N, won: N, avgShares: N, avgWon: N,
): Row {
  const { code, name, market } = track;
  const { time, price, change = null, previous = null } = cur;
  const volume = ratio(shares, avgShares);
  const value = ratio(won, avgWon);
  const power = subtract(cur.power, beforePower);
  const flags = {
    price: gain === null ? null : gain > 0 && gain >= f.gain,
    volume: volume === null ? null : volume > 1 && volume >= f.volume && shares! >= f.shares,
    value: value === null ? null : value > 1 && value >= f.value && won! >= f.won,
    power: power === null ? null : power > 0 && power >= f.power,
  };
  return {
    code,
    name,
    market,
    time,
    price,
    changeRate: change,
    gain,
    one,
    five,
    shares,
    won,
    avgShares,
    avgWon,
    volume,
    value,
    power,
    beforePower,
    strength: cur.power,
    yesterday: ratio(cur.volume ?? null, previous),
    cumulative: cur.volume ?? null,
    previous,
    base,
    hits: signals.filter((s) => flags[s]),
    unknown: signals.filter((s) => flags[s] === null),
    score: 0,
    rank: 0,
    spark: [],
  };
}

// null means unavailable. A zero is a valid measurement below the filter.
function score(r: Row, mode: Exclude<Mode, 'composite'>, f: Filters): N {
  if (f.rising && r.gain === null) return null;
  if (f.rising && r.gain! <= 0) return 0;
  switch (mode) {
    case 'surge':
      if (r.one === null || r.five === null || r.volume === null) return null;
      return r.one > 0 && r.five > 0 && r.volume > 1 ? r.one : 0;
    case 'day':
      return r.changeRate;
    case 'yesterday':
      return r.yesterday === null ? null : r.yesterday > 1 ? r.yesterday : 0;
    case 'multi':
      if (r.hits.length >= f.count) return r.hits.length;
      return r.hits.length + r.unknown.length >= f.count ? null : 0;
    default:
      if (r.unknown.includes(mode)) return null;
      return r.hits.includes(mode) ? (mode === 'price' ? r.gain : r[mode]) : 0;
  }
}

// Alternative weights are for offline replay only, never taken from a viewer request.
export type CompositeWeights = readonly [number, number, number, number];
const equalWeights: CompositeWeights = [1, 1, 1, 1];
const factors = ['one', 'volume', 'value', 'power'] as const;

function composite(rows: Row[], weights: CompositeWeights) {
  const n = rows.length;
  if (n < 2) {
    if (n) rows[0].score = 50;
    return;
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  for (const [index, key] of factors.entries()) {
    const sorted = [...rows].sort((a, b) => a[key]! - b[key]!);
    for (let start = 0; start < n;) {
      let end = start + 1;
      while (end < n && sorted[end][key] === sorted[start][key]) end++;
      for (let i = start; i < end; i++) sorted[i].score += weights[index] * (start + end - 1) / 2;
      start = end;
    }
  }
  for (const r of rows) r.score = (100 * r.score) / (total * (n - 1));
}

function chartFor(t: Track, now: number, f: Filters): Chart {
  const path: Chart['path'] = [];
  const span = f.mode === 'price' ? f.period : 300;
  const step = Math.max(1, Math.ceil(span / 150));
  for (let i = Math.floor(span / step); i >= 0; i--) {
    const second = now - i * step;
    path.push([second, at(t.ticks, second)?.price ?? null]);
  }
  const bars = Array.from({ length: 6 }, (_, i) =>
    delta(
      at(t.ticks, now - (5 - i) * 60),
      at(t.ticks, now - (6 - i) * 60),
      f.mode === 'value' ? 'value' : 'volume',
    ),
  );
  if (f.mode === 'day') {
    const live = t.day?.length ? t.day : [[now, t.ticks.at(-1)!.price] as [number, number]];
    const earlier = t.history?.filter(([s]) => s < live[0][0]) ?? [];
    return { code: t.code, path: [...earlier, ...live], bars };
  }
  return { code: t.code, path, bars };
}

// Both boards use the same eligibility, percentiles, tie breaks and turnover floor.
export function selectRows(
  measured: Row[],
  settings: Filters,
  missing: number,
  onScored?: (eligible: readonly Row[]) => void,
  weights: CompositeWeights = equalWeights,
  withLeaders = true,
) {
  const { mode } = settings;
  let pending = missing;
  let belowMinimum = 0;
  let compared: number | undefined;
  function select(m: Mode, take: number) {
    const found: Row[] = [];
    for (const r of measured) {
      if ((m === 'surge' || m === 'composite') && settings.minTurnover > 0) {
        if (r.won === null) {
          pending++;
          continue;
        }
        if (r.won < settings.minTurnover) {
          belowMinimum++;
          continue;
        }
      }
      if (m === 'composite') {
        if (
          r.one === null ||
          r.volume === null ||
          r.value === null ||
          r.power === null ||
          (settings.rising && r.gain === null)
        )
          pending++;
        else if (r.one > 0 && (!settings.rising || r.gain! > 0)) found.push({ ...r, score: 0 });
        continue;
      }
      const value = score(r, m, settings);
      if (value === null && m === mode && take === 10) pending++;
      if (value !== null && value > 0) found.push({ ...r, score: value });
    }
    if (m === 'composite') {
      compared = found.length;
      composite(found, weights);
    }
    if (take === 10) onScored?.(found);
    return found
      .sort(
        (a, b) =>
          b.score - a.score ||
          (m === 'composite' ? b.one! - a.one! : 0) ||
          (m === 'multi' ? (b.gain ?? -Infinity) - (a.gain ?? -Infinity) : 0) ||
          (b.won ?? -1) - (a.won ?? -1) ||
          a.code.localeCompare(b.code),
      )
      .slice(0, take)
      .map((r, i) => ({ ...r, rank: i + 1 }));
  }
  const items = select(mode, 10);
  const leaders: Snapshot['leaders'] = {};
  if (withLeaders) for (const signal of signals) leaders[signal] = select(signal, 1)[0];
  return { items, leaders, pending, belowMinimum, compared };
}

export function rank(
  frame: Frame,
  settings: Filters,
  seq: number,
  focus?: string | number,
  onScored?: (eligible: readonly Row[]) => void,
  weights: CompositeWeights = equalWeights,
): Snapshot {
  const { time, source, status, cycle, asOf } = frame;
  const { mode, market } = settings;
  const tracks = frame.tracks.filter((t) => market === 'all' || t.market === market);
  const measured = tracks.map((t) => measure(t, time, settings)).filter((r) => r !== null);
  const { items, leaders, pending, belowMinimum, compared } = selectRows(
    measured, settings, tracks.length - measured.length, onScored, weights,
  );
  for (const item of items) {
    const t = tracks.find((t) => t.code === item.code)!;
    item.spark = Array.from(
      { length: 31 },
      (_, i) => at(t.ticks, time - (30 - i) * 10)?.price ?? null,
    );
    if (t.history && item.spark.includes(null)) {
      // Completed minutes are display-only. Keep rolling calculations tick-based.
      const currentMinute = Math.floor(time / 60);
      const byMinute = new Map(t.history.map(([s, price]) => [Math.floor(s / 60), price]));
      item.spark = Array.from({ length: 6 }, (_, i) => {
        const minute = currentMinute - 5 + i;
        return at(t.ticks, time - (5 - i) * 60)?.price ?? byMinute.get(minute) ?? null;
      });
    }
  }
  const focused =
    (typeof focus === 'number' ? items[focus] : items.find((r) => r.code === focus)) ?? items[0];
  const chartTrack = tracks.find((t) => t.code === focused?.code);
  const unit =
    mode === 'composite'
      ? '점'
      : mode === 'power'
        ? '%p'
        : mode === 'multi'
          ? '개'
          : ['volume', 'value', 'yesterday'].includes(mode)
            ? '배'
            : '%';
  return {
    seq,
    time,
    asOf,
    asOfKind: frame.asOfKind,
    cycle,
    source,
    status,
    paper: frame.paper,
    rankingDelayed: frame.rankingDelayed,
    delayReason: frame.delayReason,
    settings,
    exchange: 'U',
    observed: tracks.length,
    pending,
    belowMinimum,
    compared,
    scanDelayed: frame.scanDelayed,
    unit,
    items,
    leaders,
    chart: chartTrack ? chartFor(chartTrack, time, settings) : null,
  };
}
