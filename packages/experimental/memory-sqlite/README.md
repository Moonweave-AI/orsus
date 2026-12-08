---
description: "SQLite provider for ctx.memory, for hosts and maintainers configuring resident memory storage, recall, consolidation, and the optional vector index."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-memory-sqlite

English | [中文](README.zh.md)

## Summary

`memory-sqlite` provides `ctx.memory` from one SQLite file under the Harness home. It stores each resident's facts with a validity interval and a recording time, the entities they mention, and episode summaries; it recalls them with FTS5 text search, optional vector similarity, and recency; it compiles recall bundles of facts, episodes, and contradictions within a token budget; and it folds duplicates and decays unused facts in an idle-time maintenance pass, nightly unless a scheduler calls `maintain`. An invalidated fact stays in the file, so it leaves current recall and remains readable at any earlier instant.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Load the package as a plugin; it registers the `MemoryService` of [`dsh-experimental-memory`](../memory/README.md) as `ctx.memory`. One provider per context.

`ctx.memoryExtractionEvidence` checks one resident’s episode and extraction receipt in a single read. It compares the original input digest and all episode fields, including the ordered commitment candidates, against the supplied extraction. It reads no current facts and changes no records.

```yaml
- name: '@moonweaveai/orsus-experimental-memory-sqlite'
  config:
    consolidationCron: '0 3 * * *'
    untrustedRecallWeight: 0.3
```

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `dshHome` | `$ORSUS_HOME`, then `~/.dsh` | Harness home that a relative `path` resolves against |
| `path` | `memory/memory.sqlite` | Relative to the Harness home; an absolute path is used as given; `:memory:` keeps the data in the process |
| `journalMode` | `wal` | `wal`, `delete`, `truncate`, or `persist`; the last three suit filesystems without shared memory |
| `untrustedRecallWeight` | `0.3` | Factor in [0, 1] applied to the score of `untrusted` facts |
| `consolidationMode` | `nightly` | `nightly` runs the cron job; `external` starts no job, logs a warning at load, and leaves consolidation, decay, and notes snapshots to callers of `maintain` |
| `consolidationCron` | `0 3 * * *` | Five-field cron rule of the nightly pass over every resident |
| `consolidationTimeZone` | `UTC` | IANA zone that the rule is evaluated in |
| `charsPerToken` | `4` | Characters per estimated token when `compile` measures statements and summaries against its budget |
| `maxNotesChars` | `65536` | Longest notes snapshot in UTF-16 code units; longer text fails with `MEMORY_INVALID_REQUEST` |
| `candidateLimit` | `200` | Candidates each of the text and vector indexes contributes to one recall |
| `recencyHalfLifeDays` | `30` | Age at which the recency term of the recall blend halves |
| `aliasSimilarity` | `0.85` | Minimum normalized name similarity, with two distinct, alone-attributable statements required |
| `decayAfterDays` | `60` | A fact decays only when it was created and last recalled at least this long before the pass |
| `decayFactor` | `0.5` | Multiplier applied to the recall weight of a decaying fact |
| `decayIntervalHours` | `20` | A fact decays at most once in this many hours, so ranking does not depend on how often `maintain` runs |
| `decayFloor` | `0.1` | Lowest recall weight decay reaches |
| `embedding` | off | `{ model, dimensions }` enables the vector index; it also needs an embedder supplied by code |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-experimental-memory-sqlite) lists every field with its JSDoc. A value that cannot work fails when the plugin loads and opens nothing: an invalid cron rule or zone (`MEMORY_SQLITE_CONFIG`), `embedding` without an embedder (`MEMORY_SQLITE_EMBEDDER_MISSING`), or a file written by a newer schema (`MEMORY_SQLITE_SCHEMA_NEWER`).

The embedder and a replacement clock are constructor options, not configuration: a subclass passes `{ embedder, clock }` as the third constructor argument. `clock` takes a `MemoryClock` with one-shot timers. The shared [`Clock`](../../util/time/README.md) is also accepted.

### Facts and time

`listFacts` pages within the requested scopes, kinds, search text, and visibility filters. It orders pinned facts first, then descending valid time and ascending fact id. Pass the returned `next` as `after` with the same filters to continue strictly after that fact. A missing cursor or one outside the requested scopes fails with `MEMORY_FACT_NOT_FOUND`.

The provider samples its clock once for `hasCurrentFact` and reads the exact resident and fact id at that instant. Missing, foreign, and inactive facts all return false.

A fact holds from `valid_from` inclusive until `invalid_at` exclusive. `created_at` records when the row was written. `invalidate` sets `invalid_at`, `invalidated_by`, and `invalid_reason` and never deletes a row, so `recall` with an earlier `asOf` returns a fact that was invalidated later, and `recall` at or after `invalid_at` does not. An invalidation is set once: a later contradicting write never rewrites the actor, reason, or instant of a fact that already has an end, scheduled or recorded. `created_at` and `invalidation_recorded_at` give the knowledge cutoff: with `recordedBy` (default `asOf`), a fact created after the cutoff is hidden and an end recorded after it is ignored, so an as-of recall or compile reproduces what the file knew then. A `supersedes` target more trusted than the write fails with `MEMORY_FORBIDDEN`. A write with `supersedes` invalidates the named fact at the new `validFrom` in the same transaction; if that fails, no fact is stored. The named fact must share at least one entity with the new fact, compared case- and space-insensitively without aliases; otherwise the write fails with `MEMORY_SQLITE_SUPERSEDES_UNRELATED`, which names the fact in `fact`, and nothing changes. The shared [failure codes](../memory/README.md) apply, and each leaves the file unchanged.

A write with `entity` and `predicate` also applies the trust-ordered contradiction rule inside its transaction: current older facts of the same relationship that state something else end at the new `validFrom` when the new fact is at least as trusted, with the actor `system:supersession` and the reason `contradicted by <id>`. A newer, at-least-as-trusted fact that already exists ends a backdated write where it begins. A less trusted newer fact leaves both open.

### Recall

Candidates come from the FTS5 index over statements, from facts that mention a query entity, and, when the vector index is on, from the nearest vectors. Entities match exactly after trimming and lower-casing, and also through aliases set with `setEntityAliases`. Each candidate scores

`(entity match ? 1 : 0) + 0.6 * text + 0.3 * vector + 0.1 * recency`

multiplied by the fact's decay weight; `text` is the FTS5 rank divided by the best rank of the query, `vector` is the cosine similarity floored at 0, and `recency` halves every `recencyHalfLifeDays` of age at `asOf`. An exact entity match therefore ranks above every text-only match. The shared helpers then apply `untrustedRecallWeight`, the trust filter, the `asOf` visibility rule, and the ordering. Recall stamps the facts it returns as used, which postpones their decay.

`compile(query, { asOf?, tokenBudget })` ranks facts as above without stamping use, then ranks the resident's episode summaries recorded at or before `recordedBy` (default `asOf`) by FTS5 rank divided by the best rank, multiplied by `untrustedRecallWeight` for `untrusted` episodes. For each candidate fact with metadata it reads every current fact of the same normalized relationship, reports those with two or more distinct statements as contradictions, and packs facts, then episodes, into the budget with the shared `packBundle`. With `recordUse` it stamps only the facts that fit.

The text index uses the `trigram` tokenizer. Words of three or more characters match as substrings; text with CJK characters is searched by every three-character window; words shorter than three characters do not reach the text index.

### Consolidation

`consolidate(resident, window)` commits alias discovery, structured conflict invalidations, duplicate folding, and decay in one transaction. Similar entity names become aliases only when they meet `aliasSimilarity` and share at least two distinct current statements, each attributed to exactly one candidate entity; a statement mentioning both names never supplies identity evidence; existing aliases and original entity names remain. Facts with both `entity` and `predicate` metadata that the write-time rule could not relate, such as those whose entities became aliases later, conflict when their normalized subject and predicate match but their statements differ: the newer `validFrom` wins, then higher trust; equal-time equal-trust conflicts remain unresolved, and a winner never invalidates a more trusted fact, so both stay current and `compile` reports them. Future facts are excluded from conflict evidence. Extraction-provided `supersedes` still applies atomically at write time. Current duplicates with the same trust, normalized statement, and entity set fold when any member was created in the window; the earliest-valid fact survives. Unused facts decay after 60 days by default, at most once per `decayIntervalHours`, bounded by `decayFloor`.

Optional `consolidationSummary` enables a logged, tool-free maintenance turn with explicit `provider`, `model`, `maxOutputTokens` (default 512), `maxInputChars` (24000), and `maxFacts` (200). It reads current facts without marking them recalled, clears prior maintenance context, and persists a nonempty summary of at most 200 words for resident identity only after flushing the completed turn. Invalid, interrupted, or failed output retains the prior summary; the SQL pass remains committed. Resident maintenance and Session services must be available when the pass runs; jobs, Session persistence, and LLM services are required at load.

`maintain({ resident, at, notes? })` snapshots the notes when given, then consolidates from the resident's stored window end (the epoch before the first pass) to `at` and moves the window end; a failed pass leaves it, so the next pass retries the same window, and an `at` that does not follow it fails with `MEMORY_INVALID_REQUEST`. Passes for one resident run one after another, so the window end never moves backwards. A scheduler such as the heartbeat `maintain` agenda class owns when it runs. With `consolidationMode: external` the provider arms no job and logs a warning at load: until a caller invokes `maintain`, nothing consolidates, decays, or snapshots notes, and `latestNotes` returns nothing. The heartbeat does not call `maintain` yet.

`snapshotNotes` stores a notes file text with its instant and trust in `notes_snapshots` and adds no row when the latest snapshot has the same content and trust; `latestNotes` reads the snapshot current at an instant. `recordProcedure`, `recordProcedureOutcome`, and `listProcedures` keep per-resident procedures that link a name to a learned skill with success and failure counts.

At each `consolidationCron` occurrence in `nightly` mode, the provider registers one unowned cancellable `memory-consolidation` job per non-archived registered resident (or each resident with facts when no registry is composed) when `ctx.jobs` is available. Without jobs, the model-free pass runs directly for existing compositions; summary mode requires jobs. Failures are logged per resident and other residents continue. Disposal cancels and drains work before closing SQLite. Each pass is a `maintain` call that starts at the resident's stored window end.

### Vector index

With `embedding` configured, the provider stores a unit vector per fact in `fact_vectors`, keyed by fact and model route, and scores recall candidates by cosine similarity. It sends statements and non-empty recall text to the embedder, passing an `AbortSignal` that disposal aborts. The embedder's failure rejects the `remember` or `recall` that needed it and stores nothing; a vector with the wrong dimension, a non-finite entry, or zero length fails with `MEMORY_SQLITE_EMBEDDING_INVALID`. Vectors of another model route or dimension are ignored.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The package is the Service Provider role of the `ctx.memory` capability seam; [`dsh-experimental-memory`](../memory/README.md) holds the Service Definition and the pure ranking helpers that this provider composes ([capability seams](../../../docs/capability-seams.md)).

### Schema

All tables are `STRICT`.

| Table | Holds |
|---|---|
| `meta`, `schema_migrations` | The stored schema version and one row per applied step |
| `facts` | `id`, `resident`, `statement`, `valid_from`, `invalid_at`, `source_session`, `source_seq`, `trust`, `created_at`, `invalidated_by`, `invalid_reason`, nullable `entity` and `predicate` metadata, plus `recall_weight` and `last_used_at` for decay and, from schema version 4, `conflict_key`, the normalized relationship key, `invalidation_recorded_at`, when the end was recorded, and `last_decayed_at` (the migration fills the first two for existing rows; an earlier end is dated at the later of the fact's recording and its end) |
| `fact_entities` | One row per entity of a fact, in order, with the original text and the matching key |
| `entities` | One row per resident and entity key, with the alias list as JSON |
| `episodes` | Resident, Session range, summary, `created_at`, the commitments as JSON, and, from schema version 4, `trust` (the migration sets every existing row to `untrusted`, because earlier summaries included tool results) |
| `facts_fts`, `episodes_fts` | FTS5 `trigram` indexes over statements and episode summaries |
| `fact_vectors` | Unit float32 vectors by fact and model route; created only while `embedding` is configured |
| `notes_snapshots`, `procedures`, `maintenance_cursor` | Schema version 4: notes snapshots by resident and instant, procedures with success statistics, and each resident's maintenance window end |
| `extraction_receipts` | Schema version 2 adds one input digest and the committed fact ids per extraction id. The receipt, episode, facts, and supersessions commit together. Extraction supersession requires the same resident and a target whose recorded trust is no higher than the candidate’s. |

Times are epoch milliseconds. Rows in `facts` are never deleted and a statement is never rewritten; a CHECK constraint keeps `invalid_at` at or after `valid_from`.

### Versions and migrations

`MEMORY_SQLITE_SCHEMA_VERSION` is the version this build writes and only increases. Each release that changes a table appends one numbered step to `MIGRATIONS` and raises the constant by one; steps never change after release. Opening a file runs the missing steps, the version stamp, and the `schema_migrations` row in one `BEGIN IMMEDIATE` transaction, so a failed upgrade leaves the previous version. A file with a larger stored version is refused with `MEMORY_SQLITE_SCHEMA_NEWER`, and a file with foreign tables or without a version row with `MEMORY_SQLITE_SCHEMA_UNRECOGNIZED`; neither is modified. There is no downgrade path. The optional `fact_vectors` table is created idempotently when `embedding` is configured and is outside the numbered steps.

Missing directories are created `0o700` and a missing file `0o600`; an existing file keeps its mode.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `SqliteMemory`, `Config`, the embedder and clock options |
| [`src/store.ts`](src/store.ts) | SQL statements and transactions |
| [`src/search.ts`](src/search.ts) | Entity keys, FTS5 query text, vector encoding, the recall blend |
| [`src/schema.ts`](src/schema.ts) | Schema version, migrations, open sequence |
| [`src/schedule.ts`](src/schedule.ts) | Cron occurrence lookup and the cron-driven timer |
| [`src/errors.ts`](src/errors.ts) | `MemorySqliteError` and its codes |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Memory subsystem](../../../docs/subsystems/memory.md) — the types and semantics every provider shares.

[Resident agents and duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) — the Agent Note that owns the memory decisions.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package adds nothing to a conversation request; with summary mode enabled, bounded current facts enter a separate tool-free maintenance request whose output updates resident identity; the packages that recall or write memory for a resident own what the model sees. With `embedding` configured, fact statements and recall text go to the supplied embedder as embedding requests outside any conversation.

#### KV Cache effect

Summary mode changes the persisted `resident:identity` context after a successful turn. Recalled facts enter ordinary requests through their consumers.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No embedding service** — the harness has no embeddings API, so `embedding` in a `cordis.yml` row fails at load unless code supplies a `MemoryEmbedder` through the constructor; a composition file alone cannot enable the vector index.
- **Vector search is a scan** — recall compares the query with every current vector of the resident in the process, without an approximate index, and facts written before `embedding` was enabled have no vector and are not backfilled.
- **Episodes are read only through `compile`** — `ctx.memory` has no query that lists episodes or returns one by id.
- **Idle scheduling is not wired** — no heartbeat calls `maintain` yet, so `consolidationMode: external` consolidates nothing until the heartbeat scheduler calls it; the taint service reads `trustFloor` through its recall-tool list.
- **The notes file is read elsewhere** — `snapshotNotes` receives text; reading `/home/agent/NOTES.md` from the agent's environment belongs to the caller of `maintain`.
- **No retrieval benchmark yet** — the LongMemEval-S question-answering baseline needs paid model calls and waits for the model-spend caps; a retrieval-only recall@k baseline over the FTS5 index needs the dataset files and a runner in the benchmark suite.
- **Recording time before schema version 4 is estimated** — an invalidation made earlier has no stored recording time, so the migration dates it at the later of the fact's recording and its end; a knowledge-cutoff query before that instant can differ from what the file knew.
- **Short words miss the text index** — the `trigram` tokenizer needs three characters, so a two-character word finds facts only through an entity match, and any substring of a word matches.
- **One Host per file** — SQLite locking serializes writers, but a second process that holds the write lock makes a call fail immediately instead of waiting.
- **Contradiction rule ignores aliases at write time** — only consolidation relates entities through aliases.
- **Supersession ignores aliases** — a `supersedes` fact must share an entity name with the new fact; an alias set through `setEntityAliases` does not count as shared.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
