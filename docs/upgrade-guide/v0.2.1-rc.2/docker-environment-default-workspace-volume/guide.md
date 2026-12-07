---
kind: upgrade-guide
description: "The Docker environment provider now mounts a default named volume at /workspace, so environments gain a volume that earlier releases did not create."
---

# The Docker environment provider mounts a default workspace volume

English | [中文](guide.zh.md)

## Change

Earlier releases mounted only the volumes named in the environment request, so `/workspace` was part of the read-only root file system unless the request declared a volume for it. Now `@moonweaveai/cantilune-experimental-environment-docker` creates one named volume per environment, `<namePrefix>-vol-<id>-workspace-default`, and mounts it at `/workspace`. The volume carries the provider's environment labels, survives suspend, and is removed when the environment is destroyed without `keepVolumes`. A request volume for the same mount path, or named `workspace-default`, replaces it.

This affects operators of the Docker provider and callers that relied on a read-only `/workspace`.

## Migration

1. To keep the earlier behavior, set `workspaceVolume: false` in the provider's `cordis.yml` config.
2. To mount elsewhere, set `workspaceVolumePath` to a normalized absolute path outside helper-reserved directories.
3. Requests that already declare a volume at `/workspace` need no change.
4. Confirm with `docker volume ls --filter label=cantilune.environment=<id>`: the default volume is listed only when the default is active.
