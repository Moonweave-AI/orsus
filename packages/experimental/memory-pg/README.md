# `@moonweaveai/orsus-experimental-memory-pg`

Optional Team/Enterprise PostgreSQL 17 + `pgvector` + ParadeDB BM25 (`pg_search`) authoritative storage, transactional concurrency control, Row-Level Security isolation, and recursive deletion closure (`D_closure`) for Orsus Agent Memory. Single-user Orsus desktop installations default to zero-Docker `@moonweaveai/orsus-experimental-memory-embedded`.

## Capabilities

- **Cross-platform pure-JS `pg` driver**: zero native binaries, running on macOS, Linux, and Windows across `x64` and `arm64`.
- **Complete Schema & Migrations (`src/migrations/`)**: 32 tables in schema `memory` with typed `memory_object_versions` foreign keys, bitemporal `btree_gist` exclusion constraints on `fact_versions` and `episode_spans`, space-isolated `embedding_spaces` / `embedding_records` (`vector(1024)` HNSW + `halfvec(2048)` HNSW + exact filtered fallback), ParadeDB BM25 (`pdb.icu`, `pdb.source_code`, `pdb.literal`), and optional OpenSearch BM25 adapter.
- **Least-Privilege Row-Level Security (Section 22.5)**: separate `memory_migrator` schema owner vs non-owner `NOBYPASSRLS` `memory_app` runtime role with `FORCE ROW LEVEL SECURITY` and transaction-local `set_config('app.tenant_id', ..., true)` / `set_config('app.scope_set', ..., true)`.
- **Canonical Lock Ordering & Protocols**:
  - `scope_state` (sorted) -> `jobs` (lease + fence + `clock_timestamp()`) -> sorted `pg_advisory_xact_lock` -> domain rows.
  - IN-01 source-identity idempotency and HTTP 409 conflict detection.
  - Concurrent `NEW` serialization on `k_slot` with `btree_gist` second line of defense.
  - Consolidation (`FOR SHARE`) vs Deletion (`FOR UPDATE`) epoch serialization.
  - Contiguous completed prefix `projection_offsets` (never `MAX(position)`).
  - Final Read Linearization Gate (`retrieval_runs` + `memory_exposures`).
  - Feedback advisory lock, utility EMA ledger, and chronological review revision replay from checkpoint.
  - Recursive deletion closure `D_closure` with independent-source survivor revalidation and backup-restore tombstone replay.
