---
kind: upgrade-guide
description: "A custom Desktop development data path now uses a separate instance and gives any unspecified data directory a private default."
---

# Custom Desktop development data paths select a separate instance

English | [中文](guide.zh.md)

## Change

Previously, setting only `DSH_HOME` or `DSH_DESKTOP_USER_DATA_DIR` kept the other directory at the standard Desktop development path. The launcher now gives any unspecified directory a private default for the custom instance. On macOS the custom instance has its own application bundle, and the standard `Cantilune Dev.app` keeps the standard profile and URL handler.

## Migration

1. If your custom development launch relied on the previous implicit directory, set both `DSH_HOME` and `DSH_DESKTOP_USER_DATA_DIR` to the directories you intend to use. The standard paths are `apps/desktop/.desktop-build/development/home` and `apps/desktop/.desktop-build/development/electron-user-data` relative to the workspace.
2. Run `pnpm run start:desktop` and confirm the launcher prints the intended `DSH_HOME` and `userData` paths. To reopen the standard macOS profile from Finder, select `Cantilune Dev.app` under `.desktop-build/development`. Existing standard bundles can reopen with the matching prepared runtime in the same workspace.
