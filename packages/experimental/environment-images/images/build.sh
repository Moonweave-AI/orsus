#!/usr/bin/env bash
# Build the image chain env-core -> env-gui -> env-gpu, and the env-docparse-* layers on them, from digest-pinned parents, push it to $REGISTRY, run Syft,
# write images/reports/<name>.json, and regenerate images/images.json from the reports.
#
# Usage: REGISTRY=<host[:port][/namespace]> [PLATFORMS=<p1,p2>] images/build.sh [env-core env-gui env-gpu env-docparse-grobid ...]
#   REGISTRY       required; the registry prefix that receives the images and serves parent images to later builds. No default.
#   BUILD_REGISTRY optional registry prefix reachable from inside the BuildKit container (defaults to REGISTRY; useful when
#                  BuildKit runs on a bridge network and pushes to a local registry container IP while host tools use 127.0.0.1).
#   BUILDX_BUILDER optional buildx builder name passed via --builder.
#   SERIAL_PLATFORMS=1 builds each platform sequentially and assembles the multi-arch OCI index with `imagetools create`
#                  to keep peak RAM and disk bounded on constrained hosts and CI runners.
#   PRUNE_BUILDKIT_BETWEEN_PLATFORMS=1 prunes BuildKit cache after each platform in SERIAL_PLATFORMS=1 mode.
#   The helper executable is built inside the env-core build from the committed repository tree (`git archive HEAD`, passed as
#   the named build context `repo`, without this images directory or non-workspace memory-system reports). Commit first:
#   uncommitted changes outside images/ stop the build.
#   PLATFORMS  optional comma list narrowing every recipe to the platforms this machine can build (default: recipe platforms).
#   SKIP_CATALOG=1 leaves images/images.json alone.
#   BUILDX_EXTRA_ARGS extra `docker buildx build` flags, split on spaces (for example `--no-cache` to time a cold build).
# Needs bash, docker with buildx, jq, syft, and a registry that accepts pushes (a plain-HTTP registry on localhost works).
# Runs on macOS and Linux; it uses no GNU-only options. A parent image is read from its report, so parents must be built
# (and their reports present) before the child; the default order does that.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
mkdir -p "$here/reports"
: "${REGISTRY:?set REGISTRY to the registry prefix that receives the images, for example localhost:5001}"
BUILD_REGISTRY="${BUILD_REGISTRY:-$REGISTRY}"
repo_prefix="packages/experimental/environment-images/images/"
if [ -n "$(git -C "$root" status --porcelain --untracked-files=no -- . ":(exclude)$repo_prefix")" ]; then
  echo "tracked files outside $repo_prefix have uncommitted changes; the helper is built from HEAD" >&2; exit 1
fi
repo_context="$(mktemp -d)"
trap 'rm -rf "$repo_context"' EXIT
git -C "$root" archive HEAD | tar -x -C "$repo_context"
rm -rf "${repo_context:?}/$repo_prefix" "${repo_context:?}/memory-system"
# Blob ids of every committed file outside this images directory identify the sources of the helper.
helper_hash="$(git -C "$root" ls-tree -r HEAD | grep -v "	$repo_prefix" | shasum -a 256 | cut -d' ' -f1)"
[ "${REGISTRY%/}" = "$REGISTRY" ] || { echo "REGISTRY must not end with a slash" >&2; exit 1; }
[ "${BUILD_REGISTRY%/}" = "$BUILD_REGISTRY" ] || { echo "BUILD_REGISTRY must not end with a slash" >&2; exit 1; }
builder_args=()
if [ -n "${BUILDX_BUILDER:-}" ]; then
  builder_args=(--builder "$BUILDX_BUILDER")
fi
case "$REGISTRY" in
  127.0.0.1:*|localhost:*) export SYFT_REGISTRY_INSECURE_USE_HTTP="${SYFT_REGISTRY_INSECURE_USE_HTTP:-true}" ;;
esac
names=("$@")
[ ${#names[@]} -gt 0 ] || names=(env-core env-gui env-gpu)  # the env-docparse-* layers are built by name; they are large and the olmOCR layer needs a GPU

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# Print <image>@sha256:<hex> for a base pin; a pending pin stops the build.
pin_ref() {
  local ref
  ref="$(jq -r --arg k "$1" '.[$k] | select(.digest != null) | (.image | sub(":[^:/]+$"; "")) + "@" + .digest' "$here/base-pins.json")"
  [ -n "$ref" ] || { echo "IMAGE_NOT_PINNED: base pin $1 has no digest in base-pins.json" >&2; exit 1; }
  printf '%s' "$ref"
}

# Print $BUILD_REGISTRY/<repository>@<index digest> of a parent image from its committed report.
parent_ref() {
  local report="$here/reports/$1.json" repository
  [ -f "$report" ] || { echo "IMAGE_NOT_PINNED: parent image $1 has no report; build it first" >&2; exit 1; }
  repository="$(jq -r .repository "$here/$1/recipe.json")"
  printf '%s/%s@%s' "$BUILD_REGISTRY" "$repository" "$(jq -r .index "$report")"
}

for name in "${names[@]}"; do
  recipe="$here/$name/recipe.json"
  repository="$(jq -r .repository "$recipe")"
  epoch="$(jq -r .sourceDateEpoch "$recipe")"
  platforms="${PLATFORMS:-$(jq -r '.platforms | join(",")' "$recipe")}"
  platform_list=()
  for platform in ${platforms//,/ }; do
    jq -e --arg p "$platform" '.platforms | index($p)' "$recipe" >/dev/null || { echo "$name does not support $platform" >&2; exit 1; }
    platform_list+=("$platform")
  done
  input_args=()
  while IFS=$'\t' read -r arg kind key; do
    if [ "$kind" = pin ]; then ref="$(pin_ref "$key")"; else ref="$(parent_ref "$key")"; fi
    input_args+=(--build-arg "$arg=$ref")
  done < <(jq -r '.inputs[] | [.arg, .source.kind, (.source.key // .source.name)] | @tsv' "$recipe")
  target="$REGISTRY/$repository"
  build_target="$BUILD_REGISTRY/$repository"
  started="$(date +%s)"
  # Attestations would add manifests to the index and change its digest; the check after the push enforces their absence.
  if [ "${SERIAL_PLATFORMS:-0}" = 1 ] && [ "${#platform_list[@]}" -gt 1 ]; then
    platform_refs=()
    for platform in "${platform_list[@]}"; do
      slug="${platform//\//-}"
      meta="$here/reports/$name.$slug.metadata.json"
      BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker buildx build "${builder_args[@]}" "$here/$name" \
        --file "$here/$name/$(jq -r .dockerfile "$recipe")" \
        --platform "$platform" \
        --build-context "repo=$repo_context" \
        --build-context "docparse=$here/docparse" \
        --build-arg "SOURCE_DATE_EPOCH=$epoch" \
        --sbom=false ${BUILDX_EXTRA_ARGS:-} \
        ${input_args[@]+"${input_args[@]}"} \
        --output "type=image,name=$build_target,push=true,unpack=false,rewrite-timestamp=true" \
        --metadata-file "$meta"
      p_digest="$(jq -r '."containerimage.digest"' "$meta")"
      rm -f "$meta"
      platform_refs+=("$target@$p_digest")
      if [ "${PRUNE_BUILDKIT_BETWEEN_PLATFORMS:-0}" = 1 ]; then
        docker buildx prune "${builder_args[@]}" -af >/dev/null
      fi
    done
    index_meta="$here/reports/$name.index.metadata.json"
    docker buildx imagetools create "${builder_args[@]}" \
      --tag "$target" \
      --metadata-file "$index_meta" \
      "${platform_refs[@]}"
    index="$(jq -r '."containerimage.descriptor".digest' "$index_meta")"
    rm -f "$index_meta"
  else
    BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker buildx build "${builder_args[@]}" "$here/$name" \
      --file "$here/$name/$(jq -r .dockerfile "$recipe")" \
      --platform "$platforms" \
      --build-context "repo=$repo_context" \
      --build-context "docparse=$here/docparse" \
      --build-arg "SOURCE_DATE_EPOCH=$epoch" \
      --sbom=false ${BUILDX_EXTRA_ARGS:-} \
      ${input_args[@]+"${input_args[@]}"} \
      --output "type=image,name=$build_target,push=true,unpack=false,rewrite-timestamp=true" \
      --metadata-file "$here/reports/$name.metadata.json"
    index="$(jq -r '."containerimage.digest"' "$here/reports/$name.metadata.json")"
    rm -f "$here/reports/$name.metadata.json"
  fi
  echo "BUILD_SECONDS $name $(( $(date +%s) - started ))"
  manifest="$(docker buildx imagetools inspect "${builder_args[@]}" --raw "$target@$index")"
  if jq -e '[.manifests[]? | select(.annotations["vnd.docker.reference.type"] == "attestation-manifest")] | length > 0' <<<"$manifest" >/dev/null; then
    echo "$name: the pushed index carries attestation manifests, which change the pinned digest" >&2
    exit 1
  fi
  mkdir -p "$here/sbom/$name"
  report="$(jq -n --arg index "$index" '{index: $index, platforms: {}, contextFiles: {}}')"
  report="$(jq --arg h "$helper_hash" '.contextFiles.helper = $h' <<<"$report")"
  for file in $(jq -r '.contextFiles[]' "$recipe"); do
    report="$(jq --arg f "$file" --arg h "$(sha256_of "$here/$name/$file")" '.contextFiles[$f] = $h' <<<"$report")"
  done
  for platform in "${platform_list[@]}"; do
    if jq -e 'has("manifests")' <<<"$manifest" >/dev/null; then
      digest="$(jq -r --arg p "$platform" '.manifests[] | select((.platform.os + "/" + .platform.architecture) == $p) | .digest' <<<"$manifest")"
    else
      digest="$index" # A single-platform build pushes one image manifest, so the index digest is the platform digest.
    fi
    sbom="sbom/$name/${platform//\//-}.spdx.json"
    syft "registry:$target@$digest" --platform "$platform" -o "spdx-json=$here/$sbom"
    report="$(jq --arg p "$platform" --arg d "$digest" --arg path "$sbom" --arg sha "$(sha256_of "$here/$sbom")" \
      '.platforms[$p] = {digest: $d, sbom: {path: $path, sha256: $sha}}' <<<"$report")"
  done
  jq -S . <<<"$report" > "$here/reports/$name.json"
done

if [ "${SKIP_CATALOG:-}" != 1 ]; then
  (cd "$root" && ORSUS_IMAGES_WRITE=1 pnpm exec vitest run packages/experimental/environment-images/tests/reproducible-build.spec.ts -t 'keeps images.json equal')
fi
