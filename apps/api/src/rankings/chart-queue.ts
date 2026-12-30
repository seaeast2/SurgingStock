import { kstDay, type Track } from './engine.js';
import { completedBars, type Bar } from './minutes.js';
import type { Fields } from './ls-client.js';
import type { MarketScan } from './market-scan.js';

type Job = { queued: number; chart: boolean };
type Cached = { day: number; bars: Bar[] };

// One queue for the whole LiveService. Each key represents one stock on exchange U.
export class ChartQueue {
  private readonly jobs = new Map<string, Job>();
  private readonly cache = new Map<string, Cached>();
  private readonly due = new Map<string, number>();
  private readonly chartDue = new Map<string, number>();
  private active?: Track;
  private next = 0;
  private generation = 0;
  readonly stats = {
    requests: 0, responses: 0, failures: 0, limited: 0, stale: 0, cacheHits: 0,
    peakQueue: 0, peakWaitSec: 0, peakChartWaitSec: 0,
  };

  get pending() { return this.jobs.size; }

  clear() {
    this.generation++;
    this.jobs.clear();
    this.due.clear();
    this.chartDue.clear();
    this.cache.clear();
  }

  remove(code: string) {
    this.jobs.delete(code);
    this.due.delete(code);
    this.chartDue.delete(code);
  }

  restore(track: Track, now: number) {
    const cached = this.cache.get(track.code);
    if (cached && cached.day === kstDay(now) && cached.bars.some(b => b.end >= now - 960)) {
      track.minutes = cached.bars.filter(b => b.received <= now && b.end >= now - 1080);
      this.stats.cacheHits++;
    }
  }

  private queue(track: Track, now: number, chart: boolean) {
    const code = track.code;
    if (track === this.active || now < (this.due.get(code) ?? 0)) return;
    if (chart && now < (this.chartDue.get(code) ?? 0)) return;
    const job = this.jobs.get(code);
    if (job) job.chart ||= chart;
    else this.jobs.set(code, { queued: now, chart });
    this.stats.peakQueue = Math.max(this.stats.peakQueue, this.pending);
  }

  private needsBars(track: Track, now: number) {
    const end = Math.floor(now / 60) * 60;
    const first = track.ticks[0];
    if (end === now || (first && first.time <= end - 360)) return false;
    if (track.interruptedAt && end - 360 < track.interruptedAt) return false;
    // No trade yet: fetch once, then wait for a useful first trade before refreshing.
    if (!first && track.minutes) return false;
    const bars = track.minutes ?? [];
    for (let time = end; time > end - 360; time -= 60) {
      if (first && first.time <= time - 60) break;
      if (!bars.some(b => b.end === time)) return true;
    }
    return false;
  }

  // pick() and finish() are separated so the socket pump never waits on REST.
  pick(tracks: ReadonlyMap<string, Track>, codes: string[], now: number, learnHours: boolean,
       warm: boolean, scan?: MarketScan) {
    for (const code of codes) {
      const track = tracks.get(code);
      if (track) this.queue(track, now, true);
    }
    if (learnHours && !this.pending) {
      for (const track of tracks.values()) {
        this.queue(track, now, true);
        if (this.pending) break;
      }
    }
    if (warm) for (const track of tracks.values())
      if (this.needsBars(track, now)) this.queue(track, now, false);
    if (this.active || Date.now() < this.next) return;
    let best = -Infinity;
    let selected: Track | undefined;
    for (const [code, job] of this.jobs) {
      const track = tracks.get(code);
      if (!track || (!job.chart && (!warm || !this.needsBars(track, now)))) {
        this.jobs.delete(code);
        continue;
      }
      const evidence = scan?.evidence(code, now);
      // Bounded bonus; waiting time wins over a continuous stream of new candidates.
      const boost = evidence ? Math.min(12, evidence.strength * 3 + evidence.count / 5) : 0;
      const priority = now - job.queued + (job.chart ? 10 : 0) + boost;
      if (priority > best) {
        best = priority;
        selected = track;
      }
    }
    if (!selected) return;
    const job = this.jobs.get(selected.code)!;
    this.jobs.delete(selected.code);
    this.active = selected;
    this.next = Date.now() + 1100;
    this.stats.requests++;
    this.stats.peakWaitSec = Math.max(this.stats.peakWaitSec, now - job.queued);
    if (job.chart) this.stats.peakChartWaitSec = Math.max(this.stats.peakChartWaitSec, now - job.queued);
    return { track: selected, generation: this.generation, requested: now };
  }

  finish(job: { track: Track; generation: number; requested: number }, current: Track | undefined,
         received: number, rows?: Fields[], error?: unknown) {
    this.active = undefined;
    const { track, requested, generation } = job;
    if (!rows) {
      this.stats.failures++;
      if (/429|rate limited/.test(String(error))) this.stats.limited++;
      this.next = Date.now() + 5000;
    }
    if (current !== track || this.generation !== generation || kstDay(received) !== kstDay(requested)) {
      this.stats.stale++;
      return false;
    }
    if (!rows) {
      this.due.set(track.code, received + 5);
      return false;
    }
    this.stats.responses++;
    this.chartDue.set(track.code, requested + 90);
    this.due.set(track.code, Math.floor(requested / 60) * 60 + 61);
    const bars = completedBars(rows, requested, received);
    const merged = new Map((track.minutes ?? []).filter(b => b.end >= received - 1080).map(b => [b.end, b]));
    for (const bar of bars) merged.set(bar.end, bar);
    track.minutes = [...merged.values()].sort((a, b) => a.end - b.end);
    this.cache.set(track.code, { day: kstDay(received), bars: track.minutes });
    return true;
  }
}
