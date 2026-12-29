// Compare viewer filters on the same frames. Never output credentials or condition identifiers.
import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { demoFrame } from '../apps/api/dist/rankings/demo.js';
import { rank } from '../apps/api/dist/rankings/engine.js';
import { LiveService } from '../apps/api/dist/rankings/live.service.js';
import { defaults } from '../apps/api/dist/rankings/model.js';

const [source = 'demo', durationText = '60', ...amounts] = process.argv.slice(2);
const duration = Number(durationText);
const floors = [
  ...new Set([0, ...(amounts.length ? amounts : ['100000000', '500000000']).map(Number)]),
];
if (
  !['demo', 'live'].includes(source) ||
  !Number.isSafeInteger(duration) ||
  duration < 1 ||
  floors.some((f) => !Number.isSafeInteger(f) || f < 0 || f > 1e15)
)
  throw Error('Usage: npm run compare -- demo|live seconds [minimumWon ...]');
const live = source === 'live';
if (live && existsSync('apps/api/.env')) process.loadEnvFile('apps/api/.env');
// Reserve stdout for the JSON report even when LS emits a warning.
Logger.overrideLogger({ log: console.error, warn: console.error, error: console.error });
const service = live ? new LiveService() : undefined;

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  if (!sorted.length) return null;
  return (sorted[i] + sorted[sorted.length - 1 - i]) / 2;
}
function comparison(mode, minTurnover, market) {
  const entered = new Map(),
    scored = new Map(),
    firstTop = new Map();
  let short = 0,
    exits = 0,
    entries = 0,
    earlyExits = 0,
    eligible = 0;
  return {
    sample(frame, t) {
      const snap = rank(frame, { ...defaults, market, mode, minTurnover }, t, undefined, (rows) => {
        for (const row of rows) if (!scored.has(row.code)) scored.set(row.code, t);
      });
      const top = new Set(snap.items.map((row) => row.code));
      if (top.size < 10) short++;
      eligible += top.size;
      for (const [code, since] of entered)
        if (!top.has(code)) {
          exits++;
          if (t - since <= 30) earlyExits++;
          entered.delete(code);
        }
      for (const code of top)
        if (!entered.has(code)) {
          entered.set(code, t);
          if (t > 0) entries++;
          if (!firstTop.has(code)) firstTop.set(code, t);
        }
    },
    report(first) {
      const delay = (map) =>
        median(
          [...map].filter(([code]) => first.has(code)).map(([code, t]) => t - first.get(code)),
        );
      return {
        market,
        mode,
        minTurnover,
        shortSamples: short,
        averageVacancies: 10 - eligible / duration,
        entriesPerMinute: (entries * 60) / duration,
        exitsPerMinute: (exits * 60) / duration,
        exitWithin30sRatio: exits ? earlyExits / exits : null,
        firstScoreMedianSec: delay(scored),
        firstTopMedianSec: delay(firstTop),
        neverInTop: [...first.keys()].filter((code) => !firstTop.has(code)).length,
      };
    },
  };
}

const reports = ['all', 'KOSPI', 'KOSDAQ'].map((market) => ({
  market,
  first: new Map(),
  runs: ['surge', 'composite'].flatMap((mode) => floors.map((n) => comparison(mode, n, market))),
}));
const start = Date.now(),
  cpu = process.cpuUsage();
let peakMemory = 0,
  peakDelay = 0,
  peakObserved = 0;
const statuses = {};
try {
  for (let t = 0; t < duration; t++) {
    if (live) await wait(Math.max(0, start + t * 1000 - Date.now()));
    const frame = service ? service.frame(Math.floor(Date.now() / 1000)) : demoFrame(t, false);
    if (frame.status === 'unconfigured') throw Error('LS credentials unavailable');
    if (service) void service.loadChart([], Math.floor(Date.now() / 1000));
    statuses[frame.status] = (statuses[frame.status] ?? 0) + 1;
    peakObserved = Math.max(peakObserved, frame.tracks.length);
    for (const { market, first, runs } of reports) {
      for (const track of frame.tracks)
        if ((market === 'all' || track.market === market) && !first.has(track.code)) {
          const discovered = service?.firstDiscovery(track.code);
          first.set(
            track.code,
            discovered == null ? t : Math.min(t, discovered - Math.floor(start / 1000)),
          );
        }
      for (const run of runs) run.sample(frame, t);
    }
    if (live) peakDelay = Math.max(peakDelay, Date.now() - start - t * 1000);
    peakMemory = Math.max(peakMemory, process.memoryUsage.rss());
  }
  const usage = process.cpuUsage(cpu);
  console.log(
    JSON.stringify(
      {
        source,
        samples: duration,
        statuses,
        peakObserved,
        peakDelayMs: live ? peakDelay : null,
        peakMemoryBytes: peakMemory,
        cpuMs: (usage.user + usage.system) / 1000,
        discovery: service?.discoveryStats(),
        comparisons: reports.flatMap(({ first, runs }) => runs.map((run) => run.report(first))),
      },
      null,
      2,
    ),
  );
} finally {
  await service?.onModuleDestroy();
}
