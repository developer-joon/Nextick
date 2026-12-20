# Nextick 4단계: 루틴 만들기·허브 공유 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 사용자가 기준 날짜형·주기형·목록형 루틴을 직접 만들어 바로 시작하고, 원하면 허브에 공개한다. 진행 중인 내 루틴도 허브에 공유할 수 있다. 허브에서는 좋아요를 누르고, 더 잘 찾아지는 검색을 쓴다. 공개되는 글은 금칙어 필터를 먼저 거친다.

**Architecture:** 만든 루틴은 3단계의 `templates`에 작성자 템플릿으로 저장한다. 공개하지 않으면 `published = false`라서 작성자에게만 보인다. 저장 직후 앱이 3단계 시작 화면을 열어 내 루틴(사본)을 만든다. 그래서 시작, 일정 계산, 발송은 3단계 경로를 그대로 쓴다. 공유(⑧)는 내 루틴에서 날짜와 완료 기록을 뺀 새 공개 템플릿을 만든다. 목록형 항목은 형식별 칸(`fields`)으로 저장하고, 알림 제목·본문은 서버가 칸에서 만든다. 금칙어 검사는 순수 함수 하나로 만들어 공개 경로(만들기 공개, 공유)가 모두 쓴다. 5단계 댓글도 같은 함수를 쓴다.

**Tech Stack:** 서버 TypeScript, Fastify 5, pg, vitest, luxon. iOS 18 / watchOS 11, SwiftUI, Swift Package `NextickKit`, XcodeGen. 새 의존성은 없다.

**Spec:** `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md`
- 4장 핵심 개념: 일정 3종, 버튼 문구, 보내는 방식
- 5장 화면: ⑥ ⑦ ⑧ ⑰~⑲ ㉚~㉜ ㊸ ㊹ ㊺
- 6장: 목록 입력, 허브와 커뮤니티, 앱스토어 심사 대응의 "공개는 즉시, 금칙어 필터가 먼저 거른다"

화면 시안은 `docs/superpowers/specs/mockups/2026-11-01-nextick/03-routine-types-and-publish.html`이고, 전체 시안은 `00-all-screens.html`의 "4. 루틴 만들기 · 공유"다. 3단계 계획 `docs/superpowers/plans/2026-12-20-nextick-routines-core.md`에서 미뤄 둔 "목록형 수정 때 항목이 빠질 수 있음"도 이 계획에서 처리한다(Task 5).

## 전체 로드맵 위치

이 계획은 4단계다(3단계 계획의 로드맵 표).
- **이 단계에 넣지 않는 것**
  - 5단계: 댓글, 팔로우, 신고·차단, ㊲ 내가 올린 루틴 관리, 숨김·중단 처리
  - 6단계: ⚡ 공식 데이터 연결(㉚의 ⚡ 표시, ㉜의 "공식 데이터"·"알림 상세" 줄, ⑳)
  - 7단계: ㉙ 작성 가이드, 광고
- **넣지 않는 부분의 화면 처리:** 해당 줄은 화면에 만들지 않는다. 자리도 비워 두지 않는다.

## Global Constraints

- **서버 테스트:** 항상 `server/`에서 `npx vitest run`으로 돌린다. 실제 PostgreSQL(`TEST_DATABASE_URL`, 기본 `postgres://nextick:nextick@localhost:54329/nextick_test`)을 쓴다.
- **마이그레이션:** 새 마이그레이션은 `server/migrations/005_creation.sql` 하나에 넣는다. 001~004는 고치지 않는다.
- **비밀값:** .p8과 토큰은 커밋하지 않는다. 개인 이메일을 문서에 쓰지 않는다.
- **앱 문자열과 지원 버전:** 앱 문자열은 한국어이고 String Catalog(`Localizable.xcstrings`)로 관리한다. iOS 최소 18, watchOS 11.
- **디자인:** 시안 C(다크 테마 컬러 카드)를 따른다. 새로 창작하지 않는다.
- **넣지 않는 기능:** 광고, 공식 데이터(⚡), 작성 가이드, 댓글, 신고는 넣지 않는다.
- **완료 문구:** 아무것도 정하지 않으면 버튼 문구는 `완료`다. 기준 날짜형은 단계별 문구(㉜)가 루틴 기본 문구를 덮어쓴다.
- **목록형 기본값:** 보내는 방식은 `each`(항목마다 알림)와 `bundle`(하루 한 번 묶음)이다. 같은 날 간격 기본값은 30분이다.
- **목록 형식과 칸 이름:**
  - 형식 4개는 `vocab`(🔤 단어장: 단어, 뜻, 예문), `sentence`(💬 문장: 문장, 설명), `exercise`(💪 운동: 운동, 횟수), `custom`(✏️ 직접: 칸 이름 1~3개)다.
  - 필수 칸은 vocab이 단어·뜻, 나머지 형식은 첫 칸이다.
- **목록 입력:** 사용자에게 구분 기호를 직접 쓰게 하지 않는다. 붙여넣기는 탭, `|`, 쉼표를 자동으로 인식하고, 빈 값과 중복만 표시해서 고치게 한다. 파일 업로드는 없다.
- **공개 시점:** 공개는 즉시 된다(사전 심사 없음). 공개 경로에서 금칙어가 있으면 422 `banned_word`로 거절한다. 공개하지 않는 저장에는 금칙어 검사를 하지 않는다.
- **공유 범위:** 공유하면 단계, D-day 간격, 주기, 문구, 항목만 올라간다. 내 날짜, 알림 시간, 체크 기록은 올라가지 않는다.
- **원작자와 출처:** 받은 루틴을 다시 공유하면 원작자를 표시한다. 자료 출처(`source_note`)는 사본에도 유지한다.
- **정렬과 인기:** 정렬은 인기순(다운로드 수)과 최신순이다. 좋아요와 다운로드 수를 보여 준다.
- **사본 원칙:** 내 루틴은 템플릿의 사본이다. 템플릿이 바뀌어도 진행 중인 내 루틴은 바뀌지 않는다(3단계 규칙 유지).
- **입력 상한(422가 아닌 400 `invalid_template`):**
  - 이름 1~40자, 설명 500자 이하, 자료 출처 200자 이하
  - 기준 날짜 이름 1~20자, 버튼 문구 1~20자
  - 단계·항목 제목 1~100자, 본문 500자 이하, 목록 칸 하나 200자 이하
  - 단계 1~100개, 목록 항목 1~1000개, `offsetDays` 0~3650
  - 주기 간격 1~365, 횟수 1~1000, 하루 개수 1~100
- **앱 화면 문구:** 시안 문구를 그대로 쓴다.
  - ⑰: `언제 알릴까요?`, `가져온 사람은 날짜와 알림 시간만 넣으면 시작할 수 있어요.`
  - ⑲: `허브에 공개`, `내 날짜와 체크 기록은 올라가지 않아요. 저작권을 침해한 루틴은 신고로 내려갈 수 있어요.`
  - ⑧: `내 날짜·체크 기록은 공유되지 않고, 단계와 D-day 간격만 올라가요.`
  - ㊺: `메모나 엑셀에서 복사해 붙여넣으면 칸을 알아서 나눠요.`, `뜻이 비어 있어요`(칸 이름에 맞춰 `<칸>이 비어 있어요`), `중복이에요`

## Review Focus

1. **예문에 쉼표가 든 붙여넣기:** 쉼표로 나눌 때 칸 수보다 조각이 많으면, 넘친 조각은 마지막 칸에 쉼표로 다시 이어 붙인다. 예문이 잘리거나 줄이 오류로 표시되면 안 된다. → Task 6 테스트.
2. **공개하지 않은 루틴:** 다른 사용자에게는 허브 목록, 검색, 상세, 시작이 모두 404이거나 보이지 않는다. 작성자는 상세를 보고 시작할 수 있다. → Task 2 테스트.
3. **금칙어 오탐과 우회:** `시발점`처럼 정상 단어 안에 든 경우는 통과한다(허용 목록). `씨 발`, `씨.발`처럼 공백이나 기호로 쪼갠 경우는 잡는다. → Task 1 테스트.
4. **목록형 진행 중 하루 개수·보내는 방식 변경:** 이미 보냈거나 완료한 항목은 다시 보내지 않는다. 아직 안 보낸 항목도 빠지지 않고 다음 발송일부터 이어서 간다. → Task 5 테스트.
5. **남에게 받은 루틴을 다시 공유:** 새 템플릿에 원작자 닉네임과 원본의 자료 출처가 남는다. 내 기준 날짜, 알림 시간, 완료 기록은 들어가지 않는다. → Task 3 테스트.

---

## 파일 구조

```text
server/migrations/005_creation.sql        템플릿 공개·출처·원본·목록 형식, 항목 칸, 좋아요
server/content/banned-words.txt           금칙어 (한 줄에 하나, 사용자 검수)
server/content/banned-allow.txt           금칙어 오탐 허용 단어 (예: 시발점)
server/src/content/filter.ts              금칙어 검사 (순수 함수 + 파일 로드)
server/src/routines/listText.ts           목록 형식 칸 → 알림 제목·본문
server/src/routines/create.ts             템플릿 만들기 검증·저장, 내 루틴 공유
server/src/routes/creation.ts             POST /v1/templates, POST /v1/routines/:id/share, 좋아요
server/src/routes/catalog.ts              (수정) 공개 필터, 좋아요 수, 검색 고도화, 상세 필드
server/src/routines/store.ts              (수정) 목록형 재계획, 시작 시 목록 형식 복사, 비공개 시작 권한
server/src/routines/schedule.ts           (수정) 묶음 단위 키를 날짜로
ios/NextickKit/Sources/NextickKit/CreationModels.swift   만들기·공유 요청, 목록 형식
ios/NextickKit/Sources/NextickKit/ListPaste.swift        붙여넣기 파서
ios/NextickApp/Create/                    ⑰ ㉚ ㉛ ⑱ ㉜ ㊹ ㊺ ⑲ 화면과 CreateStore
ios/NextickApp/Routine/ShareRoutineSheet.swift           ⑧
docs/runbooks/creation-device-check.md    실기기 확인 절차
```

---

### Task 1: 마이그레이션 005, 금칙어 필터, 목록 문구

**Files:**
- Create: `server/migrations/005_creation.sql`, `server/content/banned-words.txt`, `server/content/banned-allow.txt`, `server/src/content/filter.ts`, `server/src/routines/listText.ts`
- Modify: `server/Dockerfile`(이미 `COPY content`이면 변경 없음), `server/test/migrate.test.ts`
- Test: `server/test/filter.test.ts`, `server/test/list-text.test.ts`

**Interfaces:**
- Produces:
  - **스키마 `templates`에 추가**
    - `published boolean not null default true`: 기존 공식 템플릿은 공개 그대로
    - `source_note text not null default ''`
    - `origin_template_id uuid references templates(id) on delete set null`
    - `list_format text check (list_format in ('vocab','sentence','exercise','custom'))`
    - `list_columns text[]`
    - `likes int not null default 0`
  - **스키마 `template_items`·`routine_items`에 추가:** `fields text[] not null default '{}'`
  - **스키마 `routines`에 추가:** `list_format text`, `list_columns text[]`
  - **새 테이블:** `template_likes (user_id uuid references users(id) on delete cascade, template_id uuid references templates(id) on delete cascade, created_at timestamptz not null default now(), primary key (user_id, template_id))`
  - **인덱스:** `templates (published, hidden_at, downloads desc)`
  - **`filter.ts`**
    - `normalizeForFilter(s: string): string`: NFC로 맞추고 소문자로 바꾼 뒤, 글자(한글·영문)가 아닌 문자를 모두 지운다.
    - `findBannedWord(texts: Record<string, string | string[]>, lists?: { banned: string[]; allow: string[] }): { field: string } | null`
      - 각 값에서 허용 단어를 먼저 지운 다음, 정규화한 문자열에 금칙어(정규화본)가 들어 있는지 본다.
      - 처음 걸린 키를 돌려준다. 배열 값이면 키 하나로 본다.
      - `lists`를 생략하면 `content/banned-*.txt`를 한 번 읽어 캐시한다. 빈 줄과 `#` 주석 줄은 무시한다.
  - **`listText.ts`:** `listItemText(format, fields: string[]): { title: string; body: string }`
    - vocab: 제목 `단어 · 뜻`, 본문은 예문 또는 `''`
    - sentence: 제목은 문장, 본문은 설명
    - exercise: 횟수가 있으면 제목 `운동 · 횟수`, 없으면 운동. 본문은 `''`
    - custom: 제목은 첫 칸, 본문은 나머지 비어 있지 않은 칸을 ` · `로 이은 것
    - 모든 칸은 trim한다.
  - **`listRequired(format): number`:** vocab 2, 나머지 1
  - **`LIST_COLUMNS`:** 형식별 칸 이름. vocab `['단어','뜻','예문']`, sentence `['문장','설명']`, exercise `['운동','횟수']`

- [ ] **Step 1: 실패하는 테스트**
  - **filter**
    - `findBannedWord({ name: '씨 발 루틴' }, L)` → `{ field: 'name' }`
    - `씨.발`과 `SIBAL`(목록에 `sibal`이 있을 때)도 잡힌다.
    - `{ name: '시발점 정리' }`는 허용 목록에 `시발점`이 있으면 `null`
    - `{ name: '정상', items: ['좋은 글', '씨발'] }` → `{ field: 'items' }`
    - 기본 파일 로드가 비어 있지 않다.
  - **listText:** 위 규칙의 형식별 예
    - `listItemText('vocab', ['deadline','마감 기한','The deadline is next Friday.'])` → `{ title: 'deadline · 마감 기한', body: 'The deadline is next Friday.' }`
    - `exercise` 칸 `['스쿼트','']` → `{ title: '스쿼트', body: '' }`
  - **migrate:** 005가 적용되고 기존 공식 템플릿의 `published`가 true다.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과(전체 스위트)**
  - `banned-words.txt`에는 한국어 욕설·비하어·성적 표현·도박/불법 광고 단어를 30~60개 넣는다. 맨 위 주석은 `# 운영자 검수 필요 — 한 줄에 하나, 공백·기호는 무시하고 비교`.
  - `banned-allow.txt`에는 `시발점`, `시발역`을 넣는다.
- [ ] **Step 5: 커밋** — `feat(server): creation schema, banned word filter, list item text`

### Task 2: 루틴 만들기 API와 비공개 템플릿 권한

**Files:**
- Create: `server/src/routines/create.ts`, `server/src/routes/creation.ts`
- Modify: `server/src/app.ts`(라우트 등록), `server/src/routes/catalog.ts`(공개 필터·작성자 예외), `server/src/routes/routines.ts`(시작 권한), `server/src/routines/store.ts`(`createRoutineFromTemplate`)
- Test: `server/test/templates-create.test.ts`

**Interfaces:**
- Consumes: Task 1 `findBannedWord`, `listItemText`, `listRequired`, `LIST_COLUMNS`.
- Produces:
  - **`POST /v1/templates`** → `201 { templateId }`
    - 공통 body:
      ```ts
      { kind: 'date'|'cycle'|'list', name, emoji?: string, categoryId, description?: string, sourceNote?: string,
        published: boolean, buttonLabel?: string /* 기본 '완료' */, ... }
      ```
    - date 추가 필드: `dateLabel`, `items: [{ title, body?, buttonLabel?: string|null, offsetDays }]`. 서버는 position을 받은 순서대로 매긴다.
    - cycle 추가 필드: `cycle: { unit: 'day'|'week'|'month', interval, count, title, body }`
    - list 추가 필드: `list: { format, columns?: string[] /* custom만, 1~3개 */, perDay, sendMode, items: [{ fields: string[] }] }`
    - 저장 규칙:
      - 목록 항목의 `title`·`body`는 `listItemText`로 만들어 `fields`와 함께 저장한다.
      - 프리셋 형식이면 `list_columns`에 `LIST_COLUMNS[format]`을, custom이면 받은 칸 이름을 저장한다.
      - `author_id`는 요청자, `is_official`은 false다.
      - `emoji`가 비면 카테고리 이모지를 쓴다.
    - 잘못된 모양, 상한 초과, 없는 카테고리, 필수 칸이 빈 목록 항목, 칸 수가 칸 이름 수보다 많은 항목은 모두 400 `{ error: 'invalid_template' }`이다.
    - `published: true`이고 금칙어가 있으면 422 `{ error: 'banned_word', field }`이다. 검사 대상은 이름, 설명, 출처, 기준 날짜 이름, 버튼 문구, 단계 제목·본문·문구, 주기 제목·본문, 목록 칸 이름·항목 칸이다.
  - **비공개 템플릿 권한**
    - 허브 목록과 검색(`GET /v1/templates`)은 `published and hidden_at is null`만 보여 준다.
    - 상세(`GET /v1/templates/:id`)와 시작(`POST /v1/templates/:id/start`)은 `hidden_at is null and (published or author_id = 요청자)`다. 아니면 404다.
    - `createRoutineFromTemplate(c, userId, templateId, opts, now)`는 같은 조건으로 읽는다. `routine_items.fields`와 `routines.list_format`·`list_columns`도 복사한다.
    - **다운로드 수는 시작한 사람이 작성자가 아닐 때만 올린다.**

- [ ] **Step 1: 실패하는 테스트**
  - 3종 각각 만들기 → 201. 그 id로 작성자가 시작 → 201, 일정이 3단계 규칙대로 생긴다(예: date 단계 2개, 미래 대기 행 2개).
  - 목록 vocab 항목 `['deadline','마감 기한','']`의 `template_items.title` = `deadline · 마감 기한`, `fields` 3칸
  - vocab 항목 뜻이 빈칸 → 400. custom 칸 이름 4개 → 400. 이름 41자 → 400. 단계 0개 → 400. `offsetDays` 3651 → 400
  - `published: false` → 다른 사용자의 목록·검색에 없음, 상세 404, 시작 404. 작성자는 상세 200
  - `published: true` + 이름에 금칙어 → 422 `{ error: 'banned_word', field: 'name' }`. 같은 내용을 `published: false`로 → 201
  - 작성자가 자기 템플릿을 시작해도 `downloads` 0, 다른 사용자가 시작하면 1
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과(전체 스위트)**
- [ ] **Step 5: 커밋** — `feat(server): create routines as private or public templates`

### Task 3: 내 루틴 허브 공유(⑧)와 원작자 표시

**Files:**
- Modify: `server/src/routines/create.ts`, `server/src/routes/creation.ts`, `server/src/routes/catalog.ts`(상세 응답)
- Test: `server/test/routines-share.test.ts`

**Interfaces:**
- Consumes: Task 2 템플릿 저장 함수(같은 검증·금칙어 경로 재사용).
- Produces:
  - **`POST /v1/routines/:id/share`** body `{ name, description?, categoryId, sourceNote? }` → `201 { templateId }`
    - 내 루틴(`user_id` = 요청자, kind ≠ `test`, status가 `deleted`가 아님)에서 새 템플릿을 만든다. `published = true`, `author_id` = 요청자다.
    - 가져오는 것: kind, emoji, `button_label`, `date_label`, 단계(position, title, body, `button_label`, `offset_days`), 주기 설정과 문구, 목록 형식·칸 이름·하루 개수·보내는 방식·항목(fields, title, body)
    - 가져오지 않는 것: `base_date`, `start_date`, `notify_minutes`, `time_zone`, 완료 기록
    - `origin_template_id` = 루틴의 `template_id`
    - `source_note` = body의 `sourceNote`. 비어 있으면 원본 템플릿의 `source_note`를 쓴다.
    - 금칙어가 있으면 422, 없는 루틴은 404, 모양이 틀리면 400 `invalid_template`이다.
  - **`GET /v1/templates/:id` 응답에 추가하는 필드**
    - `sourceNote`
    - `originAuthorNickname`: 원본 템플릿 작성자의 닉네임. 원본이 공식이면 `Nextick 공식`, 원본 작성자가 이 템플릿 작성자와 같거나 원본이 없으면 null
    - `likes`, `liked`(요청자가 눌렀는지)
    - `list`에 `format`, `columns`
    - 목록 미리보기 항목에 `fields`

- [ ] **Step 1: 실패하는 테스트**
  - 사용자 A가 공식 해외여행 템플릿으로 시작(출국일 지정)하고 한 단계를 완료한 뒤 그 루틴을 공유한다. 새 템플릿을 확인한다.
    - 단계 8개와 `offset_days`가 원본과 같다.
    - 템플릿·항목 어디에도 출국일이나 알림 시각이 없다. 템플릿 테이블에 해당 컬럼이 없음을 컬럼 목록으로 확인한다.
    - `originAuthorNickname` = `Nextick 공식`
  - 사용자 B가 A의 공개 템플릿(출처 `NGSL, CC BY-SA 4.0`)을 받아 공유한다. 출처 없이 공유해도 `sourceNote`는 `NGSL, CC BY-SA 4.0`이고 `originAuthorNickname`은 A의 닉네임이다.
  - A가 자기 비공개 템플릿으로 시작한 루틴을 공유하면 `originAuthorNickname`은 null이다.
  - 남의 루틴 id → 404. 삭제한 루틴 → 404. 이름에 금칙어 → 422
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과(전체 스위트)**
- [ ] **Step 5: 커밋** — `feat(server): share my routine to the hub with attribution`

### Task 4: 좋아요와 검색 고도화

**Files:**
- Modify: `server/src/routes/creation.ts`(좋아요), `server/src/routes/catalog.ts`(목록 요약·검색)
- Test: `server/test/likes-search.test.ts`

**Interfaces:**
- Produces:
  - **좋아요**
    - `PUT /v1/templates/:id/like` → `200 { liked: true, likes }`, `DELETE /v1/templates/:id/like` → `200 { liked: false, likes }`
    - 같은 요청을 다시 보내도 결과가 같다. `template_likes` insert/delete와 `templates.likes` 증감을 한 트랜잭션에서 한다.
    - 보이지 않는 템플릿(비공개이면서 남의 것이거나 숨김)은 404다.
  - **목록 요약(`toSummary`)에 `likes` 추가**
  - **검색 `q`**
    - 공백으로 나눈 낱말이 모두 맞아야 한다(AND).
    - 낱말 하나는 이름, 설명, 카테고리 이름, 템플릿 항목 제목 중 하나에 들어 있으면 맞는다(ilike, `%`·`_`·`\` 이스케이프 유지).
    - 공백을 뺀 이름에 공백을 뺀 전체 질의가 들어 있어도 맞는다(`해외 여행` → `해외여행 준비`).
  - **정렬**
    - `q`가 있으면 이름이 맞는 것을 먼저 보여 주고, 그다음은 기존 정렬(인기순: 다운로드 수, 최신순: 생성 시각)을 따른다.
    - 커서 방식(offset)은 그대로 둔다.
  - **3단계에서 미룬 입력 오류:** `cursor`가 정수가 아니거나 범위 밖(예: `1e30`)인 경우와 같은 쿼리 파라미터가 반복된 경우를 모두 400 `invalid_query`로 처리한다(지금은 500).

- [ ] **Step 1: 실패하는 테스트**
  - 좋아요 PUT 두 번 → likes 1, DELETE 두 번 → likes 0. 다른 사용자 둘이 누르면 2이고, 목록 요약과 상세(`liked`)에 반영된다.
  - 비공개 남의 템플릿 PUT → 404
  - `q=해외 여행` → 해외여행 템플릿, `q=여권` → 항목 제목으로 해외여행, `q=돈` → 카테고리 이름으로 적금, `q=적금 여행` → 0건
  - 이름이 맞는 템플릿이 다운로드가 더 많은 설명만 맞는 템플릿보다 앞에 온다.
  - `cursor=MWUzMA`(`1e30`) → 400, `?sort=popular&sort=latest` → 400
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과(전체 스위트)**
- [ ] **Step 5: 커밋** — `feat(server): likes and better hub search`

### Task 5: 목록형 진행 중 수정 재계획

**Files:**
- Modify: `server/src/routines/schedule.ts`, `server/src/routines/store.ts`(`buildScheduleInput`, `editRoutine`, `rescheduleRoutine`)
- Test: `server/test/list-reschedule.test.ts`. `server/test/schedule.test.ts`의 묶음 키 기대값은 새 형식으로 바꾼다.

**Interfaces:**
- Produces:
  - **묶음 단위 키:** `day:n`이 아니라 `day:<그날의 현지 날짜 YYYY-MM-DD>`다. 다시 계획해도 키가 겹치지 않게 하기 위해서다. 항목마다 알림의 키 `item:<routine_items.id>`는 그대로 둔다.
  - **`consumedItemIds(c, routineId): Promise<Set<string>>`:** 이미 쓴 항목이다. 이 루틴의 deliveries 중 status가 `sent`·`expired`·`failed`이거나 완료 기록이 있는 행의 `item_ids`를 모두 모은다.
  - **목록형 재계획 규칙:** `editRoutine`이 목록형 루틴을 다시 계획할 때 쓴 항목이 하나라도 있으면 다음 순서로 한다.
    1. **시작일:** `start_date`를 patch의 `startDate`로 정한다. 없으면 "알림 시각이 아직 오지 않은 가장 이른 현지 날짜"(오늘 또는 내일)로 정한다.
    2. **남은 항목:** 쓴 항목을 뺀 남은 항목만 원래 순서대로 계획한다.
    3. **유지 범위:** 3단계 `rescheduleRoutine`의 유지·삭제 규칙(완료나 발송 기록이 있는 단위 유지, 미래 미완료 대기 행만 교체)은 그대로 둔다.
    - 쓴 항목이 없으면 지금처럼 전체를 `start_date`부터 계획한다.
    - `buildScheduleInput`은 목록형이면 받은 제외 집합에 든 항목을 빼고 만든다. 시작·다시 하기 경로에서는 제외 집합이 비어 있다.

- [ ] **Step 1: 실패하는 테스트**
  - **하루 개수 변경:** 목록 항목 10개, 하루 1개, each, 시작 12/1 09:00. 지금은 12/3 10:00(Asia/Seoul)이고 12/1·12/2·12/3 행이 sent다. 하루 개수를 2로 바꾸면 다음과 같아야 한다.
    - 새 대기 행은 7개다.
    - 12/4 09:00·09:30에 4·5번 항목, 12/5에 6·7번이 온다.
    - 1~3번 항목의 새 행은 없다.
    - 1~10번 항목이 모두 한 번씩만 계획된다.
  - **묶음으로 변경:** 같은 상황에서 sendMode를 bundle로, 하루 3개로 바꾼다.
    - 대기 행 키는 `day:2026-12-04`, `day:2026-12-05`, `day:2026-12-06`이다.
    - 각 행의 `item_ids`는 [4,5,6], [7,8,9], [10]번 항목이다.
  - **미리 완료한 항목:** 12/4 항목을 앱에서 미리 완료한 뒤 하루 개수를 바꾸면, 그 항목은 다시 계획되지 않는다.
  - **알림 시간만 변경:** 12/3 08:00(오늘 알림 전)에 알림 시간만 바꾸면 3번 항목이 오늘 새 시각에 온다(빠지지 않음).
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과(전체 스위트)**
- [ ] **Step 5: 커밋** — `fix(server): list edits continue from remaining items`

### Task 6: NextickKit — 만들기 모델, API, 붙여넣기 파서

**Files:**
- Create: `ios/NextickKit/Sources/NextickKit/CreationModels.swift`, `ios/NextickKit/Sources/NextickKit/ListPaste.swift`
- Modify: `ios/NextickKit/Sources/NextickKit/APIClient.swift`, `RoutineModels.swift`(템플릿 요약·상세 새 필드), `RoutineFormat.swift`
- Test: `ios/NextickKit/Tests/NextickKitTests/ListPasteTests.swift`, `CreationAPITests.swift`, `RoutineFormatTests.swift`

**Interfaces:**
- Consumes: Task 2~4 JSON.
- Produces:
  - **`enum ListFormat: String, Codable { case vocab, sentence, exercise, custom }`**
    - `presetColumns: [String]?`: 서버 `LIST_COLUMNS`와 같다. custom이면 nil.
    - `requiredCount: Int`
    - `static func itemText(_ format: ListFormat, _ fields: [String]) -> (title: String, body: String)`: 서버 `listItemText`와 같은 규칙. ㊹ 미리보기에 쓴다.
  - **요청 모델:** `CreateTemplateRequest`(Task 2 body와 같은 키), `ShareRoutineRequest`
  - **응답 모델:** `TemplateSummary.likes`, `TemplateDetail`의 `sourceNote`, `originAuthorNickname`, `likes`, `liked`, `list.format`, `list.columns`, 미리보기 항목 `fields`
  - **`APIClient`**
    - `createTemplate(_:) -> String`
    - `shareRoutine(id:_:) -> String`
    - `setLike(templateId:liked:) -> (liked: Bool, likes: Int)`
    - 422 `banned_word`는 `APIError.http(status: 422, code: "banned_word")`로 나온다. `field`는 `APIError`에 `field: String?`를 더해 함께 넘긴다.
  - **`ListPaste`**
    - `struct PasteRow { var fields: [String]; var issue: Issue? }`, `enum Issue: Equatable { case missing(column: String), duplicate }`
    - `static func parse(_ text: String, columns: [String], required: Int, existingFirstFields: Set<String> = []) -> [PasteRow]`
    - 구분자는 붙여넣기 전체에서 한 번 정한다. 탭이 든 줄이 있으면 탭, 아니면 `|`가 있으면 `|`, 아니면 쉼표다.
    - 조각이 칸 수보다 많으면 넘친 조각을 같은 구분자로 마지막 칸에 다시 잇는다. 칸이 모자라면 빈 문자열로 채운다.
    - 빈 줄은 무시하고 각 칸은 trim한다.
    - 필수 칸이 비면 `.missing(column:)`(첫 번째로 빈 필수 칸)이다.
    - 첫 칸(소문자, trim 기준)이 앞줄이나 `existingFirstFields`와 겹치면 `.duplicate`다. 줄 표시는 앞에서부터 하고, 처음 나온 줄은 정상이다.
  - **`RoutineFormat.compactCount(_:) -> String`:** `410` → `410`, `1200` → `1.2k`, `2000` → `2k`, `12345` → `12.3k`. 소수 첫째 자리에서 버림하고 `.0`은 뺀다.

- [ ] **Step 1: 실패하는 테스트**
  - **ListPaste**
    - `"deadline\t마감 기한\tThe deadline is next Friday.\nagree\t동의하다\t"` → 2줄, 문제 없음
    - `"budget, 예산, We need a budget, a big one."` → 칸 `["budget","예산","We need a budget, a big one."]`(Review Focus 1)
    - `"receipt|\nagree|동의하다\nagree|동의"` → 1줄 `.missing(column: "뜻")`, 3줄 `.duplicate`
    - `existingFirstFields: ["deadline"]`이면 deadline 줄은 `.duplicate`
    - 빈 줄은 결과에서 빠진다.
  - **itemText:** 서버 테스트와 같은 예
  - **compactCount:** 위 값들
  - **API:** URLProtocol 목으로 확인한다.
    - `createTemplate`가 `POST /v1/templates`에 `kind`·`published`·`list.items[0].fields`를 보낸다.
    - 422 응답이 `code == "banned_word"`, `field == "name"`으로 나온다.
    - `setLike(liked: false)`가 `DELETE /v1/templates/<id>/like`를 보낸다.
- [ ] **Step 2~4: 실패 확인 → 구현 → 통과** — `cd ios/NextickKit && swift test 2>&1 | grep -E "Executed|error:"`
- [ ] **Step 5: 커밋** — `feat(kit): creation models, API and paste parser`

### Task 7: 앱 — 허브 좋아요·출처 표시, 카테고리 고르기

**Files:**
- Modify: `ios/NextickApp/Hub/HubView.swift`, `ios/NextickApp/Hub/HubStore.swift`, `ios/NextickApp/Hub/TemplateDetailView.swift`, `ios/NextickApp/Hub/CategoryListView.swift`, `ios/NextickApp/Design/SampleData.swift`, `ios/NextickApp/Localizable.xcstrings`

**화면**
- **⑥ 허브**
  - 상단 오른쪽에 `✎ 만들기` 버튼을 둔다. 누르면 Task 8의 `CreateFlowView`를 전체 화면 시트로 연다. 이 Task에서는 버튼과 빈 시트 연결까지만 한다.
  - 카드 메타 줄은 `<요약> · ⬇ <compactCount> · ♥ <compactCount>`다. 좋아요가 0이면 ♥ 부분을 뺀다.
- **⑦ 상세**
  - 오른쪽 위에 ♡/♥ 토글을 둔다. 누르면 바로 반영하고 `setLike`를 보낸다. 실패하면 되돌린다.
  - 시안의 `공유` 버튼은 넣지 않는다. 열 수 있는 웹 링크가 없기 때문이다.
  - 작성자 줄 아래에 `원작 by <originAuthorNickname>`(있을 때)와 `자료 출처 · <sourceNote>`(있을 때)를 보여 준다.
  - 목록형 미리보기는 `ListFormat.itemText`로 제목을 보여 준다.
- **㊸ `CategoryListView`:** `onPick: ((Category) -> Void)?`를 받는 고르기 모드를 추가한다. 있으면 행을 눌렀을 때 그 카테고리를 넘기고 닫는다. 허브에서 쓰는 기존 동작은 그대로 둔다.

- [ ] **Step 1: 구현**
- [ ] **Step 2: 빌드** — `cd ios && xcodegen generate && xcodebuild -project Nextick.xcodeproj -scheme NextickApp -destination 'generic/platform=iOS Simulator' build 2>&1 | grep -E "error:|\*\* BUILD"` → `** BUILD SUCCEEDED **`. SampleData 미리보기로 카드와 상세를 확인한다.
- [ ] **Step 3: 커밋** — `feat(ios): hub likes, attribution and category picker`

### Task 8: 앱 — 만들기 흐름(⑰ ㉚ ㉜ ㉛ ⑲)과 바로 시작

**Files:**
- Create:
  - `ios/NextickApp/Create/CreateStore.swift`: `@Observable`, 만드는 중인 값, 검증, 저장
  - `ios/NextickApp/Create/CreateFlowView.swift`: ⑰과 단계 이동
  - `ios/NextickApp/Create/DateRoutineForm.swift`: ㉚
  - `ios/NextickApp/Create/StepEditorSheet.swift`: ㉜
  - `ios/NextickApp/Create/CycleRoutineForm.swift`: ㉛
  - `ios/NextickApp/Create/PublishForm.swift`: ⑲
- Modify: `ios/NextickApp/Hub/HubView.swift`, `ios/NextickApp/Hub/StartRoutineSheet.swift`(만들기 직후 진입), `ios/NextickApp/Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 6 `CreateTemplateRequest`, `createTemplate`. Task 7 `CategoryListView(onPick:)`. 3단계 `StartRoutineSheet`(템플릿 상세로 시작).
- Produces:
  - `CreateStore.kind: RoutineKind?`(기존 NextickKit 열거형)
  - `CreateStore.save() async -> SaveResult`: `.saved(templateId)`, `.banned(field)`, `.failed`
  - 목록형 화면(Task 9)이 채우는 `listDraft`

**화면**
- **상단 공통:** `취소` / `새 루틴 n/3` / `다음`. 1/3에서는 왼쪽이 `취소`, 2·3/3에서는 `‹ 뒤로`다.
- **⑰ 종류 고르기**
  - 제목 `언제 알릴까요?`
  - 카드 3개
    - `📅 기준 날짜로부터` / `출국일 D-45처럼 날짜에 맞춰 알림` / `예: 여행, 이사, 결혼`
    - `🔁 정해진 주기로` / `매월 25일, 120회처럼 반복` / `예: 적금, 약 복용`
    - `📚 매일 다른 내용으로` / `목록을 하루 몇 개씩 순서대로` / `예: 영어 단어, 명언, 운동`
  - 아래 안내 `가져온 사람은 날짜와 알림 시간만 넣으면 시작할 수 있어요.`
- **㉚ 기준 날짜형**
  - 입력 칸: 이름(앞에 이모지 칸, 비우면 카테고리 이모지), `기준 날짜 이름`(빈칸으로 시작, placeholder `예: 출국일`), `기본 버튼 문구`(기본 `완료`)
  - 단계 목록: `≡` 끌어서 순서 바꾸기. 각 줄은 제목과 `D-n`이고, 누르면 ㉜를 연다. `＋ 단계 추가`
  - 단계가 1개 이상이고 이름과 기준 날짜 이름이 있어야 `다음`이 켜진다.
- **㉜ 단계 설정(시트)**
  - 상단: `취소` / `단계 설정` / `저장`
  - 입력 칸
    - `할 일`
    - `언제`: `<기준 날짜 이름> n일 전` + `D-n`. 0~3650일 휠이고, 0이면 `당일 D-day`
    - `알림 내용`(선택)
    - `버튼 문구` 칩: `완료`(=기본 문구 사용, null), `확인했어요`, `했어요`, `직접 입력`
  - 단계 목록은 저장 순서와 상관없이 D-n 큰 순으로 보여 준다.
- **㉛ 주기형**
  - 입력 칸: 이름, `주기 · 총 횟수`(매일/매주/매월 + 간격 1~365 + 횟수 1~1000, 표시 예 `매월 120회`), `알림 제목`, `알림 내용`, `버튼 문구`
  - 알림 내용 아래 안내 `{{회차}}를 넣으면 회차 숫자로 바뀌어요`
  - 아래 안내 `날짜는 받는 사람의 시작일로 정해져요.`
- **⑲ 설명과 공개**
  - 상단: `‹ 뒤로` / `새 루틴 3/3`
  - 입력 칸
    - `제목`: 2/3의 이름과 같은 값을 공유한다.
    - `설명`
    - `카테고리`: ㊸ 고르기. 고르기 전에는 `저장`이 꺼진다.
    - `자료 출처 (남의 자료를 썼다면)`: placeholder `예: NGSL, CC BY-SA 4.0`
    - `허브에 공개` 토글: 기본 켬
  - `저장` 버튼과 그 아래 안내 `내 날짜와 체크 기록은 올라가지 않아요. 저작권을 침해한 루틴은 신고로 내려갈 수 있어요.`
- **저장 후**
  - `.saved`: 템플릿 상세를 받아 3단계 `StartRoutineSheet`를 연다(기준 날짜나 시작일, 알림 시간). 시작하면 만들기 흐름 전체를 닫고 홈으로 간다.
  - 시작 시트를 그냥 닫으면 만들기 흐름도 닫는다. 템플릿은 저장된 채로 남는다. ㊲(5단계)에서 다시 찾을 수 있다.
  - `.banned(field)`: 해당 칸이 있는 단계로 돌아가 칸 아래에 빨간 글씨 `부적절한 표현이 있어요. 고쳐서 다시 저장해 주세요.`를 띄운다. field가 `items`·`list`면 2/3, 나머지는 3/3이다.
  - `.failed`: `저장하지 못했어요. 다시 시도해 주세요.`

- [ ] **Step 1: 구현**
- [ ] **Step 2: 빌드**(Task 7과 같은 명령) → `** BUILD SUCCEEDED **`. CreateStore 검증(다음 버튼 켜짐 조건)은 미리보기 상태값으로 확인한다.
- [ ] **Step 3: 커밋** — `feat(ios): create date and cycle routines`

### Task 9: 앱 — 목록형 만들기(⑱ ㊹ ㊺)

**Files:**
- Create: `ios/NextickApp/Create/ListRoutineForm.swift`(⑱), `ios/NextickApp/Create/ListItemEditor.swift`(㊹), `ios/NextickApp/Create/ListPasteView.swift`(㊺)
- Modify: `ios/NextickApp/Create/CreateStore.swift`, `ios/NextickApp/Create/CreateFlowView.swift`, `ios/NextickApp/Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 6 `ListFormat`, `ListPaste.parse`. Task 8 `CreateStore`.

**화면**
- **⑱ 목록형**
  - 이름
  - `어떤 목록인가요?`: 칩 `🔤 단어장` `💬 문장` `💪 운동` `✏️ 직접`
    - `직접`이면 칸 이름 입력 1~3개(첫 칸 필수)
    - 항목이 있는 상태에서 형식을 바꾸면 `항목이 모두 지워져요` 확인을 거친다.
  - `항목 N개`
    - 앞의 3개를 `첫 칸 / 둘째 칸 ›`로 보여 주고, 나머지는 `+ N개 더보기`로 전체 목록을 연다. 전체 목록에서 스와이프로 삭제하고 끌어서 순서를 바꾼다.
    - `＋ 하나 추가`, `📋 한 번에 넣기`
  - `기본 설정`: `하루 10개 · 오전 8시 ›` 형식. 하루 개수 1~100, 보내는 방식 `항목마다 알림`/`하루 한 번 묶음`. 알림 시간은 시작할 때 받으므로 여기서는 하루 개수와 보내는 방식만 정한다. 표시는 `하루 N개 · 항목마다`이고, 기본값은 하루 10개, 항목마다다.
  - `버튼 문구 ›`(기본 `완료`)
  - 항목이 1개 이상이어야 `다음`이 켜진다.
- **㊹ 항목 하나 추가**
  - 상단: `취소` / `항목 추가` / `저장`
  - 형식 칸 이름대로 입력 칸을 둔다. 필수가 아닌 칸은 `(선택)`이다.
  - `미리보기` 카드는 `📖 알림` + `ListFormat.itemText` 제목·본문이다.
  - `저장하고 다음 항목`: 저장한 뒤 빈 칸으로 다시 연다. 필수 칸이 비면 저장 버튼이 꺼진다.
- **㊺ 한 번에 넣기**
  - 상단: `취소` / `한 번에 넣기` / `추가`
  - 안내 `메모나 엑셀에서 복사해 붙여넣으면 칸을 알아서 나눠요.`
  - `📋 붙여넣기` 버튼은 `UIPasteboard`를 읽는다. 텍스트 입력란에 직접 붙여넣어도 된다.
  - `미리보기 · N개 중 M개 준비됨`: 표 머리는 칸 이름이다.
  - 문제 줄 표시
    - `.missing`: `<칸>이 비어 있어요`(받침 없으면 `가`) + `고치기`. 줄 편집 시트로 칸을 고친다.
    - `.duplicate`: `중복이에요` + `지우기`
  - `추가`는 문제 없는 줄만 넣는다. `existingFirstFields`에는 이미 넣은 항목의 첫 칸을 넘긴다.

- [ ] **Step 1: 구현**
- [ ] **Step 2: 빌드**(Task 7과 같은 명령) → `** BUILD SUCCEEDED **`. ㊺는 미리보기에 Review Focus 1의 예시 텍스트를 넣어 확인한다.
- [ ] **Step 3: 커밋** — `feat(ios): create list routines with paste`

### Task 10: 앱 — 내 루틴 허브 공유(⑧), 확인 문서, 빌드 번호

**Files:**
- Create: `ios/NextickApp/Routine/ShareRoutineSheet.swift`, `docs/runbooks/creation-device-check.md`
- Modify: `ios/NextickApp/Routine/RoutineDetailView.swift`(••• 메뉴), `ios/project.yml`(`CURRENT_PROJECT_VERSION` 4), `ios/NextickApp/Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 6 `shareRoutine`, Task 7 `CategoryListView(onPick:)`.

**화면과 문서**
- **⑧ 공유 시트**
  - 상단: `취소` / `허브에 공유` / `올리기`
  - `루틴` 줄: `<이모지> <이름> <요약>`. 요약은 date `N단계`, cycle `N회`, list `N개`
  - 입력 칸: `제목`(기본값은 루틴 이름), `설명`, `카테고리`(기본값은 루틴 카테고리, ㊸로 변경), `자료 출처`(빈칸이면 서버가 원본 출처를 유지)
  - 안내 `내 날짜·체크 기록은 공유되지 않고, 단계와 D-day 간격만 올라가요.`
  - 결과 처리: 성공하면 시트를 닫고 상세 화면 위에 `허브에 올렸어요` 띠를 2초 보여 준다. 422는 Task 8과 같은 문구, 그 밖의 실패는 `올리지 못했어요. 다시 시도해 주세요.`
- **••• 메뉴:** `수정`, `허브에 공유`, `삭제` 순서. status가 `active`일 때만 공유가 보인다.
- **`creation-device-check.md`**
  - 3단계 런북과 같은 틀(준비, DB 확인 쿼리, 확인 표, 결과 기록)을 쓴다.
  - 확인 항목
    1. 기준 날짜형 만들기(단계 3개, 단계별 버튼 문구 하나) → 비공개 저장 → 바로 시작 → 알림 버튼 문구 확인
    2. 주기형 만들기 `{{회차}}` → 알림 본문에 회차 숫자
    3. 목록형 붙여넣기(쉼표 든 예문, 빈 뜻, 중복) → 문제 줄 표시 → 추가 → 시작 → 알림 제목 `단어 · 뜻`
    4. 공개 저장 → 다른 계정의 허브와 검색에 보임. 비공개는 안 보임
    5. 이름에 금칙어 넣고 공개 → 거절 문구
    6. 공식 해외여행으로 진행 중인 루틴 공유 → 허브 상세에 `원작 by Nextick 공식`, 내 날짜 없음
    7. 좋아요 토글과 카드 ♥ 수
    8. 검색 `해외 여행`, `여권`
    9. 목록형 진행 중 하루 개수 변경 → 다음 알림부터 이어짐
- **빌드 번호:** `CURRENT_PROJECT_VERSION`을 4로 올린다(`Info.plist`는 직접 고치지 않는다).

- [ ] **Step 1: 구현**
- [ ] **Step 2: 빌드** — NextickApp 빌드와 NextickWatch 빌드(`-scheme NextickWatch -destination 'generic/platform=watchOS Simulator'`) 둘 다 `** BUILD SUCCEEDED **`
- [ ] **Step 3: 커밋** — `feat(ios): share my routine to the hub; creation device check runbook`

---

## 끝난 뒤 (사용자 동의 후)

- **병합과 테스트:** master에 병합하고 서버 전체 테스트를 다시 돌린다.
- **배포:** `deploy/deploy.sh --set auth.googleClientId=589091826843-ovt2uodbibs297u01ao4l2dh4sojebnl.apps.googleusercontent.com --set-string auth.kakaoAppId=1702297`. 배포하면 운영 DB에 마이그레이션 005가 적용된다.
- **TestFlight:** 1.0 (4)를 올리고 `docs/runbooks/creation-device-check.md`로 기기에서 확인한다.
- **사용자 검수:** `server/content/banned-words.txt`의 금칙어 목록을 사용자가 검수한다.
