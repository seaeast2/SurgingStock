import { useEffect, useRef, useState } from 'react';
import { labels, score, short, type Snapshot } from './board';

export interface EventLine {
  time: number;
  text: string;
}
interface Display {
  key: string;
  frame?: Snapshot;
  offline: boolean;
  moves: Record<string, { step: number | 'NEW'; until: number }>;
  events: EventLine[];
  flash?: { kind: 'crown' | 'pulse' | 'multi'; id: number; code: string };
}

const empty = (key: string): Display => ({ key, offline: false, moves: {}, events: [] });

export function useFeed(key: string, focus?: string, rollInterval?: number) {
  const [display, setDisplay] = useState<Display>(() => empty(key));
  const previous = useRef(display);
  useEffect(() => {
    // Switching the chart keeps the board, rank changes and news ticker intact.
    const params = new URLSearchParams(key);
    if (rollInterval) params.set('rollInterval', String(rollInterval));
    else if (focus) params.set('focus', focus);
    const query = params.toString();
    let state = previous.current.key === key ? previous.current : empty(key);
    let prev = state.frame;
    let active = true;
    let received = false;
    let last = Date.now();
    let candidate = '',
      lastCrown = -Infinity;
    const abort = new AbortController();
    const stream = new EventSource('/api/rankings/stream?' + query);
    const accept = (frame: Snapshot) => {
      if (!active) return;
      received = true;
      last = Date.now();
      if (prev && frame.seq < prev.seq) return;
      if (prev && frame.seq === prev.seq) {
        prev = frame;
        state = { ...state, frame, offline: false };
        setDisplay(state);
        return;
      }
      const top = frame.items[0];
      const old = prev?.items[0];
      const mode = frame.settings.mode;
      const changed = old?.code !== top?.code;
      const reset =
        !prev ||
        prev.cycle !== frame.cycle ||
        prev.settings.mode !== mode ||
        prev.status !== 'ready' ||
        frame.status !== 'ready' ||
        state.offline;
      if (reset) {
        state = empty(key);
        candidate = '';
        lastCrown = -Infinity;
      }
      const moves: Display['moves'] = {};
      let flash = changed ? undefined : state.flash;
      const events = [...state.events];
      if (!reset && top && prev) {
        const entrants = [];
        for (const item of frame.items) {
          const before = prev.items.find((r) => r.code === item.code);
          const move = state.moves[item.code];
          if (!before) {
            entrants.push(item);
            moves[item.code] = { step: 'NEW', until: frame.seq + 5 };
          } else if (move?.until > frame.seq && move.step === 'NEW') moves[item.code] = move;
          else if (before.rank !== item.rank)
            moves[item.code] = { step: before.rank - item.rank, until: frame.seq + 3 };
          else if (move?.until > frame.seq) moves[item.code] = move;
        }
        const record = (text: string) => events.unshift({ text, time: frame.time });
        const cross = frame.items.find((r) => {
          const previous = prev?.items.find((x) => x.code === r.code);
          return (
            previous &&
            previous.hits.length < frame.settings.count &&
            r.hits.length >= frame.settings.count
          );
        });
        if (changed && old) {
          candidate = top.code;
          const was = prev.items.find((r) => r.code === top.code);
          record(
            top.name +
              (was ? '  ' + was.rank + '위 → 1위' : '  1위 진입') +
              '   ' +
              score(top.score, mode),
          );
        } else if (!old) {
          candidate = '';
        } else if (candidate === top.code) {
          if (frame.seq - lastCrown >= 10) {
            flash = { kind: 'crown', id: frame.seq, code: top.code };
            lastCrown = frame.seq;
          }
          candidate = '';
        } else if (cross) {
          record(cross.name + '   동시 급등  ' + cross.hits.map((h) => short[h]).join(' · '));
          if (cross === top) flash = { kind: 'multi', id: frame.seq, code: top.code };
        } else if (entrants.length) {
          record(entrants[0].name + '   TOP 10 진입  ·  ' + entrants[0].rank + '위');
        } else if (top.hits.includes('volume') && !old?.hits.includes('volume')) {
          record(top.name + '   거래량 ' + top.volume?.toFixed(1) + '배');
          flash = { kind: 'pulse', id: frame.seq, code: top.code };
        }
      }
      if (!events.length && top && frame.status === 'ready')
        events.push({
          text: top.name + '   ' + labels[mode] + ' 1위   ' + score(top.score, mode),
          time: frame.time,
        });
      prev = frame;
      state = { frame, key, moves, events: events.slice(0, 2), flash, offline: false };
      setDisplay(state);
    };
    stream.onmessage = (e) => accept(JSON.parse(e.data));
    stream.onerror = () => {
      prev = undefined;
    };
    fetch('/api/rankings?' + query, { signal: abort.signal })
      .then((res) => (res.ok ? res.json() : undefined))
      .then((frame) => {
        if (frame && !received) accept(frame);
      })
      .catch(() => {
        /* EventSource retries independently. */
      });
    const watch = window.setInterval(() => {
      if (Date.now() - last >= 5000 && !state.offline) {
        state = { ...state, offline: true, flash: undefined };
        setDisplay(state);
        prev = undefined;
      }
    }, 500);
    return () => {
      previous.current = state;
      active = false;
      abort.abort();
      stream.close();
      clearInterval(watch);
    };
  }, [key, focus, rollInterval]);
  return display.key === key ? display : empty(key);
}
