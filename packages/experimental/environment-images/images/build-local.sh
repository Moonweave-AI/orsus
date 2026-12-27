#!/usr/bin/env bash
# Build local Orsus container images (env-core and env-gui) into the host Docker Engine without an external registry.
# Usage: [PLATFORM=linux/amd64|linux/arm64] [TAG=local] images/build-local.sh [env-core env-gui]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
tag="${TAG:-local}"

detect_platform() {
  case "$(uname -m)" in
    arm64|aarch64) echo "linux/arm64" ;;
    *) echo "linux/amd64" ;;
  esac
}

platform="${PLATFORM:-$(detect_platform)}"
names=("$@")
[ ${#names[@]} -gt 0 ] || names=(env-core env-gui)

repo_prefix="packages/experimental/environment-images/images/"
repo_context="$(mktemp -d)"
trap 'rm -rf "$repo_context"' EXIT
git -C "$root" ls-files --cached --others --exclude-standard -z | while IFS= read -r -d '' rel; do
  [ -e "$root/$rel" ] && printf '%s\0' "$rel"
done | tar -C "$root" --null -T - -cf - | tar -xf - -C "$repo_context"
rm -rf "${repo_context:?}/$repo_prefix" "${repo_context:?}/memory-system"

pin_ref() {
  local ref
  ref="$(jq -r --arg k "$1" '.[$k] | select(.digest != null) | (.image | sub(":[^:/]+$"; "")) + "@" + .digest' "$here/base-pins.json")"
  [ -n "$ref" ] || { echo "IMAGE_NOT_PINNED: base pin $1 has no digest in base-pins.json" >&2; exit 1; }
  printf '%s' "$ref"
}

for name in "${names[@]}"; do
  recipe="$here/$name/recipe.json"
  repository="$(jq -r .repository "$recipe")"
  epoch="$(jq -r .sourceDateEpoch "$recipe")"
  input_args=()
  while IFS=$'\t' read -r arg kind key; do
    if [ "$kind" = pin ]; then
      ref="$(pin_ref "$key")"
    else
      parent_repo="$(jq -r .repository "$here/$key/recipe.json")"
      ref="${parent_repo}:${tag}"
    fi
    input_args+=(--build-arg "$arg=$ref")
  done < <(jq -r '.inputs[] | [.arg, .source.kind, (.source.key // .source.name)] | @tsv' "$recipe")

  docker buildx build "$here/$name" \
    --file "$here/$name/$(jq -r .dockerfile "$recipe")" \
    --platform "$platform" \
    --build-context "repo=$repo_context" \
    --build-context "docparse=$here/docparse" \
    --build-arg "SOURCE_DATE_EPOCH=$epoch" \
    ${input_args[@]+"${input_args[@]}"} \
    --tag "${repository}:${tag}" \
    --load

  # The desktop image also carries Orsus Web, which the `desktop-web` service launches.
  if [ "$name" = env-gui ]; then
    docker buildx build "$here/$name" \
      --file "$here/$name/web.Dockerfile" \
      --platform "$platform" \
      --build-arg "PARENT_IMAGE=${repository}:${tag}" \
      --tag "${repository}:${tag}" \
      --load
  fi
done
