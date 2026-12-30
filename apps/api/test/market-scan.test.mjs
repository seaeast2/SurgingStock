import assert from 'node:assert/strict';
import test from 'node:test';
import { LsClient } from '../dist/rankings/ls-client.js';
import { MarketScan, signal } from '../dist/rankings/market-scan.js';
import { LiveService } from '../dist/rankings/live.service.js';

const stock = {
  shcode: '005930', hname: 'sample', gubun: '1', bu12gubun: '01', spac_gubun: 'N', etfgubun: '0',
};
const quote = { price: 10000, volume: 50000, value: 500 };
const clock = t => {
  let now;
  t.mock.method(Date, 'now', () => now * 1000);
  return seconds => now = 10000 + seconds;
};

test('multi-quote requests concatenate codes and share a paced queue across clients', async t => {
  const clients = [1, 2].map(() => {
    const client = new LsClient({ key: 'unused', secret: 'unused' });
    client.bearer = async () => 'test';
    return client;
  });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/stock/market-data'));
    assert.equal(options.headers.tr_cd, 't8407');
    calls.push({ time: performance.now(), ...JSON.parse(options.body).t8407InBlock });
    return Response.json({ rsp_cd: '00000', t8407OutBlock1: [quote] });
  });
  for (const bad of [[], ['00593'], ['00,930'], Array(51).fill('005930')])
    await assert.rejects(clients[0].quotes(bad), /Invalid/);
  const results = await Promise.all(clients.map(c => c.quotes(['005930', '000660'])));
  assert.deepEqual(results, [[quote], [quote]]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].nrec, 2);
  assert.equal(calls[0].shcode, '005930000660');
  assert.ok(calls[1].time - calls[0].time >= 200);
});

test('scan batches unique shares, wraps a partial tail and ignores unrequested or duplicate rows', async t => {
  const at = clock(t);
  const codes = Array.from({ length: 103 }, (_, i) => String(100000 + i * 10));
  const requested = [];
  const client = {
    instruments: async () => [...codes, codes[0], '100005'].map(shcode => ({ ...stock, shcode })),
    quotes: async batch => {
      requested.push(...batch);
      return [...batch, batch[0], '000000'].map(shcode => ({ shcode, ...quote }));
    },
  };
  const scan = new MarketScan(() => {}, assert.fail);
  for (let i = 0; i < 4; i++) await scan.tick(client, at(i));
  assert.deepEqual(requested, [...codes, ...codes.slice(0, 50)]);
  assert.equal(scan.stats.sweeps, 1);
  assert.equal(scan.stats.quotes, 153);
  assert.equal(scan.stats.universe, 103);
});

test('slow requests cannot overlap or restore candidates after reset', async t => {
  const at = clock(t);
  const scan = new MarketScan(() => {}, assert.fail);
  let finish, calls = 0;
  const client = {
    instruments: async () => [stock],
    quotes: () => new Promise(resolve => { calls++; finish = resolve; }),
  };
  const request = scan.tick(client, at(0));
  await scan.tick(client, at(1));
  assert.equal(calls, 1);
  scan.reset();
  finish([{ ...stock, ...quote }]);
  await request;
  assert.equal(scan.stats.quotes, 0);
  assert.equal(scan.started, false);
});

test('bad batches back off and leave later symbols reachable', async t => {
  const at = clock(t);
  const scan = new MarketScan(() => {}, () => {});
  const client = {
    instruments: async () => Array.from({ length: 51 }, (_, i) =>
      ({ ...stock, shcode: String(100000 + 10 * i) })),
    quotes: async codes => codes.length === 50 ? [] : [{ shcode: codes[0], ...quote }],
  };
  await scan.tick(client, at(0));
  assert.ok(scan.delayed);
  await scan.tick(client, at(4));
  assert.equal(scan.stats.batches, 0);
  await scan.tick(client, at(5));
  assert.equal(scan.stats.quotes, 1);
  assert.equal(scan.delayed, false);
});

test('price, liquidity and acceleration must coincide even with uneven sweep times', () => {
  const series = [
    { time: 0, price: 1000, volume: 100, value: 500e6 },
    { time: 50, price: 1000, volume: 200, value: 501e6 },
    { time: 120, price: 1007, volume: 400, value: 502e6 },
  ];
  assert.equal(signal(series), 0); // 200 over 70 seconds vs 100 over 50
  series[2].volume = 480;
  assert.ok(signal(series) >= 1);
  series[2].price = 1006;
  assert.equal(signal(series), 0);
  series[2].price = 1010;
  series[2].value = 499e6;
  assert.equal(signal(series), 0);
  series[2].value = 505e6;
  series[2].volume = 300;
  assert.ok(signal(series) >= 1);
  assert.equal(signal(series.slice(1)), 0);
});

test('a scan-only hit enters the shared watchlist after status checks, never as a trade', async t => {
  const at = clock(t);
  const feed = new LiveService();
  feed.grace = 0;
  const stocks = [stock, { ...stock, shcode: '100000' }, { ...stock, shcode: '200000' }];
  for (const s of stocks) feed.master.set(s.shcode, 'KOSPI');
  let i = 0;
  const client = {
    instruments: async () => stocks,
    quotes: async () => stocks.map(s => ({
      ...s, ...quote, price: i >= 120 ? 10100 : 10000,
      volume: 50000 + i + Math.max(0, i - 60) * 2,
    })),
    tradingInfo: async code => ({
      info2: code === '100000' ? '관리' : '', info3: code === '200000' ? '거래정지' : '',
    }),
  };
  for (i = 0; i <= 120; i += 20) await feed.scan.tick(client, at(i));
  assert.equal(feed.tracks.size, 0);
  for (i = 121; i < 124; i++) await feed.scan.tick(client, at(i));
  assert.deepEqual([...feed.tracks.keys()], ['005930']);
  assert.deepEqual(feed.tracks.get('005930').ticks, []);
  assert.equal(feed.tracks.get('005930').quote, undefined);
  assert.equal(feed.discoveryStats().onlyScan, 1);
  assert.equal(feed.firstDiscovery('005930'), 10120);
  client.quotes = async () => [{ ...stock, ...quote, volume: 10 }];
  await feed.scan.tick(client, at(130));
  assert.equal(feed.tracks.size, 0);
});

test('long gaps and decreasing cumulative totals cannot generate a new surge', async t => {
  const at = clock(t);
  const scan = new MarketScan(() => {}, assert.fail);
  let q = { ...stock, ...quote };
  const client = { instruments: async () => [stock], quotes: async () => [q] };
  for (const time of [0, 30, 60, 90]) {
    q.volume++;
    await scan.tick(client, at(time));
  }
  q.value--;
  await scan.tick(client, at(100));
  assert.equal(scan.history.get(stock.shcode).length, 1);
  await scan.tick(client, at(115));
  await scan.tick(client, at(170));
  assert.equal(scan.history.get(stock.shcode).length, 1);
});

test('three-minute turnover can qualify without a one-minute volume spike', () => {
  const series = Array.from({ length: 13 }, (_, i) => ({
    time: i * 30,
    volume: 1000 + i * 100,
    price: i < 7 ? 10000 : 10150,
    value: 500e6 + i * 2e6 + Math.max(i - 6, 0) * 1e6,
  }));
  assert.equal(signal(series), 1);
  assert.equal(signal(series.slice(1)), 0);
});

test('a failed status check stays out of the pool until recovery and stale hits expire', async t => {
  const at = clock(t);
  const published = [];
  const scan = new MarketScan(rows => published.push(rows), () => {});
  let i = 0, checks = 0;
  const client = {
    instruments: async () => [stock],
    quotes: async () => [{
      ...stock, ...quote, price: i >= 120 ? 10100 : 10000,
      volume: 50000 + i + Math.max(0, i - 60) * 2,
    }],
    tradingInfo: async () => ++checks === 1 ? {} : { info2: '', info3: '' },
  };
  for (i = 0; i <= 120; i += 20) await scan.tick(client, at(i));
  await scan.tick(client, at(121));
  assert.equal(scan.delayed, true);
  assert.equal(published.length, 0);
  await scan.tick(client, at(125));
  assert.equal(checks, 1);
  await scan.tick(client, at(126));
  assert.equal(checks, 2);
  assert.equal(scan.delayed, false);
  assert.equal(published.at(-1)[0].shcode, stock.shcode);
  await scan.tick(client, at(180));
  assert.deepEqual(published.at(-1), []);
});
