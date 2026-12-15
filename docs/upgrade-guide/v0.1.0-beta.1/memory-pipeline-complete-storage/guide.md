---
kind: upgrade-guide
description: "Custom Orsus Memory pipeline storage must implement all engine storage operations."
---

# Complete storage for Orsus Memory pipelines

English | [中文](guide.zh.md)

## Change

The `MemoryPipeline` constructor and Cordis `storageFactory` now require `CompleteMemoryStoragePort`. The engine uses its required passage, MemCell, trajectory, graph, and Mental Model operations when their features are enabled. Built-in SQLite and PostgreSQL adapters already implement this type. Code that calls storage directly can still use the narrower storage interfaces.

## Migration

1. For a custom adapter, implement `CompleteMemoryStoragePort` from `@moonweaveai/orsus-experimental-memory-pipeline`. Implement the required operations described by the port, including atomic MemCell commits and conditional Mental Model writes.
2. Typecheck your integration, then ingest and flush a test session. Confirm that recall returns its stored evidence.
