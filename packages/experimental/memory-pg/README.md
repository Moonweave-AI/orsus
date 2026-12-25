---
description: "Shared PostgreSQL storage for scoped Orsus Agent Memory, with bitemporal facts, row-level security, and deletion closure."
kind: "package-reference"
---

# `@moonweaveai/orsus-experimental-memory-pg`

English | [中文](README.zh.md)

## Summary

Optional Team/Enterprise PostgreSQL 17 + `pgvector` + ParadeDB BM25 (`pg_search`) authoritative storage, transactional concurrency control, Row-Level Security isolation, and recursive deletion closure (`D_closure`) for Orsus Agent Memory. Single-user Orsus desktop installations default to zero-Docker `@moonweaveai/orsus-experimental-memory-embedded`.

## Table of Contents

- [Capabilities](#capabilities)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="capabilities"></a>
## Capabilities

- **Cross-platform pure-JS `pg` driver**: zero native binaries, running on macOS, Linux, and Windows across `x64` and `arm64`.
- **Passage Retain completion**: migration `006` stores completed batch identities on the first passage. PostgreSQL locks the scope and checks its deletion epoch and the source tombstones before writing a passage or its completion identity. Migration `008` adds restricted lexical search overloads that filter passages by event time and recorded time before choosing ranked results.
- **Durable Retain recovery**. Migration `007` reserves a session sequence interval and stores fragment positions. Migration `009` persists its validated plan and records fact action receipts inside consolidation transactions. Scope deletion and tombstone replay clear affected plans and receipts.
- **Timeline visibility**. Scoped source lookups batch the live observation times and passage metadata used to certify timeline models at the recorded cutoff and requested event time.
- **Context Pack receipts.** Migration `010` saves reader-bound receipts, per-pack exposures, and the pack reference on reader feedback. The read transaction locks the authorized scopes and commits the receipt alongside the exposure rows. A lookup requires the original reader and read access to all scopes on the receipt. Migration `015` restricts runtime grants on the migration ledger and receipt tables to the privileges used by backup restore. Migration `016` records the versions rendered to the reader so feedback can update the exposed objects.
- **Complete Schema & Migrations (`src/migrations/`)**: The `memory` schema uses typed `memory_object_versions` foreign keys, bitemporal `btree_gist` exclusion constraints on `fact_versions` and `episode_spans`, space-isolated `embedding_spaces` / `embedding_records` (`vector(1024)` and `halfvec(2048)` cosine HNSW, plus generic sign-bit HNSW), ParadeDB BM25 (`pdb.icu`, `pdb.source_code`, `pdb.literal`), and optional OpenSearch BM25 adapter. A present-time graph can use exact subject lookup with the same cutoff on the valid and recorded time axes.
- **Least-Privilege Row-Level Security (Section 22.5)**: separate `memory_migrator` schema owner vs non-owner `NOBYPASSRLS` `memory_app` runtime role with `FORCE ROW LEVEL SECURITY` and transaction-local `set_config('app.tenant_id', ..., true)` / `set_config('app.scope_set', ..., true)`.
- **Canonical Lock Ordering & Protocols**:
  - `scope_state` (sorted) -> `jobs` (lease + fence + `clock_timestamp()`) -> sorted `pg_advisory_xact_lock` -> domain rows.
  - Source identity retries must match the stored namespace, session, and content hash. Conflicts return HTTP 409.
  - Concurrent `NEW` serialization on `k_slot` with `btree_gist` second line of defense.
  - Consolidation (`FOR SHARE`) vs Deletion (`FOR UPDATE`) epoch serialization.
  - Contiguous completed prefix `projection_offsets` (never `MAX(position)`).
  - Final Read Linearization Gate checks candidate revisions, source tombstones, and derived objects under the same scope locks. It records the retrieval and its eligible exposure rows in the transaction.
  - Feedback advisory lock, utility EMA ledger, and chronological review revision replay from checkpoint.
  - Recursive deletion closure `D_closure` with independent-source survivor revalidation and backup-restore tombstone replay. Both paths redact passage text and resolved time expressions, remove observation-log text and topic centroids, and clear their search fields, embeddings, and dependent model runs.


Relation edges can carry source spans in `evidence_ref.source_refs`. Observation or passage deletion removes edges that cite the deleted source, and repeat writes preserve the validity of the original edge. Deletion receipts report the number of edges removed. Backup restore applies the same source checks.

Facts with ungrouped required source fragments still depend on all those required fragments. New grouped assertions use `SourceOffsetRef.derivationGroups` with an ID and `memberCount` on each member. Live deletion and backup replay use the complete evidence groups for each revision. A group loses support when a member is revoked. A complete independent group can keep that revision eligible. Closure witnesses remain separate.

Dated fact changes preserve supported historical intervals and never extend an earlier end. A correction or undated retraction invalidates the old proposition for later recorded-time queries while earlier transaction revisions retain what was known at the time. Retrying a prepared Retain write returns its committed receipt in the same authorized scope and deletion epoch. The pipeline adapter resolves the exact committed revision, including one whose recorded interval has closed. An unavailable, tombstoned, or purged revision returns `SOURCE_REVOKED`.

Migration `017` records the exact observation evidence for a predecessor revision’s close or retraction in `closure_source_refs`. Assertion evidence stays separate. The migration also stores both session and latest-window unresolved counts on Retain checkpoints. Revoking a closure witness retires the exact derived revision and removes its search and embedding projections. Earlier revisions may remain visible at an earlier recorded cutoff when their own evidence stays live. Earlier rows without closure witnesses retain their existing data. Observation tombstone ledgers can carry exact revision fences so a restore from before the closure bounds the prior revision at the original recorded cutoff. Carry the latest ledger alongside the dump. For a dump predating migration `017`, restore applies the available fence before the normal forward schema upgrade.

Migration `018` backfills an exact witness lookup keyed by tenant, scope, observation ID, fact ID, and revision. Closure revocation uses B-tree equality with row-level security. Fact writes and retirement maintain the lookup in the same transaction. Existing witness records and external tombstone ledgers retain their format.

Migration `019` adds `retain_window_source_receipts` and a canonical claim-slot key for newly written facts. PostgreSQL checks a Retain fallback against same-scope supported assertions whose valid intervals overlap. When a legacy generated occurrence key cannot be established from retained source evidence, an ambiguous conflict defers the fallback. The result is saved with its scoped action key for exact replay. Checkpoint completion commits the receipt for its exact tenant, namespace, session, and sequence interval in the same transaction. Earlier completed windows have no receipt. Tombstone replay removes affected receipts.

Migration `020` indexes generic embedding spaces by sign bits and keeps the stored vectors for exact cosine scoring of eligible candidates. Native 1024- and 2048-dimensional spaces retain their native cosine indexes. Dense queries can return fewer than requested and do not trigger exhaustive fill. Scope, embedding-space, time, retention, and tombstone checks still apply. PostgreSQL can choose an exact plan for a small or selective query.

Set `PgConnectionConfig.denseSearch` for deployment effort. Defaults are `efSearch: 64`, `maxScanTuples: 20000`, `candidateMultiplier: 4`, `maxCandidates: 512`, and `maxTopK` equal to the smaller of 128 and `maxCandidates`. `maxScanTuples` limits HNSW scan effort approximately. The candidate cap bounds exact reranking.

Migration `021` backfills scoped trajectory precondition postings and adds recorded-time and passage-time indexes. Direct Layer 0 lexical trajectory search returns eligible matches under the requested limit. An empty query keeps the recent listing and precondition ranking. Deletion and tombstone replay remove affected postings.

Migration `022` repairs existing PostgreSQL observation search and embedding rows from the observation’s persisted receipt time. A date reported by the source remains the event time. The migration updates active scoped index entries without changing observations, vectors, or existing tombstones. Direct `search.upsertEmbedding` callers can write `recordedFrom` and `recordedTo` with the vector. Omitted bounds preserve their current values on update. An insert defaults to the database’s recording start and an open end. Pass `recordedTo: null` to write an open end explicitly.

Migration `023` indexes eligible live original observations as scoped Layer 0 source spans, using the persisted receipt and source event time. New original text and its lexical spans become searchable in the observation transaction. Attachment-only and withdrawn sources yield no searchable span. The direct storage option `sourceSpanMaxCodePoints` applies to new or untiled sources. Existing exact tilings keep their IDs. Existing passages, their IDs, and vectors remain available for explicit references and history.

Dense source work reads scoped, bounded pages of canonical passages and records the selected encoder and document format with the vector. Source-only search applies source liveness, tombstones, time bounds, session, and the selected encoder fingerprint before limiting vector candidates. Generic searches can still use older vectors. The write transaction checks the original source, span hash, authorization version, and deletion epoch.

Migration `024` adds nullable `reader_evidence` metadata to Context Pack receipts. The read transaction stores displayed source and rendered offsets, hashes, and supporting navigation IDs. It stores no copy of the rendered excerpt text. Earlier receipts can omit this metadata.

Migration `025` applies scope, valid-time bounds, recorded cutoff, and source withdrawal checks to exact lexical and vector fact revisions before candidate limits. Migration `026` adds a separate canonical digest for retries while storing new observation text and its citation digest exactly. Earlier observations retain their canonical text, digests, and offsets.

Migration `027` indexes pending, running, and retryable V8 Retain jobs by tenant, scope, session, and target sequence. The worker uses this index to check for an earlier active job in the same session. Existing rows and job receipts keep their meanings.

Migration `028` adds nullable `scene_projection` metadata for exact source cues. The current selection can change as new sources arrive. A historical cutoff before that selection uses eligible immutable scene members.

Migration `029` applies mental model navigation filters inside the authorized ParadeDB lexical search. Tenant and scope checks, the recorded-time cutoff, tombstones, and scene or model-kind filters apply before the result limit. Scene-only search includes eligible clean Scene Models.

Migration `030` replaces the canonical source-passage BM25 procedure with separate text, code, and combined ParadeDB queries. Tenant and scope grants, source liveness, tombstones, session, and both time bounds apply before the result limit. Passage identifiers and source coordinates remain available through the same API.

Migration `031` applies authoritative fact revision admission inside the scored ParadeDB search. Scope, valid-time intervals, recorded cutoffs, and withdrawal checks run before the candidate limit. The existing query also accepts other object types when the caller requests a mixed view.

Migration `032` gives trajectory and mental-model lexical searches a plan built from each call’s query and scope. The setting applies inside those functions so pooled calls keep using ParadeDB scoring.

Migration `033` makes Layer 0 lexical, dense, and neighbor reads prefer eligible explicitly published passages per observation, with canonical original passages as the fallback. Set `sourceAtomsOnly: true` to select original passages directly. Both sets retain their IDs for explicit lookup and remain covered by deletion and tombstone replay.

Migration `034` indexes grouped assertion dependencies by revision. Group membership stays in `source_refs`, and existing ungrouped rows keep their evidence semantics.

Migration `025` filters fact candidates against the authoritative revision before lexical or vector ranking. The valid-time point or overlap and the independent recorded cutoff determine the visible revision, including revisions known before a later correction. Scope and current source revocations also apply to historical searches.

Direct PostgreSQL callers can set `NewFactAction.onEquivalentExists: "create_distinct"` with a nonblank reserved `factId` and either `cardinality: "multiple"` or `epistemicStatus: "deferred"`. This inserts a separate fact in the action’s namespace even when an equivalent supported proposition overlaps in the same slot. The default still adds independent evidence to the existing fact, and `"reject"` still reports a conflict. Ordinary fact and history reads use the separate fact IDs.

New corroboration of an existing fact creates a revision with the same validity interval and the observed source spans available at that revision. If the write clock ties or precedes the predecessor’s recording time, the new recording instant is one millisecond after the predecessor. This keeps earlier cutoffs and the fact’s effective dates intact. Revision-specific evidence and projections preserve independently supported history when a later corroborating source is deleted.

Migration `014` scopes observation sequences, session and working state, and finalized episode span overlap by tenant, namespace, and session ID. It preserves existing sequence numbers and recovers missing scoped counters from stored observations.

Migration `011` records the observation IDs behind working-state fields. Ingest updates the projection under the session sequence lock. Reads check live sources within the requested namespace and session. Deletion removes revoked contributions, and backup replay clears working state for affected sessions.

`PgConnectionConfig.sslMode` accepts `disable`, `prefer`, `require` and `verify-full`. All enabled modes require verified TLS without falling back to plaintext. Omitting the option leaves TLS selection to the driver. `statementTimeoutMs` also bounds connection establishment.

`listVisibleFactPage` uses recording order by default. With `listing`, it filters authorized fact revisions by literal search text, metadata and scoped pin and pause controls before applying the page limit. The continuation key pairs the descending validity start with the ascending fact ID.

With `conflictCandidates`, the query selects disputes and competing values in single-valued slots. A new single-valued action with `NewFactAction.claimApplicability` joins the slot of a current fact about the same subject and predicate whose other qualifiers only record where the fact came from, and it becomes `disputed` when its value differs from the supported one, unless it is an authored hypothesis. A supported action equal to a current hypothesis of that slot raises the hypothesis instead of adding a row. Conflict candidates include differing hypotheses of a slot with no supported or disputed value. Updating a fact copies its explicit pin and pause settings in the same transaction. If the successor retains every source observation, it takes over the pause so resuming it also releases those sources. A filtered withdrawal rechecks the pin at commit.

Migration `036` indexes `supersedes_fact_id` on open recording intervals. The `lineageOf` selector follows predecessors and successors in the selected fact’s tenant and namespace.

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

- Graph queries and recall omit earlier pipeline edges with neither verifiable authorship nor source references. Their rows remain available for database maintenance.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

The PostgreSQL suites here and in `memory-pipeline` need a disposable server. `pnpm run memory-pg:test-server start` runs the compose `postgres` image in a container labelled `orsus.memory-pg.purpose=test` on an ephemeral loopback port and prints `MEMORY_PG_HOST`, `MEMORY_PG_PORT` and `MEMORY_PG_CONTAINER`; export them before `pnpm run test`, and remove the server with `pnpm run memory-pg:test-server stop <container>`. The suites have no default server: before connecting, `tests/helpers/pg-test-env.ts` checks that the named container carries the label and publishes port 5432 at the configured address, so they never write to a development database such as the compose server on port 5439. Initialization of each throwaway database holds a lock file inside the container because the init script rewrites cluster-wide role settings.

</details>
