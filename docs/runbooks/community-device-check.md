# 커뮤니티 실기기 확인 런북

iPhone 실기기로 댓글, 금칙어, 차단, 신고, 팔로우·댓글 푸시와 링크, 방해 금지 시간, 운영 조치(숨김 → 사유 보기 → 이의 제기 → 복구), 내 데이터 받기, 프로필 수정을 확인한다. 결과는 마지막 표에 직접 채운다. 서버는 `docs/runbooks/deploy-k8s.md`대로 k6s에 배포되어 있고(마이그레이션 006 포함, 관리자 키 `ADMIN_API_KEY` 설정됨), 만들기·공개는 `docs/runbooks/creation-device-check.md`로 이미 확인했다고 가정한다.

개발용 로그인(`devAuth`)은 켜지 않는다. Apple, 카카오, Google 중 하나로 실제 로그인해서 한다. 계정이 둘 필요하다(A: 루틴을 올리는 계정, B: 구경하고 댓글·팔로우·신고하는 계정). 푸시를 받는 쪽은 실기기여야 한다.

## 준비

### 1. 서버 배포
```sh
deploy/deploy.sh --set auth.googleClientId=589091826843-ovt2uodbibs297u01ao4l2dh4sojebnl.apps.googleusercontent.com --set-string auth.kakaoAppId=1702297
curl -s https://nextick.k6s.app/readyz   # {"status":"ok"}
```

배포하면 운영 DB에 마이그레이션 006이 적용된다. 적용됐는지 확인한다.

```sh
ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }
ndb "select to_regclass('comments'), to_regclass('moderation_actions'), to_regclass('push_messages');"   # 세 칸 모두 이름이 나옴
```

### 2. 관리자 키
키를 만들고 넣는 방법은 `deploy-k8s.md`의 "관리자 API 키"를 따른다. 키 값은 화면에 찍지 않고 이 문서에도 적지 않는다. 셸 변수로만 읽는다.

```sh
k() { kubectl --context k6s-cluster -n nextick "$@"; }
export ADMIN_API_KEY="$(k get secret nextick-secrets -o jsonpath='{.data.ADMIN_API_KEY}' | base64 -d)"
API=https://nextick.k6s.app
```

관리자 API 호출 예시(`<id>`는 아래 DB 쿼리로 찾은 id):

```sh
curl -s -H "x-admin-key: $ADMIN_API_KEY" "$API/admin/reports?status=open"     # 처리 안 된 신고 (전체는 status=all)
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"targetType":"template","targetId":"<id>"}' "$API/admin/reports/resolve"  # 조치 없이 신고만 닫기
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"reason":"특정 종목 매수를 권유하는 내용"}' "$API/admin/templates/<id>/hide"
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"reason":"욕설"}' "$API/admin/comments/<id>/hide"
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"reason":"반복 스팸"}' "$API/admin/users/<id>/suspend"
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST "$API/admin/users/<id>/unsuspend"
curl -s -H "x-admin-key: $ADMIN_API_KEY" "$API/admin/appeals"                  # 처리 안 된 이의 제기
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"resolution":"reverted"}' "$API/admin/actions/<id>/resolve"              # 또는 upheld
```

### 3. TestFlight 새 빌드
이번 확인용 빌드는 1.0 (5)다(`ios/project.yml`의 `CURRENT_PROJECT_VERSION`). 같은 번호는 다시 올릴 수 없으므로 다음 업로드 때는 숫자만 올리고(`Info.plist`는 직접 고치지 않는다) 프로젝트를 다시 만든다. 아카이브와 업로드 절차, `build/ExportOptions.plist`는 `docs/runbooks/routines-device-check.md`의 "TestFlight 새 빌드"와 같다.

```sh
cd ios && xcodegen generate && cd ..
```

### 4. 기기 준비
- 두 기기 모두 Nextick 알림 허용. ㊱ 알림 설정은 기본값(팔로우한 작성자의 새 루틴, 내 루틴에 달린 댓글 켬).
- 계정 A로 로그인된 iPhone, 계정 B로 로그인된 다른 기기.
- 계정 A에 공개 루틴이 하나 있다(없으면 만들기로 공개 저장). 계정 B가 그 루틴을 시작해 둔다(8번의 사본).

## DB 확인 쿼리

`ndb`는 위에서 정의한 함수다(새 셸이면 다시 정의한다: `ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }`).

```sh
# 사용자 (id 찾기, 정지 여부, 프로필 색·소개, 방해 금지)
ndb "select left(id::text,8) id, nickname, color, bio, suspended_at, dnd_start, dnd_end, time_zone from users order by created_at;"
# 댓글 (hidden_at = 운영 숨김)
ndb "select left(id::text,8) id, left(template_id::text,8) tpl, left(user_id::text,8) usr, body, hidden_at, created_at from comments order by created_at;"
# 차단, 팔로우
ndb "select left(user_id::text,8) usr, left(blocked_id::text,8) blocked, created_at from blocks;"
ndb "select left(user_id::text,8) usr, left(target_id::text,8) target, created_at from follows;"
# 신고와 신고자 화면 숨김
ndb "select left(id::text,8) id, left(reporter_id::text,8) reporter, target_type, left(target_id::text,8) target, reason, resolved_at from reports order by created_at;"
ndb "select left(user_id::text,8) usr, target_type, left(target_id::text,8) target from viewer_hides;"
# 운영 조치와 이의 제기
ndb "select left(id::text,8) id, target_type, left(target_id::text,8) target, action, reason, appeal, appealed_at, resolution, resolved_at from moderation_actions order by created_at;"
# 템플릿 숨김과 사본 상태
ndb "select left(id::text,8) id, name, published, hidden_at from templates where author_id is not null order by created_at;"
ndb "select left(id::text,8) id, name, status, left(template_id::text,8) tpl from routines where template_id is not null order by created_at;"
# 커뮤니티 푸시 (link = 누르면 열리는 화면)
ndb "select kind, left(user_id::text,8) usr, title, link, status, next_attempt_at, last_error from push_messages order by created_at desc limit 20;"
# 방해 금지로 미룬 루틴 알림
ndb "select left(routine_id::text,8) routine, title, send_at, deferred_until, status from deliveries where deferred_until is not null order by send_at desc limit 10;"
```

워커 로그: `kubectl --context k6s-cluster -n nextick logs deploy/nextick-worker --since=10m`.

## 확인 절차
항목마다 쿼리로 확인하고 맨 아래 결과 표에 기록한다. 8번은 계정 A의 루틴을 숨기므로 다른 항목을 끝낸 뒤에 한다.

| # | 확인 | 기대 결과 |
|---|---|---|
| 1 | 계정 B가 A의 루틴 ⑦에서 댓글 쓰기 → 내 댓글 `삭제` | 댓글이 바로 목록 맨 위에 나오고, 삭제하면 사라짐. `댓글 N` 수가 같이 바뀜 |
| 2 | 금칙어가 든 댓글 등록 | `부적절한 표현이 있어요. 고쳐서 다시 저장해 주세요.`, `comments`에 행 없음 |
| 3 | 계정 B가 ⑫에서 A 차단 → 허브·검색·댓글 확인 → ㊴에서 `해제` | 차단 중에는 A의 루틴과 댓글이 허브, 검색, 댓글에서 사라짐. 해제하면 다시 보임 |
| 4 | 계정 B가 A의 루틴 신고(㉘) | B의 허브·검색에서 바로 사라짐. 계정 A와 제3자 화면에는 그대로 보임 |
| 5 | 계정 B가 ⑬에서 A 팔로우 → A가 새 루틴 공개 저장 → B에 푸시 → 알림 누르기 | B에 새 루틴 푸시, 누르면 허브 탭의 그 루틴 ⑦이 열림 |
| 6 | 계정 B가 A의 루틴에 댓글 → A에 푸시 → 알림 누르기 | A에 댓글 푸시, 누르면 허브 탭의 그 루틴 ⑦이 열림 |
| 7 | 계정 B가 ㊱에서 방해 금지를 지금 시각을 포함하도록 켜고, 그 안에 알림이 오는 루틴 시작 | 방해 금지 시간에는 알림이 오지 않고, 끝 시각에 바로 옴 |
| 8 | 관리자 API로 A의 루틴 숨김 → B의 사본 ㉗ → A에 푸시 → ㊲ `사유 보기` → `이의 제기` → 관리자 `reverted` | 사본이 중단으로 표시됨. A에 조치 푸시, 누르면 내 정보 탭의 ㊲. 숨긴 행은 `운영 정책으로 숨김 · 사유 보기`. 이의 제기 뒤 `이의 제기를 보냈어요. 검토 후 알려 드려요.` 복구하면 허브에 다시 나옴 |
| 9 | 내 정보 → 약관 · 개인정보 → 내 데이터 받기 | JSON 파일이 공유 시트로 열리고, 파일 앱이나 메일로 저장해 열 수 있음 |
| 10 | 계정 A가 프로필 색과 소개 수정 → 계정 B가 A의 ⑬ 열기 | B가 보는 ⑬에 바뀐 색과 소개가 나옴 |

### 항목별 메모
- **1**: 쓴 뒤 `comments`에 행 1개, 삭제하면 행이 사라진다. ⑦의 `댓글 N`도 하나 줄어든다.
- **2**: 422 `banned_word`라 저장되지 않는다. 입력 칸 내용은 남아 있어서 고쳐서 다시 보낼 수 있다.
- **3**: `blocks`에 행이 생기고 해제하면 사라진다. 이미 시작한 A의 루틴(사본)은 차단 중에도 계속 진행된다.
- **4**: `reports`와 `viewer_hides`에 행이 1개씩 생긴다. 같은 대상을 다시 신고해도 새 행이 생기지 않는다. 확인 뒤 다음 항목을 위해 계정 B를 바꾸거나, 다른 루틴으로 5~8번을 한다.
- **5**: `follows`에 행 1개, A가 공개 저장하면 `push_messages`에 `kind='new_routine'`, `link={"type":"template","id":...}`가 B 앞으로 생기고 `status`가 `sent`가 된다.
- **6**: `push_messages`에 `kind='comment'`가 A 앞으로 생긴다. 자기 루틴에 자기가 단 댓글은 푸시가 없다.
- **7**: `deliveries.deferred_until`이 방해 금지 끝 시각으로 채워지고, 그 시각에 `sent`가 된다. 미룬 알림도 6시간 만료로 사라지지 않는다(만료는 미룬 시각부터 센다).
- **8**: 숨김 호출 뒤 `templates.hidden_at`이 채워지고 `moderation_actions`에 `action='hide'` 행이 생긴다. B의 사본은 `routines.status='stopped'`, 남은 알림은 `cancelled`. A 앞으로 `push_messages.kind='moderation'`, `link={"type":"my_templates"}`. 이의 제기 뒤 `moderation_actions.appeal`과 `appealed_at`이 채워지고 `GET /admin/appeals`에 나온다. 그 행의 id로 `resolve`에 `reverted`를 보내면 `templates.hidden_at`이 비고 허브에 다시 나온다. A 앞으로 `body='이의 제기 결과: 복구됐어요'`, `link={"type":"my_actions"}` 운영 알림이 생긴다. 중단된 사본은 다시 시작되지 않는다.
- **9**: 받은 파일에 내 루틴, 댓글, 팔로우, 차단이 들어 있고 토큰이나 기기 정보는 없다.
- **10**: `users.color`, `users.bio`가 바뀐다. B는 ⑬을 닫았다가 다시 연다.

## 결과 기록
실행일: ______ / 기기: iPhone / 빌드: TestFlight 1.0 (5) / iOS: ______

| # | 결과 (OK / 실패) | 메모 |
|---|---|---|
| 1 | | |
| 2 | | |
| 3 | | |
| 4 | | |
| 5 | | |
| 6 | | |
| 7 | | |
| 8 | | |
| 9 | | |
| 10 | | |

### 발견 사항
