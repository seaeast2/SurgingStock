import assert from 'node:assert/strict';
import test from 'node:test';
import { rank, append } from '../dist/rankings/engine.js';
import { defaults, parseFilters } from '../dist/rankings/model.js';
import { demoFrame } from '../dist/rankings/demo.js';
import { Candidates } from '../dist/rankings/candidates.js';
import { ConditionSearch, commonShare } from '../dist/rankings/condition-search.js';
import { LiveService, turnover } from '../dist/rankings/live.service.js';
import { LsClient, perSecond } from '../dist/rankings/ls-client.js';

const now = Date.UTC(2026, 11, 29, 2) / 1000;
function stock(code, gain, volume, value, power, base = 100) {
  const ticks = [];
  for (let i = 0; i <= 6; i++) {
    ticks.push({
      time: now - 360 + i * 60,
      price: i === 6 ? 100 + gain : i === 1 ? 99 : 100,
      volume: i === 6 ? 500 + volume * 100 : i * 100,
      value: i === 6 ? base * (5 + value) : i * base,
      power: i === 6 ? 100 + power : 100,
      change: gain,
      previous: 100,
    });
  }
  return { code, name: code, market: 'KOSPI', ticks };
}
function run(tracks, options = {}, focus) {
  return rank(
    { tracks, time: now, asOf: now, cycle: 1, source: 'demo', status: 'ready' },
    { ...defaults, mode: 'composite', ...options },
    1,
    focus,
  );
}
const strong = stock('100000', 4, 4, 4, 40);
const middle = stock('200000', 2, 2, 2, 20);
const weak = stock('300000', 1, 1, 1, 10);

test('midrank, zero points, a sole eligible stock, tied values and missing samples', () => {
  const frame = run([weak, strong, middle, stock('400000', -2, 5, 5, 50)]);
  assert.deepEqual(
    frame.items.map((r) => r.score),
    [100, 50, 0],
  );
  assert.equal(frame.compared, 3);
  assert.equal(frame.unit, '점');
  assert.equal(run([middle]).items[0].score, 50);
  assert.deepEqual(
    run([strong, { ...strong, code: '000010' }]).items.map((r) => r.score),
    [50, 50],
  );
  const split = run([strong, stock('400000', 4, 2, 2, 20), weak]);
  assert.deepEqual(
    split.items.map((r) => r.score),
    [93.75, 56.25, 0],
  );
  const invalid = structuredClone(middle);
  for (const t of invalid.ticks.slice(0, -1)) t.volume = 0;
  assert.equal(run([invalid]).pending, 1);
  assert.equal(run([invalid]).items.length, 0);
  assert.equal(run([{ ...middle, ticks: middle.ticks.slice(1) }]).pending, 1);
});

test('ties break by one-minute return, then won, then code; compare before taking top 10', () => {
  const higher = stock('200000', 2, 1, 1, 10);
  const lower = stock('100000', 1, 2, 2, 5);
  assert.equal(run([higher, lower]).items[0].code, higher.code);
  const large = stock('300000', 2, 1, 1, 10, 200);
  const small = stock('100000', 2, 1, 1, 10, 100);
  assert.equal(run([small, large]).items[0].code, large.code);
  assert.equal(run([small, { ...small, code: '000010' }]).items[0].code, '000010');
  const many = run(
    Array.from({ length: 11 }, (_, i) => stock(String(i), i + 1, i + 1, i + 1, i + 1)),
  );
  assert.equal(many.compared, 11);
  assert.equal(many.items[9].score, 10);
});

test('floor uses won, not the existing value trigger; no mutation between viewers', () => {
  for (const mode of ['surge', 'composite']) {
    const gate = (amount) => run([strong, middle], { mode, minTurnover: amount, won: 100000 });
    assert.equal(gate(200).items.length, 2);
    assert.equal(gate(201).belowMinimum, 1);
    assert.equal(gate(201).items.length, 1);
    assert.equal(gate(0).items.length, 2);
    const missing = structuredClone(strong);
    missing.ticks.at(-1).value = null;
    const result = run([missing], { mode, minTurnover: 1 });
    assert.equal(result.pending, 1);
    assert.equal(result.belowMinimum, 0);
    assert.equal(run([missing], { mode }).items.length, mode === 'surge' ? 1 : 0);
  }
  assert.equal(run([strong], { mode: 'day', minTurnover: 401 }).items.length, 1);
  assert.equal(parseFilters({ minTurnover: '-1' }).minTurnover, 0);
  assert.equal(turnover({ value: 90, w_avrg: 123456 }, 10000), null);
  assert.equal(turnover({ value: 100, w_avrg: 10000 }, 10000), 100000000);
  assert.equal(run([strong, middle], {}, middle.code).chart.code, middle.code);
});

test('history across a disconnection, day boundary or cumulative reset is discarded', () => {
  for (const patch of [{ time: now + 61 }, { time: now + 86400 }, { value: 0 }, { volume: 0 }]) {
    const track = structuredClone(strong);
    append(track, { ...track.ticks.at(-1), time: now + 1, ...patch });
    assert.equal(track.ticks.length, 1);
  }
  const feed = new LiveService();
  feed.ws = { close() {} };
  feed.tracks.set(strong.code, structuredClone(strong));
  feed.dropSocket();
  assert.equal(feed.tracks.get(strong.code).ticks.length, 0);
});

test('candidate sources deduplicate, keep the first time, survive exits and expire', () => {
  const ledger = new Candidates();
  const market = new Map([
    [strong.code, 'KOSPI'],
    [weak.code, 'KOSDAQ'],
  ]);
  const rows = [{ shcode: strong.code }];
  const pools = new Map([['AFR', { time: 5, rows }]]);
  const choose = (t) => ledger.choose(pools, market, t, 2, 15);
  assert.equal(choose(5).size, 1);
  pools.set('t1441', { time: 10, rows: [...rows, { shcode: weak.code }] });
  assert.equal(choose(10).size, 2);
  pools.delete('AFR');
  assert.equal(choose(11).size, 2);
  pools.clear();
  assert.equal(choose(12).size, 2);
  pools.set('AFR', { time: 14, rows });
  assert.equal(choose(14).size, 2);
  assert.equal(choose(27).size, 1);
  assert.deepEqual(ledger.firstSeen.get(strong.code), { AFR: 5, t1441: 10 });
  ledger.clear();
  assert.equal(ledger.firstSeen.size, 0);
});

test('capacity leaves room for a fresh condition candidate, with one subscription per symbol', () => {
  const feed = new LiveService();
  feed.limit = 10;
  const rows = Array.from({ length: 70 }, (_, i) => ({ shcode: String(100000 + i) }));
  for (const r of rows) feed.master.set(r.shcode, 'KOSPI');
  feed.pools.set('t1441', { rows, time: now });
  feed.reconcile();
  feed.pools.set('AFR', { rows: [rows[60], rows[0]], time: now });
  feed.reconcile();
  const calls = [];
  feed.send = (_, key) => calls.push(key);
  for (let i = 0; i < 4; i++) feed.sync();
  assert.equal(feed.tracks.size, 10);
  assert.ok(feed.tracks.has(rows[60].shcode));
  assert.equal(calls.length, 10);
  assert.equal(new Set(calls).size, 10);
  feed.limit = 70;
  feed.reconcile();
  assert.equal(feed.tracks.size, 70);
});

test('saved search handles racing events, duplicate hits, rejection and reconnection cleanup', async () => {
  const published = [];
  const registrations = [];
  const base = {
    shcode: '100000',
    hname: 'A',
    spac_gubun: 'N',
    gubun: '1',
    bu12gubun: '01',
    etfgubun: '0',
  };
  for (const edit of [
    { etfgubun: '1' },
    { etfgubun: '2' },
    { spac_gubun: 'Y' },
    { hname: 'A우' },
    { shcode: '100005' },
  ])
    assert.equal(commonShare({ ...base, ...edit }), false);
  const search = new ConditionSearch(
    (rows) => published.push(rows.map((r) => r.shcode)),
    () => {},
  );
  search.index = 'fixture';
  search.status = 'connecting';
  const client = {
    instruments: async () => [base, { ...base, shcode: '200000' }, { ...base, shcode: '300000' }],
    registration: async (_, key) => {
      registrations.push(key);
      return 'key';
    },
    conditionRows: async () => [base, { ...base, shcode: '300000' }],
    tradingInfo: async (code) => ({ info2: code === '300000' ? '관리' : '', info3: '' }),
  };
  const event = (gsCode, gsJobFlag) => search.event('key', { gsCode, gsJobFlag });
  await search.tick(client, () => {
    event('100000', 'O');
    event('200000', 'N');
  });
  assert.deepEqual(published.at(-1), ['200000']);
  event('200000', 'O');
  assert.deepEqual(published.at(-1), []);
  event('A100000', 'R');
  await search.tick(client, () => {});
  await search.tick(client, () => {});
  assert.deepEqual(published.at(-1), ['100000']);
  await search.stop();
  assert.deepEqual(registrations, [undefined, 'key']);
  assert.deepEqual(published.at(-1), []);
  await search.tick(
    {
      instruments: async () => {
        throw Error('offline');
      },
    },
    () => {},
  );
  assert.equal(search.status, 'fallback');
});

test('TR pacing is shared by clients and a failed call still consumes its slot', async (t) => {
  const clients = [1, 2].map(() => {
    const client = new LsClient({ key: 'unused', secret: 'unused' });
    client.bearer = async () => 'test';
    return client;
  });
  assert.deepEqual(perSecond, {
    t8430: 2, t8436: 2, t1102: 10, t1441: 1, t1466: 1, t1463: 1,
    t8452: 1, t1866: 1, t1859: 1, t1860: 1,
  });
  const times = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(options.headers.tr_cd, 't1102');
    times.push(performance.now());
    if (times.length === 1) throw Error('offline');
    return Response.json({ rsp_cd: '00000', t1102OutBlock: { price: 10 } });
  });
  const results = await Promise.allSettled([0, 1, 0].map(i => clients[i].tradingInfo('000010')));
  assert.deepEqual(results.map(r => r.status), ['rejected', 'fulfilled', 'fulfilled']);
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= 100 && times[2] - times[1] >= 100);
});

test('HTTP and LS rate errors block only the affected TR, even with an output array', async (t) => {
  const client = new LsClient({ key: 'unused', secret: 'unused' });
  client.bearer = async () => 'test';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const tr = options.headers.tr_cd;
    calls.push(tr);
    if (tr === 't8436') return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    if (tr === 't1463') return Response.json({
      rsp_cd: '09999', rsp_msg: '초당 조회건수 초과', t1463OutBlock1: [],
    });
    return Response.json({ rsp_cd: '00000', t1441OutBlock1: [] });
  });
  await assert.rejects(client.instruments(), /429/);
  await assert.rejects(client.instruments(), /rate limited/);
  await assert.rejects(client.rows('t1463'), /LS 09999/);
  await assert.rejects(client.rows('t1463'), /rate limited/);
  assert.deepEqual(await client.rows('t1441'), []);
  assert.deepEqual(calls, ['t8436', 't1463', 't1441']);
});

test('empty LS success is not an outage; bad responses fail closed', async (t) => {
  const client = new LsClient({ key: 'unused', secret: 'unused' });
  client.bearer = async () => 'test';
  let body = { rsp_cd: '00000', rsp_msg: '해당자료가 없습니다.' };
  t.mock.method(globalThis, 'fetch', async () => Response.json(body));
  assert.deepEqual(await client.rows('t1466'), []);
  body = { rsp_cd: '99999' };
  await assert.rejects(client.rows('t1466'));
});

test('all nine modes remain selectable with identical source data', () => {
  for (const mode of [
    'surge',
    'day',
    'yesterday',
    'price',
    'volume',
    'value',
    'power',
    'multi',
    'composite',
  ]) {
    const frame = rank(demoFrame(10, false), parseFilters({ mode }), 1);
    assert.equal(frame.settings.mode, mode);
    assert.ok(frame.items.length > 0, mode);
  }
});

test('saved search REST operations use the configured name and release only their own alert', async (t) => {
  const client = new LsClient({ key: 'unused', secret: 'unused' });
  client.bearer = async () => 'test';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/stock/item-search'));
    const tr = options.headers.tr_cd;
    const params = JSON.parse(options.body)[tr + 'InBlock'];
    calls.push(params);
    if (tr === 't1866')
      return Response.json({
        t1866OutBlock: { cont: '0' },
        t1866OutBlock1: [{ query_index: 'abc', query_name: 'Sample' }],
      });
    if (tr === 't1859') return Response.json({ t1859OutBlock1: [{ shcode: '000010' }] });
    return Response.json({
      t1860OutBlock: { sResultFlag: 'S', sAlertNum: params.sFlag === 'E' ? 'alert' : '' },
    });
  });
  const idx = await client.conditionIndex('demo', 'Sample');
  assert.equal(idx, 'abc');
  const key = await client.registration(idx);
  assert.equal((await client.conditionRows(idx))[0].shcode, '000010');
  await client.registration(idx, key);
  assert.equal(calls[1].sFlag, 'E');
  assert.equal(calls[3].sFlag, 'D');
  assert.equal(calls[3].sAlertNum, 'alert');
  await assert.rejects(client.conditionIndex('demo', 'missing'));
});

test('condition outage keeps board subscriptions, including a stock also found by search', async () => {
  const feed = new LiveService();
  feed.master.set(strong.code, 'KOSPI');
  const rows = [{ shcode: strong.code, price: 11000, diff: 10 }];
  feed.pools.set('t1441', { time: now, rows });
  feed.pools.set('AFR', { time: now - 5, rows });
  feed.reconcile();
  assert.equal(feed.discoveryStats().medianLeadSec, 5);
  feed.search.status = 'active';
  feed.search.approved.set(strong.code, rows[0]);
  feed.search.warn = () => {};
  feed.search.fail();
  assert.equal(feed.search.status, 'fallback');
  assert.equal(feed.tracks.size, 1);
  assert.equal(feed.tracks.get(strong.code).quote.price, 11000);
  assert.equal(feed.failed.size, 0);
  assert.equal(feed.firstDiscovery(strong.code), now - 5);
});
