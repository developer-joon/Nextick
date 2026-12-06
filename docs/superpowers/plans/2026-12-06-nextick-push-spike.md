# Nextick 1단계: 서버 푸시 검증 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 서버가 예약한 푸시가 실제 iPhone과 Apple Watch에 루틴별 버튼 문구로 도착하고, 어느 기기에서 누른 완료든 서버에 한 번만 기록되는지 확인한다.

**Architecture:** TypeScript(Fastify) API 서버와 푸시 워커를 한 이미지로 만들고 `ROLE`로 나눈다. 발송 예정 행은 PostgreSQL에 두고 워커가 `FOR UPDATE SKIP LOCKED`로 가져가 APNs HTTP/2로 보낸다. iOS는 XcodeGen 프로젝트(iPhone 앱 + Watch 앱)와 공용 Swift 패키지 `NextickKit`으로 만들고, 버튼 문구는 앱이 서버에서 받은 목록으로 알림 카테고리를 등록하는 방식으로 검증한다.

**Tech Stack:** Node.js 24, TypeScript, Fastify, `pg`, `jose`, Vitest, PostgreSQL 17(테스트는 Docker), Swift 6, SwiftUI, XcodeGen, UserNotifications, WatchConnectivity.

**Spec:** `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md` (특히 7장 "구현 순서의 시작", "푸시 발송", "구현 시 주의")

## 이 계획의 범위

설계 문서는 서버, iOS, Watch, 커뮤니티, 데이터 연결, 광고, 개인정보 기능을 모두 담고 있다. 하나의 계획으로는 너무 크므로 여러 계획으로 나눈다. 이 문서는 설계 7장이 "가장 위험한 부분을 먼저 검증한다"고 정한 1단계만 다룬다.

| 순서 | 계획 | 내용 |
|---|---|---|
| **1** | **이 문서** | 서버 기반, 푸시 워커, 완료 기록, iPhone·Watch 검증 앱 |
| 2 | 로그인과 계정 | Apple·카카오·네이버·Google, 약관 동의, 16세 확인, 토큰, 탈퇴 |
| 3 | 루틴과 일정 계산 | 3가지 일정 종류, 시간대, 수정, 오프라인 완료 큐, 홈·상세 화면 |
| 4 | 허브와 커뮤니티 | 공개, 사본, 댓글, 팔로우, 신고·차단, 금칙어, 운영 API, 이의 제기 |
| 5 | 공식 데이터와 워크플로우 | 환율·날씨 커넥터, 값 뽑기, 조건부 알림 |
| 6 | 광고와 동의 | AdMob 네이티브, ATT(㊻), UMP |
| 7 | 개인정보 운영 | 내 데이터 받기, 백업 30일, 신고 기록 6개월 삭제 작업 |
| 8 | 초기 콘텐츠와 출시 준비 | 공식 루틴 3개, 작성 가이드, App Store 제출 자료 |

1단계의 개발용 엔드포인트(`/v1/dev/*`)는 2단계에서 실제 로그인으로 바꾸고 지운다.

## Global Constraints

- 서버: TypeScript(Node.js)로 직접 만든다. Firebase, Supabase 같은 관리형 백엔드를 쓰지 않는다.
- 푸시: 서버에서 APNs로 보낸다. 기기 로컬 알림 예약을 쓰지 않는다.
- DB는 PostgreSQL이고 `DATABASE_URL`로 받는다.
- 비밀값은 전부 환경변수로 받고 `server/.env.example`에 목록을 둔다. APNs 키 파일(.p8)은 저장소에 넣지 않는다.
- `/healthz`, `/readyz`를 제공한다. 로그는 표준출력으로 내보낸다. SIGTERM을 받으면 처리 중인 작업을 끝내고 종료한다.
- 마이그레이션은 별도 명령(`npm run migrate`)으로 실행한다.
- 같은 이미지를 환경변수 `ROLE=api|worker`로 API 또는 워커로 실행한다.
- 워커 여러 개가 같은 행을 보내지 않는다(`FOR UPDATE SKIP LOCKED`). 재시도 시 중복 표시는 `apns-collapse-id`로 막는다.
- APNs가 토큰 무효를 알리면 해당 기기 토큰을 삭제한다. 일시 오류는 제한된 횟수(최대 5회)만 재시도한다.
- 예정 시각에서 6시간 넘게 지난 알림은 보내지 않는다.
- 사용자 한 명의 모든 기기로 보낸다. Watch는 iPhone 알림 미러링이 기본이다.
- 서버 로그에 IP와 토큰 원문을 남기지 않는다.
- 같은 완료를 두 번 보내도 결과는 같다.
- 앱 언어는 한국어만. 화면 문구는 String Catalog(`Localizable.xcstrings`)로 관리한다.
- iOS 최소 버전 18.0, watchOS 최소 버전 11.0 (설계 13장이 구현자에게 맡긴 결정).
- 번들 ID `ai.breadlab.nextick`, Watch 앱 `ai.breadlab.nextick.watchkitapp`, 개발 팀 `47F23TM75F` (꼬리노트와 같은 계정으로 가정. 다르면 Task 8에서 바꾼다).
- 버튼 카테고리 ID 규칙: `"nt." + sha256(NFC(trim(label)))의 16진수 앞 12자`. 서버와 iOS가 같은 fixture(`server/test/fixtures/category-ids.json`)로 검증한다.

## Review Focus

1. 휴대폰 알림 버튼과 Watch 버튼을 둘 다 누르거나 네트워크 재시도로 완료가 두 번 오는 경우 → 완료는 하나만 기록되고 두 요청 모두 200을 받는다. (Task 6)
2. 워커가 몇 시간 멈췄다가 살아나는 경우 → 6시간 안의 알림은 한 번씩 보내고, 그보다 오래된 알림은 `expired`로 남기고 보내지 않는다. (Task 5)
3. 이모지, 앞뒤 공백, 한글 조합형처럼 표기가 다른 버튼 문구 → 서버와 iOS가 같은 카테고리 ID를 만들어 버튼이 사라지지 않는다. (Task 3, Task 8)
4. 긴 한글 제목·본문 → APNs 크기 제한(4096바이트)을 넘지 않게 UTF-8 글자 경계에서 자르고 발송은 성공한다. (Task 4)
5. 개발 빌드(sandbox) 토큰과 배포 빌드(production) 토큰이 섞인 경우 → 기기마다 등록한 환경의 APNs 호스트로 보내고, 잘못된 환경 때문에 정상 토큰을 지우지 않는다. (Task 4, Task 5)

---

## 파일 구조

```text
server/
  package.json, tsconfig.json, vitest.config.ts
  .env.example, Dockerfile, .dockerignore, docker-compose.test.yml
  migrations/001_init.sql            스키마
  src/config.ts                      환경변수 → Config
  src/db.ts                          Pool 생성, withTx
  src/migrate.ts                     마이그레이션 실행기 + CLI
  src/auth.ts                        개발용 액세스 토큰 발급·검증, requireUser
  src/app.ts                         buildApp(): 라우트 등록
  src/routes/health.ts               /healthz, /readyz
  src/routes/dev.ts                  /v1/dev/session, /v1/dev/test-routines
  src/routes/devices.ts              /v1/devices
  src/routes/me.ts                   /v1/me/button-labels
  src/routes/completions.ts          /v1/completions
  src/push/category.ts               categoryIdFor()
  src/push/payload.ts                buildPayload(), truncateUtf8()
  src/push/apns.ts                   APNs HTTP/2 클라이언트
  src/push/worker.ts                 runOnce(), startWorker()
  src/main.ts                        ROLE 분기, SIGTERM
  test/helpers.ts                    testPool(), resetDb(), startFakeApns()
  test/fixtures/category-ids.json    서버·iOS 공용 fixture
ios/
  project.yml                        XcodeGen 정의
  NextickKit/                        공용 Swift 패키지 (앱·Watch가 함께 사용)
    Package.swift
    Sources/NextickKit/CategoryID.swift, APIClient.swift, Models.swift, NotificationCategories.swift
    Tests/NextickKitTests/CategoryIDTests.swift, APIClientTests.swift
  NextickApp/                        iPhone 앱
    NextickApp.swift, AppDelegate.swift, DevSettingsView.swift, SessionStore.swift, WatchBridge.swift
    Localizable.xcstrings, Info.plist, NextickApp.entitlements
  NextickWatch/                      Watch 앱
    NextickWatchApp.swift, WatchNotificationDelegate.swift, WatchSessionStore.swift, ContentView.swift
docs/
  runbooks/push-spike-device-check.md  실제 기기 확인 절차와 결과 기록
```

---

### Task 1: 서버 골격, 설정, 헬스 체크

**Files:**
- Create: `server/package.json`, `server/tsconfig.json`, `server/vitest.config.ts`, `server/.env.example`, `server/docker-compose.test.yml`
- Create: `server/src/config.ts`, `server/src/db.ts`, `server/src/app.ts`, `server/src/routes/health.ts`
- Test: `server/test/health.test.ts`, `server/test/helpers.ts`

**Interfaces:**
- Produces:
  - `type Config = { databaseUrl: string; port: number; role: 'api' | 'worker'; jwtSecret: string; devAuthEnabled: boolean; apns: { keyP8: string; keyId: string; teamId: string; topic: string; sandboxHost: string; productionHost: string } }`
  - `loadConfig(env: NodeJS.ProcessEnv): Config` — 필수 값이 없으면 변수 이름을 담은 `Error`를 던진다. 기본값: `PORT=8080`, `ROLE=api`, `DEV_AUTH_ENABLED=false`, `APNS_SANDBOX_HOST=https://api.sandbox.push.apple.com`, `APNS_PRODUCTION_HOST=https://api.push.apple.com`, `APNS_TOPIC=ai.breadlab.nextick`. `APNS_KEY_P8`는 .p8 파일 내용 전체.
  - `createPool(databaseUrl: string): pg.Pool`, `withTx<T>(pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T>`
  - `buildApp(deps: { config: Config; pool: pg.Pool }): FastifyInstance`
  - `test/helpers.ts`: `testPool(): pg.Pool`(`TEST_DATABASE_URL`, 기본 `postgres://nextick:nextick@localhost:54329/nextick_test`), `testConfig(overrides?): Config`

- [ ] **Step 1: 프로젝트 만들기**

`server/`에서 `npm init -y` 후 `npm i fastify pg jose`, `npm i -D typescript tsx vitest @types/node @types/pg`. `package.json` scripts: `build: tsc`, `start: node dist/main.js`, `migrate: node dist/migrate.js`, `test: vitest run`, `dev: tsx watch src/main.ts`. `"type": "module"`, tsconfig는 `strict: true`, `module/moduleResolution: NodeNext`, `outDir: dist`.
`docker-compose.test.yml`: `postgres:17`, 포트 `54329:5432`, 사용자·비밀번호·DB `nextick/nextick/nextick_test`.
`.env.example`: `DATABASE_URL, PORT, ROLE, JWT_SECRET, DEV_AUTH_ENABLED, APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID, APNS_TOPIC, APNS_SANDBOX_HOST, APNS_PRODUCTION_HOST` 각각 한 줄 설명 주석과 함께.

- [ ] **Step 2: 실패하는 테스트 작성** (`server/test/health.test.ts`)

```ts
it('healthz는 DB와 무관하게 200', async () => {
  const app = buildApp({ config: testConfig(), pool: createPool('postgres://x:x@localhost:1/none') })
  expect((await app.inject('/healthz')).statusCode).toBe(200)
})
it('readyz는 DB에 연결되면 200', async () => {
  const app = buildApp({ config: testConfig(), pool: testPool() })
  expect((await app.inject('/readyz')).statusCode).toBe(200)
})
it('readyz는 DB에 연결할 수 없으면 503', async () => {
  const app = buildApp({ config: testConfig(), pool: createPool('postgres://x:x@localhost:1/none') })
  expect((await app.inject('/readyz')).statusCode).toBe(503)
})
it('loadConfig는 빠진 필수 값을 알려준다', () => {
  expect(() => loadConfig({})).toThrow(/DATABASE_URL/)
})
```

- [ ] **Step 3: 실패 확인**

Run: `docker compose -f server/docker-compose.test.yml up -d && cd server && npm test -- health`
Expected: FAIL (`buildApp` 없음). Docker가 꺼져 있으면 Rancher Desktop을 켠다.

- [ ] **Step 4: 구현**

`/readyz`는 `select 1`을 1초 타임아웃으로 실행한다. Fastify 로거는 요청 로그에서 `req.ip`, `authorization` 헤더를 빼도록 serializer를 둔다.

- [ ] **Step 5: 통과 확인**

Run: `cd server && npm test -- health`
Expected: PASS 4개

- [ ] **Step 6: 커밋**

```bash
git add server && git commit -m "feat(server): scaffold Fastify server with health checks"
```

---

### Task 2: 스키마와 마이그레이션 실행기

**Files:**
- Create: `server/migrations/001_init.sql`, `server/src/migrate.ts`
- Modify: `server/test/helpers.ts` (`resetDb` 추가)
- Test: `server/test/migrate.test.ts`

**Interfaces:**
- Produces:
  - `runMigrations(pool: pg.Pool, dir: string): Promise<string[]>` — 새로 적용한 파일 이름 목록. `schema_migrations(name text primary key, applied_at timestamptz)`로 기록하고, 파일마다 트랜잭션 하나로 실행한다.
  - `resetDb(pool): Promise<void>` — 모든 테이블을 지우고 마이그레이션을 다시 적용한다.
  - 테이블(아래 SQL이 기준):

```sql
create table users (id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now());
create table devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  apns_token text not null unique,
  environment text not null check (environment in ('sandbox','production')),
  updated_at timestamptz not null default now());
create table routines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  button_label text not null default '완료',
  created_at timestamptz not null default now());
create table deliveries (
  id uuid primary key default gen_random_uuid(),
  routine_id uuid not null references routines(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  title text not null, body text not null, button_label text not null,
  send_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','sent','expired','failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null,
  sent_at timestamptz, last_error text);
create index deliveries_due on deliveries (next_attempt_at) where status = 'pending';
create table completions (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null unique references deliveries(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  source text not null check (source in ('app','phone','watch')),
  completed_at timestamptz not null,
  created_at timestamptz not null default now());
```

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it('처음에는 001_init.sql을 적용하고 두 번째에는 아무것도 적용하지 않는다', async () => {
  const pool = testPool()
  await pool.query('drop schema public cascade; create schema public')
  expect(await runMigrations(pool, 'migrations')).toEqual(['001_init.sql'])
  expect(await runMigrations(pool, 'migrations')).toEqual([])
})
```

- [ ] **Step 2: 실패 확인** — Run: `npm test -- migrate` / Expected: FAIL (`runMigrations` 없음)
- [ ] **Step 3: 구현** — 파일은 이름순으로 적용한다. `migrate.ts`를 직접 실행하면(`import.meta.url`과 `process.argv[1]` 비교) `loadConfig(process.env)`의 DB에 적용하고 적용 목록을 출력한 뒤 종료한다.
- [ ] **Step 4: 통과 확인** — Run: `npm test -- migrate` / Expected: PASS
- [ ] **Step 5: 커밋** — `git commit -m "feat(server): add initial schema and migration runner"`

---

### Task 3: 개발 세션, 기기 등록, 테스트 루틴, 버튼 문구 목록

**Files:**
- Create: `server/src/auth.ts`, `server/src/push/category.ts`, `server/src/routes/dev.ts`, `server/src/routes/devices.ts`, `server/src/routes/me.ts`
- Create: `server/test/fixtures/category-ids.json`
- Modify: `server/src/app.ts` (라우트 등록)
- Test: `server/test/category.test.ts`, `server/test/dev-flow.test.ts`

**Interfaces:**
- Consumes: Task 1 `buildApp`, Task 2 테이블
- Produces:
  - `categoryIdFor(label: string): string` — `"nt." + sha256(label.trim().normalize('NFC'))` 16진수 앞 12자
  - `issueAccessToken(userId: string, secret: string): Promise<string>` (jose HS256, 만료 30일, `sub=userId`), `requireUser` preHandler → `request.userId: string`. 토큰이 없거나 틀리면 401.
  - `POST /v1/dev/session` → `201 { accessToken, userId }` (새 사용자). `config.devAuthEnabled`가 false면 라우트 자체를 등록하지 않아 404.
  - `POST /v1/devices` body `{ apnsToken: string, environment: 'sandbox' | 'production' }` → `204`. 같은 토큰이 있으면 user와 environment를 덮어쓴다(upsert).
  - `POST /v1/dev/test-routines` body `{ name: string, buttonLabel: string, steps: string[] (1~10개), firstSendAt: string(ISO), intervalSeconds: number (30~3600) }` → `201 { routineId, deliveryIds: string[] }`. 단계 i의 `send_at = firstSendAt + i*intervalSeconds`, `title = name`, `body = steps[i]`, `next_attempt_at = send_at`. devAuth가 꺼져 있으면 404.
  - `GET /v1/me/button-labels` → `200 { labels: [{ label: string, categoryId: string }] }` — 내 발송 행 중 `pending`이거나 최근 24시간 안에 `sent`된 행의 버튼 문구를 카테고리 ID 기준으로 중복 없이(공백만 다른 문구는 하나). 항상 `"완료"`를 맨 앞에 포함한다.

- [ ] **Step 1: fixture 작성** (`server/test/fixtures/category-ids.json`, 아래 값 그대로)

```json
[
  { "label": "완료", "categoryId": "nt.727333ab0740" },
  { "label": "외웠어요", "categoryId": "nt.544f59751e2d" },
  { "label": "환전했어요", "categoryId": "nt.6fa829d9fa75" },
  { "label": "  납입했어요  ", "categoryId": "nt.1fdc836d5b25" },
  { "label": "Done ✅", "categoryId": "nt.e18b511181e3" },
  { "label": "é", "categoryId": "nt.4a99557e4033" }
]
```

- [ ] **Step 2: 실패하는 테스트 작성**

```ts
// category.test.ts
it.each(fixture)('$label → $categoryId', ({ label, categoryId }) => {
  expect(categoryIdFor(label)).toBe(categoryId)
})

// dev-flow.test.ts (resetDb 후, devAuthEnabled: true)
it('세션 → 기기 등록 → 테스트 루틴 → 버튼 문구 목록', async () => {
  const { accessToken } = (await app.inject({ method: 'POST', url: '/v1/dev/session' })).json()
  const auth = { authorization: `Bearer ${accessToken}` }
  expect((await app.inject({ method: 'POST', url: '/v1/devices', headers: auth,
    payload: { apnsToken: 'a'.repeat(64), environment: 'sandbox' } })).statusCode).toBe(204)
  const r = await app.inject({ method: 'POST', url: '/v1/dev/test-routines', headers: auth,
    payload: { name: '영어 단어', buttonLabel: '외웠어요', steps: ['apple', 'banana'],
               firstSendAt: '2026-12-06T00:00:00Z', intervalSeconds: 60 } })
  expect(r.json().deliveryIds).toHaveLength(2)
  const labels = (await app.inject({ url: '/v1/me/button-labels', headers: auth })).json().labels
  expect(labels).toEqual(expect.arrayContaining([
    { label: '완료', categoryId: 'nt.727333ab0740' },
    { label: '외웠어요', categoryId: 'nt.544f59751e2d' }]))
})
it('같은 APNs 토큰을 다른 사용자가 등록하면 그 사용자로 옮겨진다', async () => { /* devices 행 1개, user_id = 두 번째 사용자 */ })
it('토큰 없이 /v1/devices는 401', async () => { /* statusCode 401 */ })
it('devAuthEnabled=false면 /v1/dev/session은 404', async () => { /* statusCode 404 */ })
it('steps가 11개면 400', async () => { /* statusCode 400 */ })
```

- [ ] **Step 3: 실패 확인** — Run: `npm test -- category dev-flow` / Expected: FAIL
- [ ] **Step 4: 구현** — 요청 검증은 Fastify JSON schema로 한다.
- [ ] **Step 5: 통과 확인** — Run: `npm test` / Expected: 전체 PASS
- [ ] **Step 6: 커밋** — `git commit -m "feat(server): add dev session, device registration and test routines"`

---

### Task 4: APNs 클라이언트와 알림 내용

**Files:**
- Create: `server/src/push/apns.ts`, `server/src/push/payload.ts`
- Modify: `server/test/helpers.ts` (`startFakeApns` 추가)
- Test: `server/test/apns.test.ts`, `server/test/payload.test.ts`

**Interfaces:**
- Consumes: Task 3 `categoryIdFor`
- Produces:
  - `type DeliveryRow = { id: string; routineId: string; title: string; body: string; buttonLabel: string; sendAt: Date }`
  - `buildPayload(d: DeliveryRow): object` → `{ aps: { alert: { title, body }, sound: 'default', category: categoryIdFor(d.buttonLabel), 'thread-id': d.routineId }, deliveryId: d.id, routineId: d.routineId }`. JSON 직렬화가 4096바이트를 넘으면 body를 먼저, 그래도 넘으면 title을 `truncateUtf8`로 줄이고 끝에 `…`를 붙인다.
  - `truncateUtf8(s: string, maxBytes: number): string` — 코드포인트 경계(서로게이트 쌍 포함)에서 자른다.
  - `type ApnsResult = { kind: 'ok' } | { kind: 'invalid-token'; reason: string } | { kind: 'retry'; reason: string } | { kind: 'fail'; reason: string }`
  - `createApnsClient(cfg: Config['apns']): { send(token: string, env: 'sandbox' | 'production', payload: object, opts: { collapseId: string; expiration: Date }): Promise<ApnsResult>; close(): Promise<void> }`
  - `startFakeApns(handler: (req: { path: string; headers: Record<string, string>; body: any }) => { status: number; reason?: string }): Promise<{ url: string; requests: any[]; close(): Promise<void> }>` — `http2.createServer`(평문 h2c). 테스트는 `sandboxHost`/`productionHost`를 이 url로 바꾼다.

APNs 요청 규칙(Apple "Sending notification requests to APNs" 문서 기준):
- `POST {host}/3/device/{token}`, 헤더 `authorization: bearer <JWT>`, `apns-topic: ai.breadlab.nextick`, `apns-push-type: alert`, `apns-priority: 10`, `apns-collapse-id: <delivery id>`, `apns-expiration: <unix 초>`
- JWT: ES256, 헤더 `kid=keyId`, 클레임 `iss=teamId`, `iat=now`. 만든 지 50분이 지나면 새로 만든다(Apple은 20~60분 사이 갱신을 요구).
- 결과 분류: 200 → `ok` / 410, 또는 400 + reason `BadDeviceToken`·`DeviceTokenNotForTopic` → `invalid-token` / 429, 500, 503 → `retry` / 그 밖 → `fail`. 연결 오류와 5초 타임아웃은 `retry`.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
// payload.test.ts
it('카테고리와 deliveryId를 넣는다', () => {
  const p: any = buildPayload({ id: 'd1', routineId: 'r1', title: '영어 단어', body: 'apple', buttonLabel: '외웠어요', sendAt: new Date() })
  expect(p.aps.category).toBe('nt.544f59751e2d'); expect(p.deliveryId).toBe('d1')
})
it('긴 한글 본문은 4096바이트 안으로 자르고 …로 끝낸다', () => {
  const p = buildPayload({ id: 'd', routineId: 'r', title: '제목', body: '가'.repeat(3000), buttonLabel: '완료', sendAt: new Date() }) as any
  expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(4096)
  expect(p.aps.alert.body.endsWith('…')).toBe(true)
})
it('truncateUtf8는 이모지를 반으로 자르지 않는다', () => {
  expect(truncateUtf8('ab😀', 5)).toBe('ab')
})

// apns.test.ts
it('헤더와 경로가 규칙대로다', async () => { /* requests[0].path === '/3/device/tok', headers['apns-collapse-id'] === 'd1', headers['apns-push-type'] === 'alert', authorization이 'bearer '로 시작 */ })
it.each([[410, 'Unregistered', 'invalid-token'], [400, 'BadDeviceToken', 'invalid-token'], [400, 'BadCollapseId', 'fail'], [429, 'TooManyRequests', 'retry'], [503, 'ServiceUnavailable', 'retry']])(
  '%i %s → %s', async (status, reason, kind) => { /* send 결과의 kind 확인 */ })
it('sandbox 기기는 sandboxHost로, production 기기는 productionHost로 보낸다', async () => { /* 가짜 서버 두 개, 각자 요청 1건 */ })
it('JWT를 50분 동안 재사용한다', async () => { /* vi.useFakeTimers, 두 번 보내면 authorization 같음, 51분 뒤에는 다름 */ })
```

테스트용 ES256 키는 `jose.generateKeyPair('ES256', { extractable: true })` → `exportPKCS8`로 만든다.

- [ ] **Step 2: 실패 확인** — Run: `npm test -- apns payload` / Expected: FAIL
- [ ] **Step 3: 구현** — `node:http2`의 `connect(host)` 세션을 호스트별로 하나씩 재사용한다.
- [ ] **Step 4: 통과 확인** — Run: `npm test -- apns payload` / Expected: PASS
- [ ] **Step 5: 커밋** — `git commit -m "feat(server): add APNs client and payload builder"`

---

### Task 5: 푸시 워커

**Files:**
- Create: `server/src/push/worker.ts`
- Test: `server/test/worker.test.ts`

**Interfaces:**
- Consumes: Task 2 테이블, Task 4 `createApnsClient`, `buildPayload`
- Produces:
  - `runOnce(deps: { pool: pg.Pool; apns: ReturnType<typeof createApnsClient> }, now: Date, batchSize = 100): Promise<{ sent: number; expired: number; retried: number; failed: number }>`
  - `startWorker(deps, intervalMs = 60_000): { stop(): Promise<void> }` — `stop()`은 진행 중인 `runOnce`가 끝날 때까지 기다린다.

동작:
1. 트랜잭션 안에서 `status='pending' and next_attempt_at <= now`인 행을 `order by next_attempt_at limit batchSize for update skip locked`로 가져온다.
2. `send_at < now - 6시간`이면 `expired`로 바꾸고 보내지 않는다.
3. 그 사용자의 모든 기기로 `send`한다. 하나라도 `ok`면 `sent`, `sent_at=now`. `invalid-token`을 받은 기기는 삭제한다.
4. 기기가 없거나 모든 기기가 `invalid-token`이면 `failed`, `last_error='no-device'`.
5. `ok`가 없고 `retry`가 있으면 `attempts+1`, `next_attempt_at = now + 30초 × 2^attempts`. `attempts`가 5가 되면 `failed`.
6. `apns-expiration`은 `send_at + 6시간`, `collapseId`는 delivery id.

- [ ] **Step 1: 실패하는 테스트 작성** (가짜 APNs 사용, `resetDb` 후 사용자·기기·발송 행을 SQL로 넣는다)

```ts
it('워커 두 개를 동시에 돌려도 50건을 한 번씩만 보낸다', async () => {
  // 발송 행 50개, 기기 1개
  await Promise.all([runOnce(deps, now, 10), runOnce(deps2, now, 10), runOnce(deps, now, 10), runOnce(deps2, now, 10), runOnce(deps, now, 10), runOnce(deps2, now, 10)])
  const ids = fake.requests.map(r => r.headers['apns-collapse-id'])
  expect(new Set(ids).size).toBe(50); expect(ids).toHaveLength(50)
})
it('예정보다 6시간 1분 지난 알림은 보내지 않고 expired', async () => { /* requests 0, status expired */ })
it('예정보다 5시간 59분 지난 알림은 보낸다', async () => { /* status sent */ })
it('Unregistered 응답이면 기기를 지우고 발송은 failed(no-device)', async () => {})
it('503이면 attempts=1, next_attempt_at=now+60초', async () => {})
it('503이 다섯 번이면 failed', async () => {})
it('기기 두 대 중 하나만 무효면 sent이고 무효 기기만 지운다', async () => {})
it('sandbox 기기가 BadDeviceToken을 받아도 production 기기는 지우지 않는다', async () => {})
it('stop()은 진행 중인 runOnce가 끝난 뒤 돌아온다', async () => {})
```

`deps2`는 같은 DB를 가리키는 별도 Pool이다.

- [ ] **Step 2: 실패 확인** — Run: `npm test -- worker` / Expected: FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — Run: `npm test -- worker` / Expected: PASS
- [ ] **Step 5: 커밋** — `git commit -m "feat(server): add push worker with skip-locked claiming"`

---

### Task 6: 완료 기록 API

**Files:**
- Create: `server/src/routes/completions.ts`
- Modify: `server/src/app.ts`
- Test: `server/test/completions.test.ts`

**Interfaces:**
- Consumes: Task 3 `requireUser`
- Produces: `POST /v1/completions` body `{ deliveryId: string(uuid), source: 'app' | 'phone' | 'watch', completedAt: string(ISO) }`
  - 처음이면 `201 { completionId, deliveryId, completedAt }`. 이미 있으면 `200`과 **처음 기록**을 돌려준다(`insert ... on conflict (delivery_id) do nothing` 후 조회).
  - 다른 사용자의 발송 행이거나 없는 id면 `404`.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it('같은 완료를 두 번 보내면 하나만 남고 두 번째는 첫 기록을 돌려준다', async () => {
  const a = await post({ deliveryId, source: 'phone', completedAt: '2026-12-06T01:00:00Z' })
  const b = await post({ deliveryId, source: 'watch', completedAt: '2026-12-06T01:00:05Z' })
  expect(a.statusCode).toBe(201); expect(b.statusCode).toBe(200)
  expect(b.json()).toEqual(a.json())
  expect((await pool.query('select count(*)::int c from completions')).rows[0].c).toBe(1)
})
it('동시에 10번 보내도 하나만 남는다', async () => {})
it('다른 사용자의 deliveryId면 404', async () => {})
it('source가 tablet이면 400', async () => {})
```

- [ ] **Step 2: 실패 확인** — Run: `npm test -- completions` / Expected: FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — Run: `npm test` / Expected: 전체 PASS
- [ ] **Step 5: 커밋** — `git commit -m "feat(server): record completions idempotently"`

---

### Task 7: 실행 진입점과 Docker 이미지

**Files:**
- Create: `server/src/main.ts`, `server/Dockerfile`, `server/.dockerignore`
- Test: `server/test/main.test.ts`

**Interfaces:**
- Consumes: `loadConfig`, `buildApp`, `startWorker`, `createApnsClient`
- Produces: `start(env: NodeJS.ProcessEnv): Promise<{ stop(): Promise<void> }>` — `ROLE=api`면 Fastify를 `0.0.0.0:PORT`로 띄우고, `ROLE=worker`면 `startWorker`. `main.ts`를 직접 실행하면 `start(process.env)` 후 SIGTERM·SIGINT에서 `stop()`을 부르고 종료 코드 0으로 끝난다.

- [ ] **Step 1: 실패하는 테스트 작성**

```ts
it('ROLE=api로 시작하면 /healthz가 200이고 stop 후 포트가 닫힌다', async () => {})
it('ROLE=worker로 시작하고 stop하면 진행 중인 runOnce를 기다린다', async () => {})
```

- [ ] **Step 2: 실패 확인 → 구현 → 통과 확인** — Run: `npm test -- main` / Expected: PASS
- [ ] **Step 3: Dockerfile 작성** — 2단계 빌드(`node:24-slim`에서 `npm ci && npm run build`, 실행 단계는 `npm ci --omit=dev` + `dist`, `migrations`). `USER node`, `CMD ["node", "dist/main.js"]`.
- [ ] **Step 4: 컨테이너 확인**

```bash
cd server && docker build -t nextick-server .
docker run --rm --network host -e DATABASE_URL=postgres://nextick:nextick@localhost:54329/nextick_test \
  -e JWT_SECRET=dev -e APNS_KEY_P8=x -e APNS_KEY_ID=x -e APNS_TEAM_ID=x nextick-server node dist/migrate.js
docker run -d --name nx --network host -e DATABASE_URL=... (위와 같음) nextick-server
curl -sf localhost:8080/readyz && docker stop nx   # stop이 10초 안에 끝나야 한다
```

Expected: 마이그레이션 출력, `/readyz` 200, `docker stop`이 SIGTERM으로 바로 종료된다.

- [ ] **Step 5: 커밋** — `git commit -m "feat(server): add entrypoint with roles and Dockerfile"`

---

### Task 8: iOS 프로젝트와 NextickKit

**Files:**
- Create: `ios/project.yml`, `ios/NextickKit/Package.swift`
- Create: `ios/NextickKit/Sources/NextickKit/CategoryID.swift`, `Models.swift`, `APIClient.swift`, `NotificationCategories.swift`
- Test: `ios/NextickKit/Tests/NextickKitTests/CategoryIDTests.swift`, `APIClientTests.swift`

**Interfaces:**
- Consumes: 서버 API(Task 3, 6), fixture `server/test/fixtures/category-ids.json`
- Produces (모두 `public`):
  - `enum CategoryID { static func make(for label: String) -> String }` — 서버와 같은 규칙. CryptoKit `SHA256`, `label.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping`.
  - `struct ButtonLabel: Codable, Hashable { let label: String; let categoryId: String }`
  - `enum CompletionSource: String, Codable { case app, phone, watch }`
  - `final class APIClient { init(baseURL: URL, accessToken: String?, session: URLSession = .shared); func createDevSession() async throws -> (accessToken: String, userId: String); func registerDevice(apnsToken: String, environment: String) async throws; func createTestRoutine(name: String, buttonLabel: String, steps: [String], firstSendAt: Date, intervalSeconds: Int) async throws -> [String]; func buttonLabels() async throws -> [ButtonLabel]; func complete(deliveryId: String, source: CompletionSource, at: Date) async throws }` — 2xx 외에는 `APIError.http(status: Int)`를 던진다.
  - `enum NotificationCategories { static let completeActionID = "complete"; static func make(_ labels: [ButtonLabel]) -> Set<UNNotificationCategory> }` — 카테고리마다 액션 하나(`identifier: "complete"`, `title: label`, `options: []`). 잠금 해제 없이 누를 수 있게 `.authenticationRequired`를 넣지 않는다.

- [ ] **Step 1: XcodeGen 준비** — `brew install xcodegen`. `project.yml`: iOS 앱 `NextickApp`(iOS 18.0, `ai.breadlab.nextick`, Push Notifications capability, `aps-environment: development`), watchOS 앱 `NextickWatch`(watchOS 11.0, `ai.breadlab.nextick.watchkitapp`, `WKCompanionAppBundleIdentifier=ai.breadlab.nextick`), 두 타깃 모두 로컬 패키지 `NextickKit` 의존. `DEVELOPMENT_TEAM: 47F23TM75F`, 자동 서명. `NextickApp`이 `NextickWatch`를 포함(embed)한다.
- [ ] **Step 2: 실패하는 테스트 작성**

```swift
// CategoryIDTests.swift — fixture 파일을 #filePath 기준 상대 경로(../../../../server/test/fixtures/category-ids.json)로 읽는다
func testMatchesServerFixture() throws {
  for item in try loadFixture() { XCTAssertEqual(CategoryID.make(for: item.label), item.categoryId, item.label) }
}
// APIClientTests.swift — URLProtocol 스텁
func testCompleteSendsBearerAndBody() async throws {
  // 요청: POST /v1/completions, Authorization "Bearer tok", body의 source == "watch"
}
func testNon2xxThrowsHTTPError() async throws { /* 404 → APIError.http(status: 404) */ }
func testCategoriesUseLabelAsActionTitle() {
  let c = NotificationCategories.make([ButtonLabel(label: "외웠어요", categoryId: "nt.544f59751e2d")])
  XCTAssertEqual(c.first?.identifier, "nt.544f59751e2d"); XCTAssertEqual(c.first?.actions.first?.title, "외웠어요")
}
```

- [ ] **Step 3: 실패 확인** — Run: `swift test --package-path ios/NextickKit` / Expected: FAIL
- [ ] **Step 4: 구현**
- [ ] **Step 5: 통과 확인** — Run: `swift test --package-path ios/NextickKit` / Expected: PASS. 그리고 `cd ios && xcodegen generate`가 `Nextick.xcodeproj`를 만든다. `.xcodeproj`는 `.gitignore`에 넣는다.
- [ ] **Step 6: 커밋** — `git commit -m "feat(ios): add XcodeGen project and NextickKit"`

---

### Task 9: iPhone 검증 앱

**Files:**
- Create: `ios/NextickApp/NextickApp.swift`, `AppDelegate.swift`, `SessionStore.swift`, `DevSettingsView.swift`, `WatchBridge.swift`, `Localizable.xcstrings`, `Info.plist`, `NextickApp.entitlements`

**Interfaces:**
- Consumes: Task 8 `APIClient`, `NotificationCategories`, `CompletionSource`
- Produces:
  - `SessionStore`(`@Observable`): `serverURL`(기본 `http://<Mac IP>:8080`을 화면에서 입력, UserDefaults 저장), `accessToken`(Keychain 저장), `apnsEnvironment`(`#if DEBUG` → `"sandbox"`, 아니면 `"production"`)
  - `WatchBridge`: `WCSession`으로 `applicationContext = ["serverURL": String, "accessToken": String, "labels": [[String: String]]]`를 보낸다. 세션 생성, 버튼 문구 동기화 때마다 갱신한다.

화면(`DevSettingsView`, 한국어 문구는 String Catalog):
1. 서버 주소 입력
2. "개발 세션 만들기" → `createDevSession`
3. "알림 허용" → `requestAuthorization([.alert, .sound])` 후 `registerForRemoteNotifications()`. 토큰을 받으면 `registerDevice`
4. 테스트 루틴: 버튼 문구 입력(기본 "외웠어요"), 단계 3개, 간격 60초, 첫 발송 = 지금 + 60초 → `createTestRoutine` 직후 `syncCategories()`
5. 마지막 완료 결과와 오류 표시

동작:
- `syncCategories()`: `buttonLabels()` → `UNUserNotificationCenter.current().setNotificationCategories(NotificationCategories.make(labels))` → `WatchBridge` 갱신. 앱 시작과 포그라운드 진입 때도 호출한다.
- `AppDelegate`는 `UNUserNotificationCenterDelegate`. `didReceive`에서 `actionIdentifier == "complete"`면 `userInfo["deliveryId"]`로 `complete(source: .phone)`를 호출하고, 끝난 뒤 `completionHandler()`를 부른다. 앱이 꺼져 있어도 동작해야 하므로 `application(_:didFinishLaunchingWithOptions:)`에서 delegate를 설정한다.
- ATS: 개발 중 로컬 HTTP 서버 접속을 위해 Debug 설정에만 `NSAllowsLocalNetworking = YES`.

- [ ] **Step 1: 구현**
- [ ] **Step 2: 빌드 확인** — Run: `cd ios && xcodegen generate && xcodebuild -project Nextick.xcodeproj -scheme NextickApp -destination 'generic/platform=iOS Simulator' build` / Expected: `** BUILD SUCCEEDED **`
- [ ] **Step 3: 시뮬레이터 확인** — 서버를 `DEV_AUTH_ENABLED=true`로 띄우고 앱에서 세션 만들기와 테스트 루틴 만들기 → DB에 발송 행 3개. 시뮬레이터는 APNs 토큰을 받지 못하므로 푸시 확인은 Task 11에서 실제 기기로 한다.
- [ ] **Step 4: 커밋** — `git commit -m "feat(ios): add iPhone push verification app"`

---

### Task 10: Watch 검증 앱

**Files:**
- Create: `ios/NextickWatch/NextickWatchApp.swift`, `WatchSessionStore.swift`, `WatchNotificationDelegate.swift`, `ContentView.swift`

**Interfaces:**
- Consumes: Task 8 `APIClient`, `NotificationCategories`, Task 9 `WatchBridge`의 applicationContext 키
- Produces:
  - `WatchSessionStore`: `WCSessionDelegate`. `didReceiveApplicationContext`에서 `serverURL`, `accessToken`, `labels`를 저장하고 `setNotificationCategories(NotificationCategories.make(labels))`를 호출한다.
  - `WatchNotificationDelegate`: `actionIdentifier == "complete"`면 `complete(source: .watch)`를 호출한다.
  - `ContentView`: 연결 상태(토큰 있음/없음), 등록된 버튼 문구 목록, 마지막 완료 결과

- [ ] **Step 1: 구현**
- [ ] **Step 2: 빌드 확인** — Run: `xcodebuild -project ios/Nextick.xcodeproj -scheme NextickWatch -destination 'generic/platform=watchOS Simulator' build` / Expected: `** BUILD SUCCEEDED **`. watchOS 플랫폼이 없다는 오류가 나면 `xcodebuild -downloadPlatform watchOS` 후 다시 실행한다.
- [ ] **Step 3: 커밋** — `git commit -m "feat(watch): add Watch completion verification app"`

---

### Task 11: 실제 기기 확인 (사용자)

**Files:**
- Create: `docs/runbooks/push-spike-device-check.md`

런북에 아래 절차와 결과 표를 쓴다. 실행과 결과 기록은 사용자가 한다(설계 11장: 실제 기기 확인은 사용자의 기기로).

준비:
1. Apple Developer에서 APNs 키(.p8) 확인. `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`를 로컬 `.env`에만 넣는다.
2. Mac에서 `docker compose -f server/docker-compose.test.yml up -d`, `npm run migrate`, API(`ROLE=api`)와 워커(`ROLE=worker`, 간격 60초)를 띄운다. `DEV_AUTH_ENABLED=true`.
3. iPhone과 Mac을 같은 Wi-Fi에 연결하고 Xcode로 iPhone에 설치한다(Watch 앱도 함께 설치된다).

| # | 확인 | 기대 결과 |
|---|---|---|
| 1 | 테스트 루틴(문구 "외웠어요") 생성 후 iPhone을 잠근다 | 약 1분 뒤 잠금화면에 알림, 길게 누르면 "외웠어요" 버튼 |
| 2 | 1번 버튼을 누른다 | DB `completions`에 `source=phone` 1건 |
| 3 | iPhone을 잠근 채 Watch를 찬다 | Watch에 알림, "외웠어요" 버튼 |
| 4 | Watch 버튼을 누른다 | `completions`에 해당 delivery 1건. source(`watch` 또는 `phone`)를 기록해 **어느 쪽이 처리했는지** 남긴다 |
| 5 | 같은 알림을 iPhone에서도 누른다 | 완료는 여전히 1건 |
| 6 | 문구를 "환전했어요"로 바꿔 새 루틴을 만들고 앱을 **완전히 종료**한 뒤 기다린다 | 새 문구 버튼이 나온다. 안 나오면 "카테고리 미등록"으로 기록 |
| 7 | 워커를 끄고 2분 뒤 다시 켠다 | 밀린 알림이 한 번씩만 온다 |
| 8 | 앱을 지웠다가 다시 설치하고 이전 토큰으로 발송되게 한다 | 워커 로그에 invalid-token, `devices`에서 옛 토큰 삭제 |

결정 기록(런북 마지막 절):
- 6번이 실패하면 설계 7장 대체안대로 ⑱의 자유 입력을 정해진 문구 목록(완료, 확인했어요, 납입했어요, 외웠어요, 했어요)으로 바꾼다. 결과를 설계 문서 7장 "구현 시 주의"에 한 줄로 적는다.
- 4번 결과(Watch 완료를 iPhone이 처리하는지, Watch 앱이 처리하는지)를 설계 문서 7장에 적는다. 3단계 계획(오프라인 완료 큐)이 이 결과를 쓴다.

- [ ] **Step 1: 런북 작성 후 커밋** — `git commit -m "docs: add device check runbook for push spike"`
- [ ] **Step 2: 사용자가 기기 확인을 하고 결과를 런북에 채운다**
- [ ] **Step 3: 결과를 설계 문서 7장에 반영하고 커밋** — `git commit -m "docs: record push spike results"`
