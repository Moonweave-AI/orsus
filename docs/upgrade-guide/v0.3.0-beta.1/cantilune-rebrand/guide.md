---
kind: upgrade-guide
description: "Cantilune 0.3.0-beta.1 renames workspace packages to @moonweaveai/cantilune*, migrates entity and Desktop URI schemes from dsh:// and dsh-app:// to cantilune:// and cantilune-app://, and moves client localStorage keys from dsh.* to cantilune.*."
---

# Cantilune 0.3.0-beta.1 rebrand

English | [中文](guide.zh.md)

## Change

All `@moonweaveai/dsh*` workspace packages are renamed to `@moonweaveai/cantilune*` at version `0.3.0-beta.1`. Consumers importing package entry points or referencing plugins in `cordis.yml` by the old `@moonweaveai/dsh-*` names must update to `@moonweaveai/cantilune-*`.

Canonical entity and workspace references now emit `cantilune://<kind>/<id>` instead of `dsh://<kind>/<id>`, and inspector targets use `cantilune://host` and `cantilune://cordis`. Entity parsers, Markdown renderers, and workspace domain resolvers continue to accept legacy `dsh://` URIs on read so existing documents and sessions keep working.

Desktop application origins and file media URLs change from `dsh-app://` to `cantilune-app://` (including `cantilune-app://app/api/file`, `cantilune-app://bereal-widget`, and `cantilune-app://yangshipin-widget`). Client code or tests matching `window.location.origin` or `location.protocol` against `dsh-app:` must update to `cantilune-app:`.

The Web boot splash wordmark changes from `HARNESS` to `CANTILUNE`. Client `localStorage` preference keys move from `dsh.*` to `cantilune.*` (`cantilune.keybindings.v1`, `cantilune.conversation`, `cantilune.conversation.contentWidth`, `cantilune.schedule.recent-time-zones.v1`, `cantilune.sidebar-right.v1`, `cantilune.sidebar.places.v1`, and `cantilune.voice-input.microphone`). Existing `dsh.*` browser preferences continue to be read as a fallback until rewritten under `cantilune.*`.

## Migration

1. Update package dependencies, TypeScript imports, and `cordis.yml` plugin references from `@moonweaveai/dsh-*` to `@moonweaveai/cantilune-*`, then run `pnpm install` and rebuild your workspace.
2. Update any external integrations, prompts, or test fixtures that assert emitted `dsh://` entity URIs or `dsh-app://` Desktop origins to expect `cantilune://` and `cantilune-app://`. Leave historical documents containing `dsh://` references untouched if desired; they remain readable.
3. Update custom scripts or tests that read or seed browser `localStorage` directly to use the `cantilune.*` keys (`cantilune.keybindings.v1`, `cantilune.conversation`, `cantilune.conversation.contentWidth`, `cantilune.schedule.recent-time-zones.v1`, `cantilune.sidebar-right.v1`, `cantilune.sidebar.places.v1`, `cantilune.voice-input.microphone`).
4. Verify the upgrade by starting the Web or Desktop app, confirming the boot splash displays `CANTILUNE`, checking that existing shortcuts, sidebar layouts, and drafts load cleanly, and opening a document containing both `cantilune://` and legacy `dsh://` entity links.
