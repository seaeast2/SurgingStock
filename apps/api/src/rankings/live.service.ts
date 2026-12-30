import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { Candidates, boards, setting, type Pool, type Source } from './candidates.js';
import { ChartQueue } from './chart-queue.js';
import { sessionStart } from './minutes.js';
import { MarketScan } from './market-scan.js';
import { append, kstDay, type Frame, type Track, type Tick } from './engine.js';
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
import {
  exchangeTime,
  readSchedule,
  scheduledPause,
  type Pause,
  type Schedule,
} from './session.js';

const second = () => Math.floor(Date.now() / 1000);
const masterTr = 't8430';

// Do not log LS payloads, request headers or account identifiers.
function reason(error: unknown) {
  if (!(error instanceof Error)) return 'unknown';
  if (/^(OAuth|t\d{4}) (HTTP \d{3}|LS [A-Z0-9-]{1,12}|denied|rate limited|invalid result)$/.test(error.message))
    return error.message;
  const code = (error.cause as NodeJS.ErrnoException | undefined)?.code;
  return code && /^[A-Z_]{1,40}$/.test(code) ? code : error.name;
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
  private readonly pools = new Map<Source, Pool>();
  private readonly candidates = new Candidates();
  private requestFailures = 0;
  private reconnects = 0;
  private readonly maxTracks = setting(process.env.LS_MAX_TRACKS, 60, 1, 300);
  private limit = this.maxTracks;
  private tradeReplies = 0;
  private tradeRejections = 0;
  private readonly pages = setting(process.env.LS_RANK_PAGES, 1, 1, 3);
  private readonly grace = setting(process.env.LS_EXIT_GRACE_SECONDS, 15, 0, 120);
  private readonly scan = new MarketScan(
    (rows) => {
      if (rows.length) this.pools.set('t8407', { time: second(), rows });
      else this.pools.delete('t8407');
      this.reconcile();
    },
    (tr, error) => this.log.warn(tr + ' 시장 탐색 지연 ' + reason(error)),
  );
  private readonly tracks = new Map<string, Track & { quote?: Tick }>();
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
  private lastPause = 0;
  private lastRest = 0;
  private opened = 0;
  private retrySocket = 0;
  private cycle = 0;
  private day = 0;
  private schedule?: Schedule;
  private announcedPause?: Pause;
  private socketFailed = false;
  private authFailed = false;
  private subscribedAt = 0;
  readonly minuteMode = process.env.LS_MINUTE_MODE === 'preview' ? 'preview' :
    process.env.LS_MINUTE_MODE === 'shadow' ? 'shadow' : 'off';
  private readonly scanFirst = process.env.LS_MINUTE_PRIORITY === 'scan';
  private readonly charts = new ChartQueue();
  private admissionId = 0;
  private readonly studyEvents: unknown[][] = [];
  private recording = false;
  private paper = process.env.LS_WS_MODE === 'paper';
  private timer?: NodeJS.Timeout;
  private pumping = false;
  // Opt in only for a local study. Do not allocate an unbounded production event log.
  startStudy() { this.recording = true; }

  private event(type: string, track: Track, time: number) {
    if (!this.recording) return;
    this.studyEvents.push([type, track.code, track.admission?.id, time,
      type === 'enter' ? this.firstDiscovery(track.code) : undefined]);
  }

  studyInputs(now: number) {
    return {
      events: this.studyEvents.splice(0),
      samples: [...this.tracks.keys()].flatMap(code => {
        const evidence = this.scan.evidence(code, now);
        return evidence ? [[code, evidence.last, evidence.count, evidence.strength]] : [];
      }),
    };
  }

  firstDiscovery(code: string) {
    const times = this.candidates.firstSeen.get(code);
    return times ? Math.min(...Object.values(times)) : undefined;
  }

  // Local study only. Never accept capture options or expose these pools over HTTP.
  studyLimit(limit: number) {
    if (!Number.isInteger(limit) || limit < 1 || limit > this.maxTracks)
      throw new Error('Study limit exceeds LS_MAX_TRACKS');
    if (this.tradeRejections || this.requestFailures || this.limit === limit) return;
    this.limit = limit;
    this.reconcile();
  }

  studyPools() {
    return [...this.pools].map(([source, pool]) => [
      source,
      pool.time,
      pool.rows.map((row) => {
        const code = symbol(row.shcode);
        return [code, this.master.get(code), numberField(row.detectedAt)];
      }),
    ]);
  }

  // Used by the local comparison tool only. Keep account and stock identifiers off the wire.
  discoveryStats() {
    let onlyScan = 0;
    const leads: number[] = [];
    for (const hit of this.candidates.firstSeen.values()) {
      if (hit.t8407 == null) continue;
      const first = Math.min(...boards.map((tr) => hit[tr] ?? Infinity));
      if (Number.isFinite(first)) leads.push(first - hit.t8407);
      else onlyScan++;
    }
    leads.sort((a, b) => a - b);
    const n = leads.length;
    return {
      scanDelayed: this.scan.delayed,
      onlyScan,
      matched: n,
      medianLeadSec: n ? (leads[Math.floor(n / 2)] + leads[Math.floor((n - 1) / 2)]) / 2 : null,
      subscriptions: this.sent.size,
      tradeReplies: this.tradeReplies,
      tradeRejections: this.tradeRejections,
      receiving: [...this.tracks.values()].filter((t) => t.ticks.length > 0).length,
      scan: { ...this.scan.stats },
      trUsage: this.client?.usage,
      minuteMode: this.minuteMode,
      priority: this.scanFirst ? 'scan' : 'fifo',
      charts: { ...this.charts.stats, pending: this.charts.pending },
      limit: this.limit,
      pages: this.pages,
      grace: this.grace,
      requestFailures: this.requestFailures,
      reconnects: this.reconnects,
    };
  }

  private pause(now: number) {
    return this.schedule ? scheduledPause(this.schedule, now) : this.announcedPause;
  }

  // Learn trading hours from one candidate even when rolling rankings are empty.
  async loadChart(codes: string[], now: number) {
    if (!this.client || this.authFailed) return;
    const warm = this.minuteMode !== 'off' && !!this.schedule && !this.pause(now);
    const job = this.charts.pick(this.tracks, codes, now, !this.schedule, warm,
      warm && this.scanFirst ? this.scan : undefined);
    if (!job) return;
    const { track } = job;
    const { code } = track;
    this.event('request', track, now);
    const date = new Date(kstDay(now) * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
    let response;
    try {
      response = await this.client.chart(code, date);
    } catch (error) {
      this.event('failure', track, second());
      this.charts.finish(job, this.tracks.get(code), second(), undefined, error);
      this.log.warn('t8452 분봉 수신 지연 ' + reason(error));
      return;
    }
    const { rows: bars, header } = response;
    const received = second();
    if (!this.charts.finish(job, this.tracks.get(code), received, bars)) return;
    this.event('response', track, received);
    this.schedule ??= readSchedule(header, now);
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
  }

  frame(now: number, daily = false): Frame {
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
    const pause = this.pause(now);
    const traded = this.lastTrade > this.lastPause;
    const silent = traded
      ? now - this.lastTrade > 15
      : this.opened && now - Math.max(this.opened, this.lastPause) > 30;
    const rankingDelayed = this.failed.size > 0;
    let delayReason: Frame['delayReason'];
    if (this.authFailed) delayReason = 'auth';
    else if (this.socketFailed) delayReason = 'socket';
    else if (rankingDelayed && (!traded || silent || pause)) delayReason = 'ranking';
    else if (!pause && silent) delayReason = 'trade';
    const status = delayReason ? 'delayed' : (pause ?? (traded ? 'ready' : 'waiting'));
    // REST can keep the daily board visible, never fill a gap in the trade series.
    const useQuotes = daily && status !== 'ready' && this.lastRest > this.lastTrade;
    const latest = useQuotes ? this.lastRest : this.lastTrade || this.lastRest;
    const time = status === 'ready' ? now : latest || now;
    const tracks = [...this.tracks.values()].map((track) => {
      const trade = track.ticks.at(-1);
      const quote = track.quote;
      if (
        daily &&
        quote &&
        (!trade || (quote.time > trade.time && (useQuotes || time - trade.time > 60)))
      ) {
        return { ...track, ticks: [quote] };
      }
      return track;
    });
    return {
      ...base,
      cycle: this.cycle,
      asOf: latest || null,
      asOfKind: useQuotes || !this.lastTrade ? 'quote' : 'trade',
      status,
      paper: this.paper,
      rankingDelayed,
      delayReason,
      scanDelayed: this.scan.delayed,
      sessionStart: sessionStart(this.schedule, now),
      time,
      tracks,
    };
  }

  private reset() {
    this.dropSocket();
    this.scan.reset();
    this.master.clear();
    this.tracks.clear();
    this.retry.clear();
    this.pools.clear();
    this.candidates.clear();
    this.charts.clear();
    this.failed.clear();
    this.lastRest = this.lastTrade = this.lastPause = this.retrySocket = this.opened = 0;
    this.schedule = this.announcedPause = undefined;
    this.socketFailed = this.authFailed = false;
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
    let authenticating = true;
    try {
      const token = await this.client.bearer();
      authenticating = false;
      this.authFailed = false;
      if (!this.timer) return;
      if (token !== this.token) {
        this.dropSocket();
        this.token = token;
      }
      for (const tr of [masterTr, ...boards] as const) {
        if (!this.busy.has(tr) && now >= (this.retry.get(tr) ?? 0)) void this.poll(tr, this.day);
      }
      // A scheduled pause must not count against either timeout at the next open.
      if (this.pause(now)) {
        this.lastPause = now;
        if (this.scan.started) this.scan.reset();
      } else if (this.master.size) {
        void this.scan.tick(this.client, now);
      }
      // JIF and subscription acknowledgements can keep a dead trade stream alive.
      const stalled = this.sent.size > 0 &&
        now - Math.max(this.lastTrade, this.subscribedAt, this.lastPause) > 60;
      if (
        this.ws &&
        (stalled || now - Math.max(this.lastMessage, this.lastPause) > 60 ||
          (this.ws.readyState === WebSocket.CONNECTING && now - this.opened > 15))
      ) {
        this.log.warn(stalled ? 'US3 체결 수신 중단, 재구독' : 'LS 소켓 시간 초과, 재연결');
        this.socketFailed = true;
        this.dropSocket();
      }
      if (!this.ws && now >= this.retrySocket) this.connect(now);
      if ([...this.candidates.cooling.values()].some((until) => now >= until)) this.reconcile();
      if (this.ws?.readyState === WebSocket.OPEN) this.sync();
      if (this.minuteMode !== 'off') void this.loadChart([], now);
    } catch (error) {
      if (authenticating) {
        if (!this.authFailed) this.log.warn('LS 인증 지연 ' + reason(error));
        this.authFailed = true;
      } else {
        this.log.warn('LS 소켓 처리 실패 ' + reason(error));
        this.socketFailed = true;
        this.dropSocket();
      }
    } finally {
      this.pumping = false;
    }
  }

  private async poll(tr: TR, day: number) {
    this.busy.add(tr);
    try {
      const rows = await this.client!.rows(tr, this.pages, (error) => {
        this.requestFailures++;
        this.log.warn(tr + ' 추가 페이지 조회 실패 ' + reason(error));
      });
      if (!this.timer || day !== this.day) return;
      if (tr === masterTr) {
        for (const row of rows) {
          const market = String(row.gubun);
          if (market === '1' || market === '2')
            this.master.set(symbol(row.shcode), market === '1' ? 'KOSPI' : 'KOSDAQ');
        }
        if (!this.master.size) throw new Error('Empty stock list');
      } else {
        this.lastRest = second();
        this.pools.set(tr, { rows, time: this.lastRest });
      }
      this.reconcile();
      this.failed.delete(tr);
      this.retry.set(tr, second() + (tr === masterTr ? 21600 : tr === 't1463' ? 30 : 10));
    } catch (error) {
      if (!this.timer || day !== this.day) return;
      this.requestFailures++;
      if (!this.failed.has(tr)) this.log.warn(tr + ' 시세 수집 지연 ' + reason(error));
      this.failed.add(tr);
      this.retry.set(tr, second() + 20);
    } finally {
      this.busy.delete(tr);
    }
  }

  // Interleave lists so one REST result cannot monopolize the subscriptions.
  private reconcile() {
    const chosen = this.candidates.choose(
      this.pools,
      this.master,
      second(),
      this.limit,
      this.grace,
    );
    for (const code of this.tracks.keys())
      if (!chosen.has(code)) {
        this.event('exit', this.tracks.get(code)!, second());
        this.tracks.delete(code);
        this.charts.remove(code);
      }
    for (const [code, { row, time }] of chosen) {
      let track = this.tracks.get(code);
      if (!track) {
        track = {
          code,
          name: String(row.hname ?? code).trim(),
          market: this.master.get(code)!,
          ticks: [],
          admission: { id: ++this.admissionId, at: second() },
        };
        this.charts.restore(track, second());
        this.event('enter', track, second());
        this.tracks.set(code, track);
      }
      const price = numberField(row.price);
      if (price && price > 0) {
        track.quote = {
          time,
          price,
          change: numberField(row.diff),
          volume: null,
          previous: null,
          power: null,
          value: null,
        };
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
      if (!this.sent.size) this.subscribedAt = second();
      this.sent.add(code);
      const track = this.tracks.get(code)!;
      if (track.admission) track.admission.subscribed = second();
      this.event('subscribe', track, second());
      if (++batch >= 4) break;
    }
  }

  private dropSocket() {
    const old = this.ws;
    this.ws = undefined;
    this.sent.clear();
    if (!old) return;
    if (this.timer) this.reconnects++;
    old.close();
    this.retrySocket = second() + 4;
    // Do not interpolate returns across the disconnected interval.
    for (const t of this.tracks.values()) {
      if (t.ticks.length) t.day?.push([t.ticks.at(-1)!.time + 1, null]);
      if (t.ticks.length) t.interruptedAt = second();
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
      if (ws !== this.ws) return;
      if (!this.socketFailed) this.log.warn('LS 소켓 연결 종료');
      this.socketFailed = true;
      this.dropSocket();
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
          this.log.log('LS 계좌 유형 확인, 모의투자 서버로 전환');
          this.paper = true;
          this.dropSocket();
          this.retrySocket = 0;
          return;
        }
        const code = /^\d{1,8}$/.test(String(hdr.rsp_cd)) ? hdr.rsp_cd : 'unknown';
        if (String(code) === '10001' || /token|토큰/i.test(String(hdr.rsp_msg))) {
          if (String(code) !== '10001') this.client?.invalidate();
          this.log.warn('LS 소켓 인증 거절 ' + code);
          this.socketFailed = true;
          this.dropSocket();
          this.retrySocket = second() + 30;
          return;
        }
        if (hdr.tr_cd === 'US3') {
          this.tradeRejections++;
          if (this.limit > 60) {
            this.limit = 60;
            this.reconcile();
            this.log.warn('구독 거절로 관찰 한도를 60으로 복원');
          }
          this.log.warn('US3 구독 응답 거절 ' + code);
          this.socketFailed = true;
          this.dropSocket();
        }
        return;
      }
      if (hdr?.rsp_cd != null && /^0+$/.test(String(hdr.rsp_cd))) {
        if (hdr.tr_cd === 'US3') this.tradeReplies++;
      }
      this.lastMessage = second();
      this.socketFailed = false;
      if (!body) return;
      if (hdr?.tr_cd === 'JIF' && ['1', '2', '3', '6'].includes(String(body.jangubun))) {
        const status = String(body.jstatus);
        if (['31', '42', '43', '44'].includes(status)) this.announcedPause = 'auction';
        if (status === '41') this.announcedPause = 'intermission';
        if (status === '58') this.announcedPause = 'closed';
        if (['21', '55', '56'].includes(status)) this.announcedPause = undefined;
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
    if (t.admission && t.admission.firstTrade == null) {
      t.admission.firstTrade = now;
      this.event('trade', t, now);
    }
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
    this.announcedPause = undefined;
  }
}
