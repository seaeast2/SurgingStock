import type { Frame, Track } from './engine.js';

const names = [
  '한빛로보틱스',
  '오름에너지',
  '새벽반도체',
  '푸른모빌리티',
  '나래광학',
  '다온바이오',
  '하늘시스템',
  '루멘테크',
  '우리항공',
  '해솔소재',
  '온빛메디컬',
  '미래전력',
  '은하정밀',
  '가온센서',
  '솔라네트',
  '넥스트칩스',
  '누리디지털',
  '세움전기',
  '아라조선',
  '새롬통신',
  '소망건설',
  '하루소프트',
  '한결금속',
  '바른데이터',
  '나무제약',
  '미르엔진',
  '시온헬스',
  '지온모터스',
  '솔빛산업',
  '봄날물류',
];
const clamp = (n: number) => Math.min(1, Math.max(0, n));

function series(name: string, i: number): Track {
  const base = [27440, 52300, 16900][i] ?? 3100 + ((i * 7723) % 91000);
  const volume = [3.4, 8.2, 4.2][i] ?? 1.65 + ((i * 13) % 30) / 10;
  const value = [2.4, 3.7, 5.6][i] ?? 1.3 + ((i * 7) % 40) / 10;
  const sharesUnit = i === 1 ? 10000 : 6000 + i * 700;
  const valueUnit = i === 2 ? 200000000 : sharesUnit * base;
  const track: Track = {
    name,
    market: i % 2 ? 'KOSPI' : 'KOSDAQ',
    code: String(910001 + i),
    ticks: [],
    day: [],
  };
  const prices: number[] = [];
  // The demo plays 60 seconds, with a full 15-minute lead-in before frame zero.
  for (let t = -900; t < 60; t++) {
    const w = t + i * 47;
    const wave =
      Math.sin(w / 18) * 0.39 +
      Math.sin(w / 7) * 0.22 +
      Math.sin(w / 2.8) * 0.11 +
      Math.sin(w * 3.7) * 0.065;
    const momentum =
      i === 0
        ? 0.5 + 2.55 * clamp(t - 6) + 0.45 * clamp(t - 12)
        : i === 1
          ? -2.1
          : i === 2
            ? 2.79 + 0.1 * Math.sin(t / 3)
            : t < 17 && i === 3
              ? 3.35 + 0.03 * Math.sin(t)
              : t < 17 && i === 4
                ? 3.17 + 0.05 * Math.cos(t)
                : 3.54 - i * 0.106 + 0.18 * Math.sin(w / 4) + 0.09 * Math.cos(w / 7);
    const price = Math.round(
      t < 0 ? base * (1 + ((t + 60) * 0.009 + wave) / 100) : prices[t + 840] * (1 + momentum / 100),
    );
    prices.push(price);
    const cum = (unit: number, factor: number) =>
      Math.round(
        unit *
          (30 +
            Math.min(0, t + 60) / 60 +
            (Math.max(0, t + 60) * factor) / 60 +
            (Math.max(0, t) / 300) * factor * (factor - 1)),
      );
    const prevClose = base / (1 + (((i * 7) % 19) + 4.5) / 100);
    track.ticks.push({
      time: t,
      price,
      change: (price / prevClose - 1) * 100,
      power:
        i === 0
          ? 110 + 32 * clamp((t - 40) / 6)
          : 100 +
            i +
            (Math.max(0, t + 60) / 60) * (volume >= 3 && value >= 3 ? 12 : 10 + ((i * 7) % 21)),
      volume: cum(sharesUnit, volume),
      value: cum(valueUnit, value),
      previous: Math.floor((sharesUnit * (24 + t / 60)) / (1.1 + (i % 7))),
    });
    if (t % 10 === 0) track.day!.push([t, price]);
  }
  return track;
}

const tape = names.map(series);
const start = Date.UTC(2026, 11, 29, 1, 24) / 1000;

// Demo and replay use a synthetic trading clock. No production data is mixed in.
export function demoFrame(seq: number, replay: boolean): Frame {
  const second = ((seq % 60) + 60) % 60;
  const time = start + second;
  return {
    time,
    asOf: time,
    cycle: Math.floor(seq / 60),
    source: replay ? 'replay' : 'demo',
    status: 'ready',
    tracks: tape.map((t) => ({
      ...t,
      ticks: t.ticks.slice(0, second + 901),
      day: t.day!.filter(([s]) => s <= second + start),
    })),
  };
}

for (const track of tape) {
  for (const tick of track.ticks) tick.time += start;
  for (const p of track.day!) p[0] += start;
}
