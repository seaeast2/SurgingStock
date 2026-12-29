import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { append, kstDay, type Frame, type Track } from './engine.js';
import {
  credentials,
  LsClient,
  numberField,
  paperUrl,
  streamUrl,
  symbol,
  type Fields,
  type TR,
} from './ls-client.js';
import type { Market } from './model.js';

const second = () => Math.floor(Date.now() / 1000);
const boards = ['t1441', 't1466', 't1463'] as const;
const masterTr = 't8430';
const maxTracks = 60;
const validCode = (code: string) => /^[0-9A-Z]{6}$/.test(code);

function exchangeTime(raw: unknown, now: number) {
  const hms = String(raw ?? '').trim();
  if (!/^([01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(hms)) return null;
  return (
    kstDay(now) * 86400 -
    32400 +
    Number(hms.slice(0, 2)) * 3600 +
    Number(hms.slice(2, 4)) * 60 +
    Number(hms.slice(4))
  );
}

// Validate LS turnover scale against the reported weighted average, never the last price.
export function turnover(row: Fields, volume: number) {
  const raw = numberField(row.value),
    avg = numberField(row.w_avrg);
  if (raw === null || raw <= 0 || !avg || avg <= 0 || volume <= 0) return null;
  const expected = avg * volume;
  const unit = [1, 1000, 1000000].find(
    (u) => Math.abs(expected - raw * u) <= u + volume + expected * 0.015,
  );
  return unit ? raw * unit : null;
}

@Injectable()
export class LiveService implements OnModuleDestroy {
  private readonly log = new Logger('LS');
  private readonly master = new Map<string, Market>();
  private readonly pools = new Map<TR, Fields[]>();
  private readonly tracks = new Map<string, Track>();
  private readonly sent = new Set<string>();
  private readonly retry = new Map<TR, number>();
  private readonly failed = new Set<TR>();
  private readonly busy = new Set<TR>();
  private client?: LsClient;
  private ws?: WebSocket;
  private token = '';
  private lastViewer = 0;
  private lastMessage = 0;
  private lastTrade = 0;
  private lastRest = 0;
  private opened = 0;
  private retrySocket = 0;
  private cycle = 0;
  private day = 0;
  private closed = false;
  private paper = process.env.LS_WS_MODE === 'paper';
  private timer?: NodeJS.Timeout;
  private pumping = false;
  private chartRequest = 0;
  private readonly chartDue = new Map<string, number>();

  // Visible stocks only, sharing the one-request-per-second chart allowance.
  async loadChart(codes: string[], now: number) {
    if (!this.client || this.chartRequest > Date.now()) return;
    const code = codes.find((c) => this.tracks.has(c) && (this.chartDue.get(c) ?? 0) <= now);
    if (!code) return;
    const track = this.tracks.get(code)!;
    this.chartRequest = Date.now() + 1100;
    this.chartDue.set(code, now + 90);
    const date = new Date(kstDay(now) * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
    try {
      const bars = await this.client.rows('t8452', code, date);
      if (track !== this.tracks.get(code)) return;
      const prices = new Map<number, number>();
      for (const row of bars) {
        const time = exchangeTime(String(row.time).slice(0, 6), now);
        const close = numberField(row.close);
        if (
          String(row.date) === date &&
          time &&
          close &&
          close > 0 &&
          time < Math.floor(now / 60) * 60
        )
          prices.set(time, close);
      }
      if (prices.size) track.history = [...prices].sort(([a], [b]) => a - b);
    } catch {
      this.log.warn('t8452 분봉 수신 지연');
    }
  }

  frame(now: number): Frame {
    const base = { time: now, asOf: null, cycle: this.cycle, source: 'live' as const, tracks: [] };
    if (!this.client) {
      try {
        const keys = credentials();
        if (!keys) return { ...base, status: 'unconfigured' };
        this.client = new LsClient(keys);
      } catch {
        return { ...base, status: 'unconfigured' };
      }
    }
    this.lastViewer = now;
    if (!this.timer) {
      this.timer = setInterval(() => void this.pump(), 250);
      void this.pump();
    }
    const latest = this.lastTrade || this.lastRest;
    const silent = this.opened && now - (this.lastTrade || this.opened) > 30;
    const unhealthy =
      this.failed.size || silent || (this.lastTrade && (!this.ws || now - this.lastTrade > 15));
    const status = this.closed
      ? 'closed'
      : unhealthy
        ? 'delayed'
        : !this.lastTrade
          ? 'waiting'
          : 'ready';
    return {
      ...base,
      cycle: this.cycle,
      asOf: latest || null,
      status,
      paper: this.paper,
      time: status === 'ready' ? now : latest || now,
      tracks: [...this.tracks.values()],
    };
  }

  private reset() {
    this.dropSocket();
    this.master.clear();
    this.tracks.clear();
    this.retry.clear();
    this.pools.clear();
    this.chartDue.clear();
    this.failed.clear();
    this.lastRest = this.lastTrade = this.retrySocket = this.opened = 0;
    this.closed = false;
    this.cycle++;
  }

  onModuleDestroy() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.reset();
  }

  private async pump() {
    if (this.pumping || !this.client) return;
    const now = second();
    if (now - this.lastViewer > 120) {
      this.onModuleDestroy();
      return;
    }
    if (kstDay(now) !== this.day) {
      this.reset();
      this.day = kstDay(now);
    }
    this.pumping = true;
    try {
      const token = await this.client.bearer();
      if (!this.timer) return;
      if (token !== this.token) {
        this.dropSocket();
        this.token = token;
      }
      for (const tr of [masterTr, ...boards] as const) {
        if (!this.busy.has(tr) && now >= (this.retry.get(tr) ?? 0)) void this.poll(tr, this.day);
      }
      if (this.ws && now - this.lastMessage > 60 && !this.closed) this.dropSocket();
      if (!this.ws && now >= this.retrySocket) this.connect(now);
      if (this.ws?.readyState === WebSocket.OPEN) this.sync();
    } catch {
      this.failed.add(masterTr);
      this.retry.delete(masterTr);
    } finally {
      this.pumping = false;
    }
  }

  private async poll(tr: TR, day: number) {
    this.busy.add(tr);
    try {
      const rows = await this.client!.rows(tr);
      if (!this.timer || day !== this.day) return;
      if (tr === masterTr) {
        for (const row of rows) {
          const market = String(row.gubun);
          if (market === '1' || market === '2')
            this.master.set(symbol(row.shcode), market === '1' ? 'KOSPI' : 'KOSDAQ');
        }
        if (!this.master.size) throw new Error('Empty stock list');
      } else {
        this.pools.set(tr, rows);
        this.lastRest = second();
      }
      this.reconcile();
      this.failed.delete(tr);
      this.retry.set(tr, second() + (tr === masterTr ? 21600 : tr === 't1463' ? 30 : 10));
    } catch {
      if (!this.failed.has(tr)) this.log.warn(tr + ' 시세 수집 지연');
      this.failed.add(tr);
      this.retry.set(tr, second() + 20);
    } finally {
      this.busy.delete(tr);
    }
  }

  // Interleave lists so one REST result cannot monopolize the subscriptions.
  private reconcile() {
    const chosen = new Map<string, Fields>();
    for (let i = 0; i < maxTracks && chosen.size < maxTracks; i++) {
      for (const tr of boards) {
        const row = this.pools.get(tr)?.[i];
        if (!row || chosen.size >= maxTracks) continue;
        const code = symbol(row.shcode);
        if (validCode(code) && this.master.has(code) && !chosen.has(code)) chosen.set(code, row);
      }
    }
    for (const code of this.tracks.keys()) if (!chosen.has(code)) this.tracks.delete(code);
    for (const [code, row] of chosen) {
      let track = this.tracks.get(code);
      if (!track) {
        track = {
          code,
          name: String(row.hname ?? code).trim(),
          market: this.master.get(code)!,
          ticks: [],
        };
        this.tracks.set(code, track);
      }
      const price = numberField(row.price);
      // REST snapshots may populate today's change, but are never used for rolling deltas.
      if (price && track.ticks.at(-1)?.volume == null) {
        track.ticks = [
          {
            time: this.lastRest,
            price,
            change: numberField(row.diff),
            volume: null,
            previous: null,
            power: null,
            value: null,
          },
        ];
      }
    }
  }

  private send(tr: string, key: string, subscribe = true) {
    this.ws!.send(
      JSON.stringify({
        header: { token: this.token, tr_type: subscribe ? '3' : '4' },
        body: { tr_cd: tr, tr_key: key },
      }),
    );
  }

  private sync() {
    for (const code of this.sent) {
      if (this.tracks.has(code)) continue;
      this.send('US3', 'U' + code + '   ', false);
      this.sent.delete(code);
    }
    let batch = 0;
    for (const code of this.tracks.keys()) {
      if (this.sent.has(code)) continue;
      this.send('US3', 'U' + code + '   ');
      this.sent.add(code);
      if (++batch >= 4) break;
    }
  }

  private dropSocket() {
    const old = this.ws;
    this.ws = undefined;
    this.sent.clear();
    if (!old) return;
    old.close();
    this.retrySocket = second() + 4;
    // Do not interpolate returns across the disconnected interval.
    for (const t of this.tracks.values()) {
      if (t.ticks.length) t.day?.push([t.ticks.at(-1)!.time + 1, null]);
      t.ticks.length = 0;
    }
    this.lastTrade = 0;
    this.cycle++;
  }

  private connect(now: number) {
    const ws = new WebSocket(this.paper ? paperUrl : streamUrl);
    this.ws = ws;
    this.lastMessage = this.opened = now;
    ws.onopen = () => {
      if (ws === this.ws) this.send('JIF', '        ');
    };
    ws.onerror = ws.onclose = () => {
      if (ws === this.ws) this.dropSocket();
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws || typeof e.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      const hdr = msg?.header;
      const body: Fields = msg?.body;
      if (hdr?.rsp_cd && !/^0+$/.test(String(hdr.rsp_cd))) {
        if (
          String(hdr.rsp_cd) === '10001' &&
          !this.paper &&
          process.env.LS_WS_MODE !== 'real' &&
          /모의/.test(String(hdr.rsp_msg))
        ) {
          this.paper = true;
          this.dropSocket();
          this.retrySocket = 0;
          return;
        }
        if (hdr.tr_cd === 'US3') this.log.warn('US3 구독 응답 거절');
        return;
      }
      if (!body) return;
      this.lastMessage = second();
      if (hdr?.tr_cd === 'JIF' && ['1', '2', '3', '6'].includes(String(body.jangubun))) {
        if (String(body.jstatus) === '58') this.closed = true;
        if (['21', '55', '56'].includes(String(body.jstatus))) this.closed = false;
      }
      if (hdr?.tr_cd === 'US3') this.receive(body);
    };
  }

  private receive(row: Fields) {
    const t = this.tracks.get(symbol(row.shcode ?? row.ex_shcode));
    const price = numberField(row.price);
    const volume = numberField(row.volume);
    const now = second();
    const time = exchangeTime(row.chetime, now);
    if (!t || !price || price < 0 || volume === null || time === null || time > now + 3) return;
    if (t.ticks.at(-1)?.volume == null) t.ticks.length = 0;
    append(t, {
      time,
      price,
      volume,
      change: numberField(row.drate),
      previous: numberField(row.jnilvolume),
      power: numberField(row.cpower),
      value: turnover(row, volume),
    });
    this.lastTrade = Math.max(this.lastTrade, time);
    this.closed = false;
  }
}
