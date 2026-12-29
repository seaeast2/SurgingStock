import { kstDay } from './engine.js';
import type { Fields } from './ls-client.js';

export function exchangeTime(raw: unknown, now: number) {
  const hms = String(raw ?? '').trim();
  if (!/^([01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(hms)) return null;
  return (
    kstDay(now) * 86400 -
    32400 +
    Number(hms.slice(0, 2)) * 3600 +
    Number(hms.slice(2, 4)) * 60 +
    Number(hms.slice(4))
  );
}

type Window = { start: number; end: number };
export interface Schedule {
  regular: Window;
  closingStart: number;
  extended: Window[];
}

export type Pause = 'auction' | 'intermission' | 'closed' | 'opening';

// t8452 supplies today's actual boundaries even if the socket missed a JIF transition.
export function readSchedule(header: Fields | undefined, now: number): Schedule | undefined {
  if (!header) return;
  function window(prefix: string): Window | undefined {
    const start = exchangeTime(header?.[prefix + 's_time'], now);
    const end = exchangeTime(header?.[prefix + 'e_time'], now);
    if (start && end && start < end) return { start, end };
  }
  const regular = window('');
  if (header.dshmin == null || !String(header.dshmin).trim()) return;
  const minutes = Number(header.dshmin);
  if (
    !regular ||
    !Number.isInteger(minutes) ||
    minutes < 0 ||
    minutes * 60 >= regular.end - regular.start
  )
    return;
  const extended = ['krx_fm_', 'nxt_fm_', 'krx_am_', 'nxt_am_']
    .map(window)
    .filter((w) => w !== undefined);
  return { regular, closingStart: regular.end - minutes * 60, extended };
}

export function scheduledPause(schedule: Schedule, now: number): Pause | undefined {
  const { regular, closingStart, extended } = schedule;
  if (now >= regular.start && now < regular.end) return now >= closingStart ? 'auction' : undefined;
  if (extended.some(({ start, end }) => now >= start && now < end)) return;
  if (now < regular.start && extended.some(({ end }) => end <= now)) return 'opening';
  if (now >= regular.end && extended.some(({ start }) => now < start)) return 'intermission';
  return 'closed';
}
