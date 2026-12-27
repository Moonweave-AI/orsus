---
kind: upgrade-guide
description: "wslSetupTimeoutMs now limits time without progress instead of the whole WSL setup, and a failed step names a problem code."
---

# Check the WSL setup time limit

English | [中文](guide.zh.md)

## Change

Before, `wslSetupTimeoutMs` (default 1800000) limited one whole managed-engine setup on Windows, downloads included. Now it is the longest time a setup step may make no progress; a download that keeps printing has no limit. The `setup` entry of the runtime readiness adds `detail` and `problem`: `wsl-missing`, `wsl-declined`, `wsl-install`, `virtualization`, `distribution-create`, `distribution-broken`, `proxy-unreachable`, `engine-install`, `engine-start`, `image-download` or `setup-stalled`.

## Migration

1. If you set `wslSetupTimeoutMs` in the `config` of `@moonweaveai/orsus-experimental-environment-docker` to cap the whole setup, revisit the value: it now bounds only silence.
2. Programs that read `setup`: show `problem` and `detail` when `failed` is true.
3. Verify with Set up under Settings › Computer use on Windows.
