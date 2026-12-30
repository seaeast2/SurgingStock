import { setTimeout as wait } from 'node:timers/promises';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

const host = 'https://openapi.ls-sec.co.kr:8080';
export const streamUrl = 'wss://openapi.ls-sec.co.kr:9443/websocket';
export const paperUrl = 'wss://openapi.ls-sec.co.kr:29443/websocket';
export type Fields = Record<string, unknown>;
export type TR = 't8430' | 't1441' | 't1466' | 't1463';
export interface Credentials {
  key: string;
  secret: string;
}

export function credentials(): Credentials | null {
  const file = resolve(import.meta.dirname, '../../.env');
  const env = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  const key = process.env.LS_APP_KEY || env.LS_APP_KEY;
  const secret = process.env.LS_APP_SECRET || env.LS_APP_SECRET;
  if (!key || !secret) return null;
  if (
    (process.env.LS_OPENAPI_BASE_URL || env.LS_OPENAPI_BASE_URL || host).replace(/\/$/, '') !== host
  )
    throw new Error('Unsupported LS host');
  return { key, secret };
}

export function numberField(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function symbol(value: unknown) {
  return String(value ?? '')
    .trim()
    .replace(/^[UKNA](?=[0-9A-Z]{6}$)/, '');
}

type Operation = TR | 't8452' | 't1866' | 't1859' | 't1860' | 't8436' | 't1102';
type Cursor = { key: string; idx: number };

// REST transactionPerSec in samples/ls-openapi-tr-guides.json. The API process
// uses one LS app key. Share each TR's queue across clients and reconnects.
export const perSecond = {
  t8430: 2,
  t8436: 2,
  t1102: 10,
  t1441: 1,
  t1466: 1,
  t1463: 1,
  t8452: 1,
  t1866: 1,
  t1859: 1,
  t1860: 1,
} as const satisfies Record<Operation, number>;

function retryDelay(value: string | null, minimum: number) {
  if (!value) return minimum;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(minimum, ms) : minimum;
}

class TrQueue {
  private tail = Promise.resolve();
  private next = 0;
  private blocked = 0;

  run<T>(tr: Operation, send: () => Promise<T>) {
    const request = this.tail.then(async () => {
      if (performance.now() < this.blocked) throw new Error(tr + ' rate limited');
      // Measure actual dispatches, even after slow requests and event-loop stalls.
      while (performance.now() < this.next) await wait(Math.ceil(this.next - performance.now()));
      this.next = performance.now() + Math.ceil(1100 / perSecond[tr]);
      return send();
    });
    this.tail = request.then(() => {}, () => {});
    return request;
  }

  throttle(retryAfter: string | null) {
    this.blocked = performance.now() + retryDelay(retryAfter, 5000);
  }
}

const queues = new Map<Operation, TrQueue>();

// Restrict outgoing calls to the LS market-data and saved search operations below.
export class LsClient {
  private token = '';
  private until = 0;
  private flight?: Promise<string>;
  private retryAt = 0;
  constructor(private readonly keys: Credentials) {}

  invalidate() {
    this.until = 0;
  }
  async bearer(): Promise<string> {
    if (this.token && Date.now() < this.until) return this.token;
    if (this.flight) return this.flight;
    if (Date.now() < this.retryAt) throw new Error('OAuth retry pending');
    this.flight = this.authorize().finally(() => {
      this.flight = undefined;
    });
    return this.flight;
  }
  private async authorize() {
    this.retryAt = Date.now() + 30000;
    const res = await fetch(host + '/oauth2/token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        appkey: this.keys.key,
        appsecretkey: this.keys.secret,
        scope: 'oob',
      }),
    });
    if (res.status === 429) this.retryAt = Date.now() + retryDelay(res.headers.get('retry-after'), 30000);
    if (!res.ok) throw new Error('OAuth HTTP ' + res.status);
    const data = (await res.json()) as Fields;
    if (typeof data.access_token !== 'string' || !data.access_token)
      throw new Error('OAuth denied');
    this.token = data.access_token;
    const ttl = numberField(data.expires_in ?? data.expire_in) ?? 3600;
    this.until = Date.now() + Math.max(1, ttl - 90) * 1000;
    return this.token;
  }

  async rows(tr: TR, pages = 1, onPartial?: (error: unknown) => void): Promise<Fields[]> {
    let page = await this.request(tr);
    const rows = [...page.rows];
    for (let i = 1; tr !== 't8430' && i < pages && page.next; i++) {
      await wait(2100);
      try {
        page = await this.request(tr, {}, page.next);
        rows.push(...page.rows);
      } catch (error) {
        onPartial?.(error);
        break;
      }
    }
    return rows;
  }

  async conditionIndex(user: string, name: string) {
    const rows = await this.conditions(user);
    const matches = new Set(rows.filter((row) => row.name === name).map((row) => row.index));
    if (matches.size !== 1) throw new Error('Missing or ambiguous saved condition');
    return [...matches][0];
  }

  async conditions(user: string) {
    let key = '';
    const rows: { group: string; name: string; index: string }[] = [];
    for (let page = 0; page < 10; page++) {
      const result = await this.request('t1866', {
        user_id: user,
        gb: '0',
        group_name: '',
        cont: key ? '1' : '0',
        cont_key: key,
      });
      for (const row of result.rows) {
        const name = String(row.query_name ?? '').trim();
        const index = String(row.query_index ?? '').trim();
        if (name && index) rows.push({ group: String(row.group_name ?? '').trim(), name, index });
      }
      if (String(result.header?.cont).trim() !== '1') return rows;
      key = String(result.header?.cont_key ?? '').trim();
      if (!key) break;
      await wait(1100);
    }
    throw new Error('Incomplete condition list');
  }

  async conditionRows(index: string) {
    return (await this.request('t1859', { query_index: index })).rows;
  }

  async registration(index: string, alert = '') {
    const { header } = await this.request('t1860', {
      sSysUserFlag: 'U',
      sFlag: alert ? 'D' : 'E',
      sAlertNum: alert,
      query_index: index,
    });
    const key = String(header?.sAlertNum ?? '').trim();
    if (header?.sResultFlag !== 'S' || (!alert && !key))
      throw new Error('Condition registration failed');
    return key;
  }

  async instruments() {
    return (await this.request('t8436', { gubun: '0' })).rows;
  }

  async tradingInfo(code: string) {
    return (await this.request('t1102', { shcode: code, exchgubun: 'U' })).header;
  }

  async chart(code: string, date: string) {
    return this.request('t8452', { shcode: code, sdate: date, edate: date });
  }

  private async request(tr: Operation, extra: Fields = {}, cursor?: Cursor) {
    const queue = queues.get(tr) ?? new TrQueue();
    queues.set(tr, queue);
    const token = await this.bearer();
    return queue.run(tr, () => this.send(tr, token, queue, extra, cursor));
  }

  private async send(tr: Operation, token: string, queue: TrQueue, extra: Fields, cursor?: Cursor) {
    const master = tr === 't8430' || tr === 't8436';
    const common = {
      jc_num: 128 + 512 + 16384,
      jc_num2: 13,
      sprice: 0,
      eprice: 0,
      volume: 0,
      idx: cursor?.idx ?? 0,
      exchgubun: 'U',
    };
    const inputs: Partial<Record<Operation, Fields>> = {
      t8452: {
        ncnt: 1,
        qrycnt: 500,
        nday: '1',
        stime: '',
        etime: '',
        cts_date: '',
        cts_time: '',
        comp_yn: 'N',
        exchgubun: 'U',
        krx_mmk_gubun: '',
      },
      t8430: { gubun: '0' },
      t1441: { ...common, gubun1: '0', gubun2: '0', gubun3: '0' },
      t1466: { ...common, gubun: '0', type1: '0', type2: '0' },
      t1463: { ...common, gubun: '0', jnilgubun: '0' },
    };
    const path = master
      ? '/stock/etc'
      : tr === 't8452'
        ? '/stock/chart'
        : tr === 't1102'
          ? '/stock/market-data'
          : tr === 't1866' || tr === 't1859' || tr === 't1860'
            ? '/stock/item-search'
            : '/stock/high-item';
    const res = await fetch(host + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(7500),
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        authorization: 'Bearer ' + token,
        tr_cd: tr,
        tr_cont: cursor ? 'Y' : 'N',
        tr_cont_key: cursor?.key ?? '',
      },
      body: JSON.stringify({ [tr + 'InBlock']: { ...inputs[tr], ...extra } }),
    });
    if ((res.status === 401 || res.status === 403) && token === this.token) this.invalidate();
    if (res.status === 429 || (!res.ok && res.headers.has('retry-after')))
      queue.throttle(res.headers.get('retry-after'));
    if (!res.ok) throw new Error(tr + ' HTTP ' + res.status);
    const data = (await res.json()) as Fields;
    const message = String(data.rsp_msg ?? '');
    if (data.rsp_cd != null && !/^0+$/.test(String(data.rsp_cd).trim())) {
      if (/초당|조회.*(제한|초과)|요청.*초과|rate limit/i.test(message))
        queue.throttle(res.headers.get('retry-after'));
      else if (/token|토큰/i.test(message) && token === this.token) this.invalidate();
      const code = String(data.rsp_cd).trim();
      throw new Error(tr + ' LS ' + (/^[A-Z0-9-]{1,12}$/.test(code) ? code : 'error'));
    }
    const header = data[tr + 'OutBlock'] as Fields | undefined;
    const single = tr === 't1860' || tr === 't1102';
    const block = data[tr + (master ? 'OutBlock' : 'OutBlock1')];
    // LS sometimes omits the whole list after midnight on a successful, empty query.
    const empty =
      !master &&
      !single &&
      block == null &&
      data.rsp_cd === '00000' &&
      (/자료가 없|데이터가 없/.test(String(data.rsp_msg)) ||
        numberField(header?.result_count) === 0);
    const rows = (single && header) || empty ? [] : block;
    const idx = numberField(header?.idx);
    const key = res.headers.get('tr_cont_key')?.trim();
    const next =
      res.headers.get('tr_cont') === 'Y' && key && idx && idx > (cursor?.idx ?? 0)
        ? { key, idx }
        : undefined;
    if (!Array.isArray(rows)) {
      if (/token|토큰/i.test(message) && token === this.token) this.invalidate();
      throw new Error(tr + ' invalid result');
    }
    return { rows: rows as Fields[], header: master ? undefined : header, next };
  }
}
