// Separate, read-only post-capture validation. No later data is fed into timing replay.
import { credentials, LsClient } from '../apps/api/dist/rankings/ls-client.js';
import { kstDay } from '../apps/api/dist/rankings/engine.js';
import { defaults } from '../apps/api/dist/rankings/model.js';
import { completedBars, evaluate, tradeMinute } from '../apps/api/dist/rankings/minutes.js';
import { readCapture, replayer } from './ranking-replay.mjs';

const [file, count = '6'] = process.argv.slice(2);
if (!file || !Number.isInteger(+count) || +count < 1 || +count > 60)
  throw Error('Usage: node scripts/audit-minutes.mjs FILE [1..60]');
const player = replayer();
const samples = new Map();
let last;
for await (const row of readCapture(file)) {
  const frame = player.frame(row);
  if (!frame.sessionStart || frame.status !== 'ready') continue;
  const end = Math.floor(row.now / 60) * 60;
  if (end === last || row.now - end < 3 || end - frame.sessionStart < 360) continue;
  last = end;
  for (const track of frame.tracks) {
    if (!track.ticks.length || track.ticks[0].time > end - 360) continue;
    const recent = track.ticks.filter(t => t.time >= end - 420 && t.time <= end);
    const copy = { ...track, ticks: recent, minutes: undefined };
    if (!tradeMinute(copy, end)) continue;
    samples.set(track.code, { ...frame, time: end, tracks: [copy] });
  }
}
const keys = credentials();
if (!keys) throw Error('LS credentials unavailable');
const client = new LsClient(keys);
const summary = {
  requests: 0, failures: 0, compared: 0, priceMismatch: 0, volumeMismatch: 0,
  turnoverCompared: 0, maxWonError: 0, outsideMillion: 0,
  surge: { comparable: 0, filterMismatch: 0 }, composite: { comparable: 0, filterMismatch: 0 },
};
for (const [code, frame] of [...samples].slice(0, Number(count))) {
  const end = frame.time;
  const track = frame.tracks[0];
  const date = new Date(kstDay(end) * 86400000).toISOString().slice(0, 10).replaceAll('-', '');
  summary.requests++;
  let rows;
  try {
    ({ rows } = await client.chart(code, date));
  } catch {
    summary.failures++;
    break;
  }
  // Restrict the retrospective reference to bars ending by the comparison boundary.
  const minutes = completedBars(rows, end + 1, end + 1).filter(bar => bar.end > end - 360);
  for (const bar of minutes) {
    const real = tradeMinute(track, bar.end);
    if (!real) continue;
    summary.compared++;
    if (real.close !== bar.close) summary.priceMismatch++;
    if (real.shares !== bar.shares) summary.volumeMismatch++;
    if (bar.won !== null && real.won !== null) {
      const diff = Math.abs(real.won - bar.won);
      summary.turnoverCompared++;
      summary.maxWonError = Math.max(diff, summary.maxWonError);
      if (diff > 1e6) summary.outsideMillion++;
    }
  }
  if (minutes.length !== 6) continue;
  const masked = { ...track, minutes, ticks: track.ticks.filter(t => t.time >= end - 120) };
  for (const mode of ['surge', 'composite']) {
    const filters = { ...defaults, mode };
    const ref = evaluate(frame, filters, false);
    const trial = evaluate({ ...frame, time: end + 1, tracks: [masked] }, filters, true);
    if (ref.data.get(code).reason || trial.data.get(code).reason) continue;
    summary[mode].comparable++;
    if (ref.positive.has(code) !== trial.positive.has(code)) summary[mode].filterMismatch++;
  }
}
console.log(JSON.stringify(summary, null, 2));
