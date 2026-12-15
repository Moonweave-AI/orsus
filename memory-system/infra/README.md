# Orsus Agent Memory PostgreSQL + pgvector + ParadeDB BM25 Infrastructure

English | [中文](README.zh.md)

This directory provides the optional Team/Enterprise PostgreSQL 17 + `pgvector` + ParadeDB `pg_search` (BM25) + `btree_gist` infrastructure and optional OpenSearch BM25 adapter profile for `@moonweaveai/orsus-experimental-memory-pg`. Single-user Orsus desktop installations default to zero-Docker `@moonweaveai/orsus-experimental-memory-embedded` (`node:sqlite` + FTS5 BM25) and do not require Docker.

## Services

- **PostgreSQL + pgvector + ParadeDB BM25 (`postgres`)**:
  - Image: `paradedb/paradedb:0.28.0-pg17` (multi-arch `linux/amd64` + `linux/arm64`)
  - Host port: `${MEMORY_PG_PORT:-5439}` -> container `5432`
  - Extensions enabled on bootstrap: `vector`, `pg_search`, `btree_gist`
  - Roles configured per Specification Section 22.5:
    - `memory_migrator`: schema & table owner (`NOSUPERUSER`, `NOBYPASSRLS`) used exclusively for DDL migrations.
    - `memory_app`: application runtime role (`NOSUPERUSER`, `NOBYPASSRLS`, non-owner) governed by `FORCE ROW LEVEL SECURITY` on every tenant-scoped table. Connection-pool transactions must issue `SET LOCAL app.tenant_id` (and optionally `SET LOCAL app.scope_set`) so pooled connections never leak across tenants.
    - `memory_readonly`: read-only audit/reporting role (`NOBYPASSRLS`).
- **OpenSearch (`opensearch`, optional profile)**:
  - Enabled with `docker compose --profile opensearch up -d`
  - Host port: `${MEMORY_OPENSEARCH_PORT:-9209}` -> container `9200`

## Quick Start

```sh
docker compose up -d postgres
```

## Backup and Tombstone-Safe Restore

Backups export both a `pg_dump --format=custom` archive and an external durable tombstone JSONL ledger:

```sh
./backup.sh ./backups
```

Restoring a snapshot replays the latest external tombstone ledger, raises scope read barriers during replay, applies recursive deletion closure `D_closure`, resets projection offsets, and reindexes ParadeDB BM25 + pgvector indexes before lifting barriers:

```sh
./restore_with_tombstones.sh ./backups/agent_memory_<ts>.dump ./backups/tombstones_<latest>.jsonl agent_memory_restored
```

Restore recreates application and audit privileges. The runtime role can read the migration ledger, insert Context Pack receipts, and insert or delete Retain action receipts. Receipt updates require the schema owner.

## Targeted mutation checks

Run from the repository root with workspace dependencies and Docker available. The runner mutates scratch source files, uses a disposable PostgreSQL 17 container and file-backed SQLite, and requires a new report path for each run.

```sh
python3 -B memory-system/eval/runner/storage_mutation_check.py --report /tmp/orsus-storage-mutations-2026-12-11.json
```
