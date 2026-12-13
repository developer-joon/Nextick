# k6s 클러스터 배포 런북

Nextick 서버를 k6s 클러스터(`k6s-cluster` 컨텍스트)에 Helm으로 배포한다. 차트는 `deploy/helm/nextick/`.

## 구성

| 리소스 | 내용 |
|---|---|
| `nextick-api` Deployment (2개) | `ROLE=api`. 시작 전 init 컨테이너가 마이그레이션을 돌린다 |
| `nextick-worker` Deployment (1개) | `ROLE=worker`. 푸시 발송 |
| `nextick-postgres` StatefulSet | PostgreSQL 17, Longhorn 10Gi |
| `nextick-backup` CronJob | 매일 04:00(KST) `pg_dump`, 30일치 보관. 백업 PVC는 `helm uninstall` 해도 남는다 |
| `nextick-api` Ingress | `https://nextick.k6s.app` (Cilium, `*.k6s.app` 와일드카드 인증서) |

이미지는 `server/` 변경이 master에 들어갈 때마다 GitHub Actions(`.github/workflows/server-image.yml`)가 `ghcr.io/developer-joon/nextick-server:<커밋 SHA>`로 올린다.

## 처음 한 번

### 1. 이미지 공개로 바꾸기
첫 이미지가 올라간 뒤 GitHub → 프로필 → Packages → `nextick-server` → Package settings → Change visibility → **Public**.
저장소가 이미 공개이고 이미지에 비밀값이 없으므로 공개로 두고 pull secret을 쓰지 않는다.

### 2. 네임스페이스와 Secret
.p8 파일은 저장소 밖에 둔다. 비밀번호는 URL에 들어가므로 영숫자(hex)로 만든다.

```sh
kubectl --context k6s-cluster create namespace nextick
kubectl --context k6s-cluster -n nextick create secret generic nextick-secrets \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)" \
  --from-literal=JWT_SECRET="$(openssl rand -hex 32)" \
  --from-file=APNS_KEY_P8="$HOME/keys/AuthKey_XXXXXXXXXX.p8" \
  --from-literal=APNS_KEY_ID=XXXXXXXXXX \
  --from-literal=APNS_TEAM_ID=47F23TM75F
```

`POSTGRES_PASSWORD`는 DB가 처음 만들어질 때만 적용된다. 나중에 Secret만 바꾸면 앱이 DB에 접속하지 못한다(바꾸려면 DB 안에서 `alter user`도 함께 한다).

## 배포 / 업데이트

저장소 루트에서 실행한다. 태그는 Actions가 이미지를 다 올린 커밋이어야 한다(Actions 탭에서 `server-image` 성공 확인).

```sh
git fetch origin
helm --kube-context k6s-cluster upgrade --install nextick deploy/helm/nextick \
  -n nextick --set image.tag="$(git rev-parse origin/master)"
kubectl --context k6s-cluster -n nextick rollout status deploy/nextick-api
curl -s https://nextick.k6s.app/readyz   # {"status":"ok"}
```

실기기 확인 동안만 개발용 로그인을 켠다. 공개 주소이므로 확인이 끝나면 반드시 끈다.

```sh
# 켜기
helm --kube-context k6s-cluster upgrade nextick deploy/helm/nextick -n nextick --reuse-values --set devAuth.enabled=true
# 끄기
helm --kube-context k6s-cluster upgrade nextick deploy/helm/nextick -n nextick --reuse-values --set devAuth.enabled=false
```

## 자주 쓰는 명령

```sh
k() { kubectl --context k6s-cluster -n nextick "$@"; }
k get pods
k logs deploy/nextick-api -f
k logs deploy/nextick-worker -f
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
