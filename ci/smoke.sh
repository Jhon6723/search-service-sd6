#!/bin/sh
set -eu

: "${CANDIDATE_IMAGE:?}"

docker pull "$CANDIDATE_IMAGE"

# La imagen multi-stage debe contener los entrypoints (API, indexador y admin).
docker run --rm --entrypoint sh "$CANDIDATE_IMAGE" -c '
  node --version &&
  test -f dist/main.js &&
  test -f dist/indexer/main.js &&
  test -f dist/admin/main.js &&
  test -f healthcheck-api.cjs
'

# La API exige configuracion por entorno (fail-closed); el smoke le pasa
# valores dummy. Con la red deshabilitada solo queda loopback, asi que la
# sonda se ejecuta dentro del contenedor via docker exec.
container=
cleanup() {
  status=$?
  trap - EXIT
  if [ -n "$container" ]; then
    if [ "$status" -ne 0 ]; then
      docker logs "$container" >&2 || true
    fi
    docker rm --force "$container" > /dev/null || true
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

container="$(docker run --detach --network none \
  -e ELASTICSEARCH_NODE=http://127.0.0.1:9200 \
  -e JWT_ISSUER=http://localhost/realms/paperless-ocr \
  -e JWT_AUDIENCE=search-api \
  -e JWKS_URI=http://localhost/jwks \
  "$CANDIDATE_IMAGE")"

attempt=0
while [ "$attempt" -lt 30 ]; do
  if [ "$(docker inspect --format '{{.State.Running}}' "$container")" != true ]; then
    echo 'API exited before becoming live' >&2
    exit 1
  fi
  if docker exec "$container" node -e "
    fetch('http://127.0.0.1:3000/v1/health')
      .then((r) => process.exit(r.status === 200 ? 0 : 1))
      .catch(() => process.exit(1));
  "; then
    echo 'Search image started and /v1/health returned 200 (network disabled)'
    exit 0
  fi
  attempt=$((attempt + 1))
  sleep 1
done

echo 'API liveness did not pass within 30 attempts' >&2
exit 1
