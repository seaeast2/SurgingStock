import { numberField, symbol, type Fields, type LsClient } from './ls-client.js';

const second = () => Math.floor(Date.now() / 1000);
const maxGap = 45;

export function commonShare(row: Fields) {
  return (
    /^[0-9A-Z]{5}0$/.test(symbol(row.shcode)) &&
    ['1', '2'].includes(String(row.gubun)) &&
    String(row.bu12gubun).trim() === '01' &&
    String(row.spac_gubun).trim() === 'N' &&
    !['1', '2'].includes(String(row.etfgubun).trim()) &&
    !/우[BC]?$/i.test(String(row.hname ?? '').trim())
  );
}

export type Sample = { time: number; price: number; volume: number; value: number };
type Hit = {
  code: string;
  name: string;
  detectedAt: number;
  lastSignal: number;
  strength: number;
  checkedAt?: number;
  allowed?: boolean;
};

// Quotes are asynchronous snapshots. Never feed them into the US3 trade series.
export function signal(history: Sample[]) {
  if (!history.length) return 0;
  const current = history.at(-1)!;
  if (current.price < 1000 || current.value < 500_000_000) return 0;
  function near(seconds: number) {
    const target = current.time - seconds;
    let nearest: Sample | undefined;
    for (const item of history) {
      const distance = Math.abs(item.time - target);
      if (distance <= 15 && (!nearest || distance < Math.abs(nearest.time - target)))
        nearest = item;
    }
    return nearest;
  }
  function gain(seconds: number) {
    const before = near(seconds);
    return before ? (100 * (current.price - before.price)) / before.price : 0;
  }
  // Compare rates, since a sweep rarely lasts an exact multiple of one minute.
  function growing(seconds: number, multiple: number) {
    const middle = near(seconds), first = near(seconds * 2);
    if (!middle || !first) return false;
    return (['volume', 'value'] as const).some(key => {
      const last = (current[key] - middle[key]) / (current.time - middle.time);
      const prior = (middle[key] - first[key]) / (middle.time - first.time);
      return prior > 0 && last >= prior * multiple;
    });
  }
  const strength = Math.max(gain(30) / 0.5, gain(60) / 0.7, gain(180) / 1.5);
  return strength >= 1 && (growing(60, 2) || growing(180, 1.5)) ? strength : 0;
}

export class MarketScan {
  private codes: string[] = [];
  private offset = 0;
  private readonly history = new Map<string, Sample[]>();
  private readonly hits = new Map<string, Hit>();
  private busy = false;
  private checking = false;
  private nextBatch = 0;
  private nextCheck = 0;
  private previous = '';
  private sweepStart = 0;
  private generation = 0;
  private quoteFailed = false;
  private checkFailed = false;
  readonly stats = { universe: 0, batches: 0, quotes: 0, sweeps: 0, lastSweepSeconds: 0, failures: 0 };

  constructor(
    private readonly publish: (rows: Fields[]) => void,
    private readonly warn: (tr: string, error: unknown) => void,
  ) {}

  evidence(code: string, now: number) {
    const series = this.history.get(code);
    const last = series?.at(-1);
    if (!series || !last || last.time > now || now - last.time > maxGap) return;
    const hit = this.hits.get(code);
    const strength = hit && now - hit.lastSignal <= maxGap ? hit.strength : 0;
    return { last, count: series.length, strength };
  }

  get started() {
    return this.busy || this.codes.length > 0 || this.quoteFailed;
  }

  get delayed() {
    return this.quoteFailed || this.checkFailed;
  }

  reset() {
    this.generation++;
    this.codes = [];
    this.history.clear();
    this.hits.clear();
    const published = this.previous;
    this.previous = '';
    this.offset = this.nextBatch = this.nextCheck = this.sweepStart = 0;
    this.quoteFailed = this.checkFailed = false;
    this.stats.universe = 0;
    if (published) this.publish([]);
  }

  // Called by the singleton pump. One outstanding batch and one status check at most.
  async tick(client: LsClient, now: number) {
    this.refresh(now);
    if (!this.checking && now >= this.nextCheck) void this.check(client, now);
    if (this.busy || now < this.nextBatch) return;
    this.busy = true;
    const generation = this.generation;
    try {
      if (!this.codes.length) {
        const rows = await client.instruments();
        if (generation !== this.generation) return;
        this.codes = [...new Set(rows.filter(commonShare).map(row => symbol(row.shcode)))];
        if (!this.codes.length) throw new Error('Empty stock list');
        this.stats.universe = this.codes.length;
      }
      if (!this.offset) this.sweepStart = Date.now();
      const batch = this.codes.slice(this.offset, this.offset + 50);
      const rows = await client.quotes(batch);
      if (generation !== this.generation) return;
      const time = second();
      const pending = new Set(batch);
      let valid = 0;
      for (const row of rows) {
        const code = symbol(row.shcode);
        if (pending.delete(code) && this.record(code, row, time)) valid++;
      }
      if (!valid) throw new Error('Empty quote batch');
      this.stats.batches++;
      this.stats.quotes += valid;
      this.quoteFailed = false;
      this.offset += batch.length;
      if (this.offset >= this.codes.length) {
        this.offset = 0;
        this.stats.sweeps++;
        this.stats.lastSweepSeconds = (Date.now() - this.sweepStart) / 1000;
      }
      this.refresh(time);
    } catch (error) {
      if (generation !== this.generation) return;
      this.stats.failures++;
      if (!this.quoteFailed) this.warn(this.codes.length ? 't8407' : 't8436', error);
      this.quoteFailed = true;
      this.nextBatch = second() + 5;
      // A bad batch must not starve the remaining symbols.
      if (this.codes.length) {
        this.offset += 50;
        if (this.offset >= this.codes.length) this.offset = 0;
      }
    } finally {
      this.busy = false;
    }
  }

  private record(code: string, row: Fields, time: number) {
    const price = numberField(row.price), volume = numberField(row.volume);
    const millions = numberField(row.value);
    if (!price || price < 0 || volume === null || volume < 0 || millions === null || millions < 0)
      return false;
    const value = millions * 1_000_000;
    const series = this.history.get(code) ?? [];
    const last = series.at(-1);
    if (last && (time - last.time > maxGap || time < last.time ||
        volume < last.volume || value < last.value)) {
      series.length = 0;
      this.hits.delete(code);
    }
    if (series.at(-1)?.time === time) series.pop();
    while (series.length && series[0].time < time - 375) series.shift();
    series.push({ time, price, volume, value });
    this.history.set(code, series);
    const strength = signal(series);
    if (strength) {
      const existing = this.hits.get(code);
      if (existing) Object.assign(existing, { strength, lastSignal: time });
      else this.hits.set(code, {
        code, name: String(row.hname ?? code).trim(), strength, detectedAt: time, lastSignal: time,
      });
    }
    return true;
  }

  private async check(client: LsClient, now: number) {
    // New candidates should not queue behind a burst of status renewals.
    const hits = [...this.hits.values()];
    const hit = hits.find(h => h.checkedAt == null) ??
      hits.find(h => now - h.checkedAt! >= 60);
    if (!hit) return;
    this.checking = true;
    try {
      const info = await client.tradingInfo(hit.code);
      if (this.hits.get(hit.code) !== hit) return;
      if (info?.info2 == null || info.info3 == null) throw new Error('Missing issue status');
      hit.checkedAt = second();
      hit.allowed = !/관리|정지/.test(String(info.info2) + String(info.info3));
      this.checkFailed = false;
      this.refresh(hit.checkedAt);
    } catch (error) {
      if (this.hits.get(hit.code) !== hit) return;
      this.stats.failures++;
      if (!this.checkFailed) this.warn('t1102', error);
      this.checkFailed = true;
      this.nextCheck = second() + 5;
      hit.allowed = false;
      hit.checkedAt = undefined;
      // Move the failed check behind the other candidates.
      this.hits.delete(hit.code);
      this.hits.set(hit.code, hit);
      this.refresh(second());
    } finally {
      this.checking = false;
    }
  }

  private refresh(now: number) {
    const approved: Hit[] = [];
    for (const [code, hit] of this.hits) {
      // Give a newly subscribed symbol time to build six minutes of trade history.
      const latest = this.history.get(code)?.at(-1);
      if (!latest || now - latest.time > maxGap || now - hit.lastSignal > 420)
        this.hits.delete(code);
      else if (hit.allowed && hit.checkedAt != null && now - hit.checkedAt < 75)
        approved.push(hit);
    }
    if (!this.hits.size) this.checkFailed = false;
    approved.sort((a, b) => b.lastSignal - a.lastSignal || b.strength - a.strength);
    const key = approved.map(h => h.code).join(',');
    if (key === this.previous) return;
    this.previous = key;
    this.publish(approved.map(h => ({ shcode: h.code, hname: h.name, detectedAt: h.detectedAt })));
  }
}
