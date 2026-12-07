---
kind: upgrade-guide
description: "Orsus 0.3.0-beta.1 renames workspace packages to @moonweaveai/orsus*, migrates entity and Desktop URI schemes from orsus:// and dsh-app:// to orsus:// and orsus-app://, and moves client localStorage keys from dsh.* to orsus.*."
---

# Orsus 0.3.0-beta.1 rebrand

English | [中文](guide.zh.md)

## Change

All `@moonweaveai/dsh*` workspace packages are renamed to `@moonweaveai/orsus*` at version `0.3.0-beta.1`. Consumers importing package entry points or referencing plugins in `cordis.yml` by the old `@moonweaveai/dsh-*` names must update to `@moonweaveai/orsus-*`.

Canonical entity and workspace references now emit `orsus://<kind>/<id>` instead of `orsus://<kind>/<id>`, and inspector targets use `orsus://host` and `orsus://cordis`. Entity parsers, Markdown renderers, and workspace domain resolvers continue to accept legacy `orsus://` URIs on read so existing documents and sessions keep working.

Desktop application origins and file media URLs change from `dsh-app://` to `orsus-app://` (including `orsus-app://app/api/file`, `orsus-app://bereal-widget`, and `orsus-app://yangshipin-widget`). Client code or tests matching `window.location.origin` or `location.protocol` against `dsh-app:` must update to `orsus-app:`.

The Web boot splash wordmark changes from `HARNESS` to `ORSUS`. Client `localStorage` preference keys move from `dsh.*` to `orsus.*` (`orsus.keybindings.v1`, `orsus.conversation`, `orsus.conversation.contentWidth`, `orsus.schedule.recent-time-zones.v1`, `orsus.sidebar-right.v1`, `orsus.sidebar.places.v1`, and `orsus.voice-input.microphone`). Existing `dsh.*` browser preferences continue to be read as a fallback until rewritten under `orsus.*`.

## Migration

1. Update package dependencies, TypeScript imports, and `cordis.yml` plugin references from `@moonweaveai/dsh-*` to `@moonweaveai/orsus-*`, then run `pnpm install` and rebuild your workspace.
2. Update any external integrations, prompts, or test fixtures that assert emitted `orsus://` entity URIs or `dsh-app://` Desktop origins to expect `orsus://` and `orsus-app://`. Leave historical documents containing `orsus://` references untouched if desired; they remain readable.
3. Update custom scripts or tests that read or seed browser `localStorage` directly to use the `orsus.*` keys (`orsus.keybindings.v1`, `orsus.conversation`, `orsus.conversation.contentWidth`, `orsus.schedule.recent-time-zones.v1`, `orsus.sidebar-right.v1`, `orsus.sidebar.places.v1`, `orsus.voice-input.microphone`).
4. Verify the upgrade by starting the Web or Desktop app, confirming the boot splash displays `ORSUS`, checking that existing shortcuts, sidebar layouts, and drafts load cleanly, and opening a document containing both `orsus://` and legacy `orsus://` entity links.
