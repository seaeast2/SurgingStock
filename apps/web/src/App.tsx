import { useEffect, useState } from 'react';
import './styles.css';

type Stock = {
  name: string;
  market: 'KOSPI' | 'KOSDAQ';
  price: number;
  changeRate: number;
};

const markets = ['전체', 'KOSPI', 'KOSDAQ'] as const;

export function App() {
  const [market, setMarket] = useState<(typeof markets)[number]>('전체');
  const [stocks, setStocks] = useState<Stock[]>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    setStocks(undefined);
    fetch('/api/rankings?mode=day&market=' + (market === '전체' ? 'all' : market), {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(response.statusText);
        const data = await response.json();
        setStocks(data.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [market]);

  const rows = stocks;

  return (
    <main>
      <header>
        <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="9" fill="#67eed0" />
          <path d="m6 22 7-8 5 4 8-10m-8 0h8v8" fill="none" stroke="#0b101b" strokeWidth="3" />
        </svg>
        SurgingStock
        <a className="broadcast-link" href="/broadcast">
          방송 화면 보기 ↗
        </a>
      </header>
      <section aria-labelledby="title">
        <h1 id="title">
          급등주 순위 <span>예시 데이터</span>
        </h1>
        <div className="markets" role="group" aria-label="시장 선택">
          {markets.map((item) => (
            <button key={item} aria-pressed={market === item} onClick={() => setMarket(item)}>
              {item}
            </button>
          ))}
        </div>
        {failed ? (
          <p role="alert">순위를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.</p>
        ) : !rows ? (
          <p role="status">순위를 불러오는 중입니다.</p>
        ) : (
          <table aria-label={market + ' 급등주 순위'}>
            <thead>
              <tr>
                <th>순위</th>
                <th>종목</th>
                <th>현재가</th>
                <th aria-sort="descending">등락률 ↓</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((stock, index) => (
                <tr key={stock.name}>
                  <td>{index + 1}</td>
                  <th scope="row">
                    {stock.name}
                    <small>{stock.market}</small>
                  </th>
                  <td>{stock.price.toLocaleString('ko-KR')}원</td>
                  <td className="rate">
                    +{stock.changeRate.toFixed(2)}%
                    <div className="bar" aria-hidden="true">
                      <div style={{ width: `${(stock.changeRate / rows[0].changeRate) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
