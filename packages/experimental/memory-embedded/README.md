# `@moonweaveai/orsus-experimental-memory-embedded`

Default zero-Docker, zero-native-addon embedded storage backend for Orsus Agent Memory powered by Node's built-in `node:sqlite` (`DatabaseSync`) with WAL mode and `BEGIN IMMEDIATE` write serialization.

## Capabilities

- **Full `MemoryStoragePort` parity**: Implements observations (`IN-01` dedup + 409 conflict), `scope_state` (`deletion_epoch`, `read_barrier_until`, `acl_version`), `session_state`, `working_state`, non-overlapping finalized `episode_spans`, `episodes` + `episode_chunks`, bitemporal `fact_versions` (`DATA-01`, Ch. 14.5/24.3 3-step update, single-value slot conflict + `disputed` candidates), `procedure_versions` (trusted-verifier guard), `relation_edges` + bounded graph projections, `jobs` (lease/fence/reaper), `outbox`, contiguous prefix `projection_offsets`, `feedback_events` + `memory_utility` + FSRS `review_history` CAS replay, `retrieval_runs` + `memory_exposures` linearization gate, recursive `D_closure` deletion + independent-source survivor revalidation, and `VACUUM INTO` backup / tombstone-replay restore.
- **Zero external binaries**: Runs identically across macOS, Linux, and Windows (`x64` / `arm64`) with zero Docker, zero Python, and zero third-party native SQLite addons.
- **SQLite FTS5 BM25 + space-isolated vectors**: Real `-bm25(memory_fts, ...)` lexical retrieval over CJK bigrams and exact code identifiers, plus exact cosine similarity over Float32 BLOBs strictly partitioned by `embedding_space_id` (supporting Ch. 9.10 dual-index shadow reads, atomic switch, and rollback).
- **Backup-first legacy migration**: `migrateLegacyMemorySqlite(legacyPath, target, options)` backs up legacy Orsus `memory.sqlite` (v1–v8) to `<legacyPath>.bak.<ts>` before reading, migrates all active/pinned/verified/historical facts, episodes, procedures, graph edges, aliases, and watermarks idempotently, and strips opaque raw UUID strings.

## Usage

```ts
import {
  createEmbeddedMemoryStorage,
  migrateLegacyMemorySqlite,
} from '@moonweaveai/orsus-experimental-memory-embedded'

const storage = createEmbeddedMemoryStorage({ dbPath: '/path/to/orsus-memory.sqlite' })
await migrateLegacyMemorySqlite('/path/to/legacy/memory.sqlite', storage, { ignoreMissing: true })
```
