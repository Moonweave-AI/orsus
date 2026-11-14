---
kind: upgrade-guide
description: "memory-sqlite upgrades its database to schema 3 and decays unused facts after 60 days instead of 30."
---

# memory-sqlite schema 3 and 60-day decay

English | [中文](guide.zh.md)

## Change

`memory-sqlite` opens existing memory databases at schema 2 and migrates them to schema 3, which adds nullable `entity` and `predicate` columns to `facts`. A build that writes schema 3 cannot be downgraded: earlier builds refuse a file with a larger stored version.

The `decayAfterDays` default changes from 30 to 60. Deployments that leave it unset keep unused facts at full recall weight for 30 more days. Nightly consolidation also invalidates conflicting facts that share `entity` and `predicate`, and resident records may carry an optional `selfSummary`.

## Migration

1. Back up the memory database file before starting the new build.
2. Start the new build once; the migration runs on open and no manual step is required.
3. To keep the former decay timing, set `decayAfterDays: 30` in the `memory-sqlite` plugin `config` in `cordis.yml`.
4. Confirm with a consolidation pass that `decayed` counts match your expectation. See the [package README](../../../../packages/experimental/memory-sqlite/README.md).
