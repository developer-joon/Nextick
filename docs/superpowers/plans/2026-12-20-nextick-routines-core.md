# Nextick 3단계: 루틴 핵심 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 허브의 공식 루틴을 골라 날짜와 알림 시간만 넣으면 시작되고, 정해진 때 푸시가 오고, 앱·알림·Watch에서 완료·미루기를 하고, 끝난 루틴은 히스토리에 남는 흐름을 처음부터 끝까지 동작시킨다.

**Architecture:** 서버에 카테고리·템플릿(허브 루틴)·내 루틴(사본)·단위별 발송 행을 둔다. 일정 계산은 순수 함수(`schedule.ts`)로 분리하고 시작·수정·다시 하기가 모두 이 함수를 쓴다. 발송 행은 `unit_key`로 "알림 하나 = 완료 하나" 단위를 식별해 수정 때 완료한 단위를 다시 보내지 않는다. iOS는 NextickKit에 API·모델·오프라인 완료 큐·표시용 계산을 두고, 앱과 Watch는 화면만 가진다.

**Tech Stack:** 서버 TypeScript, Fastify 5, pg, vitest, luxon(새 의존성, 시간대 계산). iOS 18 / watchOS 11, SwiftUI, Swift Package `NextickKit`, XcodeGen.

**Spec:** `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md` (4장 핵심 개념, 5장 화면, 6장 동작 규칙, 7장 푸시 발송, 11장 검증 기준). 화면 시안: `docs/superpowers/specs/mockups/2026-11-01-nextick/01-core-screens.html`, `05-additional-screens.html`.

## 전체 로드맵 (이 계획은 3단계)

설계의 남은 범위는 하위 시스템별로 나눠 계획 하나씩 만든다. 각 단계는 앞 단계 위에서 혼자 동작한다.

| 단계 | 범위 | 시안 |
|---|---|---|
| 1, 2 (완료) | 푸시 검증, 로그인·계정 | ①, ㉒, ㉞ 일부, ㊶ |
| **3 (이 계획)** | 카테고리, 공식 템플릿, 시작, 홈, 상세, 수정, 삭제, 히스토리, 완료·미루기, 오프라인 완료 큐, Watch 오늘 할 일 | ②~⑦, ⑨, ⑩, ㉑(기본), ㉓~㉗, ㉝, ㊷, ㊸ |
| 4 | 루틴 만들기·허브 공유, 목록 입력, 좋아요, 검색 고도화, 금칙어 | ⑧, ⑰~⑲, ㉚~㉜, ㊹, ㊺ |
| 5 | 커뮤니티·심사 대응: 댓글, 팔로우, 프로필, 신고·차단, 관리자 API, 조치 통지·이의 제기, 알림 설정, 내 데이터 받기 | ⑪~⑬, ㉘, ㉟~㊵ |
| 6 | 공식 데이터(환율·날씨)·워크플로우·조건부 알림, 알림 상세 값 카드 | ⑳, ㉑ 완성 |
| 7 | 광고(AdMob 네이티브, ATT, UMP), 작성 가이드, 영어 단어 300 공식 루틴(사용자 검수), 스토어 제출 준비 | ⑭, ⑮, ㉙, ㊻ |

## Global Constraints

- 서버 테스트는 항상 `server/`에서 `npx vitest run`으로 돌린다(저장소 루트에서 돌리면 마이그레이션 경로가 깨진다). 실제 PostgreSQL(`TEST_DATABASE_URL`, 기본 `postgres://nextick:nextick@localhost:54329/nextick_test`)을 쓴다.
- 새 마이그레이션은 `server/migrations/004_routines.sql`에 추가한다. 001~003은 고치지 않는다.
- 비밀값(.p8, 토큰)은 커밋하지 않는다. 개인 이메일을 문서에 쓰지 않는다.
- 앱 문자열은 한국어, String Catalog(`Localizable.xcstrings`)로 관리한다. iOS 최소 18, watchOS 11.
- 디자인: 시안 C, 다크 테마 컬러 카드(Structured·위젯 카드 참고). 새로 창작하지 않고 시안을 따른다.
- 광고는 이 단계에 넣지 않는다(7단계). 허브·히스토리 목록에 광고 자리를 미리 만들지 않는다.
- 알림 버튼 기본 문구는 `완료`. 미루기 버튼 문구는 `내일 다시`(시안 ⑩).
- 항목마다 알림의 같은 날 간격 기본값은 30분.
- 매월 31일처럼 없는 날은 그달 말일로 보낸다.
- 시작 시점에 이미 지난 단계는 발송 행을 만들지 않고 "지난 단계"로 표시한다. 몰아서 보내지 않는다.
- 6시간 넘게 밀린 알림은 보내지 않는다(기존 워커 규칙 유지). 여러 워커가 떠도 중복 발송이 없어야 한다(`FOR NO KEY UPDATE SKIP LOCKED` 유지).
- 같은 완료를 두 번 보내도 결과는 같다(`completions.delivery_id` unique 유지).
- 달성률 = 완료한 단위 수 / 전체 단위 수. 단위는 `unit_key`로 센다(미루기로 생긴 행은 원래 단위와 같은 키). 지난 단계(행 없음)와 취소된 행은 세지 않는다.
- 내 루틴은 템플릿의 사본이다. 템플릿이 바뀌거나 지워져도 내 루틴은 바뀌지 않는다.
- 새 카테고리 20개(순서 고정): 여행, 건강·운동, 식단·다이어트, 마음·수면, 돈·저축, 투자·재테크, 공부·어학, 시험·자격증, 일·커리어, 습관·자기계발, 이사·집, 생활·집안일, 결혼·가족, 육아, 반려동물, 자동차, 명절·기념일, 취미, 서류·행정, 기타. 이모지는 시안 ㊸을 따른다.

## Review Focus

1. **기준 날짜가 단계 범위 안쪽인 시작** (예: 출국 20일 전에 D-120~D-1 루틴 시작) → D-30 이전 단계는 행이 없고 상세에 "지난 단계", 남은 단계만 알림. 달성률 분모에 지난 단계가 들어가지 않아야 한다. → Task 2, Task 4 테스트.
2. **월말 시작 주기형** (1월 31일 시작, 매월) → 2월 28일(윤년 29일), 3월 31일. 2월로 당겨진 뒤 3월이 28일로 굳으면 안 된다. → Task 2 테스트.
3. **완료가 있는 루틴의 날짜·시간 수정** → 완료한 단위는 그대로, 미완료 미래 단위만 새 시각으로 다시 만들고, 이미 보낸 단위를 다시 보내지 않는다. → Task 6 테스트.
4. **삭제·미리 체크한 단위의 남은 알림** → 삭제 후 워커가 그 루틴의 행을 보내지 않고, 앱에서 미리 체크한 단위의 대기 행도 보내지 않는다. 기록은 히스토리에 남는다. → Task 6, Task 7 테스트.
5. **네트워크 없을 때 알림 버튼으로 완료** → 기기에 쌓였다가 연결되면 한 번만 기록되고, 같은 완료를 다시 보내도 200. 앱 재실행 뒤에도 큐가 남는다. → Task 8 테스트.

---

## 파일 구조

```text
server/migrations/004_routines.sql        카테고리, 템플릿, 템플릿 항목, 내 루틴 확장, 내 루틴 항목, 발송 행 확장
server/src/routines/schedule.ts           순수 일정 계산 (luxon)
server/src/routines/store.ts              내 루틴 생성·재계산·상태 조회 (트랜잭션 함수)
server/src/routines/finish.ts             끝난 루틴을 히스토리로 옮기는 함수 (워커가 매분 호출)
server/src/routes/catalog.ts              GET /v1/categories, /v1/templates, /v1/templates/:id
server/src/routes/routines.ts             시작, 목록, 상세, 수정, 삭제, 다시 하기, 히스토리, 오늘, 미루기
server/src/seed.ts                        content/official/*.json 을 템플릿으로 올리는 명령 (npm run seed)
content/official/travel-abroad.json       공식: 해외여행 준비 체크리스트 (기준 날짜형)
content/official/home-savings-10y.json    공식: 10년 내집마련 적금 (주기형)
ios/NextickKit/Sources/NextickKit/RoutineModels.swift     루틴·템플릿·카테고리 모델
ios/NextickKit/Sources/NextickKit/CompletionQueue.swift   오프라인 완료 큐 (파일 영속)
ios/NextickKit/Sources/NextickKit/RoutineFormat.swift     D-day, 진행, 요약 문구 계산
ios/NextickApp/Design/                    색, 카드, 공통 컴포넌트
ios/NextickApp/Home/ Hub/ Routine/ History/  화면
ios/NextickWatch/                         오늘 할 일, 완료·미루기
docs/runbooks/routines-device-check.md    실기기 확인 절차
```

---

### Task 1: 스키마, 카테고리, 시드 명령

**Files:**
- Create: `server/migrations/004_routines.sql`, `server/src/seed.ts`, `server/src/routes/catalog.ts`(카테고리만), `content/official/travel-abroad.json`, `content/official/home-savings-10y.json`
- Modify: `server/src/app.ts`, `server/package.json`(`"seed": "node dist/seed.js"`, luxon 의존성), `server/Dockerfile`(이미지에 `content/` 포함), `deploy/helm/nextick/templates/api.yaml`(migrate init container 다음에 seed 실행), `server/test/migrate.test.ts`
- Test: `server/test/catalog.test.ts`, `server/test/seed.test.ts`

**Interfaces:**
- Produces: 테이블과 열 이름(아래), `seedOfficial(pool, dir): Promise<{ upserted: number }>`, `GET /v1/categories → { categories: [{ id, name, emoji }] }`(position 순).

스키마(004):
- `categories(id text pk, name text, emoji text, position int unique)` — 20개 insert. id는 영문 슬러그(`travel`, `health`, `diet`, `mind`, `money`, `invest`, `study`, `exam`, `career`, `habit`, `home`, `living`, `family`, `parenting`, `pet`, `car`, `holiday`, `hobby`, `paperwork`, `etc`).
- `templates(id uuid pk, slug text unique null, author_id uuid null references users on delete set null, is_official bool not null default false, category_id text not null references categories, kind text not null check in ('date','cycle','list'), name text, emoji text, description text not null default '', button_label text not null default '완료', date_label text null, cycle_unit text null check in ('day','week','month'), cycle_interval int null, cycle_count int null, cycle_title text null, cycle_body text null, list_per_day int null, list_send_mode text null check in ('each','bundle'), downloads int not null default 0, hidden_at timestamptz null, created_at, updated_at)`.
- `template_items(id uuid pk, template_id uuid references templates on delete cascade, position int, title text, body text not null default '', button_label text null, offset_days int null, unique(template_id, position))`.
- `routines` 확장: `template_id uuid null references templates on delete set null`, `kind text not null default 'test' check in ('test','date','cycle','list')`(기존 개발용 행은 'test'), `emoji text not null default ''`, `category_id text null references categories`, `date_label text null`, `base_date date null`, `start_date date null`, `notify_minutes int null`(0~1439), `time_zone text null`, `cycle_unit/cycle_interval/cycle_count/cycle_title/cycle_body`, `list_per_day int null`, `list_send_mode text null`, `list_spacing_minutes int not null default 30`, `status text not null default 'active' check in ('active','finished','deleted','stopped')`, `finished_at timestamptz null`, `deleted_at timestamptz null`, `updated_at timestamptz not null default now()`.
- `routine_items(id uuid pk, routine_id uuid references routines on delete cascade, position int, title text, body text not null default '', button_label text null, offset_days int null, unique(routine_id, position) deferrable initially deferred)`.
- `deliveries` 확장: `unit_key text null`, `item_ids uuid[] not null default '{}'`, `snoozed_from uuid null references deliveries on delete cascade`; status 체크를 `('pending','sent','expired','failed','cancelled')`로 바꾼다; 인덱스 `deliveries (routine_id, unit_key)`.

- [ ] **Step 1: 실패하는 테스트** — `catalog.test.ts`: `GET /v1/categories`가 20개를 position 순으로 주고 첫 항목이 `{ id: 'travel', name: '여행', emoji: '✈️' }`, 마지막이 `{ id: 'etc', name: '기타', emoji: '📦' }`. `seed.test.ts`: `seedOfficial`을 두 번 돌려도 템플릿이 2개, 항목 수가 같고(slug 기준 upsert, 항목은 교체), `is_official = true`, 작성자 null. `migrate.test.ts`: 004 적용 뒤 기존 `routines` 행의 `kind`가 `'test'`.
- [ ] **Step 2: 실패 확인** — `cd server && npx vitest run test/catalog.test.ts test/seed.test.ts test/migrate.test.ts` → FAIL.
- [ ] **Step 3: 구현** — 마이그레이션, 카테고리 라우트(인증 필요), `seed.ts`(`content/official`의 JSON을 읽어 slug로 upsert, 항목 전체 교체, 트랜잭션 하나). JSON 형식은 템플릿 열과 같은 camelCase 키 + `items: [{ title, body, buttonLabel?, offsetDays? }]`.
- [ ] **Step 4: 공식 루틴 두 개 작성** — `travel-abroad.json`: 해외여행 준비 체크리스트, 카테고리 travel, `date_label` `출국일`, 시안 ③·⑦의 8단계(항공권 예약 D-120, 숙소 예약 D-90, 휴가 신청 D-60, 여권 만료일 확인 D-45, 비자/입국 서류 확인 D-30, 여행자 보험 가입 D-14, 환전·eSIM D-3, 짐 싸기 D-1), 각 단계 본문 한 문장. `home-savings-10y.json`: 10년 내집마련 적금, 카테고리 money, 매월 1회 × 120회, `cycle_title` `이번 달 납입일이에요`, `cycle_body` `{{회차}}회차 납입할 차례예요`, 버튼 `납입했어요`. 설명 문구는 시안을 따른다.
- [ ] **Step 5: 배포 연결** — Dockerfile이 `content/`를 이미지에 넣고, api Deployment의 init container가 `migrate` 다음 `seed`를 실행한다(같은 이미지, 명령만 다름).
- [ ] **Step 6: 통과 확인** — `cd server && npx vitest run` 전체 PASS, `npm run typecheck` 통과.
- [ ] **Step 7: 커밋** — `feat(server): categories, templates schema and official seed`

### Task 2: 일정 계산

**Files:**
- Create: `server/src/routines/schedule.ts`
- Test: `server/test/schedule.test.ts`

**Interfaces:**
- Produces:
```ts
export type Unit = {
  unitKey: string            // date/list-each: `item:${position}`, list-bundle: `day:${n}`, cycle: `cycle:${n}` (n은 1부터)
  itemPositions: number[]    // 이 단위가 덮는 항목 위치
  title: string
  body: string
  buttonLabel: string
  sendAt: Date               // UTC
}
export type ScheduleInput = {
  kind: 'date' | 'cycle' | 'list'
  routineName: string
  buttonLabel: string        // 루틴 기본 문구
  timeZone: string           // IANA
  notifyMinutes: number      // 0..1439, 현지 시각
  baseDate?: string          // 'YYYY-MM-DD' (date)
  startDate?: string         // 'YYYY-MM-DD' (cycle, list)
  items: { position: number; title: string; body: string; buttonLabel: string | null; offsetDays: number | null }[]
  cycle?: { unit: 'day' | 'week' | 'month'; interval: number; count: number; title: string; body: string }
  list?: { perDay: number; sendMode: 'each' | 'bundle'; spacingMinutes: number }
}
export function planUnits(input: ScheduleInput): Unit[]                       // 전체 단위, sendAt 오름차순
export function splitByNow(units: Unit[], now: Date): { future: Unit[]; past: Unit[] }  // sendAt <= now 는 past
```

규칙: date는 `baseDate - offsetDays`일 현지 `notifyMinutes`. 단계 제목은 항목 제목, 알림 제목은 `${routineName} · D-${n}`(n=0이면 `D-day`), 본문은 항목 본문(비면 제목). cycle은 `startDate`에서 k번째(k=0..count-1) 날짜를 **시작일 기준으로 매번 새로 더해서** 계산(month는 `start.plus({ months: k*interval })`, luxon이 말일로 맞춤), 제목·본문의 `{{회차}}`를 k+1로 바꾼다. list each는 i번째 항목을 `startDate + floor(i/perDay)`일, `notifyMinutes + (i % perDay) * spacingMinutes`에; bundle은 하루 한 단위, 제목 `${routineName} · 오늘 ${개수}개`, 본문은 그날 항목 제목을 `, `로 잇는다. 단계별 `buttonLabel`이 있으면 그것, 없으면 루틴 기본 문구.

- [ ] **Step 1: 실패하는 테스트** (값은 그대로 쓴다)
  - `date: Asia/Seoul, baseDate 2027-03-10, 09:00, D-45 → 2027-01-24T00:00:00.000Z, 제목 "해외여행 · D-45"`
  - `date: D-0 → 제목 끝이 "D-day"`
  - `cycle month, start 2027-01-31, count 3, 09:00 Seoul → 2027-01-31, 2027-02-28, 2027-03-31 (현지)`; `start 2028-01-31 → 2028-02-29`
  - `cycle body "{{회차}}회차 납입할 차례예요" → 2번째 단위 body "2회차 납입할 차례예요"`
  - `list each perDay 3 spacing 30, 7개, start 2027-01-01 08:00 Seoul → 첫날 08:00, 08:30, 09:00; 셋째 날 08:00 한 개; unitKey item:0..6`
  - `list bundle perDay 3, 7개 → 단위 3개, unitKey day:1..3, 마지막 단위 itemPositions [6]`
  - `timeZone America/New_York, date baseDate 2027-03-15 09:00 D-1 → 2027-03-14T13:00:00.000Z (서머타임 시작 다음 날)`
  - `splitByNow: sendAt == now 는 past`
- [ ] **Step 2: 실패 확인** — `npx vitest run test/schedule.test.ts` → FAIL
- [ ] **Step 3: 구현** (luxon `DateTime.fromISO(date, { zone })`)
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** — `feat(server): routine schedule planning`

### Task 3: 템플릿 목록·상세

**Files:**
- Modify: `server/src/routes/catalog.ts`
- Test: `server/test/catalog.test.ts`

**Interfaces:**
- Produces:
  - `GET /v1/templates?category=&q=&sort=popular|latest&cursor=&limit=` → `{ templates: TemplateSummary[], nextCursor: string | null }`. `TemplateSummary = { id, name, emoji, kind, categoryId, summary, downloads, isOfficial, authorNickname: string | null }`. `summary`: date `"${단계 수}단계 · ${dateLabel} 기준"`, cycle `"${count}회 · ${매일|매주|매월|N일마다|N주마다|N개월마다} 반복"`, list `"${ceil(items/perDay)}일 · 매일 ${perDay}개"`.
  - `GET /v1/templates/:id` → 요약 필드 + `description, dateLabel, buttonLabel, items: [{ position, title, offsetDays }], cycle: {unit, interval, count} | null, list: { perDay, sendMode, itemCount } | null`. list 항목은 앞 5개만.
- 숨긴 템플릿(`hidden_at`)은 목록·상세에서 404/제외. 기본 정렬 popular(downloads desc, created_at desc). `q`는 이름·설명 `ilike`. 페이지 기본 20, 최대 50, cursor는 불투명 문자열(오프셋 기반이어도 된다).

- [ ] **Step 1: 실패하는 테스트** — 시드 2개 기준: 카테고리 travel 필터 시 1개, summary `"8단계 · 출국일 기준"`; 적금 summary `"120회 · 매월 반복"`; `q=적금` 1개; 숨긴 템플릿 제외·상세 404; limit 1이면 nextCursor가 있고 다음 페이지에 나머지.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과**
- [ ] **Step 5: 커밋** — `feat(server): template listing and detail`

### Task 4: 루틴 시작

**Files:**
- Create: `server/src/routines/store.ts`, `server/src/routes/routines.ts`
- Modify: `server/src/app.ts`
- Test: `server/test/routines-start.test.ts`

**Interfaces:**
- Consumes: `planUnits`, `splitByNow`.
- Produces:
  - `createRoutineFromTemplate(c: PoolClient, userId: string, templateId: string, opts: StartOptions, now: Date): Promise<string>` (routine id)
  - `rescheduleRoutine(c: PoolClient, routineId: string, now: Date): Promise<void>` — 내 루틴 행과 항목으로 `planUnits`를 돌려, 완료가 있거나 이미 `sent/expired/failed`인 단위 키는 건드리지 않고, 남은 `pending`(완료 없음, 미루기 행 아님)을 지우고, 그런 기록이 없는 **미래** 단위만 새 행으로 넣는다.
  - `POST /v1/templates/:id/start` body `{ baseDate?, startDate?, notifyTime: 'HH:mm', timeZone, perDay?, sendMode? }` → `201 { routineId }`. kind별 필수값이 없으면 400 `{ error: 'invalid_start' }`. `timeZone`은 luxon으로 유효성 확인. 템플릿 `downloads` +1.
- 사본: 템플릿 열과 항목을 내 루틴·`routine_items`로 복사. 발송 행: `title, body, button_label, send_at, next_attempt_at = send_at, unit_key, item_ids`(항목 위치 → 내 항목 id).

- [ ] **Step 1: 실패하는 테스트** — (a) 여행 템플릿, now `2027-02-18T00:00Z`, baseDate `2027-03-10`(D-20), 09:00 Seoul → 단계 8개 중 미래인 D-14, D-3, D-1 세 단위만 발송 행이 생기고(D-120~D-30 다섯 개는 행 없음), 템플릿 downloads 1; (b) 적금 start `2027-01-31` → 첫 행 `2027-01-31` 현지 09:00, 행 120개; (c) date 템플릿에 baseDate 없이 → 400 `invalid_start`; (d) `timeZone: 'Mars/Base'` → 400; (e) 다른 사용자에게는 루틴이 안 보인다(Task 5 상세 404로 확인하거나 DB로 확인).
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과**
- [ ] **Step 5: 커밋** — `feat(server): start a routine from a template`

### Task 5: 내 루틴 조회 — 홈, 상세, 히스토리, 오늘

**Files:**
- Modify: `server/src/routes/routines.ts`, `server/src/routines/store.ts`
- Test: `server/test/routines-read.test.ts`

**Interfaces:**
- Produces:
  - `GET /v1/routines` → `{ routines: RoutineSummary[] }`(status active, kind ≠ test, 다음 알림 시각 순). `RoutineSummary = { id, name, emoji, kind, status, dateLabel, baseDate, next: { title, sendAt } | null, ddays: number | null /* date: 오늘(루틴 시간대)부터 baseDate까지 일수 */, progress: { done, total }, streak: number | null /* list만 */ }`.
  - `GET /v1/routines/:id` → 요약 + `{ startDate, notifyTime: 'HH:mm', timeZone, buttonLabel, cycle, list, units: UnitView[] }`. `UnitView = { unitKey, title, body, buttonLabel, offsetDays: number | null, sendAt: string | null, state: 'done' | 'upcoming' | 'missed' | 'past', deliveryId: string | null, completedAt: string | null }`. 단위 목록은 `planUnits`로 만들고 발송 행·완료를 키로 붙인다: 완료 있음 → done(미루기 행 완료 포함), 대기 행 → upcoming, 보냈는데 완료 없음 → missed, 행 없음 → past. 완료 가능 deliveryId는 그 단위의 가장 최근 행.
  - `GET /v1/history` → `{ routines: [{ id, name, emoji, kind, status, endedAt, progress: { done, total }, rate /* 0..100 정수, total 0이면 null */ }] }` (finished, stopped, 그리고 완료가 1개 이상인 deleted; endedAt 내림차순).
  - `GET /v1/today?timeZone=` → `{ units: [{ routineId, routineName, emoji, unitKey, title, buttonLabel, sendAt, state, deliveryId }] }` (활성 루틴의 그 날짜 단위, 시각 순).
- streak: 루틴 시간대 기준으로 오늘(또는 어제)부터 거꾸로, 완료가 하루 1개 이상인 연속 일수.

- [ ] **Step 1: 실패하는 테스트** — Task 4 (a) 상황에서 상세 units 8개 중 past 5, upcoming 3, `ddays` 20; 완료 하나 넣으면 progress `{done:1,total:3}`; 남의 루틴 상세 404; 히스토리는 비어 있음; 끝난 루틴(status finished) 하나 넣으면 rate 계산(완료 2/3 → 67); list 루틴 streak(연속 3일 완료 → 3, 중간에 빈 날 → 끊김); `/v1/today`가 오늘 단위만.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과**
- [ ] **Step 5: 커밋** — `feat(server): routine summaries, detail, history and today`

### Task 6: 수정, 삭제, 다시 하기

**Files:**
- Modify: `server/src/routes/routines.ts`, `server/src/routines/store.ts`
- Test: `server/test/routines-edit.test.ts`

**Interfaces:**
- Produces:
  - `PATCH /v1/routines/:id` body(모두 선택) `{ name, emoji, baseDate, startDate, notifyTime, timeZone, buttonLabel, items: [{ id?, title, body?, offsetDays, buttonLabel? }] /* date만, 배열 순서가 새 순서 */, cycle: { unit, interval, count, title, body } /* cycle만 */, list: { perDay, sendMode } /* list만 */ }` → 200 상세(Task 5 형식). 항목·일정·시간·문구가 바뀌면 `rescheduleRoutine`. kind에 맞지 않는 필드는 400 `invalid_edit`. 활성 루틴만.
  - `DELETE /v1/routines/:id` → 204. `status='deleted', deleted_at=now`, 남은 pending 행을 `cancelled`로. 완료 기록은 남긴다.
  - `POST /v1/routines/:id/restart` body = 시작 body → `201 { routineId }`. 템플릿이 아니라 **이 루틴의 현재 내용**을 복사해 새 루틴을 만든다(템플릿이 숨겨지거나 지워져도 가능).
- 항목을 지우면 그 항목의 대기 행은 지운다(완료·보낸 기록은 `item_ids` 참조가 끊겨도 남는다; `routine_items` 삭제가 발송 행을 지우지 않게 한다).

- [ ] **Step 1: 실패하는 테스트** — (a) 완료 1개·보낸 1개·대기 2개인 date 루틴에서 `notifyTime` 08:00으로 수정 → 완료·보낸 단위 행은 그대로, 대기 2개는 08:00 새 시각, 행 총수 같음(중복 없음); (b) baseDate를 뒤로 밀어 지난 단계가 미래가 되면 그 단위 행이 새로 생긴다; (c) 항목 하나 삭제 → 그 단위 대기 행 없음, 상세 units에서 빠짐; (d) DELETE → 대기 행 전부 cancelled, `GET /v1/routines`에서 빠지고 완료가 있으면 히스토리에 나온다; (e) restart → 새 루틴, 원래 루틴은 그대로; (f) cycle 루틴에 `items` 보내면 400.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과**
- [ ] **Step 5: 커밋** — `feat(server): edit, delete and restart routines`

### Task 7: 워커 — 완료된 단위 건너뛰기, 미루기, 끝난 루틴 정리

**Files:**
- Create: `server/src/routines/finish.ts`
- Modify: `server/src/push/worker.ts`, `server/src/push/payload.ts`, `server/src/routes/routines.ts`(미루기 라우트), `server/src/routes/me.ts`(button-labels에 활성 루틴 문구 포함)
- Test: `server/test/worker-routines.test.ts`, `server/test/payload.test.ts`, 기존 워커 테스트

**Interfaces:**
- Produces:
  - 워커 선택 쿼리에 `and not exists (select 1 from completions c where c.delivery_id = deliveries.id)`와 루틴 `status = 'active'` 조건 추가. 완료된 대기 행은 `cancelled`로 바꾸고 건너뛴다.
  - payload에 `unitKey`, `routineName`를 추가(기존 `deliveryId`, `routineId` 유지).
  - `POST /v1/deliveries/:id/snooze` → `201 { deliveryId }`. 같은 `unit_key`·문구로 `snoozed_from = :id`, `send_at`은 원래 행의 현지 시각 기준 **다음 날 같은 시각**(루틴 시간대, luxon `plus({ days: 1 })`). 이미 완료된 단위면 409 `already_completed`. 같은 행을 두 번 미루면 두 번째는 첫 번째로 만든 행을 돌려준다(200).
  - `finishRoutines(pool, now): Promise<number>` — 활성 루틴 중 (a) 모든 단위가 완료됐거나 (b) 대기 행이 없고 마지막 단위 `send_at` + 24시간이 지난 것을 `finished`로. 워커가 매 주기 호출.
- `GET /v1/me/button-labels`는 기존 규칙에 더해 활성 루틴의 기본·단계 문구를 포함한다(앱이 카테고리를 미리 등록하도록).

- [ ] **Step 1: 실패하는 테스트** — 미리 완료한 대기 행은 발송되지 않고 `cancelled`; 삭제된 루틴의 대기 행은 발송되지 않음; 미루기 행은 다음 날 같은 현지 시각(Asia/Seoul과 America/New_York 서머타임 경계 1건씩); 완료 후 미루기 409; 두 번 미루기 → 같은 id; 워커 2개 동시 실행 중복 없음(기존 테스트 유지); `finishRoutines` (a)(b) 각각; payload에 `unitKey`, `routineName`.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과** (전체 스위트)
- [ ] **Step 5: 커밋** — `feat(server): skip completed units, snooze and finish routines`

### Task 8: NextickKit — 모델, API, 오프라인 완료 큐, 표시 계산

**Files:**
- Create: `ios/NextickKit/Sources/NextickKit/RoutineModels.swift`, `CompletionQueue.swift`, `RoutineFormat.swift`
- Modify: `ios/NextickKit/Sources/NextickKit/APIClient.swift`
- Test: `ios/NextickKit/Tests/NextickKitTests/RoutineAPITests.swift`, `CompletionQueueTests.swift`, `RoutineFormatTests.swift`

**Interfaces:**
- Consumes: Task 3~7 JSON 형식.
- Produces:
  - 모델: `Category`, `TemplateSummary`, `TemplateDetail`, `StartRequest`, `RoutineSummary`, `RoutineDetail`, `UnitView`(state enum `done/upcoming/missed/past`), `HistoryItem`, `TodayUnit`, `RoutineEdit`.
  - `APIClient`: `categories()`, `templates(category:query:sort:cursor:)`, `template(id:)`, `start(templateId:_:) -> String`, `routines()`, `routine(id:)`, `editRoutine(id:_:) -> RoutineDetail`, `deleteRoutine(id:)`, `restart(routineId:_:) -> String`, `history()`, `today(timeZone:)`, `snooze(deliveryId:) -> String`. 기존 `complete(deliveryId:source:at:)` 유지.
  - `actor CompletionQueue { init(fileURL: URL, send: @Sendable (PendingCompletion) async throws -> Void); func enqueue(_: PendingCompletion) async; func flush() async -> Int /* 보낸 수 */; var pending: [PendingCompletion] }`. `PendingCompletion = { deliveryId, source, completedAt }`. enqueue는 같은 deliveryId를 중복 저장하지 않고 즉시 파일에 쓴다. flush는 순서대로 보내고, 네트워크 오류면 멈추고 남기며, 서버가 4xx(404 포함)로 거절한 항목은 버린다. 파일이 깨졌으면 빈 큐로 시작한다.
  - `RoutineFormat`: `dday(_ days: Int) -> String`(`D-45`, `D-day`, `D+3`), `progressText(done:total:)`(`3 / 8 완료`), `cycleProgress(done:total:)`(`14 / 120회`), `streakText(_:)`(`🔥 12일 연속`), `timeText(minutes:)`(`오전 9:00`).
- [ ] **Step 1: 실패하는 테스트** — 큐: 오프라인 상태에서 enqueue 2건 → 새 인스턴스(같은 파일)에서 pending 2건; 같은 id 두 번 enqueue → 1건; flush 중 첫 건 네트워크 오류 → 0 보냄, 2건 남음; 서버 404 → 버리고 다음 진행; 깨진 파일 → 빈 큐. 포맷: 위 예시 문자열 그대로. API: URLProtocol 목으로 `start`가 `POST /v1/templates/<id>/start`에 `notifyTime` `"09:00"`과 `timeZone`을 보낸다.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과** — `cd ios/NextickKit && swift test 2>&1 | grep -E "Executed|error:"`
- [ ] **Step 5: 커밋** — `feat(kit): routine models, API, offline completion queue`

### Task 9: 앱 뼈대 — 디자인, 탭, 홈, 알림 권한 안내

**Files:**
- Create: `ios/NextickApp/Design/Theme.swift`(색·카드·글꼴), `ios/NextickApp/Home/HomeView.swift`, `ios/NextickApp/Home/EmptyHomeView.swift`, `ios/NextickApp/Onboarding/NotificationPrimerView.swift`, `ios/NextickApp/Store/RoutineStore.swift`(@Observable, 홈·히스토리·허브 데이터와 마지막 성공 값 캐시)
- Modify: `ios/NextickApp/RootView.swift`, `ios/NextickApp/SessionStore.swift`(알림 권한 요청을 안내 화면 뒤로 옮김, 완료를 `CompletionQueue`로), `ios/NextickApp/Localizable.xcstrings`

화면: 탭 4개 `내 루틴`, `루틴 허브`, `히스토리`, `내 정보`(시안 아이콘). ② 홈 카드는 루틴별 색, 이모지·이름, 다음 단계 또는 진행(`14 / 120개월` 형식은 cycle의 `cycleProgress`), 오른쪽 큰 숫자(date: D-day, cycle: 다음 날짜 `11/25`, list: streak). `+`는 허브 탭으로. ㉔ 빈 홈은 공식 템플릿을 추천 카드로(허브 popular 상위 3개). ㉓은 로그인 후 첫 진입에 한 번, `알림 켜기`가 시스템 권한 창을 띄우고 `나중에 할게요`는 닫는다. ㊷: 목록을 못 불러오면 마지막 값과 상단 띠 `오프라인 · 체크는 연결되면 저장돼요`; 캐시도 없으면 `다시 시도` 화면. 앱이 활성화될 때마다 완료 큐를 flush하고 목록을 새로 받는다. Debug의 `검증` 탭은 유지한다.

- [ ] **Step 1: 구현** — 시안 ②·㉓·㉔·㊷.
- [ ] **Step 2: 빌드** — `cd ios && xcodegen generate && xcodebuild -project Nextick.xcodeproj -scheme NextickApp -destination 'generic/platform=iOS Simulator' build 2>&1 | grep -E "error:|\*\* BUILD"` → `** BUILD SUCCEEDED **`; 시뮬레이터 스크린샷(빈 홈)을 보고서에 첨부.
- [ ] **Step 3: 커밋** — `feat(ios): tabs, home and notification primer`

### Task 10: 허브와 시작

**Files:**
- Create: `ios/NextickApp/Hub/HubView.swift`, `CategoryListView.swift`, `TemplateDetailView.swift`, `StartRoutineSheet.swift`
- Modify: `ios/NextickApp/Localizable.xcstrings`

화면: ⑥ 상단 검색(`여행, 적금, 이사, 영어…`), 정렬 `인기`/`최신`, 카테고리 칩 4개 + `전체 카테고리 ›`(㊸), 목록 카드(`summary · ⬇ downloads`, `by 닉네임` 또는 `by Nextick 공식`). `✎ 만들기`는 이 단계에 넣지 않는다. ⑦ 상세는 설명, 단계 앞 4개 + `+ N단계 더보기`, 하단 `내 루틴에 추가` 영역: date는 `dateLabel`(예: 출국일)과 알림 시간, cycle·list는 `시작일`과 알림 시간(list는 하루 개수·보내는 방식도), `루틴 시작하기` → 시작 API → 홈 탭으로 이동하고 새 루틴 상세를 연다. 기본값: 알림 시간 오전 9:00, 시작일 오늘, 기준 날짜는 비워 두고 고르게 한다. 시간대는 `TimeZone.current.identifier`. 시작 직후 카테고리 등록을 위해 `button-labels`를 다시 받는다.

- [ ] **Step 1: 구현** → **Step 2: 빌드**(Task 9와 같은 명령) + 허브·상세 스크린샷 → **Step 3: 커밋** `feat(ios): hub, template detail and start`

### Task 11: 루틴 상세, 수정, 삭제, 알림 탭

**Files:**
- Create: `ios/NextickApp/Routine/RoutineDetailView.swift`(kind별 ③·㉕·㉖, 중단 ㉗), `RoutineEditView.swift`(④), `DeleteRoutineSheet.swift`(⑤)
- Modify: `ios/NextickApp/AppDelegate.swift`(알림 탭 → 해당 루틴 상세, `unitKey` 위치로 스크롤), `ios/NextickApp/RootView.swift`

화면: ③ 단계 목록에 체크 원, D-n, 오늘 단계 강조(`오늘 · 오전 9시 알림`), 지난 단계는 흐리게 `지난 단계`, missed는 `못 함`. 체크는 deliveryId가 있는 단위만 가능(큐 경유, 즉시 UI 반영). ㉕ 목록형은 오늘 항목과 시각, `🔥 n일 연속`, `120 / 300개`. ㉖ 주기형은 `다음 납입`과 `지난 기록`(지난 회차도 체크 가능). ㉗ status stopped면 경고 카드와 `내 루틴에서 지우기`. `•••` 메뉴: 수정, 삭제(허브 공유는 4단계). ④ 수정은 이름, 기준 날짜/시작일, 알림 시간, 버튼 문구, date는 단계 추가·삭제·순서 변경·D-n, cycle은 주기·횟수·문구, list는 하루 개수·보내는 방식. ⑤ `남은 알림 N개가 모두 취소돼요.` / `완료한 기록은 히스토리에 남아요.` 알림 본문 탭(버튼이 아닌 탭)은 앱을 열고 그 루틴 상세로 간다(㉑의 값 카드는 6단계).

- [ ] **Step 1: 구현** → **Step 2: 빌드** + 상세·수정 스크린샷 → **Step 3: 커밋** `feat(ios): routine detail, edit and delete`

### Task 12: 히스토리

**Files:**
- Create: `ios/NextickApp/History/HistoryView.swift`, `HistoryDetailView.swift`

화면: ⑨ 상단 `끝낸 루틴 N`, `평균 달성률 N%`, 연도별 묶음, 카드(`YYYY.MM.DD 종료 · done/total 완료`, 100%면 🏆, 아니면 `N%`). ㉝ 상세: 기간, 완료 단위 목록(당시 값은 6단계), `다시 하기` → 시작 시트(Task 10 재사용) → restart API.

- [ ] **Step 1: 구현** → **Step 2: 빌드** + 스크린샷 → **Step 3: 커밋** `feat(ios): history and restart`

### Task 13: 알림 버튼과 Watch 오늘 할 일

**Files:**
- Modify: `ios/NextickKit/Sources/NextickKit/NotificationCategories.swift`(카테고리마다 완료 + `내일 다시` 두 버튼), `ios/NextickApp/AppDelegate.swift`(완료 → 큐 enqueue 후 flush, 미루기 → snooze API, 실패 시 한 번 재시도 후 무시), `ios/NextickWatch/ContentView.swift`, `ios/NextickWatch/WatchSessionStore.swift`, `ios/NextickWatch/WatchNotificationDelegate.swift`
- Test: `ios/NextickKit/Tests/NextickKitTests/CategoryIDTests.swift`(두 번째 액션 ID)

Watch ⑩: `오늘` 목록(`GET /v1/today`), 행마다 체크 원·제목·오른쪽 D-n 또는 🔥n, 탭하면 완료(Watch 자체 `CompletionQueue`, `source: watch`), 길게 눌러 `내일 다시`. 미러링 알림의 버튼은 지금처럼 iPhone이 처리한다. 토큰 만료 처리는 기존 Watch 경로(아이폰에 새 토큰 요청)를 쓴다.

- [ ] **Step 1: 실패하는 테스트**(액션 ID) → **Step 2: 구현** → **Step 3: 빌드** — NextickApp, NextickWatch 둘 다 `** BUILD SUCCEEDED **`, `swift test` 통과 → **Step 4: 커밋** `feat(ios): snooze action and watch today list`

### Task 14: 배포와 실기기 확인 문서

**Files:**
- Create: `docs/runbooks/routines-device-check.md`
- Modify: `docs/runbooks/deploy-k8s.md`(seed 단계), `docs/runbooks/login-device-check.md`(5번 항목을 이 문서로 연결)

- [ ] **Step 1: 런북 작성** — 준비(`deploy/deploy.sh --set auth.googleClientId=… --set-string auth.kakaoAppId=…`, TestFlight 업로드 명령: 빌드 번호 올리기 → archive → export upload, `build/ExportOptions.plist` 형식), DB 확인 쿼리, 확인 표:
  | # | 확인 | 기대 결과 |
  |---|---|---|
  | 1 | 빈 홈 → 추천 카드 → 해외여행 시작(출국일 20일 뒤) | 홈 카드 D-20, 상세에 지난 단계 5개, 알림 예정 3개 |
  | 2 | 적금 시작(오늘, 알림 시간 2분 뒤) | 2분 뒤 `이번 달 납입일이에요` 알림, 버튼 `납입했어요`, `내일 다시` |
  | 3 | 알림 버튼 완료(비행기 모드에서) → 모드 해제 후 앱 실행 | 완료 1건, 상세 체크 |
  | 4 | 알림에서 `내일 다시` | 다음 날 같은 시각 대기 행 1개 |
  | 5 | 알림 시간 수정 | 대기 행 새 시각, 완료 단위 그대로 |
  | 6 | 루틴 삭제 | 남은 알림 없음, 히스토리에 기록 |
  | 7 | Watch 앱 오늘 목록에서 완료 | `source=watch` 완료 1건 |
  | 8 | 1시간 이상 둔 뒤 알림 버튼 완료(로그인 런북 5번) | 완료 1건 |
- [ ] **Step 2: 커밋** — `docs: routines device check runbook`

---

## 실행 후 사용자에게 넘길 것

- 배포: `deploy/deploy.sh --set auth.googleClientId=589091826843-ovt2uodbibs297u01ao4l2dh4sojebnl.apps.googleusercontent.com --set-string auth.kakaoAppId=1702297` (seed는 init container가 자동 실행).
- TestFlight 새 빌드 업로드와 런북 확인.
- 공식 루틴 두 개의 문구 검수(`content/official/`).
