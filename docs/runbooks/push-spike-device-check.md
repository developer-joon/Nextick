# 푸시 스파이크 실제 기기 확인 런북

iPhone + Apple Watch 실기기로 푸시, 버튼 완료, 중복 처리를 확인한다. 결과는 마지막 표와 "결정 기록"에 직접 채운다.

## 준비

### 1. APNs 키
Apple Developer에서 APNs 키(.p8)를 확인한다. 필요한 값은 Key ID, Team ID(`47F23TM75F`), .p8 파일이다.
.p8은 **저장소 밖**(예: `~/keys/AuthKey_XXXXXXXXXX.p8`)에 두고 절대 커밋하지 않는다. 서버는 파일 경로가 아니라 파일 **내용**을 `APNS_KEY_P8`로 받는다.

### 2. 서버 (터미널 2개: API, 워커)
> k6s에 배포한 서버(`https://nextick.k6s.app`)를 쓰려면 이 단계 대신 `docs/runbooks/deploy-k8s.md`대로 배포하고 개발용 로그인을 켠 뒤, 앱의 서버 주소에 그 주소를 넣는다. 이때 DB 조회는 `kubectl ... exec nextick-postgres-0 -- psql`로 한다.

저장소 루트에서 DB를 띄우고 기기 확인용 DB `nextick_dev`를 만든다(Postgres 17, 포트 54329, 사용자/비밀번호 `nextick`). `nextick_test`는 `npm test`가 매번 지우므로 쓰지 않는다.

```sh
docker compose -f server/docker-compose.test.yml up -d
docker compose -f server/docker-compose.test.yml exec postgres psql -U nextick -d nextick_test -c "create database nextick_dev"
cd server && npm ci && npm run build
```

각 터미널(API, 워커)에서 `cd server` 후 아래 환경변수를 설정한다. `npm run migrate`도 APNs 값까지 필수로 검사하므로 같은 값이 필요하다.

```sh
export DATABASE_URL=postgres://nextick:nextick@localhost:54329/nextick_dev
export JWT_SECRET=dev-secret
export DEV_AUTH_ENABLED=true
export APNS_KEY_ID=XXXXXXXXXX
export APNS_TEAM_ID=47F23TM75F
export APNS_KEY_P8="$(cat ~/keys/AuthKey_XXXXXXXXXX.p8)"
# APNS_TOPIC 기본값 ai.breadlab.nextick 그대로 사용
```

```sh
# 한 번만 (server 디렉터리에서)
npm run migrate
# 터미널 A: API (포트 8080)
ROLE=api npm start
# 터미널 B: 워커 (60초마다 확인, main.ts 기본값)
ROLE=worker npm start
```

Mac의 LAN IP: `ipconfig getifaddr en0` (Wi-Fi가 아니면 `en1` 등 시도). API가 응답하는지 `curl http://<IP>:8080/healthz`로 확인한다.

### 3. 앱 설치
1. `cd ios && xcodegen generate` 후 `Nextick.xcodeproj`를 Xcode로 연다.
2. `NextickApp` 스킴, Debug 빌드, 대상은 연결된 iPhone. Watch 앱은 함께 설치된다. 처음엔 Watch 앱 설치/신뢰 확인이 필요할 수 있다.
3. Debug 빌드는 **sandbox** APNs 환경으로 토큰을 등록한다(앱 결과 화면에 `device registered (sandbox)`). 서버는 기기별 환경 호스트로 보내므로 별도 설정은 없다.
4. iPhone과 Mac은 같은 Wi-Fi여야 한다. Debug 빌드는 로컬 네트워크 http를 허용한다.

### 4. 앱 첫 설정 (순서 중요)
로그인한 뒤 "검증" 탭("Nextick 검증" 화면)에서 위에서 아래로. 서버 주소 칸은 기본값(k6s)을 그대로 둔다:
1. **로그인**: 앱의 로그인 화면에서 Apple, 카카오, Google 중 하나로 로그인한다(처음이면 약관 화면에서 동의). 홈/내 정보 탭이 보이면 성공이다. 로그인은 `Info.plist`의 `APIBaseURL`(`API_BASE_URL`, 기본 `https://nextick.k6s.app`)로 가므로 k6s 서버 기준이다. 로컬 서버(2단계)로 확인하려면 로그인 세션이 k6s 것이라 그대로는 인증되지 않으니 k6s 서버로 진행한다. 로그인 확인은 `docs/runbooks/login-device-check.md`
2. **알림 허용** 탭 → 시스템 팝업에서 허용 → 마지막 결과 `device registered (sandbox)`
3. **테스트 루틴** 섹션: 버튼 문구(기본 `외웠어요`) 확인 후 **테스트 루틴 만들기**

테스트 루틴은 알림 3건(본문 1단계/2단계/3단계)을 만든다. 1건째는 만든 시각 +60초, 이후 60초 간격이다. 워커 주기가 60초라 실제 도착은 약 1~2분 걸린다. 마지막 결과에 `routine created (3 deliveries)`가 나오면 성공이다.

## DB 확인 쿼리
저장소 루트에서 (Mac에 psql이 없으므로 컨테이너 안의 psql 사용):

```sh
alias ndb='docker compose -f "$(git rev-parse --show-toplevel)/server/docker-compose.test.yml" exec postgres psql -U nextick -d nextick_dev'
ndb -c "select left(id::text,8) id, body, status, attempts, last_error, send_at from deliveries order by send_at;"
ndb -c "select left(delivery_id::text,8) delivery, source, completed_at from completions order by completed_at;"
ndb -c "select left(id::text,8) id, environment, left(apns_token,8) token, updated_at from devices;"
```

`docker exec -it <컨테이너> psql -U nextick -d nextick_dev`로 직접 들어가도 된다(컨테이너 이름은 `docker ps`). 항목별로 DB를 나누고 싶으면 `-d` 값만 다른 DB 이름으로 바꾸고 `DATABASE_URL`도 맞춘다(DB는 `create database`로 먼저 만든다).

## 확인 절차
매 항목 후 위 쿼리로 확인하고 맨 아래 결과 표에 기록한다. 항목 사이에 새 루틴이 필요하면 **테스트 루틴 만들기**를 다시 누른다.

| # | 확인 | 기대 결과 |
|---|---|---|
| 1 | 테스트 루틴(문구 "외웠어요") 생성 후 iPhone을 잠근다 | 약 1분 뒤 잠금화면에 알림, 길게 누르면 "외웠어요" 버튼 |
| 2 | 1번 버튼을 누른다 | DB `completions`에 `source=phone` 1건 |
| 3 | iPhone을 잠근 채 Watch를 찬다 | Watch에 알림, "외웠어요" 버튼 |
| 4 | Watch 버튼을 누른다 | `completions`에 해당 delivery 1건. source(`watch` 또는 `phone`)를 기록해 **어느 쪽이 처리했는지** 남긴다 |
| 5 | 같은 알림을 iPhone에서도 누른다 | 완료는 여전히 1건. iPhone 알림이 이미 사라졌으면 'N/A — 알림 사라짐'으로 기록 |
| 6 | 문구를 "환전했어요"로 바꿔 새 루틴을 만들고 앱을 **완전히 종료**한 뒤 기다린다 | 새 문구 버튼이 나온다. 안 나오면 "카테고리 미등록"으로 기록 |
| 7 | 워커를 끄고 2분 뒤 다시 켠다 | 밀린 알림이 한 번씩만 온다 |
| 8 | 앱을 지웠다가 다시 설치하고 이전 토큰으로 발송되게 한다 | 워커 로그에 invalid-token, `devices`에서 옛 토큰 삭제 |

### 항목별 메모
- **2, 4, 5**: 완료 후 `completions` 쿼리. 같은 delivery는 1건만 있어야 한다(`delivery_id` 유일). 앱 결과 화면에는 `completed xxxxxxxx via phone|watch`가 보인다. Watch 앱 화면의 "마지막 결과"에도 결과가 남는다.
- **4**: Watch 버튼을 눌렀을 때 Watch 앱이 처리하면 `source=watch`, iPhone으로 전달돼 iPhone 앱이 처리하면 `source=phone`이다. 이 값이 이 스파이크의 핵심 결과다. Watch 앱이 처리했다면 5번에서 iPhone 버튼은 이미 완료된 건을 다시 보낸 것이므로 200이고 건수는 그대로다.
- **5**: iPhone 알림이 이미 사라졌으면 'N/A — 알림 사라짐'으로 기록. 중복 요청 멱등성은 `completions.test.ts`가 보장한다.
- **6**: 루틴 생성 직후 앱이 문구 목록을 받아 카테고리를 등록한다. 결과에 `routine created`가 뜨고 2~3초 뒤 오류가 없을 때 앱을 종료한다(스와이프로 완전히 종료). 알림이 오면 길게 눌러 새 버튼이 있는지 본다.
- **7**: 루틴을 만든 직후(알림 시각 전에) 워커 터미널에서 Ctrl+C(SIGINT, SIGTERM과 동일하게 진행 중 작업을 끝내고 종료). 2분 이상 기다린 뒤 `ROLE=worker npm start`로 다시 켠다. 켜자마자 한 번 돌고 밀린 건을 보낸다(6시간 이내이므로 `expired` 아님). 알림은 건마다 한 번씩만 와야 하고, `deliveries`는 모두 `sent`여야 한다. 워커 로그: `worker: sent=N ...`.
- **8**: 지우기 전에 `devices` 쿼리로 옛 토큰 앞 8자를 적어 둔다. 앱을 삭제하고, 아직 `sent`가 안 된 알림이 DB에 남아 있게 아래처럼 한 건 추가한다(앱이 없어 루틴을 못 만들므로).
  ```sh
  ndb -c "insert into deliveries (routine_id, user_id, title, body, button_label, send_at, next_attempt_at)
          select r.id, r.user_id, r.name, '8번 확인', r.button_label, now(), now()
            from routines r join devices d on d.user_id = r.user_id
           where d.apns_token like '<앞8자>%' limit 1;"
  ```
  다음 워커 주기(최대 60초)에 옛 토큰으로 전송되어 APNs가 무효를 알리면 워커가 그 기기 행을 삭제한다. 확인은 `devices`에서 옛 토큰이 사라졌는지다. APNs가 삭제 직후엔 410을 바로 주지 않을 수 있으니, 안 지워지면 몇 분 뒤 한 건 더 추가해 본다. 이후 앱을 다시 설치해 1~4단계 설정을 반복하면 새 토큰이 등록된다. 워커 로그에는 현재 토큰/무효 사유를 따로 찍지 않으므로(`sent/failed` 건수만) `devices` 삭제와 `deliveries.last_error`(`no-device` 등)로 판정한다.

## 결과 기록 (2026-12-13 실기기 검증)
실행일: 2026-12-13 / 기기: iPhone 15 Pro Max, Apple Watch(모델 미확인), iOS 27.2.1, watchOS 미확인

환경: k6s 배포 서버, Debug/sandbox. 사용자 보고와 서버 DB 조회를 함께 기록한다.

| # | 결과 (OK / 실패) | source / 메모 |
|---|---|---|
| 1 | OK | iPhone 완료 사용자 보고 + 1단계 sent 및 완료 확인. 버튼 문구 외웠어요 |
| 2 | OK | 5930da2e, source=phone, 15:01:53 KST, 완료 1건 |
| 3 | OK | 사용자: Watch에서 외웠어요 버튼 누름 |
| 4 | OK | 전체 3건 source=phone. 2단계 15:01:59, 3단계 15:02:41 KST. Watch 동작의 정확한 delivery는 미식별 |
| 5 | N/A — 알림 사라짐 | 알림 2dafd165(15:21:53 발송)을 iPhone 잠금 상태에서 Watch로 눌러 15:22:03 source=phone 완료 1건(201). 잠금 해제 후 iPhone 알림 센터에서 같은 알림이 사라져 두 번째 요청 불가. 중복 요청 멱등성은 completions.test.ts가 보장 |
| 6 | OK | 문구 "환전했어요"로 루틴 생성(앱이 button-labels 2회 조회) 후 앱 스와이프 종료. 1단계 ab0a3b96 15:08:57 발송, 잠금화면에 "환전했어요" 버튼 표시(사용자 보고). Watch에서 눌러 15:09:47 KST source=phone 완료 1건. 2단계 0f51513c는 iPhone에서 눌러 15:10:40, 3단계 b138bd24도 iPhone에서 눌러 15:11:37 source=phone 각 1건 |
| 7 | OK | k6s에서 워커 replicas 0으로 349초 중단(15:12:00~15:17:49). 그사이 DB에 알림 3건(15:16:19/49, 15:17:19) 직접 추가. 재시작 첫 주기 15:17:51에 3건 모두 sent, attempts 0, 워커 로그 sent=3 expired=0 retried=0 failed=0. iPhone에 3건 각 한 번씩 도착(사용자 보고). iPhone 사용 중이라 Watch로는 오지 않음(iOS 기본 동작) |
| 8 | 보류 — APNs 무효 응답 지연 | 15:22 앱 삭제. 옛 토큰 0688afdc로 3건 발송(15:23:53, 15:26:53, 15:29:54) 모두 APNs가 성공으로 받음. 15:43까지 기기 행 유지(삭제 안 됨). 앱 삭제가 APNs에 늦게 반영되는 정상 동작으로 보고, 나중에 옛 토큰으로 다시 발송해 확인한다. invalid-token 시 기기 삭제 로직은 worker.test.ts가 보장 |

## 결정 기록
- **6번이 실패한 경우**: 설계 7장 대체안대로 ⑱의 자유 입력을 정해진 문구 목록(완료, 확인했어요, 납입했어요, 외웠어요, 했어요)으로 바꾼다. 결과를 설계 문서 7장 "구현 시 주의"에 한 줄로 적는다.
  - 6번 결과: OK (2026-12-13). 앱을 완전히 종료한 상태에서도 새 문구 버튼이 나왔다. 자유 입력 버튼 문구 방식을 유지한다.
- **4번 결과**(Watch 완료를 iPhone이 처리하는지, Watch 앱이 처리하는지)를 설계 문서 7장에 적는다. 3단계 계획(오프라인 완료 큐)이 이 결과를 쓴다.
  - 4번 결과: 사용자 Watch 버튼 조작 보고 후 조회한 완료 3건은 모두 source=phone. 이번 미러링 경로에서는 iPhone이 처리. source는 물리적 조작 기기가 아니라 요청 처리 앱을 나타낸다.
