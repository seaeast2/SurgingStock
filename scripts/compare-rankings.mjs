// Compare viewer filters on identical frames, without printing identities or tokens.
import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { demoFrame } from '../apps/api/dist/rankings/demo.js';
import { LiveService } from '../apps/api/dist/rankings/live.service.js';
import { minuteStudy } from './minute-study.mjs';
import { comparison } from './ranking-metrics.mjs';
import { recorder, replayer, readCapture, captureLoad } from './ranking-replay.mjs';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string' }, until: { type: 'string' },
    limit: { type: 'string' }, grace: { type: 'string' }, depth: { type: 'string' },
    'no-scan': { type: 'boolean' }, weights: { type: 'string' }, ramp: { type: 'string' },
  },
});
const [source = 'demo', arg, ...amounts] = positionals;
const recording = source === 'record', replay = source === 'replay';
const live = recording || source === 'live';
const integer = (value, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const n = Number(value);
  if (!String(value).trim() || !Number.isSafeInteger(n) || n < min || n > max)
    throw Error('Expected integer in range ' + min + '..' + max);
  return n;
};
if ((!live && !replay && source !== 'demo') || (replay && !arg))
  throw Error('Usage: compare demo|live|record seconds [floors...] or compare replay FILE [floors...]');
const duration = replay ? undefined : integer(arg ?? 60, 1);
const from = integer(values.from ?? 0);
const until = integer(values.until ?? duration ?? Number.MAX_SAFE_INTEGER, from + 1);
const floors = [...new Set([0, ...(amounts.length ? amounts : [1e8, 5e8]).map(v => integer(v))])];
const options = {
  limit: values.limit === undefined ? undefined : integer(values.limit, 1, 300),
  grace: values.grace === undefined ? undefined : integer(values.grace, 0, 120),
  depth: values.depth === undefined ? undefined : integer(values.depth, 1),
  noScan: values['no-scan'],
};
if (!replay && Object.values(options).some(v => v !== undefined))
  throw Error('Candidate selection overrides are replay-only');
const weights = (values.weights ?? '1,1,1,1').split(',').map(v => integer(v, 0, 1000));
if (weights.length !== 4 || !weights.some(Boolean)) throw Error('Invalid composite weights');
const ramp = values.ramp?.split(',').map(v => integer(v, 1, 300));
if (live && existsSync('apps/api/.env')) process.loadEnvFile('apps/api/.env');
if (ramp && (!recording || ramp.some((n, i) => n > Number(process.env.LS_MAX_TRACKS ?? 60)
    || (i > 0 && n <= ramp[i - 1])))) throw Error('Use record with increasing limits up to LS_MAX_TRACKS');

Logger.overrideLogger({ log: console.error, warn: console.error, error: console.error });
const service = live ? new LiveService() : undefined;
if (recording) service.startStudy();
const player = replay ? replayer(options) : undefined;
const capture = recording ? recorder() : undefined;
if (capture) console.error('Local capture:', capture.path);
const reports = ['all', 'KOSPI', 'KOSDAQ'].map(market => ({
  market, first: new Map(),
  runs: ['surge', 'composite'].flatMap(mode => floors.map(n => comparison(mode, n, market, weights))),
}));
const warmup = live || replay ? minuteStudy() : undefined;
const start = Date.now(), cpu = process.cpuUsage();
const statuses = {};
const load = captureLoad();
let peakMemory = 0, peakDelay = 0, peakObserved = 0, samples = 0, evaluated = 0;
let firstTime, lastTime, discovery, healthySince, evaluatedStart, evaluatedEnd;
function sample(frame, t, now, firstDiscovery) {
  firstTime ??= now;
  lastTime = now;
  samples++;
  statuses[frame.status] = (statuses[frame.status] ?? 0) + 1;
  peakObserved = Math.max(peakObserved, frame.tracks.length);
  if (t >= from) warmup?.sample(frame, now, frame.status === 'ready' && !frame.rankingDelayed);
  if (frame.status !== 'ready' || frame.rankingDelayed) return;
  if (t < from) return;
  evaluatedStart ??= now;
  evaluatedEnd = now;
  evaluated++;
  for (const { market, first, runs } of reports) {
    for (const track of frame.tracks) {
      if ((market === 'all' || track.market === market) && !first.has(track.code)) {
        const discovered = firstDiscovery?.(track.code);
        first.set(track.code, discovered == null ? t : Math.min(t, discovered - firstTime));
      }
    }
    for (const run of runs) run.sample(frame, t);
  }
}
try {
  if (player) {
    for await (const row of readCapture(arg)) {
      if (row.i >= until) break;
      load.add(row);
      const frame = player.frame(row);
      frame.rankingDelayed = row.rankDelay;
      sample(frame, row.i, row.now, player.first);
      discovery = row.stats;
    }
  } else {
    if (ramp) service.studyLimit(ramp[0]);
    let step = 0;
    for (let t = 0; t < duration && t < until; t++) {
      if (live) await wait(Math.max(0, start + t * 1000 - Date.now()));
      const now = Math.floor(Date.now() / 1000);
      const frame = service ? service.frame(now) : demoFrame(t, false);
      if (frame.status === 'unconfigured') throw Error('LS credentials unavailable');
      if (service && !recording) void service.loadChart([], now);
      sample(frame, t, live ? now : frame.time, service && (code => service.firstDiscovery(code)));
      const delay = live ? Date.now() - start - t * 1000 : 0;
      const rss = process.memoryUsage.rss();
      peakDelay = Math.max(peakDelay, delay);
      peakMemory = Math.max(peakMemory, rss);
      if (capture) {
        const usage = process.cpuUsage(cpu);
        load.add(capture.sample(service, frame, { i: t, now, delay, rss, cpu: usage.user + usage.system }));
        if (ramp && step + 1 < ramp.length) {
          const stats = service.discoveryStats();
          if (frame.status !== 'ready' || frame.rankingDelayed || stats.subscriptions < ramp[step])
            healthySince = undefined;
          else if (t - (healthySince ??= t) >= 30) {
            service.studyLimit(ramp[++step]);
            healthySince = undefined;
          }
        }
      }
    }
    discovery = service?.discoveryStats();
  }
  if (!samples || from >= samples) throw Error('Empty recording or analysis window');
} finally {
  capture?.close();
  await service?.onModuleDestroy();
}
const usage = process.cpuUsage(cpu);
console.log(JSON.stringify({
  source, samples, from, evaluated, firstTime, lastTime, evaluatedStart, evaluatedEnd,
  statuses, peakObserved, weights,
  stages: capture || replay ? load.report() : undefined,
  capture: capture?.path, policy: replay ? options : undefined, coverage: player?.coverage,
  peakDelayMs: live ? peakDelay : null, peakMemoryBytes: replay ? undefined : peakMemory,
  cpuMs: (usage.user + usage.system) / 1000,
  ...(replay ? { recordedDiscovery: discovery } : { discovery }),
  warmup: warmup?.report(),
  comparisons: reports.flatMap(({ first, runs }) => runs.map(run => run.report(first))),
}, null, 2));
