# SurgingStock

국내 주식의 급등 순위를 방송용 전광판으로 보여주는 React + Three.js + NestJS 프로젝트다. 가상 시세 30종목으로 바로 시작할 수 있다. LS증권 모드는 서버에서 시세를 조회하며 주문 기능은 없다.

## 실행

Node.js 22.13 이상과 npm을 사용한다. 저장소 루트에서 실행한다.

```sh
npm ci
npm run dev
```

| 주소 | 용도 |
| --- | --- |
| [일반 화면](http://localhost:5173/) | 예시 당일 상승률 순위와 시장 필터 |
| [방송 화면](http://localhost:5173/broadcast) | 저장한 설정을 적용한다. 최초 기본값은 예시 데이터다. |
| [그래프 순위표 시연](http://localhost:5173/broadcast?view=graph&show=1&motion=full) | 예시 데이터로 가로 막대와 순위가 바뀌는 모습을 60초마다 반복한다. |
| [60초 시연](http://localhost:5173/broadcast?source=replay&show=1) | 가격, 거래량, 거래대금, 체결강도, 동시 급등을 순서대로 재생한다. |
| [LS 실시간](http://localhost:5173/broadcast?source=live&show=0&mode=day) | 서버의 LS 키를 사용해 오늘 상승률부터 표시한다. |

PowerShell 실행 정책으로 npm.ps1이 차단되면 `npm.cmd`를 사용한다. `npm run dev:api`, `npm run dev:web`으로 각각 실행할 수 있다. Vite는 개발 중 `/api`를 기본 포트 3000으로 전달한다.

## 방송 조작

오른쪽 위 설정 아이콘 또는 **H**로 설정을 연다. OBS에서는 브라우저 소스의 ‘상호작용’을 먼저 연다.

상단의 **목록**과 **그래프** 버튼 또는 **G**로 보기를 전환한다. 시장, 지표, 시세 연결, 급등 속보와 자동 순환 타이머가 그대로 유지된다. 주소에 `view=graph`를 지정하면 그래프로 시작하고 `view=list` 또는 생략 시 기존 목록으로 시작한다. OBS에서 두 장면에 서로 다른 보기를 지정할 수 있다.

그래프의 막대 길이는 같은 시점의 1위 수치를 기준으로 비교한다. 동시 급등은 조건 4개를 모두 충족했을 때 최대 길이가 된다. 종목마다 색이 고정되며 막대 끝에 시장, 지표값, 순위 변동을 표시한다.

| 키 | 기능 |
| --- | --- |
| 1 · 2 · 3 | 지금 급등 · 오늘 상승률 · 전일 동시간 거래량 |
| 4 · 5 · 6 | 가격 급등 · 거래량 급증 · 거래대금 급증 |
| 7 · 8 | 체결강도 급등 · 동시 급등 |
| G | 목록과 그래프 순위표 전환 |
| R | 자동 순환 시작 또는 정지. 기본 20초 간격 |
| Q | 고화질 → 표준 → 저사양 → 2D |
| H · Esc | 설정 열기 · 닫기 |

설정 패널에서 시간 구간, 최저 상승률, 배수와 최소 실적, 상승 종목만 보기, 동시 충족 개수, 시장, 순환 목록과 순서, 30/60fps, 여백을 조정한다. 저장한 값은 같은 브라우저에서 복원하며 URL에 지정한 값이 우선한다. 화면의 예시·다시보기·실시간 표시는 데이터 출처를 나타낸다. 거래량과 거래대금의 배수는 최근 1분 실적을 그 이전 5분의 분당 평균으로 나눈 값이다. 체결강도 변화량은 %p다.

## LS증권 시세 연결

1. [서버 환경 예시](apps/api/.env.example)를 `apps/api/.env`로 복사한다. 이미 파일이 있으면 기존 값을 보존한다.
2. `LS_APP_KEY=`와 `LS_APP_SECRET=` 뒤에 각 값을 넣는다. 키와 시크릿은 NestJS에만 둔다. 기본 REST 주소는 `https://openapi.ls-sec.co.kr:8080`이다. 값을 바꿨으면 API를 재시작한다.
3. 방송 설정의 ‘LS 실시간’을 선택한다. 최초 연결에서 토큰을 발급받고 종목 마스터와 순위 목록을 가져온다. REST는 HTTPS 8080, 실전 WebSocket은 9443, 모의투자 WebSocket은 29443을 쓴다. `LS_WS_MODE=auto`는 실전 서버에서 계좌 유형 불일치(10001)를 알릴 때만 모의투자 서버로 전환한다. 유형을 아는 경우 `paper` 또는 `real`로 직접 지정할 수 있다. 모의투자 서버는 ‘LS 모의투자’로 표시한다.

`t8430`으로 시장을 구분하고 `t1441`, `t1466`, `t1463` 첫 페이지를 고르게 합쳐 통합 시세 후보 최대 60종목을 관찰한다. 관찰 종목 안에서 순위를 계산하므로 시장 전체를 완전히 포괄하지 않는다. `US3` 실시간 체결로 종목별 이력을 쌓고 기준 시점 데이터가 확보된 지표부터 표시한다. 가격 구간은 30초~15분이고 거래량·거래대금 비교에는 6분이 필요하다. 누적 거래대금은 거래량과 가중평균가로 단위가 일치할 때만 원화로 환산한다. 지연이나 연결 종료가 발생하면 예시 데이터로 대체하지 않는다. 실시간 화면을 모두 닫은 후 2분이 지나면 수집을 중단한다.

첫 접속 시 현재 상위 종목의 당일 분봉(`t8452`)을 순차적으로 가져와 차트를 채운다. 이 분봉은 표시용이며 실시간 급등 판정은 실제 수신한 체결로만 계산한다.

실시간 체결이 뜸할 때는 `t8452`의 정규장·동시호가·연장 거래 시간과 장 운영 알림(`JIF`)으로 거래 상태를 구분한다. ‘종가 단일가’, ‘정규장 마감’, ‘시가 대기’, ‘장 마감’ 중에는 체결이 없다는 이유만으로 연결을 다시 열지 않는다. LS 조회 실패나 소켓 장애는 ‘시세 지연’, 방송 화면과 서버 간 수신 중단은 ‘연결 지연’으로 표시한다.

체결 이력이 부족하면 **오늘 상승률 보기**로 LS 조회 기반 순위를 볼 수 있다. 이 버튼은 시장과 보기를 유지하고 자동 순환과 ‘가격도 상승한 종목만’ 필터를 해제한다. 시세 조회값을 체결로 간주해 시간 구간 수익률이나 거래량 급증을 계산하지 않는다. 장 상태와 체결 이력 분리 테스트는 `npm run test -w @surging-stock/api`로 실행한다.

시세 연동에 사용하는 공개 명세는 [LS증권 공식 가이드](https://openapi.ls-sec.co.kr/howto-use)에서 받을 수 있다. [급등주 조사](docs/ls-surge-ranking.md)에서 언급한 로컬 샘플은 실행에 필요하지 않다. 외부 공개 방송 전에 해당 시세의 이용 범위를 확인한다.

## 운영 빌드와 OBS

```sh
npm run build
npm start
```

NestJS가 `apps/web/dist`와 `/api`를 함께 제공한다. 기본 OBS 브라우저 소스 주소는 [http://localhost:3000/broadcast](http://localhost:3000/broadcast)이고 크기는 1920×1080, 초당 30프레임으로 시작한다. URL 예시는 다음과 같다.

- [예시 자동 순환](http://localhost:3000/broadcast?source=demo&show=0&auto=true&interval=20&quality=high&motion=full)
- [60초 반복 시연](http://localhost:3000/broadcast?show=1&quality=high&fps=30&motion=full)
- [그래프 순위표 60초 시연](http://localhost:3000/broadcast?view=graph&show=1&motion=full)
- [LS 오늘 상승률 그래프](http://localhost:3000/broadcast?view=graph&source=live&mode=day&show=0&auto=false&motion=full)
- [LS 시세로 시작](http://localhost:3000/broadcast?source=live&mode=day&show=0&auto=false&motion=full)
- [실시간 거래량](http://localhost:3000/broadcast?source=live&mode=volume&show=0&auto=false&motion=full)

기본 모션은 브라우저의 동작 최소화 설정을 따른다. OBS에서 3D 연출을 사용하려면 ‘방송용 모션 켜기’를 선택하거나 주소에 `motion=full`을 지정한다. `monitor=1`을 추가하면 차트 상단에서 WebGL 활성화 여부를 확인할 수 있다. WebGL이 중단되면 SVG 차트로 전환한다.

서버의 `GET /api/health`는 프로세스 상태를 반환한다. `GET /api/rankings?source=live&mode=day`에서 `source`, `status`, `asOf`, `observed`, `pending`을 확인한다. 같은 쿼리로 `/api/rankings/stream`을 구독하면 첫 스냅샷과 초당 1회 갱신을 받는다. 프록시가 있다면 SSE 응답 버퍼링을 끈다.

### Windows에서 별도 리허설

OBS Studio 31과 빌드된 서버가 필요하다. OBS를 종료한 상태에서 서버를 실행한 채 다른 터미널에서 아래 명령 중 하나를 실행한다.

```sh
npm run rehearse -- 60
npm run rehearse -- 7200
```

기본 OBS 경로는 `C:\Program Files\obs-studio`다. 경로가 다르면 `OBS_DIR`로 지정한다. [리허설 스크립트](scripts/rehearsal.mjs)가 설치된 OBS를 `tmp/obs-portable`로 복사하고 전용 프로필에서 로컬 가상 시연 페이지만 녹화한다. 기존 프로필과 카메라·마이크·데스크톱 캡처는 사용하지 않는다. 방송 송출은 시작하지 않는다. 2시간 실행 시 여유 공간 약 12GB가 필요하다.

결과는 `tmp/recordings/<시작시각>/`에 저장한다. MKV와 PNG에서 화면을 확인하고, `stats.csv`의 FPS와 누적 렌더링 누락 수, `memory.csv`의 OBS 및 브라우저 작업 집합 합계(KiB)를 비교한다. 메모리는 시작 직후 로딩 구간을 제외하고 장기 추세를 본다. 녹화가 끝난 후 트레이에 전용 OBS가 남으면 종료한다.
