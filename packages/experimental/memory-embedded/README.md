---
description: "Local SQLite storage for scoped Orsus Agent Memory, with bitemporal facts, deletion closure, and backup restore."
kind: "package-reference"
---

# `@moonweaveai/orsus-experimental-memory-embedded`

English | [中文](README.zh.md)

## Summary

Default zero-Docker, zero-native-addon embedded storage backend for Orsus Agent Memory powered by Node's built-in `node:sqlite` (`DatabaseSync`) with WAL mode and `BEGIN IMMEDIATE` write serialization.

`isQualifiedNamespace` recognizes the six storage namespace prefixes. The first colon separates the prefix from its scope identifier. Further colons belong to the identifier. A prefix and a nonempty identifier are required.

This package declares shared storage records and request types, including `ObservationRecord`, `AtomicIngestCommitInput`, and `CommitRawPassagesInput`. The [memory pipeline](../memory-pipeline/README.md) re-exports these types for existing callers.

## Table of Contents

- [Capabilities](#capabilities)
- [Usage](#usage)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="capabilities"></a>
## Capabilities

- **Full `MemoryStoragePort` parity**: Implements observations (source identity retries must match namespace, session, and content hash), `scope_state` (`deletion_epoch`, `read_barrier_until`, `acl_version`), `session_state`, `working_state`, non-overlapping finalized `episode_spans`, `episodes` + `episode_chunks`, bitemporal `fact_versions` (`DATA-01`, Ch. 14.5/24.3 3-step update, single-value slot conflict + `disputed` candidates), `procedure_versions` (trusted-verifier guard), `relation_edges` + bounded graph projections, `jobs` (lease/fence/reaper), `outbox`, contiguous prefix `projection_offsets`, `feedback_events` + `memory_utility` + FSRS `review_history` CAS replay, `retrieval_runs` + `memory_exposures` linearization gate, recursive `D_closure` deletion + independent-source survivor revalidation, and `VACUUM INTO` backup / tombstone-replay restore. A present-time graph can seek exact subject identifiers through the subject index and apply the query cutoff to valid and recorded time.
- **Passage Retain completion**: the first passage payload stores completed batch identities. SQLite checks the scope deletion epoch and source tombstones in the same write transaction.
- **Durable Retain recovery**. Storage schema versions 5 and 6 persist session checkpoints and validated plans. A fact action receipt is written in the same SQLite transaction as the fact. Deletion and tombstone replay clear affected plans and receipts.
- **Timeline visibility**. Verification uses the receipt and event time of every live source observation and the creation time of its source passages. The model and its sources must fit the recorded cutoff.
- Live deletion and restore with the external tombstone ledger redact derived passage text and resolved time expressions, remove observation-log text and topic centroids, and delete their lexical entries, embeddings, and model runs whose source IDs refer to the deleted records.
- **Zero external binaries**: Runs identically across macOS, Linux, and Windows (`x64` / `arm64`) with zero Docker, zero Python, and zero third-party native SQLite addons.
- **Storage thread**. `WorkerEmbeddedStorage` offers the asynchronous storage operations with the SQLite handle on a worker thread, so no statement runs on the caller's thread. One call runs at a time, in order. `queueLimit` bounds the waiting calls and `callTimeoutMs` each call; schema upgrades, backups, index rebuilds and restore preparation have no time limit. A call past its limit, or one running when the thread dies, fails with `STORAGE_UNAVAILABLE` and may or may not have been saved; waiting calls go to a new thread. After three failures in a minute, calls are refused until the minute has passed. `close()` finishes the calls already made. The built package loads `lib/worker.cjs`.
- **SQLite FTS5 BM25 + space-isolated vectors**: Real `-bm25(memory_fts, ...)` lexical retrieval over CJK bigrams and exact code identifiers, plus space-isolated angular candidate lookup over persisted vectors. Exact cosine ranks the bounded candidate set. Fact-only searches use the revision visible at the recorded cutoff, including revisions known before a later correction.
- **Legacy migration**. `migrateLegacyMemorySqlite(legacyPath, target, options)` backs up Orsus `memory.sqlite` (v1–v8) to `<legacyPath>.bak.<ts>` before import. Facts retain their scope IDs, trust, kind, tags, source location, pin, pause and archive state. Citations refer to the sanitized imported statement. Forgetting the fact also removes that copy.
- The import includes episodes, procedures, graph edges, aliases, ingestion watermarks and entity summaries with an unambiguous scope. An earlier receipt allows one repair of matching imports. The repair prefers the original backup, preserves later fact revisions and respects deletions. Subsequent starts reuse the receipt.

Observation ingest reduces the current session working state inside the write transaction using the committed sequence. Reads resolve recent observations from live rows. Deletion removes source-backed goals, questions, constraints and actions, and clears outcomes whose result source was withdrawn.

Finalizing a read checks that each proposed retrieved version still exists in its authorized namespace, remains active, and cites no revoked source. Retained historical versions can be presented while they meet those checks. If retrieval supplies a Mental Model revision, the stored revision must match before the model can be presented.

Graph edges retain their source spans. Deletion and backup replay remove edges that cite a deleted observation or passage, even when both endpoints remain live. Repeating an edge write preserves the validity of the original edge.

Schema `9` adds `fact_closure_fences` and records both the session and latest-window unresolved counts on Retain checkpoints. A revised predecessor records its closure witnesses separately from assertion evidence. Deleting a cited observation or passage withdraws the exact closure revision. Tombstone replay also bounds the prior revision at the original recorded cutoff when restoring a backup taken before the closure.

Schema `10` adds `retain_window_source_receipts` and canonical claim-slot keys for new writes. A separately sourced Retain fallback must pass the scoped overlap check in the same write transaction. An ambiguous legacy occurrence key can defer the fallback, and a retry reuses that deferred result. SQLite commits each scoped receipt with checkpoint completion in the same transaction. Earlier completed windows have no receipt. Tombstone replay removes affected receipts.

Schema `11` builds the angular index from existing fact, episode, and procedure embeddings, together with raw-passage, MemCell, and Mental Model embeddings. It retains the original vectors and their revision IDs. Inserts, updates, and deletions maintain the index. Restores open through the normal schema upgrade and replay tombstones.

Set `angularSearch.probesPerSide` to bound each direction of an index seek. Its default is 32 and accepted range is 1–128. Set `angularSearch.candidateLimit` to bound the set scored by exact cosine. Its default is 256 and accepted range is 1–4096. The lookup is approximate and can return fewer than requested after scope, time, and source checks. Explicit fact IDs use bounded index seeks.

Schema `12` backfills scoped trajectory lexical and precondition indexes. Direct Layer 0 trajectory search checks the recorded cutoff before ranking. A lexical query can return fewer matches than requested. An empty query lists recent eligible trajectories and ranks precondition matches. Deletion and tombstone replay remove affected entries.

Schema `13` indexes eligible live original observations as scoped Layer 0 source spans using their stored receipt and event time. New original text and its lexical spans commit together. Attachment-only and withdrawn sources yield no searchable span. The direct storage option `sourceSpanMaxCodePoints` applies to new or untiled sources. Existing exact tilings keep their IDs. Existing passage identities and vectors remain available for explicit references and history.

Layer 0 lexical, dense, and neighbor reads prefer the live explicitly published passages for each observation within the requested time view. When none qualify, reads use the canonical original passages. Set `source_atoms_only: true` to select original passages directly. Both sets retain their IDs for explicit passage lookup and scoped deletion.

Schema `14` stores new observation text exactly as accepted and keeps its literal digest for citations. A separate canonical digest governs source-event retries. A matching retry returns the original row and its coordinates. Earlier observations retain their canonical text, digests, and offsets.

Schema `15` indexes earlier active V8 Retain jobs by tenant, scope, session, and target sequence. Existing job rows and receipts keep their meanings.

Schema `16` adds exact tenant and namespace terms to the original passage FTS index. Scoped lexical search matches those terms alongside the original text. Scope terms carry zero ranking weight. Common terms can still require ranking many matches within the authorized scope.

Canonical source vectors with a source-encoder fingerprint use a separate partial angular index so older Layer 0 vectors cannot consume their probe budget. Each directional source probe applies source liveness, tombstones, time bounds, session, and selected encoder before its candidate limit. The existing vectors and signatures remain available for historical and explicit passage queries.

Schema `17` adds an index on original-source links from observations to facts. Existing references stay in their saved format. Earlier embedded binaries refuse to open the upgraded database.

Schema `23` gives unfinished Retain jobs, and those that ended with an expired lease or a failed projection, one new set of attempts. Opening the database also refreshes SQLite's table statistics from a bounded sample; a database that cannot be measured opens without them. Queries that visit one source or fact at a time fix their join order and index, so their cost follows the rows they name, with or without statistics.

Ungrouped facts that cite required source fragments still depend on every required fragment. Grouped assertions use `SourceRef.derivation_groups` on their exact source spans. Each complete group can support the revision on its own. Revoking a span withdraws the groups that need it. A surviving complete group keeps the eligible revision readable. Tombstone replay applies the same logic to the revision’s assertion evidence and retains separate closure checks.

Dated fact changes preserve supported historical intervals and never extend an earlier end. A correction or undated retraction invalidates the old proposition for later recorded-time queries while earlier transaction revisions retain what was known at the time. SQLite stores fact revision references with the prepared Retain action so a retry uses the committed result within its authorized scope and deletion epoch.

Health checks cover all seven FTS5 indexes, including v9 episodes and syntheses. `rebuildSearchIndexes()` rebuilds and checks all seven in one transaction. A missing table or failed consistency check rolls back the repair.

`listFacts` uses recording order by default. With `listing`, it filters authorized fact revisions by literal search text, metadata and scoped pin and pause controls before applying the page limit. Schema 19 indexes each tenant’s facts by descending validity start and ascending fact ID so a page can resume in that order across authorized scopes.

With `conflict_candidates`, the query selects disputes and competing values in single-valued slots. A new single-valued action with `applicability_qualifiers` joins the slot of a current fact about the same subject and predicate whose other qualifiers only record where the fact came from, and it becomes `disputed` when its value differs from the supported one, unless it is an authored hypothesis. A supported action equal to a current hypothesis of that slot raises the hypothesis instead of adding a row. Conflict candidates include differing hypotheses of a slot with no supported or disputed value. Updating a fact copies its explicit pin and pause settings in the same transaction. If the successor retains every source observation, it takes over the pause so resuming it also releases those sources. A filtered withdrawal rechecks the pin at commit.

Schema 20 indexes lowercased statements, subjects, predicates and entity names in validity order. Literal search reads matching revisions under the same time, permission and withdrawal checks as other pages.

Schema 19 also indexes `supersedes_fact_id` on open recording intervals. The `lineage_of` selector follows predecessors and successors in the selected fact’s tenant and namespace.

<a id="usage"></a>
## Usage

```ts
import {
  createEmbeddedMemoryStorage,
  migrateLegacyMemorySqlite,
} from '@moonweaveai/orsus-experimental-memory-embedded'

const storage = createEmbeddedMemoryStorage({ dbPath: '/path/to/orsus-memory.sqlite' })
await migrateLegacyMemorySqlite('/path/to/legacy/memory.sqlite', storage, { ignoreMissing: true })
```

<a id="model-experience"></a>
## Model Experience

### Stored memory evidence

#### What the model sees

The memory pipeline can read authorized observations, facts and passages through `MemoryStoragePort` and use them as evidence. The storage package issues no model requests and supplies no prompt text.

#### Token effect

The storage package adds no tokens directly. Its caller selects, formats, and budgets evidence.

#### KV Cache effect

The backend has no model request cache. Updates and tombstones can change the evidence available to the caller, which assembles the model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- SQLite serializes writes to each database file. Deployments that need a shared team backend can use [PostgreSQL storage](../memory-pg/README.md).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
