import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Activity,
  AudioLines,
  ChartNoAxesCombined,
  ChevronDown,
  ChevronUp,
  Crown,
  Layers3,
  Radio,
  Settings2,
  Timer,
  TrendingUp,
  Zap,
} from 'lucide-react';
import {
  amount,
  basis,
  colors,
  detail,
  kst,
  labels,
  modes,
  period,
  qualities,
  query,
  read,
  save,
  score,
  short,
  signals,
  signed,
  type Options,
  type Row,
  type Snapshot,
} from './board';
import { useFeed } from './useFeed';
import Settings from './Settings';
import { Chart, pathData, points } from './Chart';
import '@fontsource-variable/pretendard';
import './broadcast.css';

const icons = { price: TrendingUp, volume: AudioLines, value: Layers3, power: Zap };
const statusLabels = {
  ready: '',
  waiting: '시세 수집 중',
  unconfigured: '실시간 연결 미설정',
  closed: '장 마감',
  delayed: '시세 지연',
};
const nextMode = (o: Options) => o.rotation[(o.rotation.indexOf(o.mode) + 1) % o.rotation.length];

function useOptions() {
  const [o, set] = useState(read);
  const [open, showSettings] = useState(false);
  const [remaining, count] = useState(o.interval);
  const from = useMemo(() => (o.show ? Math.floor(Date.now() / 1000) : 0), [o.show]);
  const feed = useFeed(query(o, from));
  const paused = open || feed.offline || feed.frame?.status !== 'ready';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (open || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === 'h') showSettings(true);
      else if (k === 'r') set((old) => ({ ...old, show: false, auto: !old.auto }));
      else if (k === 'q')
        set((old) => ({
          ...old,
          quality: qualities[(qualities.indexOf(old.quality) + 1) % qualities.length],
        }));
      else if (/^[1-8]$/.test(k))
        set((old) => ({ ...old, auto: false, show: false, mode: modes[+k - 1] }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  useEffect(() => {
    count(o.interval);
    if (!o.auto || paused) return;
    let left = o.interval;
    const timer = setInterval(() => {
      if (--left <= 0) {
        left = o.interval;
        set((prev) => ({ ...prev, mode: nextMode(prev) }));
      }
      count(left);
    }, 1000);
    return () => clearInterval(timer);
  }, [o, paused]);
  return { o, set, feed, open, showSettings, remaining };
}

type FeedView = ReturnType<typeof useFeed>;
function Rankings({ s, moves }: { s: Snapshot; moves: FeedView['moves'] }) {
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
        <span>{prices && f.mode !== 'day' ? '당일' : period(f.period)}</span>
        <span>
          {
            {
              surge: '1분',
              price: period(f.period),
              day: '당일',
              yesterday: '전일비',
              power: '강도 변화',
              multi: '조건',
              volume: '거래량',
              value: '거래대금',
            }[f.mode]
          }{' '}
          <ChevronDown />
        </span>
      </div>
      <div className="rows">
        {s.items.map((r, i) => {
          const step = moves[r.code]?.step;
          const aux = prices && f.mode !== 'day' ? r.changeRate : r.gain;
          const spark = pathData(points(r.spark, 100, 28));
          return (
            <div
              key={r.code}
              data-place={i + 1}
              className={'stock line' + (step === 'NEW' ? ' entering' : '')}
              style={{ transform: 'translateY(' + 100 * i + '%)' }}
            >
              <b className="place">{r.rank}</b>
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
            </div>
          );
        })}
        {!s.items.length && (
          <div className="empty">
            {statusLabels[s.status] ||
              (s.pending ? '비교 구간 수집 중' : '조건을 충족한 종목이 없습니다')}
          </div>
        )}
      </div>
    </div>
  );
}

function Spotlight({
  s,
  top,
  o,
  flash,
}: {
  s: Snapshot;
  top: Row;
  o: Options;
  flash: FeedView['flash'];
}) {
  const f = s.settings;
  return (
    <article className="focus">
      {flash && <div key={flash.id} className={'burst ' + flash.kind} />}
      <div className="hero">
        <div className="heroName">
          <span className="crown">
            <Crown />
            1위
          </span>
          <b className={top.name.length > 10 ? 'long' : ''}>{top.name}</b>
        </div>
        <div className="ticker">
          {top.market}　{top.code}
        </div>
      </div>
      <div className="heroValue">
        <strong className={score(top.score, f.mode).length > 7 ? 'wide' : ''}>
          {score(top.score, f.mode)}
        </strong>
        <div>
          <b>{amountPrice(top.price)}</b>
          <span className={(top.changeRate ?? 0) < 0 ? 'down' : 'up'}>
            당일 {signed(top.changeRate)}
          </span>
        </div>
      </div>
      <div className="detail">
        {basis(f.mode, f)}　·　{detail(top, f)}
      </div>
      <Chart frame={s} top={top} options={o} burst={flash?.id} />
      <div className="stats">
        {signals.map((sig) => {
          const n = sig === 'price' ? top.gain : top[sig];
          return (
            <div key={sig} className={top.hits.includes(sig) ? 'lit' : ''}>
              <small>{sig === 'price' ? period(f.period) : short[sig]}</small>
              <b>
                {n == null
                  ? '수집 중'
                  : sig === 'price'
                    ? signed(n)
                    : sig === 'power'
                      ? signed(n, '%p')
                      : n.toFixed(1) + '배'}
              </b>
            </div>
          );
        })}
      </div>
    </article>
  );
}
function amountPrice(n: number) {
  return n.toLocaleString('ko-KR') + '원';
}
function Leaders({ s }: { s: Snapshot }) {
  const mode = s.settings.mode;
  return (
    <section className="leaders">
      <h2>
        <Activity />
        지표별 1위
      </h2>
      {signals
        .filter((sig) => sig !== mode)
        .slice(0, 3)
        .map((sig) => {
          const leader = s.leaders[sig];
          const Icon = icons[sig];
          return (
            <div
              className="leaderLine"
              key={sig}
              style={{ '--tone': colors[sig] } as CSSProperties}
            >
              <span>
                <Icon />
                {short[sig]} <small>{sig === 'price' ? period(s.settings.period) : '1분'}</small>
              </span>
              <b key={leader?.code}>{leader?.name ?? '—'}</b>
              <strong>{leader ? score(leader.score, sig) : '—'}</strong>
            </div>
          );
        })}
    </section>
  );
}

export default function Broadcast() {
  const { o, set, feed, open, showSettings, remaining } = useOptions();
  const s = feed.frame;
  const f = s?.settings ?? o;
  const top = s?.items[0];
  const state = feed.offline ? '연결 지연' : s ? statusLabels[s.status] : '연결 중';
  const source = s?.source ?? o.source;
  useEffect(() => {
    document.title = 'SurgingStock · 급등주 방송';
  }, []);
  const style = {
    '--accent': colors[f.mode],
    '--safe': o.padding + '%',
    '--position': Math.max(0, (top?.rank ?? 1) - 1),
  } as CSSProperties;
  return (
    <main className="stage" data-motion={o.motion} style={style}>
      <header className="mast">
        <a href="/" className="brand" aria-label="Surging Stock 홈">
          <svg viewBox="0 0 50 38" fill="currentColor">
            <path d="M1 35 10 15h9l-9 20zm14 0L28 6h9L24 35zm14 0L43 3h7L38 35z" />
          </svg>
          SURGING<span>STOCK</span>
        </a>
        <nav aria-label="시장">
          {(['all', 'KOSPI', 'KOSDAQ'] as const).map((m) => (
            <button key={m} aria-pressed={f.market === m} onClick={() => set({ ...o, market: m })}>
              {m === 'all' ? '전체' : m}
            </button>
          ))}
        </nav>
        <div className="readout">
          {state && <span className="warning">{state}</span>}
          <span className={'flag ' + (source === 'live' && !state ? 'on' : '')}>
            <Radio />
            {source === 'demo'
              ? '예시 데이터'
              : source === 'replay'
                ? '예시 다시보기'
                : s?.paper
                  ? 'LS 모의투자'
                  : state
                    ? 'LS 시세'
                    : 'LIVE'}
          </span>
          <time>
            {kst(s?.asOf ?? 0)} <small>KST</small>
          </time>
          <button
            className="configure"
            aria-label="방송 설정"
            title="방송 설정 (H)"
            onClick={() => showSettings(true)}
          >
            <Settings2 />
          </button>
        </div>
      </header>
      <div className="content">
        <section className="left">
          <div className="heading">
            <ChartNoAxesCombined />
            <h1>
              {labels[f.mode]} <span>TOP 10</span>
            </h1>
            <span className="criteria">{basis(f.mode, f)}</span>
            <span className="coverage">
              통합　·　관찰 {s?.observed ?? 0}종목{s?.pending ? '　수집 중 ' + s.pending : ''}
            </span>
          </div>
          {s ? <Rankings s={s} moves={feed.moves} /> : <div className="empty">{state}</div>}
        </section>
        <aside>
          {s && top ? (
            <Spotlight s={s} top={top} o={o} flash={feed.flash} />
          ) : (
            <div className="focus empty">{state || '선두 종목 대기 중'}</div>
          )}
          {s && <Leaders s={s} />}
        </aside>
      </div>
      <footer className="events">
        <b>
          <Zap fill="currentColor" />
          급등 속보
        </b>
        {feed.events.map((e, i) => (
          <div key={e.time + '-' + e.text}>
            <time>{kst(e.time)}</time>
            {e.text}
          </div>
        ))}
        {o.auto && (
          <span>
            <Timer />
            {remaining <= 3 ? '다음  ' + labels[nextMode(o)] : '자동 순환'}　{remaining}s
          </span>
        )}
        {o.show && <span>60초 시연　{((s?.time ?? 0) % 60) + 1}s</span>}
      </footer>
      {feed.flash?.kind === 'crown' && <div key={feed.flash.id} className="streak" />}
      {open && (
        <Settings
          options={o}
          apply={(v) => {
            save(v);
            set(v);
            showSettings(false);
          }}
          close={() => showSettings(false)}
        />
      )}
    </main>
  );
}
