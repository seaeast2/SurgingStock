import { defaults, modes, parseFilters } from '../../../api/src/rankings/model';
import type { Feed, Filters, Mode, NumberOrNull, Row } from '../../../api/src/rankings/model';
export * from '../../../api/src/rankings/model';

export const labels = {
  surge: '지금 급등',
  day: '오늘 상승률',
  yesterday: '전일 동시간 거래량',
  price: '가격 급등',
  volume: '거래량 급증',
  value: '거래대금 급증',
  power: '체결강도 급등',
  multi: '동시 급등',
  composite: '종합 급등',
};
export const short = { price: '가격', volume: '거래량', value: '거래대금', power: '체결강도' };
export const colors = {
  surge: '#ff536e',
  price: '#ff536e',
  day: '#ff536e',
  yesterday: '#36edd2',
  volume: '#36edd2',
  value: '#bd92ff',
  power: '#78caff',
  multi: '#ffcf67',
  composite: '#65ecd6',
};
export const qualities = ['high', 'normal', 'low', 'flat'] as const;
export interface Options extends Filters {
  source: Feed;
  quality: (typeof qualities)[number];
  fps: number;
  rotation: Mode[];
  interval: number;
  rolling: boolean;
  rollInterval: number;
  auto: boolean;
  padding: number;
  show: boolean;
  motion: 'auto' | 'full';
}
export const initial: Options = {
  ...defaults,
  source: 'demo',
  quality: 'high',
  motion: 'auto',
  fps: 30,
  auto: false,
  interval: 20,
  rolling: false,
  rollInterval: 5,
  padding: 5,
  rotation: ['price', 'volume', 'value', 'power', 'multi'],
  show: false,
};
const key = 'surging-stock-v1';
export function save(o: Options) {
  try {
    localStorage.setItem(key, JSON.stringify(o));
  } catch {
    /* OBS private session */
  }
}
export function read(): Options {
  let data;
  try {
    data = JSON.parse(localStorage.getItem(key) ?? '{}');
  } catch {
    data = {};
  }
  const params = Object.fromEntries(new URLSearchParams(location.search));
  const p = { ...(['1', 'true'].includes(params.show) ? initial : data), ...params };
  if (params.source && !params.show) p.show = false;
  const rotation = [
    ...new Set(
      String(p.rotation ?? '')
        .split(',')
        .filter((s): s is Mode => modes.includes(s as Mode)),
    ),
  ];
  const rollInterval = Number(p.rollInterval);
  const show = String(p.show) === 'true' || p.show === '1';
  return {
    ...parseFilters(p),
    rotation: rotation.length ? rotation : initial.rotation,
    interval: Math.min(300, Math.max(5, Number(p.interval) || 20)),
    padding: Math.min(9, Math.max(1, Number(p.padding) || 5)),
    fps: Number(p.fps) === 60 ? 60 : 30,
    rolling: String(p.rolling) === 'true',
    rollInterval:
      Number.isSafeInteger(rollInterval) && rollInterval >= 1 ? rollInterval : initial.rollInterval,
    auto: !show && String(p.auto) === 'true',
    show,
    quality: qualities.includes(p.quality) ? p.quality : 'high',
    motion: p.motion === 'full' ? 'full' : 'auto',
    source: show ? 'replay' : ['live', 'replay'].includes(p.source) ? p.source : 'demo',
  };
}
export function query(o: Options, from: number) {
  const params = new URLSearchParams();
  for (const k of Object.keys(defaults) as (keyof Filters)[]) params.set(k, String(o[k]));
  params.set('source', o.source);
  if (o.show) {
    params.set('show', '1');
    params.set('from', String(from));
  }
  return params.toString();
}
export const period = (s: number) => (s < 60 ? s + '초' : s / 60 + '분');
export function basis(m: Mode, f: Filters) {
  return {
    surge: '최근 1분',
    day: '전일 대비',
    price: '최근 ' + period(f.period),
    volume: '1분 / 직전 5분 평균',
    value: '1분 / 직전 5분 평균',
    yesterday: '누적 거래량',
    power: '1분 변화',
    multi: '조건 충족',
    composite: '4개 지표 평균',
  }[m];
}
export const signed = (n: NumberOrNull, unit = '%') =>
  n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(2) + unit;
export const score = (n: number, mode: Mode) =>
  mode === 'composite'
    ? n.toFixed(1) + '점'
    : mode === 'multi'
      ? n + '/4'
      : mode === 'power'
        ? '+' + Number(n.toFixed(2)) + '%p'
        : ['volume', 'value', 'yesterday'].includes(mode)
          ? n.toFixed(2) + '배'
          : signed(n);
export function amount(n: NumberOrNull, unit: string) {
  if (n == null) return '—';
  return (
    (n >= 1e8
      ? +(n / 1e8).toFixed(2) + '억'
      : n >= 1e4
        ? +(n / 1e4).toFixed(2) + '만'
        : Math.round(n).toLocaleString('ko-KR')) + unit
  );
}
export function detail(r: Row, f: Filters, pending = '수집 중') {
  const pair = (a: NumberOrNull, b: NumberOrNull, u: string) =>
    amount(a, u) + ' / 평균 ' + amount(b, u);
  switch (f.mode) {
    case 'composite':
      return '1분 거래대금 ' + amount(r.won, '원');
    case 'multi':
      return r.hits.map((h) => short[h]).join(' · ');
    case 'volume':
      return pair(r.shares, r.avgShares, '주');
    case 'value':
      return pair(r.won, r.avgWon, '원');
    case 'yesterday':
      return '전일 ' + amount(r.previous, '주') + ' → ' + amount(r.cumulative, '주');
    case 'power':
      return r.beforePower?.toFixed(2) + '% → ' + r.strength?.toFixed(2) + '%';
    case 'price':
      return r.base?.toLocaleString('ko-KR') + '원 → ' + r.price.toLocaleString('ko-KR') + '원';
    default:
      return (
        '5분 ' +
        signed(r.five) +
        '   ·   거래량 ' +
        (r.volume === null ? pending : r.volume.toFixed(1) + '배')
      );
  }
}
const clock = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
export const kst = (time: number) => (time ? clock.format(time * 1000) : '--:--:--');
