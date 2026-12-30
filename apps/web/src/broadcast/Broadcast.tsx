import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Activity,
  AudioLines,
  ChartBar,
  ChartNoAxesCombined,
  Crown,
  Layers3,
  ListOrdered,
  Pause,
  Pin,
  Play,
  Repeat2,
  Radio,
  Settings2,
  Timer,
  TrendingUp,
  X,
  Zap,
} from 'lucide-react';
import {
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
import { GraphRankings, ListRankings } from './Rankings';
import Settings from './Settings';
import { Chart } from './Chart';
import '@fontsource-variable/pretendard';
import './broadcast.css';
import './graph.css';

const icons = { price: TrendingUp, volume: AudioLines, value: Layers3, power: Zap };
const statusLabels = {
  ready: '',
  waiting: '시세 수집 중',
  unconfigured: '실시간 연결 미설정',
  auction: '종가 단일가',
  opening: '시가 대기',
  intermission: '정규장 마감',
  closed: '장 마감',
  delayed: '시세 지연',
};
const delayLabels = {
  auth: 'LS 인증 지연',
  socket: 'LS 연결 지연',
  ranking: '순위 조회 지연',
  trade: '체결 지연',
};
const nextMode = (o: Options) => o.rotation[(o.rotation.indexOf(o.mode) + 1) % o.rotation.length];
const pendingLabel = (s: Snapshot) =>
  s.status === 'ready' || s.status === 'waiting' ? '수집 중' : '이력 부족';

type View = 'list' | 'graph';

function useOptions() {
  const [view, setView] = useState<View>(() =>
    new URLSearchParams(location.search).get('view') === 'graph' ? 'graph' : 'list',
  );
  function chooseView(next: View) {
    setView(next);
    const url = new URL(location.href);
    url.searchParams.set('view', next);
    history.replaceState(history.state, '', url);
  }
  const [o, set] = useState(read);
  const [open, showSettings] = useState(false);
  const [remaining, count] = useState(o.interval);
  const from = useMemo(() => (o.show ? Math.floor(Date.now() / 1000) : 0), [o.show]);
  const [selected, setSelected] = useState<string>();
  const feed = useFeed(query(o, from), selected, o.rolling ? o.rollInterval : undefined);
  const code = o.rolling ? feed.frame?.chart?.code : selected;
  const focused = feed.frame?.items.find((r) => r.code === code);
  function select(code?: string) {
    setSelected(code);
    set((prev) => (prev.rolling ? { ...prev, rolling: false } : prev));
  }
  useEffect(() => {
    if (o.rolling || !focused) setSelected(undefined);
  }, [o.rolling, focused]);
  const paused = open || feed.offline || feed.frame?.status !== 'ready';
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (open || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') select(undefined);
      else if (k === 'h') showSettings(true);
      else if (k === 'g' || e.code === 'KeyG') chooseView(view === 'list' ? 'graph' : 'list');
      else if (k === 'r') set((old) => ({ ...old, show: false, auto: !old.auto }));
      else if (k === 'q')
        set((old) => ({
          ...old,
          quality: qualities[(qualities.indexOf(old.quality) + 1) % qualities.length],
        }));
      else if (/^[1-9]$/.test(k))
        set((old) => ({ ...old, auto: false, show: false, mode: modes[+k - 1] }));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, view]);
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
  return { o, set, feed, open, showSettings, remaining, view, chooseView, focused, select };
}

type FeedView = ReturnType<typeof useFeed>;

function Spotlight({
  s,
  top,
  o,
  flash,
  onClear,
}: {
  s: Snapshot;
  top: Row;
  o: Options;
  flash: FeedView['flash'];
  onClear?: () => void;
}) {
  const f = s.settings;
  const value = score(top.score, f.mode);
  const composite = f.mode === 'composite';
  return (
    <article
      className="focus"
      style={{ '--name-length': top.name.length, '--value-length': value.length } as CSSProperties}
    >
      {flash && <div key={flash.id} className={'burst ' + flash.kind} />}
      <div className="hero">
        <div className="heroName">
          {onClear ? (
            <button
              className="crown pinned"
              onClick={onClear}
              title="선택 해제 · 1위 자동 표시 (Esc)"
              aria-label="선택 해제하고 1위 보기"
            >
              {o.rolling ? <Repeat2 /> : <Pin />} {top.rank}위 <X />
            </button>
          ) : (
            <span className="crown">
              <Crown /> 1위
            </span>
          )}
          <b className={top.name.length > 10 ? 'long' : ''}>{top.name}</b>
        </div>
        <div className="ticker">
          {top.market}　{top.code}
        </div>
      </div>
      <div className="heroValue">
        <strong className={value.length > 7 ? 'wide' : ''}>{value}</strong>
        <div>
          <b>{amountPrice(top.price)}</b>
          <span className={(top.changeRate ?? 0) < 0 ? 'down' : 'up'}>
            당일 {signed(top.changeRate)}
          </span>
        </div>
      </div>
      <div className="detail">
        {basis(f.mode, f)}　·　{detail(top, f, pendingLabel(s))}
      </div>
      <Chart frame={s} top={top} options={o} burst={flash?.id} />
      <div className="stats">
        {signals.map((sig) => {
          const n = sig === 'price' ? (composite ? top.one : top.gain) : top[sig];
          return (
            <div key={sig} className={!composite && top.hits.includes(sig) ? 'lit' : ''}>
              <small>{sig === 'price' ? period(composite ? 60 : f.period) : short[sig]}</small>
              <b>
                {n == null
                  ? pendingLabel(s)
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
  const { o, set, feed, open, showSettings, remaining, view, chooseView, focused, select } =
    useOptions();
  const graph = view === 'graph';
  const s = feed.frame;
  const f = s?.settings ?? o;
  const top = focused ?? s?.items[0];
  const selection = {
    selected: focused?.code,
    onSelect: (code: string) => select(!o.rolling && focused?.code === code ? undefined : code),
  };
  const state = feed.offline
    ? '연결 지연'
    : !s
      ? '연결 중'
      : s.delayReason
        ? delayLabels[s.delayReason]
        : s.rankingDelayed
          ? delayLabels.ranking
          : statusLabels[s.status];
  const source = s?.source ?? o.source;
  const emptyLabel = s?.pending
    ? '비교할 체결 이력이 부족합니다'
    : s?.belowMinimum && s.belowMinimum === s.observed
      ? '최소 거래대금을 충족한 종목이 없습니다'
      : '조건을 충족한 종목이 없습니다';
  const canShowDay =
    source === 'live' && !!s?.observed && !feed.offline && (f.mode !== 'day' || f.rising);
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
        <div className="viewSwitch" role="group" aria-label="순위 보기 방식">
          <button aria-pressed={!graph} onClick={() => chooseView('list')} title="목록 보기 (G)">
            <ListOrdered /> 목록
          </button>
          <button aria-pressed={graph} onClick={() => chooseView('graph')} title="그래프 보기 (G)">
            <ChartBar /> 그래프
          </button>
        </div>
        <button
          className="rolling"
          aria-pressed={o.rolling}
          title={o.rolling ? '종목 롤링 끄기' : '1위부터 ' + o.rollInterval + '초 간격으로 롤링'}
          onClick={() => set({ ...o, rolling: !o.rolling })}
        >
          {o.rolling ? <Pause /> : <Play />} 롤링
        </button>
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
      <div className={graph ? 'content graphView' : 'content'}>
        <section className="left">
          <div className="heading">
            {graph ? <ChartBar /> : <ChartNoAxesCombined />}
            <h1>
              {labels[f.mode]} <span>TOP 10</span>
            </h1>
            <span className="criteria">{basis(f.mode, f)}</span>
            <span className="coverage">
              <span>
                통합 · 관찰 {s?.observed ?? 0}종목
                {s?.compared != null && ' · 비교 ' + s.compared}
                {s?.scanDelayed && ' · 시장 탐색 지연'}
              </span>
              <span>
                {s?.pending ? pendingLabel(s) + ' ' + s.pending : ''}
                {s?.belowMinimum ? ' 하한 미달 ' + s.belowMinimum : ''}
              </span>
            </span>
          </div>
          {!top && canShowDay ? (
            <div className="empty liveEmpty">
              <strong>{emptyLabel}</strong>
              <span>
                {f.rising ? '가격 상승 필터를 해제하고 ' : 'LS 순위 조회로 '}
                오늘 상승률을 볼 수 있습니다.
              </span>
              <button onClick={() => set({ ...o, mode: 'day', auto: false, rising: false })}>
                오늘 상승률 보기
              </button>
            </div>
          ) : !s || !top ? (
            <div className="empty">{state || emptyLabel}</div>
          ) : graph ? (
            <GraphRankings key={f.mode + s.cycle} s={s} moves={feed.moves} {...selection} />
          ) : (
            <ListRankings s={s} moves={feed.moves} {...selection} />
          )}
        </section>
        <aside>
          {s && top ? (
            <Spotlight
              s={s}
              top={top}
              o={o}
              flash={feed.flash?.code === top.code ? feed.flash : undefined}
              onClear={focused ? () => select(undefined) : undefined}
            />
          ) : (
            <div className="focus empty">{state || '선두 종목 대기 중'}</div>
          )}
          {!graph && s && <Leaders s={s} />}
        </aside>
      </div>
      <footer className="events">
        <b>
          <Zap fill="currentColor" />
          급등 속보
        </b>
        {s?.source === 'live' && !feed.offline && s.status !== 'ready' && top && (
          <div>
            {labels[f.mode]}　·　{s.asOfKind === 'quote' ? 'LS 조회' : '마지막 체결'}{' '}
            {kst(s.asOf ?? 0)} 기준
          </div>
        )}
        {s?.preview && !feed.offline && s.status === 'ready' && (
          <div className="minutePreview">
            <time>{kst(s.preview.end)} 기준</time>
            분봉 기준 예비 후보　{s.preview.items.map(item =>
              item.name + ' +' + item.one.toFixed(2) + '%').join('　')}
          </div>
        )}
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
