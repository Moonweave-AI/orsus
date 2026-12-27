---
kind: upgrade-guide
description: "Docker environments require the requested image digest even when a local build has the same repository name."
---

# Pin local Docker builds by digest

English | [中文](guide.zh.md)

## Change

The Docker provider previously accepted a repository's `:local` tag when the requested digest was missing. Now only the requested digest counts. A missing `orsus/env-gui@sha256:…` reference is served by the release's [computer image](../computer-image-from-release/guide.md); any other missing image is pulled, or fails when `pull: never` prevents downloading it.

## Migration

1. Run `docker image inspect --format '{{.Id}}' orsus/env-gui:local` against the intended engine, substituting your build's tag.
2. For a local build, set the environment provider selection's `defaultImage` in `cordis.yml` to `orsus/env-gui@sha256:<hex>` using the repository and image ID from step 1. For a registry build, keep the registry digest and load the corresponding image on that engine.
3. Create a new environment and check that `docker inspect --format '{{.Image}}' <container>` reports the expected image ID.
