# k6s 클러스터 배포 런북

Nextick 서버를 로컬 Mac에서 k6s 클러스터(`k6s-cluster` 컨텍스트)의 `nextick` 네임스페이스에 Helm으로 바로 배포한다. 차트는 `deploy/helm/nextick/`, 배포 스크립트는 `deploy/deploy.sh`.

## 구성

| 리소스 | 내용 |
|---|---|
| `nextick-api` Deployment (2개) | `ROLE=api`. 시작 전 init 컨테이너가 마이그레이션과 공식 루틴 seed를 돌린다 |
| `nextick-worker` Deployment (1개) | `ROLE=worker`. 푸시 발송 |
| `nextick-postgres` StatefulSet | PostgreSQL 17, Longhorn 10Gi |
| `nextick-backup` CronJob | 매일 04:00(KST) `pg_dump`, 30일치 보관. 백업 PVC는 `helm uninstall` 해도 남는다 |
| `nextick-api` Ingress | `https://nextick.k6s.app` (Cilium, `*.k6s.app` 와일드카드 인증서) |

이미지는 스크립트가 로컬에서 `linux/amd64`로 빌드해 Docker Hub 공개 저장소 `docker.io/joonwoo/nextick-server:<커밋 SHA 12자리>`에 올린다. 공개 저장소라 pull secret이 없다(이미지에 비밀값은 없다).

## 처음 한 번: 네임스페이스와 Secret
.p8 파일은 저장소 밖에 둔다. 비밀번호는 URL에 들어가므로 영숫자(hex)로 만든다.

```sh
kubectl --context k6s-cluster create namespace nextick
kubectl --context k6s-cluster -n nextick create secret generic nextick-secrets \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)" \
  --from-literal=JWT_SECRET="$(openssl rand -hex 32)" \
  --from-file=APNS_KEY_P8="$HOME/keys/AuthKey_XXXXXXXXXX.p8" \
  --from-literal=APNS_KEY_ID=XXXXXXXXXX \
  --from-literal=APNS_TEAM_ID=47F23TM75F \
  --from-literal=SIWA_KEY_ID=XXXXXXXXXX \
  --from-file=SIWA_KEY_P8="$HOME/keys/AuthKey_YYYYYYYYYY.p8"
```

`SIWA_KEY_ID`, `SIWA_KEY_P8`은 Apple 로그인(탈퇴 시 토큰 철회)용 키라서 없어도 서버가 뜬다(`optional`).

### 이미 만든 Secret에 키 추가
`patch secret`은 base64를 직접 다뤄야 해서 쓰지 않는다. 기존 값을 유지한 채 키만 더하려면 `--dry-run`으로 YAML을 만들어 `apply`한다. 기존 Secret은 `kubectl get secret`에서 값을 꺼내지 않고, 추가할 키만 담은 Secret을 apply하면 같은 이름의 Secret에 해당 키만 병합된다.

```sh
kubectl --context k6s-cluster -n nextick create secret generic nextick-secrets \
  --from-literal=SIWA_KEY_ID=XXXXXXXXXX \
  --from-file=SIWA_KEY_P8="$HOME/keys/AuthKey_YYYYYYYYYY.p8" \
  --dry-run=client -o yaml | kubectl --context k6s-cluster apply -f -
```

Secret이 바뀌어도 실행 중인 파드는 환경변수를 다시 읽지 않는다. 적용 후 `kubectl -n nextick rollout restart deploy`로 재시작한다.

`POSTGRES_PASSWORD`는 DB가 처음 만들어질 때만 적용된다. 나중에 Secret만 바꾸면 앱이 DB에 접속하지 못한다(바꾸려면 DB 안에서 `alter user`도 함께 한다).

## 관리자 API 키 (`ADMIN_API_KEY`)
신고 처리용 `/admin/*` 경로는 헤더 `x-admin-key`가 이 키와 같아야 열린다. 키가 없으면 모든 관리자 경로가 404다(`optional`). 값은 화면에 찍지 않고, 저장소나 문서에 적지 않는다. 비밀번호 관리자에만 보관한다.

```sh
k() { kubectl --context k6s-cluster -n nextick "$@"; }
ADMIN_API_KEY="$(openssl rand -hex 32)"          # 출력하지 않고 변수에만 담는다
k patch secret nextick-secrets --type merge \
  -p "{\"stringData\":{\"ADMIN_API_KEY\":\"$ADMIN_API_KEY\"}}"
k rollout restart deploy
```

`patch`의 `stringData`는 다른 키를 건드리지 않고 이 키만 더하거나 바꾼다. 나중에 셸에서 다시 쓸 때도 출력하지 않고 변수로만 읽는다.

브라우저에서는 `https://nextick.k6s.app/admin`(관리 콘솔)에 키를 넣어 신고·이의 제기를 처리한다. 키는 그 탭의 sessionStorage에만 남고 탭을 닫으면 지워진다. 같은 일을 curl로 하려면:

```sh
export ADMIN_API_KEY="$(k get secret nextick-secrets -o jsonpath='{.data.ADMIN_API_KEY}' | base64 -d)"
curl -s -H "x-admin-key: $ADMIN_API_KEY" 'https://nextick.k6s.app/admin/reports?status=open'      # 처리 안 된 신고(대상별)
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"targetType":"template","targetId":"<id>"}' https://nextick.k6s.app/admin/reports/resolve  # 조치 없이 신고만 닫기
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"reason":"스팸 광고"}' https://nextick.k6s.app/admin/templates/<id>/hide
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"reason":"욕설"}' https://nextick.k6s.app/admin/comments/<id>/hide
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"reason":"반복 스팸"}' https://nextick.k6s.app/admin/users/<id>/suspend
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST https://nextick.k6s.app/admin/users/<id>/unsuspend
curl -s -H "x-admin-key: $ADMIN_API_KEY" https://nextick.k6s.app/admin/appeals                     # 처리 안 된 이의 제기
curl -s -H "x-admin-key: $ADMIN_API_KEY" -X POST -H 'content-type: application/json' \
  -d '{"resolution":"reverted"}' https://nextick.k6s.app/admin/actions/<id>/resolve   # 또는 upheld
```

키가 새었으면 같은 방법으로 새 키를 만들어 덮어쓰고 재시작한다.

## 공식 데이터 키 (`DATA_GO_KR_KEY`, `KOREAEXIM_KEY`, `SEOUL_SUBWAY_KEY`)
워크플로우가 쓰는 공식 데이터의 API 키다. 셋 다 `optional`이라 없어도 서버가 뜨고, 키가 없는 소스는 꺼진 것으로 본다.

| 키 | 발급처 | 쓰는 소스 |
|---|---|---|
| `DATA_GO_KR_KEY` | 공공데이터포털(data.go.kr) | 날씨(기상청 단기예보), 미세먼지(에어코리아), 주가(금융위원회 주식시세) |
| `KOREAEXIM_KEY` | 한국수출입은행 | 환율 |
| `SEOUL_SUBWAY_KEY` | 서울 열린데이터광장 | 지하철 도착 |
| `OPINET_KEY` | 한국석유공사 오피넷 | 유가(선택). 이용 약관을 확인하기 전까지 `fuel`은 꺼 둔다 |

새 소스인 버스(서울 `ws.bus.go.kr` 포함), 자외선, 꽃가루, 특일 정보(공휴일)도 `DATA_GO_KR_KEY` 하나를 쓴다. 공공데이터포털에서 해당 활용 신청이 승인되어 있어야 한다.

값은 화면에 찍지 않고, 저장소나 문서에 적지 않는다. 셸 변수에만 담아 `patch`의 `stringData`로 넣는다(다른 키는 그대로 남는다).

공공데이터포털 키는 브리핑 클러스터에 이미 있는 것을 옮긴다. `$(...)`로 변수에만 담기 때문에 값이 출력되지 않는다.

```sh
k() { kubectl --context k6s-cluster -n nextick "$@"; }
DATA_GO_KR_KEY="$(kubectl --context k6s-cluster -n briefing-cron get secret briefing-apikeys \
  -o jsonpath='{.data.data-go-kr}' | base64 -d)"
if [[ -n "$DATA_GO_KR_KEY" && "$DATA_GO_KR_KEY" != *%* ]]; then
  k patch secret nextick-secrets --type merge \
    -p "{\"stringData\":{\"DATA_GO_KR_KEY\":\"$DATA_GO_KR_KEY\"}}"
else
  echo "키가 비었거나 인코딩된 키예요(%). 넣지 않고 멈춥니다. 포털의 디코딩 키(Decoding)를 확인하세요"
fi
```

공공데이터포털 키는 포털이 보여주는 **디코딩 키**(Decoding)여야 한다. 서버가 요청할 때 URL 인코딩을 하므로, 인코딩 키(`%2B` 같은 글자가 든 것)를 넣으면 두 번 인코딩되어 인증에 실패한다. 위의 `if` 줄은 값을 찍지 않고, 키가 비었거나 `%`가 있으면 넣지 않고 멈춘다.

나머지 두 키는 발급 화면에서 복사해 `read -rs`로 입력한다(입력한 글자가 화면에 나오지 않는다).

```sh
read -rs KOREAEXIM_KEY      # 붙여넣고 Enter
read -rs SEOUL_SUBWAY_KEY   # 붙여넣고 Enter
k patch secret nextick-secrets --type merge \
  -p "{\"stringData\":{\"KOREAEXIM_KEY\":\"$KOREAEXIM_KEY\",\"SEOUL_SUBWAY_KEY\":\"$SEOUL_SUBWAY_KEY\"}}"
unset DATA_GO_KR_KEY KOREAEXIM_KEY SEOUL_SUBWAY_KEY
k rollout restart deploy
```

서울 열린데이터광장 지하철 API는 http만 제공한다. 키가 URL 경로에 평문으로 실려 가는 것은 제공처의 한계다(서버는 이 URL을 로그에 남기지 않는다).

들어갔는지는 값 없이 키 이름만 본다.

```sh
k get secret nextick-secrets -o go-template='{{range $k, $v := .data}}{{$k}}{{"\n"}}{{end}}'
```

### 켤 소스 (`DATA_SOURCES`)
차트 값 `data.sources`(기본 `fx,weather,air,subway`)가 환경변수 `DATA_SOURCES`로 들어간다. 소스 ID는 `fx`(환율), `weather`(날씨), `air`(미세먼지), `subway`(지하철 도착), `stock`(주가).

- **서울 지하철:** 열린데이터광장 실시간 지하철 API는 하루 1,000번까지만 부를 수 있다. 출시 전에 열린데이터광장에 Nextick을 **활용사례로 등록**해 호출 한도를 늘린다.
- **주가:** 금융위원회 주식시세정보는 상업적 이용이 가능한지 확인될 때까지 끈다. 금융위원회 금융공공데이터팀(02-2100-2675)에 확인한 뒤에만 `stock`을 더해 배포한다.

```sh
deploy/deploy.sh --set data.sources='fx\,weather\,air\,subway\,stock'   # 주가 켜기(확인 후에만)
```

`--set`에서는 쉼표를 `\,`로 적는다. 옵션을 빼고 다시 배포하면 기본값(주가 꺼짐)으로 돌아가므로, 계속 켜 두려면 `values.yaml`의 `data.sources`를 바꿔 커밋한다.

## 배포 / 업데이트

`server/` 변경은 먼저 커밋한다(커밋 안 된 변경이 있으면 스크립트가 멈춘다). 저장소 어디서든:

```sh
deploy/deploy.sh
curl -s https://nextick.k6s.app/readyz   # {"status":"ok"}
```

배포할 때마다 api 파드의 init 컨테이너가 마이그레이션 다음에 `node dist/seed.js`를 실행해 `server/content/official/`의 공식 루틴 JSON을 DB에 넣는다(같은 slug는 갱신). 별도 단계는 없다. 로그인 값이 필요하면 `--set auth.googleClientId=<...> --set-string auth.kakaoAppId=<...>`를 함께 넘긴다(`docs/runbooks/routines-device-check.md`).

스크립트가 하는 일:
1. 같은 커밋 이미지가 없을 때만 빌드·푸시한다.
2. `helm upgrade --install`로 배포하고 준비될 때까지 기다린다. 실패하면 직전 성공 상태로 되돌린다.
3. 찌꺼기를 남기지 않는다: Helm 릴리스 기록 3개, 옛 ReplicaSet 2개까지만 남기고, 끝난 백업 Job은 하루 뒤 지운다. 로컬 Docker의 옛 Nextick 이미지와 이름 없는 이미지도 지운다. 노드의 옛 이미지는 kubelet이 디스크 사용량에 따라 알아서 지운다.

실기기 확인 동안만 개발용 로그인을 켠다. 공개 주소이므로 확인이 끝나면 옵션 없이 다시 실행해 끈다(옵션을 빼면 기본값 false로 돌아간다).

```sh
deploy/deploy.sh --set devAuth.enabled=true   # 켜기
deploy/deploy.sh                              # 끄기
```

## 자주 쓰는 명령

```sh
k() { kubectl --context k6s-cluster -n nextick "$@"; }
k get pods
k logs deploy/nextick-api -f
k logs deploy/nextick-worker -f
k logs deploy/nextick-api -c seed                                  # seed init 컨테이너 로그
k exec -it nextick-postgres-0 -- psql -U nextick -d nextick       # DB 접속
k create job --from=cronjob/nextick-backup backup-now               # 지금 백업
```

## 백업에서 복구

```sh
k get pvc nextick-backups
# 백업 PVC를 붙인 임시 파드에서 원하는 파일을 복구한다
k run restore --rm -it --image=postgres:17 --overrides='{"spec":{"volumes":[{"name":"b","persistentVolumeClaim":{"claimName":"nextick-backups"}}],"containers":[{"name":"restore","image":"postgres:17","stdin":true,"tty":true,"command":["bash"],"volumeMounts":[{"name":"b","mountPath":"/backups"}]}]}}'
# 파드 안에서: ls /backups; pg_restore -h nextick-postgres -U nextick -d nextick --clean --if-exists /backups/nextick-YYYYMMDD-HHMM.dump
```

백업은 같은 클러스터의 Longhorn에 있다. 클러스터 전체를 잃는 경우에 대비하려면 Longhorn 백업 대상(NAS, S3 등)을 따로 설정한다.

## 출시 전 확인
- `devAuth.enabled=false` 인지 (`helm get values nextick -n nextick`)
- `https://nextick.k6s.app/readyz` 가 200
- 백업 Job이 한 번 이상 성공 (`k get jobs`)
