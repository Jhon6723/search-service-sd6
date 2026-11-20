#!/bin/sh
set -eu

: "${IMAGE_REPOSITORY:?}"
: "${CI_COMMIT_SHA:?}"
: "${CANDIDATE_IMAGE:?}"

rm -f publication.env
# Promotion must consume the candidate's immutable reference, never a tag.
case "$CANDIDATE_IMAGE" in
  "${IMAGE_REPOSITORY}/ci@sha256:"*) ;;
  *) echo 'Expected a candidate digest from this project ci repository' >&2; exit 1 ;;
esac
candidate_digest="${CANDIDATE_IMAGE##*@}"
digest_hex="${candidate_digest#sha256:}"
test "${#digest_hex}" -eq 64
case "$digest_hex" in
  *[!0-9a-f]*) echo 'Invalid SHA-256 digest' >&2; exit 1 ;;
esac

promote() {
  target="$1"
  docker buildx imagetools create --prefer-index=false \
    --tag "$target" "$CANDIDATE_IMAGE"
  docker buildx imagetools inspect "$target" > published-manifest.txt
  published_digest="$(awk '$1 == "Digest:" { print $2; exit }' published-manifest.txt)"
  if [ "$published_digest" != "$candidate_digest" ]; then
    echo "Published digest differs from the verified candidate: $target" >&2
    exit 1
  fi
}

published_image="${IMAGE_REPOSITORY}:${CI_COMMIT_SHA}"
promote "$published_image"

case "${CI_PIPELINE_SOURCE:-}:${CI_COMMIT_BRANCH:-}" in
  merge_request_event:*) alias_tag= ;;
  *:develop) alias_tag=develop ;;
  *:main) alias_tag=latest ;;
  *) alias_tag= ;;
esac
if [ -n "$alias_tag" ]; then
  promote "${IMAGE_REPOSITORY}:${alias_tag}"
fi

printf 'PUBLISHED_IMAGE=%s\nPUBLISHED_IMAGE_DIGEST=%s@%s\n' \
  "$published_image" "$IMAGE_REPOSITORY" "$candidate_digest" > publication.env
cat publication.env
