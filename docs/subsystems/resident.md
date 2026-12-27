# Resident agents

English | [中文](resident.zh.md)

The resident subsystem keeps agent identities that outlive Sessions. `ctx.residents` owns the resident records and their charter revisions in the `resident` storage domain. `openThread` creates or resumes Agents without adding resident identity to model requests. The [resident Agent Note](../../.agents/notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md) records the design, and the [package contract](../../packages/experimental/resident/README.md) records configuration and limits.

The `knowledgePage` remote serves [Memory Explorer](../../packages/experimental/client-ui-knowledge/README.md#memory-explorer). Each `MemoryExplorerListRequest` uses the current Space membership. A lightweight `MemoryExplorerSnapshot` contains a page of facts and source labels. The client requests graph and review details on demand. Actions and settings reuse the same membership lease.

## Shared values

`ResidentId`, `DutyId`, and `TopicKey` are string [brands](core.md#branded-ids). `ResidentState` is `probation`, `active`, `dormant`, or `archived`. `ResidentView` is the resident record joined with its current `Charter`; it holds plain JSON data and is exported from the browser-safe `./types` entry.

A `Charter` carries a `revision` that starts at 1 and grows by exactly 1 per amendment. Its fields are the role, purpose, domains, accountabilities, duties, the autonomy level per `ActionClass`, budget, scope grants, escalation members, quiet hours, preset id, persona page, and KPI bindings. A `DutySpec` stores its triggers as `{ kind, config }` without interpretation.

`ApprovalRef` names the human principal, time, and request that approved an operation. The registry judges it through the registered charter resolvers, then records it on the charter revision it approves, or on the resident as `archivedBy` when archiving.

`OffboardingFenceOwner` identifies the approved Workforce inbox request that owns an offboarding fence.

## Storage

The `resident` domain has a `residents` table keyed by `ResidentId` and an append-only `charter_revisions` table keyed by `<residentId>:<revision>`. One resident record points at its current revision. Loading fails with `ResidentStoreInvalid` when a revision names no stored resident, when a resident's revisions 1 through current are not all stored, or when a key differs from the id in its record.

## Charter amendment

`amendCharter(id, patch, expectedRevision)` is a compare-and-set. When `expectedRevision` is not the stored current revision it rejects with `CharterRevisionConflict` carrying `current`. Otherwise one storage transaction appends revision `expectedRevision + 1` and updates the resident record, so readers never see one without the other. Archived residents reject amendments.

`proposeCharter` resolves the resident from the calling Session’s durable thread binding and stores a draft under its own `draft:<proposalId>` key. Several drafts can share a base revision. Drafts do not occupy applied revision numbers. Applying a draft requires human approval and a current base revision. A stale draft stays in history.

`draftCharter(residentId, request, proposer)` stores a human candidate the same way under its own `draft:<proposalId>` key, with the verified human as `proposer`. It checks the expected base revision, validates the candidate, and never advances the applied revision. A draft patch may change `personaPage`; the draft stays inert until approval. The profile Host controller is its only caller.

## Charter validation and approvals

Saving a charter (`provision` and `amendCharter`) validates it after the record schemas accept it:

- `presetId` must be a registered agent preset, each duty procedure written as a `{ skill }` must resolve to a skill, each domain and scope grant must name an existing Space page or project-graph object, and each escalation target must be an existing human member or a non-archived resident. An amendment resolves only the references in the fields it changes.
- `external-send`, `merge-deploy`, and `spend` may not exceed L2, and `workforce` may not exceed L3. These caps are constants, not configuration. A duty's `autonomy` may not exceed the highest level in the charter's autonomy matrix.

All problems of these two kinds are reported together in one `CharterInvalid` with an `issues` list of `{ kind, path, message }`.

`autonomy`, `budget`, `scopes`, and `escalation` are protected fields. An amendment that changes one needs an `ApprovalRef`, or it rejects with `CharterApprovalRequired`. `provision` and `archive` always take an approval. The registry judges every approval against the resident's current persona page: only a human member with editor rights on that page, whose approval request was granted, is accepted; otherwise the call rejects with `CharterApprovalRejected` carrying the verdict `not-a-member`, `not-human`, `not-an-editor`, or `request-not-granted`. Agent and automation principals never satisfy it.

The packages that own presets, skills, Space objects, members, and approval requests answer through `registerCharterResolver`. A resolver implements only the checks it owns; an object exists when any implementing resolver confirms it, and all approval verdicts must be `accepted`. A check that no resolver implements, or a resolver that throws, rejects the call with `CharterVerificationFailed`, because the outcome is unknown. `amendCharter` and `archive` run one at a time per resident, so validation always sees the revision the operation commits on.

## Lifecycle

`provision` creates a resident at revision 1 and fails with `ResidentLimitReached` when `maxResidents` non-archived residents exist. `archive` ends the resident; its charter stays readable and archived residents do not count toward the limit. `onChange` listeners run after the change is durable; a listener that throws or returns a rejected promise is logged and does not affect the change or other listeners. Input that violates the stored record schemas rejects with `ResidentInputInvalid` before anything is written; charter validation runs after that check.

## Work threads

The `resident_thread` table is keyed by Session id. Each row records the owning resident, topic key, kind, open or closed state, and the time of the last open request or transition to idle. A resident and topic key have one row across idle closure and reopening. The binding lives in this table, so copying Session history does not create a resident thread. See the [package reference](../../packages/experimental/resident/README.md#work-threads) for topic key rules and idle closing.

`threads(id)` reads the stored thread records of one resident, ordered by last activity descending and then topic key, without opening or resuming an Agent. The [profile controller](../../packages/experimental/resident-profile-controller/README.md) exposes this projection to Space members.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxagentmanagement--agentmanagementservice"></a>

### `ctx.agentManagement` — `AgentManagementService`

Lifecycle of agents on behalf of a human member who may manage them (the organization owner or an admin). The Service Provider is the resident profile controller; the consumer is the workspace actions. Standing is checked at every step like the Remote requests, and failures are the same typed refusals.

```ts cordis-catalog
/**
 * Create an agent.
 * @param manager - member creating it.
 * @param request - creation request; repeat a failed call with the same `requestId` and fields.
 * @returns the created agent.
 */
create(manager: AgentManager, request: CreateAgentRequest): Promise<CreateAgentResult>

/**
 * Change an agent's name, model, system prompt, or plugin permissions at the revision the caller read.
 * @param manager - member changing it.
 * @param request - changed fields.
 * @returns the committed revision.
 */
update(manager: AgentManager, request: UpdateAgentRequest): Promise<UpdateAgentResult>

/**
 * Archive an agent and list what was revoked.
 * @param manager - member archiving it.
 * @param residentId - agent to archive.
 * @returns the archived agent and its revoked items.
 */
archive(manager: AgentManager, residentId: string): Promise<ArchiveAgentResult>

/**
 * Restore an archived agent and list what must be granted again.
 * @param manager - member restoring it.
 * @param residentId - agent to restore.
 * @returns the restored agent and its re-grant list.
 */
restore(manager: AgentManager, residentId: string): Promise<RestoreAgentResult>

/**
 * Amend a resident charter directly on behalf of an authenticated managing human member using a single-use
 * in-process grant (never a synthetic Human Inbox approval).
 * @param manager - managing human member.
 * @param residentId - target resident in the manager's Space.
 * @param expectedRevision - charter revision read by the caller.
 * @param amendment - charter patch fields to apply.
 * @returns updated resident view.
 */
amendCharter?( manager: AgentManager, residentId: string, expectedRevision: number, amendment: Partial<CharterDraft>, ): Promise<ResidentView>
```

Source: [`packages/experimental/resident-profile-controller/src/agent-lifecycle-service.ts`](../../packages/experimental/resident-profile-controller/src/agent-lifecycle-service.ts)

<a id="ctxagentstates--agentstates"></a>

### `ctx.agentStates` — `AgentStates`

Live per-Session bookkeeping and the projection of it, per viewer, onto agents.

```ts cordis-catalog
/** Follow Session and Agent events for as long as the plugin is mounted. */
start(): void

/**
 * Observe changes. A time limit can also change the answer without any event, so followers re-read periodically.
 * @param listener - called after a state may have changed.
 * @returns disposer.
 */
onChange(listener: () => void): () => void

/** Tell followers to re-read. */
changed(): void

/**
 * Read the state of every agent the viewer may read, and of the built-in agent.
 * @param spaceId - Space of the viewer.
 * @param viewer - human principal.
 * @returns one entry per agent, archived agents included.
 */
list(spaceId: string, viewer: string): AgentStateView[]

/**
 * Read the state of the agents and of the running Sessions in one pass.
 * @param spaceId - Space of the viewer.
 * @param viewer - human principal.
 * @returns agents as {@link list} gives them, and the running Sessions the viewer may see.
 */
snapshot(spaceId: string, viewer: string): { readonly agents: AgentStateView[]; readonly sessions: LiveSessionView[] }

/**
 * Read the state of one agent.
 * @param residentId - agent.
 * @param viewer - human principal.
 * @returns the state, or undefined when the agent does not exist or the viewer may not read it.
 */
read(residentId: string, viewer: string): AgentStateView | undefined
```

Source: [`packages/experimental/resident-profile-controller/src/agent-state.ts`](../../packages/experimental/resident-profile-controller/src/agent-state.ts)

<a id="ctxknowledgepage--knowledgecontroller"></a>

### `ctx.knowledgePage` — `KnowledgeController`

Remote `knowledgePage` controller.

```ts cordis-catalog
/**
 * Answer from pages, Sessions, and facts the caller can read now.
 * @param request - a single `question` field.
 * @param signal - cancellation for this call.
 * @returns the thread id, trimmed question, joined excerpts, and citations.
 * @throws RemoteError when the caller is unsigned, the question is malformed, or no safe assistant is available.
 */
@Remote async ask(request: KnowledgeAskRequest, signal: AbortSignal): Promise<KnowledgeAnswer>

/**
 * Create a private content page with readable references from the retained thread.
 * @param request - a single `threadId` field.
 * @param signal - cancellation for this call.
 * @returns the new page id.
 * @throws RemoteError when the thread is inaccessible, no shareable page remains, or publication is refused.
 */
@Remote saveAsPage(request: KnowledgeThreadRequest, signal: AbortSignal): Promise<KnowledgeWriteResult>

/**
 * Create an unassigned private Inbox draft with readable references from the retained thread.
 * @param request - thread identity and optional publication language.
 * @param signal - cancellation for this call.
 * @returns the new page id.
 * @throws RemoteError when the thread is inaccessible, no shareable page remains, or publication is refused.
 */
@Remote makeTask(request: KnowledgeTaskRequest, signal: AbortSignal): Promise<KnowledgeWriteResult>

/**
 * Load the authenticated Space member's layered Memory Explorer snapshot across all five scope layers.
 * @param request - optional layer filter, search text, archive flag, and item limit.
 * @param signal - cancellation for this call.
 * @returns facts, episodes, procedures, bi-temporal edges, live contradictions, and consolidation runs.
 * @throws RemoteError when the caller is unsigned, the request is malformed, or reading memory fails.
 */
@Remote async listMemories(request: MemoryExplorerListRequest, signal: AbortSignal): Promise<MemoryExplorerSnapshot>

/**
 * Create a new layered memory record (fact, preference, episode, or procedure) with optional graph edge.
 * @param request - statement, target layer, kind, entities, and optional relation triple.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the stored fact id when written.
 * @throws RemoteError when the caller is unsigned, the request is malformed, or persistence fails.
 */
@Remote async createMemory(request: MemoryExplorerCreateRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult>

/**
 * Inline-edit a fact by creating a superseding version that preserves bi-temporal history.
 * With the memory engine, correcting an unverified fact also verifies it: the new words are the person's own.
 * @param request - fact id, updated statement, and optional entities, layer, or kind.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the superseding fact id.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async updateMemory(request: MemoryExplorerUpdateRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult>

/**
 * Promote an active fact to `verified` trust after human confirmation.
 * @param request - fact id to verify.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the verified copy's fact id.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async verifyMemory(request: MemoryExplorerFactRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult>

/**
 * Pin or unpin a fact for priority visibility and protection against decay.
 * @param request - fact id and desired pinned boolean.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the updated fact id.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async pinMemory(request: MemoryExplorerPinRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult>

/**
 * Toggle OpenMemory `Paused` state on one stored fact so it remains in the Vault while being excluded from recall
 * and prompt injection.
 * @param request - fact id and desired paused boolean.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the updated fact id.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async pauseMemory(request: MemoryExplorerPauseRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult>

/**
 * Resolve one Governance Queue item (`approve`, `keep-existing`, or `reject`) covering both protected-fact proposals
 * and live contradictions.
 * @param request - governance item id and human decision action.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the resulting active fact id when applicable.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async resolveGovernance( request: MemoryExplorerResolveGovernanceRequest, signal: AbortSignal, ): Promise<MemoryExplorerMutationResult>

/**
 * Review, deprecate, supersede, or delete one CUA learned procedural skill.
 * @param request - procedure id, review decision, optional reason, and optional replacement steps.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the procedure or successor fact id and any deletion closure receipt.
 * @throws RemoteError when unsigned, invalid, or the active engine does not support procedural skill review.
 */
@Remote async reviewProcedure( request: MemoryExplorerReviewProcedureRequest, signal: AbortSignal, ): Promise<MemoryExplorerMutationResult>

/**
 * Flush authorized Sessions with live, unprocessed evidence in their recorded scopes.
 * @param request - named Session, or omit the id to include all pending authorized sources.
 * @param signal - cancellation for this call.
 * @returns aggregated flush receipt reporting memcells written, facts extracted, and projection status.
 * @throws RemoteError when unsigned, invalid, unauthorized for the requested session, or flush is unavailable.
 */
@Remote async flushSession( request: MemoryExplorerFlushSessionRequest, signal: AbortSignal, ): Promise<MemoryExplorerFlushSessionResult>

/**
 * Forget an authorized fact and its dependent records. The legacy provider only archives it.
 * @param request - fact id and optional withdrawal reason.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the archived fact id.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async forgetMemory(request: MemoryExplorerForgetRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult>

/**
 * Forget an ingested source episode through recursive `D_closure` dependency propagation.
 * @param request - source episode id and optional deletion reason.
 * @param signal - cancellation for this call.
 * @returns mutation receipt with the `D_closure` cleanup summary.
 * @throws RemoteError when unsigned, invalid, or deletion fails.
 */
@Remote async forgetSource( request: MemoryExplorerForgetSourceRequest, signal: AbortSignal, ): Promise<MemoryExplorerMutationResult>

/**
 * Restore a soft-archived or invalidated fact into active recall.
 * @param request - archived fact id to restore.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the restored active fact id.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async restoreMemory(request: MemoryExplorerFactRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult>

/**
 * Resolve a contradiction by keeping one winning fact and withdrawing its conflicting siblings.
 * @param request - winning fact id and losing fact ids.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the winning fact id.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async resolveContradiction( request: MemoryExplorerResolveConflictRequest, signal: AbortSignal, ): Promise<MemoryExplorerMutationResult>

/**
 * Trigger immediate sleep-time consolidation for the authenticated Space member's memory.
 * @param request - optional source layer and target promotion layer.
 * @param signal - cancellation for this call.
 * @returns structured consolidation diff report.
 * @throws RemoteError when unsigned, invalid, or consolidation fails.
 */
@Remote async consolidateMemories( request: MemoryExplorerConsolidateRequest, signal: AbortSignal, ): Promise<MemoryExplorerConsolidateResult>

/**
 * Run a transparent Retrieval & Scoring Trace sandbox query combining `recallWithTrace` and `compileLayeredMemory`
 * across all five memory layers (including unbound local Work Sessions) and return full per-stage score breakdowns,
 * HippoRAG multi-hop PPR activation paths, layer token packing, and recent consolidation diffs.
 * @param request - query text, optional layer filter, entity hints, token budget, and candidate limit.
 * @param signal - cancellation for this call.
 * @returns complete diagnostic retrieval and scoring trace.
 * @throws RemoteError when unsigned, invalid, or recall fails.
 */
@Remote async traceRecall( request: MemoryExplorerTraceRequest, signal: AbortSignal, ): Promise<MemoryExplorerTraceResult>

/**
 * Read the exact bi-temporal supersession version chain and lifecycle events for one fact.
 * @param request - fact id to inspect.
 * @param signal - cancellation for this call.
 * @returns ordered version chain and lifecycle events.
 * @throws RemoteError when unsigned, invalid, or reading memory fails.
 */
@Remote async getFactHistory( request: MemoryExplorerFactRequest, signal: AbortSignal, ): Promise<MemoryExplorerFactHistoryResult>

/**
 * Query the bi-temporal knowledge graph at a specific point in time (`asOf`) or scope/entity slice.
 * @param request - optional `asOf` ISO instant, layer filters, focus entity, and invalidated toggle.
 * @param signal - cancellation for this call.
 * @returns edges, detected communities, and entity summaries for the requested graph slice.
 * @throws RemoteError when unsigned, invalid, or reading memory fails.
 */
@Remote async queryGraph( request: MemoryExplorerGraphQueryRequest, signal: AbortSignal, ): Promise<MemoryExplorerGraphQueryResult>

/**
 * Apply a bulk lifecycle action (`pause`, `resume`, `pin`, `unpin`, `forget`, `restore`, `verify`) to multiple facts.
 * @param request - fact ids, action, and optional reason.
 * @param signal - cancellation for this call.
 * @returns succeeded and failed fact ids.
 * @throws RemoteError when unsigned, invalid, or mutation fails.
 */
@Remote async batchMutateMemories( request: MemoryExplorerBatchRequest, signal: AbortSignal, ): Promise<MemoryExplorerBatchResult>

/**
 * Create a direct bi-temporal knowledge graph edge between two entities.
 * @param request - source entity, relation label, target entity, and optional layer/fact linkage.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the stored edge id.
 * @throws RemoteError when unsigned, invalid, or persistence fails.
 */
@Remote async createEdge( request: MemoryExplorerCreateEdgeRequest, signal: AbortSignal, ): Promise<MemoryExplorerMutationResult>

/**
 * Non-destructively invalidate one knowledge graph edge while retaining bi-temporal history.
 * @param request - edge id to invalidate.
 * @param signal - cancellation for this call.
 * @returns mutation receipt naming the invalidated edge id.
 * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
 */
@Remote async invalidateEdge( request: MemoryExplorerInvalidateEdgeRequest, signal: AbortSignal, ): Promise<MemoryExplorerMutationResult>

/**
 * Update an entity's Zep-style narrative profile summary and type.
 * @param request - entity name and optional updated type or narrative summary.
 * @param signal - cancellation for this call.
 * @returns updated entity profile summary.
 * @throws RemoteError when unsigned, invalid, or persistence fails.
 */
@Remote async updateEntityProfile( request: MemoryExplorerUpdateEntityRequest, signal: AbortSignal, ): Promise<MemoryExplorerEntitySummary>

/**
 * Merge one or more duplicate entity names into a canonical entity within the Space.
 * @param request - canonical display name and alias names to merge.
 * @param signal - cancellation for this call.
 * @returns number of live facts and relationships affected by the name change.
 * @throws RemoteError when unsigned, invalid, or persistence fails.
 */
@Remote async mergeEntities( request: MemoryExplorerMergeEntitiesRequest, signal: AbortSignal, ): Promise<MemoryExplorerMergeEntitiesResult>

/**
 * Trigger incremental or forced workspace memory backfill across pages, comms, tasks, goals, and sessions.
 * @param request - optional `force` flag to ignore watermarks and re-scan.
 * @param signal - cancellation for this call.
 * @returns summary counts of processed sources and ingested items.
 * @throws RemoteError when unsigned, invalid, or backfill fails.
 */
@Remote async triggerBackfill( request: MemoryExplorerBackfillRequest, signal: AbortSignal, ): Promise<MemoryExplorerBackfillResult>

/**
 * Export Space memories, edges, and entity summaries as portable JSON or Markdown.
 * @param request - target format (`json` or `markdown`), optional layer filter, and archive toggle.
 * @param signal - cancellation for this call.
 * @returns portable serialized bundle with filename and record counts.
 * @throws RemoteError when unsigned, invalid, or reading memory fails.
 */
@Remote async exportMemories( request: MemoryExplorerExportRequest, signal: AbortSignal, ): Promise<MemoryExplorerExportResult>

/**
 * Create or update one OpenMemory per-client access control policy.
 * @param request - target client id and pause/read/write/layer permissions.
 * @param signal - cancellation for this call.
 * @returns persisted client ACL entry.
 * @throws RemoteError when unsigned, invalid, or persistence fails.
 */
@Remote async setClientAcl( request: MemoryExplorerSetClientAclRequest, signal: AbortSignal, ): Promise<MemoryExplorerClientAcl>

/**
 * Read active Orsus memory engine status, configured LLM bindings (zero secrets), local retrieval model
 * tier/readiness, doctor diagnostics, and experimental switches.
 * @param request - empty object request.
 * @param signal - cancellation for this call.
 * @returns complete non-secret engine status snapshot.
 * @throws RemoteError when unsigned, invalid, or reading engine status fails.
 */
@Remote async getEngineStatus( request: MemoryExplorerEmptyRequest, signal: AbortSignal, ): Promise<MemoryExplorerEngineStatus>

/**
 * Read progress without a database probe or token-usage query.
 * @param request - Empty object request.
 * @param signal - Cancellation for this call.
 * @returns Local retrieval runtime, downloads and background reindex status.
 * @throws RemoteError when unsigned, invalid, or progress is unavailable.
 */
@Remote async getLocalModelStatus( request: MemoryExplorerEmptyRequest, signal: AbortSignal, ): Promise<MemoryExplorerEngineStatus['localModel']>

/**
 * Apply storage or model changes to the active engine. The response omits the PostgreSQL URL.
 * Explicit SSL and pool settings override URL parameters and require the URL in the same request.
 * @param request - validated settings patch.
 * @param signal - cancellation for this call.
 * @returns updated engine status snapshot.
 * @throws RemoteError when unsigned, invalid, or applying settings fails.
 */
@Remote async updateEngineSettings( request: MemoryExplorerUpdateEngineSettingsRequest, signal: AbortSignal, ): Promise<MemoryExplorerEngineStatus>

/**
 * Test connectivity to an optional PostgreSQL + ParadeDB backend without storing or echoing credentials.
 * @param request - PostgreSQL connection string, optional SSL mode, and optional pool size to test.
 * @param signal - cancellation for this call.
 * @returns sanitized connection test verdict, host display, and measured latency.
 * @throws RemoteError when unsigned, malformed, or probing fails.
 */
@Remote async testPostgresConnection( request: MemoryExplorerTestPostgresRequest, signal: AbortSignal, ): Promise<MemoryExplorerTestPostgresResult>

/**
 * Download, verify, cancel, unload, remove, or cancel background reindex for local retrieval model packs.
 * @param request - local model lifecycle action and optional pack/tier/mirror overrides.
 * @param signal - cancellation for this call.
 * @returns updated engine status snapshot reflecting Tier 0 / Tier 1 state.
 * @throws RemoteError when unsigned, invalid, or the engine cannot perform the requested operation.
 */
@Remote async manageLocalModel( request: MemoryExplorerLocalModelActionRequest, signal: AbortSignal, ): Promise<MemoryExplorerEngineStatus>

/**
 * Execute a live readiness (`doctor`) health probe across storage, local retrieval models, indexes, and retain flush.
 * @param request - empty object request.
 * @param signal - cancellation for this call.
 * @returns structured doctor readiness report.
 * @throws RemoteError when unsigned, invalid, or probing fails.
 */
@Remote async runEngineDoctor( request: MemoryExplorerEmptyRequest, signal: AbortSignal, ): Promise<MemoryExplorerDoctorReport>

/**
 * Create a consistent backup snapshot of the embedded memory store alongside durable tombstones.
 * @param request - optional destination path.
 * @param signal - cancellation for this call.
 * @returns backup file path, size in bytes, and tombstone count.
 * @throws RemoteError when unsigned, invalid, or the active engine does not support backup.
 */
@Remote async createBackup( request: MemoryExplorerBackupRequest, signal: AbortSignal, ): Promise<MemoryExplorerBackupResult>

/**
 * Restore a local backup snapshot while replaying durable tombstones so deleted records never resurrect.
 * @param request - backup file path and optional tombstone replay toggle.
 * @param signal - cancellation for this call.
 * @returns restore verification receipt.
 * @throws RemoteError when unsigned, invalid, or the active engine does not support restore.
 */
@Remote async restoreBackup( request: MemoryExplorerRestoreRequest, signal: AbortSignal, ): Promise<MemoryExplorerRestoreResult>

/**
 * Execute one self-healing remediation action recommended by `doctor`.
 * @param request - remediation action identifier.
 * @param signal - cancellation for this call.
 * @returns refreshed engine status snapshot.
 * @throws RemoteError when unsigned, invalid, or repair fails.
 */
@Remote async repairEngine( request: MemoryExplorerRepairEngineRequest, signal: AbortSignal, ): Promise<MemoryExplorerEngineStatus>

/**
 * List consolidated Mental Models (`profile`, `timeline`, `topic`, `entity`, `environment`) across authorized scopes.
 * @param request - optional model kind filter and limit.
 * @param signal - cancellation for this call.
 * @returns sanitized Mental Models ready for Memory Studio display.
 * @throws RemoteError when unsigned, invalid, or storage read fails.
 */
@Remote async listMentalModels( request: MemoryExplorerListMentalModelsRequest, signal: AbortSignal, ): Promise<MemoryExplorerListMentalModelsResult>

/**
 * Trigger LLM-native Reflect consolidation to refresh Profile, Timeline, Topic, Entity, and Environment summaries.
 * @param request - optional force refresh toggle.
 * @param signal - cancellation for this call.
 * @returns refreshed summaries (Mental Models), `llmNotConfigured` when Orsus has no configured LLM, or `unusableAnswer`
 * when the model's answer did not have the requested format.
 * @throws RemoteError when unsigned, invalid, or reflection fails unexpectedly.
 */
@Remote async triggerReflect( request: MemoryExplorerTriggerReflectRequest, signal: AbortSignal, ): Promise<MemoryExplorerTriggerReflectResult>
```

Source: [`packages/experimental/client-ui-knowledge/src/controller.ts`](../../packages/experimental/client-ui-knowledge/src/controller.ts)

<a id="ctxresidentbindings--residentbindingservice"></a>

### `ctx.residentBindings` — `ResidentBindingService`

Read the exact stored resident thread binding.

```ts cordis-catalog
/**
 * Read the binding independently of the resident's current state or presence.
 * @param session - trusted Session id. Forks and parent Sessions are never followed.
 * @returns the recorded resident id, or undefined when the Session has no thread binding.
 */
boundResidentId(session: SessionId): ResidentId | undefined

/**
 * Read an immutable parent header prepared for this exact Session lifecycle.
 * @param session - the descendant whose access preparation owns the evidence.
 * @param parentId - ancestor identity requested by the authority walk.
 * @returns the previously validated header, if available.
 */
preparedParent?(session: Session, parentId: SessionId): SessionHeader | undefined

/**
 * Register an external Session-to-Resident binding (such as a Work Session bound by `workspace-comms`).
 * Resident thread bindings always take precedence over external bindings.
 * @param session - product Session id.
 * @param resident - bound Resident id.
 * @returns disposer that removes this external binding.
 */
registerSessionBinding?(session: SessionId, resident: ResidentId): () => void
```

Types: [Session](session.md) · [SessionHeader](persistence.md) · [SessionId](core.md)

Source: [`packages/experimental/resident/src/binding.ts`](../../packages/experimental/resident/src/binding.ts)

<a id="ctxresidentcharters--residentcharterservice"></a>

### `ctx.residentCharters` — `ResidentCharterService`

Session-bound charter reads, durable draft creation, and human-approved application.

```ts cordis-catalog
/**
 * Read the current charter of the live resident bound to a Session.
 * @param session - the trusted calling Session id.
 * @returns the applied charter.
 * @throws ResidentChartersClosed when the charter service is shutting down.
 * @throws ResidentSessionUnbound when the Session has no durable binding or the resident is archived.
 */
charterForSession(session: SessionId): Charter

/**
 * Store a candidate for review without advancing the active charter revision.
 * @param session - the trusted calling Session id, recorded as the proposer.
 * @param request - expected base revision, replacement fields, and reason.
 * @param signal - optional cancellation checked before staging the durable write.
 * @returns the proposal id. A staged transaction is allowed to finish.
 * @throws ResidentChartersClosed when the charter service is shutting down.
 * @throws ResidentSessionUnbound when the Session has no durable binding or the resident is archived.
 * @throws CharterRevisionConflict when the base revision is stale.
 * @throws ResidentInputInvalid, CharterInvalid, or CharterVerificationFailed when candidate validation fails.
 */
proposeCharter(session: SessionId, request: CharterProposalRequest, signal?: AbortSignal): Promise<CharterProposalId>

/**
 * Store a human candidate for review without advancing the active charter revision.
 * @param residentId - resident whose charter is drafted.
 * @param request - expected base revision, replacement fields, and reason.
 * @param proposer - the verified human author.
 * @param signal - optional cancellation checked before staging the durable write.
 * @returns the proposal id.
 * @throws ResidentChartersClosed when the charter service is shutting down.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is archived.
 * @throws CharterRevisionConflict when the base revision is stale.
 * @throws ResidentInputInvalid, CharterInvalid, or CharterVerificationFailed when candidate validation fails.
 */
draftCharter( residentId: ResidentId, request: CharterProposalRequest, proposer: { readonly kind: 'human'; readonly principal: string }, signal?: AbortSignal, ): Promise<CharterProposalId>

/**
 * Apply a stored proposal against its original base through the normal approval checks.
 * @param id - proposal to apply.
 * @param approval - the human approval for applying the proposal.
 * @param expectedResidentId - required proposal owner when applying from a resident profile.
 * @returns the resident with the new applied charter.
 * @throws ResidentChartersClosed when the charter service is shutting down.
 * @throws CharterProposalNotFound when no proposal has this id.
 * @throws CharterRevisionConflict when the base revision is stale. The draft stays stored.
 * @throws ResidentArchived, CharterApprovalRejected, CharterInvalid, or CharterVerificationFailed on refusal.
 */
applyCharterProposal(id: CharterProposalId, approval: ApprovalRef, expectedResidentId?: ResidentId): Promise<ResidentView>

/** Read a draft belonging to the authorized resident.
 * @param id - proposal identity.
 * @param residentId - authorized resident.
 * @returns matching draft data, if present.
 */
getCharterProposal(id: CharterProposalId, residentId: ResidentId): { baseRevision: number; reason: string; charter: Charter } | undefined
```

Types: [SessionId](core.md)

Source: [`packages/experimental/resident/src/service.ts`](../../packages/experimental/resident/src/service.ts)

<a id="ctxresidentcontrols--residentcontrolservice"></a>

### `ctx.residentControls` — `ResidentControlService`

Resident-owned restrictions on one resident thread plus approval and recipient checks that reuse the resident's charter resolvers.

While a thread is frozen no Agent opens or resumes on its Session, `execute-tool` is denied, and a turn that starts on a live Agent is cancelled with its inbox kept. The freeze survives restart.

```ts cordis-catalog
/**
 * Durably deny new threads and tool calls, cancel and drain every bound live Agent.
 * Repeating this operation retains the freeze, including for archived residents.
 * Failures after the freeze is committed keep admissions excluded; the caller must retry draining writers.
 * @param residentId - identity to exclude.
 * @param reason - nonempty operator explanation.
 */
freezeResident(residentId: ResidentId, reason: string): Promise<void>

/**
 * Release admission exclusion after verifying the persona editor.
 * The caller owns consumption of a fresh workflow approval and restoration of new grants.
 * Rejection keeps admission exclusion intact.
 * @param residentId - restored identity.
 * @param approval - approval judged against the current persona page.
 */
releaseResident(residentId: ResidentId, approval: ApprovalRef): Promise<void>

/**
 * Persist the approved operation's admission fence before draining its bound live Agents.
 * The same owner can retry; an existing fence belonging to another owner rejects.
 * @param residentId - identity to exclude.
 * @param owner - request identity resolved by the Workforce workflow.
 */
fenceOffboarding(residentId: ResidentId, owner: OffboardingFenceOwner): Promise<void>

/**
 * Remove only this workflow's exact fence after cancellation or completed restoration.
 * A missing or differently owned fence is unaffected, as are editor freezes.
 * @param residentId - identity whose workflow fence may be removed.
 * @param owner - request identity resolved by the Workforce workflow.
 */
releaseOffboardingFence(residentId: ResidentId, owner: OffboardingFenceOwner): Promise<void>

/**
 * Read durable admission exclusion.
 * @param residentId - identity to inspect.
 * @returns whether new work is denied.
 */
isResidentFrozen(residentId: ResidentId): boolean

/**
 * Freeze one exact thread and stop its running turn without discarding pending input.
 * The freeze is stored before the turn is cancelled, so a failed cancel leaves the freeze in force.
 * Repeating the call for a frozen thread changes nothing and reports `alreadyFrozen`.
 * @param request - exact Session, observed owner, reason, and optional incident id.
 * @returns the stored freeze and whether a turn was cancelled.
 * @throws ThreadFreezeStale when the Session is not bound to that resident or the resident is missing or archived.
 * @throws ResidentControlsClosed when the resident plugin unloads.
 */
freezeThread(request: FreezeThreadRequest): Promise<FreezeReceipt>

/**
 * Lift a freeze after verifying that the approval comes from an editor of the resident's persona page.
 * @param sessionId - Session of the frozen thread.
 * @param approval - human approval judged against the resident's current persona page.
 * @returns the removed freeze record.
 * @throws CharterApprovalRejected when the approval's principal may not approve; the freeze stays.
 * @throws CharterVerificationFailed when the approval cannot be checked; the freeze stays.
 * @throws ThreadNotFrozen when the Session has no freeze.
 * @throws ResidentControlsClosed when the resident plugin unloads.
 */
releaseThread(sessionId: SessionId, approval: ApprovalRef): Promise<ThreadFreezeRecord>

/**
 * Read the freezes of one resident.
 * @param residentId - resident whose frozen threads to list.
 * @returns freezes ordered by `frozenAt`, then Session id.
 */
frozenThreads(residentId: ResidentId): readonly ThreadFreezeRecord[]

/**
 * Whether a Session is frozen.
 * @param sessionId - Session to look up.
 * @returns true while its freeze record exists.
 */
isFrozen(sessionId: SessionId): boolean

/**
 * Verify that an approval comes from a human editor of the resident's persona page. Archived residents
 * are accepted so their restrictions can be released.
 * @param residentId - resident whose persona page judges the approval.
 * @param approval - approval to judge.
 * @throws ResidentNotFound when no resident has that id.
 * @throws CharterApprovalRejected when the approval's principal may not approve.
 * @throws CharterVerificationFailed when the check cannot run.
 */
verifyEditor(residentId: ResidentId, approval: ApprovalRef): Promise<void>

/**
 * Keep the principals that the registered charter resolvers currently confirm as human members.
 * @param principals - candidate principals.
 * @returns the confirmed principals in input order.
 * @throws CharterVerificationFailed when no resolver implements the check or one fails.
 */
authorizedHumans(principals: readonly PrincipalId[]): Promise<readonly PrincipalId[]>

/**
 * The humans in the resident's current charter escalation that resolvers still confirm.
 * @param residentId - resident whose escalation to read.
 * @returns confirmed principals; empty when the escalation names no confirmed human.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is archived.
 * @throws CharterVerificationFailed when no resolver implements the check or one fails.
 */
escalationRecipients(residentId: ResidentId): Promise<readonly PrincipalId[]>
```

Types: [SessionId](core.md)

Source: [`packages/experimental/resident/src/controls-types.ts`](../../packages/experimental/resident/src/controls-types.ts)

<a id="ctxresidentmaintenance--residentmaintenance"></a>

### `ctx.residentMaintenance` — `ResidentMaintenance`

Shared Host admission for episode extraction and consolidation.

```ts cordis-catalog
/**
 * Read the durable summary without opening a Session.
 * @param id - resident to read.
 * @returns the summary, empty before the first successful consolidation.
 */
readSummary(id: ResidentId): string

/**
 * Read the trust of the durable summary without opening a Session.
 * An empty summary carries no untrusted content (`internal`); a non-empty summary without a stored trust stamp
 * fails closed as `untrusted`.
 * @param id - resident to read.
 * @returns `internal` when the summary is empty or built only from trusted facts, otherwise `untrusted`.
 */
readSummaryTrust(id: ResidentId): 'internal' | 'untrusted'

/**
 * Replace a summary after checking the resident and the 200-word limit. Rejection writes nothing.
 * @param id - resident to update.
 * @param summary - plain summary text, at most 200 whitespace-separated words and 8000 characters.
 * @param trust - trust of the facts that produced the summary; defaults to `untrusted` for non-empty summaries.
 * @returns after the replacement is durable.
 */
async writeSummary(id: ResidentId, summary: string, trust: 'internal' | 'untrusted' = 'untrusted'): Promise<void>

/**
 * Await earlier maintenance leases, run one isolated turn, and dispose its Agent before releasing admission.
 * @param id - owning resident.
 * @param day - UTC maintenance date.
 * @param request - model, scope, cancellation, and restrictions installed before Agent publication.
 * @param run - operation using the admitted Agent; must honor request cancellation.
 * @returns the operation's result after releasing the Agent.
 */
async run<T>(id: ResidentId, day: string, request: MaintenanceRequest, run: (agent: Agent) => Promise<T>): Promise<T>

/** Stop admission, cancel the active turn, and drain all operations before resident storage closes. */
async close(): Promise<void>
```

Types: [Agent](core.md) · [MaintenanceRequest](memory.md)

Source: [`packages/experimental/resident/src/maintenance.ts`](../../packages/experimental/resident/src/maintenance.ts)

<a id="ctxresidentmemory--residentmemorylink-abstract-seam"></a>

### `ctx.residentMemory` — `ResidentMemoryLink` (abstract seam)

Resident capabilities used by memory tools.

```ts cordis-catalog
/**
 * Resolve the resident that owns a durable resident-thread Session (including an idle-closed Session)
 * or an externally bound Session.
 * @param session - the exact Session id.
 * @returns the resident, or undefined for an unbound Session, fork, or archived resident.
 */
abstract residentOf(session: SessionId): Promise<ResidentId | undefined>

/**
 * Resolve an exact binding for automatic Work Session memory. Providers that only report ownership leave
 * all owned Sessions to the resident package.
 * @param session - the exact Session id.
 * @returns `external` for an admitted external binding, `excluded` for resident threads or unavailable owners,
 * or `unbound` for a Session without a binding.
 * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider is closing.
 */
async conversationBindingOf(session: SessionId): Promise<ConversationMemoryBinding>

/**
 * Record one pending request per resident and fact for review. Applying an approval owns fact withdrawal.
 * @param request - the resident, fact, reason, and the Session and event that carried the request.
 * @returns the identity of the recorded or already pending request.
 * @throws {MemoryError} `MEMORY_FORBIDDEN` when the Session does not belong to the non-archived resident,
 * `MEMORY_FACT_NOT_FOUND` when the fact is missing, foreign, or inactive, or `MEMORY_INVALID_REQUEST`
 * when this provider is closing or there is no capable memory service.
 */
abstract requestForget(request: ForgetRequest): Promise<ForgetReceipt>
```

Types: [SessionId](core.md)

Source: [`packages/experimental/resident/src/memory-link.ts`](../../packages/experimental/resident/src/memory-link.ts)

<a id="ctxresidents--residentservice"></a>

### `ctx.residents` — `ResidentService`

Registry of resident identities. Residents and their charters outlive any Session; a charter changes only through ResidentService.amendCharter.

Failures are typed: see the `ResidentError` subclasses. Every failure that names a refused operation leaves storage unchanged.

```ts cordis-catalog
/**
 * Create an `active` resident whose charter starts at revision 1. Residents in the
 * `archived` state do not count toward `maxResidents`.
 * @param request - name, initial charter, and optionally a caller-minted id and initial admission fence.
 * @param approval - the human approval for creating the resident, recorded on revision 1.
 * @returns the stored resident.
 * @throws ResidentInputInvalid when the name or charter violates the stored record schemas, or `request.id`
 *   names a stored resident.
 * @throws CharterApprovalRejected when the approval's principal is not a human editor of the charter's persona page.
 * @throws CharterInvalid when the charter names an unknown preset, skill, scope, or escalation target,
 *   or exceeds an autonomy cap.
 * @throws CharterVerificationFailed when a reference or the approval cannot be checked.
 * @throws ResidentLimitReached when `maxResidents` non-archived residents exist.
 */
provision(request: ProvisionRequest, approval: ApprovalRef): Promise<ResidentView>

/**
 * Validate charter content before allocating a role or persona page. Approval is checked by provision.
 * @param draft - charter fields independent of the role and persona page.
 * @throws CharterInvalid when references or autonomy rules fail.
 * @throws CharterVerificationFailed when a resolver cannot complete.
 */
validateCharter(draft: Omit<CharterDraft, 'role' | 'personaPage'>): Promise<void>

/**
 * Read one resident with its current charter.
 * @param id - resident to read.
 * @returns the resident, or `undefined` when none has that id.
 */
get(id: ResidentId): ResidentView | undefined

/**
 * The daily cost limit of the newest applied charter revision that names one, which can be older than the
 * current revision. A ledger uses it to keep an approved limit after a later revision stops naming one.
 * @param id - resident to read.
 * @returns the limit in US dollars, or `undefined` for an unknown resident or when no revision named one.
 */
lastNamedDailyCostLimitUsd(id: ResidentId): number | undefined

/**
 * Read every resident, archived ones included.
 * @returns residents ordered by creation time, then id.
 */
list(): readonly ResidentView[]

/**
 * Replace charter fields by compare-and-set on the revision. On success the
 * next revision is appended and the resident record points at it in one
 * transaction; on any failure neither changes.
 * @param id - resident to amend.
 * @param patch - fields to replace; absent fields keep their current value.
 * @param expectedRevision - the revision the caller read.
 * @param approval - human approval, required when the patch changes `autonomy`, `budget`, `scopes`, or `escalation`;
 *   recorded on the new revision when present.
 * @returns the resident at revision `expectedRevision + 1`.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is archived.
 * @throws CharterRevisionConflict when `expectedRevision` is not the current revision.
 * @throws ResidentInputInvalid when the patched charter violates the stored record schemas.
 * @throws CharterApprovalRequired when the patch changes a protected field and no approval is supplied.
 * @throws CharterApprovalRejected when the approval's principal is not a human editor of the persona page.
 * @throws CharterInvalid when a changed field names an unknown preset, skill, scope, or escalation target,
 *   or the charter exceeds an autonomy cap.
 * @throws CharterVerificationFailed when a reference or the approval cannot be checked.
 */
amendCharter( id: ResidentId, patch: CharterPatch, expectedRevision: number, approval?: ApprovalRef, ): Promise<ResidentView>

/**
 * Change a resident's display name by compare-and-set on the charter revision. On success the next
 * revision, which repeats the current charter apart from the fields in `patch`, is appended with `approval`
 * and the record takes the new name in one transaction, so a second writer holding the old revision is refused.
 * Listeners receive `charter-amended`. A charter proposal based on the old revision becomes stale.
 * @param id - resident to rename.
 * @param name - new display name; surrounding whitespace is removed.
 * @param expectedRevision - the revision the caller read.
 * @param approval - optional human approval, verified and recorded when present.
 * @param patch - charter fields replaced by the same revision, judged as {@link ResidentService.amendCharter} judges them.
 * @returns the renamed resident at revision `expectedRevision + 1`.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is archived.
 * @throws CharterRevisionConflict when `expectedRevision` is not the current revision.
 * @throws ResidentInputInvalid when the name is blank.
 * @throws CharterApprovalRejected when the approval's principal is not a human editor of the persona page.
 * @throws CharterVerificationFailed when the approval cannot be checked.
 */
rename(id: ResidentId, name: string, expectedRevision: number, approval?: ApprovalRef, patch?: CharterPatch): Promise<ResidentView>

/**
 * Return the Agent of the resident's thread for a topic key. A stored thread
 * reopens on its existing Session. A new topic creates a Session with the
 * charter preset and the deployment default model. The
 * topic key fixes the thread kind: `main`, `triage:YYYY-MM-DD`,
 * `maintenance:YYYY-MM-DD`, or `work` for any other key. Concurrent calls for
 * one key receive the same Agent.
 * @param id - resident that owns the thread.
 * @param topic - topic key of the thread.
 * @returns the thread's Agent.
 * @throws ThreadTopicInvalid when the topic key names no valid thread.
 * @throws ResidentThreadsUnavailable when `agents`, `agentPresets`, or `agentDefaultModel` is not loaded.
 * @throws ResidentThreadsClosed when the resident plugin unloads.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is archived.
 * @throws ResidentAdmissionDenied when a registered admission or thread admission precondition refuses the resident.
 */
openThread(id: ResidentId, topic: TopicKey): Promise<Agent>

/**
 * Register a check consulted before a thread opens and before a bound Session is used.
 * The first denial wins. No registration leaves admission unchanged.
 * @param precondition - the check. An empty denial string is still a denial.
 * @param owner - the required owner this check stands for. Registering it satisfies the deployment's requirement
 *   until the registration is removed.
 * @returns a disposer that removes this registration.
 * @throws Error when the resident plugin has unloaded.
 */
registerAdmissionPrecondition(precondition: ResidentAdmissionPrecondition, owner?: ResidentAdmissionOwner): () => void

/**
 * Check required admission owners (`requireBudgetAdmission`, `requireWorkforceAdmission`) and every registered
 * admission precondition for a resident. Implemented by the resident registry; omitted only on partial test stubs
 * that do not enforce admission preconditions.
 * @param id - resident to check.
 * @returns the first denial reason, or `undefined` when every required owner is registered and every check allows the resident.
 */
denyAdmission?(id: ResidentId): string | undefined

/**
 * Register a check consulted only when a thread is opened or resumed through this service, including
 * daily triage threads. It does not refuse Session use, cancel a running turn, or gate maintenance
 * threads. The first denial wins. Use it for a reversible pause.
 * @param precondition - the check. An empty denial string is still a denial.
 * @returns a disposer that removes this registration.
 * @throws Error when the resident plugin has unloaded.
 */
registerThreadAdmissionPrecondition(precondition: ResidentAdmissionPrecondition): () => void

/**
 * Register the source of the role titles that `resident:identity` renders, such as the organization's
 * current role assignments. The first source in registration order that returns a list decides it,
 * and an empty list renders no role. With no answer, the charter's `role` is rendered when present.
 * @param source - returns a resident's current role titles, or `undefined` when it cannot answer for that resident.
 * @returns a disposer that removes the source. Calling it again has no effect.
 */
registerRoleTitles(source: ResidentRoleTitleSource): () => void

/**
 * Read the role titles the registered sources report for a resident.
 * @param residentId - resident to read.
 * @returns the first source's answer, or `undefined` when the charter's `role` applies.
 */
roleTitles(residentId: ResidentId): readonly string[] | undefined

/**
 * Read every stored thread record of one resident without opening or resuming an Agent.
 * @param id - resident whose threads to read.
 * @returns stored thread records, ordered by activity descending, then topic key.
 */
threads(id: ResidentId): readonly ResidentThreadRecord[]

/**
 * Register a reader for experiment identity carried on a queued user message.
 * The resident identity context asks readers in registration order and renders the first fields one returns.
 * @param reader - returns charter fields for a message, or `undefined` when that message has none.
 * @returns a disposer that removes the reader. Calling it again has no effect.
 */
registerIdentityMessage(reader: ResidentIdentityMessageReader): () => void

/**
 * Retire a resident. Its charter and revisions stay readable.
 * @param id - resident to retire.
 * @param approval - the human approval for retiring the resident, recorded as `archivedBy`.
 * @returns the archived resident.
 * @throws ResidentNotFound when no resident has that id.
 * @throws ResidentArchived when the resident is already archived.
 * @throws CharterApprovalRejected when the approval's principal is not a human editor of the persona page.
 * @throws CharterVerificationFailed when the approval cannot be checked.
 */
archive(id: ResidentId, approval: ApprovalRef): Promise<ResidentView>

/**
 * Apply a durable passing probation for a current resident enrollment.
 * @param id - resident whose Workforce probation passed.
 * @param settledAt - epoch milliseconds of the persisted passing transition.
 * @returns whether the change was applied, already effective, or no longer eligible.
 */
activateProbation(id: ResidentId, settledAt: number): Promise<ResidentProbationActivation>

/**
 * Restore an archived identity to `active` using its latest applied charter. Memory and Session associations stay intact.
 * No grants are restored; the caller must obtain fresh approvals before granting access.
 * Repeating the same approval and reason returns the restored identity without another change.
 * A later archive requires a new approval; its archive approval and previous reactivation approval cannot be reused.
 * @param id - archived resident to restore.
 * @param request - qualified human approval and nonblank reason.
 * @returns the restored resident, retaining its id and charter revision.
 * @throws ResidentReactivationFailed when validation or storage fails; an archived identity stays archived.
 */
reactivate(id: ResidentId, request: { readonly approvedBy: ApprovalRef; readonly reason: string }): Promise<ResidentView>

/**
 * Contribute answers about the objects charters name and about who may
 * approve. Provision, amendment, and archive fail with
 * `CharterVerificationFailed` while no resolver implements a check they need.
 * @param resolver - the checks the provider owns.
 * @returns a function that removes the resolver; calling it again has no effect.
 */
registerCharterResolver(resolver: CharterResolver): () => void

/**
 * Subscribe to durable resident changes.
 * @param listener - called once per change, in commit order.
 * @returns a function that removes the subscription; calling it again has no effect.
 */
onChange(listener: ResidentChangeListener): () => void
```

Types: [Agent](core.md)

Source: [`packages/experimental/resident/src/service.ts`](../../packages/experimental/resident/src/service.ts)

<a id="ctxresidenttoolpolicy--residenttoolpolicy"></a>

### `ctx.residentToolPolicy` — `ResidentToolPolicy`

Host registration available only when the Resident composition requires tool policy.

```ts cordis-catalog
/**
 * Install the policy delegate. An empty registration denies bound calls.
 * @param guard - synchronous authorization of a resolved body.
 * @param restrictions - the delegate's later checks of admitted definitions; without them those are refused.
 * @returns the disposer for this exact delegate.
 * @throws when the owner is closing or a delegate is already installed.
 */
register(guard: ResidentToolGuard, restrictions?: ResidentAdmissionRestrictions): () => void

/**
 * Admit exact definitions in one resident Session. An admission replaces the definition's plugin permission and
 * effect lease; freeze, archive, read isolation, and the delegate's other restrictions still apply, `open` is checked
 * at every call, and every other call is unaffected.
 * @param admission - Session, definitions, and use-time check.
 * @returns the disposer that withdraws this admission.
 * @throws when the owner is closing.
 */
admit(admission: ResidentToolAdmission): () => void

/**
 * Describe the admission that covers this definition for this Agent, open or not.
 * @param agent - calling Agent.
 * @param tool - resolved definition.
 * @returns the admitted facts, or undefined when no admission covers the exact Session and definition.
 */
admitted(agent: Agent, tool: Readonly<ToolDefinition>): ResidentAdmittedTool | undefined

/**
 * Check synchronously, while storing the effect of an admitted body, that the admission and the resident's
 * restrictions still allow it.
 * @param agent - calling Agent.
 * @param tool - admitted definition whose body is running.
 * @returns a denial reason, or undefined when the change may still be stored.
 */
recheck(agent: Agent, tool: Readonly<ToolDefinition>): string | undefined

/**
 * Report whether a resident could run admitted calls with this effect, before any turn limits.
 * @param resident - resident to check.
 * @param effect - what the calls do.
 * @returns false when the resident is frozen or its standing limits refuse every such call.
 */
permits(resident: ResidentId, effect: ToolEffect): boolean
```

Types: [Agent](core.md) · [ResidentAdmissionRestrictions](../../packages/experimental/resident/README.md#minimal-configuration) · [ResidentAdmittedTool](../../packages/experimental/resident/README.md#minimal-configuration) · [ResidentToolAdmission](../../packages/experimental/resident/README.md#minimal-configuration) · [ToolDefinition](tools.md) · [ToolEffect](tools.md)

Source: [`packages/experimental/resident/src/tool-policy.ts`](../../packages/experimental/resident/src/tool-policy.ts)

<a id="ctxresidenttriage--residenttriageservice"></a>

### `ctx.residentTriage` — `ResidentTriageService`

Host-only facility for the restricted Agent on a resident's daily triage Session.

```ts cordis-catalog
/**
 * Resolve a configured model before Duty starts accepting trigger events.
 * @param route - configured model and optional provider. A bare model uses the current default provider.
 * @returns the exact provider and model resolved by the LLM runtime.
 */
resolveModel(route: { readonly provider?: string; readonly model: string }): Promise<LlmCallConfig>

/**
 * Open or resume the same daily Session without mounting the ordinary Agent preset.
 * @param residentId - resident owning the daily thread.
 * @param day - calendar date of the triage batch in UTC.
 * @param request - cancellation, route, and worker setup for the restricted Agent.
 * @returns a restricted Agent handle. The caller releases it after the batch.
 */
openThread(residentId: ResidentId, day: string, request: ResidentTriageRequest): Promise<AgentHandle>
```

Types: [AgentHandle](core.md) · [LlmCallConfig](llm-streaming.md)

Source: [`packages/experimental/resident/src/service.ts`](../../packages/experimental/resident/src/service.ts)

<a id="resident-events"></a>

### `resident/*` events

<a id="residentcharter-attach--serial"></a>

#### `resident/charter-attach` — serial

A resident Agent thread starts. Listeners apply the charter sections they own and may follow later amendments. A rejected listener fails the thread start.

```ts cordis-catalog
/**
 * A resident Agent thread starts. Listeners apply the charter sections they own and may follow later amendments.
 * A rejected listener fails the thread start.
 * @mode serial
 * @param attachment - Agent, resident, and charter readers of the thread.
 */
'resident/charter-attach'(attachment: ResidentCharterAttachment): undefined | Promise<undefined>
```

Source: [`packages/experimental/resident/src/charter-attachment.ts`](../../packages/experimental/resident/src/charter-attachment.ts)
<!-- END GENERATED cordis-surface -->
