# 연결 1차: 연인끼리 알림 보내기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 일반 계정 두 명이 코드로 연인 연결을 맺고, 서로에게 알림을 예약하고, 응답·미응답을 보낸 사람에게 알린다.

**Architecture:** 서버에 `connections`(연결)와 `connection_codes`(코드)를 두고, 보낸 알림은 받는 사람의 `routines` 행(cycle 종류)으로 만들어 기존 발송·완료 흐름을 그대로 쓴다. 완료 푸시는 `/v1/completions`에서, 미응답 푸시는 워커의 새 단계에서 `push_messages`에 넣는다. iOS는 NextickKit에 모델·API를, 앱에 내 정보 > 연결 화면과 보내기 화면을 더한다.

**Tech Stack:** Node(Fastify 5, pg, luxon, vitest, 실제 PostgreSQL 17), Swift(SwiftUI, NextickKit SPM, XCTest)

**Spec:** `docs/superpowers/specs/2026-12-23-nextick-connections-design.md` (4·5·6·8·10장. 7장 자녀 모드는 이 계획 밖)

## Global Constraints

- 연결 종류 값: `couple`, `guardian`. 이 계획은 `couple`만 만든다. 스키마는 `guardian`도 받는다.
- 한 사람은 활성 `couple` 연결을 하나만 가진다.
- 코드: 6자리 숫자, 30분 유효, 한 번 쓰면 삭제, 새로 만들면 이전 코드 무효. 앱 표시는 `427-913` 형식.
- 코드 입력 실패: 사용자당 10분에 5회 넘으면 `429 too_many_attempts`. (IP 제한은 두지 않는다 — 인증된 API라 사용자 단위로 충분. Ruling)
- 보낸 알림 입력: 제목 1~100자, 내용 0~500자, 버튼 글자 1~20자(기본 `확인했어요`, 예시 `출발했어요`·`했어요`·`일어났어요`), 응답 기다리는 시간 `5|15|30|60`분(기본 15), 일정 `once`(날짜+분) 또는 `weekly`(요일 1~7 오름차순+분).
- 한 연결에서 보낸 사람 한 명의 활성 보낸 알림 최대 10개. 넘으면 `409 limit_reached`. 앱 문구 "보낼 수 있는 알림은 10개까지예요".
- 금칙어(`server/src/content/filter.ts`)를 제목·내용·버튼 글자에 적용. 걸리면 `400 banned_word {field}`.
- 받는 사람 기기 알림 제목: `{보낸 사람 닉네임} · {제목}`.
- 완료 푸시: 제목 `{받은 사람 닉네임} 님 · {알림 제목}`, 본문 `{HH:mm}에 {버튼 글자}` (시각은 보낸 사람 시간대).
- 미응답 푸시: 제목 같음, 본문 `{HH:mm}까지 응답하지 않았어요` (HH:mm = 실제 발송 시각 + 응답 기다리는 시간, 보낸 사람 시간대).
- 새 알림 안내 푸시(받는 사람에게): 제목 `{보낸 사람 닉네임} 님이 알림을 보냈어요`, 본문 `{제목} · {일정 문구}`.
- 받는 사람의 방해 금지는 적용, '루틴 알림' 전체 끄기는 보낸 알림에 적용하지 않음. 보낸 알림에는 미루기 없음.
- 받는 사람은 보낸 알림을 고치거나 지울 수 없고, 끄기(멈춤)와 신고만 할 수 있다.
- 보낸 알림 고치기 = 기존 루틴을 멈추고 새 루틴으로 바꿔 만든다(일정 회차 키 충돌을 피하기 위함. Ruling).
- "끝나는 날 없음" 매주 반복 = `cycle_unit 'week'`, `cycle_interval 1`, `cycle_count 1000`, `cycle_weekdays`. 한 번 = `cycle_unit 'day'`, `interval 1`, `count 1`, `start_date` = 그 날짜.
- 연결 기록은 최근 30일만 보여 준다. 끊긴 연결은 30일 동안 "연결이 끊겼어요"로 보인다.
- 연결 끊기 시 상대에게 푸시하지 않는다.
- 커밋 트레일러: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. 사용자가 요청하기 전에는 푸시·머지·배포하지 않는다.
- 서버 테스트 실행: `cd server && docker compose -f docker-compose.test.yml up -d && npm test -- <파일>`. iOS: `cd ios/NextickKit && swift test`, 앱 빌드 `cd ios && xcodegen generate && xcodebuild -project Nextick.xcodeproj -scheme NextickApp -configuration Debug -destination 'generic/platform=iOS Simulator' build`.

## Review Focus

1. 받는 사람 기기에 아직 등록되지 않은 버튼 글자(직접 입력)로 알림이 오면 버튼이 안 보인다 → 새 알림 안내 푸시를 받거나 앱이 앞으로 올 때 카테고리를 다시 맞춘다. `/v1/me/button-labels`가 받은 알림 루틴의 글자를 포함하는지 Task 2 테스트로 고정.
2. 워커 2개가 동시에 돌 때 미응답 푸시가 두 번 나간다 → Task 3에 동시 실행 테스트.
3. 끊긴 연결·탈퇴한 보낸 사람의 루틴이 계속 발송된다 → Task 1·4에서 끊기/탈퇴 후 pending 발송이 `cancelled`가 되는지 테스트.
4. 배포 직후 오래된 발송 행에 미응답 푸시가 몰려 나간다 → 미응답 확인은 발송 후 24시간 이내 행만. Task 3 테스트.
5. 받는 사람이 기존 루틴 API(수정·삭제·재시작·미루기)로 받은 알림을 바꾼다 → Task 2에서 각각 `400 sent_reminder` 테스트.

---

### Task 1: 연결 스키마와 코드·연결·끊기 API (서버)

**Files:**
- Create: `server/migrations/009_connections.sql`
- Create: `server/src/connections/store.ts`
- Create: `server/src/routes/connections.ts`
- Modify: `server/src/app.ts` (registerConnectionRoutes 등록)
- Test: `server/test/connections.test.ts`

**Interfaces:**
- Produces (마이그레이션, 이후 모든 작업이 씀):
  - `connections(id uuid pk, kind text check in ('couple','guardian'), user_a uuid refs users on delete set null, user_b uuid refs users on delete set null, created_at, ended_at timestamptz null)`. `user_a`는 코드를 만든 사람. 탈퇴한 쪽은 null이 되고 남은 쪽은 30일간 ended로 본다(그래서 cascade가 아니라 set null).
  - `connection_codes(code text pk, user_id uuid unique refs users on delete cascade, kind text, expires_at timestamptz, created_at)`
  - `connection_code_failures(user_id uuid refs users on delete cascade, created_at timestamptz)`
  - `routines` 추가: `sender_id uuid refs users on delete set null`, `connection_id uuid refs connections on delete set null`, `response_minutes int check in (5,15,30,60)`, `stopped_by text check in ('sender','recipient','disconnect')`
  - `deliveries` 추가: `notified_done_at timestamptz`, `notified_missed_at timestamptz`
  - `push_messages.kind` check에 `connection_new`, `connection_done`, `connection_missed` 추가
  - `reports.target_type`, `viewer_hides.target_type` check에 `sent_reminder` 추가
- Produces (store.ts):
  - `createCode(c: PoolClient, userId: string, kind: 'couple', now: Date): Promise<{ code: string; expiresAt: Date } | 'already_connected'>`
  - `previewCode(c: PoolClient, userId: string, code: string, now: Date): Promise<{ inviter: { id: string; nickname: string } } | 'invalid_code' | 'self_code' | 'too_many_attempts'>`
  - `connect(c: PoolClient, userId: string, code: string, now: Date): Promise<{ connectionId: string } | 'invalid_code' | 'self_code' | 'already_connected' | 'too_many_attempts'>` — 두 사용자 행을 id 순서로 `for update` 잠근 뒤 활성 couple 여부를 확인한다.
  - `endConnection(c: PoolClient, connectionId: string, now: Date): Promise<void>` — `ended_at` 설정, `connection_id`가 이 연결인 active 루틴을 `status 'stopped', stopped_by 'disconnect'`, 그 루틴의 pending 발송을 `cancelled`.
  - `activeConnectionFor(c: PoolClient | Pool, connectionId: string, userId: string): Promise<{ id: string; kind: string; partnerId: string } | null>`
  - `endConnectionsBetween(c, a: string, b: string, now: Date)`, `endConnectionsOf(c, userId: string, now: Date)`
- Produces (routes, 모두 `auth`):
  - `POST /v1/connections/codes {kind:'couple'}` → 201 `{code, expiresAt}` | 409 `already_connected`
  - `POST /v1/connections/preview {code}` → 200 `{inviter:{id,nickname}}` | 404 `invalid_code` | 400 `self_code` | 429 `too_many_attempts`
  - `POST /v1/connections {code, agreed: true}` → 201 `{connectionId}` | 위 오류 + 409 `already_connected` | 400 `invalid_input`(agreed가 true가 아님)
  - `GET /v1/connections` → `{connections:[{id, kind, partner:{id,nickname}, createdAt}], ended:[{id, partnerNickname, endedAt}]}` (ended = 최근 30일)
  - `DELETE /v1/connections/:id` → 204 | 404

- [ ] **Step 1: 실패하는 테스트 작성** (`server/test/connections.test.ts`, `createTestUser`로 사용자 A·B·C)
  - `코드를 만들면 6자리 숫자이고 30분 뒤 만료된다` — `code` matches `/^\d{6}$/`, `expiresAt - now == 30분`
  - `새 코드를 만들면 이전 코드는 invalid_code` 
  - `B가 A의 코드로 연결하면 양쪽 GET에 상대 닉네임이 보이고 코드는 지워진다` — 같은 코드 재사용 → 404 `invalid_code`
  - `30분 지난 코드는 invalid_code`
  - `자기 코드는 self_code`
  - `이미 연인이 있는 사람은 코드 생성·연결 모두 409 already_connected` (A–B 연결 후 C가 A의 새 코드 시도 불가, A가 코드 생성 불가)
  - `틀린 코드 5회 뒤 6번째는 정답이어도 429`
  - `agreed 없이 연결하면 400 invalid_input`
  - `끊으면 양쪽 connections에서 빠지고 ended에 나온다, 상대 루틴의 pending 발송은 cancelled` (루틴은 테스트에서 직접 insert: `connection_id`, `sender_id` 채운 cycle 루틴 + pending delivery)
  - `연결에 속하지 않은 사람의 DELETE는 404`
- [ ] **Step 2: 실행해서 실패 확인** — `npm test -- test/connections.test.ts` → FAIL(라우트 없음)
- [ ] **Step 3: 마이그레이션·store·routes 구현, app.ts 등록.** 코드 생성은 `crypto.randomInt(0, 1_000_000)` 0채움, 충돌 시 재시도.
- [ ] **Step 4: 통과 확인** — `npm test -- test/connections.test.ts test/migrate.test.ts` → PASS
- [ ] **Step 5: Commit** — `feat(server): couple connections — codes, connect, disconnect`

### Task 2: 보낸 알림 만들기·바꾸기·멈추기·끄기와 연결 상세 (서버)

**Files:**
- Create: `server/src/connections/reminders.ts`
- Modify: `server/src/routes/connections.ts`
- Modify: `server/src/routines/view.ts` (요약·상세·오늘에 `sender`)
- Modify: `server/src/routes/routines.ts`, `server/src/routines/store.ts` (받은 알림 보호)
- Modify: `server/src/push/worker.ts` (받은 알림은 `notify_routine` 무시)
- Modify: `server/src/routes/me.ts` (button-labels는 이미 user_id 기준이라 변경 없을 수 있음 — 테스트로 확인만)
- Test: `server/test/connection-reminders.test.ts`

**Interfaces:**
- Consumes: Task 1 `activeConnectionFor`, 스키마.
- Produces:
  - `type ReminderInput = { title: string; body: string; buttonLabel: string; responseMinutes: 5|15|30|60; schedule: { type: 'once'; date: string; minutes: number } | { type: 'weekly'; weekdays: number[]; minutes: number } }`
  - `parseReminderInput(body: unknown): ReminderInput | null`
  - `createReminder(c, senderId: string, connectionId: string, input: ReminderInput, now: Date): Promise<{ routineId: string } | 'not_found' | 'limit_reached' | { bannedField: string } | 'in_past'>` — 받는 사람 시간대(`users.time_zone ?? 'Asia/Seoul'`)로 루틴 insert(`kind 'cycle'`, `name = title`, `emoji '💌'`, `category_id 'etc'`, Global Constraints의 cycle 값), `rescheduleRoutine`, 받는 사람에게 `connection_new` 푸시(link `{type:'routine', id}`).
  - `replaceReminder(c, senderId, connectionId, routineId, input, now)` → 기존 것 `stopped_by 'sender'` 멈춤 + `createReminder`. 결과 타입 동일.
  - `stopReminder(c, senderId, connectionId, routineId, now): Promise<boolean>` / `muteReceived(c, recipientId, routineId, now): Promise<boolean>` (`stopped_by 'recipient'`)
  - `responseState(d: { status: string; sentAt: Date | null; completedAt: Date | null; responseMinutes: number }, now: Date): 'done' | 'waiting' | 'missed' | 'undelivered'` — completion 있으면 done; `expired|failed` → undelivered; sent이고 now < sentAt+응답시간 → waiting; 그 외 missed.
  - 라우트: `POST /v1/connections/:id/reminders` (201 `{routineId}`; 400 `invalid_input`·`in_past`·`banned_word`; 404; 409 `limit_reached`), `PUT /v1/connections/:id/reminders/:routineId` (200 `{routineId}` 새 id), `DELETE /v1/connections/:id/reminders/:routineId` (204), `POST /v1/routines/:id/mute` (204, 받는 사람만), `GET /v1/connections/:id` → `{id, kind, partner, sent:[Reminder], received:[Reminder], history:[{deliveryId, routineId, title, buttonLabel, sendAt, sentAt, state, completedAt}]}`. `Reminder = {routineId, title, body, buttonLabel, responseMinutes, schedule, active: boolean, stoppedBy: string|null}`. history = 내가 보낸 루틴의 발송 중 `send_at`이 최근 30일이고 `status in ('sent','expired','failed')`인 것, 최신순.
  - 기존 루틴 응답에 `sender: {id, nickname} | null` 추가.

- [ ] **Step 1: 실패하는 테스트 작성** (A–B 연결 상태에서)
  - `A가 B에게 매주 월·수·금 15:40 알림을 보내면 B의 루틴이 되고 pending 발송이 B 시간대 15:40이다`
  - `once 날짜가 지난 시각이면 400 in_past`
  - `11번째 활성 알림은 409 limit_reached, 하나 멈추면 다시 된다`
  - `금칙어 제목은 400 banned_word field=title`
  - `B의 GET /v1/routines 항목에 sender.nickname = A 닉네임`
  - `B에게 connection_new push_messages 한 줄이 생긴다`
  - `B의 /v1/me/button-labels에 보낸 버튼 글자가 있다`
  - `B가 PATCH/DELETE/restart/snooze 하면 400 sent_reminder` (각 기존 경로)
  - `B가 mute하면 루틴 stopped_by recipient, A의 GET sent 항목 active=false stoppedBy='recipient'`
  - `A가 PUT으로 바꾸면 이전 루틴 stopped_by sender, 새 루틴 생성, 이전 pending 발송 cancelled`
  - `C(연결 밖)는 POST 404`
  - `B의 notify_routine=false여도 보낸 알림은 발송된다` (워커 `runOnce`, 가짜 APNs는 기존 worker 테스트 방식)
  - `responseState` 단위 테스트 4가지 상태
- [ ] **Step 2: 실패 확인** — `npm test -- test/connection-reminders.test.ts`
- [ ] **Step 3: 구현.** 워커는 `if (!d.notify_routine && d.sender_id === null)` 로 조건만 바꾼다(`DueRow`에 `sender_id`). 루틴 `name`에는 제목 그대로, `cycle_title`에는 `{보낸 사람 닉네임} · {제목}`을 넣어 발송 제목이 되게 한다. `Reminder.title`·history `title`은 `name`을 쓴다.
- [ ] **Step 4: 통과 확인** — `npm test -- test/connection-reminders.test.ts test/routines-edit.test.ts test/worker-routines.test.ts` PASS
- [ ] **Step 5: Commit** — `feat(server): send reminders to a connected partner`

### Task 3: 응답·미응답 푸시 (서버)

**Files:**
- Create: `server/src/connections/responses.ts`
- Modify: `server/src/routes/completions.ts`, `server/src/push/worker.ts` (`runOnce`에 미응답 단계), `server/src/push/messages.ts` (`PushKind` 확장)
- Test: `server/test/connection-responses.test.ts`

**Interfaces:**
- Consumes: Task 2 루틴 컬럼, Task 1 `activeConnectionFor`.
- Produces:
  - `notifyDone(c, deliveryId: string, now: Date): Promise<void>` — 완료 삽입과 같은 요청 안에서 호출. 루틴에 `sender_id`가 있고 연결이 활성이고 `notified_done_at is null`이면 조건부 update 후 `connection_done` enqueue(actor = 받는 사람, link `{type:'connection', id}`).
  - `notifyMissed(pool: Pool, now: Date): Promise<number>` — 한 행씩 트랜잭션: `deliveries d join routines r` where `r.sender_id is not null and d.status='sent' and d.notified_missed_at is null and d.sent_at > now - 24h and d.sent_at + r.response_minutes * interval '1 minute' <= now and not exists completion(같은 unit 포함)`, `for no key update of d skip locked`, 연결 활성 확인, `notified_missed_at = now`, `connection_missed` enqueue. 처리 건수 반환.
  - `PushLink`용 link 값 `{type:'connection', id: connectionId}` 과 `{type:'routine', id: routineId}`.

- [ ] **Step 1: 실패하는 테스트 작성**
  - `B가 완료하면 A에게 connection_done 한 번, 같은 완료를 다시 보내도 한 번` — 본문 `15:42에 출발했어요`(A 시간대 Asia/Seoul)
  - `응답 시간 전에는 미응답 없음, 지나면 connection_missed 한 번` — 본문 `15:55까지 응답하지 않았어요` (sent_at 15:40, 15분)
  - `미응답 뒤 늦게 완료하면 done도 나간다`
  - `방해 금지로 미뤄져 15:50에 실제 발송되면 마감은 16:05`
  - `expired 발송에는 미응답 푸시가 없다`
  - `sent_at이 25시간 전인 행은 무시`
  - `연결이 끊긴 뒤에는 둘 다 없음`
  - `워커 두 개를 동시에 돌려도 connection_missed는 한 줄` (기존 중복 발송 테스트 방식으로 `Promise.all([notifyMissed(p1), notifyMissed(p2)])`)
- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현.** `runOnce`에서 `resolveDue` 뒤, 발송 루프 전에 `notifyMissed`. 그러면 같은 회차의 메시지 루프가 바로 보낸다.
- [ ] **Step 4: 통과 확인** — `npm test` 전체 PASS
- [ ] **Step 5: Commit** — `feat(server): notify sender on response and on no response`

### Task 4: 신고·차단·탈퇴·내 데이터 (서버)

**Files:**
- Modify: `server/src/routes/community.ts` (REPORT_TYPES, 차단 시 연결 끊기), `server/src/community/moderation.ts` (`targetNameSql`에 `sent_reminder` → 루틴 이름), `server/src/accounts/deleteUser.ts`, `server/src/routes/me.ts` (export)
- Test: `server/test/connection-safety.test.ts`

**Interfaces:**
- Consumes: Task 1 `endConnectionsBetween`, `endConnectionsOf`.
- Produces: `POST /v1/reports {targetType:'sent_reminder', targetId: routineId}` — 신고자가 그 루틴의 받는 사람이고 `sender_id`가 있으면 owner = `sender_id`. 관리자 화면 신고 목록에 루틴 이름이 보인다. export에 `connections: [{kind, partnerNickname, createdAt, endedAt}]`, `sentReminders: [...]`, `receivedReminders: [...]`.

- [ ] **Step 1: 실패하는 테스트 작성**
  - `B가 받은 알림을 신고하면 reports에 sent_reminder, owner는 A, 관리자 목록에 제목이 보인다`
  - `받는 사람이 아닌 사람의 신고는 404`
  - `A가 B를 차단하면 연결이 끊기고 서로 보낸 알림 pending이 cancelled`
  - `A가 탈퇴하면 B의 받은 알림 루틴이 stopped(disconnect), pending cancelled, B의 ended에 나온다(partnerNickname은 null 허용)`
  - `export에 connections·sentReminders·receivedReminders`
- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현.** `deleteUser`는 첫 줄에서 `endConnectionsOf(c, userId, new Date())`.
- [ ] **Step 4: 통과 확인** — `npm test` 전체 PASS, `npm run typecheck` PASS
- [ ] **Step 5: Commit** — `feat(server): connection safety — report, block, delete, export`

### Task 5: NextickKit 모델·API·표시 규칙 (iOS)

**Files:**
- Create: `ios/NextickKit/Sources/NextickKit/ConnectionModels.swift`
- Modify: `ios/NextickKit/Sources/NextickKit/APIClient.swift`, `CommunityModels.swift` (`PushLink`, `ReportTarget.Kind`), `RoutineModels.swift` (`sender`)
- Test: `ios/NextickKit/Tests/NextickKitTests/ConnectionTests.swift`

**Interfaces:**
- Consumes: Task 1~4 JSON.
- Produces:
  - `Connection`, `EndedConnection`, `ConnectionDetail`, `SentReminder`, `ReminderHistoryItem`, `ReminderSchedule` (`.once(date: String, minutes: Int)` / `.weekly(weekdays: [Int], minutes: Int)`), `ReminderDraft: Encodable`, `ResponseState: String` (`done, waiting, missed, undelivered`), `PersonRef {id, nickname}`
  - `RoutineSummary.sender: PersonRef?`, `RoutineDetail.sender: PersonRef?` (없으면 nil로 디코딩)
  - `PushLink.routine(String)`, `PushLink.connection(String)`; `ReportTarget.Kind.sentReminder = "sent_reminder"`
  - `ConnectionCode.display(_ code: String) -> String` (`"427913"` → `"427-913"`), `ConnectionCode.normalize(_ input: String) -> String?` (숫자만 남겨 6자리면 반환)
  - `ReminderSchedule.text: String` — once `"12월 24일 15:40"`, weekly `"월·수·금 15:40"`, 7일 모두면 `"매일 15:40"`
  - `ResponseState.label(completedAt: Date?, buttonLabel: String, timeZone: TimeZone) -> String` — done `"15:42 출발했어요"`, waiting `"기다리는 중"`, missed `"응답 없음"`, undelivered `"전달되지 않음"`
  - APIClient: `createConnectionCode() -> (code: String, expiresAt: Date)`, `previewConnectionCode(_:) -> PersonRef`, `connect(code:) -> String`, `connections() -> (active: [Connection], ended: [EndedConnection])`, `connection(id:) -> ConnectionDetail`, `endConnection(id:)`, `sendReminder(connectionID:draft:) -> String`, `replaceReminder(connectionID:routineID:draft:) -> String`, `stopReminder(connectionID:routineID:)`, `muteReceived(routineID:)`. 서버 오류 코드(`invalid_code`, `self_code`, `already_connected`, `too_many_attempts`, `limit_reached`, `in_past`, `banned_word`)는 기존 APIClient 오류 방식으로 구분 가능해야 한다.
- [ ] **Step 1: 실패하는 테스트** — `testCodeDisplay`, `testCodeNormalize`(`"427 913"`→`"427913"`, `"12345"`→nil), `testScheduleText` 3가지, `testResponseLabel` 4가지, `testPushLinkConnection`, `testRoutineSenderDecodes`, `testConnectAPIPath`(StubProtocol로 `POST /v1/connections` 와 body `{code, agreed:true}`)
- [ ] **Step 2: 실패 확인** — `swift test --filter ConnectionTests`
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — `swift test` 전체 PASS
- [ ] **Step 5: Commit** — `feat(ios): connection models and API`

### Task 6: 연결 화면 — 코드 만들기·입력·확인·상세·끊기 (iOS 앱)

**Files:**
- Create: `ios/NextickApp/Connections/ConnectionsView.swift`, `ConnectCodeView.swift`(내 코드 보기 + 코드 입력 + 확인), `ConnectionDetailView.swift`
- Modify: `ios/NextickApp/Account/MyInfoView.swift` (섹션에 "연결" 행), `ios/NextickApp/RootView.swift` (`PushLink.connection` → 상세 열기, `.routine` → 루틴 상세)

**Interfaces:**
- Consumes: Task 5 API·모델.
- Produces: `ConnectionDetailView(connectionID: String)` — Task 7이 보내기 버튼·보낸 목록 행에서 시트를 연다.

화면 규칙(스펙 5·6장):
- 연결 없음: "연인 연결하기" → [내 코드 보여 주기] / [상대 코드 입력하기]. 내 코드 화면은 `427-913`과 남은 시간, "이 코드는 30분 동안 한 번만 쓸 수 있어요".
- 코드 입력 → preview → 확인 화면: "{닉네임} 님과 연결할까요? 서로 알림을 보낼 수 있고, 상대가 내 응답 시각을 볼 수 있어요." [연결하기]. 코드를 만든 쪽은 연결 직후 앱을 열면 같은 안내를 한 번 본다.
- 상세: 상대 닉네임, 보낸 알림 목록(일정 문구, 꺼짐이면 "상대가 이 알림을 껐어요"), 받은 알림 목록, 기록(30일, `ResponseState.label`), [알림 보내기](Task 7), [연결 끊기](확인 다이얼로그 "연결을 끊으면 서로 보낸 알림이 모두 멈춰요").
- 끊긴 연결: 목록 위 "{닉네임} 님과 연결이 끊겼어요" (ended).
- [ ] **Step 1: 구현**
- [ ] **Step 2: 빌드 확인** — 앱 Debug 시뮬레이터 빌드 SUCCEEDED
- [ ] **Step 3: Commit** — `feat(ios): connection screens`

### Task 7: 알림 보내기 화면과 받은 알림 처리 (iOS 앱)

**Files:**
- Create: `ios/NextickApp/Connections/SendReminderView.swift`
- Modify: `ios/NextickApp/Routine/RoutineDetailView.swift` (받은 알림: "{닉네임} 님이 보낸 알림", 수정·삭제·미루기 숨김, [이 알림 끄기], [신고]), `ios/NextickApp/Home/HomeView.swift`·루틴 목록 행(보낸 사람 표시), `ios/NextickApp/SessionStore.swift`·`AppDelegate.swift` (`connection_new` 푸시 수신 시와 앱이 앞으로 올 때 `syncCategories()`), 받은 알림이 있고 알림 권한이 꺼져 있으면 홈 상단 "보낸 알림을 받으려면 알림을 켜 주세요" 배너

**Interfaces:**
- Consumes: Task 5 `ReminderDraft`, `sendReminder`, `replaceReminder`, `stopReminder`, `muteReceived`; Task 6 `ConnectionDetailView`; 기존 신고 시트(`ReportTarget(kind: .sentReminder, id: routineID)`).
- Produces: `SendReminderView(connectionID: String, editing: SentReminder?)`

보내기 화면: 제목, 내용, 일정(한 번: 날짜+시각 / 매주: 요일 칩+시각), 버튼 글자(칩 `확인했어요`(기본)·`출발했어요`·`했어요`·`일어났어요`·직접 입력 20자), 응답 기다리는 시간(5·15·30·60분, 기본 15). 오류 문구: `limit_reached` → "보낼 수 있는 알림은 10개까지예요", `in_past` → "지난 시각에는 보낼 수 없어요", `banned_word` → 해당 칸 아래 "사용할 수 없는 단어가 있어요". 보낸 목록 행에서 열면 고치기·멈추기.
- [ ] **Step 1: 구현**
- [ ] **Step 2: 빌드 확인** — 앱 빌드 SUCCEEDED, `swift test` PASS
- [ ] **Step 3: Commit** — `feat(ios): send reminders and handle received ones`

### Task 8: 기기 확인 (사용자와 함께)

- [ ] 서버를 배포한다(사용자 동의 후 `deploy/deploy.sh ...`).
- [ ] 기기 2대(두 계정)로: 코드 연결 → A가 2분 뒤 한 번 알림(버튼 `출발했어요`, 응답 5분) → B 기기 알림에 버튼이 보이는지 → B 누름 → A에 "…에 출발했어요" 푸시. 다시 보내고 B가 무시 → 5분 뒤 A에 미응답 푸시. B 끄기 → A 상세에 "상대가 이 알림을 껐어요". 연결 끊기 → 양쪽 상태.
- [ ] 결과를 사용자에게 보고. 빌드 번호 올리기·TestFlight·심사 제출은 사용자가 요청할 때.
