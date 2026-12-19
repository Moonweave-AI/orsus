/**
 * Service Definition for `ctx.memory`, a resident's valid-time fact memory and episode record. Providers such as
 * `memory-embedded` and `memory-pipeline` implement the abstract service; model tools and residents consume it.
 * @module @moonweaveai/orsus-experimental-memory
 */

import { Context, Service } from '@moonweaveai/cordis'
import type {
  CompileOptions,
  CompileQuery,
  ConsolidationOptions,
  ConsolidationReport,
  ConsolidationRunRecord,
  ConsolidationWindow,
  MaintenanceReport,
  MaintenanceRequest,
  MemoryActor,
  MemoryBackfillOptions,
  MemoryBackfillResult,
  MemoryBatchAction,
  MemoryBatchResult,
  MemoryBundle,
  MemoryClientAcl,
  MemoryClientAclUpdate,
  MemoryClientAnalytics,
  MemoryCommunity,
  MemoryEdge,
  MemoryEdgeQuery,
  MemoryEdgeWrite,
  MemoryEntityAlias,
  MemoryEntitySummary,
  MemoryEntitySummaryPatch,
  MemoryEntitySummaryQuery,
  MemoryEpisode,
  MemoryExtractionSource,
  MemoryEpisodeItem,
  MemoryEpisodeQuery,
  MemoryExtraction,
  MemoryExtractionReceipt,
  MemoryFact,
  MemoryFactHistory,
  MemoryFactUpdate,
  MemoryForgetFilter,
  MemoryGovernanceProposal,
  MemoryGovernanceQuery,
  MemoryGovernanceResolutionAction,
  MemoryItem,
  MemoryLifecycleEvent,
  MemoryLifecycleQuery,
  MemoryListQuery,
  MemoryNotes,
  MemoryPage,
  MemoryPageRequest,
  MemoryProcedure,
  MemoryReconciliationOutcome,
  MemoryScope,
  MemoryWorkSessionSource,
  MemoryWrite,
  NotesReceipt,
  NotesWrite,
  ProcedureOutcome,
  ProcedureQuery,
  ProcedureWrite,
  RecallQuery,
  RecallWithTraceResult,
  TurnExtractionInput,
  TurnExtractionResult,
} from './types.ts'
import type { ContextFormed } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { OrsusMemoryEngineService } from './engine-types.ts'
import type { FactId, MemoryEdgeId, ProcedureId, ResidentId } from './ids.ts'
import { MemoryError } from './errors.ts'
import { compileLayeredMemory, type LayeredMemoryCompileRequest } from './scope-resolver.ts'
import { defaultScopeForResident, resolveScopeChain } from './semantics.ts'

export * from './ids.ts'
export type * from './types.ts'
export type * from './engine-types.ts'
export { MemoryError } from './errors.ts'
export type { MemoryErrorCode, MemoryErrorOptions } from './errors.ts'
export {
  detectMemoryCommunities,
  filterEdgesAsOf,
  weightedLabelPropagation,
} from './communities.ts'
export type {
  BiTemporalEdgeLike,
  CommunityFactInput,
  CommunityGraphEdgeInput,
} from './communities.ts'
export {
  DEFAULT_LAYERED_MEMORY_COMPILE_DEFAULTS,
  compileLayeredMemory,
  extractSpaceIdFromCwd,
  formatCompiledMemoryPrompt,
  resolveCanonicalMemoryScopes,
  resolveLayeredMemoryCompileSpec,
} from './scope-resolver.ts'
export type {
  CanonicalMemoryScopeInput,
  CanonicalMemoryScopes,
  LayeredMemoryCompileDefaults,
  LayeredMemoryCompileRequest,
  LayeredMemoryCompiler,
  ResolvedLayeredMemoryCompileSpec,
} from './scope-resolver.ts'
export {
  comparePreferred,
  conflictPart,
  conflictingGroups,
  describeConflict,
  estimateTokens,
  packBundle,
  resolveCompile,
  selectEpisodes,
  selectProcedures,
} from './compile.ts'
export type { BundleInput } from './compile.ts'
export {
  DEFAULT_MMR_LAMBDA,
  DEFAULT_RRF_HALF_LIFE_DAYS,
  DEFAULT_RRF_K,
  DEFAULT_RRF_WEIGHTS,
  MEMORY_SCOPE_LAYERS,
  TRUST_LEVELS,
  compareListedFacts,
  compareRecallItems,
  defaultScopeForResident,
  ebbinghausBoost,
  exponentialDecay,
  formatActor,
  isCurrentAt,
  isSingleValuedRelation,
  isTrustAtLeast,
  leastTrusted,
  rerankWithMmr,
  resolveRecallQuery,
  resolveRrfFusionSpec,
  resolveScopeChain,
  rrfFuseScores,
  scopeKey,
  scoreFact,
  selectRecall,
  textSimilarity,
} from './semantics.ts'
export type {
  MmrCandidate,
  MmrOptions,
  ResolvedRrfFusionSpec,
  RrfCandidateInput,
  RrfFusionOptions,
} from './semantics.ts'

/** Facts read per page while {@link MemoryService.confirmFact} looks for its fact. */
const CONFIRM_SCAN_PAGE = 100

/**
 * Host-only verification of extraction evidence reconstructed from durable source records.
 * A positive result verifies storage, while the caller remains responsible for approving any action.
 */
export interface MemoryExtractionEvidence {
  /**
   * Verify the exact episode and atomic receipt for a previously committed extraction.
   * @param expected - original extraction reconstructed from the retained maintenance Session and job.
   * @returns whether the resident's exact extraction is durably stored. Missing, foreign, and unreceipted
   * episodes return false.
   * @throws {MemoryError} `MEMORY_EXTRACTION_INCONSISTENT` when a same-resident episode and receipt disagree
   * with the expected extraction or are malformed.
   */
  verifyCommittedExtraction(expected: MemoryExtraction): Promise<boolean>
}

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    /** Memory the Host recalled and logged ahead of a model request; never owner input. */
    'memory-recall': {
      readonly kind: 'memory-recall'
      /** `untrusted` when any recalled item is untrusted, otherwise `internal`. */
      readonly trust: 'internal' | 'untrusted'
    } & ContextFormed
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    memory: MemoryService
    memoryExtractionEvidence: MemoryExtractionEvidence
    /** Optional extended Orsus verified memory engine service (`OrsusMemoryEnginePlugin`). */
    memoryEngine?: OrsusMemoryEngineService | undefined
  }
}

/**
 * Abstract resident memory service. Subclass, implement the abstract methods, and load the subclass as a plugin; it
 * registers as `ctx.memory` (one provider per context).
 *
 * Facts carry a validity interval: a fact holds from `validFrom` inclusive until `invalidAt` exclusive. Invalidating
 * a fact sets `invalidAt` and keeps the row, so history stays readable and a wrong fact is withdrawn without
 * erasure. Every fact names the Session event it came from and carries a {@link Trust} level.
 *
 * Implementations must honor these semantics:
 * - {@link recall} evaluates facts at `asOf` (default: now) and never returns a fact with `validFrom > asOf` or
 *   `invalidAt <= asOf`. It also applies a knowledge cutoff, `recordedBy` (default: `asOf`): a fact the provider
 *   recorded after the cutoff is hidden, and an invalidation recorded after it is ignored, so an as-of query never
 *   sees later knowledge. Results follow the provider's relevance ranking. `untrusted` facts carry
 *   `untrustedMarker: true`, and `minTrust` removes less trusted facts.
 * - Recall and listing return only the addressed resident's facts. Facts never move between residents.
 * - {@link remember} never alters an existing statement. A write carrying `supersedes` invalidates the named fact at
 *   the new fact's `validFrom` in the same atomic step, and only when the new fact is at least as trusted as the
 *   named one.
 * - {@link invalidate} never deletes. It rejects with a {@link MemoryError} and changes nothing when the fact is
 *   unknown, already invalidated, addressed by an agent of another resident, or `at` precedes its `validFrom`.
 * - {@link correctFact} withdraws a currently valid fact of the addressed resident, rejecting missing, foreign,
 *   and inactive facts uniformly.
 * - {@link listCurrent} lists facts that hold now in the order of {@link compareListedFacts}.
 * - {@link remember} closes a current fact of the same `entity` and `predicate` that states something else, at the new
 *   fact's `validFrom`, only when the new fact is at least as trusted. Otherwise both stay current and
 *   {@link compile} reports the conflict.
 *
 * The service holds four kinds of memory: facts ({@link remember}, {@link recall}), episodes ({@link recordEpisode}),
 * procedures ({@link recordProcedure}), and notes ({@link snapshotNotes}). {@link compile} reads facts and episodes;
 * procedures and notes have their own reads.
 */
export abstract class MemoryService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'memory')
  }

  /**
   * Find facts relevant to a query, as they held at one instant.
   * @param query - resident, optional scope chain, text, optional entities, instant, limit, and minimum trust.
   * @returns at most `limit` items that hold at the resolved `asOf`, best first.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or an invalid `asOf`.
   */
  abstract recall(query: RecallQuery): Promise<readonly MemoryItem[]>

  /**
   * Recall relevant facts and return the full retrieval pipeline trace alongside them.
   * Providers that compute multi-stage graph/vector scores override this to report exact per-stage breakdowns.
   * @param query - recall request.
   * @returns ranked items and diagnostic trace metadata.
   */
  async recallWithTrace(query: RecallQuery): Promise<RecallWithTraceResult> {
    const started = Date.now()
    const items = await this.recall(query)
    const scopesSearched = resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    return {
      items,
      trace: {
        query: query.text,
        scopesSearched,
        seedEntities: [...(query.entities ?? [])],
        pprHops: 0,
        candidatesEvaluated: items.length,
        scoreBreakdown: items.map(item => ({
          factId: item.id,
          statement: item.statement,
          scopeLayer: item.scope?.layer ?? defaultScopeForResident(query.resident).layer,
          scopeId: item.scope?.id ?? defaultScopeForResident(query.resident).id,
          trust: item.trust,
          ppr: 0,
          fts: item.score,
          vector: 0,
          recency: 1,
          entityBonus: 0,
          trustWeight: item.untrustedMarker ? 0.3 : 1,
          total: item.score,
        })),
        contradictionsDetected: 0,
        tokenBudgetUsed: 0,
        tokenBudgetMax: 0,
        durationMs: Math.max(0, Date.now() - started),
      },
    }
  }

  /**
   * Compile what the resident knows about a query at one instant into a bundle within a token budget.
   * @param query - resident, text, optional entities, candidate limit, and minimum trust.
   * @param options - the instant to evaluate at (default: now) and the token budget.
   * @returns facts and episodes that fit the budget, the contradictions among the returned facts, and the least
   * trusted level present. Every member of a returned contradiction is among the facts.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or `tokenBudget`, an invalid `asOf`, or a
   * provider without compiled recall.
   */
  compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support compiled recall (resident "${query.resident}", budget ${options.tokenBudget})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Compile budgeted 5-layer memory across the canonical `session -> agent -> project -> space -> global` scope chain.
   * @param request - runtime identity coordinates, query text, limits, and token budget.
   * @returns compiled bundle packed within the budget alongside retrieval trace and contradictions.
   */
  compileLayered(request: LayeredMemoryCompileRequest): Promise<MemoryBundle> {
    return compileLayeredMemory(this, request)
  }

  /**
   * Store one fact.
   * @param write - the fact, its source event, and its trust level.
   * @returns the id of the stored fact.
   * @throws {MemoryError} when `supersedes` cannot be invalidated at `validFrom` (`MEMORY_FACT_NOT_FOUND`,
   * `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or `MEMORY_FORBIDDEN` for another resident's fact, or
   * for a `supersedes` target more trusted than the write); no fact is stored.
   */
  abstract remember(write: MemoryWrite): Promise<FactId>

  /**
   * Withdraw a fact from recall at an instant, keeping its history.
   * @param id - the fact to invalidate.
   * @param at - the first instant at which the fact no longer holds; it may be in the past or the future.
   * @param reason - why the fact is withdrawn, recorded with the invalidation.
   * @param actor - who withdraws it, recorded with the invalidation.
   * @returns after the invalidation is durable.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND`, `MEMORY_FACT_ALREADY_INVALID`, `MEMORY_INVALID_INTERVAL`, or
   * `MEMORY_FORBIDDEN`; no fact changes.
   */
  abstract invalidate(id: FactId, at: Date, reason: string, actor: MemoryActor): Promise<void>

  /**
   * Withdraw one resident's currently valid fact from recall, enforcing resident fact ownership.
   * @param resident - resident that owns the fact.
   * @param fact - fact id to invalidate.
   * @param at - first instant at which the fact no longer holds.
   * @param reason - why the fact is withdrawn, recorded with the invalidation.
   * @param actor - who withdraws it, recorded with the invalidation.
   * @param scopes - scopes authorized for this withdrawal. Omit for resident ownership.
   * @returns after the invalidation is durable.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, belongs to another resident, or is inactive.
   */
  abstract correctFact(
    resident: ResidentId,
    fact: FactId,
    at: Date,
    reason: string,
    actor: MemoryActor,
    scopes?: readonly MemoryScope[],
  ): Promise<void>

  /**
   * Raise one currently valid fact to `verified` after a human confirmed it. The fact is replaced, at `at` (clamped
   * to at least the fact's `validFrom` so clock skew cannot reject an approval), by a copy with the same statement,
   * entities, and source whose trust is `verified`; the original keeps its history.
   * @param resident - resident that owns the fact.
   * @param fact - fact id to confirm.
   * @param at - requested instant at which the verified copy holds; clamped to at least the fact's `validFrom`.
   * @param scopes - scopes authorized for confirmation. An empty list admits no facts.
   * @returns the id of the verified copy.
   * @throws {MemoryError} `MEMORY_FACT_NOT_FOUND` when the fact is missing, belongs to another resident, or is not
   * current; `MEMORY_INVALID_REQUEST` when `at` is an invalid date or the fact has a scheduled end (`invalidAt` in the
   * future), which a verified copy could not keep. Nothing changes.
   */
  async confirmFact(resident: ResidentId, fact: FactId, at: Date, scopes?: readonly MemoryScope[]): Promise<FactId> {
    if (Number.isNaN(at.getTime())) {
      throw new MemoryError('memory: the confirmation time is an invalid date', 'MEMORY_INVALID_REQUEST', { fact })
    }
    let after: FactId | undefined
    for (;;) {
      const page = await this.listCurrent(resident, { limit: CONFIRM_SCAN_PAGE, ...after === undefined ? {} : { after } })
      const found = page.items.find(item => item.id === fact)
      if (found !== undefined) {
        const target = found.scope ?? defaultScopeForResident(resident)
        if (scopes !== undefined && !scopes.some(scope => scope.layer === target.layer && scope.id === target.id)) {
          throw new MemoryError('The fact is unavailable.', 'MEMORY_FACT_NOT_FOUND', { fact })
        }
        if (found.invalidAt !== undefined) {
          throw new MemoryError(
            `memory: fact ${fact} has a scheduled end, so it cannot be confirmed; let it expire or correct it`,
            'MEMORY_INVALID_REQUEST', { fact },
          )
        }
        const effectiveAt = at.getTime() < found.validFrom.getTime() ? found.validFrom : at
        return this.remember({
          resident,
          ...found.scope === undefined ? {} : { scope: found.scope },
          ...found.kind === undefined ? {} : { kind: found.kind },
          ...found.pinned === undefined ? {} : { pinned: found.pinned },
          ...found.tags === undefined ? {} : { tags: found.tags },
          ...found.metadata === undefined ? {} : { metadata: found.metadata },
          statement: found.statement,
          entities: found.entities,
          ...found.entity === undefined ? {} : { entity: found.entity },
          ...found.predicate === undefined ? {} : { predicate: found.predicate },
          validFrom: effectiveAt,
          source: found.source,
          trust: 'verified',
          supersedes: fact,
        })
      }
      if (page.next === undefined) {
        throw new MemoryError(`memory: fact ${fact} for resident "${resident}" is missing, belongs to another resident, or is inactive`, 'MEMORY_FACT_NOT_FOUND', { fact })
      }
      after = page.next
    }
  }

  /**
   * Merge duplicates, invalidate contradicted facts, decay unused facts, promote high-utility items, and refresh the self-summary.
   * @param resident - whose memory to consolidate.
   * @param window - the creation-time range of facts and episodes to examine.
   * @param options - optional scope and promotion settings for sleep-time consolidation.
   * @returns what the pass changed.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the window is empty or reversed.
   */
  abstract consolidate(
    resident: ResidentId,
    window: ConsolidationWindow,
    options?: ConsolidationOptions,
  ): Promise<ConsolidationReport>

  /**
   * List the facts that hold now.
   * @param resident - whose facts to list.
   * @param page - page size and continuation.
   * @returns one page ordered by {@link compareListedFacts}.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit`; `MEMORY_FACT_NOT_FOUND` for an unknown
   * `after`.
   */
  abstract listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>>

  /**
   * Check one resident's fact at the provider's current time without changing memory.
   * @param resident - resident whose fact may be checked.
   * @param fact - the exact fact id.
   * @returns true when the fact belongs to the resident and holds at the sampled time; false for a missing,
   * foreign, future, or invalid fact.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support exact current-fact lookup.
   */
  hasCurrentFact(resident: ResidentId, fact: FactId): Promise<boolean> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support exact current-fact lookup for resident "${resident}"`,
      'MEMORY_INVALID_REQUEST', { fact },
    ))
  }

  /**
   * Record the summary of a Session event range.
   * @param episode - the resident, the Session range, the summary, and the extracted commitments.
   * @returns after the episode is durable.
   */
  abstract recordEpisode(episode: MemoryEpisode): Promise<void>
  /** Whether this provider can durably receipt replay-safe extractions. */
  readonly supportsExtraction: boolean = false

  /** Whether the provider indexes original Resident work events separately from derived claims. */
  readonly supportsSourceBackedExtraction: boolean = false

  /**
   * Publish original durable work events in the owning Resident's private memory before extraction.
   * @param resident - owner established by the Host's retained work thread.
   * @param session - original Session whose authoritative events were read.
   * @param sources - eligible original events in Session sequence order.
   * @param projectSources - queue normal memory derivation when no other writer owns this Session range.
   * @returns after the events are independently available for source retrieval or excluded by deletion.
   */
  adoptWorkSessionSources?(
    resident: ResidentId, session: SessionId, sources: readonly MemoryWorkSessionSource[], projectSources: boolean,
  ): Promise<void>

  /**
   * Start the normal source projection worker using the Host's current Resident authority.
   * @param residents - returns the currently admitted Resident owners for their private namespaces.
   * @returns a disposer that retires the worker and waits for its claimed step before dependency teardown.
   */
  registerWorkSourceProjection?(residents: () => readonly ResidentId[]): () => Promise<void>

  /**
   * Publish the original text of one completed conversation turn in `scope` and queue normal memory derivation for it.
   * The provider derives facts from the published text later, in the same scope.
   * @param scope - scope that owns the published text and the facts derived from it.
   * @param session - Session whose committed events supplied the sources.
   * @param sources - the turn's eligible user and assistant events in Session sequence order.
   * @returns after the sources are durable or excluded by an earlier deletion.
   */
  retainConversationTurn?(scope: MemoryScope, session: SessionId, sources: readonly MemoryExtractionSource[]): Promise<void>


  /**
   * Confirm an episode and its facts under a stable extraction key. A matching retry resumes an
   * interrupted commit or returns its receipt. A changed input or withdrawn original evidence is refused.
   * Providers can publish source-backed records individually before issuing the receipt.
   * @param extraction - the validated source range, episode, facts and original sources when supported.
   * @returns the original or newly committed receipt.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider cannot commit extractions or the key conflicts.
   */
  commitExtraction(extraction: MemoryExtraction): Promise<MemoryExtractionReceipt> {
    return Promise.reject(new MemoryError(
      `memory: the provider cannot commit extraction "${extraction.id}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Store the agent's notes file as it stands. A snapshot identical to the resident's latest one adds no row.
   * @param notes - the resident, complete file text, and the instant it was read.
   * @returns the snapshot id and whether a row was added.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for an invalid date, text over the provider's limit, or a provider
   * without notes.
   */
  snapshotNotes(notes: NotesWrite): Promise<NotesReceipt> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support notes snapshots for resident "${notes.resident}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Read the notes snapshot that was current at an instant.
   * @param resident - whose notes.
   * @param asOf - instant to evaluate; the snapshot with the latest `takenAt` not after it.
   * @returns the snapshot, or undefined when none was taken by then.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for an invalid date or a provider without notes.
   */
  latestNotes(resident: ResidentId, asOf: Date): Promise<MemoryNotes | undefined> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support notes snapshots (resident "${resident}", as of ${asOf.getTime()})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Remember that a learned skill handles a situation.
   * @param write - resident, unique name, skill link, and origin.
   * @returns the id of the stored procedure.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the resident already has a procedure of that name or the
   * provider has no procedures.
   */
  recordProcedure(write: ProcedureWrite): Promise<ProcedureId> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support procedures for resident "${write.resident}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Count one use of a procedure's skill.
   * @param resident - resident that owns the procedure.
   * @param procedure - the procedure used.
   * @param outcome - whether the skill did its job.
   * @param at - when the use ended.
   * @returns after the count is durable.
   * @throws {MemoryError} `MEMORY_PROCEDURE_NOT_FOUND` when the procedure is unknown or another resident's;
   * `MEMORY_INVALID_REQUEST` for an invalid date or a provider without procedures.
   */
  recordProcedureOutcome(resident: ResidentId, procedure: ProcedureId, outcome: ProcedureOutcome, at: Date): Promise<void> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support procedures (resident "${resident}", ${procedure} ${outcome} at ${at.getTime()})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * List a resident's procedures, most recently used first, then most recently recorded.
   * @param resident - whose procedures.
   * @param query - size and optional skill filter.
   * @returns at most `limit` procedures.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` for a non-positive `limit` or a provider without procedures.
   */
  listProcedures(resident: ResidentId, query: ProcedureQuery): Promise<readonly MemoryProcedure[]> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support procedures (resident "${resident}", limit ${query.limit})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Run one idle-time pass: snapshot the notes when given, then consolidate everything since the resident's previous
   * pass. A scheduler such as a heartbeat calls this; the provider's own nightly job is the fallback when none does.
   * @param request - resident, window end, and optional notes.
   * @returns the consolidation report and the notes receipt.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when `at` does not follow the previous pass or the provider has no
   * maintenance pass.
   */
  maintain(request: MaintenanceRequest): Promise<MaintenanceReport> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support maintenance passes for resident "${request.resident}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Record a bi-temporal entity-relation edge in the memory knowledge graph.
   * @param write - edge endpoints, relation label, optional fact link, weight, and valid interval.
   * @returns the created edge id.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support graph edges.
   */
  recordEdge(write: MemoryEdgeWrite): Promise<MemoryEdgeId> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support knowledge graph edges for resident "${write.resident}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * List bi-temporal entity-relation edges matching the requested scope and filter.
   * @param resident - resident scope fallback.
   * @param query - scope filter, optional entity filter, history flag, and limit.
   * @returns matching graph edges ordered newest first.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support graph edges.
   */
  listEdges(resident: ResidentId, query: MemoryEdgeQuery): Promise<readonly MemoryEdge[]> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support knowledge graph edges (resident "${resident}", limit ${query.limit})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * List stored episodes in reverse chronological order.
   * @param resident - resident scope fallback.
   * @param query - scope filter and maximum count.
   * @returns matching episodes ordered newest first.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support episode listing.
   */
  listEpisodes(resident: ResidentId, query: MemoryEpisodeQuery): Promise<readonly MemoryEpisodeItem[]> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support episode listing (resident "${resident}", limit ${query.limit})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * List facts across scope layers, kinds, search terms, and optional archived history.
   * @param query - resident, scope filters, search text, archive toggle, and pagination.
   * @returns one page of matching facts.
   */
  listFacts(query: MemoryListQuery): Promise<MemoryPage<MemoryFact>> {
    return this.listCurrent(query.resident, {
      limit: query.limit,
      ...(query.after === undefined ? {} : { after: query.after }),
    })
  }

  /**
   * Update a fact by creating a superseding version that preserves full valid-time history.
   * @param resident - owner resident.
   * @param fact - fact id to supersede.
   * @param update - updated statement, entities, kind, or scope.
   * @returns id of the superseding fact.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support inline updates.
   */
  updateFact(resident: ResidentId, fact: FactId, update: MemoryFactUpdate): Promise<FactId> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support updating fact ${fact} for resident "${resident}" (${update.statement.length} chars)`,
      'MEMORY_INVALID_REQUEST',
      { fact },
    ))
  }

  /**
   * Pin or unpin a stored fact for priority visibility.
   * @param resident - owning Resident or authorized scope anchor.
   * @param fact - fact id to toggle.
   * @param pinned - desired pinned flag.
   * @param _scopes - scopes authorized for pinning or unpinning. Omit for resident ownership.
   * @returns after the flag is persisted.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support pinning.
   */
  setFactPinned(resident: ResidentId, fact: FactId, pinned: boolean, _scopes?: readonly MemoryScope[]): Promise<void> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support pinning fact ${fact} (${String(pinned)}) for resident "${resident}"`,
      'MEMORY_INVALID_REQUEST',
      { fact },
    ))
  }

  /**
   * Restore a soft-archived or invalidated fact by recording an active copy linked to its original source.
   * @param resident - owning Resident or authorized scope anchor.
   * @param fact - archived fact id to restore.
   * @param at - instant the restored copy holds from.
   * @param _scopes - scopes authorized for restoration. Omit for resident ownership.
   * @returns id of the restored active fact.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support restoration.
   */
  restoreFact(resident: ResidentId, fact: FactId, at: Date, _scopes?: readonly MemoryScope[]): Promise<FactId> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support restoring fact ${fact} at ${at.getTime()} for resident "${resident}"`,
      'MEMORY_INVALID_REQUEST',
      { fact },
    ))
  }

  /**
   * Resolve a contradiction by keeping one winning fact and invalidating its conflicting siblings.
   * @param resident - owner resident.
   * @param winnerFactId - chosen surviving fact.
   * @param loserFactIds - conflicting facts to withdraw.
   * @param at - invalidation instant.
   * @param actor - actor recording the resolution.
   * @param _scopes - scopes authorized for the winner and every loser. Omit for resident ownership.
   * @returns after the resolution is committed.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support conflict resolution.
   */
  resolveContradiction(
    resident: ResidentId,
    winnerFactId: FactId,
    loserFactIds: readonly FactId[],
    at: Date,
    actor: MemoryActor,
    _scopes?: readonly MemoryScope[],
  ): Promise<void> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support contradiction resolution (${winnerFactId} vs ${loserFactIds.length} at ${at.getTime()} by ${actor.kind}) for resident "${resident}"`,
      'MEMORY_INVALID_REQUEST',
      { fact: winnerFactId },
    ))
  }

  /**
   * List persisted sleep-time consolidation run records newest first.
   * @param resident - owner resident.
   * @param limit - maximum records to return.
   * @param scope - optional scope filter.
   * @returns audit records of completed consolidation runs.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not persist consolidation logs.
   */
  listConsolidationRuns(
    resident: ResidentId,
    limit: number,
    scope?: MemoryScope,
  ): Promise<readonly ConsolidationRunRecord[]> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support consolidation run logs (resident "${resident}", limit ${limit}, scope ${scope?.layer ?? 'default'})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Deterministically extract high-signal preferences, decisions, entity-relation edges, procedures, and episodic
   * summaries from one completed conversation turn without duplicating existing facts.
   * @param input - completed turn messages and scope metadata.
   * @returns receipt naming every newly written record and duplicate skip count.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support turn extraction.
   */
  extractFromTurn(input: TurnExtractionInput): Promise<TurnExtractionResult> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support automatic turn extraction for resident "${input.resident}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Persist a candidate fact through explicit deterministic `ADD | UPDATE | DELETE | NOOP` reconciliation.
   * Providers supporting Mem0 / Mnemosyne lifecycle semantics override this method; the default delegates to
   * {@link remember} as an `ADD` operation. Explicit targets must be active in the write scope; shared-scope
   * providers may reconcile other contributors, while private agent/session targets require the same resident.
   * Weaker candidates cannot replace or retract more trusted facts; protected targets may queue proposals.
   * @param write - candidate fact write with optional conflict metadata, retraction flag, and client attribution.
   * @returns reconciliation decision naming affected fact or queued governance proposal ids.
   */
  async recordFact(write: MemoryWrite): Promise<MemoryReconciliationOutcome> {
    const factId = await this.remember(write)
    return { operation: 'ADD', factId }
  }

  /**
   * Toggle OpenMemory `Paused` state on one stored fact. Paused facts remain persisted and visible in Explorer
   * listings, while recall and prompt compilation strictly exclude them.
   * @param resident - owning Resident or authorized scope anchor.
   * @param fact - fact id to pause or resume.
   * @param paused - true to pause prompt injection and recall; false to resume.
   * @param clientId - optional harness/client attribution id (defaults to `'orsus'`).
   * @param scopes - scopes explicitly authorized for this mutation by the Host caller. Omit for the owner's scope.
   * @returns after the state change and audit event are persisted.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support pausing facts.
   */
  pauseFact(
    resident: ResidentId, fact: FactId, paused: boolean, clientId?: string, scopes?: readonly MemoryScope[],
  ): Promise<void> {
    return Promise.reject(new MemoryError(
      `memory: cannot pause or resume fact ${fact} (${String(paused)}) for "${resident}" in ${scopes?.length ?? 1} scope(s) as ${clientId ?? 'orsus'}`,
      'MEMORY_INVALID_REQUEST',
      { fact },
    ))
  }

  /**
   * List persisted lifecycle audit events (`ADD | UPDATE | DELETE | NOOP | PAUSE | RESUME | RECALL`) newest first.
   * @param query - optional scope, space, client, operation filters and limit.
   * @returns matching lifecycle events.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not persist lifecycle logs.
   */
  listLifecycleEvents(query: MemoryLifecycleQuery): Promise<readonly MemoryLifecycleEvent[]> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support lifecycle event queries (limit ${query.limit})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Compute per-client / harness access and mutation counts from persisted lifecycle events.
   * @param query - optional scope, space, and client filters.
   * @returns analytics rows ordered by total events descending.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not persist lifecycle analytics.
   */
  getClientAccessAnalytics(
    query?: Omit<MemoryLifecycleQuery, 'limit' | 'operation'>,
  ): Promise<readonly MemoryClientAnalytics[]> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support client access analytics (client ${query?.clientId ?? 'all'})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * List persisted Mnemosyne governance proposals (for example protected-fact update proposals).
   * @param query - optional scope, space, status filter, and limit.
   * @returns matching governance proposals newest first.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not persist governance proposals.
   */
  listGovernanceProposals(query: MemoryGovernanceQuery): Promise<readonly MemoryGovernanceProposal[]> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support governance proposal queries (limit ${query.limit})`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * Resolve a pending governance proposal (`approve`, `keep-existing`, or `reject`).
   * @param resident - owner resident.
   * @param proposalId - governance proposal id.
   * @param action - human decision.
   * @param actor - actor recording the decision.
   * @param at - resolution instant.
   * @returns the newly created active fact id when `approve` supersedes a protected fact, otherwise `undefined`.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support governance resolution.
   */
  resolveGovernanceProposal(
    resident: ResidentId,
    proposalId: string,
    action: MemoryGovernanceResolutionAction,
    actor: MemoryActor,
    at: Date,
  ): Promise<FactId | undefined> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support resolving governance proposal ${proposalId} (${action} by ${actor.kind} at ${at.getTime()}) for resident "${resident}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * List incrementally maintained Zep-style narrative summaries for entities in the requested scopes.
   * Providers without entity summary storage return an empty array.
   * @param _query - optional scope filter and maximum count.
   * @returns entity summaries ordered by mention count and freshness.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation returns empty array asynchronously
  async listEntitySummaries(_query?: MemoryEntitySummaryQuery): Promise<readonly MemoryEntitySummary[]> {
    return []
  }

  /**
   * Sync host-authorized workspace sources on explicit request.
   * Providers without workspace ingestion return a zero-count summary.
   * @param _options - Space, verified caller, authorized source stream and cancellation.
   * @returns summary counts of ingested records and skipped watermarks.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation returns empty summary asynchronously
  async backfillWorkspaceMemory(_options?: MemoryBackfillOptions): Promise<MemoryBackfillResult> {
    return {
      processedSources: 0,
      ingestedFacts: 0,
      ingestedEdges: 0,
      ingestedEpisodes: 0,
      updatedEntities: 0,
      skippedWatermarks: 0,
    }
  }

  /**
   * Check whether at least one workspace ingestion watermark has been recorded.
   * @param _spaceId - limit the check to shared workspace evidence for this Space.
   * @returns true when workspace evidence has been recorded.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation returns false asynchronously
  async hasIngestionWatermarks(_spaceId?: string): Promise<boolean> {
    return false
  }

  /**
   * Read authorized versions and lifecycle events for one fact. Every traversed version must be readable;
   * inaccessible roots return empty history. Providers may bound chain depth and event count.
   * @param _resident - private-fact owner; also restricts shared facts when scopes are absent.
   * @param factId - target fact id.
   * @param _scopes - caller-authorized scopes; empty admits none. Shared scopes may include other contributors.
   * @returns ordered readable versions and associated lifecycle events, excluding unauthorized chain references.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation returns an empty history record
  async getFactHistory(_resident: ResidentId, factId: FactId, _scopes?: readonly MemoryScope[]): Promise<MemoryFactHistory> {
    return { factId, versions: [], lifecycleEvents: [] }
  }

  /**
   * Apply a bulk lifecycle action (`pause`, `resume`, `pin`, `unpin`, `forget`, `restore`, `verify`) to multiple facts.
   * @param resident - owner resident context.
   * @param factIds - fact ids to mutate.
   * @param action - bulk action to apply.
   * @param actor - actor recorded on invalidation or audit events.
   * @param at - operation instant.
   * @param reason - optional withdrawal reason when `action` is `'forget'`.
   * @param scopes - scopes authorized for each action. Omit for resident ownership.
   * @returns lists of succeeded and failed fact ids.
   */
  async batchMutateFacts(
    resident: ResidentId,
    factIds: readonly FactId[],
    action: MemoryBatchAction,
    actor: MemoryActor,
    at: Date,
    reason?: string,
    scopes?: readonly MemoryScope[],
  ): Promise<MemoryBatchResult> {
    const succeeded: FactId[] = []
    const failed: { readonly factId: FactId; readonly reason: string }[] = []
    for (const factId of factIds) {
      try {
        switch (action) {
          case 'pause':
            await this.pauseFact(resident, factId, true, undefined, scopes)
            break
          case 'resume':
            await this.pauseFact(resident, factId, false, undefined, scopes)
            break
          case 'pin':
            await this.setFactPinned(resident, factId, true, scopes)
            break
          case 'unpin':
            await this.setFactPinned(resident, factId, false, scopes)
            break
          case 'forget':
            await this.correctFact(resident, factId, at, reason ?? 'Batch archived', actor, scopes)
            break
          case 'restore':
            await this.restoreFact(resident, factId, at, scopes)
            break
          case 'verify':
            await this.confirmFact(resident, factId, at, scopes)
            break
        }
        succeeded.push(factId)
      } catch (error: unknown) {
        failed.push({ factId, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    return { succeeded, failed }
  }

  /**
   * Soft-archive active facts matching a filter (entity, source session, client, or cutoff time).
   * @param _resident - owner resident context.
   * @param _filter - selective forgetting criteria.
   * @param _actor - actor recorded on invalidation.
   * @param _at - invalidation instant.
   * @returns number of facts soft-archived.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation is a no-op
  async forgetByFilter(
    _resident: ResidentId,
    _filter: MemoryForgetFilter,
    _actor: MemoryActor,
    _at: Date,
  ): Promise<number> {
    return 0
  }

  /**
   * Merge one or more entity aliases into a canonical entity name within a scope.
   * @param _scopeId - target Space or scope id.
   * @param _canonicalName - surviving canonical entity display name.
   * @param _aliasNames - duplicate or variant entity names to merge.
   * @returns count of rewritten entity/edge references.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation is a no-op
  async mergeEntities(
    _scopeId: string,
    _canonicalName: string,
    _aliasNames: readonly string[],
  ): Promise<number> {
    return 0
  }

  /**
   * List persisted entity aliases within one scope.
   * @param _scopeId - target Space or scope id.
   * @returns alias records mapping variants to canonical entity names.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation returns empty array
  async listEntityAliases(_scopeId: string): Promise<readonly MemoryEntityAlias[]> {
    return []
  }

  /**
   * Update or create an entity's Zep-style narrative profile summary and type.
   * @param scopeId - target Space or scope id.
   * @param entityName - entity display name.
   * @param patch - updated entity type and/or narrative summary.
   * @returns updated entity summary record.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation echoes the updated summary
  async updateEntitySummary(
    scopeId: string,
    entityName: string,
    patch: MemoryEntitySummaryPatch,
  ): Promise<MemoryEntitySummary> {
    return {
      scopeId,
      entityName,
      entityType: patch.entityType ?? 'concept',
      summary: patch.summary ?? '',
      mentionCount: 1,
      updatedAt: new Date().toISOString(),
    }
  }

  /**
   * Non-destructively invalidate one bi-temporal knowledge graph edge.
   * @param resident - owner resident context.
   * @param edgeId - edge id to invalidate.
   * @param at - invalidation instant.
   * @param reason - optional reason note.
   * @param _scopes - scopes already authorized by the caller. Providers default to the resident's agent scope.
   * @throws {MemoryError} `MEMORY_INVALID_REQUEST` when the provider does not support edge invalidation.
   */
  invalidateEdge(resident: ResidentId, edgeId: MemoryEdgeId, at: Date, reason?: string, _scopes?: readonly MemoryScope[]): Promise<void> {
    return Promise.reject(new MemoryError(
      `memory: the provider does not support invalidating edge ${edgeId} at ${at.getTime()} (${reason ?? 'none'}) for resident "${resident}"`,
      'MEMORY_INVALID_REQUEST',
    ))
  }

  /**
   * List OpenMemory per-client access control policies.
   * @returns configured client ACL entries.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation returns empty array
  async listClientAcls(): Promise<readonly MemoryClientAcl[]> {
    return []
  }

  /**
   * Create or update an OpenMemory per-client access control policy.
   * @param clientId - harness or MCP client identifier.
   * @param update - pause/read/write/layer permissions.
   * @returns persisted client ACL entry.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation echoes default ACL
  async setClientAcl(clientId: string, update: MemoryClientAclUpdate): Promise<MemoryClientAcl> {
    return {
      clientId,
      paused: update.paused ?? false,
      canRead: update.canRead ?? true,
      canWrite: update.canWrite ?? true,
      ...(update.allowedLayers === undefined ? {} : { allowedLayers: update.allowedLayers }),
      updatedAt: new Date().toISOString(),
    }
  }

  /**
   * List persisted Zep/Graphiti community clusters when supported by the provider.
   * @param _scopeKey - optional scope key filter.
   * @returns stored semantic community summaries.
   */
  // oxlint-disable-next-line typescript/require-await -- base implementation returns empty array
  async listCommunities(_scopeKey?: string): Promise<readonly MemoryCommunity[]> {
    return []
  }
}
