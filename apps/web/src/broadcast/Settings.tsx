import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Check, X } from 'lucide-react';
import { initial, labels, modes, period, periods, qualities, type Options } from './board';

const fields = [
  ['gain', '가격 상승률 (%)', 0.1, 0, 1000],
  ['volume', '거래량 (배)', 0.1, 1, 10000],
  ['shares', '1분 최소 거래량 (주)', 1, 0, 1e12],
  ['value', '거래대금 (배)', 0.1, 1, 10000],
  ['won', '거래대금 급증 하한 (원)', 1, 0, 1e15],
  ['minTurnover', '급등 순위 최소 거래대금 (원)', 1, 0, 1e15],
  ['power', '체결강도 변화 (%p)', 1, 0, 10000],
  ['count', '동시 충족 개수', 1, 2, 4],
  ['padding', '화면 여백 (%)', 1, 1, 9],
  ['interval', '지표 순환 간격 (초)', 1, 5, 300],
  ['rollInterval', '종목 롤링 간격 (초)', 1, 1, Number.MAX_SAFE_INTEGER],
] as const;

export default function Settings({
  options,
  apply,
  close,
}: {
  options: Options;
  apply: (o: Options) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, set] = useState(options);
  const patch = (changes: Partial<Options>) => set((d) => ({ ...d, ...changes }));
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog ref={dialog} onCancel={close} className="setup" aria-label="방송 설정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
        }}
      >
        <div className="setupTitle">
          <strong>방송 설정</strong>
          <button type="button" onClick={close} aria-label="닫기">
            <X />
          </button>
        </div>
        <div className="inputs">
          <label>
            데이터
            <select
              value={draft.show ? 'show' : draft.source}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'show')
                  patch({ ...initial, show: true, source: 'replay', motion: draft.motion });
                else patch({ source: v as Options['source'], show: false });
              }}
            >
              <option value="demo">예시 데이터</option>
              <option value="live">LS 실시간</option>
              <option value="replay">예시 다시보기</option>
              <option value="show">60초 자동 시연</option>
            </select>
          </label>
          <label>
            시장
            <select
              value={draft.market}
              onChange={(e) => patch({ market: e.target.value as Options['market'] })}
            >
              <option value="all">전체</option>
              <option>KOSPI</option>
              <option>KOSDAQ</option>
            </select>
          </label>
          <label>
            순위 기준
            <select
              value={draft.mode}
              onChange={(e) => patch({ mode: e.target.value as Options['mode'], show: false })}
            >
              {modes.map((m) => (
                <option key={m} value={m}>
                  {labels[m]}
                </option>
              ))}
            </select>
          </label>
          <label>
            가격 비교 구간
            <select value={draft.period} onChange={(e) => patch({ period: +e.target.value })}>
              {periods.map((n) => (
                <option key={n} value={n}>
                  {period(n)}
                </option>
              ))}
            </select>
          </label>
          <label>
            그래픽 품질
            <select
              value={draft.quality}
              onChange={(e) => patch({ quality: e.target.value as Options['quality'] })}
            >
              {qualities.map((q, i) => (
                <option key={q} value={q}>
                  {['고화질', '표준', '저사양', '2D'][i]}
                </option>
              ))}
            </select>
          </label>
          <label>
            화면 주사율
            <select value={draft.fps} onChange={(e) => patch({ fps: +e.target.value })}>
              <option value={30}>30 fps</option>
              <option value={60}>60 fps</option>
            </select>
          </label>
          {fields.map(([k, title, step, min, max]) => (
            <label key={k}>
              {title}
              <input
                type="number"
                required
                min={min}
                max={max}
                step={step}
                value={Number.isNaN(draft[k]) ? '' : draft[k]}
                onChange={(e) => patch({ [k]: e.target.valueAsNumber })}
              />
            </label>
          ))}
        </div>
        <small>
          급등 순위 최소 거래대금은 지금 급등과 종합 급등의 최근 1분에 적용됩니다. 0원이면
          해제됩니다.
        </small>
        <div className="toggles">
          <label>
            <input
              type="checkbox"
              checked={draft.motion === 'full'}
              onChange={(e) => patch({ motion: e.target.checked ? 'full' : 'auto' })}
            />{' '}
            방송용 모션 켜기
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.rising}
              onChange={(e) => patch({ rising: e.target.checked })}
            />{' '}
            가격도 상승한 종목만
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.auto}
              onChange={(e) => patch({ auto: e.target.checked, show: false })}
            />{' '}
            지표 자동 순환
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.rolling}
              onChange={(e) => patch({ rolling: e.target.checked })}
            />{' '}
            종목 롤링 (1~10위)
          </label>
        </div>
        <small>순환 순서 · 버튼으로 선택, 화살표로 앞으로 이동</small>
        <div className="order">
          {[...draft.rotation, ...modes.filter((m) => !draft.rotation.includes(m))].map((m) => {
            const i = draft.rotation.indexOf(m);
            return (
              <span key={m}>
                <button
                  type="button"
                  aria-pressed={i >= 0}
                  disabled={i >= 0 && draft.rotation.length === 1}
                  onClick={() =>
                    patch({
                      rotation:
                        i < 0 ? [...draft.rotation, m] : draft.rotation.filter((x) => x !== m),
                    })
                  }
                >
                  {i >= 0 ? i + 1 + '  ' : ''}
                  {labels[m]}
                </button>
                {i > 0 && (
                  <button
                    type="button"
                    aria-label={labels[m] + ' 앞으로'}
                    onClick={() => {
                      const rotation = [...draft.rotation];
                      [rotation[i], rotation[i - 1]] = [rotation[i - 1], rotation[i]];
                      patch({ rotation });
                    }}
                  >
                    <ArrowUp size={14} />
                  </button>
                )}
              </span>
            );
          })}
        </div>
        <small>1–9 순위 고정　 G 목록·그래프　 R 자동 순환　 Q 품질　 H 설정　 Esc 닫기</small>
        <div className="actions">
          <button type="button" onClick={() => set(initial)}>
            기본값 복원
          </button>
          <button type="submit">
            <Check size={18} />
            저장 및 적용
          </button>
        </div>
      </form>
    </dialog>
  );
}
