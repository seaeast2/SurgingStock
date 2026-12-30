import { setTimeout as wait } from 'node:timers/promises';
import { symbol, type Fields, type LsClient } from './ls-client.js';
import type { Snapshot } from './model.js';

const second = () => Math.floor(Date.now() / 1000);

// Condition hits lack the exclusion flags supplied to the three ranking requests.
// Admit only confirmed domestic common shares and check trading status separately.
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

export class ConditionSearch {
  private readonly index = process.env.LS_CONDITION_INDEX?.trim();
  private readonly user = process.env.LS_USER_ID?.trim();
  private readonly name = process.env.LS_CONDITION_NAME?.trim();
  status: NonNullable<Snapshot['search']> =
    this.index || (this.user && this.name) ? 'connecting' : 'off';
  private session?: { client: LsClient; index: string; key: string };
  private generation = 0;
  private confirmed = false;
  private confirmBy = 0;
  // Only aggregated counts are exposed to the local comparison tool.
  readonly counts = {
    registrations: 0, releases: 0, acknowledgements: 0, initialRows: 0,
    entries: 0, reentries: 0, exits: 0, failures: 0, releaseFailures: 0,
  };
  private retryAt = 0;
  private working = false;
  private readonly names = new Map<string, string>();
  private readonly hits = new Map<string, Fields>();
  private readonly approved = new Map<string, Fields>();
  private readonly nextCheck = new Map<string, number>();
  private touched?: Set<string>;
  private release = Promise.resolve();

  constructor(
    private readonly publish: (rows: Fields[]) => void,
    private readonly warn: (message: string) => void,
  ) {}

  async tick(client: LsClient, send: (key: string) => void) {
    if (this.status === 'off' || this.working || second() < this.retryAt) return;
    const generation = this.generation;
    this.working = true;
    try {
      if (this.session && !this.confirmed && second() >= this.confirmBy)
        throw new Error('AFR acknowledgement timeout');
      if (!this.session) {
        await this.release;
        if (generation !== this.generation) return;
        const index = this.index || (await client.conditionIndex(this.user!, this.name!));
        if (generation !== this.generation) return;
        const stocks = await client.instruments();
        if (generation !== this.generation) return;
        this.names.clear();
        for (const stock of stocks)
          if (commonShare(stock)) this.names.set(symbol(stock.shcode), String(stock.hname));
        if (!this.names.size) throw new Error('No common shares');
        const key = await client.registration(index);
        this.counts.registrations++;
        const session = { client, index, key };
        if (generation !== this.generation) {
          await this.unregister(session);
          return;
        }
        this.session = session;
        this.confirmBy = second() + 15;
        this.touched = new Set();
        send(key);
        const rows = await client.conditionRows(index);
        if (generation !== this.generation) return;
        this.counts.initialRows += rows.length;
        for (const row of rows) {
          const code = symbol(row.shcode);
          if (!this.touched?.has(code)) this.enter(code);
        }
        this.touched = undefined;
        if (this.confirmed) this.status = 'active';
      }
      if (!this.confirmed) return;
      // Process one check per pump pass, giving new hits priority over refreshes.
      const now = second();
      const entries = [...this.hits.entries()];
      const hit =
        entries.find(([c]) => !this.nextCheck.has(c)) ??
        entries.find(([c]) => this.nextCheck.get(c)! <= now);
      if (!hit) return;
      const [code, row] = hit;
      this.nextCheck.set(code, second() + 60);
      const info = await client.tradingInfo(code);
      if (generation !== this.generation || this.hits.get(code) !== row) return;
      if (!info || info.info2 == null || info.info3 == null)
        throw new Error('Missing issue status');
      if (/관리|정지/.test(String(info.info2) + String(info.info3))) this.approved.delete(code);
      else this.approved.set(code, row);
      this.publish([...this.approved.values()].reverse());
    } catch {
      if (generation === this.generation) this.fail();
    } finally {
      this.working = false;
    }
  }

  private enter(code: string) {
    const name = this.names.get(code);
    if (name && !this.hits.has(code))
      this.hits.set(code, { shcode: code, hname: name, detectedAt: second() });
  }

  acknowledge(key: unknown) {
    if (!this.session || (key && String(key).trim() !== this.session.key)) return false;
    if (!this.confirmed) this.counts.acknowledgements++;
    this.confirmed = true;
    // Never report active until both the initial list and the socket are ready.
    if (!this.touched) this.status = 'active';
    return true;
  }

  event(key: unknown, body: Fields) {
    const code = symbol(body.gsCode);
    const flag = String(body.gsJobFlag ?? '').trim();
    if (!/^[0-9A-Z]{6}$/.test(code) || !['N', 'R', 'O'].includes(flag)) return;
    if (!this.acknowledge(key)) return;
    this.touched?.add(code);
    if (flag === 'N') this.counts.entries++;
    if (flag === 'R') this.counts.reentries++;
    if (flag === 'N' || flag === 'R') this.enter(code);
    if (flag === 'O') {
      this.counts.exits++;
      this.hits.delete(code);
      this.nextCheck.delete(code);
      if (this.approved.delete(code)) this.publish([...this.approved.values()].reverse());
    }
  }

  private async unregister({
    client,
    index,
    key,
  }: {
    client: LsClient;
    index: string;
    key: string;
  }) {
    try {
      await wait(1100);
      await client.registration(index, key);
      this.counts.releases++;
      await wait(1100);
    } catch {
      this.counts.releaseFailures++;
      this.warn('LS 조건검색 등록 해제 확인 실패');
    }
  }

  stop() {
    this.generation++;
    if (this.session) this.release = this.unregister(this.session);
    this.session = undefined;
    this.confirmed = false;
    this.touched = undefined;
    this.nextCheck.clear();
    this.names.clear();
    this.hits.clear();
    if (this.approved.size) {
      this.approved.clear();
      this.publish([]);
    }
    if (this.status !== 'off') this.status = 'connecting';
    return this.release;
  }

  fail() {
    if (this.status === 'off') return;
    void this.stop();
    this.counts.failures++;
    this.status = 'fallback';
    this.retryAt = second() + 60;
    this.warn('LS 조건검색 연결 지연. 순위 목록으로 관찰을 계속합니다.');
  }
}
