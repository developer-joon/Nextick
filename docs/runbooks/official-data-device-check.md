# 공식 데이터 실기기 확인 런북

iPhone 실기기로 공식 데이터(환율, 날씨, 미세먼지, 지하철 도착, 버스 도착, 자외선, 꽃가루, 공휴일)를 쓰는 루틴을 확인한다. 값이 든 알림, 조건에 맞지 않아 건너뛴 알림, 받는 사람이 고르는 입력값(시작 시트·④), 요일 선택, ㉑ 알림 상세, ㊵ 자료 출처를 본다. 결과는 마지막 표에 직접 채운다. 서버는 `docs/runbooks/deploy-k8s.md`대로 k6s에 배포되어 있고(마이그레이션 008 포함), 만들기·공개와 커뮤니티는 `docs/runbooks/creation-device-check.md`, `docs/runbooks/community-device-check.md`로 이미 확인했다고 가정한다.

개발용 로그인(`devAuth`)은 켜지 않는다. Apple, 카카오, Google 중 하나로 실제 로그인해서 한다. 6번은 계정이 둘 필요하다(A: 워크플로우 루틴을 만들어 공개하는 계정, B: 허브에서 시작하는 계정). 푸시를 받는 쪽은 실기기여야 한다. 주가(`stock`)는 꺼져 있으므로 확인하지 않는다.

## 준비

### 1. 공식 데이터 키
`deploy-k8s.md`의 "공식 데이터 키"대로 `DATA_GO_KR_KEY`, `KOREAEXIM_KEY`, `SEOUL_SUBWAY_KEY`를 넣는다. 값은 화면에 찍지 않고 이 문서에도 적지 않는다. 들어갔는지는 키 이름만 본다. 버스, 자외선, 꽃가루, 특일 정보(공휴일)도 `DATA_GO_KR_KEY` 하나를 쓰므로, 공공데이터포털 마이페이지에서 이 키로 아래 활용 신청이 모두 승인되어 있는지 확인한다(승인 전이면 해당 소스 호출이 실패한다).

- 한국천문연구원 특일 정보
- 서울특별시 버스도착정보
- 서울특별시 정류소정보조회 서비스
- 경기도 버스도착정보
- 기상청 생활기상지수
- 기상청 보건기상지수

```sh
k() { kubectl --context k6s-cluster -n nextick "$@"; }
k get secret nextick-secrets -o go-template='{{range $k, $v := .data}}{{$k}}{{"\n"}}{{end}}'   # 세 키 이름이 보임
```

### 2. 서버 배포
```sh
deploy/deploy.sh --set auth.googleClientId=589091826843-ovt2uodbibs297u01ao4l2dh4sojebnl.apps.googleusercontent.com --set-string auth.kakaoAppId=1702297
curl -s https://nextick.k6s.app/readyz   # {"status":"ok"}
```

배포하면 운영 DB에 마이그레이션 008이 적용되고, api 파드의 seed가 날씨 지역·지하철 역·버스 정류장·자외선 지역·꽃가루 지역 선택지를 넣는다. 미세먼지 측정소 목록과 공휴일은 워커가 시작할 때 받는다(`worker: options ...`, `worker: holidays 2026=… 2027=…` 로그). 적용됐는지 확인한다.

```sh
ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }
ndb "select to_regclass('data_cache'), to_regclass('data_options');"                       # 두 칸 모두 이름이 나옴
ndb "select source, input, count(*) from data_options group by 1, 2 order by 1, 2;"         # air·bus/stop(약 51,000)·pollen/region·subway·uv/region·weather/region 행이 있음. uv/region과 pollen/region은 weather/region과 같은 수
ndb "select count(*) from holidays;"                                                         # 0보다 큼(올해와 내년 공휴일)
kubectl --context k6s-cluster -n nextick exec deploy/nextick-api -- printenv DATA_SOURCES   # fx,weather,air,subway,bus,uv,pollen
kubectl --context k6s-cluster -n nextick logs deploy/nextick-worker | grep -E 'worker: (options|holidays)'   # worker: holidays 2026=… 2027=…
```

### 3. TestFlight 새 빌드
이번 확인용 빌드는 1.0 (7)이다(`ios/project.yml`의 `CURRENT_PROJECT_VERSION`). 같은 번호는 다시 올릴 수 없으므로 다음 업로드 때는 숫자만 올리고(`Info.plist`는 직접 고치지 않는다) 프로젝트를 다시 만든다. 아카이브와 업로드 절차, `build/ExportOptions.plist`는 `docs/runbooks/routines-device-check.md`의 "TestFlight 새 빌드"와 같다.

```sh
cd ios && xcodegen generate && cd ..
```

### 4. 기기 준비
- 두 기기 모두 Nextick 알림 허용. ㊱ 방해 금지는 끈다(알림이 바로 오도록).
- 계정 A로 로그인된 iPhone, 계정 B로 로그인된 다른 기기.
- 알림 시각을 몇 분 뒤로 잡아야 하는 항목이 많다. 루틴을 만들 때 알림 시각을 지금보다 2~3분 뒤로 정한다.

## DB 확인 쿼리

`ndb`는 위에서 정의한 함수다(새 셸이면 다시 정의한다: `ndb() { kubectl --context k6s-cluster -n nextick exec nextick-postgres-0 -- psql -U nextick -d nextick -c "$1"; }`).

```sh
# 내 루틴의 워크플로우와 요일 (workflow = 소스·입력값·조건, cycle_weekdays = 1(월)~7(일))
ndb "select left(id::text,8) id, name, kind, status, cycle_weekdays, workflow from routines order by created_at desc limit 5;"
ndb "select left(routine_id::text,8) routine, position, title, workflow from routine_items where workflow is not null order by routine_id, position;"
# 알림 (status: sent/skipped, last_error: 건너뛴 사유, data_values: 보낼 때 쓴 값)
ndb "select left(id::text,8) id, left(routine_id::text,8) routine, unit_key, title, body, send_at, status, last_error, data_values from deliveries order by send_at desc limit 10;"
# 받아 둔 값 (fetched_at = 마지막으로 받은 시각, failed_at = 마지막 실패)
ndb "select source, input_key, fetched_at, failed_at, values from data_cache order by fetched_at desc nulls last;"
```

워커 로그: `kubectl --context k6s-cluster -n nextick logs deploy/nextick-worker --since=10m`. 로그에 키나 키가 든 주소가 보이면 실패로 기록한다.

## 확인 절차
항목마다 앱 화면과 쿼리로 확인하고 맨 아래 결과 표에 기록한다. 루틴은 ⑰ 만들기에서 단계(또는 주기)의 `데이터 연결`로 워크플로우를 붙여 만든다.

| # | 확인 | 기대 결과 |
|---|---|---|
| 1 | 기준 날짜형, 오늘 알림 단계에 환율(USD) 연결, 문구 `오늘 환율은 {{환율}}원`, 조건 없이 보내기 | 알림에 실제 환율 값이 들어감. 단계에 `📡 환율` 배지 |
| 2 | 1과 같은데 조건을 지금 환율로 맞을 수 없게(`{{환율}}이 1 이하일 때만`) | 알림이 오지 않음. ③의 그 단계가 `건너뜀`, 달성률 분모에서 빠짐 |
| 3 | 주기형(매일), 날씨 연결, 문구에 `{{내일 최고 기온}}`·`{{내일 강수확률}}` | 알림에 내일 값이 들어감. 기상청 날씨 앱의 내일 값과 같음 |
| 4 | 주기형, 미세먼지 연결(내 동네 측정소), 조건 `{{미세먼지 등급}}이 N 이상일 때만` — 지금 등급에 맞게 한 번, 안 맞게 한 번 | 맞으면 알림, 안 맞으면 건너뜀. 등급은 좋음~매우나쁨 = 1~4로 비교 |
| 5 | 지하철 도착, 역·노선·방향을 `받는 사람이 고르기`로 둔 템플릿을 공개 → 계정 B가 시작 | B가 고른 역의 다음 열차 분이 알림에 들어감 |
| 6 | 5의 시작 시트 | `데이터 설정`에 역·노선·방향 입력이 나오고, `검색`으로 역을 찾아 고르기 전에는 시작할 수 없음 |
| 7 | 5·6으로 시작한 루틴 ④ 수정에서 역을 바꾸고, 조건 `기준값`을 바꾸고, `조건에 맞을 때만 알리기`를 끄기 | 저장 뒤 다음 알림부터 바뀐 역과 기준값이 쓰임. 조건을 끄면 건너뛰지 않음 |
| 8 | 주기형, 주 단위, `요일`에서 `월 화 수 목 금` 선택 | 평일에만 알림. ㉖의 회차 날짜가 모두 평일이고, ④의 `요일`에 월~금이 선택돼 있음 |
| 9 | ㉑ 열기: 값이 든 알림을 눌러 열기, ③·㉖에서 보낸 단위·건너뛴 단위 눌러 열기 | 알림을 누르면 루틴 상세 위에 ㉑이 바로 열림(뒤로 가면 루틴 상세). 상세에서 눌러도 같은 ㉑ |
| 10 | 내 정보 → 자료 출처(㊵) | 첫 섹션에 출처 9줄(환율, 날씨, 미세먼지, 지하철 도착, 주가, 버스 도착, 자외선, 꽃가루, 유가)이 모두 보임 |
| 11 | 출근길 버스: 서울 정류장 하나, 경기 정류장 하나로 각각 버스 도착 루틴을 만든다 | 노선 목록이 고른 정류장을 지나는 노선만 나옴. 알림에 그 노선의 도착 분이 들어감 |
| 12 | 주기형 만들기에서 `공휴일엔 쉬기`를 켜고 저장. 공휴일이 낀 날짜로 확인한 뒤 ④에서 끄기 | 켠 채로는 공휴일·대체공휴일에 알림이 없고 ㉑에 `공휴일이라 쉬었어요`. 토글 상태가 저장되고, ④에서 끄면 다음부터 보냄 |
| 13 | 자외선 선크림: 자외선 연결, 조건 `{{자외선 지수}}`가 높을 때만 | 겨울에는 조건 미달로 건너뜀이 정상(`condition_unmet`). 여름에 값이 들어가는지는 따로 본다 |
| 14 | 꽃가루: 꽃가루 연결 | 제공 기간 밖이라 데이터 없음 건너뜀(`data_unavailable`)이 정상 |

### 항목별 메모
- **1**: `deliveries.status='sent'`, `data_values.values`에 환율 값과 `fetchedAt`. 환율은 평일 오전 11시 전과 주말에 새 값이 없어, 그때는 전날 값이 쓰인다(최대 4일). 값이 아예 없으면 `값을 못 받으면 보낼 문구`로 나간다.
- **2**: `status='skipped'`, `last_error='condition_unmet'`. ③ 머리 카드의 `N / M 완료`에서 M이 하나 줄고, 다른 단계 체크와 루틴 끝내기에 영향이 없다. ㉑에는 `조건에 맞지 않아 건너뛰었어요`와 그때 값이 나온다.
- **3**: `data_cache`에 `source='weather'` 행. 오후에 만들면 오늘 최고·최저가 비어 있을 수 있으니 내일 값으로 확인한다.
- **4**: 에어코리아 값은 미확인 자료라 `-`나 빈 값이 올 수 있다. 그때는 조건을 판단하지 않고 `data_unavailable`로 건너뛴다(㉑ `데이터를 받지 못해 건너뛰었어요`).
- **5**: B의 사본 `routines.workflow`(또는 `routine_items.workflow`) 입력값에 고른 역 코드가 들어 있다. 지하철 값은 미리 받지 않고 보내는 순간 받는다. 심야(운행 종료)에는 값이 없어 기본 문구 또는 건너뜀이 된다. 하루 1,000번 한도라 활용사례 등록 전에는 많이 부르지 않는다.
- **6**: 받는 사람이 고르는 입력이 없는 템플릿은 `데이터 설정` 섹션이 없다. 선택지는 `data_options`에서 나온다.
- **7**: `PATCH` 뒤 `routines.workflow`(또는 `routine_items.workflow`)의 입력값, `condition.threshold`, `condition.enabled`가 바뀐다. 입력값·기준값·켜기/끄기 말고는 ④에서 바꿀 수 없다.
- **8**: `routines.cycle_weekdays = {1,2,3,4,5}`. 시작일이 평일이면 시작일이 1회차다. 주말에 만들면 다음 월요일이 1회차다.
- **9**: 푸시 payload의 `hasData: true`일 때만 ㉑로 열린다(데이터 없는 루틴 알림은 기존처럼 루틴 상세). ㉑에 `보낸 시각`, `기준 시각`, `출처`(소스의 출처 표시)가 보이고, 값이 오래됐으면 `최근 값이에요 (M월 d일 HH:mm 기준)`. 완료 전이면 하단 `✓ {버튼 문구}`로 완료되고(오프라인이면 연결된 뒤 저장), 건너뛴 알림과 이미 완료한 알림에는 버튼이 없다. 히스토리 상세(㉝)에서 연 ㉑에도 버튼이 없다.
- **10**: 서버에서 켜지 않은 주가·유가도 출처는 보인다. 문의하기 섹션은 그대로다.
- **11**: 정류장 선택지와 노선 목록은 서버에 저장된 정류장 행(`data_options`)에서 나온다. 서울은 ARS 번호, 경기는 정류소 번호로 찾는다.
- **12**: `routines.skip_holidays`가 켜졌다가 ④에서 끄면 꺼진다(토글을 바꾼 경우에만 PATCH에 들어감). 쉰 날도 한 회차로 센다.
- **13**: 데이터 소스 `uv`는 3시간마다 받아 둔다. 값이 없는 겨울 밤에는 `data_unavailable`일 수도 있다.
- **14**: `pollen`은 제공 기간 밖이면 값 없음이다. 오류 로그가 아니라 백오프 로그만 남는다.

## 결과 기록
실행일: ______ / 기기: iPhone / 빌드: TestFlight 1.0 (7) / iOS: ______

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
| 11 | | |
| 12 | | |
| 13 | | |
| 14 | | |

### 발견 사항
