/** Knowledge questions for one verified Space member. Retrieval stays off the model-visible surface. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import {
  FactId,
  MemoryEdgeId,
  MemoryError,
  ResidentId,
  compileLayeredMemory,
  conflictingGroups,
  defaultScopeForResident,
  describeConflict,
  detectMemoryCommunities,
  estimateTokens,
  resolveCanonicalMemoryScopes,
  type ConsolidationOptions,
  type ConsolidationRunRecord,
  type EngineBitemporalFactVersion,
  type EngineBitemporalHistoryResult,
  type EngineConflictItem,
  type EngineDeletionClosureReceipt,
  type EngineMentalModelItem,
  type EngineMentalModelKind,
  type EngineProceduralSkillItem,
  type EngineSourceCitation,
  type EngineStatusSnapshot,
  type MemoryClientAcl,
  type MemoryClientAnalytics,
  type MemoryEdge,
  type MemoryEntityAlias,
  type MemoryEntitySummary,
  type MemoryEpisodeItem,
  type MemoryFact,
  type MemoryGovernanceProposal,
  type MemoryGovernanceResolutionAction,
  type MemoryItem,
  type MemoryLifecycleEvent,
  type MemoryPage,
  type MemoryProcedure,
  type MemoryRelationLink,
  type MemoryScope,
} from '@moonweaveai/orsus-experimental-memory'
import type {} from '@moonweaveai/orsus-experimental-memory'
import type { ResidentView } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import type {} from '@moonweaveai/orsus-experimental-space-peer-auth'
import type {} from '@moonweaveai/orsus-experimental-workforce'
import { SessionId } from '@moonweaveai/orsus-session'
import type {} from '@moonweaveai/orsus-session'
import { SessionQueryError, type SessionSearchHit } from '@moonweaveai/orsus-session-query'
import { SpaceStateError } from '@moonweaveai/orsus-space'
import type {} from '@moonweaveai/orsus-space'
import { contentReferenceLink } from '@moonweaveai/orsus-space/references'
import { extractEmbeddedObjectReference, formatCleanMemoryText, isOpaqueIdentifier } from './text-sanitize.ts'
import { Remote, RemoteError, TypertRemoteService, type PeerScope, type RemoteErrorDetailsMap } from '@moonweaveai/orsus-typert-protocol'
import z from '@moonweaveai/schemastery'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { knowledgeDomain } from './storage.ts'
import type {
  KnowledgeAnswer,
  KnowledgeAskRequest,
  KnowledgeCitation,
  KnowledgeConfig,
  KnowledgeTaskRequest,
  KnowledgeThreadRequest,
  KnowledgeWriteResult,
  MemoryExplorerBackfillRequest,
  MemoryExplorerBackfillResult,
  MemoryExplorerBackupRequest,
  MemoryExplorerBackupResult,
  MemoryExplorerBatchAction,
  MemoryExplorerBatchRequest,
  MemoryExplorerBatchResult,
  MemoryExplorerClientAcl,
  MemoryExplorerClientAnalytics,
  MemoryExplorerCommunity,
  MemoryExplorerConsolidateRequest,
  MemoryExplorerConsolidateResult,
  MemoryExplorerConsolidationRun,
  MemoryExplorerContradiction,
  MemoryExplorerCreateEdgeRequest,
  MemoryExplorerCreateRequest,
  MemoryExplorerDeletionReceipt,
  MemoryExplorerDoctorRemediationAction,
  MemoryExplorerDoctorReport,
  MemoryExplorerEdge,
  MemoryExplorerEmptyRequest,
  MemoryExplorerEngineStatus,
  MemoryExplorerEntityAlias,
  MemoryExplorerEntitySummary,
  MemoryExplorerEnvironmentFingerprint,
  MemoryExplorerEpisode,
  MemoryExplorerExportRequest,
  MemoryExplorerExportResult,
  MemoryExplorerFact,
  MemoryExplorerFactHistoryResult,
  MemoryExplorerFactRequest,
  MemoryExplorerFlushSessionRequest,
  MemoryExplorerFlushSessionResult,
  MemoryExplorerForgetRequest,
  MemoryExplorerForgetSourceRequest,
  MemoryExplorerGovernanceItem,
  MemoryExplorerGraphQueryRequest,
  MemoryExplorerGraphQueryResult,
  MemoryExplorerInvalidateEdgeRequest,
  MemoryExplorerKind,
  MemoryExplorerLayer,
  MemoryExplorerLayerFilter,
  MemoryExplorerLifecycleEvent,
  MemoryExplorerListMentalModelsRequest,
  MemoryExplorerListMentalModelsResult,
  MemoryExplorerListRequest,
  MemoryExplorerLlmRoleOverrides,
  MemoryExplorerLocalModelActionRequest,
  MemoryExplorerMentalModel,
  MemoryExplorerMergeEntitiesRequest,
  MemoryExplorerMergeEntitiesResult,
  MemoryExplorerMutationResult,
  MemoryExplorerPauseRequest,
  MemoryExplorerPinRequest,
  MemoryExplorerPostgresSslMode,
  MemoryExplorerProceduralSkill,
  MemoryExplorerProcedure,
  MemoryExplorerReindexStatus,
  MemoryExplorerRepairEngineRequest,
  MemoryExplorerResolveConflictRequest,
  MemoryExplorerResolveGovernanceRequest,
  MemoryExplorerRestoreRequest,
  MemoryExplorerRestoreResult,
  MemoryExplorerReviewProcedureRequest,
  MemoryExplorerSetClientAclRequest,
  MemoryExplorerSnapshot,
  MemoryExplorerSourceCitation,
  MemoryExplorerTestPostgresRequest,
  MemoryExplorerTestPostgresResult,
  MemoryExplorerTraceRequest,
  MemoryExplorerTraceResult,
  MemoryExplorerTriggerReflectRequest,
  MemoryExplorerTriggerReflectResult,
  MemoryExplorerTrust,
  MemoryExplorerUpdateEngineSettingsRequest,
  MemoryExplorerUpdateEntityRequest,
  MemoryExplorerUpdateRequest,
  MemoryExplorerVault,
} from './types.ts'
import { publicationTitles, type KnowledgePublicationLanguage } from './publication-locales.ts'

/** Positive integer limits. Omitted fields use the defaults. */
export const Config = z.object({
  maxQuestionChars: z.number().step(1).min(1).default(4000),
  maxPageHits: z.number().step(1).min(1).default(5),
  maxSessionHits: z.number().step(1).min(1).default(5),
  maxFactHits: z.number().step(1).min(1).default(5),
  maxThreads: z.number().step(1).min(1).default(200),
  excerptChars: z.number().step(1).min(1).default(2000),
})

/** Host services read on every question. */
export const inject = ['residents', 'spaceRegistry', 'verifiedSpaceMember', 'sessionQuery', 'memory', 'storageDomain']

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Knowledge questions for the caller's verified Space membership. */
    knowledgePage: KnowledgeController
  }
}

type Asker = VerifiedSpaceMember & { readonly peer: PeerScope }

type StoredCitation =
  | Extract<KnowledgeCitation, { kind: 'page' | 'session' }>
  | { readonly kind: 'fact'; readonly factId: string; readonly excerpt: string; readonly sourceSessionId: string }

const UNBOUND_SESSION_CACHE_TTL_MS = 30_000

/** Remote `knowledgePage` controller. */
export class KnowledgeController extends TypertRemoteService {
  private readonly localSessionCache = new Map<string, { readonly expiresAt: number; readonly ids: readonly string[] }>()
  private lazyBackfillAttempted = false

  /** @param ctx - Host services.
   * @param config - validated question limits.
   * @param domain - package-owned evidence store.
   */
  constructor(
    ctx: Context,
    private readonly config: KnowledgeConfig,
    private readonly domain: Domain<typeof knowledgeDomain>,
  ) {
    super(ctx, 'knowledgePage')
  }

  /**
   * Answer from pages, Sessions, and facts the caller can read now.
   * @param request - a single `question` field.
   * @param signal - cancellation for this call.
   * @returns the thread id, trimmed question, joined excerpts, and citations.
   * @throws RemoteError when the caller is unsigned, the question is malformed, or no safe assistant is available.
   */
  @Remote
  async ask(request: KnowledgeAskRequest, signal: AbortSignal): Promise<KnowledgeAnswer> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const question = requireQuestion(request, this.config.maxQuestionChars)
    const resident = this.assistant(asker.spaceId)
    let stage: RemoteErrorDetailsMap['knowledge/unavailable']['stage'] = 'session-search'
    try {
      const sessions = await this.sessionCitations(asker, question, signal)
      stage = 'memory-search'
      const facts = await this.factCitations(asker, resident, question, signal)
      const currentFacts = await Promise.all(facts.map(async citation => ({
        citation,
        current: await this.ctx.memory.hasCurrentFact(resident.id, FactId(citation.factId)),
      })))
      const collect = (): StoredCitation[] => {
        signal.throwIfAborted()
        this.assertAsker(asker)
        const currentAssistant = this.assistant(asker.spaceId)
        if (currentAssistant.id !== resident.id || currentAssistant.charter.revision !== resident.charter.revision) throw unavailable('evidence')
        const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
        return [
          ...this.pageCitations(asker, currentAssistant, question),
          ...(sessions ?? []).filter(citation => allowed.has(citation.sessionId)),
          ...currentFacts.filter(item => item.current && allowed.has(item.citation.sourceSessionId)).map(item => item.citation),
        ]
      }
      stage = 'evidence'
      const threadId = randomUUID()
      const stored = await this.domain.transaction((tx) => {
        const accepted = collect()
        const sources = accepted.map(storeCitation)
        const threads = tx.table('threads')
        const ordered = [...threads.entries()].sort(([, left], [, right]) => left.createdAt - right.createdAt)
        const remove = threads.size - this.config.maxThreads + 1
        for (const [key] of ordered.slice(0, Math.max(0, remove))) threads.delete(key)
        threads.put(threadId, { spaceId: asker.spaceId, principalId: asker.principalId, residentId: resident.id,
          createdAt: Date.now(), sources })
        return accepted
      })
      await Promise.all(currentFacts.map(async (item) => {
        if (item.current) item.current = await this.ctx.memory.hasCurrentFact(resident.id, FactId(item.citation.factId))
      }))
      const published = new Set(collect().map(citation => JSON.stringify(citation)))
      const citations = stored.filter(citation => published.has(JSON.stringify(citation))).map(present)
      return {
        spaceId: asker.spaceId, threadId, question, answer: citations.map(item => item.excerpt).join('\n\n'), citations,
        ...(sessions === null ? { sessionSearchDisabled: true as const } : {}),
      }
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted()
      if (isAbort(error) || error instanceof RemoteError) throw error
      throw unavailable(stage)
    }
  }

  /**
   * Create a private content page with readable references from the retained thread.
   * @param request - a single `threadId` field.
   * @param signal - cancellation for this call.
   * @returns the new page id.
   * @throws RemoteError when the thread is inaccessible, no shareable page remains, or publication is refused.
   */
  @Remote
  saveAsPage(request: KnowledgeThreadRequest, signal: AbortSignal): Promise<KnowledgeWriteResult> {
    return this.write(request, signal, 'content')
  }

  /**
   * Create an unassigned private Inbox draft with readable references from the retained thread.
   * @param request - thread identity and optional publication language.
   * @param signal - cancellation for this call.
   * @returns the new page id.
   * @throws RemoteError when the thread is inaccessible, no shareable page remains, or publication is refused.
   */
  @Remote
  makeTask(request: KnowledgeTaskRequest, signal: AbortSignal): Promise<KnowledgeWriteResult> {
    return this.write(request, signal, 'task')
  }

  /**
   * Load the authenticated Space member's layered Memory Explorer snapshot across all five scope layers.
   * @param request - optional layer filter, search text, archive flag, and item limit.
   * @param signal - cancellation for this call.
   * @returns facts, episodes, procedures, bi-temporal edges, live contradictions, and consolidation runs.
   * @throws RemoteError when the caller is unsigned, the request is malformed, or reading memory fails.
   */
  @Remote
  async listMemories(request: MemoryExplorerListRequest, signal: AbortSignal): Promise<MemoryExplorerSnapshot> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseListRequest(request)
    await this.ensureInitialBackfill(asker, signal)
    signal.throwIfAborted()
    const owner = this.memoryOwner(asker.spaceId)
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    const owners = this.candidateOwners(asker, owner, unboundSessions)
    const residentOwners = owners.filter(candidate => !String(candidate).startsWith('session:'))
    const layers = parsed.layers !== undefined
      ? parsed.layers
      : (parsed.layer === 'all' ? undefined : [parsed.layer])
    const scopes = this.explorerScopes(asker, owners, parsed.layer, unboundSessions, layers)
    const allLayerScopes = layers === undefined
      ? scopes
      : this.explorerScopes(asker, owners, 'all', unboundSessions)
    const isLite = parsed.lite === true
    const engine = this.ctx.get('memoryEngine')
    const asOfDate = parsed.asOf
    try {
      const asOfSnapshot = asOfDate !== undefined && engine !== undefined
        ? await optionalEngineCall(
          () => engine.queryFactsAsOf(owner, {
            validAt: asOfDate.toISOString(),
            ...(parsed.recordedBy === undefined ? {} : { recordedAt: parsed.recordedBy.toISOString() }),
            ...(parsed.search === undefined ? {} : { query: parsed.search }),
            scopes,
            limit: parsed.limit,
          }),
          undefined,
        )
        : undefined
      const [
        factPage,
        episodesRaw,
        edgesRaw,
        procedurePages,
        runPages,
        proposalsRaw,
        lifecycleRaw,
        analyticsRaw,
        rawEntitySummaries,
        rawEntityAliases,
        rawClientAcls,
        engineConflictsRaw,
        engineSkillsRaw,
      ] = await Promise.all([
        asOfSnapshot !== undefined
          ? Promise.resolve<MemoryPage<MemoryFact>>({ items: asOfSnapshot.facts.map(versionToMemoryFact) })
          : this.ctx.memory.listFacts({
            resident: owner,
            scopes,
            ...(layers === undefined ? {} : { layers }),
            ...(parsed.kinds === undefined ? {} : { kinds: parsed.kinds }),
            ...(parsed.trust === undefined ? {} : { trust: parsed.trust }),
            ...(parsed.pinnedOnly === true ? { pinnedOnly: true } : {}),
            ...(parsed.pausedOnly === true ? { pausedOnly: true } : {}),
            ...(parsed.includePaused === undefined ? {} : { includePaused: parsed.includePaused }),
            ...(parsed.entity === undefined ? {} : { entity: parsed.entity }),
            ...(parsed.search === undefined ? {} : { search: parsed.search }),
            ...(parsed.asOf === undefined ? {} : { asOf: parsed.asOf }),
            ...(parsed.recordedBy === undefined ? {} : { recordedBy: parsed.recordedBy }),
            includeArchived: parsed.includeArchived,
            limit: parsed.limit,
            ...(parsed.after === undefined ? {} : { after: parsed.after }),
          }),
        isLite
          ? Promise.resolve<readonly MemoryEpisodeItem[]>([])
          : optionalMemoryRead(
            () => this.ctx.memory.listEpisodes(owner, {
              scopes,
              ...(layers === undefined ? {} : { layers }),
              limit: parsed.limit,
            }),
            [],
          ),
        isLite
          ? Promise.resolve<readonly MemoryEdge[]>([])
          : optionalMemoryRead(
            () => this.ctx.memory.listEdges(owner, {
              scopes,
              ...(layers === undefined ? {} : { layers }),
              includeInvalidated: true,
              limit: parsed.limit * 2,
            }),
            [],
          ),
        isLite
          ? Promise.resolve<readonly (readonly MemoryProcedure[])[]>([])
          : Promise.all(residentOwners.map(candidate => optionalMemoryRead(
            () => this.ctx.memory.listProcedures(candidate, { limit: parsed.limit }),
            [],
          ))),
        isLite
          ? Promise.resolve<readonly (readonly ConsolidationRunRecord[])[]>([])
          : Promise.all(residentOwners.map(candidate => optionalMemoryRead(
            () => this.ctx.memory.listConsolidationRuns(candidate, parsed.limit),
            [],
          ))),
        isLite
          ? Promise.resolve<readonly MemoryGovernanceProposal[]>([])
          : optionalMemoryRead<readonly MemoryGovernanceProposal[]>(
            () => this.ctx.memory.listGovernanceProposals({
              scopes: allLayerScopes,
              spaceId: asker.spaceId,
              status: 'pending',
              limit: parsed.limit,
            }),
            [],
          ),
        isLite
          ? Promise.resolve<readonly MemoryLifecycleEvent[]>([])
          : optionalMemoryRead<readonly MemoryLifecycleEvent[]>(
            () => this.ctx.memory.listLifecycleEvents({
              scopes: allLayerScopes,
              spaceId: asker.spaceId,
              limit: parsed.limit,
            }),
            [],
          ),
        isLite
          ? Promise.resolve<readonly MemoryClientAnalytics[]>([])
          : optionalMemoryRead<readonly MemoryClientAnalytics[]>(
            () => this.ctx.memory.getClientAccessAnalytics({
              scopes: allLayerScopes,
              spaceId: asker.spaceId,
            }),
            [],
          ),
        isLite
          ? Promise.resolve<readonly MemoryEntitySummary[]>([])
          : optionalMemoryRead<readonly MemoryEntitySummary[]>(
            () => this.ctx.memory.listEntitySummaries({
              scopes: allLayerScopes,
              scopeIds: this.isPrimarySpace(asker.spaceId) ? [asker.spaceId, 'default'] : [asker.spaceId],
              limit: 120,
            }),
            [],
          ),
        isLite
          ? Promise.resolve<readonly MemoryEntityAlias[]>([])
          : optionalMemoryRead<readonly MemoryEntityAlias[]>(
            () => this.ctx.memory.listEntityAliases(asker.spaceId),
            [],
          ),
        isLite
          ? Promise.resolve<readonly MemoryClientAcl[]>([])
          : optionalMemoryRead<readonly MemoryClientAcl[]>(
            () => this.ctx.memory.listClientAcls(),
            [],
          ),
        isLite || engine === undefined
          ? Promise.resolve<readonly EngineConflictItem[]>([])
          : optionalEngineCall(() => engine.listConflicts(owner, allLayerScopes), []),
        isLite || engine === undefined
          ? Promise.resolve<readonly EngineProceduralSkillItem[]>([])
          : optionalEngineCall(() => engine.listProceduralSkills(owner, allLayerScopes), []),
      ])
      signal.throwIfAborted()

      const proceduresById = new Map<string, MemoryProcedure>()
      for (const rows of procedurePages) {
        for (const row of rows) proceduresById.set(row.id, row)
      }

      const runsById = new Map<string, MemoryExplorerConsolidationRun>()
      for (const rows of runPages) {
        for (const row of rows) {
          runsById.set(row.id, {
            id: row.id,
            scopeKey: row.scopeKey,
            startedAt: row.startedAt.toISOString(),
            finishedAt: row.finishedAt.toISOString(),
            promotedCount: row.promotedCount,
            mergedCount: row.mergedCount,
            invalidatedCount: row.invalidatedCount,
            contradictions: row.contradictions.map(serializeContradiction),
            summary: row.summary,
          })
        }
      }

      const sourceIds = [...new Set([
        ...factPage.items.map(fact => fact.source.session),
        ...episodesRaw.map(episode => episode.session),
      ])]
      const readableSessions = this.readableExplorerSessions(asker, sourceIds)
      const titles = new Map<string, string>()
      if (sourceIds.length > 0) {
        const observations = await this.ctx.sessionQuery.readTitleSnapshots(sourceIds.filter(id => readableSessions.has(id)), signal)
        for (const observation of observations) {
          if (observation.status === 'fulfilled' && observation.value.title !== undefined) {
            titles.set(observation.sessionId, observation.value.title.title)
          }
        }
      }
      signal.throwIfAborted()
      this.assertAsker(asker)
      const needle = parsed.search?.toLowerCase()
      const facts = factPage.items.map(fact => serializeFact(fact, owner))
      const episodes = episodesRaw
        .filter(ep => needle === undefined || ep.summary.toLowerCase().includes(needle))
        .slice(0, parsed.limit)
        .map(serializeEpisode)
      const procedures = [...proceduresById.values()]
        .filter((proc) => {
          const procLayer = proc.scope?.layer ?? 'agent'
          if (parsed.layer !== 'all' && procLayer !== parsed.layer) return false
          if (needle === undefined) return true
          return proc.name.toLowerCase().includes(needle)
            || proc.skill.toLowerCase().includes(needle)
            || proc.description.toLowerCase().includes(needle)
        })
        .slice(0, parsed.limit)
        .map(proc => serializeProcedure(proc, owner))
      const edges = edgesRaw
        .filter((edge) => {
          if (needle === undefined) return true
          return edge.sourceEntity.toLowerCase().includes(needle)
            || edge.relation.toLowerCase().includes(needle)
            || edge.targetEntity.toLowerCase().includes(needle)
        })
        .slice(0, parsed.limit * 2)
        .map(serializeEdge)

      const activeFacts = factPage.items.filter(fact => fact.invalidAt === undefined && fact.archivedAt === undefined)
      const contradictions: MemoryExplorerContradiction[] = []
      for (const group of conflictingGroups(activeFacts)) {
        const described = describeConflict(group)
        if (described !== undefined) contradictions.push(serializeContradiction(described))
      }

      const consolidationRuns = [...runsById.values()]
        .sort((left, right) => right.finishedAt.localeCompare(left.finishedAt))
        .slice(0, parsed.limit)

      // Compute 5 Sovereign Vault summaries across all layers for the Space member.
      const vaultSourceFacts = isLite
        ? factPage.items
        : (layers === undefined && parsed.search === undefined && !parsed.includeArchived
          ? factPage.items
          : (await optionalMemoryRead(
            () => this.ctx.memory.listFacts({
              resident: owner,
              scopes: allLayerScopes,
              includeArchived: false,
              includePaused: true,
              limit: 500,
            }),
            { items: factPage.items },
          )).items)
      signal.throwIfAborted()

      const vaults = isLite ? undefined : computeSovereignVaults(vaultSourceFacts, owner)
      const communities: readonly MemoryExplorerCommunity[] = isLite ? [] : detectMemoryCommunities(edges, facts)

      const factLookup = new Map<string, MemoryExplorerFact>()
      for (const item of facts) factLookup.set(item.id, item)
      for (const item of vaultSourceFacts) {
        if (!factLookup.has(item.id)) factLookup.set(item.id, serializeFact(item, owner))
      }

      const governanceQueue = isLite
        ? undefined
        : buildGovernanceQueue(contradictions, proposalsRaw, factLookup, engineConflictsRaw, engineSkillsRaw)
      const proceduralSkills: readonly MemoryExplorerProceduralSkill[] | undefined = isLite
        ? undefined
        : engineSkillsRaw
          .filter((skill) => {
            if (parsed.layer !== 'all' && skill.scope.layer !== parsed.layer) return false
            if (needle === undefined) return true
            return skill.goalType.toLowerCase().includes(needle)
              || skill.steps.some(step => step.toLowerCase().includes(needle))
              || skill.environmentFingerprint.toLowerCase().includes(needle)
          })
          .map(serializeProceduralSkill)

      const lifecycleEvents: readonly MemoryExplorerLifecycleEvent[] = lifecycleRaw.map(serializeLifecycleEvent)
      const clientAnalytics: readonly MemoryExplorerClientAnalytics[] = analyticsRaw.map(serializeClientAnalytics)

      const entitySummaries = isLite ? undefined : mergeEntitySummaries(rawEntitySummaries, facts, edges)
      const entityAliases: readonly MemoryExplorerEntityAlias[] | undefined = isLite
        ? undefined
        : rawEntityAliases.map(serializeEntityAlias)
      const clientAcls: readonly MemoryExplorerClientAcl[] | undefined = isLite
        ? undefined
        : rawClientAcls.map(serializeClientAcl)

      const archivedHistoryRaw = isLite
        ? []
        : (parsed.includeArchived
          ? factPage.items.filter(fact => fact.invalidAt !== undefined || fact.archivedAt !== undefined)
          : (await optionalMemoryRead(
            () => this.ctx.memory.listFacts({
              resident: owner,
              scopes: allLayerScopes,
              includeArchived: true,
              includePaused: true,
              limit: 150,
            }),
            { items: [] },
          )).items.filter(fact => fact.invalidAt !== undefined || fact.archivedAt !== undefined))
      const archivedHistory = archivedHistoryRaw.slice(0, 100).map(fact => serializeFact(fact, owner))

      signal.throwIfAborted()
      this.assertAsker(asker)
      const stillReadable = this.readableExplorerSessions(asker, sourceIds)
      for (const id of titles.keys()) if (!stillReadable.has(id)) titles.delete(id)
      return {
        spaceId: asker.spaceId,
        ...(factPage.next === undefined ? {} : { next: factPage.next }),
        facts: facts.map(fact => ({
          ...fact,
          sourceTitle: titles.get(fact.sourceSessionId)
            ?? (typeof fact.metadata?.['refLabel'] === 'string' && fact.metadata['refLabel'].trim().length > 0
              ? fact.metadata['refLabel'].trim()
              : undefined),
        })),
        episodes: episodes.map(episode => ({ ...episode, sourceTitle: titles.get(episode.sessionId) })),
        procedures,
        edges,
        contradictions,
        consolidationRuns,
        ...(vaults === undefined ? {} : { vaults }),
        communities,
        ...(governanceQueue === undefined ? {} : { governanceQueue }),
        ...(proceduralSkills === undefined ? {} : { proceduralSkills }),
        lifecycleEvents,
        clientAnalytics,
        ...(entitySummaries === undefined ? {} : { entitySummaries }),
        ...(entityAliases === undefined ? {} : { entityAliases }),
        ...(clientAcls === undefined ? {} : { clientAcls }),
        archivedHistory,
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Create a new layered memory record (fact, preference, episode, or procedure) with optional graph edge.
   * @param request - statement, target layer, kind, entities, and optional relation triple.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the stored fact id when written.
   * @throws RemoteError when the caller is unsigned, the request is malformed, or persistence fails.
   */
  @Remote
  async createMemory(request: MemoryExplorerCreateRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseCreateRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const scope = this.writeScopeForLayer(asker, owner, parsed.layer)
    const sourceSession = this.explorerSourceSession(asker)
    const now = new Date()
    const relations: readonly MemoryRelationLink[] | undefined = parsed.relation === undefined
      ? undefined
      : [parsed.relation]
    try {
      if (parsed.kind === 'episode') {
        await this.ctx.memory.recordEpisode({
          resident: owner,
          scope,
          session: sourceSession,
          fromSeq: 0,
          toSeq: 0,
          summary: parsed.statement,
          commitments: [],
          trust: 'verified',
        })
        const rel = parsed.relation
        if (rel !== undefined) {
          await optionalMemoryRead(
            () => this.ctx.memory.recordEdge({
              resident: owner,
              scope,
              sourceEntity: rel.sourceEntity,
              relation: rel.relation,
              targetEntity: rel.targetEntity,
              validFrom: now,
            }),
            undefined,
          )
        }
        return { ok: true }
      }

      const outcome = await this.ctx.memory.recordFact({
        resident: owner,
        scope,
        kind: parsed.kind,
        statement: parsed.statement,
        entities: parsed.entities,
        ...(parsed.entity === undefined ? {} : { entity: parsed.entity }),
        ...(parsed.predicate === undefined ? {} : { predicate: parsed.predicate }),
        ...(relations === undefined ? {} : { relations }),
        ...(parsed.pinned === true ? { pinned: true } : {}),
        ...(parsed.tags === undefined ? {} : { tags: parsed.tags }),
        validFrom: now,
        source: { session: sourceSession, seq: 0 },
        trust: 'verified',
        clientId: 'orsus',
        spaceId: asker.spaceId,
      })
      const factId = outcome.factId

      if (parsed.kind === 'procedure') {
        const baseName = (parsed.entity ?? parsed.statement).slice(0, 64).trim() || `playbook-${randomUUID().slice(0, 8)}`
        const skillName = parsed.predicate ?? 'playbook'
        try {
          await this.ctx.memory.recordProcedure({
            resident: owner,
            scope,
            name: baseName,
            skill: skillName,
            description: parsed.statement,
            source: { session: sourceSession, seq: 0 },
            trust: 'verified',
          })
        } catch (procErr) {
          if (procErr instanceof MemoryError && procErr.code === 'MEMORY_INVALID_REQUEST') {
            await optionalMemoryRead(
              () => this.ctx.memory.recordProcedure({
                resident: owner,
                scope,
                name: `${baseName.slice(0, 52)}-${randomUUID().slice(0, 6)}`,
                skill: skillName,
                description: parsed.statement,
                source: { session: sourceSession, seq: 0 },
                trust: 'verified',
              }),
              undefined,
            )
          } else {
            throw procErr
          }
        }
      }

      return {
        ok: true,
        ...(factId === undefined ? {} : { factId }),
        operation: outcome.operation,
        ...(outcome.governanceProposalId === undefined ? {} : { governanceProposalId: outcome.governanceProposalId }),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Inline-edit a fact by creating a superseding version that preserves bi-temporal history.
   * @param request - fact id, updated statement, and optional entities, layer, or kind.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the superseding fact id.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async updateMemory(request: MemoryExplorerUpdateRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseUpdateRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const scope = parsed.layer === undefined ? undefined : this.writeScopeForLayer(asker, owner, parsed.layer)
    try {
      const nextId = await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.updateFact(candidate, FactId(parsed.factId), {
          statement: parsed.statement,
          ...(parsed.entities === undefined ? {} : { entities: parsed.entities }),
          ...(scope === undefined ? {} : { scope }),
          ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
          ...(parsed.tags === undefined ? {} : { tags: parsed.tags }),
          at: new Date(),
        }))
      return { ok: true, factId: nextId }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Promote an active fact to `verified` trust after human confirmation.
   * @param request - fact id to verify.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the verified copy's fact id.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async verifyMemory(request: MemoryExplorerFactRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const factId = requireFactId(request)
    const owner = this.memoryOwner(asker.spaceId)
    try {
      const verifiedId = await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.confirmFact(candidate, FactId(factId), new Date()))
      return { ok: true, factId: verifiedId }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Pin or unpin a fact for priority visibility and protection against decay.
   * @param request - fact id and desired pinned boolean.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the updated fact id.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async pinMemory(request: MemoryExplorerPinRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parsePinRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    try {
      await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.setFactPinned(candidate, FactId(parsed.factId), parsed.pinned))
      return { ok: true, factId: parsed.factId }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Toggle OpenMemory `Paused` state on one stored fact so it remains in the Vault while being excluded from recall
   * and prompt injection.
   * @param request - fact id and desired paused boolean.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the updated fact id.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async pauseMemory(request: MemoryExplorerPauseRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parsePauseRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    try {
      await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.pauseFact(candidate, FactId(parsed.factId), parsed.paused, 'orsus'))
      return { ok: true, factId: parsed.factId }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Resolve one Governance Queue item (`approve`, `keep-existing`, or `reject`) covering both protected-fact proposals
   * and live contradictions.
   * @param request - governance item id and human decision action.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the resulting active fact id when applicable.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async resolveGovernance(
    request: MemoryExplorerResolveGovernanceRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseResolveGovernanceRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const actor = { kind: 'human' as const, principal: asker.principalId }
    try {
      const engine = this.ctx.get('memoryEngine')
      if (parsed.itemId.startsWith('conflict:') && engine !== undefined) {
        const targetFactId = parsed.itemId.slice('conflict:'.length)
        if (targetFactId.length === 0) throw badRequest()
        const resolution = parsed.action === 'approve'
          ? 'keep_fact'
          : 'invalidate_fact'
        const res = await engine.resolveConflict(owner, {
          targetFactId,
          resolution,
          reason: `Resolved via Orsus Memory Studio (${parsed.action}) by ${asker.principalId}`,
        })
        return { ok: true, ...(res.factId === undefined ? {} : { factId: res.factId }) }
      }

      if (parsed.itemId.startsWith('skill:') && engine !== undefined) {
        const procedureId = parsed.itemId.slice('skill:'.length)
        if (procedureId.length === 0) throw badRequest()
        const decision = parsed.action === 'approve' ? 'approve' : 'reject'
        await engine.reviewProceduralSkill(owner, {
          procedureId,
          decision,
          verifierId: asker.principalId,
          reason: `Reviewed via Orsus Memory Studio (${parsed.action})`,
        })
        return { ok: true }
      }

      if (parsed.itemId.startsWith('contradiction:')) {
        const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
        const owners = this.candidateOwners(asker, owner, unboundSessions)
        const scopes = this.explorerScopes(asker, owners, 'all', unboundSessions)
        const factPage = await this.ctx.memory.listFacts({
          resident: owner,
          scopes,
          includeArchived: false,
          includePaused: true,
          limit: 500,
        })
        const active = factPage.items.filter(fact => fact.invalidAt === undefined && fact.archivedAt === undefined)
        let matched: { readonly preferred: FactId; readonly facts: readonly FactId[] } | undefined
        for (const group of conflictingGroups(active)) {
          const described = describeConflict(group)
          if (described === undefined) continue
          const key = `contradiction:${described.entity}:${described.predicate}:${described.preferred}`
          if (key === parsed.itemId) {
            matched = described
            break
          }
        }
        if (matched === undefined) throw notFound()
        const winner = parsed.action === 'approve'
          ? (matched.facts.find(id => id !== matched.preferred) ?? matched.preferred)
          : matched.preferred
        const losers = matched.facts.filter(id => id !== winner)
        await this.forAuthorizedOwner(asker, owner, signal, candidate =>
          this.ctx.memory.resolveContradiction(candidate, winner, losers, new Date(), actor))
        return { ok: true, factId: winner }
      }

      const nextId = await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.resolveGovernanceProposal(candidate, parsed.itemId, parsed.action, actor, new Date()))
      return { ok: true, ...(nextId === undefined ? {} : { factId: nextId }) }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Review, deprecate, supersede, or delete one CUA learned procedural skill.
   * @param request - procedure id, review decision, optional reason, and optional replacement steps.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the procedure or successor fact id and any deletion closure receipt.
   * @throws RemoteError when unsigned, invalid, or the active engine does not support procedural skill review.
   */
  @Remote
  async reviewProcedure(
    request: MemoryExplorerReviewProcedureRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseReviewProcedureRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined) {
      throw unavailable('publication', 'Procedural skill review is unavailable on the active engine.')
    }
    const reason = parsed.reason ?? `Procedure ${parsed.decision} via Orsus Memory Studio`
    try {
      if (parsed.decision === 'delete') {
        const receipt = await engine.forgetWithClosure(owner, {
          factIds: [parsed.procedureId],
          reason,
        })
        await optionalEngineCall(
          () => engine.reviewProceduralSkill(owner, {
            procedureId: parsed.procedureId,
            decision: 'deprecate',
            verifierId: asker.principalId,
            reason,
          }),
          undefined,
        )
        signal.throwIfAborted()
        return {
          ok: true,
          factId: parsed.procedureId,
          operation: 'DELETE',
          deletionReceipt: serializeDeletionReceipt(receipt),
        }
      }

      if (parsed.decision === 'supersede') {
        await engine.reviewProceduralSkill(owner, {
          procedureId: parsed.procedureId,
          decision: 'deprecate',
          verifierId: asker.principalId,
          reason,
        })
        let successorFactId: string | undefined
        if (parsed.replacementSteps !== undefined && parsed.replacementSteps.length > 0) {
          const scope = this.writeScopeForLayer(asker, owner, 'space')
          const outcome = await this.ctx.memory.recordFact({
            resident: owner,
            scope,
            kind: 'procedure',
            statement: parsed.replacementSteps.join(' -> '),
            entities: ['procedure'],
            validFrom: new Date(),
            source: { session: this.explorerSourceSession(asker), seq: 0 },
            trust: 'verified',
            clientId: 'orsus',
            spaceId: asker.spaceId,
          })
          successorFactId = outcome.factId
        }
        signal.throwIfAborted()
        return {
          ok: true,
          factId: successorFactId ?? parsed.procedureId,
          operation: 'UPDATE',
        }
      }

      await engine.reviewProceduralSkill(owner, {
        procedureId: parsed.procedureId,
        decision: parsed.decision,
        verifierId: asker.principalId,
        reason,
      })
      signal.throwIfAborted()
      return {
        ok: true,
        factId: parsed.procedureId,
        operation: 'UPDATE',
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Explicitly flush active or named conversation buffers into durable memory via `orsusMem`.
   * @param request - optional explicit session id; omits to flush active authorized Space sessions.
   * @param signal - cancellation for this call.
   * @returns aggregated flush receipt reporting memcells written, facts extracted, and projection status.
   * @throws RemoteError when unsigned, invalid, unauthorized for the requested session, or flush is unavailable.
   */
  @Remote
  async flushSession(
    request: MemoryExplorerFlushSessionRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerFlushSessionResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseFlushSessionRequest(request)
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined || typeof engine.flushSession !== 'function') {
      throw unavailable('publication', 'Session flush is unavailable on the active engine.')
    }
    const owner = this.memoryOwner(asker.spaceId)
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    signal.throwIfAborted()
    const boundSessions = [...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)]

    let targetSessions: readonly string[]
    if (parsed.sessionId !== undefined) {
      const readable = this.readableExplorerSessions(asker, [parsed.sessionId])
      if (!readable.has(parsed.sessionId)) throw forbidden()
      targetSessions = [parsed.sessionId]
    } else {
      const combined = [...new Set([...boundSessions, ...unboundSessions])].slice(0, 5)
      targetSessions = combined.length > 0 ? combined : [this.explorerSourceSession(asker)]
    }

    const scope = this.writeScopeForLayer(asker, owner, 'space')
    let memcellsWritten = 0
    let factsExtracted = 0
    let projectionStatus: 'ready' | 'pending' | 'degraded' = 'ready'
    let derivationFailure: string | undefined
    try {
      for (const sid of targetSessions) {
        signal.throwIfAborted()
        const result = await engine.flushSession(owner, sid, scope)
        memcellsWritten += result.memcellsCount
        factsExtracted += result.addedFactsCount + result.updatedFactsCount + result.extendedFactsCount
        if (result.retainProjection.status === 'partial') {
          if (result.retainProjection.reason === 'derivation_failed') {
            projectionStatus = 'degraded'
          } else if (projectionStatus === 'ready') {
            projectionStatus = 'pending'
          }
          if (derivationFailure === undefined) {
            derivationFailure = formatCleanMemoryText(result.retainProjection.reason)
          }
        }
      }
      signal.throwIfAborted()
      return {
        ok: projectionStatus !== 'degraded' && derivationFailure === undefined,
        flushedSessions: targetSessions.length,
        memcellsWritten,
        factsExtracted,
        projectionStatus,
        ...(derivationFailure === undefined ? {} : { derivationFailure }),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Soft-archive / forget a currently valid fact while retaining its audit trail.
   * @param request - fact id and optional withdrawal reason.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the archived fact id.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async forgetMemory(request: MemoryExplorerForgetRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseForgetRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const reason = parsed.reason ?? 'Archived from Memory Explorer'
    const engine = this.ctx.get('memoryEngine')
    try {
      let deletionReceipt: MemoryExplorerDeletionReceipt | undefined
      if (engine !== undefined) {
        const receipt = await optionalEngineCall(
          () => engine.forgetWithClosure(owner, {
            factIds: [parsed.factId],
            reason,
          }),
          undefined,
        )
        if (receipt !== undefined) {
          deletionReceipt = serializeDeletionReceipt(receipt)
          if (receipt.purgedFactsCount > 0 || receipt.purgedObservationsCount > 0 || receipt.purgedEdgesCount > 0) {
            return { ok: true, factId: parsed.factId, deletionReceipt }
          }
        }
      }
      await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.correctFact(
          candidate,
          FactId(parsed.factId),
          new Date(),
          reason,
          { kind: 'human', principal: asker.principalId },
        ))
      return {
        ok: true,
        factId: parsed.factId,
        ...(deletionReceipt === undefined ? {} : { deletionReceipt }),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Forget an ingested source episode through recursive `D_closure` dependency propagation.
   * @param request - source episode id and optional deletion reason.
   * @param signal - cancellation for this call.
   * @returns mutation receipt with the `D_closure` cleanup summary.
   * @throws RemoteError when unsigned, invalid, or deletion fails.
   */
  @Remote
  async forgetSource(
    request: MemoryExplorerForgetSourceRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseForgetSourceRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const reason = parsed.reason ?? 'Source forgotten from Orsus Memory Studio'
    const engine = this.ctx.get('memoryEngine')
    try {
      if (engine !== undefined) {
        const receipt = await engine.forgetWithClosure(owner, {
          episodeIds: [parsed.episodeId],
          reason,
        })
        signal.throwIfAborted()
        return {
          ok: true,
          operation: 'DELETE',
          deletionReceipt: serializeDeletionReceipt(receipt),
        }
      }
      const removedCount = await this.ctx.memory.forgetByFilter(
        owner,
        { sessionId: parsed.episodeId, reason },
        { kind: 'human', principal: asker.principalId },
        new Date(),
      )
      return {
        ok: true,
        operation: 'DELETE',
        deletionReceipt: {
          purgedFactsCount: removedCount,
          purgedEpisodesCount: 1,
          purgedChunksCount: 0,
          purgedEdgesCount: 0,
          purgedObservationsCount: 0,
          revalidatedSurvivorsCount: 0,
          purgedProjections: ['episodes', 'facts'],
        },
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Restore a soft-archived or invalidated fact into active recall.
   * @param request - archived fact id to restore.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the restored active fact id.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async restoreMemory(request: MemoryExplorerFactRequest, signal: AbortSignal): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const factId = requireFactId(request)
    const owner = this.memoryOwner(asker.spaceId)
    try {
      const restoredId = await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.restoreFact(candidate, FactId(factId), new Date()))
      return { ok: true, factId: restoredId }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Resolve a contradiction by keeping one winning fact and withdrawing its conflicting siblings.
   * @param request - winning fact id and losing fact ids.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the winning fact id.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async resolveContradiction(
    request: MemoryExplorerResolveConflictRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseResolveConflictRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    try {
      await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.resolveContradiction(
          candidate,
          FactId(parsed.winnerFactId),
          parsed.loserFactIds.map(FactId),
          new Date(),
          { kind: 'human', principal: asker.principalId },
        ))
      return { ok: true, factId: parsed.winnerFactId }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Trigger immediate sleep-time consolidation for the authenticated Space member's memory.
   * @param request - optional source layer and target promotion layer.
   * @param signal - cancellation for this call.
   * @returns structured consolidation diff report.
   * @throws RemoteError when unsigned, invalid, or consolidation fails.
   */
  @Remote
  async consolidateMemories(
    request: MemoryExplorerConsolidateRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerConsolidateResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseConsolidateRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const targetScope = parsed.layer === undefined
      ? defaultScopeForResident(owner)
      : this.writeScopeForLayer(asker, owner, parsed.layer)
    const promoteToScope = parsed.promoteToLayer === undefined
      ? undefined
      : this.writeScopeForLayer(asker, owner, parsed.promoteToLayer)
    const options: ConsolidationOptions = {
      scope: targetScope,
      ...(promoteToScope === undefined ? {} : { promoteToScope }),
    }
    try {
      const report = await this.ctx.memory.consolidate(owner, { from: new Date(0), to: new Date() }, options)
      signal.throwIfAborted()
      return {
        ...(report.runId === undefined ? {} : { runId: report.runId }),
        promoted: report.promoted ?? 0,
        merged: report.merged,
        invalidatedCount: report.invalidated.length,
        decayed: report.decayed,
        contradictions: (report.contradictions ?? []).map(serializeContradiction),
        summary: report.summary
          ?? `Merged ${report.merged}, invalidated ${report.invalidated.length}, decayed ${report.decayed}.`,
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Run a transparent Retrieval & Scoring Trace sandbox query combining `recallWithTrace` and `compileLayeredMemory`
   * across all five memory layers (including unbound local Work Sessions) and return full per-stage score breakdowns,
   * HippoRAG multi-hop PPR activation paths, layer token packing, and recent consolidation diffs.
   * @param request - query text, optional layer filter, entity hints, token budget, and candidate limit.
   * @param signal - cancellation for this call.
   * @returns complete diagnostic retrieval and scoring trace.
   * @throws RemoteError when unsigned, invalid, or recall fails.
   */
  @Remote
  async traceRecall(
    request: MemoryExplorerTraceRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerTraceResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseTraceRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    const owners = this.candidateOwners(asker, owner, unboundSessions)
    const scopes = this.explorerScopes(asker, owners, parsed.layer, unboundSessions)
    const layers = parsed.layer === 'all' ? undefined : [parsed.layer]
    try {
      const boundSessions = [...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)]
      const allSessionIds = [...new Set([...boundSessions, ...unboundSessions, `space:${asker.spaceId}`])]
      const engine = this.ctx.get('memoryEngine')
      const [bundle, evidenceResult] = await Promise.all([
        compileLayeredMemory(this.ctx.memory, {
          principalId: asker.principalId,
          spaceId: asker.spaceId,
          projectId: asker.spaceId,
          residentId: owner,
          extraResidentIds: owners,
          extraSessionIds: allSessionIds,
          ...(layers === undefined ? {} : { layers }),
          query: parsed.query,
          ...(parsed.entities === undefined ? {} : { entities: parsed.entities }),
          limit: parsed.limit,
          tokenBudget: parsed.tokenBudget,
          recordUse: false,
          includeProcedures: true,
        }),
        engine === undefined
          ? Promise.resolve(undefined)
          : optionalEngineCall(
            () => engine.searchWithEvidenceGaps(owner, {
              query: parsed.query,
              scopes,
              tokenBudget: parsed.tokenBudget,
            }),
            undefined,
          ),
      ])
      signal.throwIfAborted()

      const fallbackRecall = bundle.trace === undefined
        ? await this.ctx.memory.recallWithTrace({
          resident: owner,
          scopes,
          ...(layers === undefined ? {} : { layers }),
          text: parsed.query,
          ...(parsed.entities === undefined ? {} : { entities: parsed.entities }),
          limit: parsed.limit,
          recordUse: false,
        })
        : undefined
      signal.throwIfAborted()

      const runsById = new Map<string, MemoryExplorerConsolidationRun>()
      for (const candidate of owners) {
        const rows = await optionalMemoryRead(
          () => this.ctx.memory.listConsolidationRuns(candidate, 10),
          [],
        )
        for (const row of rows) {
          runsById.set(row.id, {
            id: row.id,
            scopeKey: row.scopeKey,
            startedAt: row.startedAt.toISOString(),
            finishedAt: row.finishedAt.toISOString(),
            promotedCount: row.promotedCount,
            mergedCount: row.mergedCount,
            invalidatedCount: row.invalidatedCount,
            contradictions: row.contradictions.map(serializeContradiction),
            summary: row.summary,
          })
        }
      }

      const packedIds = new Set(bundle.facts.map(fact => fact.id))
      const trace = bundle.trace ?? fallbackRecall?.trace
      const pprPaths = (evidenceResult?.pprPaths ?? trace?.pprPaths ?? []).map(path => ({
        entities: [...path.entities].filter(entity => !isOpaqueIdentifier(entity)),
        hops: path.hops,
        score: path.score,
      })).filter(path => path.entities.length > 0)
      const layerTokenUsage: Partial<Record<MemoryExplorerLayer, number>> = {
        ...(trace?.layerTokenUsage ?? {}),
      }

      const reader = evidenceResult ?? bundle
      const sourceEvidence = reader.sourceEvidence
      const synthesizedAnswer = formatCleanMemoryText(evidenceResult?.answer
        ?? (sourceEvidence === undefined ? synthesizeMemoryAnswer(fallbackRecall?.items ?? bundle.facts, bundle.facts) : ''))
      const unresolvedGaps = (evidenceResult?.unresolvedGaps ?? [])
        .map(gap => formatCleanMemoryText(gap))
        .filter(gap => gap.length > 0)
      const counterEvidence = (evidenceResult?.counterEvidence ?? [])
        .map(item => ({ objectId: item.objectId, text: formatCleanMemoryText(item.text) }))
        .filter(item => item.text.length > 0)
      const chronologicalChains = (evidenceResult?.chronologicalChains ?? [])
        .map((chain) => {
          const subject = isOpaqueIdentifier(chain.subjectId) ? '' : formatCleanMemoryText(chain.subjectId)
          const predicate = formatCleanMemoryText(chain.predicate)
          const label = [subject, predicate].filter(part => part.length > 0).join(' · ')
          return {
            entity: label,
            steps: chain.entries.map(entry => formatCleanMemoryText(entry.statement)).filter(step => step.length > 0),
          }
        })
        .filter(chain => chain.entity.length > 0 && chain.steps.length > 0)
      const verifiedEvidenceCount = evidenceResult !== undefined
        ? evidenceResult.candidates.filter(item => item.objectKind === 'fact' && item.epistemicStatus === 'supported').length
        : bundle.facts.length

      return {
        query: parsed.query,
        answer: synthesizedAnswer,
        scopesSearched: (trace?.scopesSearched ?? scopes).map(scope => ({
          layer: scope.layer,
          id: scope.id,
        })),
        seedEntities: [...(trace?.seedEntities ?? [])].filter(e => !isOpaqueIdentifier(e)),
        pprHops: trace?.pprHops ?? 0,
        pprPaths,
        candidatesEvaluated: Math.max(trace?.candidatesEvaluated ?? bundle.facts.length, evidenceResult?.candidates.length ?? 0),
        scoreBreakdown: (trace?.scoreBreakdown ?? []).map(entry => ({
          factId: entry.factId,
          statement: formatCleanMemoryText(entry.statement),
          scopeLayer: entry.scopeLayer,
          scopeId: entry.scopeId,
          trust: entry.trust,
          ppr: entry.ppr,
          fts: entry.fts,
          vector: entry.vector,
          recency: entry.recency,
          entityBonus: entry.entityBonus,
          trustWeight: entry.trustWeight,
          total: entry.total,
          packed: packedIds.has(entry.factId),
        })),
        contradictions: bundle.contradictions.map(serializeContradiction),
        tokenBudgetUsed: evidenceResult?.tokenBudgetUsed ?? bundle.tokens,
        tokenBudgetMax: evidenceResult?.tokenBudgetMax ?? parsed.tokenBudget,
        layerTokenUsage,
        durationMs: evidenceResult?.durationMs ?? trace?.durationMs ?? 0,
        compiledFactsCount: bundle.facts.length,
        compiledEpisodesCount: bundle.episodes.length,
        compiledProceduresCount: bundle.procedures?.length ?? 0,
        recentConsolidations: [...runsById.values()]
          .sort((left, right) => right.finishedAt.localeCompare(left.finishedAt))
          .slice(0, 6),
        verifiedEvidenceCount,
        ...(sourceEvidence === undefined ? {} : { sourceEvidence }),
        ...(reader.readerReceipt === undefined ? {} : { readerReceipt: reader.readerReceipt }),
        ...(unresolvedGaps.length > 0 ? { unresolvedGaps } : {}),
        ...(evidenceResult?.abstentionRequired === true ? { abstentionRequired: true } : {}),
        ...(evidenceResult !== undefined && evidenceResult.degradedChannels.length > 0
          ? { degradedChannels: [...evidenceResult.degradedChannels] }
          : {}),
        ...(counterEvidence.length > 0 ? { counterEvidence } : {}),
        ...(chronologicalChains.length > 0 ? { chronologicalChains } : {}),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Read the exact bi-temporal supersession version chain and lifecycle events for one fact.
   * @param request - fact id to inspect.
   * @param signal - cancellation for this call.
   * @returns ordered version chain and lifecycle events.
   * @throws RemoteError when unsigned, invalid, or reading memory fails.
   */
  @Remote
  async getFactHistory(
    request: MemoryExplorerFactRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerFactHistoryResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseFactHistoryRequest(request)
    const factId = parsed.factId
    const temporal = parsed.validAt !== undefined || parsed.recordedAt !== undefined
    const owner = this.memoryOwner(asker.spaceId)
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    const owners = this.candidateOwners(asker, owner, unboundSessions)
    const engine = this.ctx.get('memoryEngine')
    try {
      const scopes = this.explorerScopes(asker, owners, 'all', unboundSessions)
      let best: {
        readonly versions: readonly MemoryFact[]
        readonly lifecycleEvents: readonly MemoryLifecycleEvent[]
      } = { versions: [], lifecycleEvents: [] }
      let engineHistory: EngineBitemporalHistoryResult | undefined
      if (temporal) {
        if (engine === undefined) throw unavailable('memory-search', 'Point-in-time memory history is unavailable.')
        engineHistory = await engine.getBitemporalHistory(owner, factId, {
          scopes,
          validAt: parsed.validAt,
          recordedAt: parsed.recordedAt,
        })
      } else {
        for (const candidate of owners) {
          const read = () => this.ctx.memory.getFactHistory(candidate, FactId(factId), scopes)
          const result = await optionalMemoryRead(read, {
            factId: FactId(factId), versions: [], lifecycleEvents: [],
          })
          signal.throwIfAborted()
          if (result.versions.length > best.versions.length || result.lifecycleEvents.length > best.lifecycleEvents.length) {
            best = result
            if (best.versions.length > 0) break
          }
        }
        if (engine !== undefined) {
          const read = () => engine.getBitemporalHistory(owner, factId, { scope: best.versions[0]?.scope })
          engineHistory = await optionalEngineCall(read, undefined)
        }
      }
      signal.throwIfAborted()
      const versionsSource = temporal
        ? (engineHistory?.versions ?? []).map(versionToMemoryFact)
        : engineHistory !== undefined && engineHistory.versions.length > 0
          ? engineHistory.versions.map(versionToMemoryFact)
          : best.versions
      const versionsRaw = versionsSource.map(fact => serializeFact(fact, owner))
      const sourceIds = [...new Set(versionsRaw.map(fact => fact.sourceSessionId))]
      const titles = await this.resolveReadableSessionTitles(asker, sourceIds, signal)
      const sourceObservations = (engineHistory?.sourceObservations ?? []).map(obs => ({
        observationId: obs.observationId,
        sessionId: obs.sessionId,
        speakerRole: obs.speakerRole,
        content: formatCleanMemoryText(obs.content),
        ...(obs.eventTime === null ? {} : { eventTime: obs.eventTime }),
        receivedAt: obs.receivedAt,
      }))
      return {
        factId,
        versions: versionsRaw.map(fact => ({
          ...fact,
          sourceTitle: titles.get(fact.sourceSessionId)
            ?? (typeof fact.metadata?.['refLabel'] === 'string' && fact.metadata['refLabel'].trim().length > 0
              ? fact.metadata['refLabel'].trim()
              : undefined),
        })),
        lifecycleEvents: temporal ? [] : best.lifecycleEvents.map(serializeLifecycleEvent),
        ...(sourceObservations.length > 0 ? { sourceObservations } : {}),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Query the bi-temporal knowledge graph at a specific point in time (`asOf`) or scope/entity slice.
   * @param request - optional `asOf` ISO instant, layer filters, focus entity, and invalidated toggle.
   * @param signal - cancellation for this call.
   * @returns edges, detected communities, and entity summaries for the requested graph slice.
   * @throws RemoteError when unsigned, invalid, or reading memory fails.
   */
  @Remote
  async queryGraph(
    request: MemoryExplorerGraphQueryRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerGraphQueryResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseGraphQueryRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    const owners = this.candidateOwners(asker, owner, unboundSessions)
    const layers = parsed.layers !== undefined
      ? parsed.layers
      : (parsed.layer === 'all' ? undefined : [parsed.layer])
    const scopes = this.explorerScopes(asker, owners, parsed.layer, unboundSessions, layers)
    try {
      const [edgesRaw, factPage, rawEntitySummaries] = await Promise.all([
        optionalMemoryRead(
          () => this.ctx.memory.listEdges(owner, {
            scopes,
            ...(parsed.asOf === undefined ? {} : { asOf: parsed.asOf, recordedBy: parsed.asOf }),
            ...(parsed.entity === undefined ? {} : { entity: parsed.entity }),
            includeInvalidated: parsed.includeInvalidated,
            limit: parsed.limit,
          }),
          [],
        ),
        optionalMemoryRead(
          () => this.ctx.memory.listFacts({
            resident: owner,
            scopes,
            includeArchived: parsed.includeInvalidated,
            includePaused: true,
            ...(parsed.entity === undefined ? {} : { entity: parsed.entity }),
            limit: Math.min(500, parsed.limit),
          }),
          { items: [] },
        ),
        optionalMemoryRead(
          () => this.ctx.memory.listEntitySummaries({
            scopeIds: [asker.spaceId],
            limit: 160,
          }),
          [],
        ),
      ])
      signal.throwIfAborted()
      const edges = edgesRaw.map(serializeEdge)
      const facts = factPage.items.map(fact => serializeFact(fact, owner))
      const communities = detectMemoryCommunities(edges, facts)
      const entitySummaries = mergeEntitySummaries(rawEntitySummaries, facts, edges)
      return { edges, communities, entitySummaries }
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Apply a bulk lifecycle action (`pause`, `resume`, `pin`, `unpin`, `forget`, `restore`, `verify`) to multiple facts.
   * @param request - fact ids, action, and optional reason.
   * @param signal - cancellation for this call.
   * @returns succeeded and failed fact ids.
   * @throws RemoteError when unsigned, invalid, or mutation fails.
   */
  @Remote
  async batchMutateMemories(
    request: MemoryExplorerBatchRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerBatchResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseBatchRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    const owners = this.candidateOwners(asker, owner, unboundSessions)
    const actor = { kind: 'human' as const, principal: asker.principalId }
    const now = new Date()
    try {
      const succeeded: string[] = []
      let remaining: FactId[] = parsed.factIds.map(FactId)
      const failureReasons = new Map<string, string>()
      for (const candidate of owners) {
        if (remaining.length === 0) break
        const result = await this.ctx.memory.batchMutateFacts(
          candidate,
          remaining,
          parsed.action,
          actor,
          now,
          parsed.reason,
        )
        signal.throwIfAborted()
        for (const id of result.succeeded) {
          succeeded.push(id)
          failureReasons.delete(id)
        }
        const nextRemaining: FactId[] = []
        for (const entry of result.failed) {
          failureReasons.set(entry.factId, entry.reason)
          nextRemaining.push(entry.factId)
        }
        remaining = nextRemaining
      }
      return {
        succeeded,
        failed: remaining.map(factId => ({
          factId,
          reason: failureReasons.get(factId) ?? 'Not found',
        })),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Create a direct bi-temporal knowledge graph edge between two entities.
   * @param request - source entity, relation label, target entity, and optional layer/fact linkage.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the stored edge id.
   * @throws RemoteError when unsigned, invalid, or persistence fails.
   */
  @Remote
  async createEdge(
    request: MemoryExplorerCreateEdgeRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseCreateEdgeRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const scope = this.writeScopeForLayer(asker, owner, parsed.layer)
    try {
      const edgeId = await this.ctx.memory.recordEdge({
        resident: owner,
        scope,
        sourceEntity: parsed.sourceEntity,
        relation: parsed.relation,
        targetEntity: parsed.targetEntity,
        ...(parsed.factId === undefined ? {} : { factId: FactId(parsed.factId) }),
        ...(parsed.multiValued === undefined ? {} : { multiValued: parsed.multiValued }),
        validFrom: new Date(),
      })
      return { ok: true, edgeId }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Non-destructively invalidate one knowledge graph edge while retaining bi-temporal history.
   * @param request - edge id to invalidate.
   * @param signal - cancellation for this call.
   * @returns mutation receipt naming the invalidated edge id.
   * @throws RemoteError when unsigned, invalid, missing, or inaccessible.
   */
  @Remote
  async invalidateEdge(
    request: MemoryExplorerInvalidateEdgeRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerMutationResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const edgeId = requireEdgeId(request)
    const owner = this.memoryOwner(asker.spaceId)
    try {
      const unbound = await this.unboundLocalSessionIds(asker, signal)
      const scopes = this.explorerScopes(asker, this.candidateOwners(asker, owner, unbound), 'all', unbound)
        .filter(scope => scope.layer !== 'global' || scope.id === asker.principalId)
      this.assertAsker(asker)
      signal.throwIfAborted()
      await this.ctx.memory.invalidateEdge(owner, MemoryEdgeId(edgeId), new Date(), 'Invalidated from Memory Explorer', scopes)
      return { ok: true, edgeId }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Update an entity's Zep-style narrative profile summary and type.
   * @param request - entity name and optional updated type or narrative summary.
   * @param signal - cancellation for this call.
   * @returns updated entity profile summary.
   * @throws RemoteError when unsigned, invalid, or persistence fails.
   */
  @Remote
  async updateEntityProfile(
    request: MemoryExplorerUpdateEntityRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerEntitySummary> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseUpdateEntityRequest(request)
    try {
      const updated = await this.ctx.memory.updateEntitySummary(asker.spaceId, parsed.entityName, {
        ...(parsed.entityType === undefined ? {} : { entityType: parsed.entityType }),
        ...(parsed.summary === undefined ? {} : { summary: parsed.summary }),
      })
      signal.throwIfAborted()
      return {
        entityName: updated.entityName,
        entityType: updated.entityType,
        summary: updated.summary,
        mentionCount: updated.mentionCount,
        updatedAt: updated.updatedAt,
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Merge one or more duplicate entity names into a canonical entity within the Space.
   * @param request - canonical display name and alias names to merge.
   * @param signal - cancellation for this call.
   * @returns count of rewritten entity and edge references.
   * @throws RemoteError when unsigned, invalid, or persistence fails.
   */
  @Remote
  async mergeEntities(
    request: MemoryExplorerMergeEntitiesRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerMergeEntitiesResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseMergeEntitiesRequest(request)
    try {
      const updatedReferences = await this.ctx.memory.mergeEntities(
        asker.spaceId,
        parsed.canonicalName,
        parsed.aliasNames,
      )
      signal.throwIfAborted()
      return { ok: true, updatedReferences }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Trigger incremental or forced workspace memory backfill across pages, comms, tasks, goals, and sessions.
   * @param request - optional `force` flag to ignore watermarks and re-scan.
   * @param signal - cancellation for this call.
   * @returns summary counts of processed sources and ingested items.
   * @throws RemoteError when unsigned, invalid, or backfill fails.
   */
  @Remote
  async triggerBackfill(
    request: MemoryExplorerBackfillRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerBackfillResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseBackfillRequest(request)
    try {
      const summary = await this.ctx.memory.backfillWorkspaceMemory({
        ...(parsed.force ? { force: true } : {}),
        spaceId: asker.spaceId,
        principalId: asker.principalId,
      })
      signal.throwIfAborted()
      return summary
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Export Space memories, edges, and entity summaries as portable JSON or Markdown.
   * @param request - target format (`json` or `markdown`), optional layer filter, and archive toggle.
   * @param signal - cancellation for this call.
   * @returns portable serialized bundle with filename and record counts.
   * @throws RemoteError when unsigned, invalid, or reading memory fails.
   */
  @Remote
  async exportMemories(
    request: MemoryExplorerExportRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerExportResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseExportRequest(request)
    const owner = this.memoryOwner(asker.spaceId)
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    const owners = this.candidateOwners(asker, owner, unboundSessions)
    const scopes = this.explorerScopes(asker, owners, parsed.layer, unboundSessions)
    try {
      const [factPage, edgesRaw, rawSummaries, rawAliases] = await Promise.all([
        this.ctx.memory.listFacts({
          resident: owner,
          scopes,
          includeArchived: parsed.includeArchived,
          includePaused: true,
          limit: 500,
        }),
        optionalMemoryRead(
          () => this.ctx.memory.listEdges(owner, {
            scopes,
            includeInvalidated: parsed.includeArchived,
            limit: 500,
          }),
          [],
        ),
        optionalMemoryRead(
          () => this.ctx.memory.listEntitySummaries({ scopeIds: [asker.spaceId], limit: 200 }),
          [],
        ),
        optionalMemoryRead(
          () => this.ctx.memory.listEntityAliases(asker.spaceId),
          [],
        ),
      ])
      signal.throwIfAborted()
      const facts = factPage.items.map(fact => serializeFact(fact, owner))
      const edges = edgesRaw.map(serializeEdge)
      const entities = mergeEntitySummaries(rawSummaries, facts, edges)
      const aliases = rawAliases.map(serializeEntityAlias)
      const stamp = new Date().toISOString().slice(0, 10)
      if (parsed.format === 'json') {
        const payload = {
          version: 1,
          exportedAt: new Date().toISOString(),
          spaceId: asker.spaceId,
          facts,
          edges,
          entities,
          aliases,
        }
        return {
          format: 'json',
          filename: `orsus-memory-${stamp}.json`,
          content: JSON.stringify(payload, null, 2),
          factCount: facts.length,
          edgeCount: edges.length,
        }
      }
      const lines: string[] = [
        `# Memory Export (${stamp})`,
        '',
        `- Facts: ${facts.length}`,
        `- Relations: ${edges.length}`,
        `- Entities: ${entities.length}`,
        '',
        '## Memories',
        '',
      ]
      for (const fact of facts) {
        const flags = [
          fact.scopeLayer,
          fact.kind,
          fact.pinned ? 'pinned' : undefined,
          fact.paused ? 'paused' : undefined,
          fact.archivedAt !== undefined || fact.invalidAt !== undefined ? 'archived' : undefined,
        ].filter(Boolean).join(', ')
        lines.push(`- [${flags}] ${formatCleanMemoryText(fact.statement)}`)
      }
      if (edges.length > 0) {
        lines.push('', '## Relations', '')
        for (const edge of edges) {
          lines.push(`- ${edge.sourceEntity} —[${edge.relation}]→ ${edge.targetEntity}`)
        }
      }
      if (entities.length > 0) {
        lines.push('', '## Entities', '')
        for (const entity of entities) {
          lines.push(`- **${entity.entityName}** (${entity.entityType}): ${entity.summary}`)
        }
      }
      return {
        format: 'markdown',
        filename: `orsus-memory-${stamp}.md`,
        content: lines.join('\n'),
        factCount: facts.length,
        edgeCount: edges.length,
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Create or update one OpenMemory per-client access control policy.
   * @param request - target client id and pause/read/write/layer permissions.
   * @param signal - cancellation for this call.
   * @returns persisted client ACL entry.
   * @throws RemoteError when unsigned, invalid, or persistence fails.
   */
  @Remote
  async setClientAcl(
    request: MemoryExplorerSetClientAclRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerClientAcl> {
    signal.throwIfAborted()
    this.authenticate()
    const parsed = parseSetClientAclRequest(request)
    try {
      const saved = await this.ctx.memory.setClientAcl(parsed.clientId, {
        ...(parsed.paused === undefined ? {} : { paused: parsed.paused }),
        ...(parsed.canRead === undefined ? {} : { canRead: parsed.canRead }),
        ...(parsed.canWrite === undefined ? {} : { canWrite: parsed.canWrite }),
        ...(parsed.allowedLayers === undefined ? {} : { allowedLayers: parsed.allowedLayers }),
      })
      signal.throwIfAborted()
      return serializeClientAcl(saved)
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Read active Orsus memory engine status, configured LLM bindings (zero secrets), local retrieval model
   * tier/readiness, doctor diagnostics, and experimental switches.
   * @param request - empty object request.
   * @param signal - cancellation for this call.
   * @returns complete non-secret engine status snapshot.
   * @throws RemoteError when unsigned, invalid, or reading engine status fails.
   */
  @Remote
  async getEngineStatus(
    request: MemoryExplorerEmptyRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerEngineStatus> {
    signal.throwIfAborted()
    this.authenticate()
    requireEmptyRequest(request)
    const engine = this.ctx.get('memoryEngine')
    try {
      if (engine !== undefined) {
        const snapshot = await engine.getEngineStatus()
        signal.throwIfAborted()
        return sanitizeEngineStatus(snapshot)
      }
      return defaultOfflineEngineStatus()
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Update non-secret Orsus memory engine settings (storage mode, role overrides from configured Orsus models,
   * and experimental switches). Rejects any credential or API key fields.
   * @param request - validated settings patch.
   * @param signal - cancellation for this call.
   * @returns updated engine status snapshot.
   * @throws RemoteError when unsigned, invalid, or persisting settings fails.
   */
  @Remote
  async updateEngineSettings(
    request: MemoryExplorerUpdateEngineSettingsRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerEngineStatus> {
    signal.throwIfAborted()
    this.authenticate()
    const parsed = parseUpdateEngineSettingsRequest(request)
    const engine = this.ctx.get('memoryEngine')
    const normalizedPostgresUrl = parsed.postgresUrl === undefined
      ? undefined
      : applyPostgresConnectionParams(parsed.postgresUrl, parsed.sslMode, parsed.maxPoolSize)
    try {
      if (engine !== undefined) {
        const updated = await engine.updateEngineSettings({
          ...(parsed.storageMode === undefined ? {} : { storageMode: parsed.storageMode }),
          ...(normalizedPostgresUrl === undefined ? {} : { postgresUrl: normalizedPostgresUrl }),
          ...(parsed.llmRoleOverrides === undefined ? {} : { llmRoleOverrides: parsed.llmRoleOverrides }),
        })
        signal.throwIfAborted()
        return {
          ...sanitizeEngineStatus(updated),
          ...(parsed.sslMode === undefined ? {} : { postgresSslMode: parsed.sslMode }),
          ...(parsed.maxPoolSize === undefined ? {} : { postgresMaxPoolSize: parsed.maxPoolSize }),
        }
      }
      const fallback = defaultOfflineEngineStatus()
      return {
        ...fallback,
        storageMode: parsed.storageMode ?? fallback.storageMode,
        ...(parsed.sslMode === undefined ? {} : { postgresSslMode: parsed.sslMode }),
        ...(parsed.maxPoolSize === undefined ? {} : { postgresMaxPoolSize: parsed.maxPoolSize }),
        llm: {
          ...fallback.llm,
          roleOverrides: parsed.llmRoleOverrides ?? fallback.llm.roleOverrides,
        },
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Test connectivity to an optional PostgreSQL + ParadeDB backend without storing or echoing credentials.
   * @param request - PostgreSQL connection string, optional SSL mode, and optional pool size to test.
   * @param signal - cancellation for this call.
   * @returns sanitized connection test verdict, host display, and measured latency.
   * @throws RemoteError when unsigned, malformed, or probing fails.
   */
  @Remote
  async testPostgresConnection(
    request: MemoryExplorerTestPostgresRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerTestPostgresResult> {
    signal.throwIfAborted()
    this.authenticate()
    const parsed = parseTestPostgresRequest(request)
    const effectiveConnectionString = applyPostgresConnectionParams(
      parsed.connectionString,
      parsed.sslMode,
      parsed.maxPoolSize,
    )
    const sanitizedHostDisplay = sanitizePostgresHostDisplay(effectiveConnectionString)
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined) {
      return {
        ok: false,
        ...(sanitizedHostDisplay === undefined ? {} : { sanitizedHostDisplay }),
        detail: 'PostgreSQL probe requires the Orsus memory engine plugin.',
      }
    }
    try {
      const result = await engine.testPostgresConnection({ connectionString: effectiveConnectionString })
      signal.throwIfAborted()
      return {
        ok: result.ok,
        ...(result.latencyMs === undefined ? {} : { latencyMs: result.latencyMs }),
        ...(sanitizedHostDisplay === undefined ? {} : { sanitizedHostDisplay }),
        detail: formatCleanMemoryText(redactPostgresCredentials(result.detail)),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Download, verify, cancel, unload, remove, or cancel background reindex for local retrieval model packs.
   * @param request - local model lifecycle action and optional pack/tier/mirror overrides.
   * @param signal - cancellation for this call.
   * @returns updated engine status snapshot reflecting Tier 0 / Tier 1 state.
   * @throws RemoteError when unsigned, invalid, or the local model action fails.
   */
  @Remote
  async manageLocalModel(
    request: MemoryExplorerLocalModelActionRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerEngineStatus> {
    signal.throwIfAborted()
    this.authenticate()
    const parsed = parseLocalModelActionRequest(request)
    const engine = this.ctx.get('memoryEngine')
    try {
      if (engine === undefined) return defaultOfflineEngineStatus()
      const extended = engine as typeof engine & {
        readonly verifyLocalModelPack?: (input?: { readonly tier?: 'tier1_eco' | 'tier1_balanced' }) => Promise<EngineStatusSnapshot>
        readonly removeLocalModelPack?: (input?: { readonly tier?: 'tier1_eco' | 'tier1_balanced' }) => Promise<EngineStatusSnapshot>
        readonly cancelLocalModelReindex?: () => Promise<EngineStatusSnapshot>
      }
      if (parsed.action === 'download' && typeof engine.downloadLocalModelPack === 'function') {
        const next = await engine.downloadLocalModelPack({
          ...(parsed.tier === undefined ? {} : { tier: parsed.tier }),
          ...(parsed.packId === undefined ? {} : { packId: parsed.packId }),
          ...(parsed.provisionRuntimeIfMissing === undefined
            ? {}
            : { provisionRuntimeIfMissing: parsed.provisionRuntimeIfMissing }),
          ...(parsed.mirror === undefined ? {} : { mirror: parsed.mirror }),
        })
        signal.throwIfAborted()
        return sanitizeEngineStatus(next)
      }
      if (parsed.action === 'cancel' && typeof engine.cancelLocalModelDownload === 'function') {
        const next = await engine.cancelLocalModelDownload()
        signal.throwIfAborted()
        return sanitizeEngineStatus(next)
      }
      if (parsed.action === 'verify') {
        if (typeof extended.verifyLocalModelPack === 'function') {
          const next = await extended.verifyLocalModelPack(parsed.tier === undefined ? undefined : { tier: parsed.tier })
          signal.throwIfAborted()
          return sanitizeEngineStatus(next)
        }
        if (typeof engine.runDoctor === 'function') {
          await engine.runDoctor()
        }
        const status = await engine.getEngineStatus()
        signal.throwIfAborted()
        return sanitizeEngineStatus(status)
      }
      if (parsed.action === 'remove-pack') {
        if (typeof extended.removeLocalModelPack === 'function') {
          const next = await extended.removeLocalModelPack(parsed.tier === undefined ? undefined : { tier: parsed.tier })
          signal.throwIfAborted()
          return sanitizeEngineStatus(next)
        }
        if (typeof engine.unloadLocalModelPack === 'function') {
          const next = await engine.unloadLocalModelPack({ clearCache: true })
          signal.throwIfAborted()
          return sanitizeEngineStatus(next)
        }
      }
      if (parsed.action === 'cancel-reindex') {
        if (typeof extended.cancelLocalModelReindex === 'function') {
          const next = await extended.cancelLocalModelReindex()
          signal.throwIfAborted()
          return sanitizeEngineStatus(next)
        }
      }
      if ((parsed.action === 'unload' || parsed.action === 'clear-cache') && typeof engine.unloadLocalModelPack === 'function') {
        const next = await engine.unloadLocalModelPack({ clearCache: parsed.action === 'clear-cache' })
        signal.throwIfAborted()
        return sanitizeEngineStatus(next)
      }
      const status = await engine.getEngineStatus()
      signal.throwIfAborted()
      return sanitizeEngineStatus(status)
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Execute a live readiness (`doctor`) health probe across storage, local retrieval models, indexes, and retain flush.
   * @param request - empty object request.
   * @param signal - cancellation for this call.
   * @returns structured doctor readiness report.
   * @throws RemoteError when unsigned, invalid, or probing fails.
   */
  @Remote
  async runEngineDoctor(
    request: MemoryExplorerEmptyRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerDoctorReport> {
    signal.throwIfAborted()
    this.authenticate()
    requireEmptyRequest(request)
    const engine = this.ctx.get('memoryEngine')
    try {
      if (engine !== undefined && typeof engine.runDoctor === 'function') {
        const report = await engine.runDoctor()
        signal.throwIfAborted()
        return {
          status: report.status,
          checkedAt: report.checkedAt,
          database: { ...report.database, detail: formatCleanMemoryText(report.database.detail) },
          models: { ...report.models, detail: formatCleanMemoryText(report.models.detail) },
          indexes: { ...report.indexes, detail: formatCleanMemoryText(report.indexes.detail) },
          ...(report.retainFlush === undefined
            ? {}
            : { retainFlush: { ...report.retainFlush, detail: formatCleanMemoryText(report.retainFlush.detail) } }),
          ...(report.remediationAction === undefined ? {} : { remediationAction: report.remediationAction }),
        }
      }
      if (engine !== undefined) {
        const status = await engine.getEngineStatus()
        signal.throwIfAborted()
        return sanitizeEngineStatus(status).doctor
      }
      return defaultOfflineEngineStatus().doctor
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Create a consistent backup snapshot of the embedded memory store alongside durable tombstones.
   * @param request - optional destination path.
   * @param signal - cancellation for this call.
   * @returns backup file path, size in bytes, and tombstone count.
   * @throws RemoteError when unsigned, invalid, or the active engine does not support backup.
   */
  @Remote
  async createBackup(
    request: MemoryExplorerBackupRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerBackupResult> {
    signal.throwIfAborted()
    this.authenticate()
    const parsed = parseBackupRequest(request)
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined || typeof engine.createBackup !== 'function') {
      throw unavailable('publication', 'Memory backup is unavailable on the active engine.')
    }
    try {
      const result = await engine.createBackup(parsed)
      signal.throwIfAborted()
      return {
        ok: result.ok,
        backupPath: result.backupPath,
        bytes: result.bytes,
        tombstonesCount: result.tombstonesCount,
        createdAt: result.createdAt,
        detail: formatCleanMemoryText(result.detail),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Restore a local backup snapshot while replaying durable tombstones so deleted records never resurrect.
   * @param request - backup file path and optional tombstone replay toggle.
   * @param signal - cancellation for this call.
   * @returns restore verification receipt.
   * @throws RemoteError when unsigned, invalid, or the active engine does not support restore.
   */
  @Remote
  async restoreBackup(
    request: MemoryExplorerRestoreRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerRestoreResult> {
    signal.throwIfAborted()
    this.authenticate()
    const parsed = parseRestoreRequest(request)
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined || typeof engine.restoreBackup !== 'function') {
      throw unavailable('publication', 'Tombstone-safe restore is unavailable on the active engine.')
    }
    try {
      const result = await engine.restoreBackup(parsed)
      signal.throwIfAborted()
      return {
        ok: result.ok,
        restoredFromPath: result.restoredFromPath,
        factsPurgedByTombstones: result.factsPurgedByTombstones,
        readBarrierLifted: result.readBarrierLifted,
        restoredAt: result.restoredAt,
        detail: formatCleanMemoryText(result.detail),
      }
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * Execute one self-healing remediation action recommended by `doctor`.
   * @param request - remediation action identifier.
   * @param signal - cancellation for this call.
   * @returns refreshed engine status snapshot.
   * @throws RemoteError when unsigned, invalid, or repair fails.
   */
  @Remote
  async repairEngine(
    request: MemoryExplorerRepairEngineRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerEngineStatus> {
    signal.throwIfAborted()
    this.authenticate()
    const parsed = parseRepairEngineRequest(request)
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined || typeof engine.repairEngine !== 'function') {
      throw unavailable('publication', 'Self-healing repair is unavailable on the active engine.')
    }
    try {
      const next = await engine.repairEngine(parsed)
      signal.throwIfAborted()
      return sanitizeEngineStatus(next)
    } catch (error) {
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  /**
   * List consolidated Mental Models (`profile`, `timeline`, `topic`, `entity`, `environment`) across authorized scopes.
   * @param request - optional model kind filter and limit.
   * @param signal - cancellation for this call.
   * @returns sanitized Mental Models ready for Memory Studio display.
   * @throws RemoteError when unsigned, invalid, or storage read fails.
   */
  @Remote
  async listMentalModels(
    request: MemoryExplorerListMentalModelsRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerListMentalModelsResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseListMentalModelsRequest(request)
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined || typeof engine.listMentalModels !== 'function') {
      return { models: [] }
    }
    const resident = ResidentId(`space:${asker.spaceId}`)
    const scopes: readonly MemoryScope[] = [
      { layer: 'space', id: asker.spaceId },
      { layer: 'global', id: 'global' },
    ]
    try {
      const rows = await engine.listMentalModels(resident, {
        scopes,
        ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
        ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      })
      signal.throwIfAborted()
      return { models: rows.map(sanitizeMentalModel) }
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Trigger LLM-native Reflect consolidation to refresh Profile, Timeline, Topic, Entity, and Environment summaries.
   * @param request - optional force refresh toggle.
   * @param signal - cancellation for this call.
   * @returns refreshed summaries (Mental Models), or an explicit `llmNotConfigured` flag when Orsus has no configured LLM.
   * @throws RemoteError when unsigned, invalid, or reflection fails unexpectedly.
   */
  @Remote
  async triggerReflect(
    request: MemoryExplorerTriggerReflectRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerTriggerReflectResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const parsed = parseTriggerReflectRequest(request)
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined || typeof engine.triggerReflect !== 'function') {
      throw unavailable('publication', 'Knowledge reflection is unavailable on the active engine.')
    }
    const resident = ResidentId(`space:${asker.spaceId}`)
    try {
      const result = await engine.triggerReflect(resident, {
        scope: { layer: 'space', id: asker.spaceId },
        ...(parsed.force === undefined ? {} : { force: parsed.force }),
      })
      signal.throwIfAborted()
      return {
        updatedModels: result.updatedModels.map(sanitizeMentalModel),
        ...(result.skippedReason === undefined ? {} : { skippedReason: formatCleanMemoryText(result.skippedReason) }),
      }
    } catch (error) {
      if (isLlmNotConfiguredError(error)) {
        return { updatedModels: [], llmNotConfigured: true }
      }
      this.mapMemoryError(error, signal, 'publication')
    }
  }

  private authenticate(): Asker {
    const invocation = this.ctx.invocation
    if (invocation === undefined || invocation.peer.signal.aborted) throw unauthenticated()
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated()
    let members
    try {
      members = this.ctx.spaceRegistry.listMembers(member.spaceId)
    } catch (error) {
      if (isAbort(error)) throw error
      throw unauthenticated()
    }
    if (!members.some(item => item.principalId === member.principalId && item.status === 'active')) throw unauthenticated()
    return { ...member, peer: invocation.peer }
  }

  private assertAsker(expected: Asker): void {
    const current = this.authenticate()
    if (current.peer !== expected.peer || current.spaceId !== expected.spaceId || current.principalId !== expected.principalId) {
      throw unauthenticated()
    }
  }

  private memoryOwner(spaceId: string): ResidentId {
    const admission = this.ctx.get('workforceAdmission')
    const safe = this.ctx.residents.list().filter((resident) => {
      return safeAssistant(resident, spaceId) && admission?.refusal(resident.id, 'assignment') === undefined
    })
    if (safe.length === 1 && safe[0] !== undefined) return safe[0].id
    const activeInSpace = this.ctx.residents.list().find(
      resident => resident.state === 'active' && resident.charter.personaPage.spaceId === spaceId,
    )
    if (activeInSpace !== undefined) return activeInSpace.id
    return ResidentId(`space:${spaceId}`)
  }

  private async ensureInitialBackfill(asker: Asker, signal: AbortSignal): Promise<void> {
    if (this.lazyBackfillAttempted) return
    this.lazyBackfillAttempted = true
    try {
      const hasWatermarks = await this.ctx.memory.hasIngestionWatermarks()
      signal.throwIfAborted()
      if (!hasWatermarks) {
        void this.ctx.memory.backfillWorkspaceMemory({
          spaceId: asker.spaceId,
          principalId: asker.principalId,
        }).catch((error: unknown) => {
          this.ctx.logger.warn(`knowledge: background workspace memory backfill failed: ${String(error)}`)
        })
      }
    } catch (error: unknown) {
      if (signal.aborted || isAbort(error)) throw error
      this.ctx.logger.warn(`knowledge: lazy workspace memory backfill failed: ${String(error)}`)
    }
  }

  private isPrimarySpace(spaceId: string): boolean {
    const space = this.ctx.spaceRegistry as {
      listSpaces?(): readonly { readonly id: string; readonly archived?: boolean; readonly lifecycle?: string }[]
    }
    if (typeof space.listSpaces !== 'function') return true
    try {
      const spaces = space.listSpaces()
      if (spaces.length === 0) return true
      const primary = spaces.find(item => item.archived !== true && item.lifecycle !== 'archived') ?? spaces[0]
      return primary === undefined || primary.id === spaceId
    } catch (error: unknown) {
      this.ctx.logger.warn(`knowledge: failed to inspect primary Space for scope resolution: ${String(error)}`)
      return true
    }
  }

  private async unboundLocalSessionIds(asker: Asker, signal: AbortSignal): Promise<readonly string[]> {
    const cacheKey = `${asker.spaceId}:${asker.principalId}`
    const now = Date.now()
    const cached = this.localSessionCache.get(cacheKey)
    if (cached !== undefined && cached.expiresAt > now) {
      return this.unboundExplorerSessions(asker, cached.ids).slice(0, 50)
    }

    const candidates = new Set<string>()
    const liveSessions = readLiveSessionsService(this.ctx)
    if (typeof liveSessions?.list === 'function') {
      try {
        for (const session of liveSessions.list()) {
          if (typeof session.id === 'string' && session.id.length > 0) candidates.add(session.id)
        }
      } catch (error: unknown) {
        this.ctx.logger.warn(`knowledge: live session registry lookup failed: ${String(error)}`)
      }
    }
    if (typeof this.ctx.sessionQuery.listSessions === 'function') {
      try {
        const records = await this.ctx.sessionQuery.listSessions(signal)
        for (const item of records) {
          if (typeof item.header.id === 'string' && item.header.id.length > 0) candidates.add(item.header.id)
        }
      } catch (error) {
        if (signal.aborted || isAbort(error)) throw error
        this.ctx.logger.warn(`knowledge: session listing failed during explorer discovery: ${String(error)}`)
      }
    }

    const ids = [...candidates]
    this.localSessionCache.set(cacheKey, { expiresAt: now + UNBOUND_SESSION_CACHE_TTL_MS, ids })
    return this.unboundExplorerSessions(asker, ids).slice(0, 50)
  }

  private unboundExplorerSessions(asker: Asker, ids: readonly string[]): readonly string[] {
    const catalog = this.ctx.spaceRegistry.sessionCatalog(asker.principalId)
    const managed = new Set([...catalog.managedSessionIds, ...catalog.bindings.map(binding => binding.sessionId)])
    return ids.filter(id => !managed.has(id))
  }

  private readableExplorerSessions(asker: Asker, ids: readonly string[]): ReadonlySet<string> {
    const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
    const local = this.localSessionCache.get(`${asker.spaceId}:${asker.principalId}`)?.ids ?? []
    const unbound = new Set(this.unboundExplorerSessions(asker, local))
    return new Set(ids.filter(id => allowed.has(id) || unbound.has(id)))
  }

  private async resolveReadableSessionTitles(
    asker: Asker,
    sourceIds: readonly string[],
    signal: AbortSignal,
  ): Promise<Map<string, string>> {
    const titles = new Map<string, string>()
    const readable = this.readableExplorerSessions(asker, sourceIds)
    const allowedIds = sourceIds.filter(id => readable.has(id))
    if (allowedIds.length === 0) return titles
    try {
      const observations = await this.ctx.sessionQuery.readTitleSnapshots(allowedIds.map(SessionId), signal)
      for (const observation of observations) {
        if (observation.status === 'fulfilled' && observation.value.title !== undefined) {
          titles.set(observation.sessionId, observation.value.title.title)
        }
      }
    } catch (error) {
      if (signal.aborted || isAbort(error)) throw error
    }
    return titles
  }

  private candidateOwners(
    asker: Asker,
    primary: ResidentId,
    unboundSessions: readonly string[] = [],
  ): readonly ResidentId[] {
    const seen = new Set<string>([primary])
    const owners: ResidentId[] = [primary]
    const add = (candidate: ResidentId): void => {
      if (seen.has(candidate)) return
      seen.add(candidate)
      owners.push(candidate)
    }
    for (const resident of this.ctx.residents.list()) {
      if (resident.state === 'active' && resident.charter.personaPage.spaceId === asker.spaceId) {
        add(resident.id)
      }
    }
    for (const sessionId of allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)) {
      add(ResidentId(`session:${sessionId}`))
    }
    for (const sessionId of unboundSessions) {
      add(ResidentId(`session:${sessionId}`))
    }
    add(ResidentId(`global:${asker.principalId}`))
    add(ResidentId(`space:${asker.spaceId}`))
    add(ResidentId(`project:${asker.spaceId}`))
    if (this.isPrimarySpace(asker.spaceId)) {
      add(ResidentId('global:default'))
      add(ResidentId('space:default'))
      add(ResidentId('project:default'))
    }
    return owners
  }

  private explorerScopes(
    asker: Asker,
    owners: readonly ResidentId[],
    layer: MemoryExplorerLayerFilter,
    unboundSessions: readonly string[] = [],
    explicitLayers?: readonly MemoryExplorerLayer[],
  ): readonly MemoryScope[] {
    const boundSessions = [...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)]
    const effectiveLayers = explicitLayers !== undefined && explicitLayers.length > 0
      ? explicitLayers
      : (layer === 'all' ? undefined : [layer])
    const canonical = resolveCanonicalMemoryScopes({
      principalId: asker.principalId,
      spaceId: asker.spaceId,
      projectId: asker.spaceId,
      extraSessionIds: [...boundSessions, ...unboundSessions, `space:${asker.spaceId}`],
      extraResidentIds: owners,
      includeDefaultWorkspaceFallback: this.isPrimarySpace(asker.spaceId),
      ...(effectiveLayers === undefined ? {} : { layers: effectiveLayers }),
    })
    return canonical.readScopes
  }

  private writeScopeForLayer(asker: Asker, owner: ResidentId, layer: MemoryExplorerLayer): MemoryScope {
    const firstSession = [...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)][0]
    const canonical = resolveCanonicalMemoryScopes({
      principalId: asker.principalId,
      spaceId: asker.spaceId,
      projectId: asker.spaceId,
      residentId: owner,
      sessionId: firstSession ?? `space:${asker.spaceId}`,
    })
    return canonical.writeScopes[layer]
  }

  private explorerSourceSession(asker: Asker): SessionId {
    const firstSession = [...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)][0]
    return SessionId(firstSession ?? `explorer:${asker.spaceId}`)
  }

  private async forAuthorizedOwner<T>(
    asker: Asker,
    primary: ResidentId,
    signal: AbortSignal,
    action: (owner: ResidentId) => Promise<T>,
  ): Promise<T> {
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    let lastNotFound: unknown
    for (const candidate of this.candidateOwners(asker, primary, unboundSessions)) {
      try {
        return await action(candidate)
      } catch (error) {
        if (error instanceof MemoryError && error.code === 'MEMORY_FACT_NOT_FOUND') {
          lastNotFound = error
          continue
        }
        throw error
      }
    }
    if (lastNotFound instanceof Error) throw lastNotFound
    throw notFound()
  }

  private mapMemoryError(
    error: unknown,
    signal: AbortSignal,
    stage: RemoteErrorDetailsMap['knowledge/unavailable']['stage'],
  ): never {
    if (signal.aborted) signal.throwIfAborted()
    if (isAbort(error) || error instanceof RemoteError) throw error
    if (error instanceof MemoryError) {
      if (error.code === 'MEMORY_FACT_NOT_FOUND' || error.code === 'MEMORY_PROCEDURE_NOT_FOUND') throw notFound()
      if (error.code === 'MEMORY_FORBIDDEN') throw forbidden()
      if (
        error.code === 'MEMORY_INVALID_REQUEST'
        || error.code === 'MEMORY_INVALID_INTERVAL'
        || error.code === 'MEMORY_FACT_ALREADY_INVALID'
      ) {
        throw badRequest()
      }
    }
    throw unavailable(stage)
  }

  private assistant(spaceId: string): ResidentView {
    const admission = this.ctx.get('workforceAdmission')
    const [match, another] = this.ctx.residents.list().filter((resident) => {
      return safeAssistant(resident, spaceId) && admission?.refusal(resident.id, 'assignment') === undefined
    })
    if (match === undefined || another !== undefined) throw unavailable('assistant')
    return match
  }

  private pageCitations(asker: VerifiedSpaceMember, resident: ResidentView, question: string): StoredCitation[] {
    const space = this.ctx.spaceRegistry
    const charter = charterPageIds(resident)
    const ordinary = new Set(space.ordinaryNavigationPageIds(asker.spaceId, asker.principalId))
    const citations: StoredCitation[] = []
    for (const hit of space.search(asker.spaceId, question, asker.principalId)) {
      if (citations.length >= this.config.maxPageHits) break
      if (!charter.has(hit.pageId) || !ordinary.has(hit.pageId)) continue
      const page = space.getPage(hit.pageId)
      if (page === undefined || page.spaceId !== asker.spaceId) continue
      const revision = this.readablePage(hit.pageId, asker.principalId)
      if (revision === undefined) continue
      citations.push({
        kind: 'page', pageId: hit.pageId, revisionId: revision.id, title: hit.title,
        excerpt: revision.text.slice(0, this.config.excerptChars),
      })
    }
    return citations
  }

  private readablePage(pageId: string, principalId: string): { readonly id: string; readonly text: string } | undefined {
    const space = this.ctx.spaceRegistry
    const current = space.resolveReadableRevision(pageId, principalId)
    if (current === undefined || current.text === null || current.text.length === 0) return undefined
    try {
      space.assertPageAction(pageId, principalId, 'read', current.id)
    } catch (error) {
      if (error instanceof SpaceStateError) return undefined
      throw error
    }
    const pinned = space.resolveReadableRevision(pageId, principalId, current.id)
    if (pinned === undefined || pinned.text === null || pinned.text.length === 0) return undefined
    return { id: pinned.id, text: pinned.text }
  }

  private async sessionCitations(asker: VerifiedSpaceMember, question: string, signal: AbortSignal):
  Promise<Extract<StoredCitation, { kind: 'session' }>[] | null> {
    const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
    if (allowed.size === 0) return []
    let page
    try {
      page = await this.ctx.sessionQuery.searchSessions({
        query: question,
        sessionFilters: [{ kind: 'id', values: [...allowed].map(id => SessionId(id)) }],
        limit: this.config.maxSessionHits,
      }, { signal })
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SEARCH_DISABLED') return null
      throw error
    }
    signal.throwIfAborted()
    const citations: Extract<StoredCitation, { kind: 'session' }>[] = []
    for (const hit of page.items) {
      if (citations.length >= this.config.maxSessionHits) break
      const citation = sessionCitation(hit, allowed, this.config.excerptChars)
      if (citation !== undefined) citations.push(citation)
    }
    return citations
  }

  private async factCitations(
    asker: VerifiedSpaceMember, resident: ResidentView, question: string, signal: AbortSignal,
  ): Promise<Extract<StoredCitation, { kind: 'fact' }>[]> {
    const allowed = allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)
    if (allowed.size === 0) return []
    const items = await this.ctx.memory.recall({ resident: resident.id, text: question, limit: this.config.maxFactHits, minTrust: 'internal' })
    signal.throwIfAborted()
    const citations: Extract<StoredCitation, { kind: 'fact' }>[] = []
    for (const item of items) {
      if (citations.length >= this.config.maxFactHits) break
      const citation = factCitation(item, allowed, this.config.excerptChars)
      if (citation !== undefined) citations.push(citation)
    }
    return citations
  }

  private async write(
    request: KnowledgeThreadRequest, signal: AbortSignal, kind: 'content' | 'task',
  ): Promise<KnowledgeWriteResult> {
    signal.throwIfAborted()
    const asker = this.authenticate()
    const task = kind === 'task' ? requireTaskRequest(request) : undefined
    const threadId = task?.threadId ?? requireThreadId(request)
    const thread = this.domain.table('threads').get(threadId)
    if (thread?.principalId !== asker.principalId || thread.spaceId !== asker.spaceId) throw notFound()

    try {
      const space = this.ctx.spaceRegistry
      const assistant = this.assistant(asker.spaceId)
      if (assistant.id !== thread.residentId) throw unavailable()
      const charter = charterPageIds(assistant)
      const approved = thread.sources.flatMap((source) => {
        if (source.kind !== 'page' || !charter.has(source.pageId)) return []
        return this.sharedRevision(asker, source.pageId, source.revisionId) ? [source] : []
      })
      if (approved.length === 0) throw forbidden()
      const authorize = (): void => {
        signal.throwIfAborted()
        this.assertAsker(asker)
        const current = this.assistant(asker.spaceId)
        if (current.id !== assistant.id || current.charter.revision !== assistant.charter.revision) throw unavailable()
        if (approved.some(source => !this.sharedRevision(asker, source.pageId, source.revisionId))) throw forbidden()
      }
      const text = approved.map((source) => {
        const link = contentReferenceLink({ type: 'page', spaceId: asker.spaceId, pageId: source.pageId, revisionId: source.revisionId })
        return `- [Source](${link})`
      }).join('\n')
      const identity = { spaceId: asker.spaceId, actorId: asker.principalId, requestId: `knowledge:${kind}:${threadId}`, text }
      const titles = task === undefined ? undefined : publicationTitles[task.language]
      const created = titles !== undefined
        ? await space.createInboxDraft({
          ...identity, title: titles.taskTitle, inboxProjectTitle: titles.inboxTitle,
          retryTitles: Object.values(publicationTitles).map(item => item.taskTitle),
        }, authorize)
        : await space.createPage({
          ...identity, kind, title: 'Knowledge references', bodyKind: 'prose', mediaType: 'text/markdown', audience: 'private',
        }, authorize)
      return { pageId: created.page.id }
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted()
      if (isAbort(error) || error instanceof RemoteError) throw error
      if (error instanceof SpaceStateError) throw forbidden()
      throw unavailable()
    }
  }

  private sharedRevision(asker: VerifiedSpaceMember, pageId: string, revisionId: string): boolean {
    const space = this.ctx.spaceRegistry
    const page = space.getPage(pageId)
    if (page === undefined || page.spaceId !== asker.spaceId) return false
    const members = space.listMembers(asker.spaceId).filter(member => member.status === 'active')
    const readers = new Set(['owner', asker.principalId, ...members.map(member => member.principalId)])
    return [...readers].every((reader) => {
      try {
        space.assertPageAction(pageId, reader, 'read', revisionId)
        return space.resolveReadableRevision(pageId, reader, revisionId) !== undefined
      } catch (error) {
        if (error instanceof SpaceStateError) return false
        throw error
      }
    })
  }
}

interface OptionalSessionsService {
  list?(): readonly { readonly id: string }[]
}

function readLiveSessionsService(ctx: Context): OptionalSessionsService | undefined {
  return (ctx as { get(name: string): OptionalSessionsService | undefined }).get('sessions')
}

function safeAssistant(resident: ResidentView, spaceId: string): boolean {
  if (resident.state !== 'active') return false
  const role = resident.charter.role?.title.trim().toLowerCase()
  if (role !== 'knowledge-assistant' && role !== 'knowledge assistant') return false
  if (resident.charter.personaPage.spaceId !== spaceId) return false
  if (resident.charter.scopes.some(grant => grant.access !== 'read')) return false
  return !Object.values(resident.charter.autonomy).some(level => level > 1)
}

function charterPageIds(resident: ResidentView): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const grant of resident.charter.scopes) {
    if (grant.scope.kind === 'space-page') ids.add(grant.scope.id)
  }
  return ids
}

function allowedSessions(
  space: Pick<Context['spaceRegistry'], 'sessionBindings'>, principalId: string, spaceId: string,
): ReadonlySet<string> {
  const allowed = new Set<string>()
  for (const binding of space.sessionBindings(principalId)) {
    if (binding.spaceId === spaceId) allowed.add(binding.sessionId)
  }
  return allowed
}

function sessionCitation(hit: SessionSearchHit, allowed: ReadonlySet<string>, excerptChars: number): Extract<StoredCitation, { kind: 'session' }> | undefined {
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- search and memory providers can return incomplete records.
  const id = hit.header?.id
  if (typeof id !== 'string' || !allowed.has(id)) return undefined
  const match = hit.bestMatch
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- search and memory providers can return incomplete records.
  if (match == null) return undefined
  const { snippet, seq } = match
  if (typeof snippet !== 'string' || snippet.trim().length === 0) return undefined
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return undefined
  return { kind: 'session', sessionId: id, seq, excerpt: snippet.slice(0, excerptChars) }
}

function factCitation(item: MemoryItem, allowed: ReadonlySet<string>, excerptChars: number): Extract<StoredCitation, { kind: 'fact' }> | undefined {
  if (item.untrustedMarker) return undefined
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- search and memory providers can return incomplete records.
  const session = item.source?.session
  if (typeof session !== 'string' || !allowed.has(session)) return undefined
  if (item.statement.trim().length === 0 || item.id.length === 0) return undefined
  const excerpt = formatCleanMemoryText(item.statement).slice(0, excerptChars)
  if (excerpt.trim().length === 0) return undefined
  return { kind: 'fact', factId: item.id, sourceSessionId: session, excerpt }
}

function storeCitation(citation: StoredCitation) {
  if (citation.kind === 'page') return { kind: citation.kind, pageId: citation.pageId, revisionId: citation.revisionId }
  const { excerpt: _excerpt, ...reference } = citation
  return reference
}

function present(citation: StoredCitation): KnowledgeCitation {
  if (citation.kind === 'fact') return { kind: 'fact', factId: citation.factId, excerpt: citation.excerpt }
  return citation
}

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function requireQuestion(value: unknown, maxChars: number): string {
  if (!plain(value) || !exactKeys(value, ['question'])) throw badQuestion()
  const question = value.question
  if (typeof question !== 'string' || question.length > maxChars || question.includes('\0')) throw badQuestion()
  const trimmed = question.trim()
  if (trimmed.length === 0) throw badQuestion()
  return trimmed
}

function requireThreadId(value: unknown): string {
  if (!plain(value) || !exactKeys(value, ['threadId'])) throw badRequest()
  const threadId = value.threadId
  if (typeof threadId !== 'string' || threadId.length === 0 || threadId.length > 128 || threadId.includes('\0') || threadId.trim() !== threadId) {
    throw badRequest()
  }
  return threadId
}

function requireTaskRequest(value: unknown): { threadId: string; language: KnowledgePublicationLanguage } {
  if (!plain(value)) throw badRequest()
  if (exactKeys(value, ['threadId'])) return { threadId: requireThreadId(value), language: 'en' }
  if (!exactKeys(value, ['threadId', 'language']) || (value.language !== 'en' && value.language !== 'zh')) throw badRequest()
  return { threadId: requireThreadId({ threadId: value.threadId }), language: value.language }
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function unauthenticated(): RemoteError<'knowledge/unauthenticated'> {
  return new RemoteError('knowledge/unauthenticated', 'Sign in as a Space member.', {})
}

function badQuestion(): RemoteError<'knowledge/bad-question'> {
  return new RemoteError('knowledge/bad-question', 'The question is not valid.', {})
}

function badRequest(): RemoteError<'knowledge/bad-request'> {
  return new RemoteError('knowledge/bad-request', 'The request is not valid.', {})
}

function unavailable(
  stage: RemoteErrorDetailsMap['knowledge/unavailable']['stage'] = 'publication',
  message = 'Knowledge answers are unavailable.',
): RemoteError<'knowledge/unavailable'> {
  return new RemoteError('knowledge/unavailable', message, { stage })
}

function forbidden(): RemoteError<'knowledge/forbidden'> {
  return new RemoteError('knowledge/forbidden', 'The page cannot be created.', {})
}

function notFound(): RemoteError<'knowledge/not-found'> {
  return new RemoteError('knowledge/not-found', 'The question thread is unavailable.', {})
}

const MEMORY_LAYERS: ReadonlySet<string> = new Set<MemoryExplorerLayer>(['session', 'agent', 'project', 'space', 'global'])
const MEMORY_KINDS: ReadonlySet<string> = new Set<MemoryExplorerKind>(['fact', 'episode', 'procedure', 'preference'])
const MEMORY_TRUSTS: ReadonlySet<string> = new Set<MemoryExplorerTrust>(['verified', 'internal', 'untrusted'])
const MEMORY_BATCH_ACTIONS: ReadonlySet<string> = new Set<MemoryExplorerBatchAction>(['pause', 'resume', 'pin', 'unpin', 'forget', 'restore', 'verify'])

function isLayer(value: unknown): value is MemoryExplorerLayer {
  return typeof value === 'string' && MEMORY_LAYERS.has(value)
}

function isKind(value: unknown): value is MemoryExplorerKind {
  return typeof value === 'string' && MEMORY_KINDS.has(value)
}

function isTrust(value: unknown): value is MemoryExplorerTrust {
  return typeof value === 'string' && MEMORY_TRUSTS.has(value)
}

function isBatchAction(value: unknown): value is MemoryExplorerBatchAction {
  return typeof value === 'string' && MEMORY_BATCH_ACTIONS.has(value)
}

function parseLayerArray(value: unknown): readonly MemoryExplorerLayer[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 5) throw badRequest()
  const out: MemoryExplorerLayer[] = []
  for (const item of value) {
    if (!isLayer(item)) throw badRequest()
    if (!out.includes(item)) out.push(item)
  }
  return out
}

function parseKindArray(value: unknown): readonly MemoryExplorerKind[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 4) throw badRequest()
  const out: MemoryExplorerKind[] = []
  for (const item of value) {
    if (!isKind(item)) throw badRequest()
    if (!out.includes(item)) out.push(item)
  }
  return out
}

function parseTags(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 32) throw badRequest()
  const out: string[] = []
  for (const item of value) {
    const trimmed = optionalString(item, 64)
    if (trimmed !== undefined && !out.includes(trimmed)) out.push(trimmed)
  }
  return out
}

function optionalString(value: unknown, maxLen: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > maxLen || value.includes('\0')) throw badRequest()
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

function requiredString(value: unknown, maxLen: number): string {
  const parsed = optionalString(value, maxLen)
  if (parsed === undefined) throw badRequest()
  return parsed
}

function parseEntities(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length > 32) throw badRequest()
  const result: string[] = []
  for (const item of value) {
    const trimmed = optionalString(item, 128)
    if (trimmed !== undefined) result.push(trimmed)
  }
  return result
}

function assertAllowedKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) throw badRequest()
  }
}

function parseListRequest(value: unknown): {
  readonly after?: FactId | undefined
  readonly layer: MemoryExplorerLayerFilter
  readonly layers?: readonly MemoryExplorerLayer[] | undefined
  readonly kinds?: readonly MemoryExplorerKind[] | undefined
  readonly trust?: MemoryExplorerTrust | undefined
  readonly pinnedOnly?: boolean | undefined
  readonly pausedOnly?: boolean | undefined
  readonly includePaused?: boolean | undefined
  readonly entity?: string | undefined
  readonly search?: string | undefined
  readonly asOf?: Date | undefined
  readonly recordedBy?: Date | undefined
  readonly includeArchived: boolean
  readonly limit: number
  readonly lite?: boolean | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set([
    'layer', 'layers', 'kinds', 'trust', 'pinnedOnly', 'pausedOnly', 'includePaused', 'entity',
    'search', 'asOf', 'recordedBy', 'includeArchived', 'limit', 'after', 'lite',
  ]))
  let layer: MemoryExplorerLayerFilter = 'all'
  if (value.layer !== undefined) {
    if (value.layer === 'all' || isLayer(value.layer)) layer = value.layer
    else throw badRequest()
  }
  const layers = value.layers === undefined ? undefined : parseLayerArray(value.layers)
  const kinds = value.kinds === undefined ? undefined : parseKindArray(value.kinds)
  let trust: MemoryExplorerTrust | undefined
  if (value.trust !== undefined) {
    if (!isTrust(value.trust)) throw badRequest()
    trust = value.trust
  }
  if (value.pinnedOnly !== undefined && typeof value.pinnedOnly !== 'boolean') throw badRequest()
  if (value.pausedOnly !== undefined && typeof value.pausedOnly !== 'boolean') throw badRequest()
  if (value.includePaused !== undefined && typeof value.includePaused !== 'boolean') throw badRequest()
  if (value.lite !== undefined && typeof value.lite !== 'boolean') throw badRequest()
  const entity = optionalString(value.entity, 160)
  const search = optionalString(value.search, 500)
  const asOf = parseOptionalIsoDate(value.asOf)
  const recordedBy = parseOptionalIsoDate(value.recordedBy)
  const after = value.after === undefined ? undefined : FactId(requiredString(value.after, 500))
  if (value.includeArchived !== undefined && typeof value.includeArchived !== 'boolean') throw badRequest()
  let limit = 100
  if (value.limit !== undefined) {
    if (typeof value.limit !== 'number' || !Number.isSafeInteger(value.limit) || value.limit < 1 || value.limit > 500) {
      throw badRequest()
    }
    limit = value.limit
  }
  return {
    layer,
    ...(layers === undefined ? {} : { layers }),
    ...(kinds === undefined ? {} : { kinds }),
    ...(trust === undefined ? {} : { trust }),
    ...(value.pinnedOnly === undefined ? {} : { pinnedOnly: value.pinnedOnly }),
    ...(value.pausedOnly === undefined ? {} : { pausedOnly: value.pausedOnly }),
    ...(value.includePaused === undefined ? {} : { includePaused: value.includePaused }),
    ...(entity === undefined ? {} : { entity }),
    ...(search === undefined ? {} : { search }),
    ...(asOf === undefined ? {} : { asOf }),
    ...(recordedBy === undefined ? {} : { recordedBy }),
    ...(after === undefined ? {} : { after }),
    includeArchived: value.includeArchived === true,
    limit,
    ...(value.lite === undefined ? {} : { lite: value.lite }),
  }
}

function parseCreateRequest(value: unknown): {
  readonly statement: string
  readonly layer: MemoryExplorerLayer
  readonly kind: MemoryExplorerKind
  readonly entities: readonly string[]
  readonly entity?: string | undefined
  readonly predicate?: string | undefined
  readonly relation?: MemoryRelationLink | undefined
  readonly pinned?: boolean | undefined
  readonly tags?: readonly string[] | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set([
    'statement', 'layer', 'kind', 'entities', 'entity', 'predicate',
    'relationSource', 'relationName', 'relationTarget', 'pinned', 'tags',
  ]))
  const statement = requiredString(value.statement, 4000)
  if (!isLayer(value.layer) || !isKind(value.kind)) throw badRequest()
  const entities = parseEntities(value.entities)
  const entity = optionalString(value.entity, 160)
  const predicate = optionalString(value.predicate, 160)
  if (value.pinned !== undefined && typeof value.pinned !== 'boolean') throw badRequest()
  const tags = value.tags === undefined ? undefined : parseTags(value.tags)
  const relationSource = optionalString(value.relationSource, 160)
  const relationName = optionalString(value.relationName, 160)
  const relationTarget = optionalString(value.relationTarget, 160)
  const hasAnyRel = relationSource !== undefined || relationName !== undefined || relationTarget !== undefined
  if (hasAnyRel && (relationSource === undefined || relationName === undefined || relationTarget === undefined)) {
    throw badRequest()
  }
  const relation: MemoryRelationLink | undefined = hasAnyRel && relationSource !== undefined
    && relationName !== undefined && relationTarget !== undefined
    ? { sourceEntity: relationSource, relation: relationName, targetEntity: relationTarget }
    : undefined
  return {
    statement,
    layer: value.layer,
    kind: value.kind,
    entities,
    ...(entity === undefined ? {} : { entity }),
    ...(predicate === undefined ? {} : { predicate }),
    ...(relation === undefined ? {} : { relation }),
    ...(value.pinned === undefined ? {} : { pinned: value.pinned }),
    ...(tags === undefined ? {} : { tags }),
  }
}

function parseUpdateRequest(value: unknown): {
  readonly factId: string
  readonly statement: string
  readonly entities?: readonly string[] | undefined
  readonly layer?: MemoryExplorerLayer | undefined
  readonly kind?: MemoryExplorerKind | undefined
  readonly tags?: readonly string[] | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['factId', 'statement', 'entities', 'layer', 'kind', 'tags']))
  const factId = requiredString(value.factId, 160)
  const statement = requiredString(value.statement, 4000)
  const entities = value.entities === undefined ? undefined : parseEntities(value.entities)
  const tags = value.tags === undefined ? undefined : parseTags(value.tags)
  if (value.layer !== undefined && !isLayer(value.layer)) throw badRequest()
  if (value.kind !== undefined && !isKind(value.kind)) throw badRequest()
  return {
    factId,
    statement,
    ...(entities === undefined ? {} : { entities }),
    ...(value.layer === undefined ? {} : { layer: value.layer }),
    ...(value.kind === undefined ? {} : { kind: value.kind }),
    ...(tags === undefined ? {} : { tags }),
  }
}

function parseGraphQueryRequest(value: unknown): {
  readonly asOf?: Date | undefined
  readonly layer: MemoryExplorerLayerFilter
  readonly layers?: readonly MemoryExplorerLayer[] | undefined
  readonly entity?: string | undefined
  readonly includeInvalidated: boolean
  readonly limit: number
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['asOf', 'layer', 'layers', 'entity', 'includeInvalidated', 'limit']))
  let asOf: Date | undefined
  if (value.asOf !== undefined) {
    const raw = requiredString(value.asOf, 64)
    const parsedDate = new Date(raw)
    if (Number.isNaN(parsedDate.getTime())) throw badRequest()
    asOf = parsedDate
  }
  let layer: MemoryExplorerLayerFilter = 'all'
  if (value.layer !== undefined) {
    if (value.layer === 'all' || isLayer(value.layer)) layer = value.layer
    else throw badRequest()
  }
  const layers = value.layers === undefined ? undefined : parseLayerArray(value.layers)
  const entity = optionalString(value.entity, 160)
  if (value.includeInvalidated !== undefined && typeof value.includeInvalidated !== 'boolean') throw badRequest()
  let limit = 300
  if (value.limit !== undefined) {
    if (typeof value.limit !== 'number' || !Number.isSafeInteger(value.limit) || value.limit < 1 || value.limit > 500) {
      throw badRequest()
    }
    limit = value.limit
  }
  return {
    ...(asOf === undefined ? {} : { asOf }),
    layer,
    ...(layers === undefined ? {} : { layers }),
    ...(entity === undefined ? {} : { entity }),
    includeInvalidated: value.includeInvalidated === true,
    limit,
  }
}

function parseBatchRequest(value: unknown): {
  readonly factIds: readonly string[]
  readonly action: MemoryExplorerBatchAction
  readonly reason?: string | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['factIds', 'action', 'reason']))
  if (!Array.isArray(value.factIds) || value.factIds.length === 0 || value.factIds.length > 200) throw badRequest()
  const factIds = [...new Set(value.factIds.map(id => requiredString(id, 160)))]
  if (!isBatchAction(value.action)) throw badRequest()
  const reason = optionalString(value.reason, 500)
  return { factIds, action: value.action, ...(reason === undefined ? {} : { reason }) }
}

function parseCreateEdgeRequest(value: unknown): {
  readonly sourceEntity: string
  readonly relation: string
  readonly targetEntity: string
  readonly layer: MemoryExplorerLayer
  readonly factId?: string | undefined
  readonly multiValued?: boolean | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['sourceEntity', 'relation', 'targetEntity', 'layer', 'factId', 'multiValued']))
  const sourceEntity = requiredString(value.sourceEntity, 160)
  const relation = requiredString(value.relation, 128)
  const targetEntity = requiredString(value.targetEntity, 160)
  let layer: MemoryExplorerLayer = 'space'
  if (value.layer !== undefined) {
    if (!isLayer(value.layer)) throw badRequest()
    layer = value.layer
  }
  const factId = optionalString(value.factId, 160)
  if (value.multiValued !== undefined && typeof value.multiValued !== 'boolean') throw badRequest()
  return {
    sourceEntity,
    relation,
    targetEntity,
    layer,
    ...(factId === undefined ? {} : { factId }),
    ...(value.multiValued === undefined ? {} : { multiValued: value.multiValued }),
  }
}

function requireEdgeId(value: unknown): string {
  if (!plain(value) || !exactKeys(value, ['edgeId'])) throw badRequest()
  return requiredString(value.edgeId, 160)
}

function parseUpdateEntityRequest(value: unknown): {
  readonly entityName: string
  readonly entityType?: string | undefined
  readonly summary?: string | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['entityName', 'entityType', 'summary']))
  const entityName = requiredString(value.entityName, 160)
  const entityType = optionalString(value.entityType, 64)
  const summary = optionalString(value.summary, 2000)
  if (entityType === undefined && summary === undefined) throw badRequest()
  return {
    entityName,
    ...(entityType === undefined ? {} : { entityType }),
    ...(summary === undefined ? {} : { summary }),
  }
}

function parseMergeEntitiesRequest(value: unknown): {
  readonly canonicalName: string
  readonly aliasNames: readonly string[]
} {
  if (!plain(value) || !exactKeys(value, ['canonicalName', 'aliasNames'])) throw badRequest()
  const canonicalName = requiredString(value.canonicalName, 160)
  if (!Array.isArray(value.aliasNames) || value.aliasNames.length === 0 || value.aliasNames.length > 32) {
    throw badRequest()
  }
  const aliasNames = [...new Set(value.aliasNames.map(item => requiredString(item, 160)))]
  return { canonicalName, aliasNames }
}

function parseBackfillRequest(value: unknown): { readonly force: boolean } {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['force']))
  if (value.force !== undefined && typeof value.force !== 'boolean') throw badRequest()
  return { force: value.force === true }
}

function parseExportRequest(value: unknown): {
  readonly format: 'json' | 'markdown'
  readonly layer: MemoryExplorerLayerFilter
  readonly includeArchived: boolean
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['format', 'layer', 'includeArchived']))
  if (value.format !== 'json' && value.format !== 'markdown') throw badRequest()
  let layer: MemoryExplorerLayerFilter = 'all'
  if (value.layer !== undefined) {
    if (value.layer === 'all' || isLayer(value.layer)) layer = value.layer
    else throw badRequest()
  }
  if (value.includeArchived !== undefined && typeof value.includeArchived !== 'boolean') throw badRequest()
  return { format: value.format, layer, includeArchived: value.includeArchived === true }
}

function parseSetClientAclRequest(value: unknown): {
  readonly clientId: string
  readonly paused?: boolean | undefined
  readonly canRead?: boolean | undefined
  readonly canWrite?: boolean | undefined
  readonly allowedLayers?: readonly MemoryExplorerLayer[] | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['clientId', 'paused', 'canRead', 'canWrite', 'allowedLayers']))
  const clientId = requiredString(value.clientId, 128)
  if (value.paused !== undefined && typeof value.paused !== 'boolean') throw badRequest()
  if (value.canRead !== undefined && typeof value.canRead !== 'boolean') throw badRequest()
  if (value.canWrite !== undefined && typeof value.canWrite !== 'boolean') throw badRequest()
  const allowedLayers = value.allowedLayers === undefined ? undefined : parseLayerArray(value.allowedLayers)
  return {
    clientId,
    ...(value.paused === undefined ? {} : { paused: value.paused }),
    ...(value.canRead === undefined ? {} : { canRead: value.canRead }),
    ...(value.canWrite === undefined ? {} : { canWrite: value.canWrite }),
    ...(allowedLayers === undefined ? {} : { allowedLayers }),
  }
}

function parseOptionalIsoDate(value: unknown): Date | undefined {
  if (value === undefined) return undefined
  const raw = requiredString(value, 64)
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) throw badRequest()
  return parsed
}

function requireEmptyRequest(value: unknown): void {
  if (!plain(value) || Object.keys(value).length !== 0) throw badRequest()
}

function parseFactHistoryRequest(value: unknown): {
  readonly factId: string
  readonly validAt?: string | undefined
  readonly recordedAt?: string | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['factId', 'validAt', 'recordedAt']))
  const factId = requiredString(value.factId, 160)
  const validAt = parseOptionalIsoDate(value.validAt)?.toISOString()
  const recordedAt = parseOptionalIsoDate(value.recordedAt)?.toISOString()
  return {
    factId,
    ...(validAt === undefined ? {} : { validAt }),
    ...(recordedAt === undefined ? {} : { recordedAt }),
  }
}

function parseForgetSourceRequest(value: unknown): { readonly episodeId: string; readonly reason?: string | undefined } {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['episodeId', 'reason']))
  const episodeId = requiredString(value.episodeId, 200)
  const reason = optionalString(value.reason, 500)
  return { episodeId, ...(reason === undefined ? {} : { reason }) }
}

function parsePostgresSslMode(value: unknown): MemoryExplorerPostgresSslMode | undefined {
  if (value === undefined) return undefined
  if (value === 'disable' || value === 'prefer' || value === 'require' || value === 'verify-full') {
    return value
  }
  throw badRequest()
}

function parsePostgresPoolSize(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 128) {
    throw badRequest()
  }
  return value
}

function applyPostgresConnectionParams(
  connectionString: string,
  sslMode?: MemoryExplorerPostgresSslMode,
  maxPoolSize?: number,
): string {
  if (sslMode === undefined && maxPoolSize === undefined) return connectionString
  try {
    const parsed = new URL(connectionString)
    if (sslMode !== undefined && !parsed.searchParams.has('sslmode')) {
      parsed.searchParams.set('sslmode', sslMode)
    }
    if (maxPoolSize !== undefined && !parsed.searchParams.has('pool_max')) {
      parsed.searchParams.set('pool_max', String(maxPoolSize))
    }
    return parsed.toString()
  } catch (_invalidUrl) {
    // Keep original connection string when non-URI libpq syntax is supplied.
    return connectionString
  }
}

function sanitizePostgresHostDisplay(connectionString: string): string | undefined {
  try {
    const parsed = new URL(connectionString)
    const host = parsed.hostname
    if (host.length === 0) return undefined
    const port = parsed.port.length > 0 ? `:${parsed.port}` : ''
    const db = parsed.pathname.replace(/^\/+/u, '')
    return db.length > 0 ? `${host}${port}/${db}` : `${host}${port}`
  } catch (_invalidUrl) {
    return undefined
  }
}

function redactPostgresCredentials(text: string): string {
  return text
    .replace(/\b(postgres(?:ql)?:\/\/)([^:@/\s]+):([^@/\s]+)@/giu, '$1***:***@')
    .replace(/\bpassword\s*=\s*([^\s;]+)/giu, 'password=***')
}

function parseReviewProcedureRequest(value: unknown): MemoryExplorerReviewProcedureRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['procedureId', 'decision', 'reason', 'replacementSteps']))
  const procedureId = requiredString(value.procedureId, 200)
  const decision = value.decision
  if (
    decision !== 'approve'
    && decision !== 'reject'
    && decision !== 'deprecate'
    && decision !== 'supersede'
    && decision !== 'delete'
  ) {
    throw badRequest()
  }
  const reason = optionalString(value.reason, 500)
  let replacementSteps: readonly string[] | undefined
  if (value.replacementSteps !== undefined) {
    if (!Array.isArray(value.replacementSteps) || value.replacementSteps.length > 64) throw badRequest()
    replacementSteps = value.replacementSteps.map(step => requiredString(step, 500))
  }
  return {
    procedureId,
    decision,
    ...(reason === undefined ? {} : { reason }),
    ...(replacementSteps === undefined ? {} : { replacementSteps }),
  }
}

function parseFlushSessionRequest(value: unknown): MemoryExplorerFlushSessionRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['sessionId']))
  const sessionId = optionalString(value.sessionId, 200)
  return sessionId === undefined ? {} : { sessionId }
}

function parseUpdateEngineSettingsRequest(value: unknown): MemoryExplorerUpdateEngineSettingsRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['storageMode', 'postgresUrl', 'sslMode', 'maxPoolSize', 'llmRoleOverrides']))
  let storageMode: 'embedded' | 'postgres' | undefined
  if (value.storageMode !== undefined) {
    if (value.storageMode !== 'embedded' && value.storageMode !== 'postgres') throw badRequest()
    storageMode = value.storageMode
  }
  const postgresUrl = optionalString(value.postgresUrl, 1024)
  const sslMode = parsePostgresSslMode(value.sslMode)
  const maxPoolSize = parsePostgresPoolSize(value.maxPoolSize)
  let llmRoleOverrides: MemoryExplorerLlmRoleOverrides | undefined
  if (value.llmRoleOverrides !== undefined) {
    if (!plain(value.llmRoleOverrides)) throw badRequest()
    assertAllowedKeys(value.llmRoleOverrides, new Set(['router', 'writer', 'resolver', 'judge', 'answer']))
    const router = optionalString(value.llmRoleOverrides.router, 160)
    const writer = optionalString(value.llmRoleOverrides.writer, 160)
    const resolver = optionalString(value.llmRoleOverrides.resolver, 160)
    const judge = optionalString(value.llmRoleOverrides.judge, 160)
    const answer = optionalString(value.llmRoleOverrides.answer, 160)
    llmRoleOverrides = {
      ...(router === undefined ? {} : { router }),
      ...(writer === undefined ? {} : { writer }),
      ...(resolver === undefined ? {} : { resolver }),
      ...(judge === undefined ? {} : { judge }),
      ...(answer === undefined ? {} : { answer }),
    }
  }
  return {
    ...(storageMode === undefined ? {} : { storageMode }),
    ...(postgresUrl === undefined ? {} : { postgresUrl }),
    ...(sslMode === undefined ? {} : { sslMode }),
    ...(maxPoolSize === undefined ? {} : { maxPoolSize }),
    ...(llmRoleOverrides === undefined ? {} : { llmRoleOverrides }),
  }
}

function parseTestPostgresRequest(value: unknown): MemoryExplorerTestPostgresRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['connectionString', 'sslMode', 'maxPoolSize']))
  const connectionString = requiredString(value.connectionString, 1024)
  const sslMode = parsePostgresSslMode(value.sslMode)
  const maxPoolSize = parsePostgresPoolSize(value.maxPoolSize)
  return {
    connectionString,
    ...(sslMode === undefined ? {} : { sslMode }),
    ...(maxPoolSize === undefined ? {} : { maxPoolSize }),
  }
}

function parseLocalModelActionRequest(value: unknown): MemoryExplorerLocalModelActionRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['action', 'tier', 'packId', 'provisionRuntimeIfMissing', 'mirror']))
  if (
    value.action !== 'download'
    && value.action !== 'cancel'
    && value.action !== 'unload'
    && value.action !== 'clear-cache'
    && value.action !== 'verify'
    && value.action !== 'remove-pack'
    && value.action !== 'cancel-reindex'
  ) {
    throw badRequest()
  }
  let tier: 'tier1_eco' | 'tier1_balanced' | undefined
  if (value.tier !== undefined) {
    if (value.tier !== 'tier1_eco' && value.tier !== 'tier1_balanced') throw badRequest()
    tier = value.tier
  }
  const packId = optionalString(value.packId, 160)
  let provisionRuntimeIfMissing: boolean | undefined
  if (value.provisionRuntimeIfMissing !== undefined) {
    if (typeof value.provisionRuntimeIfMissing !== 'boolean') throw badRequest()
    provisionRuntimeIfMissing = value.provisionRuntimeIfMissing
  }
  const mirror = optionalString(value.mirror, 512)
  return {
    action: value.action,
    ...(tier === undefined ? {} : { tier }),
    ...(packId === undefined ? {} : { packId }),
    ...(provisionRuntimeIfMissing === undefined ? {} : { provisionRuntimeIfMissing }),
    ...(mirror === undefined ? {} : { mirror }),
  }
}

function parseBackupRequest(value: unknown): MemoryExplorerBackupRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['targetPath']))
  const targetPath = optionalString(value.targetPath, 1024)
  return targetPath === undefined ? {} : { targetPath }
}

function parseRestoreRequest(value: unknown): MemoryExplorerRestoreRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['backupPath', 'replayTombstones']))
  const backupPath = requiredString(value.backupPath, 1024)
  let replayTombstones: boolean | undefined
  if (value.replayTombstones !== undefined) {
    if (typeof value.replayTombstones !== 'boolean') throw badRequest()
    replayTombstones = value.replayTombstones
  }
  return {
    backupPath,
    ...(replayTombstones === undefined ? {} : { replayTombstones }),
  }
}

const VALID_REMEDIATION_ACTIONS: ReadonlySet<string> = new Set([
  'none',
  'provision_runtime',
  'install_tier1_eco',
  'install_tier1_balanced',
  'start_runtime',
  'restart_runtime',
  'reindex_storage',
  'stay_tier0_low_ram',
  'stay_tier0_low_disk',
  'stay_tier0_unsupported_platform',
])

function isRemediationAction(value: unknown): value is MemoryExplorerDoctorRemediationAction {
  return typeof value === 'string' && VALID_REMEDIATION_ACTIONS.has(value)
}

function parseRepairEngineRequest(value: unknown): MemoryExplorerRepairEngineRequest {
  if (!plain(value) || !exactKeys(value, ['action'])) throw badRequest()
  if (!isRemediationAction(value.action)) throw badRequest()
  return { action: value.action }
}

function isMentalModelKind(value: unknown): value is EngineMentalModelKind {
  return value === 'profile'
    || value === 'entity'
    || value === 'topic'
    || value === 'timeline'
    || value === 'environment'
}

function parseListMentalModelsRequest(value: unknown): MemoryExplorerListMentalModelsRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['kind', 'limit']))
  let kind: EngineMentalModelKind | undefined
  if (value.kind !== undefined) {
    if (!isMentalModelKind(value.kind)) throw badRequest()
    kind = value.kind
  }
  let limit: number | undefined
  if (value.limit !== undefined) {
    if (typeof value.limit !== 'number' || !Number.isInteger(value.limit) || value.limit < 1 || value.limit > 200) throw badRequest()
    limit = value.limit
  }
  return {
    ...(kind === undefined ? {} : { kind }),
    ...(limit === undefined ? {} : { limit }),
  }
}

function parseTriggerReflectRequest(value: unknown): MemoryExplorerTriggerReflectRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['force']))
  if (value.force !== undefined && typeof value.force !== 'boolean') throw badRequest()
  return { ...(value.force === undefined ? {} : { force: value.force }) }
}

function isLlmNotConfiguredError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    if ('code' in error && error.code === 'LLM_NOT_CONFIGURED') return true
    if ('message' in error && typeof error.message === 'string' && error.message.includes('LLM_NOT_CONFIGURED')) return true
  }
  return false
}

function sanitizeMentalModel(item: EngineMentalModelItem): MemoryExplorerMentalModel {
  const cleanTitle = formatCleanMemoryText(item.title)
  const cleanContent = formatCleanMemoryText(item.content)
  return {
    modelId: item.modelId,
    modelKey: isOpaqueIdentifier(item.modelKey) ? item.modelKind : item.modelKey,
    modelKind: item.modelKind,
    title: cleanTitle.length > 0 ? cleanTitle : item.modelKind,
    content: cleanContent,
    scopeLayer: item.scope.layer,
    scopeId: item.scope.id,
    sourceFactCount: item.sourceFactIds.length,
    sourceObservationCount: item.sourceObservationIds.length,
    version: item.version,
    dirty: item.dirty,
    ...(item.clusterCount === undefined ? {} : { clusterCount: item.clusterCount }),
    updatedAt: item.updatedAt,
  }
}

function requireFactId(value: unknown): string {
  if (!plain(value) || !exactKeys(value, ['factId'])) throw badRequest()
  return requiredString(value.factId, 160)
}

function parsePinRequest(value: unknown): { readonly factId: string; readonly pinned: boolean } {
  if (!plain(value) || !exactKeys(value, ['factId', 'pinned'])) throw badRequest()
  if (typeof value.pinned !== 'boolean') throw badRequest()
  return { factId: requiredString(value.factId, 160), pinned: value.pinned }
}

function parsePauseRequest(value: unknown): { readonly factId: string; readonly paused: boolean } {
  if (!plain(value) || !exactKeys(value, ['factId', 'paused'])) throw badRequest()
  if (typeof value.paused !== 'boolean') throw badRequest()
  return { factId: requiredString(value.factId, 160), paused: value.paused }
}

function parseResolveGovernanceRequest(value: unknown): {
  readonly itemId: string
  readonly action: MemoryGovernanceResolutionAction
} {
  if (!plain(value) || !exactKeys(value, ['itemId', 'action'])) throw badRequest()
  const action = value.action
  if (action !== 'approve' && action !== 'keep-existing' && action !== 'reject') throw badRequest()
  return { itemId: requiredString(value.itemId, 240), action }
}

function parseForgetRequest(value: unknown): { readonly factId: string; readonly reason?: string | undefined } {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['factId', 'reason']))
  const factId = requiredString(value.factId, 160)
  const reason = optionalString(value.reason, 500)
  return { factId, ...(reason === undefined ? {} : { reason }) }
}

function parseResolveConflictRequest(value: unknown): {
  readonly winnerFactId: string
  readonly loserFactIds: readonly string[]
} {
  if (!plain(value) || !exactKeys(value, ['winnerFactId', 'loserFactIds'])) throw badRequest()
  const winnerFactId = requiredString(value.winnerFactId, 160)
  if (!Array.isArray(value.loserFactIds) || value.loserFactIds.length === 0 || value.loserFactIds.length > 64) {
    throw badRequest()
  }
  const loserFactIds = value.loserFactIds.map(item => requiredString(item, 160))
  return { winnerFactId, loserFactIds }
}

function parseConsolidateRequest(value: unknown): {
  readonly layer?: MemoryExplorerLayer | undefined
  readonly promoteToLayer?: Exclude<MemoryExplorerLayer, 'session'> | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['layer', 'promoteToLayer']))
  if (value.layer !== undefined && !isLayer(value.layer)) throw badRequest()
  if (value.promoteToLayer !== undefined && (!isLayer(value.promoteToLayer) || value.promoteToLayer === 'session')) {
    throw badRequest()
  }
  return {
    ...(value.layer === undefined ? {} : { layer: value.layer }),
    ...(value.promoteToLayer === undefined ? {} : { promoteToLayer: value.promoteToLayer }),
  }
}

function parseTraceRequest(value: unknown): {
  readonly query: string
  readonly layer: MemoryExplorerLayerFilter
  readonly entities?: readonly string[] | undefined
  readonly tokenBudget: number
  readonly limit: number
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['query', 'layer', 'entities', 'tokenBudget', 'limit']))
  const query = requiredString(value.query, 500)
  let layer: MemoryExplorerLayerFilter = 'all'
  if (value.layer !== undefined) {
    if (value.layer === 'all' || isLayer(value.layer)) layer = value.layer
    else throw badRequest()
  }
  const entities = value.entities === undefined ? undefined : parseEntities(value.entities)
  let tokenBudget = 1200
  if (value.tokenBudget !== undefined) {
    if (typeof value.tokenBudget !== 'number' || !Number.isSafeInteger(value.tokenBudget) || value.tokenBudget < 64 || value.tokenBudget > 32_000) {
      throw badRequest()
    }
    tokenBudget = value.tokenBudget
  }
  let limit = 20
  if (value.limit !== undefined) {
    if (typeof value.limit !== 'number' || !Number.isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100) {
      throw badRequest()
    }
    limit = value.limit
  }
  return {
    query,
    layer,
    ...(entities === undefined ? {} : { entities }),
    tokenBudget,
    limit,
  }
}

async function optionalMemoryRead<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof MemoryError && error.code === 'MEMORY_INVALID_REQUEST') return fallback
    throw error
  }
}

async function optionalEngineCall<T>(call: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await call()
  } catch (_engineErr: unknown) {
    // Extended engine probes degrade gracefully when backed by legacy/mock providers or offline state.
    return fallback
  }
}

function versionToMemoryFact(version: EngineBitemporalFactVersion): MemoryFact {
  const trust: MemoryExplorerTrust = version.epistemicKind === 'observed_fact' || version.epistemicKind === 'declared_policy'
    ? 'verified'
    : version.epistemicKind === 'reported_fact'
      ? 'internal'
      : 'untrusted'
  const firstSource = version.sourceCitations[0]?.sourceId ?? version.sourceCitations[0]?.observationId ?? 'explorer:engine'
  return {
    id: FactId(version.factId),
    statement: version.statement,
    entities: isOpaqueIdentifier(version.subjectId) ? [] : [version.subjectId],
    ...(isOpaqueIdentifier(version.subjectId) ? {} : { entity: version.subjectId }),
    predicate: version.predicate,
    scope: version.scope,
    kind: 'fact',
    pinned: version.pinned ?? version.mandatoryConstraint,
    ...(version.paused === undefined ? {} : { paused: version.paused }),
    validFrom: new Date(version.validFrom),
    ...(version.validTo === null ? {} : { validTo: new Date(version.validTo), invalidAt: new Date(version.validTo) }),
    recordedFrom: new Date(version.recordedFrom),
    ...(version.recordedTo === null ? {} : { recordedTo: new Date(version.recordedTo) }),
    epistemicStatus: version.epistemicStatus,
    revision: version.revision,
    ...(version.retentionStatus === 'archived' ? { archivedAt: new Date(version.recordedTo ?? version.recordedFrom) } : {}),
    ...(version.supersedesFactId === null ? {} : { supersedesFactId: FactId(version.supersedesFactId) }),
    source: { session: SessionId(firstSource), seq: 0 },
    trust,
  }
}

function serializeSourceCitations(citations: readonly EngineSourceCitation[]): readonly MemoryExplorerSourceCitation[] {
  return citations.map(cite => ({
    ref: isOpaqueIdentifier(cite.ref) ? '' : cite.ref,
    excerpt: formatCleanMemoryText(cite.excerpt),
    ...(cite.sourceId === undefined || isOpaqueIdentifier(cite.sourceId) ? {} : { sourceId: cite.sourceId }),
    ...(cite.recordedAt === undefined ? {} : { recordedAt: cite.recordedAt }),
  })).filter(cite => cite.excerpt.length > 0 || cite.ref.length > 0)
}

function serializeDeletionReceipt(receipt: EngineDeletionClosureReceipt): MemoryExplorerDeletionReceipt {
  return {
    deletionReceiptId: receipt.deletionReceiptId,
    deletionEpoch: receipt.deletionEpoch,
    purgedFactsCount: receipt.purgedFactsCount,
    purgedEpisodesCount: receipt.purgedEpisodesCount,
    purgedChunksCount: receipt.purgedChunksCount,
    purgedEdgesCount: receipt.purgedEdgesCount,
    purgedObservationsCount: receipt.purgedObservationsCount,
    revalidatedSurvivorsCount: receipt.revalidatedFactIds.length,
    purgedProjections: [...receipt.purgedProjections],
    ...(receipt.backupRetentionNotice.length > 0
      ? { backupRetentionNotice: formatCleanMemoryText(receipt.backupRetentionNotice) }
      : {}),
  }
}

function sanitizeReindexStatus(raw: unknown): MemoryExplorerReindexStatus | undefined {
  if (!plain(raw)) return undefined
  const phase = raw.phase
  if (phase !== 'idle' && phase !== 'running' && phase !== 'completed' && phase !== 'cancelled' && phase !== 'error') {
    return undefined
  }
  const tierOrNull = (val: unknown): 'tier0_zero_download' | 'tier1_eco' | 'tier1_balanced' | null =>
    val === 'tier0_zero_download' || val === 'tier1_eco' || val === 'tier1_balanced' ? val : null
  return {
    jobId: typeof raw.jobId === 'string' ? raw.jobId : null,
    phase,
    fromTier: tierOrNull(raw.fromTier),
    toTier: tierOrNull(raw.toTier),
    fromSpaceId: typeof raw.fromSpaceId === 'string' ? raw.fromSpaceId : null,
    toSpaceId: typeof raw.toSpaceId === 'string' ? raw.toSpaceId : null,
    processedItems: typeof raw.processedItems === 'number' && Number.isFinite(raw.processedItems) ? raw.processedItems : 0,
    totalItems: typeof raw.totalItems === 'number' && Number.isFinite(raw.totalItems) ? raw.totalItems : 0,
    percent: typeof raw.percent === 'number' && Number.isFinite(raw.percent) ? raw.percent : 0,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
    error: typeof raw.error === 'string' ? formatCleanMemoryText(raw.error) : null,
  }
}

function sanitizeEngineStatus(snapshot: EngineStatusSnapshot): MemoryExplorerEngineStatus {
  const rawLocal = snapshot.localModel as EngineStatusSnapshot['localModel'] & {
    readonly reindex?: unknown
    readonly verified?: unknown
  }
  const reindex = sanitizeReindexStatus(rawLocal.reindex)
  const verified = typeof rawLocal.verified === 'boolean' ? rawLocal.verified : undefined
  return {
    storageMode: snapshot.storageMode,
    ...(snapshot.embeddedPath === undefined ? {} : { embeddedPath: snapshot.embeddedPath }),
    postgresConfigured: snapshot.postgresConfigured,
    ...(snapshot.postgresHostDisplay === undefined ? {} : { postgresHostDisplay: redactPostgresCredentials(snapshot.postgresHostDisplay) }),
    ...(snapshot.tokenUsage === undefined
      ? {}
      : {
        tokenUsage: {
          totalPromptTokens: snapshot.tokenUsage.totalPromptTokens,
          totalCompletionTokens: snapshot.tokenUsage.totalCompletionTokens,
          totalCalls: snapshot.tokenUsage.totalCalls,
          estimatedCostUsd: snapshot.tokenUsage.estimatedCostUsd,
          ...(snapshot.tokenUsage.lastRunAt === undefined ? {} : { lastRunAt: snapshot.tokenUsage.lastRunAt }),
        },
      }),
    ...(snapshot.migration === undefined ? {} : { migration: { ...snapshot.migration } }),
    llm: {
      configured: snapshot.llm.configured,
      ...(snapshot.llm.defaultProvider === undefined ? {} : { defaultProvider: snapshot.llm.defaultProvider }),
      ...(snapshot.llm.defaultModel === undefined ? {} : { defaultModel: snapshot.llm.defaultModel }),
      availableModels: snapshot.llm.availableModels.map(option => ({
        provider: option.provider,
        model: option.model,
        ...(option.label === undefined ? {} : { label: option.label }),
      })),
      roleOverrides: { ...snapshot.llm.roleOverrides },
      offlineFallbackActive: snapshot.llm.offlineFallbackActive,
    },
    localModel: {
      ...snapshot.localModel,
      ...(verified === undefined ? {} : { verified }),
      ...(reindex === undefined ? {} : { reindex }),
      ...(snapshot.localModel.unsupportedReason === undefined
        ? {}
        : { unsupportedReason: formatCleanMemoryText(snapshot.localModel.unsupportedReason) }),
      ...(snapshot.localModel.tiers === undefined
        ? {}
        : {
          tiers: snapshot.localModel.tiers.map(item => ({
            ...item,
            ...(item.ineligibleReason === undefined
              ? {}
              : { ineligibleReason: formatCleanMemoryText(item.ineligibleReason) }),
          })),
        }),
      ...(snapshot.localModel.errorMessage === undefined
        ? {}
        : { errorMessage: formatCleanMemoryText(snapshot.localModel.errorMessage) }),
    },
    doctor: {
      status: snapshot.doctor.status,
      checkedAt: snapshot.doctor.checkedAt,
      database: { ...snapshot.doctor.database, detail: formatCleanMemoryText(snapshot.doctor.database.detail) },
      models: { ...snapshot.doctor.models, detail: formatCleanMemoryText(snapshot.doctor.models.detail) },
      indexes: { ...snapshot.doctor.indexes, detail: formatCleanMemoryText(snapshot.doctor.indexes.detail) },
      ...(snapshot.doctor.retainFlush === undefined
        ? {}
        : { retainFlush: { ...snapshot.doctor.retainFlush, detail: formatCleanMemoryText(snapshot.doctor.retainFlush.detail) } }),
      ...(snapshot.doctor.remediationAction === undefined ? {} : { remediationAction: snapshot.doctor.remediationAction }),
    },
  }
}

function defaultOfflineEngineStatus(): MemoryExplorerEngineStatus {
  const checkedAt = new Date().toISOString()
  return {
    storageMode: 'embedded',
    postgresConfigured: false,
    llm: {
      configured: false,
      availableModels: [],
      roleOverrides: {},
      offlineFallbackActive: false,
    },
    localModel: {
      tier: 'tier0_bm25',
      diskMb: 0,
      ramMb: 0,
      maxRecommendedDiskMb: 600,
      maxRecommendedRamMb: 1024,
      lowRamProtected: false,
      state: 'ready',
    },
    doctor: {
      status: 'degraded',
      checkedAt,
      database: { ready: true, detail: 'Embedded local storage ready' },
      models: { ready: false, degraded: true, detail: 'LLM_NOT_CONFIGURED: configure a model in Orsus Settings' },
      indexes: { ready: true, detail: 'FTS5 lexical index ready' },
    },
  }
}

function serializeFact(fact: MemoryFact, fallbackOwner: ResidentId): MemoryExplorerFact {
  const scope = fact.scope ?? defaultScopeForResident(fallbackOwner)
  const embedded = extractEmbeddedObjectReference(fact.statement)
  const statement = formatCleanMemoryText(fact.statement)
  const entities = fact.entities.filter(e => !isOpaqueIdentifier(e))
  const entity = fact.entity !== undefined && !isOpaqueIdentifier(fact.entity) ? fact.entity : undefined
  const existingMetaKind = typeof fact.metadata?.['refKind'] === 'string' ? fact.metadata['refKind'] : undefined
  const existingMetaLabel = typeof fact.metadata?.['refLabel'] === 'string' ? fact.metadata['refLabel'] : undefined
  const metadata = embedded !== undefined && (existingMetaKind === undefined || existingMetaLabel === undefined)
    ? {
      ...fact.metadata,
      ...(existingMetaKind === undefined ? { refKind: embedded.kind } : {}),
      ...(existingMetaLabel === undefined && embedded.label !== undefined ? { refLabel: embedded.label } : {}),
    }
    : fact.metadata === undefined
      ? undefined
      : { ...fact.metadata }
  return {
    id: fact.id,
    statement,
    entities,
    ...(entity === undefined ? {} : { entity }),
    ...(fact.predicate === undefined ? {} : { predicate: fact.predicate }),
    scopeLayer: scope.layer,
    scopeId: scope.id,
    kind: fact.kind ?? 'fact',
    trust: fact.trust,
    pinned: fact.pinned === true,
    paused: fact.paused === true,
    ...(fact.pausedAt === undefined ? {} : { pausedAt: fact.pausedAt.toISOString() }),
    accessCount: fact.accessCount ?? 0,
    validFrom: fact.validFrom.toISOString(),
    ...(fact.validTo === undefined ? {} : { validTo: fact.validTo.toISOString() }),
    ...(fact.invalidAt === undefined ? {} : { invalidAt: fact.invalidAt.toISOString() }),
    ...(fact.recordedFrom === undefined ? {} : { recordedFrom: fact.recordedFrom.toISOString() }),
    ...(fact.recordedTo === undefined ? {} : { recordedTo: fact.recordedTo.toISOString() }),
    ...(fact.epistemicStatus === undefined ? {} : { epistemicStatus: fact.epistemicStatus }),
    ...(fact.revision === undefined ? {} : { revision: fact.revision }),
    ...(fact.archivedAt === undefined ? {} : { archivedAt: fact.archivedAt.toISOString() }),
    ...(fact.supersedesFactId === undefined ? {} : { supersedesFactId: fact.supersedesFactId }),
    ...(fact.tags === undefined || fact.tags.length === 0 ? {} : { tags: [...fact.tags] }),
    ...(metadata === undefined ? {} : { metadata }),
    ...(embedded?.label === undefined ? {} : { sourceTitle: embedded.label }),
    sourceSessionId: fact.source.session,
    sourceSeq: fact.source.seq,
  }
}

function serializeLifecycleEvent(event: MemoryLifecycleEvent): MemoryExplorerLifecycleEvent {
  return {
    id: event.id,
    ...(event.spaceId === undefined ? {} : { spaceId: event.spaceId }),
    ...(event.scopeLayer === undefined ? {} : { scopeLayer: event.scopeLayer }),
    ...(event.scopeId === undefined ? {} : { scopeId: event.scopeId }),
    ...(event.factId === undefined ? {} : { factId: event.factId }),
    operation: event.operation,
    clientId: event.clientId,
    ...(event.previousStatement === undefined ? {} : { previousStatement: formatCleanMemoryText(event.previousStatement) }),
    ...(event.newStatement === undefined ? {} : { newStatement: formatCleanMemoryText(event.newStatement) }),
    ...(event.reason === undefined ? {} : { reason: formatCleanMemoryText(event.reason) }),
    recordedAt: event.recordedAt,
  }
}

function serializeEntityAlias(alias: MemoryEntityAlias): MemoryExplorerEntityAlias {
  return {
    alias: alias.alias,
    canonicalName: alias.canonicalName,
    createdAt: alias.createdAt,
  }
}

function serializeClientAcl(acl: MemoryClientAcl): MemoryExplorerClientAcl {
  return {
    clientId: acl.clientId,
    paused: acl.paused,
    canRead: acl.canRead,
    canWrite: acl.canWrite,
    ...(acl.allowedLayers === undefined ? {} : { allowedLayers: [...acl.allowedLayers] }),
    updatedAt: acl.updatedAt,
  }
}

function serializeClientAnalytics(entry: MemoryClientAnalytics): MemoryExplorerClientAnalytics {
  return {
    clientId: entry.clientId,
    totalEvents: entry.totalEvents,
    adds: entry.adds,
    updates: entry.updates,
    deletes: entry.deletes,
    noops: entry.noops,
    pauses: entry.pauses,
    recalls: entry.recalls,
    lastActivityAt: entry.lastActivityAt,
  }
}

function serializeEpisode(episode: MemoryEpisodeItem): MemoryExplorerEpisode {
  return {
    id: episode.id,
    sessionId: episode.session,
    fromSeq: episode.fromSeq,
    toSeq: episode.toSeq,
    summary: formatCleanMemoryText(episode.summary),
    trust: episode.trust,
    recordedAt: episode.recordedAt.toISOString(),
  }
}

function serializeProcedure(proc: MemoryProcedure, fallbackOwner: ResidentId): MemoryExplorerProcedure {
  const scope = proc.scope ?? defaultScopeForResident(fallbackOwner)
  return {
    id: proc.id,
    name: proc.name,
    skill: proc.skill,
    description: proc.description,
    trust: proc.trust,
    scopeLayer: scope.layer,
    scopeId: scope.id,
    successes: proc.successes,
    failures: proc.failures,
    ...(proc.lastOutcomeAt === undefined ? {} : { lastOutcomeAt: proc.lastOutcomeAt.toISOString() }),
    recordedAt: proc.recordedAt.toISOString(),
  }
}

function serializeEdge(edge: MemoryEdge): MemoryExplorerEdge {
  return {
    id: edge.id,
    scopeLayer: edge.scope.layer,
    scopeId: edge.scope.id,
    sourceEntity: edge.sourceEntity,
    relation: edge.relation,
    targetEntity: edge.targetEntity,
    ...(edge.factId === undefined ? {} : { factId: edge.factId }),
    weight: edge.weight,
    validFrom: edge.validFrom.toISOString(),
    ...(edge.validTo === undefined ? {} : { validTo: edge.validTo.toISOString() }),
    recordedAt: edge.recordedAt.toISOString(),
    ...(edge.invalidatedAt === undefined ? {} : { invalidatedAt: edge.invalidatedAt.toISOString() }),
    ...(edge.supersededByEdgeId === undefined ? {} : { supersededByEdgeId: edge.supersededByEdgeId }),
  }
}

function serializeContradiction(item: {
  readonly entity: string
  readonly predicate: string
  readonly preferred: string
  readonly facts: readonly string[]
}): MemoryExplorerContradiction {
  return {
    entity: item.entity,
    predicate: item.predicate,
    preferred: item.preferred,
    facts: [...item.facts],
  }
}

const SOVEREIGN_VAULT_ORDER: readonly MemoryExplorerLayer[] = ['global', 'space', 'project', 'agent', 'session']
const VAULT_BUDGET_TOKENS: Readonly<Record<MemoryExplorerLayer, number>> = {
  global: 400,
  space: 600,
  project: 800,
  agent: 600,
  session: 600,
}

function computeSovereignVaults(
  facts: readonly MemoryFact[],
  fallbackOwner: ResidentId,
): readonly MemoryExplorerVault[] {
  const buckets = new Map<MemoryExplorerLayer, { activeCount: number; pausedCount: number; protectedCount: number; usedTokens: number }>()
  for (const layer of SOVEREIGN_VAULT_ORDER) {
    buckets.set(layer, { activeCount: 0, pausedCount: 0, protectedCount: 0, usedTokens: 0 })
  }
  for (const fact of facts) {
    if (fact.invalidAt !== undefined || fact.archivedAt !== undefined) continue
    const layer = (fact.scope ?? defaultScopeForResident(fallbackOwner)).layer
    const bucket = buckets.get(layer)
    if (bucket === undefined) continue
    if (fact.pinned === true) bucket.protectedCount += 1
    if (fact.paused === true) {
      bucket.pausedCount += 1
    } else {
      bucket.activeCount += 1
      bucket.usedTokens += estimateTokens(fact.statement, 4)
    }
  }
  return SOVEREIGN_VAULT_ORDER.map((layer): MemoryExplorerVault => {
    const stats = buckets.get(layer) ?? { activeCount: 0, pausedCount: 0, protectedCount: 0, usedTokens: 0 }
    return {
      layer,
      activeCount: stats.activeCount,
      pausedCount: stats.pausedCount,
      protectedCount: stats.protectedCount,
      usedTokens: stats.usedTokens,
      budgetTokens: VAULT_BUDGET_TOKENS[layer],
      isolationMode: layer === 'global' ? 'inheritable' : 'strict-space',
    }
  })
}

function parseEnvironmentFingerprint(rawInput: string): MemoryExplorerEnvironmentFingerprint | undefined {
  const raw = rawInput.trim()
  if (raw.length === 0) return undefined
  const readStr = (obj: Record<string, unknown>, keys: readonly string[]): string | undefined => {
    for (const key of keys) {
      const v = obj[key]
      if (typeof v === 'string' && v.trim().length > 0) return v.trim()
    }
    return undefined
  }
  const readScale = (obj: Record<string, unknown>): string | number | undefined => {
    const v = obj.displayScale ?? obj.display_scale ?? obj.scale
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
    if (typeof v === 'string' && v.trim().length > 0) return v.trim()
    return undefined
  }

  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (plain(parsed)) {
        const os = readStr(parsed, ['os', 'platform'])
        const arch = readStr(parsed, ['arch', 'cpuArch'])
        const appBundleId = readStr(parsed, ['appBundleId', 'app_bundle_id', 'bundleId'])
        const appName = readStr(parsed, ['appName', 'app_name', 'app'])
        const appVersion = readStr(parsed, ['appVersion', 'app_version', 'version'])
        const displayScale = readScale(parsed)
        return {
          ...(os === undefined ? {} : { os }),
          ...(arch === undefined ? {} : { arch }),
          ...(appBundleId === undefined ? {} : { appBundleId }),
          ...(appName === undefined ? {} : { appName }),
          ...(appVersion === undefined ? {} : { appVersion }),
          ...(displayScale === undefined ? {} : { displayScale }),
          raw,
        }
      }
    } catch (_jsonErr) {
      // Fall through to key=value or raw string parsing.
    }
  }

  const kv: Record<string, string> = {}
  for (const token of raw.split(/[;,|]/u)) {
    const eqIdx = token.indexOf('=')
    const sepIdx = eqIdx > 0 ? eqIdx : token.indexOf(':')
    if (sepIdx > 0) {
      const key = token.slice(0, sepIdx).trim()
      const val = token.slice(sepIdx + 1).trim()
      if (key.length > 0 && val.length > 0) kv[key] = val
    }
  }
  const os = readStr(kv, ['os', 'platform'])
  const arch = readStr(kv, ['arch', 'cpuArch'])
  const appBundleId = readStr(kv, ['appBundleId', 'app_bundle_id', 'bundleId'])
  const appName = readStr(kv, ['appName', 'app_name', 'app'])
  const appVersion = readStr(kv, ['appVersion', 'app_version', 'version'])
  const displayScale = readScale(kv)
  return {
    ...(os === undefined ? {} : { os }),
    ...(arch === undefined ? {} : { arch }),
    ...(appBundleId === undefined ? {} : { appBundleId }),
    ...(appName === undefined ? {} : { appName }),
    ...(appVersion === undefined ? {} : { appVersion }),
    ...(displayScale === undefined ? {} : { displayScale }),
    raw,
  }
}

function serializeProceduralSkill(skill: EngineProceduralSkillItem): MemoryExplorerProceduralSkill {
  const citations = serializeSourceCitations(skill.sourceCitations)
  const parsedEnv = parseEnvironmentFingerprint(skill.environmentFingerprint)
  return {
    procedureId: skill.procedureId,
    scopeLayer: skill.scope.layer,
    scopeId: skill.scope.id,
    goalType: formatCleanMemoryText(skill.goalType),
    preconditions: skill.preconditions.map(item => formatCleanMemoryText(item)),
    steps: skill.steps.map(item => formatCleanMemoryText(item)),
    postconditions: skill.postconditions.map(item => formatCleanMemoryText(item)),
    failureSignals: skill.failureSignals.map(item => formatCleanMemoryText(item)),
    recovery: skill.recovery.map(item => formatCleanMemoryText(item)),
    ...(parsedEnv === undefined ? {} : { environmentFingerprint: parsedEnv.raw, parsedEnvironment: parsedEnv }),
    validationStatus: skill.validationStatus,
    ...(skill.validatedByPrincipalId === null || skill.validatedByPrincipalId.length === 0
      ? {}
      : { validatedByPrincipalId: skill.validatedByPrincipalId }),
    supportRunsCount: skill.supportRunsCount,
    counterexamplesCount: skill.counterexamplesCount,
    revision: skill.revision,
    ...(citations.length > 0 ? { sourceCitations: citations } : {}),
    createdAt: skill.createdAt,
    updatedAt: skill.updatedAt,
  }
}

function buildGovernanceQueue(
  contradictions: readonly MemoryExplorerContradiction[],
  proposals: readonly MemoryGovernanceProposal[],
  factLookup: ReadonlyMap<string, MemoryExplorerFact>,
  engineConflicts: readonly EngineConflictItem[] = [],
  engineSkills: readonly EngineProceduralSkillItem[] = [],
): readonly MemoryExplorerGovernanceItem[] {
  const items: MemoryExplorerGovernanceItem[] = []
  const seenIds = new Set<string>()
  for (const proposal of proposals) {
    const target = proposal.targetFactId === undefined ? undefined : factLookup.get(proposal.targetFactId)
    seenIds.add(proposal.id)
    items.push({
      id: proposal.id,
      kind: proposal.kind === 'deletion-request'
        ? 'deletion-request'
        : proposal.kind === 'disputed-fact'
          ? 'disputed-fact'
          : proposal.kind === 'skill-contract'
            ? 'skill-contract'
            : 'protected-update',
      status: proposal.status,
      ...(proposal.scopeLayer === undefined ? {} : { scopeLayer: proposal.scopeLayer }),
      ...(proposal.scopeId === undefined ? {} : { scopeId: proposal.scopeId }),
      ...(proposal.entity === undefined || isOpaqueIdentifier(proposal.entity) ? {} : { entity: proposal.entity }),
      ...(proposal.predicate === undefined ? {} : { predicate: proposal.predicate }),
      ...(proposal.targetFactId === undefined ? {} : { targetFactId: proposal.targetFactId }),
      ...(target === undefined ? {} : { existingStatement: formatCleanMemoryText(target.statement) }),
      ...(proposal.candidateStatement === undefined ? {} : { candidateStatement: formatCleanMemoryText(proposal.candidateStatement) }),
      ...(proposal.reason === undefined ? {} : { reason: formatCleanMemoryText(proposal.reason) }),
      createdAt: proposal.createdAt,
    })
  }
  for (const conflict of engineConflicts) {
    const itemId = `conflict:${conflict.targetFactId}`
    if (seenIds.has(itemId)) continue
    seenIds.add(itemId)
    const citations = serializeSourceCitations(conflict.sourceCitations)
    items.push({
      id: itemId,
      kind: 'disputed-fact',
      status: 'pending',
      scopeLayer: conflict.scope.layer,
      scopeId: conflict.scope.id,
      ...(isOpaqueIdentifier(conflict.subjectId) ? {} : { entity: conflict.subjectId }),
      predicate: conflict.predicate,
      targetFactId: conflict.targetFactId,
      existingStatement: formatCleanMemoryText(conflict.existingStatement),
      ...(conflict.candidateStatement === undefined ? {} : { candidateStatement: formatCleanMemoryText(conflict.candidateStatement) }),
      factIds: [...conflict.competingFactIds],
      ...(conflict.reason === undefined ? {} : { reason: formatCleanMemoryText(conflict.reason) }),
      ...(citations.length > 0 ? { sourceCitations: citations } : {}),
      createdAt: conflict.createdAt,
    })
  }
  for (const skill of engineSkills) {
    if (skill.validationStatus !== 'candidate' && skill.validationStatus !== 'sandbox_validated') continue
    const itemId = `skill:${skill.procedureId}`
    if (seenIds.has(itemId)) continue
    seenIds.add(itemId)
    const citations = serializeSourceCitations(skill.sourceCitations)
    const parsedEnv = parseEnvironmentFingerprint(skill.environmentFingerprint)
    items.push({
      id: itemId,
      kind: 'skill-contract',
      status: 'pending',
      scopeLayer: skill.scope.layer,
      scopeId: skill.scope.id,
      entity: formatCleanMemoryText(skill.goalType),
      candidateStatement: formatCleanMemoryText(skill.steps.join(' -> ')),
      ...(citations.length > 0 ? { sourceCitations: citations } : {}),
      skillContract: {
        procedureId: skill.procedureId,
        goalType: formatCleanMemoryText(skill.goalType),
        preconditions: skill.preconditions.map(item => formatCleanMemoryText(item)),
        steps: skill.steps.map(item => formatCleanMemoryText(item)),
        postconditions: skill.postconditions.map(item => formatCleanMemoryText(item)),
        failureSignals: skill.failureSignals.map(item => formatCleanMemoryText(item)),
        recovery: skill.recovery.map(item => formatCleanMemoryText(item)),
        validationStatus: skill.validationStatus,
        ...(skill.validatedByPrincipalId === null || skill.validatedByPrincipalId.length === 0
          ? {}
          : { validatedByPrincipalId: skill.validatedByPrincipalId }),
        supportRunsCount: skill.supportRunsCount,
        counterexamplesCount: skill.counterexamplesCount,
        ...(parsedEnv === undefined ? {} : { environmentFingerprint: parsedEnv.raw, parsedEnvironment: parsedEnv }),
      },
      createdAt: skill.createdAt,
    })
  }
  for (const conflict of contradictions) {
    const preferred = factLookup.get(conflict.preferred)
    const challengerId = conflict.facts.find(id => id !== conflict.preferred)
    const challenger = challengerId === undefined ? undefined : factLookup.get(challengerId)
    const itemId = `contradiction:${conflict.entity}:${conflict.predicate}:${conflict.preferred}`
    if (seenIds.has(itemId)) continue
    seenIds.add(itemId)
    items.push({
      id: itemId,
      kind: 'contradiction',
      status: 'pending',
      ...(preferred === undefined ? {} : { scopeLayer: preferred.scopeLayer, scopeId: preferred.scopeId }),
      entity: conflict.entity,
      predicate: conflict.predicate,
      preferredFactId: conflict.preferred,
      factIds: [...conflict.facts],
      ...(preferred === undefined ? {} : { existingStatement: preferred.statement }),
      ...(challenger === undefined ? {} : { candidateStatement: challenger.statement }),
      createdAt: challenger?.validFrom ?? preferred?.validFrom ?? new Date().toISOString(),
    })
  }
  return items
}

function mergeEntitySummaries(
  stored: readonly MemoryEntitySummary[],
  facts: readonly MemoryExplorerFact[],
  edges: readonly MemoryExplorerEdge[],
): readonly MemoryExplorerEntitySummary[] {
  const byKey = new Map<string, MemoryExplorerEntitySummary>()
  for (const item of stored) {
    const key = item.entityName.trim().toLowerCase()
    if (key.length === 0) continue
    const existing = byKey.get(key)
    if (existing === undefined || item.mentionCount > existing.mentionCount) {
      byKey.set(key, {
        entityName: item.entityName,
        entityType: item.entityType,
        summary: item.summary,
        mentionCount: item.mentionCount,
        updatedAt: item.updatedAt,
      })
    }
  }
  const fallbackFacts = new Map<string, { name: string; statements: string[]; count: number; latest: string }>()
  const touch = (rawName: string, note: string, stamp: string): void => {
    const name = rawName.trim()
    const key = name.toLowerCase()
    if (key.length < 2 || byKey.has(key)) return
    const cur = fallbackFacts.get(key) ?? { name, statements: [], count: 0, latest: stamp }
    cur.count += 1
    if (stamp > cur.latest) cur.latest = stamp
    if (cur.statements.length < 2 && !cur.statements.includes(note)) cur.statements.push(note)
    fallbackFacts.set(key, cur)
  }
  for (const fact of facts) {
    if (fact.invalidAt !== undefined || fact.archivedAt !== undefined) continue
    for (const ent of fact.entities) touch(ent, fact.statement, fact.validFrom)
  }
  for (const edge of edges) {
    if (edge.invalidatedAt !== undefined) continue
    const note = `${edge.sourceEntity} ${edge.relation} ${edge.targetEntity}`
    touch(edge.sourceEntity, note, edge.validFrom)
    touch(edge.targetEntity, note, edge.validFrom)
  }
  for (const entry of fallbackFacts.values()) {
    byKey.set(entry.name.toLowerCase(), {
      entityName: entry.name,
      entityType: 'concept',
      summary: entry.statements.join(' · ').slice(0, 320),
      mentionCount: entry.count,
      updatedAt: entry.latest,
    })
  }
  return [...byKey.values()]
    .sort((left, right) => right.mentionCount - left.mentionCount || right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, 120)
}

function synthesizeMemoryAnswer(
  recalled: readonly MemoryItem[],
  compiled: readonly MemoryItem[],
): string {
  const pool = compiled.length > 0 ? compiled : recalled
  const uniqueStatements: string[] = []
  const seen = new Set<string>()
  for (const item of pool) {
    const norm = item.statement.trim().toLowerCase()
    if (norm.length === 0 || seen.has(norm)) continue
    seen.add(norm)
    uniqueStatements.push(item.statement.trim())
    if (uniqueStatements.length >= 4) break
  }
  if (uniqueStatements.length === 0) return ''
  return uniqueStatements.join('\n')
}
