# Nextick 5단계: 커뮤니티·심사 대응 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 허브 루틴에 댓글을 달고, 작성자를 팔로우하고, 루틴·댓글·사용자를 신고하거나 차단한다. 운영자는 관리자 키로 보호한 API로 신고를 보고 콘텐츠를 숨기거나 사용자를 정지한다. 조치를 받은 작성자는 사유를 보고 이의를 제기한다. 내 정보에서는 프로필, 알림 설정, 내가 올린 루틴, 팔로잉, 차단 목록, 자료 출처, 내 데이터 받기를 다룬다.

**Architecture:**
- **스키마:** 서버에 마이그레이션 006 하나로 댓글, 팔로우, 차단, 신고, 운영 조치, 커뮤니티 푸시 대기열, 사용자 설정 칸을 더한다.
- **보이지 않게 할 콘텐츠:** 차단하거나 신고한 콘텐츠를 가리는 규칙은 SQL 조각 하나(`viewerFilter`)로 만든다. 허브 목록, 검색, 상세, 댓글, 프로필이 모두 이 조각을 쓴다.
- **커뮤니티 푸시:** 댓글, 새 루틴, 새 팔로워 알림은 `push_messages` 대기열에 넣는다. 기존 워커가 루틴 알림 다음 순서로 보낸다.
- **방해 금지 시간:** 워커가 두 종류의 푸시 모두에 적용한다.
- **루틴 숨김:** 운영자가 루틴을 숨기면 그 템플릿에서 받은 진행 중인 사본을 `stopped`로 바꾸고 남은 알림을 취소한다. 3단계에서 만든 ㉗ 화면이 그대로 표시한다.

**Tech Stack:** 서버 TypeScript, Fastify 5, pg, vitest, luxon. iOS 18 / watchOS 11, SwiftUI, `NextickKit`, XcodeGen. 새 의존성은 없다.

**Spec:** `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md`
- 5장 화면: ⑪ ⑫ ⑬ ㉘ ㉞~㊵
- 6장: 허브와 커뮤니티, 앱스토어 심사 대응(필수)
- 9장: 내 데이터 받기, 콘텐츠 조치 통지, 6개월 보관

화면 시안은 `docs/superpowers/specs/mockups/2026-11-01-nextick/02-community-screens.html`(⑪ ⑫ ⑬)과 `05-additional-screens.html`(㉘ ㉞~㊶)이다.

## 전체 로드맵 위치

이 계획은 5단계다. 바로 이어서 6단계(공식 데이터·워크플로우·조건부 알림)를 진행한다. 6단계는 데이터를 미세먼지·지하철·주가까지 넓히고 사람마다 입력값을 받도록 설계를 먼저 고친 뒤 별도 계획으로 쓴다. 4·5·6단계의 기기 확인은 6단계가 끝난 뒤 한 번에 한다(사용자 결정, 2026-12-20).

**이 단계에 넣지 않는 것**
- 6단계: 공식 데이터, ⑳, ㉑ 값 카드
- 7단계: 광고와 ㉞의 광고 설정 줄, ㊻, ㉙ 작성 가이드
- 기타: 비회원 신고 웹 화면(지원 메일로 받는다), 관리 화면(API만 만든다), ㉒ 약관 화면 개편

## Global Constraints

- **서버 테스트:** `server/`에서 `npx vitest run`으로 돌린다. 실제 PostgreSQL(`TEST_DATABASE_URL`, 기본 `postgres://nextick:nextick@localhost:54329/nextick_test`)을 쓴다. `npm run typecheck`도 통과해야 한다.
- **마이그레이션:** 새 마이그레이션은 `server/migrations/006_community.sql` 하나에만 쓴다. 001~005는 고치지 않는다.
- **비밀값:** .p8, 토큰, 관리자 키는 커밋하지 않는다. 개인 이메일을 문서에 쓰지 않는다. 운영자 연락처는 `nextick.support@gmail.com`이며 이미 공개된 주소다.
- **앱:**
  - 문자열은 한국어이고 `Localizable.xcstrings`로 관리한다.
  - iOS 18, watchOS 11. 시안 C를 따른다.
  - 새 화면마다 SwiftUI `#Preview`를 둔다. 데이터는 `SampleData`에서 가져온다.
  - 빌드 확인: `cd ios && xcodegen generate && xcodebuild -project Nextick.xcodeproj -scheme NextickApp -destination 'generic/platform=iOS Simulator' build`가 `** BUILD SUCCEEDED **`를 출력해야 한다.
  - Kit 테스트: `cd ios/NextickKit && swift test`.
- **금칙어:** 댓글, 프로필 소개, 닉네임은 4단계 `findBannedWord`(`server/src/content/filter.ts`)를 거친다. 걸리면 422 `{error:'banned_word', field}`를 돌려준다.
- **입력 상한(400 `invalid_input`):**
  - 댓글 1~300자
  - 소개 0~60자
  - 신고 자세한 내용 0~500자
  - 이의 제기 1~1000자
  - 프로필 색 0~7
- **보이지 않게 하는 규칙(viewer filter):** 조회하는 사람 기준으로 다음 콘텐츠를 허브 목록, 검색, 템플릿 상세, 댓글, 프로필, 프로필의 루틴 목록에서 뺀다. 상세와 프로필은 404를 돌려준다.
  - 내가 차단한 사용자의 루틴과 댓글
  - 내가 신고한 사용자의 루틴과 댓글
  - 내가 신고한 루틴과 댓글

  다만 이미 시작한 내 루틴(사본)은 그대로 진행된다.
- **신고:**
  - 사유는 `abuse`(욕설 · 혐오 표현), `spam`(스팸 · 광고), `false_info`(거짓 정보), `copyright`(저작권 침해), `other`(기타)다.
  - 같은 사람이 같은 대상을 다시 신고하면 새로 만들지 않고 200을 돌려준다.
  - 자기 자신이나 자기 콘텐츠는 신고할 수 없다(400).
- **운영 조치:**
  - 루틴 숨김: `templates.hidden_at`을 채우고 조치 기록을 남긴다. 그 템플릿에서 받은 `active` 사본은 `stopped`로 바꾸고 `pending` 알림을 `cancelled`로 바꾼다.
  - 댓글 숨김: `comments.hidden_at`을 채운다.
  - 사용자 정지: `users.suspended_at`을 채운다. 정지된 사용자의 댓글 쓰기, 공개 저장, 공유, 공개 전환, 좋아요, 팔로우, 신고는 403 `{error:'suspended'}`다. 로그인, 내 루틴, 내 데이터 받기, 탈퇴는 그대로 된다.
  - 작성자가 직접 지운 루틴의 사본은 계속 진행된다(3단계 규칙).
- **조치 통지와 이의 제기:**
  - 숨김과 정지는 대상 작성자에게 푸시로 알린다. 숨긴 루틴은 ㊲에서 `운영 정책으로 숨김 · 사유 보기`로 보이고, 사유 화면에 `이의 제기` 버튼이 있다.
  - 이의 제기는 조치 하나당 한 번이다.
  - 신고, 조치, 이의 제기 기록은 처리 완료(`resolved_at`) 후 6개월이 지나면 워커가 지운다.
- **알림 설정(㊱) 기본값:**
  - 루틴 알림: 켬
  - 방해 금지: 끔. 켤 때 기본 시간은 오후 10시 ~ 오전 7시다.
  - 팔로우한 작성자의 새 루틴: 켬
  - 내 루틴에 달린 댓글: 켬
  - 새 팔로워: 끔
  - 방해 금지 시간에 걸린 알림은 시간이 끝나면 바로 보낸다. 시간대는 사용자 설정의 `timeZone`(앱이 보냄)이고, 없으면 `Asia/Seoul`이다.
- **화면 문구:** 시안 문구를 그대로 쓴다.
  - ⑪: `댓글 N`, `댓글을 남겨 주세요`, `등록`
  - ⑫: `🚩 댓글 신고`, `🚩 루틴 신고`, `🚩 사용자 신고`, `🚫 이 사용자 차단`, `삭제`(내 댓글), `취소`
  - ㉘: `신고하기`, `보내기`, `사유를 골라 주세요`, `자세한 내용 (선택)`, `내용을 적어 주세요`, `신고한 콘텐츠는 내 화면에서 바로 숨겨져요.`
  - ⑬: `N루틴`, `N팔로워`, `N다운로드`, `팔로우` / `팔로잉`
  - ㊱: `루틴 알림`, `방해 금지 시간`, `팔로우한 작성자의 새 루틴`, `내 루틴에 달린 댓글`, `새 팔로워`, `iPhone 설정에서 알림이 꺼져 있으면 여기서 켜도 오지 않아요.`
  - ㊲: `공개 · ⬇ n · ♥ n · 댓글 n`, `비공개 · 내 루틴에만 있음`, `운영 정책으로 숨김 · 사유 보기`
  - ㊴: `YYYY.MM.DD 차단`, `해제`, `차단한 사용자의 루틴과 댓글은 보이지 않아요. 이미 시작한 내 루틴은 계속 진행돼요.`
  - ㊵: `New General Service List` / `영어 단어 목록 · CC BY-SA 4.0`, `Tatoeba` / `예문 · CC BY 2.0 FR`, `운영자에게 메일 보내기`
  - ㊶: `정말 탈퇴할까요?`, `진행 중인 루틴과 기록이 삭제돼요`, `남은 알림이 모두 취소돼요`, `내 댓글이 삭제돼요`, `공개한 루틴은 "탈퇴한 사용자"로 남아요`, `탈퇴하기`, `취소`

## Review Focus

1. **차단 후 허브:** 차단하거나 신고한 사용자의 루틴이 허브 목록, 검색, 상세, 프로필 어디에서도 보이면 안 된다. 한 경로라도 빠지면 심사에서 거절된다. → Task 3의 경로별 테스트.
2. **숨김 후 사본:** 운영자가 숨긴 루틴의 사본에서 다음 알림이 나가면 안 된다. 이미 `sent`인 알림의 완료 기록은 남는다. → Task 4 테스트.
3. **방해 금지와 만료:** 오후 10시 알림을 방해 금지로 오전 7시까지 미뤄도 6시간 만료 규칙 때문에 사라지면 안 된다. 만료는 미룬 시각부터 센다. → Task 5 테스트.
4. **탈퇴와 커뮤니티 기록:** 탈퇴하면 댓글, 팔로우, 차단, 알림 대기열이 지워지고, 남은 팔로워 수와 댓글 수가 맞아야 한다. 신고 기록은 신고자 칸만 비우고 남긴다. → Task 2 테스트.
5. **정지 사용자:** 정지된 사용자가 앱의 어떤 쓰기 경로(댓글, 공개, 공유, 좋아요, 팔로우, 신고)로도 콘텐츠를 늘리면 안 된다. → Task 4의 경로별 403 테스트.

---

### Task 1: 서버 — 마이그레이션 006, 프로필, 알림 설정

**Files:**
- Create: `server/migrations/006_community.sql`, `server/test/profile-settings.test.ts`
- Modify: `server/src/routes/me.ts`, `server/test/migrate.test.ts`

**Interfaces:**
- Produces:
  - 테이블 `comments`, `follows`, `blocks`, `reports`, `moderation_actions`, `push_messages`와 `users`의 새 칸
  - `GET /v1/me`에 `bio`, `color`, `followers`, `following` 추가
  - `PATCH /v1/me`가 `{nickname?, bio?, color?}`를 받는다
  - `GET`/`PATCH /v1/me/settings`

**스키마(006)**
- `users`에 추가:
  - `bio text not null default ''`
  - `color int not null default 0 check (color between 0 and 7)`
  - `suspended_at timestamptz`
  - `time_zone text`
  - `notify_routine bool not null default true`
  - `dnd_start int` / `dnd_end int`(분, 0~1439. 둘 다 null이면 끔)
  - `notify_follow_new bool not null default true`
  - `notify_comment bool not null default true`
  - `notify_new_follower bool not null default false`
- `templates`에 `announced_at timestamptz`를 추가한다. 팔로워 알림을 한 번만 보내기 위한 칸이다.
- `deliveries`에 `deferred_until timestamptz`를 추가한다. 방해 금지로 미룬 시각이다.
- `comments`:
  - `id uuid pk`, `template_id uuid not null references templates on delete cascade`, `user_id uuid not null references users on delete cascade`
  - `body text not null`, `created_at`, `hidden_at timestamptz`
  - 인덱스 `(template_id, created_at desc)`
- `follows(user_id, target_id, created_at)`: pk는 둘의 쌍, 두 칸 모두 `references users on delete cascade`, `check (user_id <> target_id)`, 인덱스 `(target_id)`
- `blocks(user_id, blocked_id, created_at)`: 같은 형태
- `reports`:
  - `id`, `reporter_id uuid references users on delete set null`
  - `target_type text check in ('template','comment','user')`, `target_id uuid not null`
  - `reason text check in (5개)`, `detail text not null default ''`
  - `created_at`, `resolved_at timestamptz`
  - unique `(reporter_id, target_type, target_id)`
- `moderation_actions`:
  - `id`, `target_type text check in ('template','comment','user')`, `target_id uuid not null`
  - `user_id uuid references users on delete cascade`(조치 대상 작성자)
  - `action text check in ('hide','suspend')`, `reason text not null`, `created_at`
  - `appeal text`, `appealed_at`
  - `resolved_at`, `resolution text check in ('upheld','reverted')`
- `push_messages`:
  - `id`, `user_id uuid not null references users on delete cascade`
  - `kind text check in ('comment','new_routine','new_follower','moderation')`
  - `title text not null`, `body text not null`, `link jsonb not null`
  - `status text not null default 'pending' check in ('pending','sent','failed','cancelled')`
  - `attempts int not null default 0`, `next_attempt_at timestamptz not null default now()`, `created_at`, `last_error text`

**API**
- `PATCH /v1/me`
  - 기존 닉네임 규칙은 그대로 둔다. `bio`와 `color`를 선택으로 받는다.
  - 닉네임과 `bio`는 금칙어를 검사하고, 걸리면 422 `field`가 `nickname` 또는 `bio`다.
  - 상한을 넘으면 400 `invalid_input`이다.
- `GET /v1/me/settings`: `{notifyRoutine, dnd: {start, end} | null, notifyFollowNew, notifyComment, notifyNewFollower, timeZone}`
- `PATCH /v1/me/settings`
  - 같은 칸을 부분으로 받는다.
  - `dnd`가 null이면 방해 금지를 끈다.
  - `timeZone`은 luxon `IANAZone.isValidZone`으로 검사한다.

- [ ] **Step 1: 테스트**
  - 마이그레이션 006 뒤 새 테이블과 기본값이 있는지 확인한다(`migrate.test.ts`).
  - `PATCH /v1/me {bio:'10년째 내집마련 준비 중', color:3}` 뒤 `GET /v1/me`가 그 값을 돌려준다.
  - 금칙어가 든 bio는 422 `bio`다.
  - 61자 bio와 `color: 8`은 400이다.
  - settings 기본값이 위 표와 같다.
  - `dnd: {start: 1320, end: 420}`가 저장된다.
  - 잘못된 timeZone은 400이다.
- [ ] **Step 2: 구현 후 `npx vitest run`, `npm run typecheck` 통과**
- [ ] **Step 3: 커밋** `feat(server): community schema, profile and notification settings`

### Task 2: 서버 — 팔로우, 작성자 프로필, 탈퇴 정리

**Files:**
- Create: `server/src/routes/community.ts`, `server/test/follows-profile.test.ts`
- Modify: `server/src/app.ts`(등록), `server/src/routes/catalog.ts`(요약과 상세에 `authorId`), `server/src/accounts/deleteUser.ts`

**Interfaces:**
- Consumes: Task 1 스키마
- Produces:
  - `PUT`/`DELETE /v1/users/:id/follow` → `{following, followers}`
  - `GET /v1/users/:id` → `{id, nickname, bio, color, routines, followers, downloads, following, templates: Summary[]}`
  - `GET /v1/me/following` → `[{id, nickname, color, routines}]`
  - 템플릿 요약과 상세의 `authorId`
  - 공용 함수 `enqueuePush(c, userId, kind, title, body, link)`(`server/src/push/messages.ts`). Task 3과 Task 4도 쓴다.

**규칙**
- 자기 자신은 팔로우할 수 없다(400).
- 팔로우는 멱등이다. 다시 눌러도 오류 없이 같은 결과를 돌려준다.
- 대상의 `notify_new_follower`가 켜져 있으면 처음 팔로우할 때만 `new_follower` 푸시를 넣는다.
  - 제목 `새 팔로워`, 본문 `<닉네임>님이 팔로우했어요`
  - `link {type:'user', id}`
- 프로필 숫자:
  - `routines`는 공개되고 숨겨지지 않은 템플릿 수다.
  - `downloads`는 그 템플릿들의 다운로드 합이다.
- 프로필 `templates`는 인기순이다.
- 프로필도 viewer filter를 적용한다. 그 함수는 Task 3이 만들므로, 이 작업에서는 차단 테이블만 쓰는 임시 조건으로 두고 Task 3이 교체한다.
- `deleteUser`가 하는 일:
  - `follows`, `blocks`, `comments`, `push_messages`는 cascade로 지워진다.
  - `reports.reporter_id`는 null이 된다.
  - 대상이었던 `moderation_actions`는 cascade로 지워진다.
  - 따로 할 일은 남은 팔로워 수가 맞는지 확인하는 테스트뿐이다. 수는 저장하지 않고 매번 센다.

- [ ] **Step 1: 테스트**
  - A가 B를 팔로우하면 B 프로필의 `followers`가 1, `following`이 true다.
  - 같은 요청을 두 번 보내도 1이다.
  - 언팔로우하면 0이다.
  - 자기 팔로우는 400이다.
  - `notify_new_follower`가 켜져 있으면 `push_messages`가 1건이고, 꺼져 있으면(기본) 0건이다.
  - 비공개, 숨김 템플릿은 프로필 숫자와 목록에서 빠진다.
  - A가 탈퇴하면 B의 `followers`가 0이고, A의 댓글이 지워진다.
- [ ] **Step 2: 구현 후 테스트와 타입 검사 통과**
- [ ] **Step 3: 커밋** `feat(server): follows and author profiles`

### Task 3: 서버 — 댓글, 차단, 신고, viewer filter

**Files:**
- Create: `server/src/community/viewer.ts`, `server/test/comments-blocks-reports.test.ts`
- Modify: `server/src/routes/community.ts`, `server/src/routes/catalog.ts`, `server/src/routes/routines.ts`(start에도 filter 적용)

**Interfaces:**
- Produces:
  - `viewerFilter(alias: {template?: string, comment?: string, author: string}, meParam: string): string`. SQL 조각을 돌려준다. 예: `and not exists (...)`.
  - `GET /v1/templates/:id/comments?cursor=` → `{comments: [{id, userId, nickname, color, body, createdAt, mine}], nextCursor}`(최신순, 30개)
  - `POST /v1/templates/:id/comments {body}` → 201 `{id}`
  - `DELETE /v1/comments/:id`(내 것만, 아니면 404)
  - `PUT`/`DELETE /v1/users/:id/block`
  - `GET /v1/me/blocks` → `[{id, nickname, color, blockedAt}]`
  - `POST /v1/reports {targetType, targetId, reason, detail?}`
  - 템플릿 상세에 `comments`(보이는 댓글 수)를 추가한다.

**규칙**
- 댓글은 공개되고 숨겨지지 않은 템플릿에만 달 수 있다(아니면 404).
- 금칙어에 걸린 댓글은 422 `body`다.
- 템플릿 작성자의 `notify_comment`가 켜져 있고 댓글 쓴 사람이 작성자가 아니면 `comment` 푸시를 넣는다.
  - 제목 `<루틴 이름>`, 본문 `<닉네임>: <댓글 앞 60자>`
  - `link {type:'template', id}`
- 차단하면 내가 그 사람을 팔로우한 기록도 지운다.
- `viewerFilter`를 적용하는 곳: 허브 목록, 검색, 상세, 시작, 댓글 목록, 댓글 수, Task 2의 프로필과 프로필 루틴 목록. Task 2의 임시 조건은 이 함수로 바꾼다.
- 신고 대상이 없거나 이미 보이지 않으면 404다.

- [ ] **Step 1: 테스트**
  - 댓글을 쓰고, 목록에서 보고, 내 댓글만 지운다. 300자를 넘는 댓글은 400, 금칙어는 422다.
  - 푸시 대기열에 넣는 조건과 넣지 않는 조건(내 루틴에 내가 단 댓글)을 확인한다.
  - B를 차단한 A에게 B의 템플릿이 허브 목록, 검색, 상세(404), 프로필(404)에서 모두 보이지 않는다. B의 댓글도 보이지 않는다.
  - 차단을 풀면 다시 보인다.
  - 이미 시작한 A의 사본은 `active` 그대로다.
  - 템플릿을 신고하면 신고자에게만 숨겨지고 다른 사용자에게는 보인다.
  - 사용자를 신고하면 차단과 같은 효과다.
  - 같은 신고를 두 번 하면 1건이다.
  - 자기 신고는 400이다.
- [ ] **Step 2: 구현 후 테스트와 타입 검사 통과**
- [ ] **Step 3: 커밋** `feat(server): comments, blocks, reports and viewer filter`

### Task 4: 서버 — 관리자 API, 운영 조치, 이의 제기, 정지

**Files:**
- Create: `server/src/routes/admin.ts`, `server/src/community/moderation.ts`, `server/test/moderation.test.ts`
- Modify: `server/src/config.ts`(`adminApiKey`), `server/src/app.ts`, 정지 검사가 들어갈 쓰기 경로(`creation.ts`, `community.ts`), `deploy/helm/nextick/templates/_helpers.tpl`과 `values.yaml`(시크릿의 `ADMIN_API_KEY`, `optional: true`), `docs/runbooks/deploy-k8s.md`(관리자 키 만들기와 쓰는 법)

**Interfaces:**
- Produces:
  - 관리자 경로는 헤더 `x-admin-key`가 설정값과 같아야 한다. 비교에는 `crypto.timingSafeEqual`을 쓴다. 설정이 비어 있으면 모든 관리자 경로가 404다.
  - `GET /admin/reports?status=open|all` → 대상별로 묶은 신고 목록(대상 요약, 신고 수, 사유별 수, 최근 신고 시각)
  - `POST /admin/templates/:id/hide {reason}`
  - `POST /admin/comments/:id/hide {reason}`
  - `POST /admin/users/:id/suspend {reason}`
  - `POST /admin/users/:id/unsuspend`
  - `GET /admin/appeals` → 미처리 이의 제기 목록
  - `POST /admin/actions/:id/resolve {resolution: 'upheld'|'reverted'}`
  - `GET /v1/me/actions` → 내가 받은 조치 목록 `[{id, targetType, targetId, targetName, action, reason, createdAt, appeal, appealedAt, resolution}]`
  - `POST /v1/me/actions/:id/appeal {text}`

**규칙**
- 숨김과 정지는 한 트랜잭션에서 처리한다.
  1. 조치 기록을 남긴다.
  2. 대상 신고들에 `resolved_at`을 채운다.
  3. 작성자에게 `moderation` 푸시를 넣는다.
     - 루틴: 제목 `운영 정책 안내`, 본문 `<루틴 이름> 루틴이 운영 정책에 따라 숨겨졌어요. 내 정보 > 내가 올린 루틴에서 사유를 볼 수 있어요.`, `link {type:'my_templates'}`
     - 댓글: 본문 `내 댓글이 운영 정책에 따라 숨겨졌어요. 사유: <reason>`, `link {type:'template', id}`
     - 정지: 본문 `운영 정책에 따라 계정 이용이 제한됐어요. 사유: <reason>`, `link {type:'none'}`
- 루틴을 숨기면 사본을 중단한다(Global Constraints 참조).
- `reverted`로 처리하면 다음 일을 한다.
  - `hidden_at`과 `suspended_at`을 비운다.
  - 중단된 사본은 다시 시작하지 않는다. 사용자는 히스토리에서 `다시 하기`로 시작한다.
- 이의 제기는 조치 하나당 한 번이다(두 번째는 409). 이미 처리된 조치에는 할 수 없다(409).
- 정지 검사 대상은 Global Constraints의 쓰기 경로 전부다(403 `suspended`). 공용 함수 `assertActive(c, userId)`로 만든다.
- 보관:
  - 워커가 하루 한 번 `reports`와 `moderation_actions` 중 `resolved_at < now() - interval '6 months'`인 행을 지운다.
  - 이 정리 함수는 `purgeResolved(pool, now)`로 내보낸다. 실제로 하루 한 번 부르는 일은 Task 5가 워커에 붙인다.

- [ ] **Step 1: 테스트**
  - 키 없음, 잘못된 키, 빈 설정은 모두 404다.
  - 루틴을 숨기면 다음이 확인된다.
    - 허브에서 사라진다.
    - 사본은 `stopped`가 되고 pending 알림은 `cancelled`가 된다.
    - sent 알림의 완료 기록은 남는다.
    - 작성자 푸시가 1건 들어간다.
    - `GET /v1/me/actions`에 나온다.
  - 이의 제기는 두 번째에 409다.
  - `reverted` 뒤에 허브에 다시 보인다.
  - 정지된 사용자는 쓰기 경로 6개(댓글, 공개 저장, 공유, 좋아요, 팔로우, 신고)에서 모두 403이고, `GET /v1/routines`는 200이다.
  - `purgeResolved`는 6개월이 지난 처리 완료 기록만 지운다.
- [ ] **Step 2: 구현 후 테스트와 타입 검사 통과**
- [ ] **Step 3: 커밋** `feat(server): admin moderation, action notices, appeals and suspension`

### Task 5: 서버 — 커뮤니티 푸시 발송, 알림 설정 반영, 팔로워 새 루틴 알림

**Files:**
- Modify: `server/src/push/worker.ts`, `server/src/push/payload.ts`, `server/src/routines/create.ts`(공개 저장 때 알림 넣기)
- Create: `server/src/push/messages.ts`(Task 2에 있으면 수정), `server/test/community-push.test.ts`, `server/test/dnd.test.ts`

**Interfaces:**
- Consumes: Task 1~4의 `push_messages`, `enqueuePush`, `purgeResolved`
- Produces:
  - `runOnce` 결과에 `messages: number`를 추가한다.
  - 커뮤니티 푸시 페이로드: `{aps: {alert: {title, body}, sound: 'default'}, link}`. 카테고리와 버튼은 없다.

**규칙**
- 워커 순서: 루틴 알림, 커뮤니티 푸시, 하루 한 번 `purgeResolved`. 마지막 실행 날짜는 메모리에 두고, 시작할 때 한 번 실행한다.
- 커뮤니티 푸시는 행 하나를 자기 트랜잭션에서 처리한다. 재시도와 기기 무효 처리는 루틴 알림과 같은 규칙이다. 24시간이 지난 대기 행은 `cancelled`다.
- 방해 금지:
  - 보낼 때 사용자 시간대의 현재 시각이 방해 금지 구간 안이면 보내지 않고 `next_attempt_at`과 `deferred_until`을 구간 끝 시각으로 옮긴다.
  - 구간이 자정을 넘는 경우(1320~420)도 처리한다.
  - 루틴 알림의 6시간 만료와 APNs 만료는 `coalesce(deferred_until, send_at)`부터 센다.
- `notify_routine`이 꺼져 있으면 루틴 알림은 APNs로 보내지 않는다.
  - 행은 `status='sent'`, `sent_at=now`, `last_error='muted'`로 닫는다.
  - 이렇게 해야 앱에서 그 단위를 체크할 수 있고 목록형 재계획이 그 행을 "쓴 것"으로 본다.
- 팔로워 새 루틴 알림:
  - 템플릿이 처음 공개될 때 한 번 보낸다. 해당 경우는 공개 저장, 공유, Task 6의 공개 전환이다.
  - `announced_at`이 null일 때만 보내고, 보낸 뒤 채운다.
  - 받는 사람은 작성자를 팔로우하고 `notify_follow_new`가 켜져 있으며 작성자를 차단하지 않은 사용자다.
  - 제목 `<닉네임>님의 새 루틴`, 본문 `<이모지> <루틴 이름>`, `link {type:'template', id}`
  - 공용 함수 `announceTemplate(c, templateId)`로 만든다.

- [ ] **Step 1: 테스트**
  - 대기 메시지가 가짜 APNs(`test/helpers.ts`의 h2 서버)로 나가고 `sent`가 된다.
  - 기기가 없으면 `failed`다.
  - 방해 금지 1320~420, 시간대 `Asia/Seoul`에서 다음이 확인된다.
    - 23:00 KST 루틴 알림은 07:00 KST로 미뤄진다.
    - 07:00에 보내면 만료되지 않고 `sent`다.
    - 12:00 알림은 바로 나간다.
  - `notify_routine`이 꺼져 있으면 APNs 호출 0회, `sent`, `muted`다.
  - 공개 저장 때 팔로워 2명 중 알림을 켠 1명에게만 들어간다. 공개 전환을 다시 해도 추가로 들어가지 않는다.
- [ ] **Step 2: 구현 후 전체 테스트와 타입 검사 통과**
- [ ] **Step 3: 커밋** `feat(server): community pushes, quiet hours and new-routine announcements`

### Task 6: 서버 — 내가 올린 루틴(㊲)과 내 데이터 받기

**Files:**
- Modify: `server/src/routes/creation.ts`, `server/src/routes/me.ts`
- Create: `server/test/my-templates-export.test.ts`

**Interfaces:**
- Consumes: Task 4 `assertActive`, Task 5 `announceTemplate`, 4단계 `parseTemplateInput`/`saveTemplate`
- Produces:
  - `GET /v1/me/templates` → `[{...Summary, published, hidden, actionId?, comments}]`(최신순, 숨긴 것 포함)
  - `PATCH /v1/templates/:id {published}`
  - `PUT /v1/templates/:id`: 전체 수정. 본문은 `POST /v1/templates`와 같다.
  - `DELETE /v1/templates/:id`
  - `GET /v1/me/export`

**규칙**
- 모두 작성자 본인만 할 수 있다. 남의 것이나 없는 템플릿은 404다.
- 숨긴 템플릿은 수정, 공개 전환, 삭제 모두 409 `hidden`이다.
- 공개 전환과 공개 상태 저장은 금칙어 검사(422)와 정지 검사(403)를 거친다. 처음 공개될 때 `announceTemplate`을 부른다.
- 전체 수정은 템플릿 행과 항목을 바꾼다. 이미 시작한 사본은 바뀌지 않는다(사본 원칙). 다운로드, 좋아요, 댓글은 유지된다.
- 삭제는 템플릿 행을 지운다.
  - 사본은 `routines.template_id`가 null이 되고 계속 진행된다.
  - 댓글, 좋아요, 항목은 cascade로 지워진다.
  - 다른 템플릿의 `origin_template_id`는 null이 된다.
- 내보내기:
  - `Content-Disposition: attachment; filename="nextick-export.json"`
  - JSON `{exportedAt, profile: {nickname, bio, createdAt}, settings, routines: [... items, deliveries(sendAt, status), completions], templates: [...], comments: [...], following: [nickname], blocks: [nickname], likes: [templateId]}`
  - 토큰, 기기 토큰, 공급자 ID는 넣지 않는다.

- [ ] **Step 1: 테스트**
  - 목록에 공개, 비공개, 숨김 세 상태가 다 나오고 숨긴 것에는 `actionId`가 있다.
  - 비공개를 공개로 바꾸면 허브에 보이고 알림이 1회 들어간다.
  - 금칙어 이름은 422다.
  - 남의 템플릿은 404다.
  - 숨긴 템플릿은 409다.
  - 전체 수정 뒤 상세가 바뀌고 기존 사본의 단계는 그대로다.
  - 삭제 뒤 사본이 `active`이고 `template_id`가 null이다.
  - 내보내기에 루틴, 완료 기록, 댓글, 팔로잉, 차단이 들어 있다. `apns_token`, `refresh`, `provider_user_id` 문자열은 없다.
- [ ] **Step 2: 구현 후 테스트와 타입 검사 통과**
- [ ] **Step 3: 커밋** `feat(server): manage my templates and export my data`

### Task 7: NextickKit — 커뮤니티 모델과 API

**Files:**
- Create: `ios/NextickKit/Sources/NextickKit/CommunityModels.swift`, `ios/NextickKit/Tests/NextickKitTests/CommunityModelsTests.swift`
- Modify: `APIClient.swift`, `RoutineModels.swift`(Summary와 Detail에 `authorId`, Detail에 `comments`), `Models.swift`(`Me`에 `bio`, `color`, `followers`, `following`)

**Interfaces:**
- Produces:
  - 모델:
    - `Comment(id, userId, nickname, color, body, createdAt: Date, mine)`
    - `CommentPage(comments, nextCursor)`
    - `Profile(id, nickname, bio, color, routines, followers, downloads, following, templates: [TemplateSummary])`
    - `FollowingUser(id, nickname, color, routines)`
    - `BlockedUser(id, nickname, color, blockedAt: Date)`
    - `ReportReason`: `abuse`, `spam`, `falseInfo = "false_info"`, `copyright`, `other`. 표시 문구는 Global Constraints의 ㉘ 사유와 같다.
    - `ReportTarget(type: template|comment|user, id)`
    - `NotificationSettings(notifyRoutine, dnd: QuietHours?, notifyFollowNew, notifyComment, notifyNewFollower, timeZone)`
    - `QuietHours(start, end)`
    - `MyTemplate(summary 필드 + published, hidden, actionId, comments)`
    - `ModerationAction(id, targetType, targetId, targetName, action, reason, createdAt, appeal, appealedAt, resolution)`
    - `PushLink`: `template(id)`, `user(id)`, `myTemplates`, `none`. userInfo `link`에서 해독한다.
  - `APIClient` 메서드(이름 고정):
    - `comments(templateId:cursor:)`, `postComment(templateId:body:)`, `deleteComment(id:)`
    - `profile(userId:)`, `setFollow(userId:following:)`, `following()`
    - `setBlock(userId:blocked:)`, `blocks()`
    - `report(_ target: ReportTarget, reason:detail:)`
    - `updateProfile(nickname:bio:color:)`
    - `settings()`, `updateSettings(_:)`
    - `myTemplates()`, `setPublished(templateId:published:)`, `updateTemplate(id:_ request: CreateTemplateRequest)`, `deleteTemplate(id:)`
    - `myActions()`, `appeal(actionId:text:)`
    - `exportData() -> Data`
  - `APIError.http`는 `suspended`, `banned_word`, `hidden` 코드를 기존 방식으로 실어 나른다.
  - `RelativeTime.format(_ date: Date, now: Date) -> String`:
    - 1분 미만: `방금`
    - 1시간 미만: `N분 전`
    - 24시간 미만: `N시간 전`
    - 7일 미만: `N일 전`
    - 5주 미만: `N주 전`
    - 그 외: `YYYY.MM.DD`

- [ ] **Step 1: 테스트**
  - 서버 JSON 예시로 모델을 해독한다.
  - `PushLink`를 네 경우와 알 수 없는 type(→ `none`)으로 해독한다.
  - `RelativeTime` 경계값: 59초, 59분, 23시간, 6일, 34일, 35일.
- [ ] **Step 2: `swift test` 통과, 앱과 워치 빌드 통과**(기존 호출부 수정 포함)
- [ ] **Step 3: 커밋** `feat(kit): community models and API`

### Task 8: 앱 — 댓글(⑪), 신고·차단 메뉴(⑫), 신고 사유(㉘)

**Files:**
- Create: `ios/NextickApp/Community/CommentsView.swift`, `ReportSheet.swift`, `CommunityMenu.swift`
- Modify: `ios/NextickApp/Hub/TemplateDetailView.swift`, `ios/NextickApp/Localizable.xcstrings`, `ios/NextickApp/Design/SampleData.swift`

**화면**
- ⑦ 상세에 `댓글 N ›` 줄을 넣는다. 누르면 ⑪로 간다.
- ⑦ 상단 `•••` 메뉴: `🚩 루틴 신고`, `🚫 이 사용자 차단`. 공식 루틴과 내 루틴에는 메뉴가 없다.
- ⑪ 댓글:
  - 제목 `댓글 N`.
  - 행은 첫 글자 동그라미(프로필 색), 닉네임, 상대 시간, 본문, `•••`로 이뤄진다.
  - 아래쪽에 입력 칸 `댓글을 남겨 주세요`와 `등록`이 있다.
  - 스크롤하면 다음 쪽을 불러온다.
  - 닉네임이나 동그라미를 누르면 ⑬으로 간다(Task 9).
- ⑫ `•••` 확인 시트:
  - 남의 댓글: `🚩 댓글 신고`, `🚫 이 사용자 차단`, `취소`
  - 내 댓글: `삭제`, `취소`
- ㉘ 신고 시트:
  - `취소` / `신고하기` / `보내기`.
  - 사유 5개 중 하나를 체크한다. `자세한 내용 (선택)` 칸(500자)이 있다.
  - 안내 `신고한 콘텐츠는 내 화면에서 바로 숨겨져요.`
  - 보내면 시트를 닫고 대상을 화면에서 바로 뺀다. 댓글이면 목록에서 빼고, 루틴이나 사용자면 상세를 닫고 허브를 새로 불러온다.
- 차단:
  - 확인 창 `<닉네임>님을 차단할까요?` / `차단한 사용자의 루틴과 댓글은 보이지 않아요.`
  - 버튼 `차단`, `취소`.
  - 차단하면 신고와 같은 방식으로 화면에서 뺀다.
- 오류:
  - 422 금칙어: 입력 칸 아래에 `부적절한 표현이 있어요. 고쳐서 다시 저장해 주세요.`
  - 403 정지: 알림 `운영 정책으로 이용이 제한된 계정이에요.`
  - 그 밖: `잠시 후 다시 시도해 주세요.`

- [ ] **Step 1: 구현, 미리보기(댓글 있음, 빈 목록, 내 댓글 메뉴)**
- [ ] **Step 2: 앱 빌드 통과**
- [ ] **Step 3: 커밋** `feat(ios): comments, report and block`

### Task 9: 앱 — 작성자 프로필(⑬), 팔로잉(㊳), 차단 목록(㊴)

**Files:**
- Create: `ios/NextickApp/Community/ProfileView.swift`, `FollowingView.swift`, `BlockedUsersView.swift`, `ios/NextickApp/Design/Avatar.swift`(첫 글자와 색 0~7 팔레트. 시안 C 색에서 고른다)
- Modify: `ios/NextickApp/Hub/HubView.swift`, `ios/NextickApp/Hub/TemplateDetailView.swift`(작성자 이름을 누르면 ⑬. 공식과 탈퇴한 사용자는 누를 수 없다), `Localizable.xcstrings`

**화면**
- ⑬ 프로필:
  - `‹ 뒤로`와 `•••`(`🚩 사용자 신고`, `🚫 이 사용자 차단`)
  - 큰 동그라미, 닉네임, 소개
  - `N루틴 · N팔로워 · N다운로드`. 숫자는 `RoutineFormat.compactCount`로 쓴다.
  - `팔로우` / `팔로잉` 버튼은 낙관적으로 바꾸고, 실패하면 되돌린다.
  - 그 아래에 루틴 카드 목록이 있다. 카드를 누르면 ⑦로 간다.
  - 내 프로필이면 버튼과 메뉴가 없다.
- ㊳ 팔로잉: 행은 동그라미, 닉네임, `루틴 N개`, `팔로잉` 버튼이다. 버튼을 누르면 언팔로우하고 행은 남긴다(다시 누르면 팔로우). 행을 누르면 ⑬으로 간다.
- ㊴ 차단 목록: 행은 동그라미, 닉네임, `YYYY.MM.DD 차단`, `해제`다. 해제하면 행이 사라진다. 아래에 안내 문구가 있다.

- [ ] **Step 1: 구현, 미리보기**
- [ ] **Step 2: 앱 빌드 통과**
- [ ] **Step 3: 커밋** `feat(ios): author profile, following and blocked users`

### Task 10: 앱 — 내 정보(㉞), 프로필 수정(㉟), 알림 설정(㊱), 자료 출처(㊵), 탈퇴(㊶), 내 데이터 받기

**Files:**
- Create: `ios/NextickApp/Account/ProfileEditView.swift`, `NotificationSettingsView.swift`, `SourcesView.swift`, `PrivacyView.swift`, `DeleteAccountView.swift`
- Modify: `ios/NextickApp/Account/MyInfoView.swift`(기존 `NicknameView`는 ㉟로 대신하고 지운다), `SessionStore.swift`(필요한 경우), `Localizable.xcstrings`

**화면**
- ㉞ 내 정보:
  - 맨 위 줄: 동그라미, 닉네임, `팔로워 N · 팔로잉 N ›`. 누르면 ㉟로 간다.
  - 그 아래 줄 순서:
    1. `내가 올린 루틴 N ›`(Task 11)
    2. `팔로잉 N ›`(㊳)
    3. `차단한 사용자 N ›`(㊴)
    4. `알림 설정 ›`
    5. `Watch 연결 상태`(`연결됨` / `연결 안 됨`. `WCSession`의 `isPaired && isWatchAppInstalled`)
    6. `약관 · 개인정보 ›`
    7. `자료 출처 · 문의하기 ›`
    8. `로그아웃`
    9. `회원 탈퇴`
  - 로그인 방식 줄은 ㉟의 `연결된 계정`으로 옮긴다.
- ㉟ 프로필 수정:
  - `취소` / `프로필 수정` / `저장`.
  - 동그라미와 `색상 변경`(8색 중 선택), `닉네임`(기존 규칙과 문구 `2~12자, 한글·영문·숫자`), `소개`(60자), `연결된 계정`(`카카오 연결됨` 등).
  - 오류는 409 `이미 쓰는 닉네임이에요`, 422 금칙어 문구, 400 기존 닉네임 오류 문구로 보여 준다.
- ㊱ 알림 설정:
  - 섹션 `루틴`: `루틴 알림` 토글, `방해 금지 시간`(켜기 토글과 시작·끝 시각 선택, 기본 오후 10시 ~ 오전 7시).
  - 섹션 `커뮤니티`: 토글 3개.
  - 아래 안내 문구.
  - 바꿀 때마다 `updateSettings`를 보내고 `timeZone`에 `TimeZone.current.identifier`를 함께 보낸다. 실패하면 토글을 되돌린다.
  - 앱이 켜질 때 `timeZone`이 서버 값과 다르면 한 번 보낸다.
- `약관 · 개인정보`:
  - `이용약관`, `개인정보처리방침`은 `https://breadlab.ai/nextick/terms/`, `/privacy/`를 연다.
  - `내 데이터 받기`는 `exportData()` 결과를 임시 파일 `nextick-export.json`으로 저장해 공유 시트를 연다.
- ㊵ 자료 출처: 시안 문구 두 줄. `공식 데이터 제공처` 줄은 6단계에서 채우므로 지금은 만들지 않는다. `문의하기`는 `운영자에게 메일 보내기 ›`이고 `mailto:nextick.support@gmail.com`을 연다.
- ㊶ 회원 탈퇴: 기존 확인 알림을 시안 화면(🥲, 제목, 4줄, `탈퇴하기`, `취소`)으로 바꾼다. 동작은 기존 `deleteAccount()` 그대로다.

- [ ] **Step 1: 구현, 미리보기**
- [ ] **Step 2: 앱과 워치 빌드 통과**
- [ ] **Step 3: 커밋** `feat(ios): my info, profile edit, notification settings, sources, export`

### Task 11: 앱 — 내가 올린 루틴(㊲), 사유 보기와 이의 제기, 푸시 링크

**Files:**
- Create: `ios/NextickApp/Account/MyTemplatesView.swift`, `ActionReasonView.swift`
- Modify:
  - `ios/NextickApp/Create/CreateFlowView.swift`, `CreateStore.swift`: 템플릿 수정 모드. `TemplateDetail`을 받아 채우고, 저장할 때 `updateTemplate`를 부르며, 시작 시트는 열지 않는다.
  - `ios/NextickApp/AppDelegate.swift`, `SessionStore.swift`: 푸시 `link` 처리.
  - `Localizable.xcstrings`

**화면**
- ㊲ 내가 올린 루틴:
  - 제목 줄 `＋`는 만들기를 연다.
  - 행은 이모지, 이름, 상태 줄(Global Constraints 문구 3가지), `•••`로 이뤄진다.
  - `•••` 메뉴는 `수정`, `공개로 전환` / `비공개로 전환`, `삭제`다. 숨긴 행에는 `사유 보기`만 있다.
  - 삭제 확인: `루틴을 삭제할까요?` / `이미 시작한 사람의 루틴은 계속 진행돼요.`
- 사유 보기:
  - 조치 사유, 날짜, `이의 제기` 버튼이 있다.
  - 이의 제기 화면은 입력 칸(1000자)과 `보내기`로 이뤄진다. 보낸 뒤에는 `이의 제기를 보냈어요. 검토 후 알려 드려요.`를 보여 주고 버튼을 감춘다.
  - 처리된 조치는 `유지됐어요` / `복구됐어요`로 표시한다.
- 푸시 링크(`PushLink`): 알림을 누르면 앱이 해당 화면을 연다.
  - `template`: 허브 탭의 ⑦
  - `user`: ⑬
  - `myTemplates`: 내 정보 탭의 ㊲
  - 루틴 알림의 기존 처리는 그대로 둔다.
- **확인 문서** `docs/runbooks/community-device-check.md`:
  - 틀은 3·4단계 런북과 같다.
  - 확인 항목 10개:
    1. 댓글 쓰기·삭제
    2. 금칙어 댓글 거절
    3. 다른 계정 차단 → 허브·검색·댓글에서 사라짐 → 해제
    4. 루틴 신고 → 내 화면에서 사라짐, 다른 계정에는 보임
    5. 팔로우 → 상대가 새 루틴 공개 → 푸시 → 누르면 ⑦
    6. 댓글 푸시 → 누르면 ⑦
    7. 방해 금지 시간에 걸린 루틴 알림이 끝 시각에 옴
    8. 관리자 API로 숨김 → 사본 ㉗ 중단 표시, 작성자 푸시 → ㊲ 사유 보기 → 이의 제기 → 관리자 `reverted` → 허브 복귀
    9. 내 데이터 받기 파일 열림
    10. 프로필 색·소개 수정이 ⑬에 반영
  - 관리자 API 호출 예시(`curl -H "x-admin-key: $ADMIN_API_KEY"`)를 넣고, 키 값은 쓰지 않는다.
- **빌드 번호:** `ios/project.yml`의 `CURRENT_PROJECT_VERSION`을 5로 올린다.

- [ ] **Step 1: 구현, 미리보기**
- [ ] **Step 2: 앱과 워치 빌드 통과**
- [ ] **Step 3: 커밋** `feat(ios): my templates, action reasons and appeals, push links; community device check`

---

## 끝난 뒤 (사용자 동의 후)

- 병합과 푸시. 서버를 배포하면 운영 DB에 마이그레이션 006이 적용된다.
- 관리자 키를 만들어 `nextick-secrets`에 `ADMIN_API_KEY`로 넣는다(`deploy-k8s.md` 참조).
- TestFlight 1.0 (5).
- 6단계 설계 보강과 계획을 쓴 뒤 6단계를 구현한다. 4·5·6단계 기기 확인은 그 다음에 한 번에 한다.
