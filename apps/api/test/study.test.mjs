import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LsClient } from '../dist/rankings/ls-client.js';
import { LiveService } from '../dist/rankings/live.service.js';
import { ConditionSearch } from '../dist/rankings/condition-search.js';
import { rank } from '../dist/rankings/engine.js';
import { defaults } from '../dist/rankings/model.js';
import { demoFrame } from '../dist/rankings/demo.js';
import { captureLoad, recorder, readCapture, replayer } from '../../../scripts/ranking-replay.mjs';
import { comparison, volumeValueCorrelation } from '../../../scripts/ranking-metrics.mjs';

test('t1866 skips groups, keeps leading zeros across pages, rejects ambiguous names', async t => {
  const client = new LsClient({ key: 'test', secret: 'test' });
  client.bearer = async () => 'mock';
  const pages = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { cont_key: key } = JSON.parse(options.body).t1866InBlock;
    pages.push(key);
    return Response.json({
      rsp_cd: '00000',
      t1866OutBlock: { cont: key ? '0' : '1', cont_key: 'next' },
      t1866OutBlock1: [
        { group_name: 'test' },
        { query_index: key ? '002' : '001', query_name: ' Volume ', group_name: 'test' },
      ],
    });
  });
  const rows = await client.conditions('user');
  assert.deepEqual(pages, ['', 'next']);
  assert.deepEqual(rows.map(r => r.index), ['001', '002']);
  client.conditions = async () => rows;
  await assert.rejects(client.conditionIndex('user', 'Volume'), /ambiguous/);
});

test('additional page failures preserve first page and signal the specific failure', async t => {
  const client = new LsClient({ key: 'test', secret: 'test' });
  client.bearer = async () => 'mock';
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    requests.push(options.headers.tr_cont);
    if (requests.length === 2) return new Response(null, { status: 429 });
    return Response.json({
      rsp_cd: '00000', t1441OutBlock: { idx: 50 }, t1441OutBlock1: [{ shcode: '100000' }],
    }, { headers: { tr_cont: 'Y', tr_cont_key: 'next' } });
  });
  let failure;
  const rows = await client.rows('t1441', 3, error => { failure = error; });
  assert.deepEqual(requests, ['N', 'Y']);
  assert.deepEqual(rows, [{ shcode: '100000' }]);
  assert.equal(failure.message, 't1441 HTTP 429');
});

function searchFixture() {
  const search = new ConditionSearch(() => {}, () => {});
  search.index = 'private';
  search.status = 'connecting';
  const stock = {
    shcode: '100000', gubun: '1', bu12gubun: '01', spac_gubun: 'N', etfgubun: '0',
  };
  const client = {
    instruments: async () => [stock],
    registration: async () => 'alert',
    conditionRows: async () => [stock],
    tradingInfo: async () => ({ info2: '', info3: '' }),
  };
  return { search, client };
}

test('AFR requires acknowledgement and initial list, accepts matching events, releases once', async () => {
  const { search, client } = searchFixture();
  await search.tick(client, () => {});
  assert.equal(search.status, 'connecting');
  assert.equal(search.approved.size, 0);
  assert.equal(search.acknowledge('wrong'), false);
  assert.equal(search.acknowledge('alert'), true);
  assert.equal(search.status, 'active');
  await search.tick(client, () => {});
  assert.equal(search.approved.size, 1);
  for (const flag of ['O', 'R', 'N']) search.event('alert', { gsCode: 'A100000', gsJobFlag: flag });
  await search.stop();
  assert.deepEqual(search.counts, {
    registrations: 1, releases: 1, acknowledgements: 1, initialRows: 1,
    entries: 1, reentries: 1, exits: 1, failures: 0, releaseFailures: 0,
  });
});

test('missing AFR acknowledgement times out and falls back to boards', async () => {
  const { search, client } = searchFixture();
  await search.tick(client, () => {});
  search.confirmBy = 0;
  await search.tick(client, () => {});
  assert.equal(search.status, 'fallback');
  assert.equal(search.counts.failures, 1);
  assert.equal(search.approved.size, 0);
  await search.stop();
});

const a = '100000', b = '200000', c = '300000';
const pools = [
  ['t1441', 10, [[a, 'KOSPI'], [b, 'KOSDAQ']]],
  ['AFR', 10, [[c, 'KOSPI', 5]]],
];
function sample(now, overrides = {}) {
  return {
    now, i: now - 10, cycle: 1, status: 'ready', limit: 3, grace: 15,
    observed: [a, b, c], changes: [[a, { time: now, price: 10, volume: now }]],
    ...overrides,
  };
}

test('replay uses only available ticks and resets on gaps or a new socket cycle', () => {
  const replay = replayer({ limit: 3 });
  const first = replay.frame(sample(10, { pools }));
  assert.equal(first.tracks.length, 3);
  assert.equal(replay.first(c), 5);
  replay.frame(sample(11, { observed: [b, c], changes: [] }));
  assert.equal(replay.coverage.missing, 1);
  const ticks = frame => frame.tracks.find(t => t.code === a).ticks;
  assert.equal(ticks(replay.frame(sample(12))).length, 1);
  assert.equal(ticks(replay.frame(sample(13))).length, 2);
  assert.equal(ticks(replay.frame(sample(14, { cycle: 2 }))).length, 1);
  const limited = replayer({ noSearch: true, depth: 1 });
  assert.deepEqual(limited.frame(sample(10, { pools })).tracks.map(t => t.code), [a]);
  assert.equal(limited.first(c), undefined);
});

test('only a retained subscription keeps history on quick return', () => {
  for (const grace of [0, 15]) {
    const r = replayer({ grace });
    r.frame(sample(10, { pools }));
    r.frame(sample(11, { pools: [pools[1]] }));
    const f = r.frame(sample(12, { pools }));
    assert.equal(f.tracks.find(t => t.code === a).ticks.length, grace ? 3 : 1);
    assert.equal(r.coverage.withHistory, grace ? 1 : 0);
  }
});

test('recording excludes private identifiers and keeps final per-second ticks', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'stock-record-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = recorder(dir);
  const service = new LiveService();
  service.master.set(a, 'KOSPI');
  service.pools.set('AFR', { time: 10, rows: [{ shcode: a, hname: 'private', query_index: 'private' }] });
  service.token = 'private';
  const track = { code: a, name: 'private', market: 'KOSPI', ticks: [] };
  for (const i of [0, 1]) {
    track.ticks.push({ time: 10, price: i + 1, volume: i });
    store.sample(service, { cycle: 1, status: 'ready', tracks: [track] }, { i, now: i + 10 });
  }
  store.close();
  assert.ok(!readFileSync(store.path, 'utf8').includes('private'));
  if (process.platform !== 'win32') assert.equal(statSync(store.path).mode & 0o077, 0);
  const player = replayer();
  let frame;
  for await (const row of readCapture(store.path)) frame = player.frame(row);
  assert.equal(frame.tracks[0].ticks.length, 1);
  assert.equal(frame.tracks[0].ticks[0].price, 2);
});

test('study ramp observes configured ceiling and stops after rejection', () => {
  const service = new LiveService();
  service.maxTracks = 80;
  service.studyLimit(60);
  assert.throws(() => service.studyLimit(100));
  service.tradeRejections++;
  service.studyLimit(80);
  assert.equal(service.discoveryStats().limit, 60);
});

test('acquisition load separates requests from observed trades and resets by stage', () => {
  const load = captureLoad();
  const info = {
    limit: 60, now: 1, cpu: 100, status: 'ready', asOf: 1, delay: 10, rss: 20,
    stats: { subscriptions: 60, receiving: 48 },
  };
  load.add(info);
  load.add({ ...info, now: 3, cpu: 100100 });
  load.add({ ...info, now: 4, limit: 80, status: 'waiting' });
  const [first, second] = load.report();
  assert.equal(first.peakReceiving, 48);
  assert.equal(first.peakSubscriptions, 60);
  assert.equal(first.peakTradeAgeSec, 2);
  assert.equal(first.cpuPercent, 5);
  assert.equal(second.ready, 0);
  assert.equal(second.cpuPercent, null);
});

test('alternative weights use the same eligibility and ties without changing production defaults', () => {
  const frame = demoFrame(0, false);
  const filters = { ...defaults, mode: 'composite' };
  const order = weights => rank(frame, filters, 0, undefined, undefined, weights);
  const baseline = order();
  const price = order([1, 0, 0, 0]);
  assert.equal(price.compared, baseline.compared);
  assert.deepEqual(price.items.map(r => r.one), price.items.map(r => r.one).sort((a, b) => b - a));
  assert.deepEqual(order([2, 2, 2, 2]), baseline);
  assert.deepEqual(order(), baseline);
  const rows = [1, 2, 2, 3, 4].map(v => ({ volume: v, value: -v }));
  assert.equal(volumeValueCorrelation(rows), -1);
  assert.equal(volumeValueCorrelation(rows.map(r => ({ ...r, value: 1 }))), null);
});

test('early exit ratio excludes the opening roster, interrupted and right-censored entries', () => {
  const run = comparison('composite', 0, 'all');
  const demo = demoFrame(0, false);
  const tracks = [a, b, c, '400000'].map(code => ({ ...demo.tracks[0], code }));
  for (let i = 0; i <= 32; i++) {
    const selected = i === 0 ? [0] : i === 1 ? [1, 2] : i === 32 ? [2, 3] : [2];
    run.sample({ ...demo, tracks: selected.map(idx => tracks[idx]) }, i);
  }
  run.sample({ ...demo, tracks: [] }, 40);
  const report = run.report(new Map());
  assert.equal(report.trackedEntries, 2);
  assert.equal(report.earlyExits, 1);
  assert.equal(report.exitWithin30sRatio, 0.5);
});
