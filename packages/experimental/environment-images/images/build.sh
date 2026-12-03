#!/usr/bin/env bash
# Build, push, and record the multi-architecture images, then write images/reports/<name>.json.
# Usage: REGISTRY=<registry/namespace> HELPER_DIR=<dir with cantilune-helper> images/build.sh [env-core env-gui env-gpu]
# Needs docker buildx, jq, syft, and a registry that accepts pushes. Base pins must be filled first.
# images/images.json is then derived from the reports; tests/catalog.spec.ts prints the expected content.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$here/reports"
: "${REGISTRY:?set REGISTRY to the registry prefix that receives the images}"
: "${HELPER_DIR:?set HELPER_DIR to the directory containing cantilune-helper}"
names=("$@")
[ ${#names[@]} -gt 0 ] || names=(env-core env-gui env-gpu)

# Resolve each recipe input to <image>@sha256:<hex>; a pending pin or a parent missing from images.json stops the build.
resolve_inputs() {
  local recipe="$1"
  input_args=()
  while IFS=$'\t' read -r arg kind key; do
    local ref
    if [ "$kind" = pin ]; then
      ref="$(jq -r --arg k "$key" '.[$k] | select(.digest != null) | (.image | sub(":[^:/]+$"; "")) + "@" + .digest' "$here/base-pins.json")"
    else
      ref="$(jq -r --arg n "$key" '.images[] | select(.name == $n) | .ref' "$here/images.json")"
    fi
    [ -n "$ref" ] || { echo "IMAGE_NOT_PINNED: input $arg ($kind $key) has no digest yet" >&2; exit 1; }
    input_args+=(--build-arg "$arg=$ref")
  done < <(jq -r '.inputs[] | [.arg, .source.kind, (.source.key // .source.name)] | @tsv' "$recipe")
}

for name in "${names[@]}"; do
  recipe="$here/$name/recipe.json"
  repository="$(jq -r .repository "$recipe")"
  epoch="$(jq -r .sourceDateEpoch "$recipe")"
  platforms="$(jq -r '.platforms | join(",")' "$recipe")"
  resolve_inputs "$recipe"
  target="$REGISTRY/$repository"
  # Default build attestations would add an extra manifest to the index and change its digest.
  BUILDX_NO_DEFAULT_ATTESTATIONS=1 docker buildx build "$here/$name" \
    --file "$here/$name/$(jq -r .dockerfile "$recipe")" \
    --platform "$platforms" \
    --build-context "helper=$HELPER_DIR" \
    --build-arg "SOURCE_DATE_EPOCH=$epoch" \
    "${input_args[@]}" \
    --output "type=image,name=$target,push=true,rewrite-timestamp=true" \
    --metadata-file "$here/reports/$name.metadata.json"
  index="$(jq -r '."containerimage.digest"' "$here/reports/$name.metadata.json")"
  manifest="$(docker buildx imagetools inspect --raw "$target@$index")"
  mkdir -p "$here/sbom/$name"
  report='{"index":"'"$index"'","platforms":{}}'
  for platform in ${platforms//,/ }; do
    digest="$(jq -r --arg p "$platform" '.manifests[] | select((.platform.os + "/" + .platform.architecture) == $p) | .digest' <<<"$manifest")"
    sbom="sbom/$name/${platform//\//-}.spdx.json"
    syft "registry:$target@$digest" --platform "$platform" -o "spdx-json=$here/$sbom"
    sha="$(shasum -a 256 "$here/$sbom" | cut -d' ' -f1)"
    report="$(jq --arg p "$platform" --arg d "$digest" --arg path "$sbom" --arg sha "$sha" \
      '.platforms[$p] = {digest: $d, sbom: {path: $path, sha256: $sha}}' <<<"$report")"
  done
  jq -S . <<<"$report" > "$here/reports/$name.json"
  rm "$here/reports/$name.metadata.json"
done
