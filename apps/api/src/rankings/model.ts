// Browser-safe wire format shared by Nest and the broadcast client.
export const modes = [
  'surge',
  'day',
  'yesterday',
  'price',
  'volume',
  'value',
  'power',
  'multi',
  'composite',
] as const;
export type Mode = (typeof modes)[number];
export const signals = ['price', 'volume', 'value', 'power'] as const;
export type Signal = (typeof signals)[number];
export const periods = [30, 60, 180, 300, 900];
export type Market = 'KOSPI' | 'KOSDAQ';
export type Feed = 'demo' | 'live' | 'replay';
export type Status =
  | 'ready'
  | 'waiting'
  | 'delayed'
  | 'auction'
  | 'opening'
  | 'intermission'
  | 'closed'
  | 'unconfigured';

export interface Filters {
  mode: Mode;
  market: Market | 'all';
  period: number;
  gain: number;
  volume: number;
  value: number;
  shares: number;
  won: number;
  minTurnover: number;
  power: number;
  count: number;
  rising: boolean;
}

export const defaults: Filters = {
  mode: 'surge',
  market: 'all',
  period: 60,
  gain: 1,
  volume: 3,
  value: 3,
  shares: 0,
  won: 0,
  minTurnover: 0,
  power: 20,
  count: 2,
  rising: false,
};

export function parseFilters(input: Record<string, unknown>): Filters {
  const f = { ...defaults };
  if (modes.some((m) => m === input.mode)) f.mode = input.mode as Mode;
  if (input.market === 'KOSPI' || input.market === 'KOSDAQ') f.market = input.market;
  if (periods.includes(Number(input.period))) f.period = Number(input.period);
  for (const k of [
    'gain',
    'volume',
    'value',
    'shares',
    'won',
    'minTurnover',
    'power',
    'count',
  ] as const) {
    const n = Number(input[k]);
    if (!Number.isFinite(n) || n < 0 || n > 1e15 || input[k] === '') continue;
    if (k === 'count' && (!Number.isInteger(n) || n < 2 || n > 4)) continue;
    f[k] = n;
  }
  f.rising = input.rising === true || input.rising === 'true';
  return f;
}

export type NumberOrNull = number | null;
export interface Row {
  code: string;
  name: string;
  market: Market;
  price: number;
  time: number;
  changeRate: NumberOrNull;
  gain: NumberOrNull;
  one: NumberOrNull;
  five: NumberOrNull;
  volume: NumberOrNull;
  value: NumberOrNull;
  shares: NumberOrNull;
  won: NumberOrNull;
  avgShares: NumberOrNull;
  avgWon: NumberOrNull;
  power: NumberOrNull;
  beforePower: NumberOrNull;
  strength: NumberOrNull;
  yesterday: NumberOrNull;
  cumulative: NumberOrNull;
  previous: NumberOrNull;
  base: NumberOrNull;
  hits: Signal[];
  spark: NumberOrNull[];
  unknown: Signal[];
  score: number;
  rank: number;
}
export interface Chart {
  code: string;
  path: [number, NumberOrNull][];
  bars: NumberOrNull[];
}
export interface Snapshot {
  paper?: boolean;
  rankingDelayed?: boolean;
  delayReason?: 'auth' | 'socket' | 'ranking' | 'trade';
  asOfKind?: 'quote' | 'trade';
  source: Feed;
  status: Status;
  seq: number;
  cycle: number;
  time: number;
  asOf: number | null;
  settings: Filters;
  exchange: 'U';
  observed: number;
  pending: number;
  belowMinimum: number;
  compared?: number;
  scanDelayed?: boolean;
  preview?: { end: number; items: { code: string; name: string; one: number }[] };
  unit: '%' | '배' | '%p' | '개' | '점';
  items: Row[];
  leaders: Partial<Record<Signal, Row>>;
  chart: Chart | null;
}
