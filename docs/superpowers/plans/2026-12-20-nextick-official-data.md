# Nextick 6단계: 공식 데이터·워크플로우·조건부 알림·요일 선택 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 루틴 알림에 공식 데이터(환율, 날씨, 미세먼지, 지하철 도착, 주가) 값을 넣고, 숫자 조건이 맞을 때만 보낸다. 받는 사람이 지역·역·종목을 고른다. 주기형 "매주"에서 요일을 여러 개 고를 수 있다.

**Architecture:**
- **커넥터:** 서버에 데이터 소스 레지스트리(`server/src/data/`)를 둔다. 소스마다 입력값, 쓸 수 있는 값, 받기 함수, 캐시 기간, 최대 나이를 정의한다. 외부 호출은 전역 `fetch` + `AbortSignal.timeout`이고 기본 주소는 주입할 수 있다(테스트는 가짜 HTTP 서버).
- **캐시:** `data_cache` 테이블 하나에 (소스, 입력값) 별 최근 값을 둔다. 워커는 매 회차 (1) 앞으로 5분 안에 보낼 알림의 미리 받기, (2) 지금 보낼 알림의 값 확인을 **트랜잭션 밖에서** 하고, 발송 트랜잭션은 캐시만 읽는다.
- **워크플로우:** 기준 날짜형 단계(`template_items`/`routine_items.workflow`)와 주기형(`templates`/`routines.workflow`)에 jsonb 하나로 붙는다. 사본에 그대로 복사되고, "받는 사람이 고름" 입력은 시작할 때 채운다. 발송 때 문구의 `{{이름}}`을 값으로 바꾸고, 조건이 안 맞으면 `skipped`로 기록한다.
- **요일 선택:** `cycle_weekdays smallint[]`(ISO 1=월 ~ 7=일)를 템플릿과 루틴에 더하고 `planUnits`의 주기형 분기에서 쓴다.
- **앱:** ⑳ 데이터 연결 편집기(만들기), 시작 시트의 입력값 고르기, ④의 입력값·기준값·조건 끄기, ㉑ 알림 상세, 단위 상태 `건너뜀`.

**Tech Stack:** 서버 TypeScript, Fastify 5, pg, vitest, luxon. iOS 18 / watchOS 11, SwiftUI, `NextickKit`, XcodeGen. 새 의존성은 없다(엑셀 변환 스크립트는 Task 4 참조).

**Spec:** `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md` (커밋 `d739c82`)
- 4장: 주기형 요일, 내 루틴에서 고칠 수 있는 범위
- 5장: ⑳ 워크플로우 설정, ㉑ 알림 상세
- 6장: 공식 데이터 연결, 워크플로우
- 10장: API 키, 11장: 검증 기준

화면 시안은 `docs/superpowers/specs/mockups/2026-11-01-nextick/04-workflow-screens.html`(⑳ ㉑)이다. 시안의 "응답 JSON에서 필드 누르기"는 설계 변경으로 "정해진 값 목록에서 고르기"가 됐다.

## 전체 로드맵 위치

6단계가 끝나면 4·5·6단계 기기 확인을 한 번에 한다(`creation-device-check.md`, `community-device-check.md`, 이번에 만드는 `official-data-device-check.md`). 7단계는 광고다.

**이 단계에 넣지 않는 것:** 목록형 워크플로우, 기기 위치(GPS), 응답 원문 보기, 관리자 콘솔 변경, 영어·해외 데이터.

## Global Constraints

- **서버 테스트:** `server/`에서 `npx vitest run`(실제 PostgreSQL, `TEST_DATABASE_URL` 기본 `postgres://nextick:nextick@localhost:54329/nextick_test`)과 `npm run typecheck`가 통과해야 한다. 외부 API는 테스트에서 절대 실제로 부르지 않는다. `test/helpers.ts`의 가짜 HTTP 서버(`startFakeKakao` 같은 `http.createServer` 패턴)로 응답을 흉내 낸다.
- **마이그레이션:** 새 마이그레이션은 `server/migrations/007_official_data.sql` 하나에만 쓴다. 001~006은 고치지 않는다. 007은 아직 배포 전이므로 이후 작업이 같은 파일에 덧붙인다.
- **비밀값:** API 키는 환경변수로만 받고 커밋하지 않는다. 로그와 오류 메시지, 저장하는 `last_error`에 키나 키가 든 URL을 남기지 않는다.
  - `DATA_GO_KR_KEY`: 공공데이터포털(기상청 단기예보, 에어코리아, 금융위원회 주식시세)
  - `KOREAEXIM_KEY`: 한국수출입은행 환율
  - `SEOUL_SUBWAY_KEY`: 서울 열린데이터광장 실시간 지하철
  - `DATA_SOURCES`: 켤 소스 목록, 쉼표 구분. 기본값 `fx,weather,air,subway`. **주가(`stock`)는 상업적 이용이 확인될 때까지 기본으로 끈다.** 키가 없는 소스도 꺼진 것으로 본다.
- **소스 ID:** `fx`(환율), `weather`(날씨), `air`(미세먼지), `subway`(지하철 도착), `stock`(주가).
- **외부 호출:** 한 번에 3,000ms 제한. 실패한 (소스, 입력값)은 60초 안에 다시 부르지 않는다. 동시에 4개까지.
- **값 다시 쓰는 기간(ttl)과 최대 나이(maxAge):**

  | 소스 | ttl | maxAge | 미리 받기 |
  |---|---|---|---|
  | fx | 1시간 | 4일 | 예 |
  | weather | 1시간 | 6시간 | 예 |
  | air | 30분 | 3시간 | 예 |
  | subway | 1분 | 2분 | 아니오(보내는 순간) |
  | stock | 1시간 | 4일 | 예 |

  - 문구 채우기는 나이 ≤ maxAge인 값을 쓴다. **조건 판단은 나이 ≤ ttl인 값만 쓴다**(최근 값으로 추측하지 않는다).
- **워크플로우 규칙:**
  - 붙일 수 있는 곳: 기준 날짜형 단계마다, 주기형 루틴에 하나. 목록형은 400 `invalid_input`.
  - 값 1~5개, 이름(label) 1~20자, 서로 다르고 `{`, `}`를 쓸 수 없다. 문구의 `{{이름}}`은 정의한 이름이나 주기형의 `회차`만 허용한다.
  - 조건은 숫자 값 하나, `gte`(이상) 또는 `lte`(이하). 등급은 숫자 1~4(좋음~매우나쁨)로 비교한다.
  - 기본 문구(fallback): 제목 1~100자, 본문 0~500자, `{{...}}`를 쓸 수 없다. 값 하나라도 없으면 기본 문구 전체로 보낸다.
  - 상세 설명(detail): 0~1000자, `{{이름}}` 사용 가능. ㉑에만 보인다.
  - 공개 저장 때 이름, 기본 문구, 상세 설명도 금칙어 검사를 거친다(422 `banned_word`, field는 기존 규칙대로 단계·주기 필드).
- **사본에서 바꿀 수 있는 것:** "받는 사람이 고름" 입력값, 조건 기준값, 조건 켜기·끄기. 그 밖은 400. ④에서 새로 추가한 단계에는 워크플로우가 없다.
- **건너뜀:** `deliveries.status = 'skipped'`, `last_error`는 `condition_unmet` 또는 `data_unavailable`. 달성률(total)과 끝내기 판단에서 `cancelled`처럼 뺀다.
- **요일 선택:** 주기 단위가 `week`일 때만 `weekdays`(1~7, 중복 없이 오름차순, 1~7개). 시작일이 고른 요일이면 시작일이 1회차. N주 간격은 시작일이 속한 주(월요일 시작)를 0번째 주로 세어 `w % N == 0`인 주에만 보낸다. 고르지 않으면(null) 기존 동작.
- **앱:**
  - 문자열은 한국어, `Localizable.xcstrings`. iOS 18, watchOS 11, 시안 C. 새 화면마다 `#Preview`(데이터는 `SampleData`).
  - 빌드: `cd ios && xcodegen generate && xcodebuild -project Nextick.xcodeproj -scheme NextickApp -destination 'generic/platform=iOS Simulator' build` → `** BUILD SUCCEEDED **`. 워치도 `-scheme NextickWatch -destination 'generic/platform=watchOS Simulator'`.
  - Kit 테스트: `cd ios/NextickKit && swift test`.
- **화면 문구:**
  - ⑳ 제목 `데이터 연결`, 버튼 `취소` / `저장`, 섹션 `1. 공식 데이터 고르기`, `2. 쓸 값 고르기`, `3. 언제 보낼까요? (선택)`, `4. 알림에 넣기`, `값을 못 받으면 보낼 문구`, `알림 상세에 보일 설명 (선택)`
  - 입력값 방식: `내가 정하기` / `받는 사람이 고르기`
  - 조건 줄: `{{이름}}이 N 이상일 때만` / `{{이름}}이 N 이하일 때만`, 조건 없음 `조건 없이 보내기`
  - 배지: `조건에 맞을 때만 알려요`, 데이터 배지 `📡 {소스 이름}`
  - 시작 시트·④ 섹션: `데이터 설정`, 검색 칸 `검색`, ④ 토글 `조건에 맞을 때만 알리기`, 기준값 칸 `기준값`
  - 단위 상태: `건너뜀`. 사유: `조건에 맞지 않아 건너뛰었어요`, `데이터를 받지 못해 건너뛰었어요`
  - ㉑: 제목 `알림 상세`, 줄 `보낸 시각`, `기준 시각`, `출처`, 최근 값 안내 `최근 값이에요 (M월 d일 HH:mm 기준)`
  - 요일 칩: `월 화 수 목 금 토 일`, 라벨 `요일`
  - 소스 이름: `환율`, `날씨`, `미세먼지`, `지하철 도착`, `주가`
- **출처 표시(㊵와 ㉑):**
  - fx `한국수출입은행 · 현재환율`
  - weather `기상청 · 단기예보`
  - air `한국환경공단 에어코리아 · 실시간 측정 자료(미확인 자료일 수 있어요)`
  - subway `서울특별시 · 지하철 실시간 도착정보`
  - stock `금융위원회 · 주식시세정보`

## Review Focus

1. **제공처가 빈 값·이상한 값을 줄 때:** 환율의 주말·오전 11시 전 빈 응답, 에어코리아의 `"-"`·null, 지하철 심야 무응답, 주가 휴장일. 앱이 죽거나 빈 알림이 나가면 안 되고, 기본 문구 또는 건너뜀이 돼야 한다. → Task 2·3의 소스별 빈 응답 테스트, Task 6의 기본 문구 테스트.
2. **방해 금지·재시도로 늦게 나가는 조건부 알림:** 미룬 알림은 실제로 보내는 순간의 값으로 다시 판단해야 한다(예약 때 값이 아니라). → Task 6 테스트.
3. **요일 선택의 경계:** 시작일이 수요일인데 월·수·금을 고르고 2주 간격이면 첫 회차는 시작일(수), 다음은 금, 그다음은 2주 뒤 월. 월말·서머타임 없는 시간대·자정 넘김도 기존과 같아야 한다. → Task 1 테스트.
4. **입력값 없이 시작하는 옛 앱:** 빌드 5 앱은 `dataInputs`를 보내지 않는다. 워크플로우 템플릿 시작은 422 `{error:'data_inputs_required'}`로 막고, 워크플로우 없는 템플릿은 그대로 시작돼야 한다. → Task 5 테스트.
5. **건너뜀과 달성률·끝내기:** 조건 때문에 건너뛴 알림이 달성률 분모에 들어가거나, 끝내기를 막거나, 다른 회차 완료를 막으면 안 된다. → Task 6 테스트.

---

### Task 1: 서버 — 마이그레이션 007 시작, 주기형 요일 선택

**Files:**
- Create: `server/migrations/007_official_data.sql`, `server/test/weekday-cycle.test.ts`
- Modify: `server/src/routines/schedule.ts`, `server/src/routines/store.ts`, `server/src/routines/create.ts`, `server/src/routes/routines.ts`, `server/src/routes/creation.ts`, `server/src/routines/view.ts`, `server/src/routes/catalog.ts`, `server/test/migrate.test.ts`

**Interfaces:**
- Produces:
  - 칸 `templates.cycle_weekdays smallint[]`, `routines.cycle_weekdays smallint[]`
  - `ScheduleInput.cycle.weekdays?: number[] | null`
  - 템플릿 입력·상세, 루틴 상세, 수정(PATCH)의 `cycle.weekdays`

**스키마(007):** 두 칸 모두 null 허용, check `cycle_weekdays is null or (cardinality(cycle_weekdays) between 1 and 7 and cycle_weekdays <@ array[1,2,3,4,5,6,7]::smallint[])`.

**planUnits 주기형(요일 있을 때):** 시작일 S(현지), `W0 = S.startOf('week')`(luxon ISO 월요일). w = 0, 1, 2, …에서 `w % interval == 0`인 주만, 그 주의 고른 요일 날짜 `W0 + w주 + (요일-1)일` 중 `>= S`인 날을 오름차순으로 회차 k = 0, 1, …에 배정해 `count`개가 될 때까지. unitKey `cycle:<k+1>`, `{{회차}}`는 k+1. 시각은 기존 `at(day, notifyMinutes)`.

**검증:** `cycle.weekdays`는 `unit === 'week'`일 때만 받고, 아니면 400. 정렬·중복 제거한 값이 아니면 400(앱이 정렬해서 보낸다).

**복사 경로:** `createRoutineFromTemplate`, `restartRoutine`의 칸 목록, 공유(`shareBody`), 수정 후 재계획에 `cycle_weekdays`를 더한다.

- [ ] **Step 1: 실패하는 테스트**(`weekday-cycle.test.ts`)
  - 시작 2027-03-03(수), 월·수·금, 1주 간격, 5회 → 3/3, 3/5, 3/8, 3/10, 3/12 (Asia/Seoul 09:00)
  - 같은 조건 2주 간격, 4회 → 3/3, 3/5, 3/15, 3/17
  - 시작 2027-03-06(토), 월~금, 1주 간격, 3회 → 3/8, 3/9, 3/10
  - weekdays 없음 → 기존 결과와 같다(기존 주기 테스트가 그대로 통과)
  - `unit: 'day'`에 weekdays → 400. `[3,1]`, `[1,1]`, `[0]`, `[8]`, `[]` → 400
  - 템플릿 저장 → 시작 → 루틴 상세 `cycle.weekdays == [1,3,5]`. PATCH `cycle: {weekdays: [2,4]}` 뒤 남은 미래 단위가 화·목으로 다시 계획된다. 공유한 템플릿에도 `[2,4]`가 남는다. 다시 하기(restart)도 유지한다.
  - `migrate.test.ts`: 007 뒤 두 칸이 있다.
- [ ] **Step 2: 실행해 실패 확인** `npx vitest run test/weekday-cycle.test.ts`
- [ ] **Step 3: 구현** (위 규칙)
- [ ] **Step 4: `npx vitest run`, `npm run typecheck` 통과**
- [ ] **Step 5: 커밋** `feat(server): weekday selection for weekly cycles`

### Task 2: 서버 — 데이터 소스 틀, 캐시, 환율·주가, 소스·선택지 API

**Files:**
- Create: `server/src/data/types.ts`, `server/src/data/registry.ts`, `server/src/data/http.ts`, `server/src/data/cache.ts`, `server/src/data/format.ts`, `server/src/data/sources/fx.ts`, `server/src/data/sources/stock.ts`, `server/src/routes/data.ts`, `server/test/data-fx-stock.test.ts`, `server/test/data-cache.test.ts`
- Modify: `server/migrations/007_official_data.sql`, `server/src/config.ts`, `server/src/app.ts`, `server/test/helpers.ts`(`testConfig`, 가짜 HTTP 서버 일반화), `server/.env.example`

**Interfaces:**
- Produces (`types.ts`):
  ```ts
  export type SourceId = 'fx' | 'weather' | 'air' | 'subway' | 'stock'
  export type Inputs = Record<string, string>            // 입력 이름 → 코드
  export type Value = number | string
  export type Fetched = Record<string, Value>            // 값 key → 원값(숫자 또는 등급 숫자·하늘 상태 문자열)
  export type InputSpec = { name: string; label: string; parent?: string; options: 'static' | 'table' | { fromParent: string } }
  // fromParent: 부모 입력의 data_options 행 extra[fromParent] 배열({id, name})이 선택지다(지하철 노선)
  export type ValueSpec = { key: string; label: string; numeric: boolean; unit: string; sample: string; grade?: boolean }
  export type DataEnv = { bases: { koreaexim: string; dataGoKr: string; seoulSubway: string }; keys: { dataGoKr?: string; koreaexim?: string; seoulSubway?: string }; enabled: SourceId[]; timeoutMs: number }
  export type Source = {
    id: SourceId; name: string; attribution: string; ttlMs: number; maxAgeMs: number; prefetch: boolean
    inputs: InputSpec[]; values: ValueSpec[]
    staticOptions?: (input: string, parent: string | null) => { code: string; name: string }[]
    fetch(env: DataEnv, inputs: Inputs, now: Date): Promise<Fetched | null>   // null = 제공처가 값 없음(빈 응답)
  }
  ```
- Produces (`registry.ts`): `SOURCES: Record<SourceId, Source>`, `enabledSources(env: DataEnv): Source[]`, `dataEnvFromConfig(config: Config): DataEnv`
- Produces (`http.ts`): `getJson(url: string, env: DataEnv): Promise<unknown>` — 타임아웃, 2xx 아니면 `DataFetchError`(메시지에 URL·키 없음)
- Produces (`cache.ts`):
  - `inputKey(inputs: Inputs): string` — 키 정렬 후 `k=v` 를 `&`로 이은 문자열
  - `refresh(pool, env, source, inputs, now, olderThanMs): Promise<void>` — 캐시가 `olderThanMs`보다 오래됐고 60초 안에 실패한 적 없으면 받아서 저장. 예외를 밖으로 던지지 않는다.
  - `readCache(q, sourceId, inputs): Promise<{ values: Fetched; fetchedAt: Date } | null>`
- Produces (`format.ts`): `display(source: SourceId, key: string, v: Value): string`
  - fx `rate`: `1,380.5`(소수 1자리, 천 단위 쉼표), `change`: `+4.2` / `-4.2` / `0.0`
  - stock `close`: `71,500`, `rate`: `+1.23` / `-0.45`
  - 등급(`grade: true`): 1 `좋음`, 2 `보통`, 3 `나쁨`, 4 `매우나쁨`
  - 그 밖 숫자는 정수면 정수, 아니면 소수 1자리
- Produces (API, 로그인 필요):
  - `GET /v1/data/sources` → `[{id, name, attribution, inputs: [{name, label, parent}], values: [{key, label, numeric, unit, sample, grade}]}]` (켜진 소스만)
  - `GET /v1/data/options?source=&input=&q=&parent=` → `{options: [{code, name}]}` 최대 50개. `static`은 `staticOptions`, `{fromParent}`는 부모 코드(`parent`)의 `data_options` 행 extra 배열을 `{code: id, name}`으로, `table`은 `data_options`에서 `name ilike '%q%'`(q 없으면 이름순 50개), `parent`가 있으면 `parent` 칸으로 거른다. 꺼진 소스·없는 입력은 404.

**스키마(007 덧붙임):**
- `data_cache(source text, input_key text, values jsonb, fetched_at timestamptz, failed_at timestamptz, primary key (source, input_key))`
- `data_options(source text, input text, code text, name text, parent text, extra jsonb not null default '{}', primary key (source, input, code))`, 인덱스 `(source, input, name)`

**fx:** 입력 `currency`(static: `USD 미국 달러`, `JPY(100) 일본 엔(100엔)`, `EUR 유로`, `CNH 중국 위안`, `GBP 영국 파운드`, `CHF 스위스 프랑`, `CAD 캐나다 달러`, `AUD 호주 달러`, `HKD 홍콩 달러`, `SGD 싱가포르 달러`). 값 `rate`(라벨 `환율`, 단위 `원`), `change`(라벨 `전날 대비`, 단위 `원`).
- `GET {koreaexim}/site/program/financial/exchangeJSON?authkey=&searchdate=yyyyMMdd&data=AP01`, 응답 배열에서 `cur_unit == currency`인 행의 `deal_bas_r`(쉼표 제거 후 숫자).
- 서울 날짜 기준 오늘부터 하루씩 거슬러 최대 7일, 빈 배열이 아닌 첫 날이 기준일. `change`는 그 전 영업일(다시 최대 7일 거슬러)의 값과의 차, 소수 1자리 반올림.
- `result`가 1이 아니면 `DataFetchError`. 7일 모두 비면 `null`.

**stock:** 입력 `stock`(table). 값 `close`(라벨 `전날 종가`, 단위 `원`), `rate`(라벨 `등락률`, 단위 `%`).
- `GET {dataGoKr}/1160100/GetStockSecuritiesInfoService_V3/getStockPriceInfo?serviceKey=&resultType=json&numOfRows=10&srtnCd=&beginBasDt=(서울 오늘-10일)`, `response.body.items.item` 중 `basDt`가 가장 큰 행의 `clpr`, `fltRt`. 항목이 없으면 `null`.

- [ ] **Step 1: 실패하는 테스트**
  - `data-fx-stock.test.ts`(가짜 서버): 정상 환율 → `{rate: 1380.5, change: -4.2}`. 오늘·어제 빈 배열 → 그 전날 값. 7일 모두 빈 배열 → `null`. `result: 3` → 오류. 주가 정상(basDt 둘 중 최신) → `{close: 71500, rate: 1.23}`. 빈 items → `null`. 타임아웃(응답 지연 5초, `timeoutMs` 200) → 오류. 오류 메시지에 키 문자열이 없다.
  - `data-cache.test.ts`: `refresh`가 캐시를 채운다. ttl 안이면 다시 부르지 않는다(가짜 서버 요청 수). 실패 뒤 60초 안에는 다시 부르지 않고 61초 뒤엔 부른다. 실패해도 이전 값은 남는다. `inputKey({b:'2',a:'1'}) == 'a=1&b=2'`.
  - `format`: 위 표시 규칙의 예 각각.
  - API: `/v1/data/sources`는 `DATA_SOURCES` 기본값에서 `stock`이 빠진다. `DATA_SOURCES=fx,stock` + 키 있음 → 둘. 키 없는 소스는 빠진다. `/v1/data/options?source=fx&input=currency&q=달러` → USD, CAD, AUD, HKD, SGD. 꺼진 소스 → 404.
- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 전체 테스트·typecheck 통과**
- [ ] **Step 5: 커밋** `feat(server): data source framework, cache, exchange rate and stock`

### Task 3: 서버 — 날씨·미세먼지·지하철 커넥터

**Files:**
- Create: `server/src/data/sources/weather.ts`, `server/src/data/sources/air.ts`, `server/src/data/sources/subway.ts`, `server/test/data-weather-air-subway.test.ts`, `server/test/fixtures/data/*.json`(가짜 응답)
- Modify: `server/src/data/registry.ts`

**Interfaces:**
- Consumes: Task 2의 `Source`, `getJson`, `DataEnv`, `display`
- Produces: `SOURCES.weather`, `SOURCES.air`, `SOURCES.subway`

**weather:** 입력 `region`(table, `data_options.extra = {nx, ny}`). 값과 라벨:
- `temp` `현재 기온` °C — `getUltraSrtNcst`의 `T1H`. base_time은 서울 현재 시각의 정시(분 < 40이면 한 시간 전 정시).
- `today_max` `오늘 최고 기온`, `today_min` `오늘 최저 기온`, `tomorrow_max` `내일 최고 기온`, `tomorrow_min` `내일 최저 기온` — `getVilageFcst`의 `TMX`/`TMN` 중 `fcstDate`가 오늘·내일인 것. 오늘 값은 오늘 02:00 발표(02:15 전이면 어제 23:00 발표), 내일 값은 최신 발표.
- `today_pop` `오늘 강수확률` %, `tomorrow_pop` `내일 강수확률` % — 최신 발표에서 그날(오늘은 지금 이후 시각만) `POP`의 최댓값.
- `sky` `하늘 상태`(numeric 아님) — 최신 발표에서 지금 이후 첫 시각의 `PTY`가 1·4면 `비`, 2 `비·눈`, 3 `눈`, 0이면 `SKY` 1 `맑음`, 3 `구름많음`, 4 `흐림`.
- 발표 시각: 02, 05, 08, 11, 14, 17, 20, 23시(서울), 발표 후 15분이 지난 가장 최근 것. 엔드포인트 `{dataGoKr}/1360000/VilageFcstInfoService_2.0/<op>?serviceKey=&dataType=JSON&numOfRows=1000&pageNo=1&base_date=&base_time=&nx=&ny=`. `response.header.resultCode != '00'`이면 오류. 값이 하나도 없으면 `null`, 일부만 있으면 있는 것만 돌려준다.

**air:** 입력 `station`(table, 코드 = 측정소 이름). 값 `pm10` `미세먼지` ㎍/㎥, `pm25` `초미세먼지` ㎍/㎥, `pm10_grade` `미세먼지 등급`(grade), `pm25_grade` `초미세먼지 등급`(grade).
- `{dataGoKr}/B552584/ArpltnInforInqireSvc/getMsrstnAcctoRltmMesureDnsty?serviceKey=&returnType=json&numOfRows=1&pageNo=1&stationName=&dataTerm=DAILY&ver=1.3`, 첫 항목. 등급은 `pm10Grade1h`·`pm25Grade1h`, 없으면 `pm10Grade`·`pm25Grade`. `"-"`, 빈 문자열, null, 숫자 아닌 값은 그 값을 뺀다. 항목이 없으면 `null`.

**subway:** 입력 `station`(table, 코드 = API 역 이름), `line`(parent `station`, options `{fromParent: 'lines'}`), `direction`(parent `line`, static: line `1002`이면 `내선`/`외선`, 아니면 `상행`/`하행`). 값 `next` `다음 열차` 분, `second` `그다음 열차` 분.
- `{seoulSubway}/api/subway/{key}/json/realtimeStationArrival/0/50/{역 이름 URL 인코딩}`, `realtimeArrivalList` 중 `subwayId == line`이고 `updnLine == direction`인 행을 `barvlDt` 오름차순.
- 남은 분 = `floor(max(0, barvlDt초 - (now - recptnDt)초) / 60)`. `barvlDt`가 0이면 `arvlMsg2`의 `N분 M초 후`를 읽고, `도착`·`진입`·`출발`이 들어 있으면 0. 읽을 수 없는 행은 뺀다.
- 맞는 행이 하나도 없거나 `errorMessage.code`가 `INFO-200`(데이터 없음)이면 `null`. 그 밖 오류 코드는 `DataFetchError`.

- [ ] **Step 1: 실패하는 테스트**(가짜 서버 + 저장한 응답)
  - 날씨: 실황 `T1H 3.2` → `temp 3.2`. 예보에서 오늘 TMX 9·TMN -2, 내일 TMX 7·TMN -4, 오늘 남은 POP 최대 60, 내일 30, 다음 시각 PTY 0·SKY 3 → 각 값과 `sky '구름많음'`. 01:30에 부르면 오늘 최저·최고는 어제 23:00 발표를 쓴다(요청 파라미터 확인). PTY 1 → `비`. `resultCode '03'`(데이터 없음) → `null`.
  - 미세먼지: 정상 → 숫자 4개. `pm10Value: "-"`, `pm10Grade1h: null`, `pm10Grade: "2"` → `pm10` 없음, `pm10_grade 2`. 빈 items → `null`.
  - 지하철: 두 행(2호선 내선 barvlDt 240·600, 외선 120) + recptnDt 30초 전 → 내선 `{next: 3, second: 9}`. barvlDt 0 + `arvlMsg2 '전역 도착'` → 0. `INFO-200` → `null`. `ERROR-337`(호출 초과) → 오류.
  - 선택지 API: 지하철 line(`parent=강남`, 테스트에서 data_options에 역 한 행을 직접 넣음)은 역 extra에서, direction은 `parent=1002`면 내선/외선, 그 밖은 상행/하행.
- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 전체 통과**
- [ ] **Step 5: 커밋** `feat(server): weather, air quality and subway connectors`

### Task 4: 서버 — 선택지 목록(지역·측정소·역·종목)

**선행(컨트롤러가 디스패치 전에 준비):** 원본 파일 두 개를 `/tmp/nextick-data-raw/`에 둔다. 컨트롤러가 직접 받지 못하면 사용자에게 받아 달라고 한다.
- 기상청 단기예보 활용가이드의 격자 엑셀(`…격자_위경도….xlsx`, 공공데이터포털 15084084 참고문서 또는 기상자료개방포털 동네예보 지점 좌표)
- 서울 열린데이터광장 OA-12764 `실시간도착_역정보(YYYYMMDD).xlsx`

**Files:**
- Create: `server/scripts/build-options.mjs`(엑셀을 CSV로 바꾼 입력을 받아 JSON을 쓴다. 엑셀→CSV는 macOS에 있는 도구나 컨트롤러가 미리 변환. 새 npm 의존성 금지), `server/content/data/weather-regions.json`, `server/content/data/subway-stations.json`, `server/src/data/options.ts`, `server/test/data-options.test.ts`
- Modify: `server/src/seed.ts`, `server/src/push/worker.ts`(하루 한 번 동기화), `server/src/data/sources/air.ts`, `server/src/data/sources/stock.ts`

**Interfaces:**
- Produces:
  - `weather-regions.json`: `[{code, name, nx, ny}]` — 시·군·구 단위(읍면동 없는 행), `name`은 `서울특별시 종로구`처럼 시·도 + 시·군·구. 시·도 단위 행(세종 등 시·군·구가 없는 곳)은 시·도 이름으로.
  - `subway-stations.json`: `[{code, name, lines: [{id, name}]}]` — `code`는 실시간 API가 받는 역 이름(엑셀의 이름 매핑 규칙 반영), `lines.id`는 `subwayId`.
  - `seedOptions(pool)`: 두 파일을 `data_options`에 upsert(weather `region`: extra `{nx, ny}`, subway `station`: extra `{lines}`). 시드 명령에서 호출.
  - `syncOptions(pool, env, now)`: 켜진 소스만. air `station` ← `{dataGoKr}/B552584/MsrstnInfoInqireSvc/getMsrstnList?serviceKey=&returnType=json&numOfRows=1000&pageNo=1`(`stationName`, 이름에 `addr`를 괄호로 붙여 `강남구 (서울 강남구 학동로 426)`, 코드는 `stationName`). stock `stock` ← 주가 API를 최근 영업일 `basDt`로 페이지를 돌며 전체(코드 `srtnCd`, 이름 `itmsNm (srtnCd)`). 받은 목록에 없는 기존 행은 지운다. 실패하면 기존 목록을 그대로 둔다.
  - 워커는 purge처럼 서울 날짜가 바뀔 때와 시작할 때 한 번 `syncOptions`를 부른다.

- [ ] **Step 1: 실패하는 테스트**
  - `seedOptions` 뒤 `/v1/data/options?source=weather&input=region&q=종로` → `서울특별시 종로구`. `subway station q=강남` → `강남`. `line parent=강남` → 2호선(1002)과 신분당선(1077).
  - `syncOptions`(가짜 서버): 측정소 2개 → air 선택지 2개. 다시 1개만 오면 1개만 남는다. 실패 응답이면 기존 2개 유지. stock 꺼져 있으면 주가 API를 부르지 않는다.
  - 생성한 JSON 검증: weather 항목 수 200 이상, 모든 nx 1~149·ny 1~253. subway 항목 수 250 이상, 모든 `lines` 비어 있지 않음.
- [ ] **Step 2: 실패 확인** → **Step 3: 스크립트 실행으로 JSON 생성, 구현** → **Step 4: 전체 통과**
- [ ] **Step 5: 커밋**(JSON 포함, 원본 엑셀은 커밋하지 않음) `feat(server): data option lists for regions, stations and stocks`

### Task 5: 서버 — 워크플로우 저장·복사·시작·수정

**Files:**
- Create: `server/src/data/workflow.ts`, `server/test/workflow-model.test.ts`
- Modify: `server/migrations/007_official_data.sql`, `server/src/routines/create.ts`, `server/src/routines/store.ts`, `server/src/routes/routines.ts`, `server/src/routes/creation.ts`, `server/src/routes/catalog.ts`, `server/src/routines/view.ts`

**Interfaces:**
- Consumes: Task 2 `SOURCES`, `enabledSources`, `data_options`
- Produces (`workflow.ts`):
  ```ts
  export type InputSetting = { mode: 'fixed' | 'pick'; value: string | null }
  export type Workflow = {
    source: SourceId
    inputs: Record<string, InputSetting>
    values: { key: string; label: string }[]
    condition: { key: string; op: 'gte' | 'lte'; threshold: number; enabled: boolean } | null
    fallback: { title: string; body: string }
    detail: string
  }
  export function parseWorkflow(raw: unknown, texts: string[], allowRound: boolean): Workflow | null  // texts = 그 단위의 제목·본문
  export function tokens(s: string): string[]
  export function pickInputs(w: Workflow): string[]           // mode 'pick'인 입력 이름
  export async function validateInputs(q, w: Workflow, given: Record<string, string>): Promise<boolean>  // 선택지에 있는 코드인지
  ```
- Produces (스키마 007 덧붙임): `templates.workflow jsonb`, `template_items.workflow jsonb`, `routines.workflow jsonb`, `routine_items.workflow jsonb`
- Produces (API 변경):
  - 템플릿 입력: 기준 날짜형 `items[].workflow?`, 주기형 `cycle.workflow?`. 템플릿에서 `fixed` 입력은 value 필수, `pick` 입력은 value null. 목록형에 있으면 400.
  - 템플릿 상세(⑦)와 작성자 편집용 전체 응답: 같은 위치에 `workflow`. 요약(허브 목록)에 `hasData: bool`, `conditional: bool`.
  - `POST /v1/templates/:id/start`: `dataInputs?: Record<'cycle' | '<position>', Record<string, string>>`. 워크플로우의 모든 `pick` 입력이 채워져야 한다. 하나라도 없으면 422 `{error:'data_inputs_required', target}`. 선택지에 없는 코드는 400 `invalid_input`. 꺼진 소스의 워크플로우가 있으면 422 `{error:'data_source_unavailable'}`.
  - 사본의 workflow는 `pick` 입력에 받은 값을 채운 것이다.
  - 루틴 상세: 단위마다 `hasData`, `conditional`(조건이 켜져 있으면 true). 그리고 `workflows: [{target: 'cycle' | <routine_item id>, source, sourceName, inputs: [{name, label, mode, code, display}], condition: {key, label, op, threshold, enabled} | null}]`(④ 편집용, `display`는 선택지 이름).
  - `PATCH /v1/routines/:id`: `workflows?: [{target, inputs?: Record<string,string>, threshold?: number, conditionEnabled?: boolean}]`. `fixed` 입력 변경, 조건 없는 워크플로우의 threshold, 없는 target은 400. 바꾼 뒤 재계획은 필요 없다(발송 때 읽는다).
  - 공유(`POST /v1/routines/:id/share`): workflow를 템플릿 입력으로 되돌린다(`pick` value는 null). 다시 하기(restart)는 그대로 복사.
  - ④에서 추가한 단계(새 routine_item)는 workflow null.
- 금칙어: 공개 저장 때 `values[].label`, `fallback.title/body`, `detail`을 기존 단계·주기 필드에 묶어 검사(`bannedFieldOf`, `bannedFieldOfStored`).

- [ ] **Step 1: 실패하는 테스트**(`workflow-model.test.ts`)
  - 환율 워크플로우가 붙은 기준 날짜형 템플릿 저장 → 상세에 그대로, 허브 요약 `hasData: true, conditional: true`.
  - 거부(400): 목록형에 workflow, 문구에 정의 안 된 `{{기온}}`, 이름 중복, 이름 21자, 값 6개, 숫자 아닌 값(`sky`)에 조건, fallback에 `{{환율}}`, 없는 소스, 없는 값 key, fixed 입력 value 없음.
  - 주기형 문구의 `{{회차}}`는 허용된다.
  - `pick` 입력 템플릿 시작: dataInputs 없음 → 422 `data_inputs_required`. 선택지에 없는 코드 → 400. 맞게 넣으면 사본 workflow의 그 입력 value가 채워진다. 워크플로우 없는 템플릿은 dataInputs 없이 시작된다.
  - PATCH: pick 입력 변경 OK, threshold 1300 OK, conditionEnabled false OK, fixed 입력 변경 400. ④로 단계 추가 → 새 단계 workflow 없음.
  - 공유: 사본에서 고른 값은 지워지고(`pick`, null) 기준값은 사본의 현재 값.
  - 금칙어: 공개 저장에서 fallback 본문에 금칙어 → 422.
- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 전체 통과**
- [ ] **Step 5: 커밋** `feat(server): workflow model on templates and routines`

### Task 6: 서버 — 워커 미리 받기, 값 채우기, 조건, 건너뜀, 알림 상세 API

**Files:**
- Create: `server/src/data/evaluate.ts`, `server/src/data/prefetch.ts`, `server/src/routes/deliveries.ts`, `server/test/workflow-worker.test.ts`
- Modify: `server/migrations/007_official_data.sql`, `server/src/push/worker.ts`, `server/src/push/payload.ts`, `server/src/routines/view.ts`, `server/src/routines/finish.ts`, `server/src/main.ts`, `server/src/app.ts`, `server/test/helpers.ts`

**Interfaces:**
- Consumes: Task 2 `refresh`, `readCache`, `display`; Task 5 `Workflow`
- Produces:
  - 스키마(007 덧붙임): `deliveries_status_check`를 지우고 `pending|sent|expired|failed|cancelled|skipped`로 다시 만든다(004 방식). `deliveries.data_values jsonb`.
  - `WorkerDeps = { pool, apns, data: DataEnv }`(`main.ts`, 테스트 `deps()` 갱신)
  - `workflowForDelivery(q, routineId, unitKey): Promise<Workflow | null>` — `item:<id>`면 그 routine_item, `cycle:`이면 루틴의 workflow
  - `prefetchData(deps, now)`: `pending`이고 `next_attempt_at`이 `(now, now+5분]`인 알림 중 `prefetch` 소스의 (소스, 입력값)을 모아 `refresh(…, ttl)`.
  - `resolveDue(deps, now)`: `next_attempt_at <= now`인 알림의 모든 소스(지하철 포함)를 `refresh(…, ttl)`.
  - `runOnce` 순서: `prefetchData` → `resolveDue` → 기존 발송 루프 → 메시지 루프. HTTP는 이 둘에서만 한다.
  - `evaluate(w: Workflow, title: string, body: string, cache: {values, fetchedAt} | null, now: Date, source: Source)`:
    ```ts
    type Outcome =
      | { kind: 'send'; title: string; body: string; snapshot: Snapshot }
      | { kind: 'skip'; reason: 'condition_unmet' | 'data_unavailable'; snapshot: Snapshot | null }
    type Snapshot = { source: SourceId; fetchedAt: string; stale: boolean; values: { key: string; label: string; value: Value; display: string }[] }
    ```
    1. 조건이 켜져 있으면: 캐시 나이 ≤ ttl이고 조건 key 값이 있어야 판단, 아니면 `skip data_unavailable`. `gte`/`lte` 비교가 거짓이면 `skip condition_unmet`.
    2. 문구: 캐시 나이 ≤ maxAge이고 문구·상세에 쓴 모든 값이 있으면 `{{이름}}`을 `display`로 바꿔 보낸다(`stale` = 나이 > ttl). 아니면 fallback 제목·본문(snapshot은 있는 값만, 없으면 null 대신 빈 values).
  - 발송 루프(`processOne`): 기존 취소·뮤트·만료·방해 금지 확인 뒤, 워크플로우가 있으면 `evaluate`. skip → `status='skipped'`, `last_error=reason`, `data_values=snapshot`, 다음 행으로. send → 같은 트랜잭션에서 `title`, `body`, `data_values`를 갱신하고 그 값으로 payload를 만든다. 재시도 회차에도 다시 평가한다.
  - payload: 워크플로우 알림이면 custom key `hasData: true`.
  - `view.ts`: `skipped`는 `cancelled`처럼 live에서 뺀다. 단위의 마지막 행이 `skipped`이고 live가 없으면 상태 `skipped`(`UnitState`에 추가). `GET /v1/today`도 같은 상태.
  - `GET /v1/deliveries/:id`(본인 것만, 아니면 404) → `{id, routineId, routineName, emoji, unitKey, title, body, buttonLabel, status, sentAt, skipReason, completedAt, data: {sourceName, attribution, fetchedAt, stale, values: [{label, display}]} | null, detail: string | null}`. `detail`은 워크플로우 상세 설명의 `{{이름}}`을 스냅숏 값으로 바꾼 것(값이 없으면 null).

- [ ] **Step 1: 실패하는 테스트**(`workflow-worker.test.ts`, 가짜 APNs + 가짜 데이터 서버, `runOnce(deps, NOW)`)
  - 환율 1,380.5 + 문구 `오늘 환율은 {{환율}}원` → 보낸 본문 `오늘 환율은 1,380.5원`, `data_values` 저장, payload `hasData: true`.
  - 조건 `lte 1350`, 값 1,380.5 → `skipped`, `condition_unmet`, APNs 요청 없음. 값 1,340 → 보냄.
  - 제공처 실패 + 캐시 없음 + 조건 없음 → 기본 문구로 보냄. 조건 있음 → `skipped data_unavailable`.
  - 캐시가 2시간 전(fx ttl 1시간 초과, maxAge 이내) + 제공처 실패 → 문구는 그 값으로(`stale: true`), 같은 상황에 조건이 켜져 있으면 건너뜀.
  - 지하철: 미리 받기 단계에서 부르지 않고(요청 수 0), 보낼 때 부른다. 같은 역 알림 두 개는 한 번만 부른다.
  - 미리 받기: 3분 뒤 알림의 환율을 이번 회차에 받는다. 10분 뒤 알림은 받지 않는다.
  - 방해 금지로 미룬 조건부 알림: 미루기 전 값은 조건 충족, 끝난 뒤 값은 불충족 → 건너뜀.
  - 달성률: 3회차 중 1회 건너뜀, 1회 완료 → 진행 `{done:1, total:2}`, 단위 상태 `skipped`. 마지막 회차가 건너뜀이어도 24시간 뒤 루틴이 끝난다.
  - `GET /v1/deliveries/:id`: 보낸 알림의 값·출처·상세 설명, 건너뛴 알림의 `skipReason`, 다른 사용자는 404.
- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: 전체 통과**(기존 워커 테스트 포함)
- [ ] **Step 5: 커밋** `feat(server): data fetch in worker, conditional skip and delivery detail`

### Task 7: NextickKit — 데이터·워크플로우·요일 모델과 API

**Files:**
- Create: `ios/NextickKit/Sources/NextickKit/DataModels.swift`, `ios/NextickKit/Tests/NextickKitTests/DataModelsTests.swift`
- Modify: `ios/NextickKit/Sources/NextickKit/APIClient.swift`, `RoutineModels.swift`, `CreationModels.swift`, `RoutineFormat.swift`

**Interfaces:**
- Produces (Swift, 서버 JSON과 같은 이름):
  - `DataSourceInfo {id, name, attribution, inputs: [DataInputSpec], values: [DataValueSpec]}`, `DataInputSpec {name, label, parent?}`, `DataValueSpec {key, label, numeric, unit, sample, grade?}`, `DataOption {code, name}`
  - `Workflow {source, inputs: [String: InputSetting], values: [WorkflowValue], condition: WorkflowCondition?, fallback: WorkflowFallback, detail}`, `InputSetting {mode: InputMode(.fixed/.pick), value: String?}`, `WorkflowCondition {key, op: ConditionOp(.gte/.lte), threshold: Double, enabled}`
  - `CycleInfo.weekdays: [Int]?`, `TemplateItem.workflow: Workflow?`, `CycleInfo.workflow: Workflow?`(템플릿 상세), `TemplateSummary.hasData/conditional: Bool?`
  - `StartRequest.dataInputs: [String: [String: String]]?`
  - `UnitState.skipped`, `UnitView.hasData/conditional: Bool?`, `RoutineDetail.workflows: [RoutineWorkflow]?`, `RoutineWorkflow {target, source, sourceName, inputs: [RoutineWorkflowInput {name, label, mode, code, display}], condition: RoutineCondition?}`
  - `RoutineEdit.workflows: [WorkflowEdit {target, inputs?, threshold?, conditionEnabled?}]?`, `RoutineEdit.Cycle.weekdays`
  - `DeliveryDetail {id, routineId, routineName, emoji, unitKey, title, body, buttonLabel, status, sentAt?, skipReason?, completedAt?, data: DeliveryData?, detail?}`, `DeliveryData {sourceName, attribution, fetchedAt, stale, values: [DeliveryValue {label, display}]}`
  - `APIClient`: `dataSources() async throws -> [DataSourceInfo]`, `dataOptions(source:input:query:parent:) async throws -> [DataOption]`, `delivery(id:) async throws -> DeliveryDetail`
  - `RoutineFormat.weekdaysText([Int]) -> String`: `[1,2,3,4,5]` → `평일`, `[6,7]` → `주말`, 7개 → `매일`, 그 밖 `월·수·금`
  - `RoutineFormat.skipReasonText(String?) -> String`: 위 사유 문구
  - `PushLink` 또는 `RoutineLink`에 `deliveryID`와 `hasData` 읽기(payload `hasData`)
- 새 필드는 모두 옵셔널이라 옛 응답도 디코드된다.

- [ ] **Step 1: 실패하는 테스트** — 서버 예시 JSON(Task 2·5·6의 응답 모양) 디코드, `Workflow` 인코드가 서버 입력 모양과 같다(`condition: null` 명시), `StartRequest`의 `dataInputs` 인코드, `weekdaysText` 4가지, `skipped` 디코드, 옛 응답(새 키 없음) 디코드.
- [ ] **Step 2: 실패 확인** → **Step 3: 구현** → **Step 4: `swift test` 통과**
- [ ] **Step 5: 커밋** `feat(kit): data, workflow and weekday models`

### Task 8: 앱 — 만들기: 요일 칩, ⑳ 데이터 연결 편집기, 배지

**Files:**
- Create: `ios/NextickApp/Create/WorkflowEditorView.swift`(⑳), `ios/NextickApp/Create/DataOptionPicker.swift`(검색 목록, Task 9에서도 씀), `ios/NextickApp/Design/DataBadges.swift`
- Modify: `ios/NextickApp/Create/CreateStore.swift`, `CycleRoutineForm.swift`, `StepEditorSheet.swift`, `ios/NextickApp/Hub/TemplateDetailView.swift`, `ios/NextickApp/Hub/HubView.swift`(요약 배지), `ios/NextickApp/Design/SampleData.swift`, `Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 7 모델·API
- Produces: `DataOptionPicker(source:input:parent:title:onPick:)`, `DataBadges(hasData:conditional:sourceName:)`

**화면 규칙:**
- 주기형 폼: 단위가 `매주`면 `요일` 칩 7개(여러 개 선택). 하나도 안 고르면 시작일 요일 하나(기존). 저장 때 오름차순.
- ⑳은 단계 편집 시트와 주기형 폼의 `데이터 연결` 줄에서 연다. 붙어 있으면 줄에 `📡 환율 · 조건에 맞을 때만` 같은 요약.
  1. 소스 고르기(`dataSources()` 결과만).
  2. 입력값마다 `내가 정하기` / `받는 사람이 고르기`. 내가 정하기면 `DataOptionPicker`로 값 선택.
  3. 값 목록에서 체크(최대 5개), 이름을 바꿀 수 있음(기본은 서버 라벨). 예시 값(`sample`)을 옆에 보인다.
  4. 조건: `조건 없이 보내기` 또는 숫자 값 하나 + `이상`/`이하` + 기준값. 등급 값은 기준값 대신 `좋음`~`매우나쁨` 선택.
  5. 알림에 넣기: 고른 값을 칩으로 보여 주고, 누르면 그 단위의 제목·본문 커서 위치(또는 끝)에 `{{이름}}`을 넣는다.
  6. `값을 못 받으면 보낼 문구`(제목·본문), `알림 상세에 보일 설명 (선택)`.
  - 저장 버튼은 소스·값 1개 이상·fallback 제목·모든 fixed 입력이 있을 때만 켜진다.
- 서버 400/422는 기존 `step(forBannedField:)` 경로로 해당 단계로 돌아간다.
- 템플릿 상세(⑦)와 허브 카드: `hasData`면 `📡 {소스 이름}`, `conditional`이면 `조건에 맞을 때만 알려요`.
- 수정 모드(㊲ → 수정)의 prefill에 workflow·weekdays 포함.

- [ ] **Step 1: 구현** → **Step 2: 앱·워치 빌드 `** BUILD SUCCEEDED **`, `swift test` 통과** → **Step 3: 커밋** `feat(ios): weekday chips and data workflow editor`

### Task 9: 앱 — 시작 시트 입력값, ④ 데이터 설정, 루틴 상세 건너뜀

**Files:**
- Modify: `ios/NextickApp/Hub/StartRoutineSheet.swift`, `ios/NextickApp/Routine/RoutineEditView.swift`, `ios/NextickApp/Routine/RoutineDetailView.swift`, `ios/NextickApp/Home/HomeView.swift`(오늘 목록 상태), `ios/NextickApp/History/HistoryDetailView.swift`, `ios/NextickApp/Create/CreateFlowView.swift`(만든 뒤 바로 시작), `Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 7, Task 8 `DataOptionPicker`, `DataBadges`

**화면 규칙:**
- 시작 시트: 템플릿에 `pick` 입력이 있으면 `데이터 설정` 섹션에 입력마다 한 줄(라벨 + 고른 이름 또는 `선택`). 부모 입력(역)을 바꾸면 자식(노선, 방향)을 비운다. 모두 채워야 시작 버튼이 켜진다. 기준 날짜형 단계가 여러 개면 단계 제목을 소제목으로. 요청의 `dataInputs` 키는 `cycle` 또는 단계 position 문자열.
- 422 `data_inputs_required`는 그 섹션으로 스크롤하고 `선택` 줄을 강조, `data_source_unavailable`은 `지금은 이 데이터를 쓸 수 없어요` 알림.
- ④: `workflows`가 있으면 `데이터 설정` 섹션 — pick 입력 변경(DataOptionPicker), 조건이 있으면 `조건에 맞을 때만 알리기` 토글과 `기준값` 칸(등급은 선택). 바뀐 것만 `RoutineEdit.workflows`로 보낸다. 주기형 매주면 요일 칩.
- 루틴 상세·오늘 목록·히스토리 상세: `skipped` 단위는 흐리게 `건너뜀`, 체크 원 없음. `hasData` 단위는 `📡`, `conditional`이면 `조건에 맞을 때만 알려요` 배지. 보냈거나 건너뛴 데이터 단위를 누르면 ㉑(Task 10)로 간다.

- [ ] **Step 1: 구현** → **Step 2: 앱·워치 빌드, `swift test`** → **Step 3: 커밋** `feat(ios): data inputs on start and edit, skipped units`

### Task 10: 앱 — ㉑ 알림 상세, 푸시 연결, 자료 출처, 기기 확인 문서, 설정

**Files:**
- Create: `ios/NextickApp/Routine/DeliveryDetailView.swift`(㉑), `docs/runbooks/official-data-device-check.md`
- Modify: `ios/NextickApp/AppDelegate.swift`, `ios/NextickApp/RootView.swift`, `ios/NextickApp/Home/HomeView.swift`(경로), `ios/NextickApp/Account/SourcesView.swift`, `ios/project.yml`(`CURRENT_PROJECT_VERSION` 6), `deploy/helm/nextick/templates/_helpers.tpl`, `deploy/helm/nextick/values.yaml`, `docs/runbooks/deploy-k8s.md`, `Localizable.xcstrings`

**화면 규칙:**
- ㉑(시안 그대로): 상단 `{emoji} {루틴 이름} · {단위 제목}`, 큰 글씨로 첫 값, 그 아래 나머지 값 카드(라벨·표시값), 상세 설명, `보낸 시각`, `기준 시각`(fetchedAt), `출처`(attribution), `stale`이면 `최근 값이에요 (M월 d일 HH:mm 기준)`. 건너뛴 알림은 사유 문구. 완료 전이면 하단 완료 버튼(버튼 문구, 기존 완료 큐 사용).
- 푸시 탭: payload에 `hasData: true`면 ㉑(`deliveryId`)로, 아니면 기존처럼 루틴 상세.
- ㊵ 자료 출처: Global Constraints의 출처 표시 5줄을 첫 섹션에 더한다(켜진 소스와 무관하게 모두).
- Helm: `DATA_GO_KR_KEY`, `KOREAEXIM_KEY`, `SEOUL_SUBWAY_KEY`를 `ADMIN_API_KEY`처럼 `optional: true` secretKeyRef로, `DATA_SOURCES`는 values 값(기본 `fx,weather,air,subway`).
- 런북 `deploy-k8s.md`: 세 키를 `kubectl patch`의 `stringData`로 넣는 방법(값 출력 금지, 브리핑 클러스터의 공공데이터포털 키를 옮기는 명령은 값을 화면에 찍지 않는 파이프로), 서울 지하철 활용사례 등록 메모, 주가를 켜는 조건(상업적 이용 확인 후 `DATA_SOURCES`에 `stock`).
- `official-data-device-check.md`(3·4·5단계 확인 문서 골격을 따른다, 10항목 안팎): 환율 값 알림, 조건 불충족 건너뜀, 날씨 내일 값, 미세먼지 등급 조건, 지하철 받는 사람이 고른 역, 시작 시트 입력값, ④ 기준값 변경, 요일 선택 평일 알림, ㉑ 열기(푸시·상세), 출처 화면.

- [ ] **Step 1: 구현** → **Step 2: 앱·워치 빌드, `swift test`, 서버 `npx vitest run`(helm 변경은 `helm template`으로 렌더 확인)** → **Step 3: 커밋** `feat(ios): delivery detail, push routing, sources and device check`
