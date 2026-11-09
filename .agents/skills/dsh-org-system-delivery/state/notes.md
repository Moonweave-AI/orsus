# Lead notes

Facts carried between Lead sessions that are not part of the manifest.

## Takeover on 2026-11-08 20:3x PT

The previous Lead session stopped after its subagents hit a rate limit. Merges of clock-port-1, P1-B2 and P1-B6 into `org/integration` (after commit 96c738d1) were made without the previous Lead's verification, most likely by its builder subagents. They stay merged; each gets a `verify-*` work package in `extra` (independent review plus the package checks on `org/integration`; fixes on a `org/P1/verify-*` branch). An unreviewed U1-1 merge in progress was aborted; the backup patch is outside the repository.

## Baseline failures on org/integration (not caused by any work package)

- `gen-module-graph --check` is stale; regenerate on `org/integration` in the next merge.
- `rescope-vendor:check` crashes with ENOBUFS.
- `verify-doc-graphs` flags `docs/event-producer-consumer.md`.

## Follow-ups

- P1-B5: `supersedes` on `MemoryWrite` is not in the resident Agent Note; draft a Note amendment (pair and consistency record).
- P0-5: add `satisfies TriggerSource` to the P2-B1 test list.
- P1-B5, P1-B1 and P0-5 review fixes were merged without a second review pass; covered by the G1 gate review.
- verify-P1-B6: `remember` in the memory Service Definition (packages/experimental/memory/src/index.ts) does not document the provider's rejection of an unrelated `supersedes` (`MEMORY_SQLITE_SUPERSEDES_UNRELATED`); decide whether to lift it into shared `MemoryError` codes (follow-up in P1, owner: memory package).
- U1-3/U1-4: `hasViewRenderer` reads `space.view` slot entries at render time without subscribing; subscribe so a renderer registered after first render takes effect immediately.
- U1-1 PR description: state that an older binary cannot open the `space` domain once a new view kind is stored.
