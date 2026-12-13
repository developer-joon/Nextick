#!/usr/bin/env bash
# 로컬에서 서버 이미지를 빌드·푸시하고 k6s 클러스터의 nextick 네임스페이스에 바로 배포한다.
# 사용: deploy/deploy.sh [helm 추가 옵션...]   예) deploy/deploy.sh --set devAuth.enabled=true
set -euo pipefail

CONTEXT="${KUBE_CONTEXT:-k6s-cluster}"
NAMESPACE=nextick
RELEASE=nextick
IMAGE=docker.io/joonwoo/nextick-server
ROOT="$(git rev-parse --show-toplevel)"

# 이미지 태그는 커밋 SHA다. server/에 커밋 안 된 변경이 있으면 태그와 내용이 어긋나므로 멈춘다.
if [ -n "$(git -C "$ROOT" status --porcelain -- server)" ]; then
  echo "server/에 커밋하지 않은 변경이 있습니다. 커밋한 뒤 다시 실행하세요." >&2
  exit 1
fi
TAG="$(git -C "$ROOT" rev-parse --short=12 HEAD)"

kubectl --context "$CONTEXT" get namespace "$NAMESPACE" >/dev/null 2>&1 \
  || kubectl --context "$CONTEXT" create namespace "$NAMESPACE"
if ! kubectl --context "$CONTEXT" -n "$NAMESPACE" get secret nextick-secrets >/dev/null 2>&1; then
  echo "Secret nextick-secrets가 없습니다. docs/runbooks/deploy-k8s.md의 '처음 한 번'을 먼저 하세요." >&2
  exit 1
fi

# 같은 커밋 이미지가 이미 있으면 다시 빌드하지 않는다(설정만 바꾸는 재배포).
if docker manifest inspect "$IMAGE:$TAG" >/dev/null 2>&1; then
  echo "이미지 $IMAGE:$TAG 가 이미 있어 빌드를 건너뜁니다."
else
  docker buildx build --platform linux/amd64 -t "$IMAGE:$TAG" --push "$ROOT/server"
fi

# --history-max 3: 릴리스 기록은 3개만 남긴다.
# --rollback-on-failure: 실패하면 직전 성공 상태로 되돌리고, --cleanup-on-fail로 이번에 새로 만든 리소스를 지운다.
helm upgrade --install "$RELEASE" "$ROOT/deploy/helm/nextick" \
  --kube-context "$CONTEXT" -n "$NAMESPACE" \
  --set image.tag="$TAG" \
  --history-max 3 --rollback-on-failure --cleanup-on-fail --timeout 5m \
  "$@"

# 로컬 Docker에 쌓인 옛 Nextick 이미지와 이름 없는 이미지를 지운다.
docker images "$IMAGE" --format '{{.Tag}}' | grep -vx "$TAG" | sed "s|^|$IMAGE:|" | xargs -r docker rmi >/dev/null 2>&1 || true
docker image prune -f >/dev/null

echo "배포 완료: $IMAGE:$TAG"
kubectl --context "$CONTEXT" -n "$NAMESPACE" get pods
