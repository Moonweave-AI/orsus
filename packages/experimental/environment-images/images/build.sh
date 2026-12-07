#!/usr/bin/env bash
# Build the image chain env-core -> env-gui -> env-gpu, and the env-docparse-* layers on them, from digest-pinned parents, push it to $REGISTRY, run Syft,
# write images/reports/<name>.json, and regenerate images/images.json from the reports.
#
# Usage: REGISTRY=<host[:port][/namespace]> [PLATFORMS=<p1,p2>] images/build.sh [env-core env-gui env-gpu env-docparse-grobid ...]
#   REGISTRY   required; the registry prefix that receives the images and serves parent images to later builds. No default.
#   The helper executable is built inside the env-core build from the committed repository tree (`git archive HEAD`, passed as
#   the named build context `repo`, without this images directory). Commit first: uncommitted changes outside images/ stop the build.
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
repo_prefix="packages/experimental/environment-images/images/"
if [ -n "$(git -C "$root" status --porcelain --untracked-files=no -- . ":(exclude)$repo_prefix")" ]; then
  echo "tracked files outside $repo_prefix have uncommitted changes; the helper is built from HEAD" >&2; exit 1
fi
repo_context="$(mktemp -d)"
trap 'rm -rf "$repo_context"' EXIT
git -C "$root" archive HEAD | tar -x -C "$repo_context"
rm -rf "${repo_context:?}/$repo_prefix"
# Blob ids of every committed file outside this images directory identify the sources of the helper.
helper_hash="$(git -C "$root" ls-tree -r HEAD | grep -v "	$repo_prefix" | shasum -a 256 | cut -d' ' -f1)"
[ "${REGISTRY%/}" = "$REGISTRY" ] || { echo "REGISTRY must not end with a slash" >&2; exit 1; }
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

# Print $REGISTRY/<repository>@<index digest> of a parent image from its committed report.
parent_ref() {
  local report="$here/reports/$1.json" repository
  [ -f "$report" ] || { echo "IMAGE_NOT_PINNED: parent image $1 has no report; build it first" >&2; exit 1; }
  repository="$(jq -r .repository "$here/$1/recipe.json")"
  printf '%s/%s@%s' "$REGISTRY" "$repository" "$(jq -r .index "$report")"
}

for name in "${names[@]}"; do
  recipe="$here/$name/recipe.json"
  repository="$(jq -r .repository "$recipe")"
  epoch="$(jq -r .sourceDateEpoch "$recipe")"
  platforms="${PLATFORMS:-$(jq -r '.platforms | join(",")' "$recipe")}"
  for platform in ${platforms//,/ }; do
    jq -e --arg p "$platform" '.platforms | index($p)' "$recipe" >/dev/null || { echo "$name does not support $platform" >&2; exit 1; }
  done
  input_args=()
  while IFS=$'\t' read -r arg kind key; do
    if [ "$kind" = pin ]; then ref="$(pin_ref "$key")"; else ref="$(parent_ref "$key")"; fi
    input_args+=(--build-arg "$arg=$ref")
  done < <(jq -r '.inputs[] | [.arg, .source.kind, (.source.key // .source.name)] | @tsv' "$recipe")
  target="$REGISTRY/$repository"
  started="$(date +%s)"
  # Attestations would add manifests to the index and change its digest; the check after the push enforces their absence.
  BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker buildx build "$here/$name" \
    --file "$here/$name/$(jq -r .dockerfile "$recipe")" \
    --platform "$platforms" \
    --build-context "repo=$repo_context" \
    --build-context "docparse=$here/docparse" \
    --build-arg "SOURCE_DATE_EPOCH=$epoch" \
    --sbom=false ${BUILDX_EXTRA_ARGS:-} \
    ${input_args[@]+"${input_args[@]}"} \
    --output "type=image,name=$target,push=true,unpack=false,rewrite-timestamp=true" \
    --metadata-file "$here/reports/$name.metadata.json"
  echo "BUILD_SECONDS $name $(( $(date +%s) - started ))"
  index="$(jq -r '."containerimage.digest"' "$here/reports/$name.metadata.json")"
  manifest="$(docker buildx imagetools inspect --raw "$target@$index")"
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
  for platform in ${platforms//,/ }; do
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
  rm "$here/reports/$name.metadata.json"
done

if [ "${SKIP_CATALOG:-}" != 1 ]; then
  (cd "$root" && ORSUS_IMAGES_WRITE=1 pnpm exec vitest run packages/experimental/environment-images/tests/reproducible-build.spec.ts -t 'keeps images.json equal')
fi
