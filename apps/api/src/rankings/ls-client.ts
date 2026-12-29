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
    .replace(/^[UKNA](?=\d{6}$)/, '');
}

// These are the only outbound REST operations available to the market data service.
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
    if (!res.ok) throw new Error('OAuth HTTP ' + res.status);
    const data = (await res.json()) as Fields;
    if (typeof data.access_token !== 'string' || !data.access_token)
      throw new Error('OAuth denied');
    this.token = data.access_token;
    const ttl = numberField(data.expires_in ?? data.expire_in) ?? 3600;
    this.until = Date.now() + Math.max(1, ttl - 90) * 1000;
    return this.token;
  }

  async rows(tr: TR): Promise<Fields[]> {
    return (await this.request(tr)).rows;
  }

  async chart(code: string, date: string) {
    return this.request('t8452', code, date);
  }

  private async request(tr: TR | 't8452', code = '', date = '') {
    const token = await this.bearer();
    const master = tr === 't8430';
    const common = {
      jc_num: 128 + 512 + 16384,
      jc_num2: 13,
      sprice: 0,
      eprice: 0,
      volume: 0,
      idx: 0,
      exchgubun: 'U',
    };
    const inputs = {
      t8452: {
        shcode: code,
        ncnt: 1,
        qrycnt: 500,
        nday: '1',
        sdate: date,
        edate: date,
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
    const path = master ? '/stock/etc' : tr === 't8452' ? '/stock/chart' : '/stock/high-item';
    const res = await fetch(host + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(7500),
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        authorization: 'Bearer ' + token,
        tr_cd: tr,
        tr_cont: 'N',
        tr_cont_key: '',
      },
      body: JSON.stringify({ [tr + 'InBlock']: inputs[tr] }),
    });
    if (res.status === 401 || res.status === 403) this.invalidate();
    if (!res.ok) throw new Error(tr + ' HTTP ' + res.status);
    const data = (await res.json()) as Fields;
    const rows = data[tr + (master ? 'OutBlock' : 'OutBlock1')];
    if (!Array.isArray(rows)) {
      if (/token|토큰/i.test(String(data.rsp_msg))) this.invalidate();
      throw new Error(tr + ' invalid result');
    }
    return { rows: rows as Fields[], header: data[tr + 'OutBlock'] as Fields | undefined };
  }
}
