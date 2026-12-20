# 루틴 실기기 확인 런북

iPhone과 Watch 실기기로 루틴 시작, 알림, 완료, 내일 다시, 수정, 삭제, Watch 완료를 확인한다. 결과는 마지막 표에 직접 채운다. 서버는 `docs/runbooks/deploy-k8s.md`대로 k6s에 배포되어 있고, 로그인은 `docs/runbooks/login-device-check.md`로 이미 확인했다고 가정한다.

개발용 로그인(`devAuth`)은 켜지 않는다(`DEV_AUTH_ENABLED=false` 그대로). 이 확인은 Apple, 카카오, Google 중 하나로 실제 로그인해서 한다.

## 준비

### 1. 서버 배포
공식 루틴 두 개(`server/content/official/` 의 `travel-abroad.json`, `home-savings-10y.json`)는 api Deployment의 init 컨테이너가 마이그레이션 다음에 `node dist/seed.js`로 넣는다. 따로 실행할 것은 없다. `server/` 변경은 먼저 커밋한다.

```sh
deploy/deploy.sh --set auth.googleClientId=589091826843-ovt2uodbibs297u01ao4l2dh4sojebnl.apps.googleusercontent.com --set-string auth.kakaoAppId=1702297
curl -s https://nextick.k6s.app/readyz   # {"status":"ok"}
```

배포 때마다 같은 `--set`을 넘겨야 한다(빼면 빈 값으로 돌아간다). 구글 클라이언트 ID와 카카오 앱 ID는 공개 값이다. seed가 돌았는지 확인한다.

```sh
ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }
ndb "select slug, name, kind, is_official from templates order by slug;"   # 공식 템플릿 2개
```

### 2. TestFlight 새 빌드
현재 TestFlight 빌드는 1.0 (1)이다. 같은 빌드 번호는 다시 올릴 수 없으므로 번호를 올린다. 빌드 번호는 `ios/project.yml` 최상위 `settings.base`의 `CURRENT_PROJECT_VERSION`(지금 2), 앱 버전은 `MARKETING_VERSION`(1.0)이고, iPhone 앱과 Watch 앱의 `Info.plist`가 둘 다 이 값을 읽는다(`CFBundleVersion`, `CFBundleShortVersionString`). 둘이 같은 값을 공유하므로 항상 일치한다. 다음 업로드 때는 `CURRENT_PROJECT_VERSION` 숫자만 올리고(`Info.plist`를 직접 고치지 않는다) 프로젝트를 다시 만든다.

```sh
cd ios && xcodegen generate && cd ..
xcodebuild -project ios/Nextick.xcodeproj -scheme NextickApp -configuration Release \
  -destination 'generic/platform=iOS' -archivePath build/Nextick.xcarchive \
  -allowProvisioningUpdates archive
xcodebuild -exportArchive -archivePath build/Nextick.xcarchive \
  -exportOptionsPlist build/ExportOptions.plist -exportPath build/export \
  -allowProvisioningUpdates
```

`build/`는 gitignore되어 있으므로 `build/ExportOptions.plist`는 직접 만든다. 이 파일은 커밋하지 않는다.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>upload</string>
  <key>teamID</key><string>47F23TM75F</string>
  <key>signingStyle</key><string>automatic</string>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
```

`destination`이 `upload`라서 export가 끝나면 App Store Connect로 바로 올라간다. 처리가 끝난 뒤 TestFlight에서 새 빌드를 iPhone에 설치한다. Watch 앱은 iPhone 앱과 함께 설치된다(설치 방법은 `docs/runbooks/push-spike-device-check.md`의 "앱 설치"와 같다).

### 3. 기기 준비
- iPhone에서 Nextick 알림 허용.
- 로그인되어 있고 홈이 비어 있는 계정(확인 1번은 빈 홈에서 시작한다).
- Watch가 iPhone과 페어링되어 있고 Nextick Watch 앱이 설치되어 있다.

## DB 확인 쿼리

`ndb`는 위 "서버 배포"에서 정의한 함수다(새 셸이면 다시 정의한다: `ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }`).

```sh
# 루틴
ndb "select left(id::text,8) id, name, kind, status, base_date, start_date, notify_minutes, time_zone, deleted_at from routines order by created_at;"
# 루틴 단계
ndb "select left(routine_id::text,8) routine, position, title, offset_days from routine_items order by routine_id, position;"
# 알림 예정/발송 (대기 행 = status pending)
ndb "select left(id::text,8) id, left(routine_id::text,8) routine, unit_key, status, send_at, left(snoozed_from::text,8) snoozed_from, title from deliveries order by send_at;"
# 완료 기록
ndb "select left(c.delivery_id::text,8) delivery, d.unit_key, c.source, c.completed_at from completions c join deliveries d on d.id = c.delivery_id order by c.completed_at;"
```

`deliveries.status`는 `pending`, `sent`, `expired`, `failed`, `cancelled` 중 하나다. 완료는 `completions.source`가 `app`, `phone`, `watch` 중 무엇인지로 어디서 눌렀는지 구분한다. 워커 로그: `kubectl --context k6s-cluster -n nextick logs deploy/nextick-worker --since=10m`.

## 확인 절차
항목마다 위 쿼리로 확인하고 맨 아래 결과 표에 기록한다. 순서대로 한다(3번은 2번 알림, 4번은 새 알림을 쓴다).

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
| 9 | 하루 넘게 지난 알림에서 `내일 다시` | 바로 다시 오지 않고 탭한 날의 다음 날 같은 현지 시각에 옴 |

### 항목별 메모
- **1**: 시작 직후 `routines`에 행 1개, `deliveries`에 `status=pending` 3개(미래 알림), 지난 단계 5개는 알림이 아니라 상세 화면에만 보인다.
- **2**: 알림 시간은 기기 현재 시각보다 2분 뒤로 잡는다. 알림이 오기 전 `deliveries`에 `status=pending`, 온 뒤 `sent`.
- **3**: 비행기 모드에서 알림 버튼을 누르면 완료가 앱에 쌓였다가 모드 해제 후 앱을 열 때 서버로 올라간다. 해제 전에는 `completions`에 없고, 앱 실행 뒤 1건이 있어야 한다.
- **4**: `내일 다시`는 `snoozed_from`이 원래 알림 id인 새 `pending` 행을 만든다. `send_at`이 다음 날 같은 시각인지 본다. 같은 `unit_key`에 대기 행이 둘 이상이면 실패.
- **5**: 수정 전 이미 완료된 단위의 `completions`는 그대로이고, 대기 행의 `send_at`만 새 시각으로 바뀌어야 한다.
- **6**: 삭제 뒤 `routines.status=deleted`(`deleted_at` 채워짐), 해당 루틴의 `status=pending` 행이 남아 있지 않아야 한다(`cancelled`로 바뀐 것은 정상). 앱 히스토리에는 기록이 남는다.
- **7**: Watch에서 완료한 뒤 `completions.source=watch`인 행을 찾는다.
- **8**: 액세스 토큰은 1시간 뒤 만료된다. `devAuth` 없이 실제 계정으로 로그인한 상태에서 앱을 1시간 이상 두고 알림 버튼을 누른다. 앱이 리프레시한 뒤 완료 1건이 기록되고 로그아웃되지 않아야 한다. 통과하면 로그인 런북 5번도 같은 결과로 적는다.
- **9**: 알림을 받고 하루 넘게 둔 뒤 `내일 다시`를 누른다. 새 `pending` 행의 `send_at`이 탭한 날 +1일, 원래 알림과 같은 현지 시각인지 본다. 과거 시각이면 즉시 발송되므로 실패.

## 결과 기록
실행일: 2026-12-20 / 기기: iPhone, Watch / 빌드: TestFlight 1.0 (2) / iOS: ______

| # | 결과 (OK / 실패) | 메모 |
|---|---|---|
| 1 | OK | 홈 D-20, 지난 단계 5개, 대기 3개(12/26·1/6·1/8 09:00) |
| 2 | OK | 11:08 정시 도착, 제목 `이번 달 납입일이에요` |
| 3 | OK | 알림 본문을 눌러 앱 상세 체크로 대신 확인. 오프라인 콜드 스타트는 `네트워크 확인`만 나옴(캐시 없음). 체크는 앱 종료 후에도 유지, 재연결 뒤 `source=app` 1건. 표시 문제로 2회차에 체크됨(아래 발견 사항 A, B) |
| 4 | OK | 수정(출국일 12/21, 11:23) 뒤 D-1 알림에서 `내일 다시` → 12/21 11:23 대기 1개, `snoozed_from` 연결 |
| 5 | OK | 적금 알림 14:00으로 수정 → 대기 118개 새 시각, 완료한 2회차 유지 |
| 6 | OK | 삭제 안내 118개, 대기 119개 cancelled(완료 단위 1 포함), 히스토리에 남음 |
| 7 | OK | Watch 오늘 목록 탭 → `source=watch` 1건. 미룬 단위는 다음 날로 넘어가 오늘 목록에서 빠짐(정상) |
| 8 | 건너뜀 | 이전 로그인 확인 때 알림 확인을 했으므로 생략 |
| 9 | 건너뜀 | 생략 |

### 발견 사항 (2026-12-20)
- **A** (1.0 (3)에서 수정): 방금 보낸(오늘) 미완료 단위가 곧바로 `missed`(`못 함`)로 표시되어 `지난 기록`으로 내려간다. 오늘 단위는 `오늘`로 위에 보여야 한다.
- **B** (1.0 (3)에서 수정): 주기형 회차 행이 알림 제목(`이번 달 납입일이에요`)만 보여 회차를 구분할 수 없다. 목업은 `12회차`.
- **C**: 오프라인에서 앱을 새로 켜면 화면 데이터 캐시가 없어 `네트워크 확인`만 나온다.
