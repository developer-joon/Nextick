# 로그인 실기기 확인 런북

iPhone 실기기로 Apple, 카카오, Google 로그인과 가입 동의, 닉네임, 토큰 갱신, 탈퇴를 확인한다. 결과는 마지막 표에 직접 채운다. 서버는 `docs/runbooks/deploy-k8s.md`대로 k6s에 배포되어 있다고 가정한다.

로그인 공급자는 Apple, 카카오, Google 세 개다. 이메일과 실명은 받지 않고 공급자 사용자 ID만 저장한다.

## 준비

### 사용자가 준비할 것

| 항목 | 어디서 | 얻는 값 | 넣는 곳 |
|---|---|---|---|
| Sign in with Apple 키(.p8) | Apple Developer > Keys, Sign in with Apple 켜기, Primary App ID `ai.breadlab.nextick` | Key ID, .p8 파일(저장소 밖) | k6s Secret `SIWA_KEY_ID`, `SIWA_KEY_P8` |
| Apple 서버 알림 URL | Apple Developer > Identifiers > `ai.breadlab.nextick` > Sign in with Apple > Server to Server Notification Endpoint | `https://nextick.k6s.app/v1/auth/apple/notifications` 입력 | Apple Developer 화면 |
| 카카오 앱 | Kakao Developers 앱 등록, iOS 플랫폼에 번들 ID `ai.breadlab.nextick`, 카카오 로그인 켜기. 기본 동의 항목(닉네임) 외에 추가 동의 항목은 요청하지 않는다(서버는 아무것도 더 저장하지 않는다) | 앱 ID(숫자), 네이티브 앱 키 | 앱 ID는 Helm `auth.kakaoAppId`, 네이티브 앱 키는 Xcode `KAKAO_NATIVE_APP_KEY` |
| Google OAuth 클라이언트 | Google Cloud Console > OAuth 클라이언트 ID(iOS), 번들 ID `ai.breadlab.nextick` | 클라이언트 ID, 반전 클라이언트 ID(`com.googleusercontent.apps.…`) | Helm `auth.googleClientId`, Xcode `GOOGLE_CLIENT_ID`, `GOOGLE_REVERSED_CLIENT_ID` |

Google은 출시 전에 OAuth 앱을 프로덕션으로 게시한다. 테스트 상태에서는 테스트 사용자로 등록된 계정만 로그인된다.

.p8은 **저장소 밖**(예: `~/keys/AuthKey_YYYYYYYYYY.p8`)에 두고 절대 커밋하지 않는다. 서버는 파일 경로가 아니라 파일 **내용**을 받는다.

### 서버 설정
Apple 키를 Secret에 추가한다(이미 `nextick-secrets`가 있으므로 추가할 키만 담아 apply하면 병합된다).

```sh
kubectl --context k6s-cluster -n nextick create secret generic nextick-secrets \
  --from-literal=SIWA_KEY_ID=YYYYYYYYYY \
  --from-file=SIWA_KEY_P8="$HOME/keys/AuthKey_YYYYYYYYYY.p8" \
  --dry-run=client -o yaml | kubectl --context k6s-cluster apply -f -
```

카카오·Google 값은 비밀이 아니라 Helm 값이다. `auth.kakaoAppId`에는 네이티브 앱 키가 아니라 카카오 **앱 ID(숫자)**를 넣는다(서버가 토큰 정보의 `app_id`와 비교한다). 숫자가 숫자로 해석되지 않도록 `--set-string`을 쓴다. 배포할 때 넘긴다. 푸시 확인용 개발용 로그인(`devAuth`)은 이 확인 동안 켜 둔다.

```sh
deploy/deploy.sh --set auth.googleClientId=<Google 클라이언트 ID> --set-string auth.kakaoAppId=<카카오 앱 ID> --set devAuth.enabled=true
curl -s https://nextick.k6s.app/readyz   # {"status":"ok"}
```

Secret만 바꾸고 배포하지 않았다면 `kubectl --context k6s-cluster -n nextick rollout restart deploy`로 파드를 다시 띄운다. 한 번 배포하면 이후 배포에서도 같은 `--set`을 매번 넘겨야 한다(빼면 빈 값으로 돌아간다).

### 앱 키 (Xcode 빌드 설정)
`ios/project.yml`의 `NextickApp` 타깃 `settings.base`에 값을 넣고 `cd ios && xcodegen generate`를 다시 실행한다. 값이 비어 있으면 그 공급자 버튼이 숨겨진다.

| 빌드 설정 | 넣을 값 | Info.plist에서 쓰이는 곳 |
|---|---|---|
| `GOOGLE_CLIENT_ID` | Google 클라이언트 ID | `GIDClientID` |
| `GOOGLE_REVERSED_CLIENT_ID` | 반전 클라이언트 ID | URL 스킴(`CFBundleURLSchemes`) |
| `KAKAO_NATIVE_APP_KEY` | 카카오 네이티브 앱 키 | `KakaoNativeAppKey`, URL 스킴 `kakao<키>` |
| `API_BASE_URL` | 기본값 `https://nextick.k6s.app` | `APIBaseURL` |

Sign in with Apple 권한(`com.apple.developer.applesignin`)은 이미 entitlements에 있다. 키 값은 앱 바이너리에 들어가는 공개 값이지만, 지금은 확인용으로만 넣고 커밋 여부는 따로 정한다.

앱 설치 방법(스킴, 대상, Watch)은 `docs/runbooks/push-spike-device-check.md`의 "앱 설치"와 같다.

## DB 확인 쿼리

```sh
ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }
ndb "select left(id::text,8) id, nickname, terms_version, terms_agreed_at, age_confirmed_at from users order by nickname;"
ndb "select provider, left(subject,8) subject, left(user_id::text,8) user_id, apple_refresh_token is not null as has_apple_token, created_at from identities order by created_at;"
ndb "select left(user_id::text,8) user_id, expires_at, revoked_at from refresh_tokens order by created_at;"
ndb "select left(delivery_id::text,8) delivery, source, completed_at from completions order by completed_at;"
```

`users`에는 이메일·이름 열이 없다. `identities`는 공급자와 공급자 사용자 ID만 가진다.

## 확인 절차
매 항목 후 위 쿼리로 확인하고 맨 아래 결과 표에 기록한다. 1번은 Apple, 카카오, Google 각각 새 계정으로 한 번씩 한다.

| # | 확인 | 기대 결과 |
|---|---|---|
| 1 | 공급자별 첫 로그인 | 약관 화면 → 동의 후 홈, `users`에 행 1개, `identities.provider` 맞음, 이메일·이름 열 없음 |
| 2 | 로그아웃 후 같은 계정 재로그인 | 약관 화면 없이 같은 user id |
| 3 | 약관 화면에서 16세 토글 끔 | `동의하고 시작하기` 비활성 |
| 4 | 닉네임 변경, 중복 닉네임 | 저장됨 / `이미 쓰는 닉네임이에요` |
| 5 | 앱 1시간 이상 둔 뒤 알림 버튼 완료 | 완료 기록 1건(리프레시 동작) |
| 6 | Apple 계정 탈퇴 | DB에서 사용자 행 없음, 워커 로그 오류 없음, iPhone 설정 > Apple 계정 > Apple로 로그인에서 Nextick 사라짐 |
| 7 | 카카오·Google 계정 탈퇴 | DB 행 없음, 같은 계정으로 다시 로그인하면 약관 화면(새 계정) |

### 항목별 메모
- **1**: 로그인 직후 `users`와 `identities`를 조회한다.
- **2**: 로그아웃하면 앱이 현재 리프레시 토큰을 폐기한다. `refresh_tokens.revoked_at`이 채워졌는지 본다.
- **5**: 루틴 기능이 들어간 빌드에서는 `docs/runbooks/routines-device-check.md` 8번으로 확인한다(`devAuth` 없이 실제 로그인). 아래는 검증 탭을 쓰는 옛 방법이다. 액세스 토큰은 1시간 뒤 만료된다. 먼저 "검증" 탭에서 알림 허용 → 테스트 루틴 만들기를 한다(`devAuth` 켜짐 필요). 앱을 1시간 이상 둔 뒤 그 알림의 버튼을 누르면 앱이 리프레시를 한 번 보내고 완료가 기록된다. `completions`에 1건이 있고 로그아웃되지 않아야 한다.
- **6**: 탈퇴하면 서버가 운영 DB에서 사용자를 즉시 지우고 Sign in with Apple 토큰을 철회한다. 탈퇴 전에 `ndb` 첫 쿼리로 user id 앞 8자를 적어 두고, 탈퇴 뒤 `users`·`identities`·`refresh_tokens`에 그 값이 없는지 본다. 워커 로그는 `kubectl --context k6s-cluster -n nextick logs deploy/nextick-worker --since=10m`.
- **7**: 탈퇴 직후 같은 계정으로 로그인하면 새 계정이므로 닉네임이 새로 생성되고 약관 화면이 다시 나온다.

## 확인 뒤
확인이 끝나면 `deploy/deploy.sh --set auth.googleClientId=<...> --set-string auth.kakaoAppId=<카카오 앱 ID>`로 `devAuth`를 끈다(옵션을 빼면 꺼진다).

## 결과 기록
실행일: 2026-12-20 / 기기: iPhone (TestFlight 1.0 (1)) / iOS: 미기록

| # | 결과 (OK / 실패) | 메모 |
|---|---|---|
| 1 Apple | OK | 약관 동의 후 가입, apple refresh token 저장, 이메일·이름 없음 |
| 1 카카오 | OK | 닉네임 선택 동의, 서버는 사용자 ID만 저장 |
| 1 Google | OK | 새 GCP 프로젝트(nextick-518222) 클라이언트 |
| 2 | OK | 카카오 재로그인 → 같은 사용자(부지런한사슴9537) |
| 3 | 미확인 | 토글 끔 상태는 따로 보지 않음 |
| 4 | OK | 변경 저장됨, `성실한고래4612` 입력 시 중복 문구 |
| 5 | 보류 | 루틴 화면이 아직 없어 TestFlight 빌드로는 확인 불가. 루틴 기능 구현 뒤 `docs/runbooks/routines-device-check.md` 8번에서 확인 |
| 6 | OK(서버) | 사용자·identities·refresh_tokens 행 삭제, 워커·API 오류 로그 없음. iPhone 설정 목록은 미확인 |
| 7 카카오 | OK | 탈퇴 후 DB 행 없음 |
| 7 Google | OK | 탈퇴 후 DB 행 없음 |
