# Nextick 2단계: 로그인과 계정 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Apple·카카오·Google 로그인으로 가입·로그인하고, 약관 동의와 만 16세 확인, 닉네임, 로그아웃, 회원 탈퇴(Apple 토큰 해지 포함)까지 서버와 iPhone 앱에서 동작하게 한다. 1단계의 개발 세션(`/v1/dev/session`)을 없앤다.

**Architecture:** 앱이 공급자 SDK로 받은 자격 증명(Apple·Google ID 토큰, 카카오 액세스 토큰)을 `POST /v1/auth/login`으로 보내면 서버가 공급자에 검증하고 자체 토큰을 발급한다. 액세스 토큰은 1시간짜리 HS256 JWT, 리프레시 토큰은 60일짜리 불투명 난수이고 DB에는 해시만 둔다. 리프레시할 때마다 새 토큰으로 바꾸고(회전), 이미 바뀐 토큰이 다시 오면 그 사용자의 리프레시 토큰을 모두 무효로 한다. 앱은 `NextickKit`의 `AuthSession`이 토큰을 들고 401이면 한 번만 리프레시해 다시 보낸다.

**Tech Stack:** 서버 기존 스택(Node.js 24, TypeScript, Fastify 5, `pg`, `jose`, Vitest, PostgreSQL 17). iOS 기존 스택에 AuthenticationServices(Apple), GoogleSignIn-iOS, Kakao SDK for iOS(`KakaoSDKCommon`, `KakaoSDKAuth`, `KakaoSDKUser`)를 Swift Package로 추가.

**Spec:** `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md` (3장 로그인, 5장 ① ㉒ ㉞ ㉟ ㊶, 6장 허브와 커뮤니티의 닉네임, 앱스토어 심사 대응의 탈퇴, 7장 로그인·구현 시 주의, 9장 개인정보 최소 수집·탈퇴·나이 확인)

## 이 계획의 범위

8단계 중 2단계다(1단계 계획 `docs/superpowers/plans/2026-12-06-nextick-push-spike.md`의 표). 홈·루틴 화면은 3단계에서 만든다. 그래서 이 단계가 끝나도 로그인 뒤 첫 화면은 "내 정보"와 Debug 빌드의 검증 화면뿐이다. 공개 루틴을 "탈퇴한 사용자"로 남기고 댓글을 지우는 탈퇴 규칙은 허브가 생기는 4단계에서 붙인다.

## 사용자가 준비할 것 (코드와 별개, 실기기 확인 전에 필요)

| 공급자 | 할 일 | 서버/앱에 넣을 값 |
|---|---|---|
| Apple | 앱 ID `ai.breadlab.nextick`에 Sign in with Apple 켜기. Sign in with Apple을 켠 키(.p8) 만들기(기존 APNs 키에 함께 켜도 된다). 서버 알림 URL `https://nextick.k6s.app/v1/auth/apple/notifications` 등록 | Secret `SIWA_KEY_ID`, `SIWA_KEY_P8` |
| Google | Google Cloud Console에서 OAuth 동의 화면(External, 범위 추가 없음) 설정, iOS OAuth 클라이언트(번들 ID `ai.breadlab.nextick`) 생성. 출시 전 "프로덕션으로 게시" | 서버 `GOOGLE_CLIENT_ID`, 앱 빌드 설정 `GOOGLE_CLIENT_ID`, `GOOGLE_REVERSED_CLIENT_ID` |
| 카카오 | Kakao Developers 앱 생성, iOS 플랫폼에 번들 ID 등록, 카카오 로그인 켜기, 동의 항목은 닉네임만 | 서버 `KAKAO_APP_ID`(앱 ID 숫자), 앱 빌드 설정 `KAKAO_NATIVE_APP_KEY` |

값이 없는 공급자는 서버가 `503 provider_disabled`를 주고, 앱은 그 버튼을 숨긴다. 그래서 키 없이도 모든 작업을 빌드·테스트할 수 있다.

## Global Constraints

- 로그인 공급자는 Apple, 카카오, Google 세 개다. 네이버는 넣지 않는다.
- 소셜 로그인에서 받은 이메일과 실명은 저장하지 않는다. 공급자 사용자 ID(`sub`, 카카오 회원번호)만 저장한다. 앱도 이메일·이름 범위를 요청하지 않는다(Apple `requestedScopes = []`, 카카오 동의 항목 추가 요청 없음, Google 추가 범위 없음).
- 같은 사람의 다른 소셜 계정은 합치지 않는다. 공급자+ID가 다르면 다른 계정이다.
- 가입할 때 이용약관 동의와 만 16세 이상 확인이 둘 다 있어야 한다. 없으면 계정을 만들지 않는다.
- 약관 버전은 서버 설정 `TERMS_VERSION`(기본 `2026-12-06`, 공개 페이지 게시일)이다.
- 닉네임은 가입 때 자동 생성하고 내 정보에서 바꾼다. 실명·이메일은 공개하지 않는다.
- 탈퇴하면 운영 DB에서 즉시 삭제하고 Sign in with Apple 토큰을 해지한다.
- 비밀값은 전부 환경변수로 받고 `server/.env.example`에 목록을 둔다. .p8 파일은 저장소에 넣지 않는다.
- 로그에 IP, `authorization` 헤더, 공급자 토큰, 리프레시 토큰 원문을 남기지 않는다(기존 `req` 직렬화 유지).
- 오류 응답 형식은 기존대로 `{ "error": "<code>" }`다.
- 앱 문구는 한국어로 `Localizable.xcstrings`에 넣는다.

## Review Focus

1. **Apple 가입 중 시간이 오래 걸림:** 약관 화면에서 10분 넘게 머물면 Apple ID 토큰이 만료된다. 서버는 `401 invalid_credential`, 앱은 "로그인 시간이 지났어요. 다시 시도해 주세요."를 보이고 로그인 화면으로 돌아가야 한다. → Task 2 테스트 `만료된 Apple ID 토큰은 invalid_credential`, Task 9 `AuthFlow` 처리.
2. **리프레시가 동시에 두 번 일어남:** 알림 버튼 처리와 화면 요청이 동시에 401을 받으면 리프레시를 두 번 보내 두 번째가 "재사용"으로 판정돼 로그아웃된다. 앱은 리프레시를 한 번만 보내고 둘 다 그 결과를 써야 한다. → Task 7 테스트 `동시 401이어도 refresh는 한 번`.
3. **탈퇴한 사용자의 아직 유효한 액세스 토큰:** 탈퇴 뒤 1시간 안에 그 토큰으로 요청하면 401이어야 한다(500이나 외래 키 오류가 아니라). → Task 4 테스트 `없는 사용자의 토큰은 401`.
4. **같은 계정으로 두 번째 기기 로그인:** 같은 사용자로 들어가고, 기기 토큰은 그 사용자에게 붙는다. 가입 동시 요청이 두 번 와도 계정은 하나다. → Task 5 테스트 `같은 공급자 계정의 동시 가입은 사용자 하나`.
5. **닉네임 입력 실수:** 앞뒤 공백, 이모지, 1자·13자, 이미 쓰는 닉네임. 공백은 잘라내고, 나머지는 각각 `400 nickname_invalid`, `409 nickname_taken`. → Task 6 테스트들.

---

## 파일 구조

```text
server/
  migrations/002_accounts.sql          계정 테이블
  src/config.ts                        (수정) 로그인 설정
  src/auth.ts                          (수정) 액세스 토큰 1시간, requireUser가 사용자 존재 확인
  src/accounts/tokens.ts               리프레시 토큰 발급·회전·무효화
  src/accounts/nickname.ts             닉네임 생성·검사
  src/accounts/providers.ts            공급자 검증(Apple·Google ID 토큰, 카카오 토큰 정보)
  src/accounts/apple.ts                Apple client secret, 코드 교환, 토큰 해지, 서버 알림 검증
  src/routes/auth.ts                   /v1/auth/login, /refresh, /logout, /apple/notifications
  src/routes/me.ts                     (수정) GET·PATCH·DELETE /v1/me 추가
  src/routes/dev.ts                    (수정) /v1/dev/session 삭제
  src/app.ts                           (수정) 라우트·의존성 연결
  test/helpers.ts                      (수정) createTestUser, 가짜 JWKS
  test/*.test.ts                       새 테스트, dev 세션을 쓰던 테스트 수정
deploy/helm/nextick/                   (수정) 새 환경변수
ios/
  project.yml                          (수정) 패키지, Sign in with Apple 권한, 빌드 설정
  NextickKit/Sources/NextickKit/AuthSession.swift    토큰 보관·한 번만 리프레시
  NextickKit/Sources/NextickKit/APIClient.swift      (수정) 인증 API, 401 재시도
  NextickKit/Sources/NextickKit/Models.swift         (수정) 계정 모델
  NextickApp/Auth/ProviderSignIn.swift  공급자별 SDK 호출
  NextickApp/Auth/AuthFlow.swift        로그인→약관→가입 흐름 상태
  NextickApp/Auth/LoginView.swift       ①
  NextickApp/Auth/ConsentView.swift     ㉒
  NextickApp/Account/MyInfoView.swift   ㉞ ㉟ ㊶
  NextickApp/RootView.swift             로그인 여부로 화면 전환
  NextickApp/SessionStore.swift         (수정) 토큰 저장, 로그아웃·탈퇴
  NextickWatch/WatchSessionStore.swift  (수정) 로그아웃 시 토큰 지우기
docs/runbooks/push-spike-device-check.md   (수정) 개발 세션 대신 실제 로그인
docs/runbooks/login-device-check.md        로그인 실기기 확인
```

---

### Task 1: 계정 스키마와 설정

**Files:**
- Create: `server/migrations/002_accounts.sql`
- Modify: `server/src/config.ts`, `server/.env.example`, `server/test/helpers.ts` (`testConfig`), `server/test/migrate.test.ts`, `deploy/helm/nextick/templates/_helpers.tpl`, `deploy/helm/nextick/values.yaml`, `docs/runbooks/deploy-k8s.md`

**Interfaces:**
- Produces: 테이블 `identities`, `refresh_tokens`, `users`의 새 열. `Config.auth`:
  ```ts
  auth: {
    termsVersion: string            // TERMS_VERSION, 기본 '2026-12-06'
    apple: { clientId: string; teamId: string; keyId?: string; keyP8?: string } // APPLE_CLIENT_ID 기본 'ai.breadlab.nextick', teamId는 APNS_TEAM_ID, SIWA_KEY_ID, SIWA_KEY_P8
    googleClientId?: string         // GOOGLE_CLIENT_ID
    kakaoAppId?: string             // KAKAO_APP_ID
  }
  ```

- [ ] **Step 1: 마이그레이션 테스트 작성** — `migrate.test.ts`에 `002_accounts 적용 후 identities·refresh_tokens가 있고 users에 nickname 열이 있다` 추가: `information_schema.columns`로 `users.nickname`, `users.terms_version`, `users.terms_agreed_at`, `users.age_confirmed_at`, `identities.(provider, subject, user_id, apple_refresh_token)`, `refresh_tokens.(user_id, token_hash, expires_at, revoked_at)` 존재 확인. 그리고 `identities`에 `provider='naver'` 삽입이 check 위반으로 실패하는지 확인.
- [ ] **Step 2: 실패 확인** — `cd server && npx vitest run test/migrate.test.ts` → FAIL.
- [ ] **Step 3: `002_accounts.sql` 작성**
  - `users`에 `nickname text unique`, `terms_version text`, `terms_agreed_at timestamptz`, `age_confirmed_at timestamptz` 추가. 모두 null 허용(1단계 개발 사용자 행이 운영 DB에 남아 있다).
  - `identities(provider text not null check (provider in ('apple','google','kakao')), subject text not null, user_id uuid not null references users(id) on delete cascade, apple_refresh_token text, created_at timestamptz not null default now(), primary key (provider, subject))`, `create index identities_user on identities(user_id)`.
  - `refresh_tokens(id uuid primary key default gen_random_uuid(), user_id uuid not null references users(id) on delete cascade, token_hash text not null unique, expires_at timestamptz not null, revoked_at timestamptz, created_at timestamptz not null default now())`, `create index refresh_tokens_user on refresh_tokens(user_id)`.
- [ ] **Step 4: `loadConfig`에 `auth` 추가** — 위 Interfaces 그대로. 선택 값은 빈 문자열이면 `undefined`. 필수 목록(`REQUIRED`)은 바꾸지 않는다. `testConfig`에는 `auth: { termsVersion: '2026-12-06', apple: { clientId: 'ai.breadlab.nextick', teamId: 'TESTTEAMID' }, googleClientId: 'test-google-client', kakaoAppId: '1234' }`를 기본으로 넣는다.
- [ ] **Step 5: 배포 설정** — `.env.example`에 `TERMS_VERSION`, `APPLE_CLIENT_ID`, `SIWA_KEY_ID`, `SIWA_KEY_P8`, `GOOGLE_CLIENT_ID`, `KAKAO_APP_ID`를 한국어 주석과 함께 추가. Helm `nextick.appEnv`에 `SIWA_KEY_ID`, `SIWA_KEY_P8`은 `nextick-secrets`에서 `optional: true`로, `GOOGLE_CLIENT_ID`, `KAKAO_APP_ID`, `TERMS_VERSION`은 `values.yaml`의 `auth.googleClientId`, `auth.kakaoAppId`, `auth.termsVersion`(기본 `"2026-12-06"`, 앞 두 개는 `""`)에서 넣는다. `deploy-k8s.md`의 Secret 생성 예시에 `SIWA_KEY_ID`, `SIWA_KEY_P8` 추가와 "이미 만든 Secret에 키 추가" 명령(`kubectl ... patch secret` 대신 `create secret ... --dry-run=client -o yaml | kubectl apply -f -`)을 적는다.
- [ ] **Step 6: 확인** — `npx vitest run` 전체 PASS, `npm run typecheck` 통과, `helm lint deploy/helm/nextick --set image.tag=x` 통과.
- [ ] **Step 7: 커밋** — `feat(server): add account schema and login config`

### Task 2: 공급자 자격 증명 검증

**Files:**
- Create: `server/src/accounts/providers.ts`, `server/test/providers.test.ts`
- Modify: `server/test/helpers.ts` (가짜 JWKS, 가짜 카카오 서버)

**Interfaces:**
- Consumes: `Config.auth` (Task 1)
- Produces:
  ```ts
  export type Provider = 'apple' | 'google' | 'kakao'
  export class InvalidCredentialError extends Error {}
  export class ProviderDisabledError extends Error {}
  export class ProviderUnavailableError extends Error {}   // 네트워크·5xx
  export type ProviderEndpoints = {
    appleJwks: JWTVerifyGetKey     // 기본 createRemoteJWKSet('https://appleid.apple.com/auth/keys')
    googleJwks: JWTVerifyGetKey    // 기본 createRemoteJWKSet('https://www.googleapis.com/oauth2/v3/certs')
    kakaoApiBase: string           // 기본 'https://kapi.kakao.com'
  }
  export function defaultProviderEndpoints(): ProviderEndpoints
  export async function verifyCredential(
    provider: Provider, credential: string, auth: Config['auth'], endpoints: ProviderEndpoints,
  ): Promise<{ subject: string }>
  // test/helpers.ts
  export async function fakeJwks(): Promise<{ jwks: JWTVerifyGetKey; sign(claims: JWTPayload, opts?: { expiresIn?: string }): Promise<string> }>
  export async function startFakeKakao(handler: (authorization: string) => { status: number; body?: unknown }): Promise<{ url: string; close(): Promise<void> }>
  ```
- 규칙:
  - Apple: `jwtVerify(credential, appleJwks, { issuer: 'https://appleid.apple.com', audience: auth.apple.clientId })`, subject = `sub`.
  - Google: `googleClientId` 없으면 `ProviderDisabledError`. `issuer: ['https://accounts.google.com', 'accounts.google.com']`, `audience: googleClientId`, subject = `sub`.
  - 카카오: `kakaoAppId` 없으면 `ProviderDisabledError`. `GET {kakaoApiBase}/v1/user/access_token_info`, `Authorization: Bearer <credential>`. 401·400 → `InvalidCredentialError`, 그 밖의 비정상 응답·네트워크 오류 → `ProviderUnavailableError`. 응답 `app_id`가 `kakaoAppId`와 다르면 `InvalidCredentialError`(다른 앱이 받은 토큰). subject = `String(id)`.
  - jose 검증 실패(서명, 만료, iss, aud)는 모두 `InvalidCredentialError`.

- [ ] **Step 1: 테스트 작성** (`providers.test.ts`, 가짜 JWKS로 서명)
  - `Apple: 올바른 토큰이면 sub를 돌려준다`
  - `만료된 Apple ID 토큰은 invalid_credential` (expiresIn `-1m`)
  - `Apple: aud가 번들 ID가 아니면 invalid_credential`
  - `Google: iss가 accounts.google.com이어도 통과` / `aud 불일치면 invalid_credential`
  - `Google: googleClientId가 없으면 ProviderDisabledError`
  - `카카오: app_id가 같으면 id를 문자열로 돌려준다` (`{ id: 4242, app_id: 1234 }` → `'4242'`)
  - `카카오: 다른 앱의 토큰(app_id 불일치)은 invalid_credential`
  - `카카오: 401이면 invalid_credential, 500이면 ProviderUnavailableError`
- [ ] **Step 2: 실패 확인** — `npx vitest run test/providers.test.ts` → FAIL.
- [ ] **Step 3: `providers.ts` 구현** — 위 규칙대로. 카카오 호출은 `fetch`, 타임아웃 5초(`AbortSignal.timeout(5000)`).
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS.
- [ ] **Step 5: 커밋** — `feat(server): verify Apple, Google and Kakao credentials`

### Task 3: Apple 코드 교환·토큰 해지·서버 알림

**Files:**
- Create: `server/src/accounts/apple.ts`, `server/test/apple.test.ts`

**Interfaces:**
- Consumes: `Config.auth.apple`, `ProviderEndpoints.appleJwks`, 에러 클래스(Task 2)
- Produces:
  ```ts
  export type AppleClient = {
    exchangeCode(code: string): Promise<{ refreshToken: string }>   // InvalidCredentialError | ProviderUnavailableError | ProviderDisabledError(키 없음)
    revoke(refreshToken: string): Promise<void>                     // 실패 시 ProviderUnavailableError
    verifyNotification(payload: string): Promise<{ type: string; sub: string }>  // InvalidCredentialError
  }
  export function createAppleClient(apple: Config['auth']['apple'], jwks: JWTVerifyGetKey, baseUrl?: string /* 기본 'https://appleid.apple.com' */): AppleClient
  export function appleClientSecret(apple: Required<Config['auth']['apple']>, now: Date): Promise<string>
  ```
- 규칙:
  - client secret: ES256, 헤더 `kid = keyId`, 클레임 `iss = teamId`, `iat = now`, `exp = now + 5분`, `aud = 'https://appleid.apple.com'`, `sub = clientId`. 키는 `importPKCS8(keyP8, 'ES256')`.
  - 코드 교환: `POST {baseUrl}/auth/token`, form `client_id, client_secret, code, grant_type=authorization_code`. 400(`invalid_grant`) → `InvalidCredentialError`, 그 밖 → `ProviderUnavailableError`. 응답의 `refresh_token`만 쓴다(`id_token`의 이메일은 버린다).
  - 해지: `POST {baseUrl}/auth/revoke`, form `client_id, client_secret, token, token_type_hint=refresh_token`. 200이 아니면 `ProviderUnavailableError`.
  - 서버 알림: 본문 `{ payload: "<JWS>" }`의 `payload`를 `jwtVerify(payload, jwks, { issuer: 'https://appleid.apple.com', audience: clientId })`, `events` 클레임(JSON 문자열)을 파싱해 `{ type, sub }`.
  - 구현 전에 Apple 문서 "Processing changes for Sign in with Apple accounts"에서 이벤트 형식을 확인하고, 다르면 이 계획의 규칙을 문서대로 고치고 그 사실을 커밋 메시지에 적는다.

- [ ] **Step 1: 테스트 작성** (`apple.test.ts`, 가짜 Apple HTTP 서버는 `node:http`로 띄운다)
  - `client secret의 헤더 kid와 클레임 iss·sub·aud가 맞다` (테스트용 `generateKeyPair('ES256')` → `exportPKCS8`)
  - `exchangeCode는 form 필드를 보내고 refresh_token을 돌려준다`
  - `exchangeCode가 invalid_grant면 InvalidCredentialError`
  - `revoke는 token_type_hint=refresh_token으로 보낸다` / `500이면 ProviderUnavailableError`
  - `키가 없으면 exchangeCode가 ProviderDisabledError`
  - `verifyNotification은 events의 type과 sub를 돌려준다` (가짜 JWKS로 서명, `events: JSON.stringify({ type: 'account-delete', sub: 'a1', event_time: 0 })`)
- [ ] **Step 2: 실패 확인** — `npx vitest run test/apple.test.ts` → FAIL.
- [ ] **Step 3: `apple.ts` 구현**
- [ ] **Step 4: 통과 확인**
- [ ] **Step 5: 커밋** — `feat(server): Apple code exchange, token revoke and notifications`

### Task 4: 토큰 서비스와 인증 훅

**Files:**
- Create: `server/src/accounts/tokens.ts`, `server/test/tokens.test.ts`
- Modify: `server/src/auth.ts`, `server/src/app.ts`, `server/test/helpers.ts`

**Interfaces:**
- Produces:
  ```ts
  // auth.ts
  export function issueAccessToken(userId: string, secret: string): Promise<string>   // 만료 '1h'로 변경
  export function requireUser(secret: string, pool: pg.Pool): AuthHook                // JWT 검증 후 users에 있는지 확인, 없으면 401 unauthorized
  // tokens.ts
  export const REFRESH_TTL_DAYS = 60
  export type TokenPair = { accessToken: string; refreshToken: string }
  export async function issueTokens(c: pg.Pool | pg.PoolClient, userId: string, secret: string): Promise<TokenPair>
  export async function rotateRefreshToken(pool: pg.Pool, refreshToken: string, secret: string): Promise<TokenPair>  // 실패 시 InvalidRefreshTokenError
  export async function revokeRefreshToken(pool: pg.Pool, userId: string, refreshToken: string): Promise<void>
  export async function revokeAllRefreshTokens(c: pg.Pool | pg.PoolClient, userId: string): Promise<void>
  export class InvalidRefreshTokenError extends Error {}
  // helpers.ts
  export async function createTestUser(pool: pg.Pool, secret?: string): Promise<{ userId: string; accessToken: string; auth: { authorization: string } }>
  ```
- 규칙: 리프레시 토큰 = `randomBytes(32).toString('base64url')`, 저장은 `sha256` hex. 회전은 트랜잭션에서 `select ... for update`로 행을 잠그고, 만료면 실패, `revoked_at`이 이미 있으면 **그 사용자의 모든 리프레시 토큰을 무효로 하고** 실패, 정상이면 `revoked_at = now()` 후 새 쌍 발급. `createTestUser`는 `users`에 닉네임 `테스트<6자리>`로 행을 넣고 `issueAccessToken`을 쓴다.

- [ ] **Step 1: 테스트 작성** (`tokens.test.ts`)
  - `issueTokens는 해시만 저장한다` (DB의 `token_hash`가 원문과 다르고 sha256과 같다)
  - `회전하면 새 쌍을 주고 옛 토큰은 다시 쓸 수 없다`
  - `이미 회전한 토큰을 다시 쓰면 그 사용자의 모든 리프레시 토큰이 무효` (다른 기기용으로 발급한 토큰도 이후 회전 실패)
  - `만료된 리프레시 토큰은 InvalidRefreshTokenError` (`expires_at`을 과거로 update)
  - `액세스 토큰 만료는 1시간` (`decodeJwt`로 `exp - iat === 3600`)
  - `없는 사용자의 토큰은 401` (`createTestUser` 후 `delete from users`, `GET /v1/me/button-labels` → 401)
- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현** — `requireUser`를 `(secret, pool)`로 바꾸고 `app.ts` 호출부 수정. `completions.test.ts`, `dev-flow.test.ts`의 `/v1/dev/session` 사용을 `createTestUser`로 바꾼다(엔드포인트 삭제는 Task 5).
- [ ] **Step 4: 통과 확인** — `npx vitest run` 전체 PASS.
- [ ] **Step 5: 커밋** — `feat(server): refresh token rotation and user check in auth hook`

### Task 5: 로그인·리프레시·로그아웃 API

**Files:**
- Create: `server/src/accounts/nickname.ts`, `server/src/routes/auth.ts`, `server/test/auth-routes.test.ts`, `server/test/nickname.test.ts`
- Modify: `server/src/app.ts`, `server/src/routes/dev.ts`, `server/test/dev-flow.test.ts`

**Interfaces:**
- Consumes: Task 2 `verifyCredential`, Task 3 `AppleClient`, Task 4 토큰 함수
- Produces:
  ```ts
  // nickname.ts
  export function generateNickname(random?: () => number): string   // `${형용사}${동물}${4자리 숫자}`, 12자 이하
  export function normalizeNickname(input: string): string | null   // trim 후 2~12자, 한글 음절·영문·숫자만, 아니면 null
  export async function insertUserWithNickname(c: pg.PoolClient, fields: { termsVersion: string }): Promise<{ id: string; nickname: string }>  // unique 충돌 시 최대 5번 새로 생성
  // app.ts
  export type AppDeps = { config: Config; pool: pg.Pool; providers?: ProviderEndpoints; apple?: AppleClient }  // 없으면 기본값 생성
  ```
- API:
  - `POST /v1/auth/login` 본문 `{ provider: 'apple'|'google'|'kakao', credential: string(1~8192자), authorizationCode?: string, consent?: { termsVersion: string, ageConfirmed: boolean } }`
    - 자격 증명 검증 실패 `401 invalid_credential`, 공급자 설정 없음 `503 provider_disabled`, 공급자 장애 `502 provider_unavailable`.
    - 기존 계정: `200 { status: 'signed_in', isNew: false, accessToken, refreshToken, user: { id, nickname } }`. Apple이고 저장된 `apple_refresh_token`이 없고 `authorizationCode`가 있으면 교환해 저장한다(실패해도 로그인은 성공).
    - 새 계정이고 `consent` 없음: 계정을 만들지 않고 `200 { status: 'signup_required', termsVersion }`.
    - 새 계정이고 `consent.termsVersion !== config.auth.termsVersion` 또는 `ageConfirmed !== true`: `400 consent_invalid`.
    - 새 Apple 계정인데 `authorizationCode` 없음: `400 authorization_code_required`. 있으면 **계정을 만들기 전에** 교환하고, 실패하면 만들지 않고 해당 오류를 준다.
    - 가입: 트랜잭션에서 `insertUserWithNickname`(약관 버전, `terms_agreed_at = now()`, `age_confirmed_at = now()`) → `identities`에 `on conflict (provider, subject) do nothing`. 충돌이면 롤백하고 기존 계정으로 로그인 처리(동시 가입). 응답 `isNew: true`.
  - `POST /v1/auth/refresh` 본문 `{ refreshToken }` → `200 { accessToken, refreshToken }`, 실패 `401 invalid_refresh_token`.
  - `POST /v1/auth/logout` (인증 필요) 본문 `{ refreshToken: string, apnsToken?: string }` → 그 사용자의 해당 리프레시 토큰 무효, `apnsToken`이 있으면 그 사용자의 그 기기 행 삭제, `204`.
  - `/v1/dev/session` 삭제. `/v1/dev/test-routines`는 3단계까지 `DEV_AUTH_ENABLED`일 때만 유지.

- [ ] **Step 1: 닉네임 테스트** (`nickname.test.ts`)
  - `generateNickname은 12자 이하이고 normalizeNickname을 통과한다` (1,000번)
  - `normalizeNickname: '  수달  ' → '수달'`, `'a' → null`, `'가나다라마바사아자차카타파' (13자) → null`, `'수달🦦' → null`, `'Otter_1' → null`, `'수달Otter12' → '수달Otter12'`
- [ ] **Step 2: 라우트 테스트** (`auth-routes.test.ts`, `buildApp`에 가짜 JWKS·가짜 카카오·가짜 `AppleClient` 주입)
  - `새 Google 계정이고 동의가 없으면 signup_required이고 users가 늘지 않는다`
  - `동의와 함께 다시 보내면 가입되고 isNew true, 닉네임이 있다, users.terms_version='2026-12-06'`
  - `ageConfirmed false면 400 consent_invalid` / `termsVersion이 다르면 400 consent_invalid`
  - `기존 계정은 동의 없이 signed_in, isNew false, 같은 user id`
  - `같은 공급자 계정의 동시 가입은 사용자 하나` (`Promise.all`로 두 번)
  - `같은 sub라도 공급자가 다르면 다른 계정`
  - `새 Apple 계정에 authorizationCode가 없으면 400 authorization_code_required`
  - `새 Apple 계정은 코드 교환한 refresh token을 identities에 저장한다` / `코드 교환 실패면 계정을 만들지 않는다`
  - `만료된 Apple ID 토큰은 invalid_credential` (라우트 수준 401)
  - `카카오 설정이 없으면 503 provider_disabled`
  - `refresh는 새 쌍을 주고, 잘못된 토큰은 401 invalid_refresh_token`
  - `logout 후 그 refresh token은 쓸 수 없고 지정한 기기 행이 지워진다` (다른 사용자의 기기 행은 남는다)
  - `/v1/dev/session은 404` (`dev-flow.test.ts`의 기존 404 테스트를 devAuth가 켜져 있어도 404로 바꾼다)
- [ ] **Step 3: 실패 확인** — `npx vitest run test/nickname.test.ts test/auth-routes.test.ts` → FAIL.
- [ ] **Step 4: 구현** — 닉네임 단어는 형용사 10개 이상, 동물 10개 이상, 각 2~4자로 고른다(예: 성실한, 부지런한 / 수달, 다람쥐). 오류 클래스→HTTP 매핑은 `routes/auth.ts` 한 곳에 둔다.
- [ ] **Step 5: 통과 확인** — `npx vitest run` 전체 PASS, `npm run typecheck`.
- [ ] **Step 6: 커밋** — `feat(server): login, refresh and logout API`

### Task 6: 내 정보·닉네임 변경·탈퇴·Apple 서버 알림

**Files:**
- Modify: `server/src/routes/me.ts`, `server/src/routes/auth.ts`
- Create: `server/test/me.test.ts`

**Interfaces:**
- Consumes: Task 3 `AppleClient.revoke`, `verifyNotification`, Task 4 `revokeAllRefreshTokens`, Task 5 `normalizeNickname`
- API:
  - `GET /v1/me` → `{ id, nickname, provider }` (`provider`는 그 사용자의 identities 중 하나, 없으면 `null` — 1단계 개발 사용자).
  - `PATCH /v1/me` 본문 `{ nickname }` → `200 { id, nickname }`, 형식 위반 `400 nickname_invalid`, 중복 `409 nickname_taken`(unique 위반 23505로 판정).
  - `DELETE /v1/me` → 그 사용자의 `apple_refresh_token`들을 읽고, `delete from users where id = $1`(연쇄 삭제)한 뒤, 읽어 둔 토큰마다 `apple.revoke` 시도. 해지 실패는 `app.log.error({ event: 'apple_revoke_failed', userId })`로 남기고 응답은 `204`(토큰 원문은 로그에 넣지 않는다).
  - `POST /v1/auth/apple/notifications` (인증 없음) 본문 `{ payload }` → 검증 실패 `400`. `account-delete`면 그 Apple `sub`의 사용자를 삭제(해지 호출 없이), `consent-revoked`면 그 사용자의 리프레시 토큰을 모두 무효, 그 밖의 이벤트는 무시. 항상 `200`(검증 성공 시).

- [ ] **Step 1: 테스트 작성** (`me.test.ts`)
  - `GET /v1/me는 닉네임과 공급자를 준다`
  - `닉네임 앞뒤 공백은 잘라 저장한다` / `이모지는 400 nickname_invalid` / `1자, 13자는 400` / `이미 쓰는 닉네임은 409 nickname_taken`
  - `탈퇴하면 users·identities·devices·deliveries·completions·refresh_tokens에서 그 사용자 행이 모두 사라진다` (다른 사용자 행은 남는다)
  - `Apple 사용자 탈퇴 시 저장된 refresh token으로 revoke를 부른다` / `revoke가 실패해도 204이고 행은 지워진다`
  - `탈퇴 직후 같은 액세스 토큰은 401`
  - `Apple account-delete 알림이면 그 사용자를 지운다` / `consent-revoked면 리프레시만 무효` / `서명이 틀리면 400`
- [ ] **Step 2: 실패 확인**
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 전체 PASS, typecheck.
- [ ] **Step 5: 커밋** — `feat(server): me endpoints, account deletion and Apple notifications`

### Task 7: NextickKit 인증 세션과 API

**Files:**
- Create: `ios/NextickKit/Sources/NextickKit/AuthSession.swift`, `ios/NextickKit/Tests/NextickKitTests/AuthSessionTests.swift`
- Modify: `ios/NextickKit/Sources/NextickKit/APIClient.swift`, `ios/NextickKit/Sources/NextickKit/Models.swift`, `ios/NextickKit/Tests/NextickKitTests/APIClientTests.swift`

**Interfaces:**
- Consumes: Task 5·6 API 형식
- Produces:
  ```swift
  public enum AuthProvider: String, Codable, Sendable { case apple, google, kakao }
  public struct Tokens: Codable, Equatable, Sendable { public let accessToken: String; public let refreshToken: String }
  public struct Me: Codable, Equatable, Sendable { public let id: String; public let nickname: String?; public let provider: AuthProvider? }
  public struct Consent: Encodable, Sendable { public let termsVersion: String; public let ageConfirmed: Bool }
  public enum LoginResult: Equatable, Sendable { case signedIn(Tokens, Me, isNew: Bool); case signupRequired(termsVersion: String) }
  public protocol TokenStore: Sendable { func load() -> Tokens?; func save(_ tokens: Tokens?) }
  public actor AuthSession {
    public init(store: TokenStore, refresher: @escaping @Sendable (String) async throws -> Tokens)
    public var tokens: Tokens? { get }
    public func set(_ tokens: Tokens?)
    public func accessToken() -> String?
    public func refresh(after failedAccessToken: String) async throws -> String   // 이미 다른 호출이 바꿨으면 새 토큰을 바로 돌려준다. 진행 중이면 그 결과를 기다린다(한 번만 보냄). 실패하면 tokens를 nil로 저장하고 APIError.signedOut
  }
  public enum APIError: Error, Equatable { case http(status: Int, code: String?); case invalidResponse; case signedOut }
  // APIClient
  public init(baseURL: URL, auth: AuthSession?, session: URLSession = .shared)
  public convenience init(baseURL: URL, accessToken: String?, session: URLSession = .shared)  // Watch용: 리프레시 없이 401이면 signedOut
  public func login(provider: AuthProvider, credential: String, authorizationCode: String?, consent: Consent?) async throws -> LoginResult
  public func refresh(refreshToken: String) async throws -> Tokens
  public func logout(refreshToken: String, apnsToken: String?) async throws
  public func me() async throws -> Me
  public func updateNickname(_ nickname: String) async throws -> Me
  public func deleteAccount() async throws
  ```
- 규칙: 인증이 필요한 요청이 401이면 `auth.refresh(after:)` 후 한 번만 다시 보낸다. 다시 401이면 `APIError.signedOut`. `createDevSession()`은 삭제한다. 기존 `APIError.http(status:)` 사용처는 `code`를 함께 받도록 고친다(본문 `{"error": ...}`를 읽어 넣는다).

- [ ] **Step 1: 테스트 작성** (기존 `StubProtocol` 사용)
  - `login: signup_required 응답을 signupRequired로 바꾼다` / `signed_in이면 Tokens와 Me`
  - `login 본문에 consent와 authorizationCode가 들어간다`
  - `401이면 refresh 후 새 토큰으로 한 번 재시도한다` (두 번째 요청의 Authorization 헤더 확인)
  - `동시 401이어도 refresh는 한 번` (두 요청을 `async let`, refresher 호출 수 1)
  - `refresh가 실패하면 tokens가 nil로 저장되고 signedOut`
  - `오류 본문의 error 코드가 APIError.http의 code로 들어간다` (409 `nickname_taken`)
- [ ] **Step 2: 실패 확인** — `cd ios/NextickKit && swift test 2>&1 | grep -E "Executed|error:"` → 실패.
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인** — 같은 명령에서 `Executed N tests, with 0 failures`.
- [ ] **Step 5: 커밋** — `feat(kit): auth session with single-flight refresh and account API`

### Task 8: iOS 프로젝트 설정과 공급자 로그인

**Files:**
- Modify: `ios/project.yml`, `ios/NextickApp/Info.plist`·`Info-Debug.plist`(XcodeGen 속성으로), `ios/NextickApp/NextickApp.swift`
- Create: `ios/NextickApp/Auth/ProviderSignIn.swift`

**Interfaces:**
- Produces:
  ```swift
  struct ProviderCredential { let provider: AuthProvider; let credential: String; let authorizationCode: String? }
  enum ProviderSignInError: Error { case cancelled, failed(String) }
  @MainActor enum ProviderSignIn {
    static var availableProviders: [AuthProvider] { get }   // 빌드 설정 값이 빈 공급자는 뺀다. Apple은 항상
    static func signIn(_ provider: AuthProvider) async throws -> ProviderCredential  // Apple은 ASAuthorizationController, requestedScopes = []
    static func handleOpenURL(_ url: URL) -> Bool          // 카카오·Google 콜백
    static func signOut(_ provider: AuthProvider) async     // 카카오 logout, Google signOut, 오류 무시
    static func disconnect(_ provider: AuthProvider) async  // 탈퇴용: 카카오 unlink, Google disconnect, 오류 무시
  }
  ```
- 설정:
  - 패키지: `https://github.com/google/GoogleSignIn-iOS`(제품 `GoogleSignIn`), `https://github.com/kakao/kakao-ios-sdk`(제품 `KakaoSDKCommon`, `KakaoSDKAuth`, `KakaoSDKUser`). 구현 시점의 최신 정식 버전을 `exactVersion`으로 고정한다. SDK 호출 방법은 각 공식 문서(Google "Integrate Google Sign-In into your iOS app", Kakao Developers "카카오 로그인 > iOS")를 확인하고 쓴다.
  - 권한: entitlements에 `com.apple.developer.applesignin: [Default]` 추가.
  - 빌드 설정: `GOOGLE_CLIENT_ID`, `GOOGLE_REVERSED_CLIENT_ID`, `KAKAO_NATIVE_APP_KEY`(기본 빈 값), `API_BASE_URL`(Debug·Release 모두 `https://nextick.k6s.app`). Info.plist: `GIDClientID = $(GOOGLE_CLIENT_ID)`, `KakaoNativeAppKey = $(KAKAO_NATIVE_APP_KEY)`, `APIBaseURL = $(API_BASE_URL)`, `CFBundleURLTypes`에 `$(GOOGLE_REVERSED_CLIENT_ID)`와 `kakao$(KAKAO_NATIVE_APP_KEY)`, `LSApplicationQueriesSchemes`에 `kakaokompassauth`, `kakaolink`.
  - 앱 시작 때 카카오 키가 있으면 SDK 초기화. `.onOpenURL`에서 `ProviderSignIn.handleOpenURL`.

- [ ] **Step 1: 설정과 `ProviderSignIn.swift` 작성**
- [ ] **Step 2: 빌드 확인** — `cd ios && xcodegen generate && xcodebuild -scheme NextickApp -destination 'generic/platform=iOS Simulator' build 2>&1 | tail -3` → `** BUILD SUCCEEDED **`. Watch 스킴도 같은 방식으로 성공.
- [ ] **Step 3: 커밋** — `feat(ios): add Sign in with Apple, Google and Kakao SDKs`

### Task 9: 로그인·약관·내 정보 화면과 세션 저장

**Files:**
- Create: `ios/NextickApp/Auth/AuthFlow.swift`, `ios/NextickApp/Auth/LoginView.swift`, `ios/NextickApp/Auth/ConsentView.swift`, `ios/NextickApp/Account/MyInfoView.swift`, `ios/NextickApp/RootView.swift`
- Modify: `ios/NextickApp/SessionStore.swift`, `ios/NextickApp/NextickApp.swift`, `ios/NextickApp/DevSettingsView.swift`, `ios/NextickApp/WatchBridge.swift`, `ios/NextickWatch/WatchSessionStore.swift`, `ios/NextickApp/Localizable.xcstrings`, `ios/NextickWatch/Localizable.xcstrings`

**Interfaces:**
- Consumes: Task 7 `APIClient`, `AuthSession`, Task 8 `ProviderSignIn`
- Produces:
  ```swift
  @MainActor @Observable final class AuthFlow {
    enum Step: Equatable { case idle, working, needsConsent(termsVersion: String), failed(String) }
    var step: Step
    func start(_ provider: AuthProvider) async     // signIn → login(consent: nil)
    func agree(termsVersion: String) async         // 저장해 둔 ProviderCredential로 login(consent:)
    func cancelConsent()
  }
  // SessionStore에 추가
  var me: Me?
  var isSignedIn: Bool { get }
  func signedIn(_ tokens: Tokens, _ me: Me) async   // 저장, 알림 권한 요청, 기기 등록, 카테고리 동기화, Watch 갱신
  func logout() async                               // 서버 logout(apnsToken 포함) → ProviderSignIn.signOut → 로컬 정리
  func deleteAccount() async throws                 // ProviderSignIn.disconnect → 서버 DELETE → 로컬 정리
  ```
- 규칙:
  - 토큰 두 개를 Keychain(`AfterFirstUnlock`, 기존 `Keychain` 사용)에 저장하는 `TokenStore` 구현을 `SessionStore.swift`에 둔다. 서버 주소는 Info.plist `APIBaseURL`. Debug에서만 `DevSettingsView`로 덮어쓸 수 있다.
  - 리프레시로 토큰이 바뀌면 Watch에 새 액세스 토큰을 보낸다. Watch는 `APIClient(baseURL:accessToken:)`을 쓰고, `signedOut`이면 결과에 `다시 로그인이 필요해요`를 남긴다. 로그아웃·탈퇴·`signedOut` 때 Watch에 `["signedOut": true]`를 보내고, Watch는 토큰·문구를 지운다.
  - 로컬 정리: Keychain 삭제, `setNotificationCategories([])`, `me = nil`.
  - `RootView`: 로그인 안 됨 → `LoginView`. 로그인 됨 → `TabView`에 "내 정보"(`MyInfoView`), Debug 빌드면 "검증"(`DevSettingsView`, 개발 세션 섹션 삭제) 탭 추가.
  - Apple ID 토큰 만료로 `invalid_credential`이 오면 `failed("로그인 시간이 지났어요. 다시 시도해 주세요.")`로 바꾸고 약관 화면을 닫는다.
- 문구(그대로):
  - ①: 제목 `Nextick`, 부제 `알림이 오면 버튼 하나로 끝내는 루틴`, 버튼 Apple 시스템 버튼(`SignInWithAppleButton` 스타일 `.signIn`), `카카오로 계속하기`, `Google로 계속하기`. 동의는 ㉒에서 받으므로 하단 안내 문구는 넣지 않는다.
  - ㉒: 제목 `시작하기 전에 확인해 주세요`, 토글 `[필수] 이용약관에 동의합니다`(옆 `보기` → `https://breadlab.ai/nextick/terms/`), 토글 `[필수] 만 16세 이상입니다`, 링크 `개인정보처리방침 보기`(→ `https://breadlab.ai/nextick/privacy/`), 버튼 `동의하고 시작하기`(두 토글이 모두 켜져야 활성), `취소`.
  - ㉞: 행 `닉네임`(탭하면 ㉟), `로그인 방식`(Apple/카카오/Google), `로그아웃`, `회원 탈퇴`.
  - ㉟: 입력 안내 `2~12자, 한글·영문·숫자`, 오류 `이미 쓰는 닉네임이에요`, `2~12자 한글, 영문, 숫자만 쓸 수 있어요`, 버튼 `저장`.
  - ㊶: 확인 창 제목 `정말 탈퇴할까요?`, 본문 `내 루틴과 완료 기록이 모두 삭제되고 되돌릴 수 없어요. 백업에 남은 정보도 30일 뒤 삭제돼요.`, 버튼 `탈퇴하기`(destructive), `취소`. 실패 시 `탈퇴하지 못했어요. 잠시 후 다시 시도해 주세요.`
  - 로그인 실패 공통: `로그인하지 못했어요. 다시 시도해 주세요.` 사용자가 취소하면 아무것도 보이지 않는다.

- [ ] **Step 1: 화면·흐름·저장 구현**
- [ ] **Step 2: 빌드 확인** — Task 8 Step 2와 같은 명령으로 iPhone·Watch 모두 `** BUILD SUCCEEDED **`. `cd ios/NextickKit && swift test` 통과 유지.
- [ ] **Step 3: 커밋** — `feat(ios): login, consent and my info screens`

### Task 10: 배포와 실기기 확인 문서

**Files:**
- Create: `docs/runbooks/login-device-check.md`
- Modify: `docs/runbooks/push-spike-device-check.md`, `docs/superpowers/specs/2026-11-01-nextick-routine-app-design.md` (10장 준비물 상태만)

- [ ] **Step 1: `login-device-check.md` 작성** — 준비(사용자가 준비할 것 표, Secret에 `SIWA_KEY_ID`·`SIWA_KEY_P8` 추가 명령, `deploy/deploy.sh --set auth.googleClientId=... --set auth.kakaoAppId=...`, Xcode 빌드 설정에 앱 키 넣는 위치)와 확인 표:
  | # | 확인 | 기대 결과 |
  |---|---|---|
  | 1 | 공급자별 첫 로그인 | 약관 화면 → 동의 후 홈, `users`에 행 1개, `identities.provider` 맞음, 이메일·이름 열 없음 |
  | 2 | 로그아웃 후 같은 계정 재로그인 | 약관 화면 없이 같은 user id |
  | 3 | 약관 화면에서 16세 토글 끔 | `동의하고 시작하기` 비활성 |
  | 4 | 닉네임 변경, 중복 닉네임 | 저장됨 / `이미 쓰는 닉네임이에요` |
  | 5 | 앱 1시간 이상 둔 뒤 알림 버튼 완료 | 완료 기록 1건(리프레시 동작) |
  | 6 | Apple 계정 탈퇴 | DB에서 사용자 행 없음, 워커 로그 오류 없음, iPhone 설정 > Apple 계정 > Apple로 로그인에서 Nextick 사라짐 |
  | 7 | 카카오·Google 계정 탈퇴 | DB 행 없음, 같은 계정으로 다시 로그인하면 약관 화면(새 계정) |
  DB 조회는 `kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "..."`.
- [ ] **Step 2: `push-spike-device-check.md`의 "개발 세션 만들기" 단계를 "로그인"으로 바꾼다.**
- [ ] **Step 3: 커밋** — `docs: login device check runbook`

---

## 실행 후 사용자에게 넘길 것

- 사이트 문서(약관·개인정보처리방침·지원)에서 네이버 언급 삭제는 사이트 저장소 작업이다.
- 실기기 확인(Task 10 표)과 결과 기록.
- 배포: `deploy/deploy.sh`. 확인이 끝나면 `devAuth`를 끈다.
