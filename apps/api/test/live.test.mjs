import test from 'node:test';
import assert from 'node:assert/strict';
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
