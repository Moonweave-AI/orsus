---
kind: upgrade-guide
description: "InMemoryStorageAdapter now uses SQLite indexing, storage validation, and unique ModelRun identities."
---

# Orsus Memory ephemeral storage

English | [中文](guide.zh.md)

## Change

`new InMemoryStorageAdapter()` now opens an isolated in-process SQLite database. Direct SDK calls receive the embedded provider’s storage errors. Lexical search ranks with SQLite FTS5. Dense retrieval ranks a bounded candidate set and may return fewer matches. A ModelRun is unique by tenant and run ID. Recording it again replaces its record in the audited run list.

## Migration

1. Keep the existing constructor and release the store with `close()` at the end of its lifetime. Use file-backed SQLite to test reopening or backups.
2. Update SDK error handlers to match the embedded provider’s error code and recheck any test that depends on a specific score or tie order. Use valid tenant-scoped source and graph records when seeding tests.
3. Use a new run ID for each distinct model invocation. Check that `listModelRuns(tenantId, limit)` returns the requested recent records in insertion order for only that tenant.
