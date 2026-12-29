import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { labels, period, score, signed, type Row, type Snapshot } from './board';
import { pathData, points } from './Chart';
import type { useFeed } from './useFeed';

type RankMoves = ReturnType<typeof useFeed>['moves'];
type Selection = { selected?: string; onSelect: (code: string) => void };
type RankingProps = { s: Snapshot; moves: RankMoves } & Selection;

// Offset each row from its new slot back to its previous slot before the browser paints.
function useRankSwap<T extends HTMLElement>(frame: Snapshot) {
  const container = useRef<T>(null);
  const previous = useRef(frame);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = frame;
    const list = container.current;
    if (
      !list ||
      before === frame ||
      before.cycle !== frame.cycle ||
      before.settings.mode !== frame.settings.mode ||
      (list.closest('[data-motion="auto"]') &&
        matchMedia('(prefers-reduced-motion: reduce)').matches)
    )
      return;

    const ranks = new Map(before.items.map((r) => [r.code, r.rank]));
    frame.items.forEach(({ code, rank }, i) => {
      const old = ranks.get(code);
      if (!old || old === rank) return;
      const row = list.children[i];
      const delta = old - rank;
      const rising = delta > 0;
      const zIndex = 20 + delta;
      // Opposite, shallow arcs keep the rising stock in front during the crossing.
      row.animate(
        [
          { translate: '0 ' + delta * 100 + '%', zIndex },
          { backgroundColor: '#101c30', offset: 0.22 },
          {
            translate: (rising ? '0.32em ' : '-0.32em ') + delta * 50 + '%',
            opacity: rising ? 1 : 0.72,
            backgroundColor: '#101c30',
          },
          { backgroundColor: '#101c30', offset: 0.78 },
          { translate: '0 0', zIndex },
        ],
        { duration: 600, easing: 'cubic-bezier(0.38, 0, 0.28, 1)' },
      );
    });
  }, [frame]);
  return container;
}

function SelectStock({ row, selected, onSelect }: { row: Row } & Selection) {
  const active = selected === row.code;
  return (
    <button
      type="button"
      className="selectStock"
      aria-label={row.rank + '위 ' + row.name + ' 상세 정보'}
      aria-pressed={active}
      title={active ? '선택 해제 · 1위 자동 표시' : row.name + ' · ' + row.code + ' 상세 보기'}
      onClick={() => onSelect(row.code)}
    />
  );
}

function RankChange({ step }: { step?: number | 'NEW' }) {
  return (
    <div className="shift">
      {step === 'NEW' ? (
        <em>NEW</em>
      ) : step ? (
        <span className={step > 0 ? 'up' : 'down'}>
          {step > 0 ? <ChevronUp /> : <ChevronDown />}
          {Math.abs(step)}
        </span>
      ) : (
        '–'
      )}
    </div>
  );
}

export function ListRankings({ s, moves, ...selection }: RankingProps) {
  const rows = useRankSwap<HTMLDivElement>(s);
  const f = s.settings;
  const prices = ['day', 'price', 'surge'].includes(f.mode);
  return (
    <div className="ranking">
      <div className="columns line">
        <span>순위</span>
        <span>변동</span>
        <span>종목명</span>
        <span>5분 추이</span>
        <span>현재가</span>
        <span>
          {prices && f.mode !== 'day' ? '당일' : f.mode === 'composite' ? '1분' : period(f.period)}
        </span>
        <span>
          {
            {
              surge: '1분',
              price: period(f.period),
              day: '당일',
              yesterday: '전일비',
              power: '강도 변화',
              multi: '조건',
              composite: '종합 점수',
              volume: '거래량',
              value: '거래대금',
            }[f.mode]
          }{' '}
          <ChevronDown />
        </span>
      </div>
      <div className="rows" ref={rows}>
        {s.items.map((r, i) => {
          const step = moves[r.code]?.step;
          const aux =
            prices && f.mode !== 'day' ? r.changeRate : f.mode === 'composite' ? r.one : r.gain;
          const spark = pathData(points(r.spark, 100, 28));
          return (
            <div
              key={r.code}
              data-place={i + 1}
              className={'stock line' + (step === 'NEW' ? ' entering' : '')}
              style={{ transform: 'translateY(' + 100 * i + '%)' }}
            >
              <b className="place">{r.rank}</b>
              <RankChange step={step} />
              <div className="stockName">
                <b>{r.name}</b>
                {r.hits.length >= f.count && <small>동시 {r.hits.length}</small>}
              </div>
              <svg
                viewBox="-2 -3 104 34"
                className={'spark ' + (r.five == null ? '' : r.five < 0 ? 'down' : 'up')}
                aria-label="5분 가격"
              >
                <path
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.6}
                  strokeLinejoin="round"
                  d={spark}
                />
              </svg>
              <span key={r.price} className="quote">
                {r.price.toLocaleString('ko-KR')}
              </span>
              <span className={aux == null ? '' : aux < 0 ? 'down' : 'up'}>{signed(aux)}</span>
              <strong className={score(r.score, f.mode).length > 7 ? 'wide' : ''}>
                {score(r.score, f.mode)}
              </strong>
              <SelectStock row={r} {...selection} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Use the security code so a stock keeps its colour when its rank changes.
const palette = [
  '#337cef',
  '#de6b22',
  '#059b88',
  '#8952e2',
  '#d83f76',
  '#178bc5',
  '#479531',
  '#bd4bc5',
  '#5463ed',
  '#db4748',
  '#008fa4',
];
function barColor(code: string) {
  let n = 0;
  for (const c of code) n = (n * 10 + c.charCodeAt(0)) % palette.length;
  return palette[n];
}

function scaleTicks(max: number) {
  const base = 10 ** Math.floor(Math.log10(max / 5));
  const step = [1, 2, 2.5, 5, 10]
    .map((n) => n * base)
    .reduce((a, b) => (Math.abs(max / a - 5) < Math.abs(max / b - 5) ? a : b));
  return Array.from({ length: Math.floor(max / step) + 1 }, (_, i) =>
    Number((i * step).toPrecision(4)),
  );
}

export function GraphRankings({ s, moves, ...selection }: RankingProps) {
  const rows = useRankSwap<HTMLOListElement>(s);
  const { mode } = s.settings;
  const max = mode === 'composite' ? 100 : mode === 'multi' ? 4 : s.items[0].score;
  const position = (value: number) => (100 * value) / max + '%';

  return (
    <div className="race">
      <div className="racePlaces" aria-hidden="true">
        {s.items.map(({ rank }) => (
          <b key={rank} className="place" data-place={rank}>
            {rank}
          </b>
        ))}
      </div>
      <div className="racePlot">
        <div className="raceScale" aria-hidden="true">
          {scaleTicks(max).map((n) => (
            <span key={n} style={{ left: position(n) }}>
              <small>
                {n}
                {n > 0 && s.unit}
              </small>
            </span>
          ))}
        </div>
        <ol ref={rows} aria-label={labels[mode] + ' 그래프 순위'}>
          {s.items.map((r) => {
            const step = moves[r.code]?.step;
            const value = score(r.score, mode);
            return (
              <li
                key={r.code}
                data-place={r.rank}
                style={
                  {
                    '--bar': barColor(r.code),
                    '--length': position(r.score),
                    '--value-length': value.length,
                    transform: 'translateY(' + (r.rank - 1) * 100 + '%)',
                    zIndex: 11 - r.rank,
                  } as CSSProperties
                }
              >
                <div className="raceBar">
                  <div className="raceLabel">
                    <b
                      title={
                        r.name + ' · ' + r.code + ' · ' + r.price.toLocaleString('ko-KR') + '원'
                      }
                    >
                      {r.name}
                    </b>
                    <div className="raceResult">
                      <span data-market={r.market}>{r.market}</span>
                      <strong>{value}</strong>
                      <RankChange step={step} />
                    </div>
                  </div>
                </div>
                <SelectStock row={r} {...selection} />
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
