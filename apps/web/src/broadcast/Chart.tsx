import { lazy, Suspense } from 'react';
import {
  colors,
  kst,
  signals,
  short,
  type Mode,
  type NumberOrNull,
  type Row,
  type Snapshot,
  type Options,
} from './board';
const LightStage = lazy(() => import('./scene/LightStage'));
const monitor = new URLSearchParams(location.search).get('monitor') === '1';

export function points(values: NumberOrNull[], w: number, h: number, times?: number[]) {
  const ys = values.filter((n) => n !== null);
  const min = Math.min(...ys),
    max = Math.max(...ys);
  return values.map((v, i) =>
    v == null
      ? null
      : [
          times
            ? (w * (times[i] - times[0])) / Math.max(1, times.at(-1)! - times[0])
            : (w * i) / Math.max(1, values.length - 1),
          max === min ? h / 2 : (h * (max - v)) / (max - min),
        ],
  );
}
export function pathData(coords: (number[] | null)[]) {
  return coords.map((p, i) => (p ? (coords[i - 1] ? 'L' : 'M') + p.join(',') : '')).join(' ');
}

export function diagram(s: Snapshot, r: Row) {
  const mode = s.settings.mode;
  const chart = s.chart!;
  const prices = chart.path.map((p) => p[1]);
  const valid = prices.filter((p) => p != null);
  const values =
    mode === 'yesterday'
      ? [r.previous, r.cumulative]
      : mode === 'power'
        ? [r.beforePower, r.strength]
        : mode === 'volume' || mode === 'value'
          ? chart.bars
          : [];
  const height = Math.max(...values.map((n) => n ?? 0), 1);
  const bars = values.map((n) => (n ?? 0) / height);
  const avg = mode === 'volume' ? r.avgShares : mode === 'value' ? r.avgWon : null;
  return {
    bars,
    average: avg == null ? null : avg / height,
    prices,
    times: chart.path.map((p) => p[0]),
    min: Math.min(...valid),
    max: Math.max(...valid),
    mode,
    color: colors[mode],
    hits: r.hits,
  };
}
export type Diagram = ReturnType<typeof diagram>;

export function Flat({ d }: { d: Diagram }) {
  const coords = points(d.prices, 590, 170, d.times).map((p) => p && [p[0] + 4, p[1] + 30]);
  const line = pathData(coords);
  const tip = coords.at(-1);
  const step = 600 / d.bars.length;
  return (
    <svg
      className="flat"
      viewBox="0 0 600 230"
      preserveAspectRatio={d.mode === 'multi' ? 'xMidYMid meet' : 'none'}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={d.color} stopOpacity=".64" />
          <stop offset="1" stopColor={d.color} stopOpacity="0" />
        </linearGradient>
        <linearGradient id="column" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#fff" />
          <stop offset=".045" stopColor={d.color} />
          <stop offset="1" stopColor={d.color} stopOpacity=".18" />
        </linearGradient>
        <radialGradient id="beacon">
          <stop stopColor="white" />
          <stop offset=".16" stopColor={d.color} />
          <stop offset="1" stopColor={d.color} stopOpacity="0" />
        </radialGradient>
      </defs>
      {d.mode === 'multi' ? (
        signals.map((sig, i) => (
          <circle
            key={sig}
            cx={300}
            cy={115}
            r={90}
            fill="none"
            strokeWidth={16}
            style={
              d.hits.includes(sig)
                ? { filter: 'drop-shadow(0 0 6px ' + colors[sig] + '88)' }
                : undefined
            }
            stroke={d.hits.includes(sig) ? colors[sig] : '#30384a'}
            strokeDasharray="132 434"
            transform={'rotate(' + (i * 90 - 87) + ' 300 115)'}
          />
        ))
      ) : d.bars.length ? (
        <>
          {d.bars.map((v, i) => (
            <rect
              key={i}
              x={step * (i + 0.22)}
              width={step * 0.56}
              y={218 - v * 188}
              height={v * 188}
              fill="url(#column)"
              opacity={i + 1 === d.bars.length ? 1 : 0.55}
              rx={4}
            />
          ))}
          {d.average !== null && (
            <path
              d={'M0 ' + (218 - d.average * 188) + 'h600'}
              stroke="white"
              strokeDasharray="8 8"
            />
          )}
        </>
      ) : (
        <>
          {tip && !coords.includes(null) && <path d={line + ' L594 230 H4 Z'} fill="url(#fade)" />}
          <path
            d={line}
            fill="none"
            stroke={d.color}
            strokeWidth={5}
            strokeLinejoin="round"
            style={{ filter: 'drop-shadow(0 0 6px ' + d.color + ')' }}
          />
          <path d={line} fill="none" stroke="#fff" opacity=".8" strokeWidth={1.3} />
          {tip && (
            <g transform={'translate(' + tip.join(' ') + ')'}>
              <circle className="beacon" r={32} fill="url(#beacon)" />
              <circle r={11} fill="none" stroke="white" opacity=".7" />
              <circle r={6} fill="white" />
            </g>
          )}
        </>
      )}
    </svg>
  );
}

function axis(mode: Mode, s: Snapshot) {
  if (mode === 'multi') return signals.map((h) => short[h]);
  if (mode === 'yesterday') return ['전일 동시간', '현재'];
  if (mode === 'power') return ['1분 전', '현재'];
  if (mode === 'volume' || mode === 'value') return ['6분 전', '직전 5분 평균 ┄', '최근 1분'];
  const p = s.chart!.path;
  return [kst(p[0][0]), kst(p.at(-1)![0])];
}

export function Chart({
  frame,
  top,
  options,
  burst,
}: {
  frame: Snapshot;
  top: Row;
  options: Options;
  burst?: number;
}) {
  if (frame.chart?.code !== top.code) return <div className="chart" aria-busy="true" />;
  const d = diagram(frame, top);
  return (
    <div className="chart">
      {options.quality === 'flat' ||
      (options.motion === 'auto' && matchMedia('(prefers-reduced-motion: reduce)').matches) ? (
        <>
          <Flat d={d} />
          {monitor && <small className="renderer">2D · 동작 최소화</small>}
        </>
      ) : (
        <Suspense fallback={<Flat d={d} />}>
          <LightStage
            d={d}
            volume={top.volume ?? 0}
            quality={options.quality}
            fps={options.fps}
            burst={burst}
            monitor={monitor}
            fallback={<Flat d={d} />}
          />
        </Suspense>
      )}
      {d.mode === 'multi' ? (
        <b className="hitCount">{d.hits.length}/4</b>
      ) : (
        !d.bars.length &&
        Number.isFinite(d.max) && (
          <>
            <small className="hi">고 {d.max.toLocaleString()}</small>
            <small className="lo">저 {d.min.toLocaleString()}</small>
          </>
        )
      )}
      <div className="axis">
        {axis(d.mode, frame).map((v, i) => (
          <span key={i}>{v}</span>
        ))}
      </div>
    </div>
  );
}
