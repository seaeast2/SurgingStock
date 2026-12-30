import assert from 'node:assert/strict';
import test from 'node:test';
import { append, rank } from '../dist/rankings/engine.js';
import { defaults } from '../dist/rankings/model.js';
import { completedBars, evaluate, minuteObservation, sessionStart } from '../dist/rankings/minutes.js';
import { LiveService } from '../dist/rankings/live.service.js';
import { ChartQueue } from '../dist/rankings/chart-queue.js';
import { RankingsService } from '../dist/rankings/rankings.service.js';
import { replayer } from '../../../scripts/ranking-replay.mjs';
import { minuteStudy } from '../../../scripts/minute-study.mjs';

const end = Date.parse('2026-12-30T10:14:00+09:00') / 1000;
const now = end + 5;
const tick = (time, power = 105, volume = 1000) => ({
  time, price: 10500, power, volume, value: volume * 10000, change: 5, previous: 3000,
});
const bars = () => Array.from({ length: 6 }, (_, i) => ({
  end: end - 300 + 60 * i, received: now, close: i === 5 ? 10500 : 10000,
  shares: i === 5 ? 300 : 100, won: i === 5 ? 3e6 : 1e6,
}));
function track(code = '100000') {
  return { code, market: 'KOSPI', name: 'sample', ticks: [tick(now)], minutes: bars(),
    admission: { id: 1, at: end - 2 } };
}
function frame(...tracks) {
  return { source: 'live', time: now, cycle: 1, status: 'ready', asOfKind: 'trade',
    asOf: now, sessionStart: end - 3600, tracks };
}
const query = { date: '20261230', time: '101400', close: 10000, low: 9900, high: 10100,
  jdiff_vol: 2000, value: 20 };
const composite = { ...defaults, mode: 'composite' };

test('minute parsing checks KST, duplicates, request boundary and turnover scale', () => {
  const rows = [query, query, { ...query, date: '20261229' }, { ...query, time: '101500' }];
  assert.deepEqual(completedBars(rows, now, now + 60), [{
    end, received: now + 60, close: 10000, shares: 2000, won: 20e6,
  }]);
  assert.deepEqual(completedBars(rows, end, now), []);
  assert.deepEqual(completedBars(rows, now, now + 86400), []);
  assert.deepEqual(completedBars([query, { ...query, close: 10001 }], now, now), []);
  assert.equal(completedBars([{ ...query, value: 20000000 }], now, now)[0].won, null);
});

test('surge uses completed bars after first trade, keeping rolling ticks and filters intact', () => {
  const t = track(), f = frame(t);
  const original = structuredClone(t);
  assert.equal(rank(f, defaults, 0).items.length, 0);
  const result = evaluate(f, defaults, true);
  assert.equal(result.items.length, 1);
  const r = result.items[0];
  assert.equal(r.time, end);
  assert.equal(r.volume, 3);
  assert.equal(r.value, 3);
  assert.equal(r.one, 5);
  assert.equal(r.five, 5);
  assert.deepEqual(t, original);
  assert.equal(evaluate(f, { ...defaults, minTurnover: 3000001 }, true).items.length, 0);
  assert.equal(evaluate(f, { ...defaults, rising: true, period: 30 }, true).items.length, 0);
  assert.equal(evaluate(f, { ...defaults, market: 'KOSDAQ' }, true).items.length, 0);
  t.ticks = [];
  assert.equal(minuteObservation(t, f, defaults).reason, 'trade');
});

test('power uses the last real trade through the boundary and never a later trade', () => {
  const t = track(), f = frame(t);
  assert.equal(minuteObservation(t, f, composite).reason, 'power');
  t.ticks = [tick(end - 60, 90), tick(end, 115), tick(now, 230)];
  assert.equal(evaluate(f, composite, true).items[0].power, 25);
  t.minutes[0].won = null;
  assert.equal(minuteObservation(t, f, composite).reason, 'value');
  assert.equal(minuteObservation(t, f, defaults).reason, null);
});

test('missing, late, stale and interrupted inputs never qualify', () => {
  const t = track(), f = frame(t);
  t.minutes[2].received = now + 1;
  assert.equal(minuteObservation(t, f, defaults).reason, 'minute');
  t.minutes[2].received = now;
  for (const override of [{ status: 'auction' }, { sessionStart: end - 359 },
    { asOfKind: 'quote' }, { sessionStart: undefined }])
    assert.equal(minuteObservation(t, { ...f, ...override }, defaults).reason, 'session');
  t.minutes.slice(0, 5).forEach(point => point.shares = 0);
  assert.equal(minuteObservation(t, f, defaults).reason, 'volume');
  t.minutes = bars();
  append(t, tick(now + 1, 90, 1));
  assert.equal(minuteObservation(t, { ...f, time: now + 1 }, defaults).reason, 'session');
  const schedule = { regular: { start: end, end: end + 60 }, closingStart: end + 50,
    extended: [{ start: end + 120, end: end + 360 }] };
  assert.equal(sessionStart(schedule, end + 50), undefined);
  assert.equal(sessionStart(schedule, end + 150), end + 120);
});

test('minute boundary results agree with masked US3 and never double count overlapping volume', () => {
  const t = track();
  t.ticks = Array.from({ length: 7 }, (_, i) => ({
    ...tick(end - 360 + i * 60, 100 + i, i < 6 ? i * 100 : 800), price: i === 6 ? 10500 : 10000,
  }));
  const f = { ...frame(t), time: end + 5 };
  const reference = evaluate({ ...f, time: end }, composite, false).items[0];
  for (const keep of [6, 5, 0]) {
    const masked = { ...t, ticks: t.ticks.slice(keep ? -2 : 0), minutes: t.minutes.slice(0, keep) };
    const item = evaluate({ ...f, tracks: [masked] }, composite, true).items[0];
    for (const key of ['one', 'five', 'volume', 'value', 'power', 'won', 'score'])
      assert.equal(item[key], reference[key], key);
  }
});

test('preview is opt-in, separate, excludes confirmed stocks and never changes the main board', () => {
  const t = track();
  const live = { frame: () => frame(t), loadChart: () => {}, minuteMode: 'off' };
  const service = new RankingsService(live);
  const snapshot = () => service.snapshot({ source: 'live', mode: 'surge' });
  const baseline = snapshot();
  live.minuteMode = 'shadow';
  assert.deepEqual(snapshot().items, baseline.items);
  assert.equal(snapshot().preview, undefined);
  live.minuteMode = 'preview';
  const preview = snapshot();
  assert.deepEqual(preview.items, baseline.items);
  assert.equal(preview.preview.end, end);
  assert.equal(preview.preview.items[0].one, 5);
  t.ticks = Array.from({ length: 7 }, (_, i) => ({
    ...tick(end - 360 + i * 60, 100, i < 6 ? i * 100 : 800), price: i === 6 ? 10500 : 10000,
  }));
  assert.equal(snapshot().items.length, 1);
  assert.equal(snapshot().preview, undefined);
});

test('two viewers and the pump share a request, discard late results, reuse only same-day bars', async t => {
  let clock = now * 1000;
  t.mock.method(Date, 'now', () => clock);
  let resolve, calls = 0;
  const live = new LiveService();
  const first = track();
  first.minutes = undefined;
  live.tracks.set(first.code, first);
  live.client = { chart: () => new Promise(done => { calls++; resolve = done; }) };
  const call = () => live.loadChart([first.code], Math.floor(clock / 1000));
  const flight = call();
  await Promise.all([call(), call(), live.loadChart([], now)]);
  assert.equal(calls, 1);
  const next = { ...first };
  live.tracks.set(first.code, next);
  resolve({ rows: [query] });
  await flight;
  assert.equal(next.minutes, undefined);
  assert.equal(live.charts.stats.stale, 1);
  clock += 1099;
  await call();
  assert.equal(calls, 1);
  clock++;
  const again = call();
  resolve({ rows: [query] });
  await again;
  live.charts.remove(next.code);
  const restored = { ...first };
  live.charts.restore(restored, now + 2);
  assert.equal(restored.minutes[0].end, end);
  assert.equal(first.minutes, undefined);
  live.charts.restore(first, now + 86400);
  assert.equal(first.minutes, undefined);
});

test('chart queue handles scan priority, fairness, cancellation and backoff', t => {
  let clock = now * 1000;
  t.mock.method(Date, 'now', () => clock);
  const queue = new ChartQueue();
  const tracks = new Map(['100000', '200000', '300000'].map(c => [c, { ...track(c), minutes: [] }]));
  const scan = { evidence: code => code === '300000' ? { strength: 5, count: 50 } : undefined };
  const pick = () => queue.pick(tracks, [], Math.floor(clock / 1000), false, true, scan);
  const first = pick();
  assert.equal(first.track.code, '300000');
  queue.finish(first, first.track, now, undefined, new Error('t8452 HTTP 429'));
  assert.equal(queue.stats.limited, 1);
  queue.remove('200000');
  tracks.delete('200000');
  clock += 4999;
  assert.equal(pick(), undefined);
  clock += 15001;
  const next = pick();
  assert.equal(next.track.code, '100000');
  assert.equal(queue.pending, 1);
});

test('old recordings remain trade-only, late bars and later admissions never leak', () => {
  const code = '100000';
  const player = replayer();
  const sample = { now, status: 'ready', sessionStart: end - 3600, cycle: 1, limit: 1, grace: 0,
    pools: [['t1441', end, [[code, 'KOSPI']]]], observed: [code], changes: [[code, tick(now)]] };
  const first = player.frame(sample);
  assert.equal(first.tracks[0].minutes, undefined);
  const barsAt = at => bars().map(b => ({ ...b, received: at }));
  const inputs = { ...sample, admissions: [[code, { id: 1, at: end }]], minutes: [[code, barsAt(now + 1)]] };
  assert.equal(evaluate(player.frame(inputs), defaults, true).items.length, 0);
  assert.equal(evaluate(player.frame({ ...inputs, now: now + 1 }), defaults, true).items.length, 1);
  const fresh = player.frame({ ...sample, now: now + 2, changes: [], admissions: [[code, { id: 2, at: now + 2 }]] });
  assert.equal(fresh.tracks[0].ticks.length, 0);
  assert.equal(fresh.tracks[0].minutes, undefined);
});

test('latency counts unready exits and re-admissions, separately from positive scores', () => {
  const study = minuteStudy();
  const t = track();
  t.ticks = [];
  study.sample(frame(t), now, true);
  study.sample(frame(), now + 1, true);
  const again = track();
  again.admission = { id: 2, at: now + 2 };
  again.minutes.at(-1).close = 9500;
  study.sample({ ...frame(again), time: now + 3 }, now + 3, true);
  const report = study.report().results.find(r => r.mode === 'surge' && r.basis === 'minute').overall;
  assert.equal(report.admissions, 2);
  assert.equal(report.exitedBeforeReady, 1);
  assert.equal(report.ready.p50, 1);
  assert.equal(report.ready.within60, 0.5);
  assert.equal(report.firstPositive.reached, 0);
  assert.equal(report.filteredAtLeastOnce, 1);
});

test('chart failure does not block trades and a queued minute is retried after backoff', async t => {
  let ms = now * 1000;
  t.mock.method(Date, 'now', () => ms);
  const live = new LiveService();
  live.log.warn = () => {};
  let attempts = 0;
  live.client = { chart: async () => {
    if (++attempts === 1) throw Error('t8452 HTTP 429');
    return { rows: [query] };
  }};
  const first = { ...track(), minutes: undefined };
  live.tracks.set(first.code, first);
  const load = () => live.loadChart([first.code], Math.floor(ms / 1000));
  await load();
  ms += 4999;
  await load();
  assert.equal(attempts, 1);
  assert.equal(first.ticks.length, 1);
  ms++;
  await load();
  assert.equal(attempts, 2);
  assert.equal(first.minutes[0].shares, 2000);
  assert.equal(live.failed.size, 0);
});

test('a completed minute can be reused on re-entry without resurrecting a subscription gap', () => {
  const queue = new ChartQueue(), old = track();
  const request = queue.pick(new Map([[old.code, old]]), [old.code], now, false, false);
  queue.finish(request, old, now, [query]);
  queue.remove(old.code);
  const fresh = { ...track(), minutes: undefined, ticks: [] };
  queue.restore(fresh, now);
  assert.ok(fresh.minutes.length);
  assert.equal(minuteObservation(fresh, frame(fresh), defaults).reason, 'trade');
  assert.equal(queue.pick(new Map([[fresh.code, fresh]]), [], now, false, true), undefined);
  assert.equal(queue.stats.requests, 1);
});

test('recorder preserves a revised final tick when the next second arrived before sampling', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { recorder, readCapture } = await import('../../../scripts/ranking-replay.mjs');
  const folder = mkdtempSync(join(tmpdir(), 'warm-capture-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const capture = recorder(folder), live = new LiveService(), stock = track();
  live.master.set(stock.code, stock.market);
  live.pools.set('t1441', { time: now, rows: [{ shcode: stock.code }] });
  capture.sample(live, frame(stock), { now, i: 0 });
  append(stock, tick(now, 120, 1010));
  append(stock, tick(now + 1, 125, 1025));
  capture.sample(live, frame(stock), { now: now + 1, i: 1 });
  capture.close();
  const player = replayer();
  let restored;
  for await (const row of readCapture(capture.path)) restored = player.frame(row);
  assert.deepEqual(restored.tracks[0].ticks.map(x => x.volume), [1010, 1025]);
  assert.equal(restored.tracks[0].minutes.length, 6);
});
