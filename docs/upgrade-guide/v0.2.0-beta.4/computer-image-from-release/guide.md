---
kind: upgrade-guide
description: "Agent computers now take Orsus's desktop image from the release, and Orsus can start the engine on Windows and Linux."
---

# Allow the computer image download

English | [中文](guide.zh.md)

## Change

A reference `orsus/env-gui@sha256:…` that the engine lacks is no longer pulled from a registry, also not through a registry mirror. The Desktop app downloads the archive named in its `computer-image.json` from the release; a Host without that file cannot fetch the image. Without `socketPath` or `DOCKER_HOST`, Orsus still uses a running engine first, and can otherwise start rootless Podman on Linux or set up its own WSL2 distribution (`orsus-computer`) on Windows when you ask it to. New `environment-docker` keys: `computerImagePin`, `computerDirectory`, `imageDownloadAttempts`, `engineStartTimeoutMs`, `wslDistribution`, `wslSource`, `wslSetupTimeoutMs`.

## Migration

1. Allow downloads of the release assets from the network, or load the image on the engine yourself before use.
2. Without the Desktop app, load your own image, or set `computerImagePin` to a release pin file.
3. To keep your own engine only, set `socketPath` or `DOCKER_HOST`.
4. Verify in Settings that agent computers are ready, then open one.
