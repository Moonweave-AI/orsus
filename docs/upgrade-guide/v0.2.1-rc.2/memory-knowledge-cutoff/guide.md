---
kind: upgrade-guide
description: "ctx.memory as-of recall and compile hide facts and episodes recorded after the as-of instant, memory-sqlite migrates to schema 4, and old episodes read as untrusted."
---

# Memory knowledge cutoff and schema 4

English | [中文](guide.zh.md)

## Change

`recall` and `compile` take an optional `recordedBy` knowledge cutoff that defaults to `asOf`. A fact or episode recorded after the cutoff is hidden even when its `validFrom` is earlier, and an invalidation recorded after it is ignored. Before, `asOf` selected valid time only, so a past `asOf` returned facts learned later. The `memory_recall` tool inherits the new default.

`memory-sqlite` migrates files to schema 4 on open and cannot be downgraded. The migration marks every existing episode `untrusted`, because earlier summaries included tool results; recalling one marks the turn untrusted and lowers `trustFloor`. A `supersedes` write that is less trusted than its target now fails with `MEMORY_FORBIDDEN`. A fact that already has an end keeps it when a backdated write contradicts it. A fact decays at most once per `decayIntervalHours` (default 20), where each pass used to decay it. `consolidationMode: external` logs a warning at load.

## Migration

1. Back up the memory database file, then start the new build once; the migration runs on open.
2. For valid-time reads, pass `recordedBy` with the current instant to `recall` or `compile` wherever you pass a past `asOf`.
3. Replace less trusted `supersedes` writes with a separate write and an explicit invalidation.
4. Run `maintain` from a scheduler when you set `consolidationMode: external`.
5. Confirm with a `compile` call that pre-upgrade episodes show `untrustedMarker: true`. See the [package README](../../../../packages/experimental/memory-sqlite/README.md).
