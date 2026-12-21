# Nextick 7단계: 공휴일엔 쉬기, 버스 도착, 자외선, 꽃가루, 유가 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 주기형 루틴에 "공휴일엔 쉬기" 옵션을 더하고, 공식 데이터에 버스 도착(서울·경기), 자외선, 꽃가루, 유가(꺼 둠)를 더한다. 공식 루틴 3개(출근길 버스, 자외선 선크림, 꽃가루)를 허브에 넣는다.

**Architecture:**
- **공휴일:** `holidays` 테이블에 날짜를 두고 워커가 하루 한 번 특일 정보로 올해·내년 치를 갈아 끼운다. `routines.skip_holidays`가 켜진 주기형 알림은 보낼 때 그 알림 날짜(루틴 시간대)가 공휴일이면 `skipped`(사유 `holiday`)로 닫는다. 건너뜀은 이미 달성률에서 빠진다(`view.ts`의 `live`).
- **새 소스:** 기존 레지스트리(`server/src/data/sources/*`) 패턴을 따른다. 버스는 정류장 코드 앞글자(`S`=서울 ARS 번호, `G`=경기 정류소 ID)로 API를 고른다.
- **노선 선택지:** `fromParent` 입력에 `refresh`를 더한다. 선택지를 요청할 때 부모 행의 목록이 없거나 하루보다 오래됐으면 소스의 `listChildren`으로 받아 `data_options.extra`에 저장한다. 시작할 때 검증은 지금처럼 DB에서 한다.
- **앱:** 주기형 만들기·④ 편집에 토글, ㉑ 건너뜀 사유, 데이터 이름·자료 출처. 빌드 1.0 (7).

**Tech Stack:** 서버 TypeScript, Fastify 5, pg, vitest, luxon. iOS SwiftUI, `NextickKit`, XcodeGen. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md`
- 4장 주기형 "공휴일엔 쉬기"
- 6장 공식 데이터 표와 그 아래 항목
- 8장 공식 루틴
- 10장 활용신청
- 11장 검증 기준

## Global Constraints

- **서버 테스트:** `server/`에서 `npx vitest run`과 `npm run typecheck`가 통과해야 한다.
  - DB는 Docker `server-postgres-1`(`localhost:54329`)이다. 꺼져 있으면 `docker start server-postgres-1`.
  - 외부 API는 테스트에서 부르지 않는다. `test/helpers.ts`의 `startFakeHttp`와 `test/fixtures/data/*.json`을 쓴다.
- **응답 자료:** 실제 응답을 `test/fixtures/data/`에 저장해 두었다.
  - 실제 응답: `holiday-2026.json`, `uv.json`(2026-12-21 06시 발표), `bus-gg.json`(정류소 200000078).
  - 실제 응답: `bus-seoul.json`(서울 정류소 조회, ARS 01001, 필드 일부만 남김).
  - 문서 형식대로 만든 것: `pollen-oak.json`, `pollen-offseason.json`, `fuel-*.json`(유가는 실제 응답에서 줄임). 꽃가루는 제공 기간이 아니다.
- **마이그레이션:** 새 파일 `server/migrations/008_holidays.sql` 하나. 001~007은 고치지 않는다.
- **비밀값:** 키는 환경변수로만 받는다. 로그, 오류 메시지, `last_error`에 키나 키가 든 URL을 남기지 않는다(`DataFetchError` 메시지 규칙 유지).
  - `DATA_GO_KR_KEY`는 버스(서울 `ws.bus.go.kr` 포함), 자외선, 꽃가루, 특일 정보에 같이 쓴다.
  - 유가는 새 `OPINET_KEY`를 쓴다.
- **소스 ID:** `bus`(버스 도착), `uv`(자외선), `pollen`(꽃가루), `fuel`(유가).
  - `DATA_SOURCES` 기본값: `fx,weather,air,subway,bus,uv,pollen`.
  - `fuel`과 `stock`은 기본으로 끈다.
- **값 나이:**

  | 소스 | ttl | maxAge | prefetch |
  |---|---|---|---|
  | bus | 60초 | 2분 | false |
  | uv, pollen | 3시간 | 6시간 | true |
  | fuel | 6시간 | 24시간 | true |
- **문구:** 아래 한국어 문구는 그대로 쓴다. 출처 표시 문구는 소스의 `attribution`과 앱 `SourcesView`가 같아야 한다.
  - 버스: `서울특별시·경기도 · 버스 도착 정보`
  - 자외선: `기상청 · 생활기상지수`
  - 꽃가루: `기상청 · 보건기상지수`
  - 유가: `한국석유공사 오피넷 · 지역별 평균 가격`
- **커밋:** 한 작업에 커밋 하나. 메시지 끝에 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **자정 근처 알림의 날짜:** 방해 금지로 미뤄져 다음 날 나가는 알림도 원래 `send_at`의 날짜로 공휴일을 판단해야 한다. Task 2 테스트로 고정한다.
2. **시간대:** `Asia/Seoul` 루틴의 2026-12-25 00:30(KST, UTC로는 24일 15:30) 알림은 공휴일로 쉰다. 같은 시각(UTC)이라도 `America/Los_Angeles` 루틴이면 그쪽 날짜(24일)로 판단해 보낸다. Task 2에서 고정한다.
3. **특일 정보 응답 모양:** 항목이 1개면 `item`이 배열이 아니라 객체로 오고, 0개면 `items`가 빈 문자열로 온다. 이때 그 해 목록을 지우면 안 된다(받지 못한 해 = 쉬지 않음). Task 1에서 고정한다.
4. **배포 때 저장된 노선 목록:** 배포마다 seed가 정류장 행을 다시 upsert할 때 `extra.routes`가 지워지면 안 된다. Task 4에서 고정한다.
5. **꽃가루 제공 기간 밖:** `resultCode 99`는 오류가 아니라 "값 없음"(null)이다. 조건 루틴은 `data_unavailable`로 건너뛰고, 실패 백오프 로그만 남는다. Task 6에서 고정한다.

---

### Task 1: 공휴일 목록 받기

**Files:**
- Create: `server/migrations/008_holidays.sql`, `server/src/data/holidays.ts`, `server/test/holidays.test.ts`
- Modify: `server/src/push/worker.ts`(하루 한 번 동기화 블록)

**Interfaces:**
- Produces:
  - 테이블 `holidays(day date primary key, name text not null)`.
  - 열 `templates.skip_holidays`, `routines.skip_holidays`: `boolean not null default false`.
  - `fetchHolidays(env: DataEnv, year: number): Promise<{ day: string; name: string }[]>`: `day`는 `YYYY-MM-DD`.
  - `syncHolidays(pool: pg.Pool, env: DataEnv, now: Date): Promise<Record<string, number | 'failed'>>`: 키는 연도 문자열.

- [ ] **Step 1: 테스트 작성** (`test/holidays.test.ts`, 가짜 HTTP 서버로 `/B090041/openapi/service/SpcdeInfoService/getRestDeInfo` 응답)
  - `fetchHolidays parses 2026 list`: `holiday-2026.json`이면 22개다. `{ day: '2026-03-02', name: '대체공휴일(삼일절)' }`가 들어 있다. 요청 쿼리에 `solYear=2026`, `_type=json`, `numOfRows=100`이 있다.
  - `single item object`: `item`이 객체 하나인 응답이면 1개를 돌려준다.
  - `empty items`: `items: ""`이면 `[]`를 돌려준다.
  - `isHoliday N skipped`: `isHoliday: 'N'` 항목은 뺀다.
  - `syncHolidays replaces a year`: 2026년 행을 미리 넣는다(`2026-07-17` 제헌절). sync 결과가 `{ '2026': 22, '2027': 'failed' }`다(2027은 가짜 서버가 500). 2026년의 7/17 행은 지워지고 22개가 남는다. 2027년 기존 행은 그대로다.
  - `empty year keeps rows`: 빈 응답이면 그 해 행을 지우지 않고 결과가 `0`이다.
  - `no key`: `env.keys.dataGoKr`가 없으면 HTTP를 부르지 않고 `{}`다.
- [ ] **Step 2: 실패 확인.** 실행: `npx vitest run test/holidays.test.ts`. 기대: 모듈이 없어 FAIL.
- [ ] **Step 3: 구현**
  - 008 SQL에 테이블과 두 열을 넣는다.
  - `fetchHolidays`는 `getJson`을 쓴다. `resultCode !== '00'`이면 `DataFetchError`다. `locdate`(숫자 20260302)를 `YYYY-MM-DD`로 바꾼다.
  - `syncHolidays`는 서울 날짜의 올해와 내년을 차례로 받는다. 결과가 비어 있지 않으면 한 트랜잭션에서 그 해 행을 지우고 넣는다. 실패는 해마다 `'failed'`로 기록하고 예외를 던지지 않는다.
  - `worker.ts`에서 `syncOptions`를 부르는 같은 `syncing` 체인 안에서 이어서 부르고 결과를 `worker: holidays 2026=22 2027=failed`처럼 로그한다. 실패가 있으면 `syncRetryAt`을 설정한다.
- [ ] **Step 4: 통과 확인.** `npx vitest run test/holidays.test.ts test/migrate.test.ts`가 PASS여야 한다.
- [ ] **Step 5: 커밋** `feat(server): holiday list sync`

### Task 2: 워커가 공휴일에 쉬기

**Files:**
- Modify: `server/src/push/worker.ts`(`processOne`)
- Test: `server/test/holiday-skip.test.ts`

**Interfaces:**
- Consumes: Task 1의 `holidays`, `routines.skip_holidays`.
- Produces: 배달 행 `status = 'skipped'`, `last_error = 'holiday'`, `data_values = null`.

- [ ] **Step 1: 테스트 작성.** `worker-routines.test.ts`의 주기형 루틴 만들기 방식을 따른다.
  - `skips on holiday`: `skip_holidays = true`, 시간대 `Asia/Seoul`인 주기형 루틴이다. `holidays`에 `2026-12-25`가 있다. `send_at = 2026-12-25T00:00:00Z`(KST 09:00) 배달에 `runOnce`를 돌린다. 기대: `status skipped`, `last_error 'holiday'`. APNs 가짜에 요청이 없다.
  - `sends when off`: 같은 조건에서 `skip_holidays = false`면 `sent`다.
  - `sends when list missing`: `holidays`가 비어 있으면 `sent`다.
  - `uses routine time zone`: `send_at = 2026-12-24T15:30:00Z`로 둔다. `Asia/Seoul` 루틴은 skipped(KST 25일)다. `America/Los_Angeles` 루틴은 sent(24일)다.
  - `uses send_at not deferred time`: `send_at = 2026-12-24T14:50:00Z`(KST 24일 23:50), `deferred_until = 2026-12-25T00:00:00Z`인 배달은 sent다.
  - `holiday skip excluded from rate`: 건너뛴 회차의 단위 상태가 `skipped`다. `progress.total`에 들어가지 않는다(기존 `view.ts` 동작 확인).
- [ ] **Step 2: 실패 확인.** 실행: `npx vitest run test/holiday-skip.test.ts`. 기대: skipped 기대가 FAIL.
- [ ] **Step 3: 구현**
  - `processOne`의 select에 다음 열을 더한다.
    ```sql
    r.skip_holidays and r.kind = 'cycle' and exists (select 1 from holidays h
      where h.day = (d.send_at at time zone coalesce(r.time_zone, u.time_zone, 'Asia/Seoul'))::date) as holiday
    ```
  - 완료·비활성 확인 바로 뒤(알림 끔·만료·방해 금지보다 먼저)에 `holiday`면 skipped로 닫고 `'skipped'`를 돌려준다.
- [ ] **Step 4: 통과 확인.** 실행: `npx vitest run test/holiday-skip.test.ts test/worker-routines.test.ts test/workflow-worker.test.ts`. 기대: PASS.
- [ ] **Step 5: 커밋** `feat(server): skip cycle deliveries on holidays`

### Task 3: `skipHolidays`를 API 전체에 싣기

**Files:**
- Modify:
  - `server/src/routines/create.ts`, `server/src/routines/store.ts`, `server/src/routines/view.ts`
  - `server/src/routes/routines.ts`, `server/src/routes/catalog.ts`, `server/src/routes/creation.ts`, `server/src/routes/me.ts`
  - `server/src/seed.ts`
  - `server/content/official/fx-daily.json`, `server/content/official/subway-commute.json`
- Test: `server/test/weekday-cycle.test.ts`에 덧붙이고, `server/test/seed.test.ts`도 고친다.

**Interfaces:**
- Produces: API의 주기형 객체(`cycle`)에 `skipHolidays: boolean`.
  - 만들기 body: 생략하면 false다. boolean이 아니면 400이다.
  - 상세·허브 상세·만들기 초안·내 데이터 받기에는 항상 들어간다(`cycleSkipHolidays`는 me 내보내기 열 이름).
  - 편집 PATCH `cycle.skipHolidays`: boolean만 받는다.
  - 공식 JSON 키: `skipHolidays`(템플릿 최상위). `kind`가 `cycle`이 아니면 seed가 `invalid skipHolidays in official template ${slug}`를 던진다.
- 규칙: `cycle_weekdays`를 읽고 쓰는 모든 곳에 `skip_holidays`를 같이 둔다. 다음 위치에서 `grep -rn cycle_weekdays server/src`로 확인한다.
  - 템플릿 → 루틴 복사(`store.ts` 시작·다시 하기)
  - 루틴 → 템플릿(허브 공유)
  - 상세 응답(`view.ts`), 허브 상세(`catalog.ts`), 만들기 초안(`creation.ts`), 내보내기(`me.ts`), seed upsert

- [ ] **Step 1: 테스트 작성**
  - `create cycle with skipHolidays`: 만든 루틴 상세의 `cycle.skipHolidays`가 true다.
  - `skipHolidays defaults false`: 생략하면 false다.
  - `rejects non-boolean`: `skipHolidays: 'yes'`는 400이다.
  - `edit toggles`: PATCH `{ cycle: { skipHolidays: true } }` 뒤 상세가 true다.
  - `published template carries it and start copies it`: 공유 템플릿의 허브 상세 `cycle.skipHolidays`가 true다. 시작한 루틴도 true다.
  - `seed.test.ts`: `fx-daily`와 `subway-commute` 템플릿의 `skip_holidays`가 true다. 나머지는 false다. `kind: 'date'` 템플릿에 `skipHolidays`가 있으면 throw하고 아무것도 넣지 않는다.
- [ ] **Step 2: 실패 확인.** 실행: `npx vitest run test/weekday-cycle.test.ts test/seed.test.ts`. 기대: FAIL.
- [ ] **Step 3: 구현.** 위 규칙대로 한다. 공식 JSON 두 개에 `"skipHolidays": true`를 넣는다.
- [ ] **Step 4: 통과 확인.** 실행: `npx vitest run && npm run typecheck`. 기대: 전체 PASS.
- [ ] **Step 5: 커밋** `feat(server): skipHolidays option on cycle routines`

### Task 4: 버스 정류장 목록

**Files:**
- Create: `server/scripts/build-bus-stops.mjs`, `server/content/data/bus-stops.json`
- Modify: `server/src/data/options.ts`(`save`, `seedOptions`)
- Test: `server/test/data-options.test.ts`

**Interfaces:**
- Produces:
  - `data_options` 행 `(source 'bus', input 'stop')`. 코드와 이름은 다음과 같다.
    - 서울: 코드 `S` + ARS 번호. 이름 `종로2가사거리 (01001 · 서울)`.
    - 경기: 코드 `G` + 정류소 ID 9자리. 이름 `수일중학교 (1109 · 수원시)`. ARS가 비어 있으면 `이름 (수원시)`.
  - `(source 'uv' | 'pollen', input 'region')` 행: 날씨 지역 목록과 같은 코드와 이름이고, `extra`는 `{}`다.
  - `seedOptions` 반환값에 `busStops: number`가 더해진다.

- [ ] **Step 1: 스크립트 작성과 실행**
  - 내려받기(키 필요 없음, 약 22MB, CP949): `curl -o /tmp/stops.csv.cp949 'https://www.data.go.kr/cmm/cmm/fileDownload.do?atchFileId=FILE_000000007759750&fileDetailSn=1'`
  - 변환: `iconv -f cp949 -t utf-8`
  - 열: 정류장번호, 정류장명, 위도, 경도, 정보수집일, 모바일단축번호, 도시코드, 도시명, 관리도시명
  - 서울: 번호가 `SEB`로 시작하고 모바일단축번호가 비어 있지 않고 `0`이 아닌 행이다.
  - 경기: 번호가 `GGB`로 시작하고 도시명이 `경기도 `로 시작하는 행이다. 도시는 `경기도 `를 뗀 이름이다.
  - 같은 코드는 하나만 남긴다. 코드 순으로 정렬해 `[{"code","name"}]`, 한 줄에 하나씩 쓴다.
  - CSV 파서는 `scripts/build-options.mjs`의 `parseCsv`를 복사한다.
  - 기대 규모: 서울 약 1.3만, 경기 약 3.8만.
- [ ] **Step 2: 테스트 작성**
  - `seedOptions loads bus stops and uv/pollen regions`:
    - `bus/stop`에 `S01001`(이름에 `종로2가사거리`)과 `G200000078`(이름에 `수일중학교`)이 있다.
    - `uv/region`과 `pollen/region`의 행 수가 `weather/region`과 같다.
  - `reseed keeps routes extra`:
    - `bus/stop` `S01001`의 extra를 `{"routes":[{"id":"1","name":"470"}],"routesAt":"..."}`로 바꾼다.
    - `seedOptions`를 다시 돌린 뒤에도 `extra.routes`가 남아 있다.
- [ ] **Step 3: 구현**
  - `save`의 `source` 매개변수 타입을 `string`으로 넓힌다. `SourceId`에는 새 소스를 그 소스 작업에서 더하기 때문이다.
  - `save`의 upsert를 `extra = data_options.extra || excluded.extra`로 바꾼다.
  - `seedOptions`에서 `bus-stops.json`을 `save(pool, 'bus', 'stop', …, false)`로 넣는다.
  - 날씨 지역을 `uv`·`pollen` 입력 `region`에 `extra` 없이 한 번씩 더 넣는다.
- [ ] **Step 4: 통과 확인.** 실행: `npx vitest run test/data-options.test.ts test/seed.test.ts`. 기대: PASS.
- [ ] **Step 5: 커밋** `feat(server): bus stop list from national stop file`

### Task 5: 버스 도착 소스와 노선 선택지

**Files:**
- Create: `server/src/data/sources/bus.ts`, `server/test/data-bus.test.ts`
- Modify:
  - `server/src/data/types.ts`, `server/src/data/registry.ts`, `server/src/config.ts`
  - `server/src/data/options.ts`, `server/src/routes/data.ts`
  - `server/test/helpers.ts`(`testConfig`에 새 기본 주소가 필요하면)

**Interfaces:**
- Consumes: Task 4의 `bus/stop` 행.
- Produces:
  - `SourceId`에 `'bus'`를 더한다. `'uv' | 'pollen'`은 Task 6에서, `'fuel'`은 Task 7에서 더한다(`SOURCES`가 `Record<SourceId, Source>`라서 소스와 함께 더한다).
  - `DataEnv.bases.seoulBus`: 기본값 `http://ws.bus.go.kr`, 환경변수 `SEOUL_BUS_BASE_URL`.
  - `InputSpec.options`의 fromParent 형태: `{ fromParent: string; refresh?: true }`.
  - `Source.listChildren?: (env: DataEnv, input: string, parentCode: string) => Promise<{ id: string; name: string }[]>`
  - `refreshChildren(pool: pg.Pool, env: DataEnv, source: Source, spec: InputSpec, parent: string, now: Date): Promise<void>`(`options.ts`).
    - 부모 행 `extra[field]`가 배열이고 `extra[field + 'At']`가 24시간 안이면 아무것도 하지 않는다.
    - 그렇지 않으면 `listChildren`을 부른다. 비어 있지 않은 결과면 `extra = extra || {field: list, fieldAt: now ISO}`로 갱신한다.
    - 실패하면 조용히 둔다(`DataFetchError` 메시지만 `console.error`).
  - `GET /v1/data/options`는 refresh 입력이면 `fromParentOptions` 전에 `refreshChildren`을 부른다.
- 버스 소스:
  - `id 'bus'`, 이름 `버스 도착`, `attribution` Global Constraints 문구
  - `inputs`:
    - `stop`(`정류장`, table)
    - `route`(`노선`, parent `stop`, `{ fromParent: 'routes', refresh: true }`)
  - `values`:
    - `next`(`다음 버스`, 분, sample `4`)
    - `second`(`그다음 버스`, 분, sample `12`)
- 서울(`S…`): `/api/rest/stationinfo/getStationByUid?serviceKey=&arsId=&resultType=json`
  - 성공은 `msgHeader.headerCd === '0'`이다. `'4'`(결과 없음)는 null이다. 그 밖은 `DataFetchError('headerCd X')`다.
  - 노선은 `{ id: busRouteId, name: adirection ? `${rtNm} (${adirection} 방향)` : rtNm }`이다.
  - 도착 시간은 `arrmsg1`/`arrmsg2`를 읽는다(서울 앱이 보여 주는 분과 같게 하려고 `traTime`은 쓰지 않는다). 이 응답에는 생성 시각(`mkTm`)이 없다.
    - `곧 도착`은 0분이다.
    - `/(\d+)분/`이 있고 `후`로 끝나는 문구면 그 분이다(`4분후[1번째 전]` → 4, `3분20초후` → 3).
    - `/^\d+초\s*후/`면 0분이다.
    - 그 밖(운행종료, 출발대기, 회차대기 등)은 값이 없다.
- 경기(`G…`): `${dataGoKr}/6410000/busarrivalservice/v2/getBusArrivalListv2?serviceKey=&stationId=&format=json`
  - 성공은 `response.msgHeader.resultCode === 0`이다. 4(결과 없음)는 null이다.
  - 노선은 `{ id: String(routeId), name: `${routeName} (${routeDestName} 방향)` }`이다.
  - 도착은 `predictTimeSec1/2`(숫자 문자열, 초)를 쓴다. 비었으면 `predictTime1/2`(분) × 60이고, 둘 다 비면 값이 없다.
- 도착 결과: 고른 노선의 값이 하나도 없으면 null이다. 두 번째가 없으면 `next`만 넣는다. 코드가 `S`·`G`로 시작하지 않으면 null이다.

- [ ] **Step 1: 테스트 작성** (`data-bus.test.ts`, NOW = `2026-12-18T03:00:00Z`)
  - `seoul arrival`: `bus-seoul.json`(실제 응답, 정류장 01001). 노선 `100100073`이면 `{ next: 4, second: 12 }`다. 요청 경로가 `/api/rest/stationinfo/getStationByUid`이고 `arsId=01001`이다.
  - `seoul second missing`: 노선 `204000046`(arrmsg2 `출발대기`)이면 `{ next: 19 }`다.
  - `seoul ended route`: 노선 `228000449`(운행종료)이면 null이다.
  - `seoul message forms`: 문구 해석 함수가 `곧 도착`→0, `3분20초후[2번째 전]`→3, `40초후`→0, `회차대기`→null이다.
  - `gyeonggi arrival`: `bus-gg.json`, 정류장 `G200000078`이다.
    - 노선 `200000337`이면 `{ next: 12, second: 33 }`이다.
    - 노선 `200000120`이면 `{ next: 8 }`이다.
    - 노선 `200000074`이면 null이다.
    - 요청 경로는 `/6410000/busarrivalservice/v2/getBusArrivalListv2`이다.
  - `routes listed per region`:
    - `listChildren(env, 'route', 'S01001')`은 13개이고 첫 항목이 `{ id: '100100073', name: '470 (상암차고지 방향)' }`이다.
    - `G200000078`이면 15개이고 `{ id: '200000337', name: '9100 (국가기록원성남분원.코이카 방향)' }`가 들어 있다.
  - `key never in error`: 가짜 서버가 500을 주면 `DataFetchError`가 난다. 메시지에 키 문자열이 없다.
  - `options route refresh` (라우트 테스트):
    - `GET /v1/data/options?source=bus&input=route&parent=S01001` → 13개를 돌려주고 `data_options` extra에 `routes`와 `routesAt`이 저장된다.
    - 23시간 뒤 같은 요청은 가짜 서버를 다시 부르지 않는다.
    - 25시간 뒤 요청은 다시 부른다.
    - 가짜 서버가 실패하면 저장된 목록을 그대로 돌려준다.
  - `start validates picked route`: 위 요청 뒤 버스 워크플로우 템플릿을 `dataInputs { cycle: { stop: 'S01001', route: '100100073' } }`로 시작하면 201이다. 없는 노선이면 기존 입력 오류 응답이다.
- [ ] **Step 2: 실패 확인.** 실행: `npx vitest run test/data-bus.test.ts`. 기대: FAIL.
- [ ] **Step 3: 구현.** 위 Interfaces대로 한다.
  - `registry.ts`의 `KEY`에서 bus는 `dataGoKr`이다.
  - `config.ts`의 `DATA_SOURCES` 기본값은 Task 8에서 바꾼다.
- [ ] **Step 4: 통과 확인.** 실행: `npx vitest run && npm run typecheck`. 기대: 전체 PASS.
- [ ] **Step 5: 커밋** `feat(server): bus arrival source for Seoul and Gyeonggi`

### Task 6: 자외선·꽃가루 소스

**Files:**
- Create: `server/src/data/sources/uv.ts`, `server/src/data/sources/pollen.ts`, `server/test/data-uv-pollen.test.ts`
- Modify: `server/src/data/types.ts`, `server/src/data/registry.ts`, `server/src/data/format.ts`

**Interfaces:**
- 공통 발표 시각(`time` 파라미터 `yyyyMMddHH`): 서울 시각이 7시 이후면 오늘 06시, 그 전이면 어제 18시다.
- 자외선 `uv`:
  - 이름 `자외선`. 입력 `region`(`지역`, table)
  - 경로: `${dataGoKr}/1360000/LivingWthrIdxServiceV5/getUVIdxV5?serviceKey=&areaNo=&time=&dataType=JSON&pageNo=1&numOfRows=10`
  - `values`:
    - `uv_max`(`자외선 지수`, numeric, 단위 ``, sample `7`)
    - `uv_level`(`자외선 단계`, numeric false, sample `높음`)
  - 오늘 최고 지수: `hN` 필드의 시각은 발표 시각 + N시간이다. 그 서울 날짜가 오늘인 것 중 숫자인 값의 최댓값이다. 없으면 null이다.
  - 단계: 0~2 `낮음`, 3~5 `보통`, 6~7 `높음`, 8~10 `매우높음`, 11 이상 `위험`.
- 꽃가루 `pollen`:
  - 이름 `꽃가루`
  - 입력:
    - `region`(`지역`, table)
    - `kind`(`종류`, static): `oak` 참나무, `pine` 소나무, `weeds` 잡초
  - 경로: `${dataGoKr}/1360000/HealthWthrIdxServiceV3/{op}` + 같은 쿼리. `op`는 종류마다 다르다(잡초의 `Riskndx` 철자 그대로).
    - oak: `getOakPollenRiskIdxV3`
    - pine: `getPinePollenRiskIdxV3`
    - weeds: `getWeedsPollenRiskndxV3`
  - `values`:
    - `today`(`오늘 꽃가루`, grade)
    - `tomorrow`(`내일 꽃가루`, grade)
  - 응답 0~3을 등급 1~4로 바꾼다(+1).
  - 발표 날짜가 어제(새벽)면 `today`는 응답의 `tomorrow`이고, `tomorrow`는 `dayaftertomorrow`이다.
  - `resultCode '99'`(제공 기간 아님)는 null이다.
- `format.ts`: pollen 등급의 표시는 `['낮음','보통','높음','매우높음']`이다. 다른 등급은 지금처럼 `GRADES`다.
- 두 소스의 `KEY`는 `dataGoKr`이다.

- [ ] **Step 1: 테스트 작성**
  - `uv today max`:
    - `uv.json`, NOW `2026-12-21T03:00:00Z`(서울 12시). 요청 `time=2026122106`, 결과 `{ uv_max: 1, uv_level: '낮음' }`.
    - NOW `2026-12-20T20:00:00Z`(서울 21일 05시)이면 `time=2026122018`이다. 21일 값은 `h6~h27`이고, 같은 응답으로 `uv_max`가 계산된다.
  - `uv level bounds`: 2→낮음, 3→보통, 5→보통, 6→높음, 8→매우높음, 11→위험.
  - `pollen grades`: `pollen-oak.json`, NOW 서울 12시. 결과 `{ today: 3, tomorrow: 4 }`. 경로는 `getOakPollenRiskIdxV3`이다.
  - `pollen before 7am shifts days`: 같은 응답, 서울 05시이면 `{ today: 4, tomorrow: 2 }`다.
  - `pollen off season`: `pollen-offseason.json`이면 null이다(throw 아님).
  - `pollen weeds op name`: kind `weeds`면 경로가 `getWeedsPollenRiskndxV3`다.
  - `display pollen`: `display('pollen','today',3) === '높음'`, `display('air','pm10_grade',3) === '나쁨'`.
- [ ] **Step 2: 실패 확인.** 실행: `npx vitest run test/data-uv-pollen.test.ts`. 기대: FAIL.
- [ ] **Step 3: 구현**
  - `uv`: ttl 3시간, maxAge 6시간, prefetch true
  - `pollen`: ttl 3시간, maxAge 6시간, prefetch true
- [ ] **Step 4: 통과 확인.** 실행: `npx vitest run && npm run typecheck`. 기대: 전체 PASS.
- [ ] **Step 5: 커밋** `feat(server): UV and pollen sources`

### Task 7: 유가 소스(꺼 둠)

**Files:**
- Create: `server/src/data/sources/fuel.ts`, `server/test/data-fuel.test.ts`
- Modify: `server/src/data/types.ts`, `server/src/data/registry.ts`, `server/src/config.ts`, `server/src/data/options.ts`(`SYNC`), `server/src/data/format.ts`

**Interfaces:**
- `DataEnv.keys.opinet`(환경변수 `OPINET_KEY`)
- `DataEnv.bases.opinet`(기본값 `https://www.opinet.co.kr`, `OPINET_BASE_URL`)
- 소스 `fuel`:
  - 이름 `유가`
  - 입력:
    - `region`(`지역`, table)
    - `fuel`(`연료`, static): `B027` 휘발유, `D047` 경유
  - `values`:
    - `price`(`평균 가격`, numeric, 단위 `원`, sample `1,712`)
    - `diff`(`전날 대비`, numeric, 단위 `원`, sample `+3`)
  - 받기: `${opinet}/api/avgSigunPrice.do?out=json&code=KEY&sido=${region 앞 2자리}&sigun=${region}`
    - `RESULT.OIL`에서 `PRODCD === fuel`인 항목을 쓴다. 없으면 null이다.
  - 표시: `price`는 `fixed(v, 0)`, `diff`는 `signed(v, 0)`이다.
- 지역 동기화(`SYNC.fuel`):
  - `areaCode.do?out=json&code=KEY`로 시·도 목록을 받는다.
  - 시·도마다 `areaCode.do?out=json&code=KEY&area=XX`를 받는다.
  - 행은 `{ code: AREA_CD(4자리), name: `${시도명} ${AREA_NM}` }`이다.
- `KEY`는 `opinet`이다.

- [ ] **Step 1: 테스트 작성**
  - `fuel price`: `fuel-sigun.json`, region `0101`, fuel `B027`이다.
    - 결과 `{ price: 2071.29, diff: 2.86 }`이다.
    - `display('fuel','price',2071.29) === '2,071'`, `display('fuel','diff',2.86) === '+3'`이다.
    - 요청 쿼리에 `sido=01&sigun=0101`이 있다.
  - `fuel missing product`: fuel `K015`면 null이다.
  - `fuel region sync`: `fuel-area-sido.json`과 시·도별 `fuel-area-01.json` 응답이다.
    - 경기는 `{"RESULT":{"OIL":[{"AREA_CD":"0201","AREA_NM":"수원시"}]}}`이다.
    - `syncOptions`가 `fuel=3`이고, 행 `{ code: '0101', name: '서울 종로구' }`가 있다.
  - `off by default`: `dataEnvFromConfig(loadConfig({...필수값}))`의 `enabled`에 `fuel`이 없다. `OPINET_KEY`가 없으면 `DATA_SOURCES`에 fuel이 있어도 `enabledSources`에서 빠진다.
- [ ] **Step 2: 실패 확인.** 실행: `npx vitest run test/data-fuel.test.ts`. 기대: FAIL.
- [ ] **Step 3: 구현.** ttl 6시간, maxAge 24시간, prefetch true.
- [ ] **Step 4: 통과 확인.** 실행: `npx vitest run && npm run typecheck`. 기대: 전체 PASS.
- [ ] **Step 5: 커밋** `feat(server): fuel price source, off by default`

### Task 8: 공식 루틴 3개와 기본 켜기

**Files:**
- Create: `server/content/official/bus-commute.json`, `server/content/official/uv-sunscreen.json`, `server/content/official/pollen-alert.json`
- Modify:
  - `server/src/config.ts`(`DATA_SOURCES` 기본값)
  - `deploy/helm/nextick/values.yaml`(`sources`, 키 주석에 `OPINET_KEY`)
- Test: `server/test/seed.test.ts`, `server/test/catalog.test.ts`

**Interfaces:**
- 세 루틴 모두 `kind cycle`이다. 모양은 `subway-commute.json`과 `air-mask.json`을 따른다. 문구는 그대로 쓴다.
- `bus-commute`:
  - 기본: `career`, `🚌 출근길 버스 도착`
  - 설명: `평일 출근 시각에 내 정류장의 버스가 몇 분 뒤 오는지 알려드려요. 공휴일엔 쉬어요`
  - 버튼: `탔어요`
  - 일정: week/1/260, weekdays [1,2,3,4,5], `skipHolidays: true`
  - 입력: `stop`, `route`, 둘 다 pick
  - `values`: next `다음 버스`, second `그다음 버스`. 조건 없음
  - 제목: `🚌 다음 버스 {{다음 버스}}분 뒤`
  - 본문: `그다음 버스는 {{그다음 버스}}분 뒤에 와요.`
  - fallback: `🚌 버스 도착 정보를 확인하세요` / `지금은 도착 정보를 받지 못했어요.`
  - detail: `서울특별시·경기도 실시간 버스 도착 정보예요.`
- `uv-sunscreen`:
  - 기본: `health`, `☀️ 자외선 높은 날 선크림`
  - 설명: `자외선 지수가 높음(6) 이상인 날 아침에만 알려드려요. 지역은 시작할 때 골라요`
  - 버튼: `발랐어요`
  - 일정: day/1/365
  - 입력: `region` pick
  - `values`: uv_max `자외선 지수`, uv_level `자외선 단계`
  - 조건: uv_max gte 6
  - 제목: `☀️ 오늘은 선크림 바르세요`
  - 본문: `오늘 자외선 지수가 {{자외선 지수}}({{자외선 단계}})까지 올라가요.`
  - fallback: `☀️ 나가기 전에 자외선을 확인하세요` / `자외선 정보를 받지 못했어요.`
  - detail: `기상청 생활기상지수 예보예요.`
- `pollen-alert`:
  - 기본: `health`, `🤧 꽃가루 많은 날 알림`
  - 설명: `꽃가루 위험이 높음 이상인 날 아침에만 알려드려요. 지역과 꽃가루 종류는 시작할 때 골라요`
  - 버튼: `챙겼어요`
  - 일정: day/1/365
  - 입력: `region`, `kind`, 둘 다 pick
  - `values`: today `오늘 꽃가루`
  - 조건: today gte 3
  - 제목: `🤧 오늘은 꽃가루가 많아요`
  - 본문: `오늘 꽃가루 위험이 {{오늘 꽃가루}}이에요. 마스크를 챙기세요.`
  - fallback: `🤧 나가기 전에 꽃가루를 확인하세요` / `꽃가루 정보를 받지 못했어요.`
  - detail: `기상청 보건기상지수 예보예요. 참나무·소나무는 3~6월, 잡초는 8~10월에만 알려요.`
- `DATA_SOURCES` 기본값과 helm `sources`: `fx,weather,air,subway,bus,uv,pollen`.

- [ ] **Step 1: 테스트 고치기**
  - `seed.test.ts`의 개수는 12 템플릿이다(공식 루틴 9 + 3). 항목 수는 그대로다.
  - 데이터 루틴 시작 테스트에 3개를 더한다.
    - `bus`: `S01001` 행을 extra `routes`와 함께 넣고 `{ stop: 'S01001', route: '100100073' }`
    - `uv`: `{ region: '1111000000' }`(uv/region 행을 넣는다)
    - `pollen`: `{ region: '1111000000', kind: 'oak' }`
  - 셋 다 201이어야 한다.
  - `catalog.test.ts`의 개수와 페이지 나누기를 12개에 맞춘다.
- [ ] **Step 2: 실패 확인.** 실행: `npx vitest run test/seed.test.ts test/catalog.test.ts`. 기대: FAIL.
- [ ] **Step 3: JSON 세 개와 기본값 변경**
- [ ] **Step 4: 통과 확인.** 실행: `npx vitest run && npm run typecheck`. 기대: 전체 PASS.
- [ ] **Step 5: 커밋** `feat(server): official bus, UV and pollen routines`

### Task 9: 앱(빌드 7)

**Files:**
- Modify (NextickKit):
  - `ios/NextickKit/Sources/NextickKit/RoutineModels.swift`(`CycleInfo.skipHolidays`, `EditPatch.Cycle.skipHolidays`)
  - `ios/NextickKit/Sources/NextickKit/CreationModels.swift`(`.cycle`에 `skipHolidays`)
  - `ios/NextickKit/Sources/NextickKit/RoutineFormat.swift`
- Modify (앱):
  - `ios/NextickApp/Create/CreateStore.swift`, `ios/NextickApp/Create/CycleRoutineForm.swift`
  - `ios/NextickApp/Routine/RoutineEditView.swift`
  - `ios/NextickApp/Design/DataBadges.swift`, `ios/NextickApp/Account/SourcesView.swift`
  - `ios/project.yml`(`CURRENT_PROJECT_VERSION` 7)
- Modify (문서): `docs/runbooks/official-data-device-check.md`
- Test: `ios/NextickKit/Tests/NextickKitTests/`(기존 RoutineFormat·모델 테스트 파일에 덧붙임)

**Interfaces:**
- Consumes: Task 3의 `cycle.skipHolidays`.
  - 서버가 안 주면 false로 디코드한다(`decodeIfPresent`).
  - 만들기 body에는 항상 넣는다.
  - PATCH에는 바뀐 경우만 넣는다.
- 문구:
  - `skipReasonText("holiday")` = `공휴일이라 쉬었어요`
  - 토글 이름 `공휴일엔 쉬기`, 아래 설명 `켜면 공휴일과 대체공휴일에는 알림을 보내지 않아요. 쉰 날도 한 회차로 세요.`
  - `DataSourceName`: `bus` 버스 도착, `uv` 자외선, `pollen` 꽃가루, `fuel` 유가
  - `SourcesView`: 네 줄을 더한다. 문구는 Global Constraints의 출처 문구(이름은 `String(localized:)`)이다.
- 토글 위치:
  - `CycleRoutineForm`의 "주기 · 총 횟수" 섹션 바로 아래 새 Section
  - `RoutineEditView`는 주기형 루틴일 때 요일 칩 근처

- [ ] **Step 1: NextickKit 테스트 작성**
  - `skipReasonText("holiday") == "공휴일이라 쉬었어요"`
  - `CycleInfo`가 `skipHolidays` 없는 JSON을 false로 디코드하고, true인 JSON을 true로 디코드한다.
  - `.cycle(... skipHolidays: true)` 인코딩에 `"skipHolidays":true`가 있다.
  - `EditPatch.Cycle(skipHolidays: true)` 인코딩에 그 키만 있다.
- [ ] **Step 2: 실패 확인.** 실행: `cd ios/NextickKit && swift test`. 기대: FAIL.
- [ ] **Step 3: 모델·문구, 폼·편집 토글, 이름·출처, 빌드 번호 구현**
  - 허브 템플릿으로 만들기를 시작하면 템플릿의 값을 `CreateStore.cycle.skipHolidays`로 가져온다(`weekdays`와 같은 자리).
- [ ] **Step 4: 확인**
  - `cd ios/NextickKit && swift test`가 PASS여야 한다.
  - `cd ios && xcodegen generate && xcodebuild -scheme NextickApp -destination 'generic/platform=iOS Simulator' build`가 BUILD SUCCEEDED여야 한다.
- [ ] **Step 5: 기기 확인 문서**
  - `official-data-device-check.md` 끝에 항목을 더한다.
    - 11: 출근길 버스(서울·경기 정류장 하나씩, 노선 목록이 그 정류장 노선인지)
    - 12: 공휴일엔 쉬기(토글 저장, ④에서 끄기)
    - 13: 자외선 선크림(겨울엔 조건 미달로 건너뜀이 정상)
    - 14: 꽃가루(제공 기간 밖이라 데이터 없음 건너뜀이 정상)
- [ ] **Step 6: 커밋** `feat(ios): holidays toggle, new data names and sources, build 7`

---

## 이 단계에 넣지 않는 것

- 날짜형·목록형의 공휴일 옵션
- 유가 공식 루틴(유가를 켤 때 더함)
- 버스 저상·혼잡도·남은 좌석
- 정류장 위치 기반 검색(GPS 미사용 원칙)
