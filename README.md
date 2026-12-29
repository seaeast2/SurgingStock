# SurgingStock

국내 주식의 등락률 순위를 보여주는 웹 프로젝트입니다. 현재는 NestJS가 제공하는 가상 종목 5개로 전체·KOSPI·KOSDAQ 순위를 표시합니다. LS증권 OpenAPI 연동과 OCI 배포는 아직 진행하지 않았습니다.

## 로컬 실행

Node.js 22.13 이상과 npm을 사용합니다. 저장소 루트에서 최초 설치 후 개발 서버를 실행합니다.

```sh
npm ci
npm run dev
```

PowerShell 실행 정책으로 npm.ps1이 차단되면 `npm.cmd ci`와 `npm.cmd run dev`를 사용합니다.

| 경로 | 역할 |
| --- | --- |
| [http://localhost:5173](http://localhost:5173) | React 개발 화면. Vite가 `/api` 요청을 NestJS로 전달합니다. |
| [http://localhost:3000/api/health](http://localhost:3000/api/health) | 서버 상태 |
| [http://localhost:3000/api/rankings](http://localhost:3000/api/rankings) | 등락률 내림차순 예시 데이터 |

서버와 화면을 따로 실행할 때는 `npm run dev:api`와 `npm run dev:web`을 사용합니다. `npm run typecheck`는 두 앱의 타입을 검사합니다.

## 환경 변수

예시 화면은 환경 파일 없이 실행됩니다. 설정이 필요하면 [apps/api/.env.example](apps/api/.env.example)을 같은 폴더의 `.env`로 복사합니다.

- `PORT`는 API 포트이며 기본값은 3000입니다. 변경 후 개발 서버를 다시 실행합니다.
- `LS_OPENAPI_BASE_URL`, `LS_APP_KEY`, `LS_APP_SECRET`은 향후 연동용입니다. 실제 키는 서버 환경에만 저장합니다.
- [samples](samples/)에 LS증권 API 가이드와 플레이그라운드가 있습니다.

## 운영용 빌드

```sh
npm run build
npm start
```

NestJS가 `apps/web/dist`의 화면과 `/api`를 같은 포트에서 제공합니다. 기본 주소는 [http://localhost:3000](http://localhost:3000)입니다. 배포 시 `apps/api/dist`와 `apps/web/dist`의 상대 경로를 유지합니다.
