# 루틴 만들기·허브 공유 실기기 확인 런북

iPhone 실기기로 루틴 만들기(기준 날짜형, 주기형, 목록형), 허브 공개, 금칙어 거절, 내 루틴 공유, 좋아요, 검색, 목록 개수 변경을 확인한다. 결과는 마지막 표에 직접 채운다. 서버는 `docs/runbooks/deploy-k8s.md`대로 k6s에 배포되어 있고(마이그레이션 005 포함), 로그인과 루틴 시작·알림은 `docs/runbooks/login-device-check.md`, `docs/runbooks/routines-device-check.md`로 이미 확인했다고 가정한다.

개발용 로그인(`devAuth`)은 켜지 않는다. Apple, 카카오, Google 중 하나로 실제 로그인해서 한다. 6번과 4번은 계정이 둘 필요하다(A: 만드는 계정, B: 허브를 구경하는 다른 계정).

## 준비

### 1. 서버 배포
```sh
deploy/deploy.sh --set auth.googleClientId=589091826843-ovt2uodbibs297u01ao4l2dh4sojebnl.apps.googleusercontent.com --set-string auth.kakaoAppId=1702297
curl -s https://nextick.k6s.app/readyz   # {"status":"ok"}
```

배포 때마다 같은 `--set`을 넘겨야 한다. 배포하면 운영 DB에 마이그레이션 005가 적용된다. 적용됐는지 확인한다.

```sh
ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }
ndb "select slug, name, is_official, published, source_note from templates where is_official order by slug;"   # 공식 템플릿 2개
```

### 2. TestFlight 새 빌드
이번 확인용 빌드는 1.0 (4)다(`ios/project.yml`의 `CURRENT_PROJECT_VERSION`). 같은 번호는 다시 올릴 수 없으므로 다음 업로드 때는 숫자만 올리고(`Info.plist`는 직접 고치지 않는다) 프로젝트를 다시 만든다. 아카이브와 업로드 절차, `build/ExportOptions.plist`는 `docs/runbooks/routines-device-check.md`의 "TestFlight 새 빌드"와 같다.

```sh
cd ios && xcodegen generate && cd ..
```

### 3. 기기 준비
- iPhone에서 Nextick 알림 허용.
- 계정 A로 로그인된 iPhone, 계정 B로 로그인된 다른 기기(또는 로그아웃 후 재로그인).
- 계정 A의 홈에 공식 `해외여행` 진행 중인 루틴이 하나 있다(6번).

## DB 확인 쿼리

`ndb`는 위에서 정의한 함수다(새 셸이면 다시 정의한다: `ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }`).

```sh
# 내가 만든 템플릿 (published = 공개 여부, origin_template_id = 받은 루틴을 다시 공유한 경우의 원작)
ndb "select left(id::text,8) id, name, kind, published, likes, left(origin_template_id::text,8) origin, source_note, created_at from templates where author_id is not null order by created_at;"
# 템플릿 항목 (단계 문구, 목록 항목)
ndb "select left(template_id::text,8) tpl, position, title, offset_days, button_label from template_items order by template_id, position;"
# 좋아요
ndb "select left(template_id::text,8) tpl, left(user_id::text,8) usr, created_at from template_likes order by created_at;"
# 내 루틴 (템플릿의 사본)
ndb "select left(id::text,8) id, name, kind, status, base_date, start_date, left(template_id::text,8) tpl, list_per_day, deleted_at from routines order by created_at;"
```

`templates.likes`는 `template_likes` 행 수와 같아야 한다. 알림 확인은 `routines-device-check.md`의 `deliveries` 쿼리를 쓴다. 워커 로그: `kubectl --context k6s-cluster -n nextick logs deploy/nextick-worker --since=10m`.

## 확인 절차
항목마다 쿼리로 확인하고 맨 아래 결과 표에 기록한다. 순서대로 한다(2번은 1번에서, 4번은 1·3번에서 만든 루틴을 쓴다).

| # | 확인 | 기대 결과 |
|---|---|---|
| 1 | 기준 날짜형 만들기(단계 3개, 단계 하나에만 버튼 문구) → 비공개 저장 → 바로 시작 → 알림 버튼 문구 확인 | 문구를 넣은 단계 알림은 그 문구, 나머지는 루틴 기본 문구(없으면 `완료`) |
| 2 | 주기형 만들기, 알림 문구에 `{{회차}}` | 알림 본문에 회차 숫자 |
| 3 | 목록형 붙여넣기(쉼표 든 예문, 빈 뜻, 중복) → 문제 줄 표시 → 고쳐서 추가 → 시작 | 문제 줄에 `뜻이 비어 있어요`, `중복이에요`. 알림 제목 `단어 · 뜻` |
| 4 | 공개로 저장 → 계정 B의 허브와 검색에서 확인. 비공개로 저장한 것은 안 보임 | 공개한 것만 보임 |
| 5 | 이름에 금칙어를 넣고 공개 | 이름 칸 아래 `부적절한 표현이 있어요. 고쳐서 다시 저장해 주세요.`, 저장 안 됨 |
| 6 | 공식 해외여행으로 진행 중인 루틴을 `허브에 공유` | `허브에 올렸어요` 띠. 허브 상세에 `원작 by Nextick 공식`, 내 날짜 없음 |
| 7 | 계정 B가 좋아요 토글 | 카드 ♥ 수가 바로 바뀌고 다시 열어도 같음 |
| 8 | 허브 검색 `해외 여행`, `여권` | 해외여행 루틴이 두 검색어 모두에 나옴 |
| 9 | 목록형 진행 중에 하루 개수 변경 | 다음 알림부터 이어지고 이미 보낸 항목은 그대로 |

### 항목별 메모
- **1**: `routines`에 행 1개. 만들기에서 `허브에 공개`를 끄면 `templates.published=false`. 알림은 `deliveries.title`과 알림의 버튼 문구로 본다.
- **2**: `deliveries.title`/본문에 `{{회차}}`가 아니라 숫자(`1회차`처럼)가 들어간다.
- **3**: 붙여넣기는 탭, `|`, 쉼표를 자동으로 나눈다. 쉼표가 든 예문은 칸 수가 안 맞을 수 있으니 줄이 어떻게 나뉘는지 본다. 추가 뒤 `template_items` 행 수가 고친 줄 수와 같아야 한다.
- **4**: `templates.published`가 `true`/`false`인 행을 각각 확인한다. 비공개는 계정 B의 허브와 검색에 없다.
- **5**: 거절되면 `templates`에 새 행이 없다. 공개하지 않는 저장에는 금칙어 검사가 없으므로 비공개로 저장하면 된다.
- **6**: 새 `templates` 행의 `origin_template_id`가 공식 템플릿 id이고 `author_id`가 계정 A다. `source_note`는 자료 출처를 비워서 올리면 원본 것을 그대로 이어받는다. 공유한 템플릿에는 내 날짜와 알림 시간이 없다(`template_items.offset_days`만 있다).
- **7**: 좋아요를 누르면 `template_likes`에 행이 생기고 `templates.likes`가 같은 수로 오른다. 다시 누르면 행이 사라진다.
- **9**: 진행 중인 목록형 루틴의 수정 화면에서 하루 개수를 바꾼다. `routines.list_per_day`가 바뀌고 이미 `sent`인 항목은 다시 오지 않는다.

## 결과 기록
실행일: ______ / 기기: iPhone / 빌드: TestFlight 1.0 (4) / iOS: ______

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

### 발견 사항
