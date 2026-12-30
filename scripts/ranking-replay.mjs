// No LS requests on replay. Capture only the market inputs required for local studies.
import { closeSync, createReadStream, mkdirSync, openSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Candidates } from '../apps/api/dist/rankings/candidates.js';
import { append, kstDay } from '../apps/api/dist/rankings/engine.js';

export function recorder(dir = 'tmp') {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'capture-' + Date.now() + '.jsonl');
  const fd = openSync(path, 'wx', 0o600);
  const last = new Map();
  let cycle, poolKey;
  return {
    path,
    close: () => closeSync(fd),
    sample(service, frame, timing) {
      const stats = service.discoveryStats();
      const codes = new Set(frame.tracks.map(t => t.code));
      if (cycle !== frame.cycle) last.clear();
      cycle = frame.cycle;
      for (const code of last.keys()) if (!codes.has(code)) last.delete(code);
      const changes = [];
      for (const { code, ticks } of frame.tracks) {
        const tick = ticks.at(-1);
        if (tick && tick !== last.get(code)) changes.push([code, tick]);
        last.set(code, tick);
      }
      const pools = service.studyPools();
      const key = JSON.stringify(pools);
      const sample = {
        ...timing, cycle, status: frame.status, asOf: frame.asOf, paper: frame.paper,
        scanDelayed: frame.scanDelayed, rankDelay: frame.rankingDelayed, stats,
        limit: stats.limit, pages: stats.pages, grace: stats.grace, observed: [...codes],
        changes, pools: poolKey === key ? undefined : pools,
      };
      poolKey = key;
      writeSync(fd, JSON.stringify(sample) + '\n');
      return sample;
    },
  };
}

// The original acquisition process, not the CPU spent replaying on this machine.
export function captureLoad() {
  const stages = [];
  let stage, last;
  return {
    add(row) {
      if (row.limit !== last?.limit) {
        stage = {
          limit: row.limit, samples: 0, ready: 0, peakSubscriptions: 0, peakReceiving: 0,
          peakRssBytes: 0, peakDelayMs: 0, peakTradeAgeSec: null, cpuPercent: null,
          start: row.now, initialCpu: row.cpu,
        };
        stages.push(stage);
      }
      stage.samples++;
      if (row.status === 'ready') {
        stage.ready++;
        if (row.asOf != null)
          stage.peakTradeAgeSec = Math.max(stage.peakTradeAgeSec ?? 0, row.now - row.asOf);
      }
      stage.peakSubscriptions = Math.max(stage.peakSubscriptions, row.stats.subscriptions);
      stage.peakReceiving = Math.max(stage.peakReceiving, row.stats.receiving ?? row.received ?? 0);
      stage.peakRssBytes = Math.max(stage.peakRssBytes, row.rss);
      stage.peakDelayMs = Math.max(stage.peakDelayMs, row.delay);
      if (row.now > stage.start)
        stage.cpuPercent = (row.cpu - stage.initialCpu) / (10000 * (row.now - stage.start));
      last = row;
    },
    report: () => stages.map(({ initialCpu, ...result }) => result),
  };
}

export async function* readCapture(path) {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let next = 0, previous;
  for await (const line of lines) {
    const row = JSON.parse(line);
    if (row.i !== next++ || !Number.isSafeInteger(row.now) || row.now < previous ||
        !Array.isArray(row.changes) || !Array.isArray(row.observed))
      throw Error('Invalid or incomplete recording at sample ' + next);
    previous = row.now;
    yield row;
  }
}

// Reconstruct a hypothetical watchlist from the original pools. A stock outside the
// actual subscription set has no recorded ticks. Never interpolate that interval.
export function replayer({ limit, grace, depth, noScan } = {}) {
  const ledger = new Candidates();
  const master = new Map(), pools = new Map(), tracks = new Map();
  const simulate = limit != null || grace != null || depth != null || noScan;
  let cycle, day, chosen = new Set(), lastLimit;
  const coverage = { selected: 0, missing: 0, retainedReturns: 0, withHistory: 0 };
  return {
    coverage,
    first(code) {
      const hits = ledger.firstSeen.get(code);
      return hits && Math.min(...Object.values(hits));
    },
    frame(row) {
      const { now, observed, changes } = row;
      if (day !== kstDay(now)) {
        master.clear();
        pools.clear();
        ledger.clear();
        tracks.clear();
        chosen.clear();
        day = kstDay(now);
      }
      if (cycle !== row.cycle) tracks.clear();
      cycle = row.cycle;
      const cap = limit ?? row.limit;
      if (row.pools) {
        pools.clear();
        for (const [source, time, items] of row.pools) {
          if (noScan && source === 't8407') continue;
          const rows = [];
          for (const [code, market, detectedAt] of items) {
            if (market) master.set(code, market);
            if (source !== 't8407' && depth && rows.length >= depth) continue;
            rows.push({ shcode: code, detectedAt });
          }
          pools.set(source, { time, rows });
        }
      }
      if (row.pools || cap !== lastLimit || [...ledger.cooling.values()].some(t => now >= t)) {
        const cooling = new Map(ledger.cooling);
        const next = ledger.choose(pools, master, now, cap, grace ?? row.grace);
        chosen = new Set(next.keys());
        lastLimit = cap;
        for (const [code, until] of cooling) {
          if (until > now && chosen.has(code) && !ledger.cooling.has(code)) {
            coverage.retainedReturns++;
            if (tracks.get(code)?.ticks.length) coverage.withHistory++;
          }
        }
      }
      const recorded = new Set(observed);
      const selected = simulate ? chosen : recorded;
      for (const code of tracks.keys()) {
        if (!selected.has(code) || !recorded.has(code)) tracks.delete(code);
      }
      for (const code of selected) {
        coverage.selected++;
        if (!recorded.has(code) || !master.has(code)) {
          coverage.missing++;
          continue;
        }
        if (!tracks.has(code))
          tracks.set(code, { code, name: code, market: master.get(code), ticks: [] });
      }
      for (const [code, tick] of changes) {
        const track = tracks.get(code);
        if (track) append(track, { ...tick });
      }
      return {
        time: now, cycle, source: 'live', status: row.status, asOf: row.asOf,
        scanDelayed: !noScan && row.scanDelayed, paper: row.paper, tracks: [...tracks.values()],
      };
    },
  };
}
