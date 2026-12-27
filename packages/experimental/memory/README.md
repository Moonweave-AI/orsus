---
description: "The ctx.memory Service Definition for resident memory: valid-time facts, trust levels, and as-of recall, for developers writing memory providers and consumers."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-memory

English | [中文](README.zh.md)

## Summary

`ctx.memory` stores what a resident knows as facts with a validity interval, a source Session event, and a trust level. Recall evaluates facts at any instant, so an invalidated fact disappears from current recall yet stays readable for the past, and `compile` turns a query into one bundle of facts, episode summaries, and contradictions within a token budget. Providers can attach their rendered, budgeted context for prompt assembly. This package defines the abstract service, the shared value types, and the pure functions that every provider applies; it stores nothing itself.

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

Consumers read `ctx.memory`; a provider package extends `MemoryService` and is loaded as a plugin, one provider per context. The package declares no configuration: weights, schedules, and storage paths belong to the provider.

The Desktop organization profile loads `memory-pipeline` to register both `ctx.memory` and `ctx.memoryEngine`. This package defines their interfaces and registers no provider.

| Method | Purpose |
|---|---|
| `recall(query)` | Facts relevant to `text` and `entities`, as they held at `asOf`; `modelSteps: false` keeps the search free of language model calls |
| `compile(query, { asOf?, recordedBy?, tokenBudget })` | A `MemoryBundle`: `facts`, `episodes`, `contradictions`, and the `trustFloor` of what fits the budget |
| `remember(write)` | Store one fact; returns its `FactId` |
| `invalidate(id, at, reason, actor)` | Withdraw a fact from `at` onward without deleting it |
| `confirmFact(resident, fact, at, scopes?)` | Replace a current fact with a `verified` copy after human confirmation. An invalid `at` or a scheduled end raises `MEMORY_INVALID_REQUEST`. |
| `consolidate(resident, window)` | Merge duplicates, invalidate contradicted facts, decay unused facts, refresh the self-summary |
| `listCurrent(resident, page)` | Facts that hold now, newest first, in pages |
| `listFacts(query)` | Browse readable scopes with search, metadata, pin, pause and time filters applied before pagination |
| `hasCurrentFact(resident, fact)` | Whether the exact fact belongs to the resident and holds at the provider’s current time |
| `recordEpisode(episode)` | Store the summary of a Session event range |
| `recordProcedure(write)`, `recordProcedureOutcome(resident, procedure, outcome, at)`, `listProcedures(resident, query)` | Link a name to a learned skill and count its successes and failures |
| `snapshotNotes(notes)`, `latestNotes(resident, asOf)` | Store the agent's notes file text and read the snapshot current at an instant |
| `maintain(request)` | One idle-time pass: snapshot the notes, then consolidate since the previous pass |
| `commitExtraction(extraction)` | Store one episode and its facts atomically by extraction id. Use only when `supportsExtraction` is true. |

The memory pipeline includes dated, attributed `sourceEvidence` in unrestricted `compile` results. Every excerpt carries its reader-visible reference and exact source and rendered-context offsets. `readerReceipt` identifies that context and its presented memory versions. `recall` continues to return facts. A `compile` request restricted by record kind or minimum trust returns eligible fact projections.

`ctx.memoryEngine.listProceduralSkills` returns native procedures and procedures learned from computer use. `reviewProceduralSkill` applies decisions in the authorized scope. Only procedures marked `backedByCuaFact: true` support the `delete` decision, which returns a `deletionReceipt`.

Host consumers can use `ctx.memoryExtractionEvidence.verifyCommittedExtraction(expected)` when a provider supplies it. Reconstruct the original extraction from its retained job and maintenance Session before verifying it. Missing, foreign, and unreceipted episodes return false. A same-resident episode and receipt that disagree with the reconstructed input raise `MEMORY_EXTRACTION_INCONSISTENT`. The caller owns any approval required to act on the evidence.

### Facts and time

Pass the authorized scope in `updateFact` and the authorized scopes to `confirmFact`, `correctFact`, `setFactPinned`, `pauseFact`, `restoreFact`, `resolveContradiction` and `batchMutateFacts`. An empty scope list permits no changes. Edits preserve omitted tags and metadata. Human confirmation reuses the original evidence. Use the returned fact ID for subsequent changes.

The pipeline applies `forgetByFilter` to unpinned facts matching every supplied criterion. Supply an entity, source Session, client ID or exclusive `before` date. Each scope on a page commits separately. If a selected fact becomes pinned before commit, its batch fails and earlier batches remain archived. Use `restoreFact` while the evidence remains available.

`getFactHistory(resident, factId, scopes?)` restricts every version to the resident by default. Pass authorized scopes to read shared project, Space and global history across contributors. Keep private agent and Session reads restricted to their owners. An empty scope list or an unreadable root yields empty history. The pipeline returns the readable chain from newest descendant to oldest predecessor, with cited observations in `sourceObservations`. `firstRecordedFrom` dates the first record of each version; `recordedFrom` dates its latest revision, such as the one that ended it. A missing or withdrawn link ends traversal. Providers may bound chain depth and event count.

Use `ctx.memoryEngine.getBitemporalHistory` for the authorized versions of an exact fact ID. Omit both dates for the full retained history. A supplied `recordedAt` selects the recorded interval, and `validAt` independently selects the validity interval. Both intervals include their start and exclude their end. When only `validAt` is supplied, the recorded cutoff is the invocation time. A timed read can return empty after a source is withdrawn. Pass either `scope` or `scopes` to restrict the read. Callers such as Studio supply the readable scope list obtained from the authenticated request. An empty list yields no results.

`ctx.memoryEngine.listDeletionReceipts` returns the recorded deletions of the readable scopes, newest first, as fact ids and counts; a receipt holds no deleted text and no actor.

For a timed read, set `includeLineage` to follow linked edits in the same authorized scope. A withdrawn link ends traversal. The default read stays on the requested identifier.

The pipeline orders `listFacts` and `queryFactsAsOf` by descending validity start and ascending fact ID. `queryFactsAsOf` accepts exact `subjectId` and `predicate` selectors. In both listings the recording cutoff defaults to the invocation time. To see only what was known on a past date, supply that date on both axes.

A fact holds from `validFrom` inclusive until `invalidAt` exclusive. `validFrom` is when the statement became true, not when it was written. With `recordUse: false`, a provider changes no stored state for the call; the default records that the returned facts were used. `recall` evaluates at `asOf` (default: now) and never returns a fact with `validFrom > asOf` or `invalidAt <= asOf`, so `recall` with a past `asOf` returns facts that have since been invalidated. `recordedBy` is the knowledge cutoff and defaults to `asOf`: a fact the provider recorded after it is hidden even when its `validFrom` is earlier, and an invalidation recorded after it is ignored, so an as-of query never sees later knowledge and a backtest at `asOf` cannot look ahead. Pass a later `recordedBy` to ask what held at `asOf` according to what is known by then. Results are ordered by descending `score`; ties rank the later `validFrom` first, then the smaller `FactId`.

`invalidate` sets `invalidAt` and keeps the row. `at` may be in the past or the future and must not precede the fact's `validFrom`. A fact is invalidated once; the first invalidation is kept. A write that carries `supersedes` invalidates the named fact at the new fact's `validFrom` in the same step, with the system actor `supersession`, and only when the new fact is at least as trusted as the named one; a less trusted write fails with `MEMORY_FORBIDDEN` and stores nothing.

Every fact names its source: the Session and the event sequence number it was derived from.

Supply both `entity` and `predicate` to declare a single-valued relationship. The pipeline records competing values in the same slot as disputed candidates for review, and replaces a value without review only when the person states the change themself in a conversation. Independent statements about an entity can coexist. When `compile` reports a conflict, it prefers the most trusted fact, then the latest. The pipeline provider names no preferred fact while a person has not decided the conflict, and marks both statements as open in the recalled text; `EngineConflictItem` carries both statements with their recording times and citations, and `resolveConflict` accepts `keep_fact` or `keep_both`.

### Trust levels

`leastTrusted(levels)` returns the lowest trust level among the supplied sources.

| Level | Meaning |
|---|---|
| `verified` | Confirmed by a human or read from a system of record |
| `internal` | Derived from content the harness produced or an owner supplied |
| `untrusted` | Derived from content the harness did not author or verify, such as fetched pages and inbound messages |

`recall` multiplies the score of an `untrusted` fact by the provider's configured weight and sets `untrustedMarker`, so consumers can show or forward the marker. `minTrust` removes less trusted facts; the default admits every level. An `untrusted` fact cannot alone justify an action above autonomy level L1; the consumer that decides on an action enforces that, using the marker.

### Actors and failures

`invalidate` records a `MemoryActor`: a `human` principal (the "mark wrong" action), an `agent` resident, or a `system` job (`consolidation`, `supersession`). An agent actor may invalidate only its own resident's facts.

Failures are `MemoryError` values with a stable `code`; every code leaves stored facts unchanged.

| Code | Raised when |
|---|---|
| `MEMORY_INVALID_REQUEST` | An input is out of range or the provider does not support the requested operation |
| `MEMORY_INVALID_INTERVAL` | `at` precedes the fact's `validFrom` |
| `MEMORY_FACT_NOT_FOUND` | A fact id, including `supersedes` or `after`, is unknown |
| `MEMORY_FACT_ALREADY_INVALID` | The fact already has an `invalidAt` |
| `MEMORY_FORBIDDEN` | The actor may not change the fact |
| `MEMORY_PROCEDURE_NOT_FOUND` | A procedure id is unknown or belongs to another resident |

### Writing a provider

Extend `MemoryService`, implement the required methods and override `hasCurrentFact` to support exact current-fact lookup. The inherited method rejects with `MEMORY_INVALID_REQUEST`. Compose the helpers so every provider ranks and filters identically:

- `resolveRecallQuery(query, now)` applies the defaults (`asOf`, `entities`, `minTrust`) and rejects a non-positive `limit` or an invalid `asOf`.
- `scoreFact(fact, relevance, untrustedWeight)` builds a `MemoryItem` with the trust weighting and marker.
- `selectRecall(candidates, spec)` is the last step of `recall`: it drops facts that do not hold at `asOf` or fall below `minTrust`, orders them, and truncates to `limit`.
- `resolveCompile(query, options, now)`, `packBundle(input)`, `selectEpisodes(items, minTrust, limit)`, and `conflictingGroups(facts)` build a bundle: the provider gathers ranked facts, the current facts of each relationship they touch, and ranked episodes, and `packBundle` applies the budget, keeps each contradiction whole, and sets `trustFloor`. `estimateTokens(text, charsPerToken)` is the shared estimate.
- The methods for compiled recall, procedures, notes, and `maintain` have defaults that reject with `MEMORY_INVALID_REQUEST`; a provider overrides those it supports.
- `compareListedFacts` orders `listCurrent`. Because the order does not depend on the listing instant, `after` stays valid when a listed fact is invalidated between pages.
- `formatActor(actor)` renders the text stored with an invalidation.

`ResidentId` is declared here under the brand name `ResidentId` rather than imported, because the resident package depends on memory and an import back would form a package cycle; values from either declaration are interchangeable. The principal of a `human` actor is a plain `string`. The `./types` export carries the types alone for browser code.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The package is the Service Definition role of a capability seam: the abstract `MemoryService`, its value types, and the provider-facing functions. Providers and consumers live in other packages, so none of them dictates this API ([capability seams](../../../docs/capability-seams.md)).

`after` identifies an anchor in the caller’s readable scopes. Invalidation keeps the anchor usable. A forgotten or inaccessible anchor yields `MEMORY_FACT_NOT_FOUND`. Restart at the first page after such a change.

The trust weight is applied by the provider because the weight is provider configuration. The functions in `src/semantics.ts` hold the shared rules; they are pure, take the current instant as an argument, and read no clock.

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Abstract `MemoryService` and the package exports |
| [`src/types.ts`](src/types.ts) | Requests, records, and results; types only |
| [`src/ids.ts`](src/ids.ts) | `FactId`, `ResidentId`, `EpisodeId`, `ProcedureId`, and `NotesSnapshotId` brands and constructors |
| [`src/semantics.ts`](src/semantics.ts) | As-of visibility, trust weighting, ordering, request resolution |
| [`src/compile.ts`](src/compile.ts) | Compile request resolution, token estimate, contradiction grouping, budget packing |
| [`src/errors.ts`](src/errors.ts) | `MemoryError` and its code taxonomy |

</details>

-----

The optional engine service exposes per-pack verification and offline readiness. Clients can verify or remove a selected pack, cancel a transfer and cancel a background reindex independently. Engine status exposes PostgreSQL host, TLS mode and pool size without credentials.

<a id="further-exploration"></a>
## Further Exploration

[Memory subsystem](../../../docs/subsystems/memory.md) — the types and semantics in full.

[Resident agents and duty admission](../../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) — the Agent Note that owns the memory decisions.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package sends nothing to a model; the packages that recall or write memory for a resident own what the model sees.

#### KV Cache effect

No direct effect; the consuming packages own any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Current reads** — `listCurrent` and `hasCurrentFact` evaluate at the provider's current time. Use `listFacts` for historical browsing.
- **Episodes** — `listEpisodes` returns scoped episode summaries. The commitment ledger owns the commitments in each summary.
- **Procedure records** — `listProcedures` returns links and outcome counts. Use `listProceduralSkills` for steps and review status.
- **Scheduling is later work** — no heartbeat calls `maintain` yet; the taint service reads the `trustFloor` of a `memory_recall` result through its recall-tool list, and `memory_recall` also marks the turn from it.
- **Retrieval quality is unmeasured** — the LongMemEval-S question-answering baseline needs paid model calls and waits for the model-spend caps; a retrieval-only recall@k baseline needs the dataset files and a runner in the benchmark suite.
- **`supersedes` on `MemoryWrite`** — the field extends the Agent Note's `MemoryWrite` so extraction can name the fact a new one replaces; the Note's interface does not list it yet.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
