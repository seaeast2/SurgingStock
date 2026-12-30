// Admission-level diagnostics. The normal rankings and recording identifiers are never sent to viewers.
import { defaults } from '../apps/api/dist/rankings/model.js';
import { evaluate, tradeMinute } from '../apps/api/dist/rankings/minutes.js';

const percentile = (values, fraction) => {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const p = (v.length - 1) * fraction, i = Math.floor(p);
  return v[i] + (v[Math.ceil(p)] - v[i]) * (p - i);
};
function delays(records, key) {
  const seconds = records.map(r => r[key] - r.enter).filter(s => s >= 0);
  const within = n => records.length ? seconds.filter(x => x <= n).length / records.length : null;
  return {
    reached: seconds.length, missing: records.length - seconds.length,
    p50: percentile(seconds, 0.5), p90: percentile(seconds, 0.9),
    within60: within(60), within120: within(120),
  };
}

function outcome(mode, minutes, minTurnover) {
  const filters = { ...defaults, mode, minTurnover };
  const records = [], active = new Map(), reasons = {};
  let initial;
  let samples = 0, seats = 0, short = 0, previous, cycle, early = 0, tracked = 0;
  let pending = [], lastTop = new Set();
  return {
    sample(frame, now, valid) {
      const seen = new Set();
      const contiguous = valid && previous === now - 1 && cycle === frame.cycle;
      previous = valid ? now : undefined;
      cycle = frame.cycle;
      if (!contiguous) pending = [];
      const result = valid ? evaluate(frame, filters, minutes) : null;
      const top = new Set(result?.items.map(r => r.code));
      for (const track of frame.tracks) {
        const { code, market, admission } = track;
        initial ??= admission?.at ?? now;
        seen.add(code);
        let r = active.get(code);
        if (!r || r.id !== admission?.id) {
          if (r) r.exit = now;
          r = { id: admission?.id, market, enter: admission?.at ?? now };
          active.set(code, r);
          records.push(r);
        }
        if (admission?.subscribed != null) r.subscribe ??= admission.subscribed;
        if (admission?.firstTrade != null) r.trade ??= admission.firstTrade;
        if (!result) continue;
        const hit = result.data.get(code);
        if (hit.reason) {
          reasons[hit.reason] = (reasons[hit.reason] ?? 0) + 1;
          continue;
        }
        r.ready ??= now;
        if (result.positive.has(code)) r.score ??= now;
        else r.filtered ??= now;
        if (top.has(code)) r.top ??= now;
      }
      for (const [code, r] of active) {
        if (!seen.has(code)) {
          r.exit = now;
          active.delete(code);
        }
      }
      if (!result) return;
      samples++;
      seats += top.size;
      if (top.size < 10) short++;
      for (const entry of pending) if (!top.has(entry.code)) entry.left = true;
      while (pending.length && now - pending[0].time >= 30) {
        if (pending.shift().left) early++;
        tracked++;
      }
      if (contiguous) for (const code of top)
        if (!lastTop.has(code)) pending.push({ code, time: now });
      lastTop = top;
    },
    report() {
      const summarize = group => ({
        admissions: group.length,
        exitedBeforeReady: group.filter(r => r.exit != null && r.ready == null).length,
        endedBeforeReady: group.filter(r => r.exit == null && r.ready == null).length,
        filteredAtLeastOnce: group.filter(r => r.filtered != null).length,
        subscription: delays(group, 'subscribe'), firstTrade: delays(group, 'trade'),
        ready: delays(group, 'ready'), firstPositive: delays(group, 'score'), top10: delays(group, 'top'),
      });
      return {
        mode, minTurnover, basis: minutes ? 'minute' : 'trade', samples, short,
        averageVacancies: samples ? 10 - seats / samples : null,
        early, tracked, earlyExitRatio: tracked ? early / tracked : null,
        pendingReasons: reasons,
        overall: summarize(records),
        startup: summarize(records.filter(r => r.enter < initial + 15)),
        rotation: summarize(records.filter(r => r.enter >= initial + 15)),
        markets: ['KOSPI', 'KOSDAQ'].map(market => ({
          market, ...summarize(records.filter(r => r.market === market)),
        })),
      };
    },
  };
}

export function minuteStudy(minTurnover = 0) {
  const runs = ['surge', 'composite'].flatMap(mode =>
    [false, true].map(useBars => outcome(mode, useBars, minTurnover)));
  const checked = new Set();
  const audit = { samples: 0, priceMismatch: 0, volumeMismatch: 0, valueSamples: 0,
    valueOutsideMillion: 0, maxValueErrorWon: 0 };
  const scans = new Map(), ages = [];
  let enabled = false, priceMatches = 0, volumeMatches = 0;
  return {
    sample(frame, now, valid) {
      for (const track of frame.tracks) {
        const sample = track.scan?.observation;
        if (sample && sample.time <= now && scans.get(track.code) !== sample.time) {
          scans.set(track.code, sample.time);
          const trade = track.ticks.findLast(t => t.time <= sample.time);
          if (trade && sample.time - trade.time <= 60) {
            ages.push(sample.time - trade.time);
            if (trade.price === sample.price) priceMatches++;
            if (trade.volume === sample.volume) volumeMatches++;
          }
        }
        if (!track.minutes?.length) continue;
        enabled = true;
        for (const bar of track.minutes) {
          if (bar.received > now || bar.end >= now || !frame.sessionStart ||
              bar.end - 60 < frame.sessionStart) continue;
          const key = track.code + '-' + bar.end;
          if (checked.has(key)) continue;
          const point = tradeMinute(track, bar.end);
          if (!point) continue;
          checked.add(key);
          audit.samples++;
          if (point.close !== bar.close) audit.priceMismatch++;
          if (point.shares !== bar.shares) audit.volumeMismatch++;
          if (point.won != null && bar.won != null) {
            audit.valueSamples++;
            const diff = Math.abs(point.won - bar.won);
            audit.maxValueErrorWon = Math.max(audit.maxValueErrorWon, diff);
            if (diff > 1_000_000) audit.valueOutsideMillion++;
          }
        }
      }
      for (const run of runs) run.sample(frame, now, valid);
    },
    report() {
      return {
        recordedBars: enabled, audit,
        scanAlignment: { matchedTimes: ages.length, priceMatches, volumeMatches,
          ageP50Sec: percentile(ages, 0.5), ageP90Sec: percentile(ages, 0.9) },
        results: runs.map(run => run.report()).filter(r => enabled || r.basis === 'trade'),
      };
    },
  };
}
