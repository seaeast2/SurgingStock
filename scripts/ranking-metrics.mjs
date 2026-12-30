import { rank } from '../apps/api/dist/rankings/engine.js';
import { defaults } from '../apps/api/dist/rankings/model.js';

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted[i] + sorted[sorted.length - 1 - i]) / 2 : null;
}

// Correlate cross-sectional midranks. Ties get their average rank, constant
// series have no correlation, and very small pools are excluded.
export function volumeValueCorrelation(rows) {
  if (rows.length < 5) return null;
  function centered(key) {
    const sorted = rows.map((_, i) => i).sort((a, b) => rows[a][key] - rows[b][key]);
    const ranks = [];
    for (let start = 0; start < rows.length;) {
      let end = start + 1;
      while (end < rows.length && rows[sorted[start]][key] === rows[sorted[end]][key]) end++;
      for (let i = start; i < end; i++) ranks[sorted[i]] = start + end - rows.length;
      start = end;
    }
    return ranks;
  }
  const x = centered('volume'), y = centered('value');
  const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
  const denom = Math.sqrt(dot(x, x) * dot(y, y));
  return denom ? dot(x, y) / denom : null;
}

export function comparison(mode, minTurnover, market, weights) {
  const entered = new Map(), scored = new Map(), firstTop = new Map();
  const correlations = [], followUp = [];
  let short = 0, exits = 0, entries = 0, early = 0, complete = 0;
  let candidates = 0, seats = 0, count = 0, previous, cycle;
  const compareWeights = mode === 'composite' && weights?.some(w => w !== weights[0]);
  let replaced = 0, leaderChanges = 0;
  return {
    sample(frame, t) {
      const snap = rank(frame, { ...defaults, market, mode, minTurnover }, t, undefined, rows => {
        candidates += rows.length;
        if (mode === 'composite') {
          const rho = volumeValueCorrelation(rows);
          if (rho !== null) correlations.push(rho);
        }
        for (const row of rows) if (!scored.has(row.code)) scored.set(row.code, t);
      }, weights);
      const top = new Set(snap.items.map(row => row.code));
      if (compareWeights) {
        const baseline = rank(frame, { ...defaults, market, mode, minTurnover }, t);
        for (const item of baseline.items) if (!top.has(item.code)) replaced++;
        if (baseline.items[0]?.code !== snap.items[0]?.code) leaderChanges++;
      }
      if (top.size < 10) short++;
      seats += top.size;
      count++;
      const continuous = previous === t - 1 && cycle === frame.cycle;
      if (!continuous) {
        entered.clear();
        followUp.length = 0;
      }
      previous = t;
      cycle = frame.cycle;
      for (const [code, entry] of entered) {
        if (!top.has(code)) {
          exits++;
          if (entry) entry.exited = true;
          entered.delete(code);
        }
      }
      // Compare only entries with a complete 30s observation window.
      while (followUp.length && t - followUp[0].time >= 30) {
        if (followUp.shift().exited) early++;
        complete++;
      }
      for (const code of top) {
        if (entered.has(code)) continue;
        const entry = continuous ? { time: t, exited: false } : null;
        entered.set(code, entry);
        if (entry) {
          entries++;
          followUp.push(entry);
        }
        if (!firstTop.has(code)) firstTop.set(code, t);
      }
      return snap.items.map(row => row.code);
    },
    report(first) {
      const delay = map => median([...map].filter(([code]) => first.has(code))
        .map(([code, t]) => t - first.get(code)));
      return {
        market, mode, minTurnover, samples: count, shortSamples: short,
        averageCandidates: count ? candidates / count : null,
        averageVacancies: count ? 10 - seats / count : null,
        entriesPerMinute: count ? entries * 60 / count : null,
        exitsPerMinute: count ? exits * 60 / count : null,
        earlyExits: early, trackedEntries: complete,
        exitWithin30sRatio: complete ? early / complete : null,
        firstScoreMedianSec: delay(scored), firstTopMedianSec: delay(firstTop),
        neverInTop: [...first.keys()].filter(code => !firstTop.has(code)).length,
        ...(compareWeights && {
          replacedSeatRatio: seats ? replaced / seats : null,
          leaderChangeSamples: leaderChanges,
        }),
        ...(mode === 'composite' && {
          volumeValueMedianRho: median(correlations), rhoSamples: correlations.length,
        }),
      };
    },
  };
}
