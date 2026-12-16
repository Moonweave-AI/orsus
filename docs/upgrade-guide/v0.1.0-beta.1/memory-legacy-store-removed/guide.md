---
kind: upgrade-guide
description: "The shipped Desktop runtime package set removes @moonweaveai/orsus-experimental-memory-sqlite in favor of @moonweaveai/orsus-experimental-memory-pipeline."
---

# Desktop runtime removes legacy `memory-sqlite`

English | [中文](guide.zh.md)

## Change

The shipped Desktop runtime package set no longer includes `@moonweaveai/orsus-experimental-memory-sqlite`. Desktop packaging and runtime validation reject descriptors, lockfiles, and materialized runtimes that contain `@moonweaveai/orsus-experimental-memory-sqlite`.

Desktop profiles run `@moonweaveai/orsus-experimental-memory-pipeline` (`pipeline.v9`) with `@moonweaveai/orsus-experimental-memory-embedded` in embedded mode by default (`<ORSUS_HOME>/memory/agent-memory.sqlite`). Existing legacy `memory.sqlite` databases on disk are still migrated automatically on first start by `migrateLegacyMemorySqlite` in `@moonweaveai/orsus-experimental-memory-embedded`, which reads the legacy file directly with `node:sqlite`, writes a `.bak.*` backup first, and does not load `@moonweaveai/orsus-experimental-memory-sqlite`.

Desktop users with custom `cordis.patch.yml` overlays or local plugins that explicitly reference `@moonweaveai/orsus-experimental-memory-sqlite` are affected, because the Desktop runtime no longer supplies that package.

## Migration

1. Remove any plugin row or dependency referencing `@moonweaveai/orsus-experimental-memory-sqlite` from custom Desktop `cordis.yml` files, `cordis.patch.yml` overlays, and profile manifests.
2. Use `@moonweaveai/orsus-experimental-memory-pipeline` with `storageMode: embedded`, `path` set to `<ORSUS_HOME>/memory/agent-memory.sqlite`, and `legacySqlitePath` set to your existing `memory.sqlite` file (default Desktop bundles already configure this row).
3. Start Orsus once to run the backup-first migration on any pre-existing `memory.sqlite` store, then confirm that a `.bak.*` backup exists beside the legacy database and that your previous memories appear in Memory or `ctx.memory.listFacts()`.
4. When verifying Desktop builds or custom packaged directories, run `node apps/desktop/scripts/memory-release-smoke.mjs --check-closure-only` (and pass `--desktop-dir <dir>` when inspecting a prepared Desktop directory) and confirm the JSON output reports `"legacySqliteExcluded":true`.
