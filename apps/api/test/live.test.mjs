import test from 'node:test';
import assert from 'node:assert/strict';
import { AppController } from '../dist/app.controller.js';
import { firstValueFrom, take, toArray } from 'rxjs';
import { RankingsService } from '../dist/rankings/rankings.service.js';
import { rank } from '../dist/rankings/engine.js';
import { LiveService } from '../dist/rankings/live.service.js';
import { defaults } from '../dist/rankings/model.js';
import { readSchedule, scheduledPause } from '../dist/rankings/session.js';

const at = (time) => Date.parse('2026-12-29T' + time + '+09:00') / 1000;
const header = {
  s_time: '090000',
  e_time: '153000',
  dshmin: '10',
  nxt_fm_s_time: '080000',
  nxt_fm_e_time: '085000',
  nxt_am_s_time: '154000',
  nxt_am_e_time: '200000',
  krx_am_s_time: '160000',
  krx_am_e_time: '200000',
};
const schedule = readSchedule(header, at('09:00:00'));

// Keep the real frame/selection logic; disable the network and background pump.
function offlineFeed() {
  const feed = new LiveService();
  feed.timer = true;
  feed.client = {};
  feed.schedule = schedule;
  feed.opened = at('09:00:00');
  return feed;
}

test('KST auction and extended hours follow LS boundaries including special trading days', () => {
  for (const [time, status] of [
    ['07:59:59', 'closed'],
    ['08:00:00', undefined],
    ['08:50:00', 'opening'],
    ['09:00:00', undefined],
    ['15:19:59', undefined],
    ['15:20:00', 'auction'],
    ['15:29:59', 'auction'],
    ['15:30:00', 'intermission'],
    ['15:39:59', 'intermission'],
    ['15:40:00', undefined],
    ['19:59:59', undefined],
    ['20:00:00', 'closed'],
  ])
    assert.equal(scheduledPause(schedule, at(time)), status, time);
  const late = readSchedule({ ...header, e_time: '163000' }, at('09:00:00'));
  assert.equal(scheduledPause(late, at('15:25:00')), undefined);
  assert.equal(scheduledPause(late, at('16:20:00')), 'auction');
  assert.equal(readSchedule({ ...header, dshmin: '' }, at('09:00:00')), undefined);
});

test('a scheduled pause suppresses idle timeouts but never an actual feed failure', () => {
  const feed = offlineFeed();
  feed.lastTrade = at('15:19:50');
  assert.equal(feed.frame(at('15:19:55')).status, 'ready');
  assert.equal(feed.frame(at('15:25:00')).status, 'auction');
  feed.socketFailed = true;
  assert.equal(feed.frame(at('15:25:00')).status, 'delayed');
  feed.socketFailed = false;
  feed.failed.add('t1441');
  assert.equal(feed.frame(at('15:31:00')).status, 'delayed');
  feed.failed.clear();
  feed.lastPause = at('15:39:59');
  assert.equal(feed.frame(at('15:40:01')).status, 'waiting');
  assert.equal(feed.frame(at('15:40:35')).status, 'delayed');
  feed.lastTrade = at('15:40:36');
  assert.equal(feed.frame(at('15:40:37')).status, 'ready');
  assert.equal(feed.frame(at('15:40:52')).status, 'delayed');
});

test('a failed ranking poll does not freeze fresh trades and shows a separate warning', () => {
  const feed = offlineFeed();
  const now = at('10:00:00');
  feed.failed.add('t1466');
  feed.lastTrade = now - 1;
  const view = rank(feed.frame(now), defaults, 1);
  assert.equal(view.status, 'ready');
  assert.equal(view.asOfKind, 'trade');
  assert.equal(view.rankingDelayed, true);
  assert.equal(view.time, now);
  assert.equal(feed.frame(now + 20).delayReason, 'ranking');
  feed.failed.clear();
  assert.equal(feed.frame(now + 20).delayReason, 'trade');
  feed.socketFailed = true;
  assert.equal(feed.frame(now).delayReason, 'socket');
  feed.authFailed = true;
  assert.equal(feed.frame(now).delayReason, 'auth');
});

test('stalled US3 recovers despite other messages, except during a trading pause', async () => {
  const feed = offlineFeed();
  const now = Math.floor(Date.now() / 1000);
  feed.day = Math.floor((now + 32400) / 86400);
  feed.lastViewer = feed.lastMessage = now;
  feed.lastTrade = feed.subscribedAt = now - 70;
  feed.token = 'test';
  feed.client = { bearer: async () => 'test' };
  feed.log.warn = () => {};
  for (const tr of ['t8430', 't1441', 't1466', 't1463']) feed.retry.set(tr, now + 100);
  feed.sent.add('005930');
  feed.tracks.set('005930', { ticks: [{ time: now - 70 }] });
  let closed = 0;
  feed.ws = { readyState: WebSocket.OPEN, close: () => closed++ };
  feed.schedule = undefined;
  feed.announcedPause = 'auction';
  await feed.pump();
  assert.equal(closed, 0);
  feed.announcedPause = undefined;
  await feed.pump();
  assert.equal(closed, 0);
  feed.lastPause = now - 65;
  await feed.pump();
  assert.equal(closed, 1);
  assert.equal(feed.sent.size, 0);
  assert.equal(feed.tracks.get('005930').ticks.length, 0);
  assert.equal(feed.frame(now).delayReason, 'socket');
});

test('daily board uses LS quotes without populating rolling metrics or erasing trades', () => {
  const feed = offlineFeed();
  const now = at('15:26:00');
  feed.lastRest = now;
  feed.master.set('005930', 'KOSPI');
  feed.pools.set('t1441', { time: now, rows: [{ shcode: '005930', price: 10200, diff: 2 }] });
  feed.reconcile();
  const daily = () => rank(feed.frame(now, true), { ...defaults, mode: 'day' }, 1);
  assert.equal(daily().items[0].score, 2);
  assert.equal(daily().asOfKind, 'quote');
  assert.equal(daily().items[0].gain, null);
  const rolling = rank(feed.frame(now), defaults, 1);
  assert.equal(rolling.items.length, 0);
  assert.equal(rolling.pending, 1);
  const trade = {
    time: at('15:19:59'),
    price: 10100,
    change: 1,
    volume: 10,
    value: null,
    power: null,
    previous: null,
  };
  feed.tracks.get('005930').ticks.push(trade);
  feed.lastTrade = trade.time;
  assert.equal(daily().items[0].price, 10200);
  assert.equal(feed.frame(now).asOf, trade.time);
  assert.equal(feed.frame(now).asOfKind, 'trade');
  assert.deepEqual(feed.frame(now).tracks[0].ticks, [trade]);
});

test('focus follows a listed code without reordering the board or requesting unlisted charts', () => {
  const now = at('15:26:00');
  const feed = offlineFeed();
  feed.lastRest = now;
  const rows = Array.from({ length: 11 }, (_, i) => ({
    shcode: String(910001 + i), price: 11000 - 100 * i, diff: 12 - i,
  }));
  for (const row of rows) feed.master.set(row.shcode, 'KOSPI');
  feed.pools.set('t1441', { time: now, rows });
  feed.reconcile();
  let candidates;
  const service = new RankingsService({
    frame: () => feed.frame(now, true),
    loadChart: (codes) => { candidates = codes; },
  });
  const board = (focus) => service.snapshot({ source: 'live', mode: 'day', focus });
  const first = board();
  const selected = board('910003');
  assert.deepEqual(selected.items, first.items);
  assert.equal(selected.chart.code, '910003');
  assert.equal(selected.chart.path.at(-1)[1], selected.items[2].price);
  assert.equal(candidates[0], '910003');
  assert.equal(candidates.length, 10);
  assert.equal(board('910011').chart.code, first.items[0].code);
  assert.ok(!candidates.includes('910011'));
  assert.equal(board().chart.code, first.items[0].code);
});

test('one-second rolling wraps at the last available rank and handles an empty board', async () => {
  const sizes = [0, 2, 2, 2];
  const controller = new AppController({
    snapshot: (_, index) => ({ index, items: Array(sizes.shift()) }),
  });
  const frames = await firstValueFrom(
    controller.stream({ rollInterval: '1' }).pipe(take(4), toArray()),
  );
  assert.deepEqual(frames.map(({ data }) => data.index), [0, 0, 1, 0]);
});
