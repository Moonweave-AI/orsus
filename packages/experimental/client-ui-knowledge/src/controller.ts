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
  type EngineBitemporalFactVersion,
  type EngineBitemporalHistoryResult,
  type EngineConflictItem,
  type EngineDeletionClosureReceipt,
  type EngineDeletionRecord,
  type EngineMentalModelItem,
  type EngineMentalModelKind,
  type EnginePipelineTuning,
  type EngineProceduralSkillItem,
  type EngineSourceCitation,
  type EngineStatusSnapshot,
  type MemoryClientAcl,
  type MemoryEdge,
  type MemoryEntityAlias,
  type MemoryEntitySummary,
  type MemoryEpisodeItem,
  type MemoryFact,
  type MemoryGovernanceProposal,
  type MemoryItem,
  type MemoryBundle,
  type ConsolidationRunRecord,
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
import { cleanFactFields, formatCleanMemoryText, isOpaqueIdentifier } from './text-sanitize.ts'
import { knownNameTypes } from './known-names.ts'
import { workspaceSources } from './workspace-sources.ts'
import { Remote, RemoteError, TypertRemoteService, type PeerScope, type RemoteErrorDetailsMap } from '@moonweaveai/orsus-typert-protocol'
import z from '@moonweaveai/schemastery'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import { knowledgeDomain } from './storage.ts'
import { storedBackups } from './backups.ts'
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
  MemoryExplorerRefreshFailure,
  MemoryExplorerTriggerReflectRequest,
  MemoryExplorerTriggerReflectResult,
  MemoryExplorerTrust,
  MemoryExplorerUpdateEngineSettingsRequest,
  MemoryExplorerUpdateEntityRequest,
  MemoryExplorerUpdateRequest,
  MemoryExplorerVault,
} from './types.ts'
import type {} from '@moonweaveai/orsus-agent-default-model'
import type {} from '@moonweaveai/orsus-llm'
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
/** Longest that requests wait on one listing of stored conversations; the page's slow-read notice comes first. */
const SESSION_LISTING_LIMIT_MS = 10_000

/** Remote `knowledgePage` controller. */
export class KnowledgeController extends TypertRemoteService {
  private readonly localSessionCache = new Map<string, { readonly expiresAt: number; readonly ids: readonly string[] }>()
  private readonly sessionListings = new Map<string, Promise<readonly string[]>>()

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
    try {
      const [
        factPage,
        episodesRaw,
        edgesRaw,
        procedurePages,
        runPages,
        proposalsRaw,
        rawEntitySummaries,
        rawEntityAliases,
        rawClientAcls,
        engineConflictsRaw,
        engineSkillsRaw,
        mentalModels,
      ] = await Promise.all([
        this.ctx.memory.listFacts({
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
        isLite || engine !== undefined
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
          ? Promise.resolve<readonly MemoryEntitySummary[]>([])
          : optionalMemoryRead<readonly MemoryEntitySummary[]>(
            () => this.ctx.memory.listEntitySummaries({
              scopes: allLayerScopes,
              scopeIds: this.isPrimarySpace(asker.spaceId, asker.principalId) ? [asker.spaceId, 'default'] : [asker.spaceId],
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
          : engine.listConflicts(owner, allLayerScopes),
        isLite || engine === undefined
          ? Promise.resolve<readonly EngineProceduralSkillItem[]>([])
          : engine.listProceduralSkills(owner, allLayerScopes),
        parsed.after === undefined ? this.summariesWithList(asker, owner, unboundSessions) : Promise.resolve(undefined),
      ])
      signal.throwIfAborted()

      const proceduresById = new Map<string, MemoryProcedure>()
      for (const rows of procedurePages) {
        for (const row of rows) proceduresById.set(row.id, row)
      }

      const runsById = new Map<string, MemoryExplorerConsolidationRun>()
      for (const rows of runPages) {
        for (const row of rows) {
          runsById.set(row.id, serializeConsolidationRun(row))
        }
      }

      const sourceIds = [...new Set([
        ...factPage.items.map(fact => fact.source.session),
        ...episodesRaw.map(episode => episode.session),
      ])]
      const titles = await this.resolveReadableSessionTitles(asker, sourceIds, signal)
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
          if (layers !== undefined && !layers.includes(procLayer)) return false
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
      for (const group of engine === undefined ? conflictingGroups(activeFacts) : []) {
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
            if (layers !== undefined && !layers.includes(skill.scope.layer)) return false
            if (needle === undefined) return true
            return skill.goalType.toLowerCase().includes(needle)
              || skill.steps.some(step => step.toLowerCase().includes(needle))
              || skill.environmentFingerprint.toLowerCase().includes(needle)
          })
          .map(serializeProceduralSkill)

      const listReceipts = engine?.listDeletionReceipts?.bind(engine)
      const recorded = isLite || listReceipts === undefined
        ? []
        : await optionalMemoryRead<readonly EngineDeletionRecord[]>(
          () => listReceipts(owner, { scopes: allLayerScopes, limit: parsed.limit }),
          [],
        )
      const deletionReceipts = forgottenFacts(recorded)

      const entitySummaries = isLite ? undefined : this.namesOf(asker, rawEntitySummaries, facts, edges)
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
        facts: facts.map(fact => withSourceTitle(fact, titles)),
        episodes: episodes.map(episode => ({ ...episode, sourceTitle: titles.get(episode.sessionId) })),
        procedures,
        edges,
        contradictions,
        consolidationRuns,
        ...(vaults === undefined ? {} : { vaults }),
        communities,
        ...(governanceQueue === undefined ? {} : { governanceQueue }),
        ...(proceduralSkills === undefined ? {} : { proceduralSkills }),
        ...(deletionReceipts.length === 0 ? {} : { deletionReceipts }),
        ...(entitySummaries === undefined ? {} : { entitySummaries }),
        ...(entityAliases === undefined ? {} : { entityAliases }),
        ...(clientAcls === undefined ? {} : { clientAcls }),
        archivedHistory,
        ...(mentalModels === undefined ? {} : { mentalModels }),
        scopeNames: this.scopeNames(asker),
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
        const rel = parsed.relation
        if (rel !== undefined) {
          await this.ctx.memory.recordEdge({
            resident: owner,
            scope,
            sourceEntity: rel.sourceEntity,
            relation: rel.relation,
            targetEntity: rel.targetEntity,
            validFrom: now,
          })
        }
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
            await this.ctx.memory.recordProcedure({
              resident: owner,
              scope,
              name: `${baseName.slice(0, 52)}-${randomUUID().slice(0, 6)}`,
              skill: skillName,
              description: parsed.statement,
              source: { session: sourceSession, seq: 0 },
              trust: 'verified',
            })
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
   * With the memory engine, correcting an unverified fact also verifies it: the new words are the person's own.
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
    const engine = this.ctx.get('memoryEngine')
    try {
      const prior = engine === undefined ? undefined : await this.factVersion(asker, owner, parsed.factId, signal)
      const scope = prior?.scope
        ?? (parsed.layer === undefined ? undefined : this.writeScopeForLayer(asker, owner, parsed.layer))
      if (parsed.layer !== undefined && scope?.layer !== parsed.layer) throw badRequest()
      const nextId = await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.updateFact(candidate, FactId(parsed.factId), {
          statement: parsed.statement,
          ...(parsed.entities === undefined ? {} : { entities: parsed.entities }),
          ...(scope === undefined ? {} : { scope }),
          ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
          ...(parsed.tags === undefined ? {} : { tags: parsed.tags }),
          at: new Date(),
        }))
      // The corrected words are the person's own, so they need no further confirmation.
      if (prior === undefined || versionToMemoryFact(prior).trust === 'verified') return { ok: true, factId: nextId }
      const verifiedId = await this.forAuthorizedOwner(asker, owner, signal, (candidate, scopes) =>
        this.ctx.memory.confirmFact(candidate, nextId, new Date(), scopes))
      return { ok: true, factId: verifiedId }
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
      const verifiedId = await this.forAuthorizedOwner(asker, owner, signal, (candidate, scopes) =>
        this.ctx.memory.confirmFact(candidate, FactId(factId), new Date(), scopes))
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
      await this.forAuthorizedOwner(asker, owner, signal, (candidate, scopes) =>
        this.ctx.memory.setFactPinned(candidate, FactId(parsed.factId), parsed.pinned, scopes))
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
      await this.forAuthorizedOwner(asker, owner, signal, (candidate, scopes) =>
        this.ctx.memory.pauseFact(candidate, FactId(parsed.factId), parsed.paused, 'orsus', scopes))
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
        const resolution = parsed.statement !== undefined
          ? 'supersede_with_statement'
          : parsed.action === 'reject' ? 'invalidate_fact' : parsed.action === 'keep-both' ? 'keep_both' : 'keep_fact'
        const scopes = await this.authorizedScopes(asker, owner, signal)
        const target = (await engine.listConflicts(owner, scopes)).find(item => item.targetFactId === targetFactId)
        if (target === undefined) throw notFound()
        this.assertAsker(asker)
        signal.throwIfAborted()
        const res = await engine.resolveConflict(owner, {
          // Keeping names the fact the card shows as already known, which is not the one the item is filed under.
          targetFactId: parsed.action === 'keep-existing' ? target.existingFactId : targetFactId,
          scope: target.scope,
          resolution,
          ...(parsed.statement === undefined ? {} : { statement: parsed.statement }),
          reason: `Resolved via Orsus Memory Studio (${parsed.action}) by ${asker.principalId}`,
        })
        return { ok: true, ...(res.factId === undefined ? {} : { factId: res.factId }) }
      }

      if (parsed.itemId.startsWith('skill:') && engine !== undefined) {
        const procedureId = parsed.itemId.slice('skill:'.length)
        if (procedureId.length === 0) throw badRequest()
        const decision = parsed.action === 'approve' ? 'approve' : 'reject'
        const target = await this.procedure(asker, owner, procedureId, signal)
        await engine.reviewProceduralSkill(owner, {
          procedureId,
          scope: target.scope,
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
        await this.forAuthorizedOwner(asker, owner, signal, (candidate, scopes) =>
          this.ctx.memory.resolveContradiction(candidate, winner, losers, new Date(), actor, scopes))
        return { ok: true, factId: winner }
      }

      const { action } = parsed
      // Only an open conflict of the memory engine can keep both statements.
      if (action === 'keep-both') throw notFound()
      const nextId = await this.forAuthorizedOwner(asker, owner, signal, candidate =>
        this.ctx.memory.resolveGovernanceProposal(candidate, parsed.itemId, action, actor, new Date()))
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
      const target = await this.procedure(asker, owner, parsed.procedureId, signal)
      if (parsed.decision === 'delete') {
        if (target.backedByCuaFact !== true) throw badRequest()
        const { deletionReceipt } = await engine.reviewProceduralSkill(owner, {
          procedureId: parsed.procedureId,
          scope: target.scope,
          decision: 'delete',
          verifierId: asker.principalId,
          reason,
        })
        if (deletionReceipt === undefined) throw unavailable('publication')
        return {
          ok: true,
          factId: parsed.procedureId,
          operation: 'DELETE',
          deletionReceipt: serializeDeletionReceipt(deletionReceipt),
        }
      }

      if (parsed.decision === 'supersede') {
        if (!parsed.replacementSteps?.length) throw badRequest()
        const next = await this.ctx.memory.recordProcedure({
          resident: owner,
          scope: target.scope,
          name: target.goalType,
          description: parsed.replacementSteps.join('\n'),
          skill: 'playbook',
          source: { session: this.explorerSourceSession(asker), seq: 0 },
          trust: 'verified',
        })
        signal.throwIfAborted()
        this.assertAsker(asker)
        await engine.reviewProceduralSkill(owner, {
          procedureId: parsed.procedureId,
          scope: target.scope,
          decision: 'deprecate',
          verifierId: asker.principalId,
          reason,
        })
        return { ok: true, factId: next, operation: 'UPDATE' }
      }

      await engine.reviewProceduralSkill(owner, {
        procedureId: parsed.procedureId,
        scope: target.scope,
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
   * Flush authorized Sessions with live, unprocessed evidence in their recorded scopes.
   * @param request - named Session, or omit the id to include all pending authorized sources.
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
    if (engine?.flushSession === undefined || engine.pendingRetainSessions === undefined) {
      throw unavailable('publication', 'Session flush is unavailable on the active engine.')
    }
    this.assertWorkspaceWriter(asker, signal)
    const owner = this.memoryOwner(asker.spaceId)
    const local = await this.unboundLocalSessionIds(asker, signal)
    this.assertWorkspaceWriter(asker, signal)
    const workspace = `orsus-workspace:${asker.spaceId}`
    const sessions = new Set([...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId), ...local, workspace])
    if (parsed.sessionId !== undefined && !sessions.has(parsed.sessionId)) throw forbidden()
    const targetSessions = parsed.sessionId === undefined ? [...sessions] : [parsed.sessionId]
    const scopes = this.explorerScopes(asker, this.candidateOwners(asker, owner, local), 'all', local)
    const flushed = new Set<string>()
    let memcellsWritten = 0
    let factsExtracted = 0
    let projectionStatus: 'ready' | 'pending' | 'degraded' = 'ready'
    let derivationFailure: string | undefined
    try {
      const targets = await engine.pendingRetainSessions(scopes, targetSessions)
      const requested = new Set(targetSessions)
      const granted = new Set(scopes.map(scope => JSON.stringify([scope.layer, scope.id])))
      for (const { sessionId: sid, scope } of targets) {
        this.assertWorkspaceWriter(asker, signal)
        if (!requested.has(sid) || !granted.has(JSON.stringify([scope.layer, scope.id]))) throw forbidden()
        if (sid === workspace) {
          if (scope.layer !== 'space' || scope.id !== asker.spaceId) throw forbidden()
        } else if (!this.readableExplorerSessions(asker, [sid]).has(sid)) {
          throw forbidden()
        }
        if (scope.layer === 'session' && scope.id !== sid) throw forbidden()
        if (scope.layer === 'agent') {
          const resident = this.ctx.get('residentBindings')?.boundResidentId(SessionId(sid))
          if (resident !== scope.id || this.ctx.residents.get(resident)?.charter.personaPage.spaceId !== asker.spaceId) {
            throw forbidden()
          }
        }
        const result = await engine.flushSession(scope.layer === 'agent' ? ResidentId(scope.id) : owner, sid, scope)
        flushed.add(sid)
        memcellsWritten += result.memcellsCount
        factsExtracted += result.addedFactsCount + result.updatedFactsCount + result.extendedFactsCount
        if (result.retainProjection.status !== 'complete') {
          if (result.retainProjection.reason === 'derivation_failed') {
            projectionStatus = 'degraded'
            derivationFailure = result.derivationFailure?.code ?? result.retainProjection.reason
          } else if (projectionStatus === 'ready') {
            projectionStatus = 'pending'
            derivationFailure = result.retainProjection.reason
          }
        }
      }
      this.assertWorkspaceWriter(asker, signal)
      return {
        ok: projectionStatus === 'ready',
        flushedSessions: flushed.size,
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
   * Forget an authorized fact and its dependent records. The legacy provider only archives it.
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
    const reason = parsed.reason ?? 'Forgotten from Memory Explorer'
    const engine = this.ctx.get('memoryEngine')
    try {
      if (engine !== undefined) {
        const scope = await this.factScope(asker, owner, parsed.factId, signal)
        const receipt = await engine.forgetWithClosure(owner, { scope, factIds: [parsed.factId], reason })
        if (receipt.purgedFactsCount === 0) throw notFound()
        return { ok: true, factId: parsed.factId, deletionReceipt: serializeDeletionReceipt(receipt) }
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
        const scopes = await this.authorizedScopes(asker, owner, signal)
        const receipt = await engine.forgetWithClosure(owner, {
          episodeScopes: scopes,
          episodeIds: [parsed.episodeId],
          reason,
        })
        if (receipt.purgedEpisodesCount === 0) throw notFound()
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
      const restoredId = await this.forAuthorizedOwner(asker, owner, signal, (candidate, scopes) =>
        this.ctx.memory.restoreFact(candidate, FactId(factId), new Date(), scopes))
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
      await this.forAuthorizedOwner(asker, owner, signal, (candidate, scopes) =>
        this.ctx.memory.resolveContradiction(
          candidate,
          FactId(parsed.winnerFactId),
          parsed.loserFactIds.map(FactId),
          new Date(),
          { kind: 'human', principal: asker.principalId },
          scopes,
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

  /** The context window of the model that new conversations use, so a recall here has the same limit as one there. */
  private async defaultModelWindow(signal: AbortSignal): Promise<number | undefined> {
    const selection = this.ctx.get('agentDefaultModel')?.currentSelection()
    const llm = this.ctx.get('llm')
    if (selection === undefined || llm === undefined) return undefined
    try {
      return (await llm.resolveModelInfo(selection.provider, selection.model, signal)).context?.contextWindow
    } catch (error) {
      signal.throwIfAborted()
      // A default model that cannot be described leaves the window unknown; the search itself does not need it.
      this.ctx.logger.warn('The default model context window could not be read.', error)
      return undefined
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
    const readable = this.explorerScopes(asker, owners, parsed.layer, unboundSessions)
    const scopes = parsed.scopeId === undefined ? readable : readable.filter(scope => scope.id === parsed.scopeId)
    // An empty list reads as "the owner's own scope" further down, so a scope the asker cannot read is refused here.
    if (scopes.length === 0) throw notFound()
    const layers = parsed.layer === 'all' ? undefined : [parsed.layer]
    try {
      const boundSessions = [...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)]
      const allSessionIds = [...new Set([...boundSessions, ...unboundSessions, `space:${asker.spaceId}`])]
      const engine = this.ctx.get('memoryEngine')
      const tokenBudget = parsed.tokenBudget
        ?? this.ctx.memory.recallTokenBudget?.(await this.defaultModelWindow(signal)) ?? 1200
      const evidenceResult = engine === undefined
        ? undefined
        : await engine.searchWithEvidenceGaps(owner, {
          query: parsed.query,
          scopes,
          tokenBudget,
        })
      // The layered compile derives its own scope chain, so one chosen scope is compiled directly.
      const bundle: MemoryBundle | undefined = evidenceResult !== undefined
        ? undefined
        : parsed.scopeId !== undefined
          ? await this.ctx.memory.compile({
            resident: owner,
            scopes,
            text: parsed.query,
            ...(parsed.entities === undefined ? {} : { entities: parsed.entities }),
            limit: parsed.limit,
            recordUse: false,
            includeProcedures: true,
          }, { tokenBudget })
          : await compileLayeredMemory(this.ctx.memory, {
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
            tokenBudget,
            recordUse: false,
            includeProcedures: true,
          })
      signal.throwIfAborted()

      const fallbackRecall = bundle !== undefined && bundle.trace === undefined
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
      for (const candidate of engine === undefined ? owners : [owner]) {
        const rows = await optionalMemoryRead(
          () => this.ctx.memory.listConsolidationRuns(candidate, 10),
          [],
        )
        for (const row of rows) {
          runsById.set(row.id, serializeConsolidationRun(row))
        }
      }

      const facts = bundle?.facts ?? []
      const packedIds = new Set(facts.map(fact => fact.id))
      const trace = bundle?.trace ?? fallbackRecall?.trace
      const candidates = evidenceResult?.candidates ?? []
      const presentedFacts = candidates.filter(item => item.objectKind === 'fact')
      const supported = presentedFacts.filter(item => item.epistemicStatus === 'supported')
      const citedFacts = [...new Map(supported.map(item => [item.objectId, item])).values()]
      const pprPaths = (evidenceResult?.pprPaths ?? trace?.pprPaths ?? []).map(path => ({
        entities: [...path.entities].filter(entity => !isOpaqueIdentifier(entity)),
        hops: path.hops,
        score: path.score,
      })).filter(path => path.entities.length > 0)
      const layerTokenUsage: Partial<Record<MemoryExplorerLayer, number>> = {
        ...(trace?.layerTokenUsage ?? {}),
      }

      const reader = evidenceResult ?? bundle
      const sourceEvidence = reader?.sourceEvidence
      const synthesizedAnswer = formatCleanMemoryText(evidenceResult?.answer
        ?? (evidenceResult === undefined
          ? synthesizeMemoryAnswer(fallbackRecall?.items ?? facts, facts)
          : evidenceResult.abstentionRequired || sourceEvidence?.length ? '' : citedFacts.slice(0, parsed.limit).map(item => item.text).join('\n')))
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
        ? citedFacts.length
        : facts.length
      this.assertAsker(asker)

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
        candidatesEvaluated: trace?.candidatesEvaluated ?? (evidenceResult === undefined ? facts.length : candidates.length),
        ...(evidenceResult === undefined ? {} : {
          evidenceFacts: citedFacts.slice(0, parsed.limit).map(item => ({
            factId: item.objectId, statement: formatCleanMemoryText(item.text),
          })),
        }),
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
        contradictions: (bundle?.contradictions ?? []).map(serializeContradiction),
        tokenBudgetUsed: evidenceResult?.tokenBudgetUsed ?? bundle?.tokens ?? 0,
        tokenBudgetMax: evidenceResult?.tokenBudgetMax ?? tokenBudget,
        layerTokenUsage,
        durationMs: evidenceResult?.durationMs ?? trace?.durationMs ?? 0,
        compiledFactsCount: bundle?.facts.length ?? presentedFacts.length,
        compiledEpisodesCount: bundle?.episodes.length ?? candidates.filter(item => item.objectKind === 'episode').length,
        compiledProceduresCount: bundle?.procedures?.length ?? candidates.filter(item => item.objectKind === 'procedure').length,
        recentConsolidations: [...runsById.values()]
          .sort((left, right) => right.finishedAt.localeCompare(left.finishedAt))
          .slice(0, 6),
        verifiedEvidenceCount,
        ...(sourceEvidence === undefined ? {} : { sourceEvidence }),
        ...(reader?.readerReceipt === undefined ? {} : { readerReceipt: reader.readerReceipt }),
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
        readonly sourceObservations?: EngineBitemporalHistoryResult['sourceObservations'] | undefined
      } = { versions: [] }
      let engineHistory: EngineBitemporalHistoryResult | undefined
      if (temporal) {
        if (engine === undefined) throw unavailable('memory-search', 'Point-in-time memory history is unavailable.')
        engineHistory = await engine.getBitemporalHistory(owner, factId, {
          scopes,
          includeLineage: true,
          validAt: parsed.validAt,
          recordedAt: parsed.recordedAt,
        })
      } else {
        for (const candidate of engine === undefined ? owners : [owner]) {
          const read = () => this.ctx.memory.getFactHistory(candidate, FactId(factId), scopes)
          const result = await optionalMemoryRead(read, {
            factId: FactId(factId), versions: [],
          })
          signal.throwIfAborted()
          if (result.versions.length > best.versions.length) {
            best = result
            if (best.versions.length > 0) break
          }
        }
        if (engine !== undefined && best.sourceObservations === undefined) {
          engineHistory = await engine.getBitemporalHistory(owner, factId, { scopes })
        }
      }
      signal.throwIfAborted()
      const versionsSource = temporal
        ? (engineHistory?.versions ?? []).map(versionToMemoryFact)
        : best.versions.length > 0 ? best.versions : (engineHistory?.versions ?? []).map(versionToMemoryFact)
      const versionsRaw = versionsSource.map(fact => serializeFact(fact, owner))
      const sourceIds = [...new Set(versionsRaw.map(fact => fact.sourceSessionId))]
      const titles = await this.resolveReadableSessionTitles(asker, sourceIds, signal)
      this.assertAsker(asker)
      const sourceObservations = (best.sourceObservations ?? engineHistory?.sourceObservations ?? []).map(obs => ({
        observationId: obs.observationId,
        sessionId: obs.sessionId,
        speakerRole: obs.speakerRole,
        content: formatCleanMemoryText(obs.content),
        ...(obs.eventTime === null ? {} : { eventTime: obs.eventTime }),
        receivedAt: obs.receivedAt,
      }))
      return {
        factId,
        versions: versionsRaw.map(fact => withSourceTitle(fact, titles)),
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
            ...(parsed.asOf === undefined ? {} : { asOf: parsed.asOf, recordedBy: parsed.asOf }),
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
      const entitySummaries = this.namesOf(asker, rawEntitySummaries, facts, edges)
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
      let remaining = [...new Set(parsed.factIds.map(FactId))]
      const engine = this.ctx.get('memoryEngine')
      const scopes = this.explorerScopes(asker, owners, 'all', unboundSessions)
      signal.throwIfAborted()
      this.assertAsker(asker)
      if (engine !== undefined && parsed.action === 'forget') {
        const failed: { factId: string; reason: string }[] = []
        for (const factId of remaining) {
          try {
            const scope = await this.factScope(asker, owner, factId, signal)
            const receipt = await engine.forgetWithClosure(owner, { scope, factIds: [factId], reason: parsed.reason })
            if (receipt.purgedFactsCount === 0) throw notFound()
            succeeded.push(factId)
          } catch (error) {
            signal.throwIfAborted()
            if (error instanceof RemoteError && error.code !== 'knowledge/not-found') throw error
            if (!(error instanceof Error && 'code' in error && (error.code === 'NOT_FOUND' || error.code === 'knowledge/not-found'))) throw error
            failed.push({ factId, reason: 'knowledge/not-found' })
          }
        }
        return { succeeded, failed }
      }
      const failureReasons = new Map<string, string>()
      for (const candidate of engine === undefined ? owners : [owner]) {
        if (remaining.length === 0) break
        const result = await this.ctx.memory.batchMutateFacts(
          candidate,
          remaining,
          parsed.action,
          actor,
          now,
          parsed.reason,
          scopes,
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
   * @returns number of live facts and relationships affected by the name change.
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
    const authorize = (): void => { this.assertWorkspaceWriter(asker, signal) }
    try {
      authorize()
      const summary = await this.ctx.memory.backfillWorkspaceMemory({
        ...(parsed.force ? { force: true } : {}),
        spaceId: asker.spaceId,
        principalId: asker.principalId,
        signal,
        authorize,
        sources: workspaceSources(this.ctx, {
          caller: asker,
          signal,
          authorize,
          sharedRevision: (id, revision) => this.sharedRevision(asker, id, revision),
        }),
      })
      authorize()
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
      const readFacts = async (): Promise<MemoryFact[]> => {
        const items: MemoryFact[] = []
        let after: FactId | undefined
        do {
          this.assertAsker(asker)
          signal.throwIfAborted()
          const page = await this.ctx.memory.listFacts({
            resident: owner, scopes, includeArchived: parsed.includeArchived, includePaused: true, limit: 500, after,
          })
          if (page.next !== undefined && page.next === after) throw unavailable('memory-search')
          items.push(...page.items)
          after = page.next
        } while (after !== undefined)
        return items
      }
      const [records, edgesRaw, rawSummaries, rawAliases] = await Promise.all([
        readFacts(),
        optionalMemoryRead(
          () => this.ctx.memory.listEdges(owner, {
            scopes,
            includeInvalidated: parsed.includeArchived,
            limit: Number.MAX_SAFE_INTEGER,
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
      this.assertAsker(asker)
      const facts = records.map(fact => serializeFact(fact, owner))
      const edges = edgesRaw.map(serializeEdge)
      const entities = this.namesOf(asker, rawSummaries, facts, edges)
      const aliases = rawAliases.map(serializeEntityAlias)
      // The file carries the day on this computer's calendar, not the UTC day.
      const now = new Date()
      const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-')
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
    if (engine === undefined) throw unavailable('memory-search')
    try {
      const snapshot = await engine.getEngineStatus()
      signal.throwIfAborted()
      const status = sanitizeEngineStatus(snapshot)
      return snapshot.embeddedPath === undefined ? status : { ...status, backups: await storedBackups(snapshot.embeddedPath) }
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Read progress without a database probe or token-usage query.
   * @param request - Empty object request.
   * @param signal - Cancellation for this call.
   * @returns Local retrieval runtime, downloads and background reindex status.
   * @throws RemoteError when unsigned, invalid, or progress is unavailable.
   */
  @Remote
  async getLocalModelStatus(
    request: MemoryExplorerEmptyRequest,
    signal: AbortSignal,
  ): Promise<MemoryExplorerEngineStatus['localModel']> {
    signal.throwIfAborted()
    this.authenticate()
    requireEmptyRequest(request)
    const engine = this.ctx.get('memoryEngine')
    if (engine?.getLocalModelStatus === undefined) throw unavailable('memory-search')
    try {
      const status = await engine.getLocalModelStatus()
      signal.throwIfAborted()
      return sanitizeLocalModel(status)
    } catch (error) {
      this.mapMemoryError(error, signal, 'memory-search')
    }
  }

  /**
   * Apply storage or model changes to the active engine. The response omits the PostgreSQL URL.
   * Explicit SSL and pool settings override URL parameters and require the URL in the same request.
   * @param request - validated settings patch.
   * @param signal - cancellation for this call.
   * @returns updated engine status snapshot.
   * @throws RemoteError when unsigned, invalid, or applying settings fails.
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
    if (engine === undefined) throw unavailable('publication')
    if (normalizedPostgresUrl === undefined && (parsed.sslMode !== undefined || parsed.maxPoolSize !== undefined)) {
      throw badRequest()
    }
    try {
      const updated = await engine.updateEngineSettings({
        ...(parsed.storageMode === undefined ? {} : { storageMode: parsed.storageMode }),
        ...(normalizedPostgresUrl === undefined ? {} : { postgresUrl: normalizedPostgresUrl }),
        ...(parsed.llmRoleOverrides === undefined ? {} : { llmRoleOverrides: parsed.llmRoleOverrides }),
        ...(parsed.modelCallsPerHour === undefined ? {} : { modelCallsPerHour: parsed.modelCallsPerHour }),
        ...(parsed.recallSize === undefined ? {} : { recallSize: parsed.recallSize }),
        ...(parsed.pipelineTuning === undefined ? {} : { pipelineTuning: parsed.pipelineTuning }),
      })
      signal.throwIfAborted()
      return sanitizeEngineStatus(updated)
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
        detail: cleanEngineDetail(result.detail),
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
   * @throws RemoteError when unsigned, invalid, or the engine cannot perform the requested operation.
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
    if (engine === undefined) throw unavailable('publication')
    try {
      let next: EngineStatusSnapshot | undefined
      const tier = parsed.tier === undefined ? undefined : { tier: parsed.tier }
      switch (parsed.action) {
        case 'download':
          next = await engine.downloadLocalModelPack?.({
            ...tier,
            ...(parsed.packId === undefined ? {} : { packId: parsed.packId }),
            ...(parsed.provisionRuntimeIfMissing === undefined
              ? {}
              : { provisionRuntimeIfMissing: parsed.provisionRuntimeIfMissing }),
            ...(parsed.mirror === undefined ? {} : { mirror: parsed.mirror }),
          })
          break
        case 'cancel':
          next = await engine.cancelLocalModelDownload?.()
          break
        case 'verify':
          next = await engine.verifyLocalModelPack?.(tier)
          break
        case 'remove-pack':
          next = await engine.removeLocalModelPack?.(tier)
          break
        case 'cancel-reindex':
          next = await engine.cancelLocalModelReindex?.()
          break
        case 'unload':
        case 'clear-cache':
          next = await engine.unloadLocalModelPack?.({ clearCache: parsed.action === 'clear-cache' })
          break
        default:
          return assertNever(parsed.action)
      }
      signal.throwIfAborted()
      if (next === undefined) throw unavailable('publication')
      return sanitizeEngineStatus(next)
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
    if (engine?.runDoctor === undefined) throw unavailable('memory-search')
    try {
      const report = await engine.runDoctor()
      signal.throwIfAborted()
      return sanitizeDoctorReport(report)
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
        detail: cleanEngineDetail(result.detail),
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
        detail: cleanEngineDetail(result.detail),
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
    const resident = this.memoryOwner(asker.spaceId)
    const scopes = await this.authorizedScopes(asker, resident, signal)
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
   * @returns refreshed summaries (Mental Models), `llmNotConfigured` when Orsus has no configured LLM, or `unusableAnswer`
   * when the model's answer did not have the requested format.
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
      // The request holds no text to refuse, so a failed validation is about the model's answer.
      if (error instanceof Error && 'code' in error && error.code === 'VALIDATION_FAILED') {
        signal.throwIfAborted()
        return { updatedModels: [], unusableAnswer: true }
      }
      const failure = refreshFailure(error)
      if (failure !== undefined) {
        signal.throwIfAborted()
        this.ctx.logger.warn('Memory summaries could not be refreshed.', error)
        return { updatedModels: [], failure }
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

  private assertWorkspaceWriter(asker: Asker, signal: AbortSignal): void {
    signal.throwIfAborted()
    this.assertAsker(asker)
    const space = this.ctx.spaceRegistry
    if (space.getSpace(asker.spaceId)?.lifecycle !== 'active'
      || !space.listMembers(asker.spaceId).some(member => member.principalId === asker.principalId
        && member.status === 'active' && member.role !== 'guest')) throw forbidden()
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

  private isPrimarySpace(spaceId: string, principalId?: string): boolean {
    const registry = this.ctx.spaceRegistry
    const spaces = typeof registry.visibleSpaces === 'function'
      ? registry.visibleSpaces(principalId ?? null)
      : registry.listSpaces().filter((space) => {
        if (principalId === undefined || typeof registry.listMembers !== 'function') return true
        return registry.listMembers(space.id).some(
          member => member.principalId === principalId && member.status === 'active',
        )
      })
    const active = spaces
      .filter(space => !space.deleted && !space.archived && space.lifecycle === 'active')
      .sort((a, b) =>
        Number(a.titleSource !== 'automatic') - Number(b.titleSource !== 'automatic')
        || (a.createdAt ?? '').localeCompare(b.createdAt ?? '')
        || a.id.localeCompare(b.id),
      )
    return active[0]?.id === spaceId
  }

  /**
   * The summaries sent with a first page, so that the page needs one request.
   * A failed read omits them; the page then asks for them alone and shows that failure.
   */
  private async summariesWithList(asker: Asker, owner: ResidentId, sessions: readonly string[]):
  Promise<readonly MemoryExplorerMentalModel[] | undefined> {
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined || typeof engine.listMentalModels !== 'function') return []
    const scopes = this.explorerScopes(asker, this.candidateOwners(asker, owner, sessions), 'all', sessions)
    try {
      return (await engine.listMentalModels(owner, { scopes })).map(sanitizeMentalModel)
    } catch (error) {
      this.ctx.logger.warn(`knowledge: summaries were not read with the memory list: ${String(error)}`)
      return undefined
    }
  }

  /**
   * List stored conversations once however many requests wait for them. The listing outlives a cancelled caller,
   * so it takes no caller signal.
   */
  private discoverSessionIds(cacheKey: string): Promise<readonly string[]> {
    const running = this.sessionListings.get(cacheKey)
    if (running !== undefined) return running
    const listing = (async (): Promise<readonly string[]> => {
      const candidates = new Set(this.liveSessionIds())
      let listed = true
      if (typeof this.ctx.sessionQuery.listSessions === 'function') {
        try {
          // A store that never answers must not hold every later request; the next one lists again.
          let timer: ReturnType<typeof setTimeout> | undefined
          const records = await Promise.race([
            this.ctx.sessionQuery.listSessions(),
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => { reject(new Error('timed out')) }, SESSION_LISTING_LIMIT_MS)
            }),
          ]).finally(() => { clearTimeout(timer) })
          for (const item of records) {
            if (typeof item.header.id === 'string' && item.header.id.length > 0) candidates.add(item.header.id)
          }
        } catch (error) {
          listed = false
          this.ctx.logger.warn(`knowledge: session listing failed during explorer discovery: ${String(error)}`)
        }
      }
      const ids = [...candidates]
      // A partial list is not kept as the answer, so the next request lists again.
      if (listed) this.localSessionCache.set(cacheKey, { expiresAt: Date.now() + UNBOUND_SESSION_CACHE_TTL_MS, ids })
      return ids
    })().finally(() => { this.sessionListings.delete(cacheKey) })
    this.sessionListings.set(cacheKey, listing)
    return listing
  }

  private liveSessionIds(): readonly string[] {
    const liveSessions = readLiveSessionsService(this.ctx)
    if (typeof liveSessions?.list !== 'function') return []
    try {
      return liveSessions.list().flatMap(session => typeof session.id === 'string' && session.id.length > 0 ? [session.id] : [])
    } catch (error: unknown) {
      this.ctx.logger.warn(`knowledge: live session registry lookup failed: ${String(error)}`)
      return []
    }
  }

  private async unboundLocalSessionIds(asker: Asker, signal: AbortSignal): Promise<readonly string[]> {
    if (!this.isPrimarySpace(asker.spaceId, asker.principalId)) return []
    const cacheKey = `${asker.spaceId}:${asker.principalId}`
    const cached = this.localSessionCache.get(cacheKey)
    if (cached !== undefined) {
      if (cached.expiresAt > Date.now()) return this.unboundExplorerSessions(asker, cached.ids)
      // An old listing answers at once while a new one is made; open conversations are always current.
      void this.discoverSessionIds(cacheKey)
      return this.unboundExplorerSessions(asker, [...new Set([...cached.ids, ...this.liveSessionIds()])])
    }
    const ids = await this.discoverSessionIds(cacheKey)
    signal.throwIfAborted()
    return this.unboundExplorerSessions(asker, ids)
  }

  /**
   * Whether the caller may read records that name no person: conversations outside every Space binding and the
   * `global:default` personal scope. They come from the Host's own user, who is the Space owner.
   */
  private readsHostRecords(asker: Asker): boolean {
    return this.ctx.spaceRegistry.listMembers(asker.spaceId)
      .some(member => member.principalId === asker.principalId && member.role === 'owner')
  }

  private unboundExplorerSessions(asker: Asker, ids: readonly string[]): readonly string[] {
    if (!this.isPrimarySpace(asker.spaceId, asker.principalId) || !this.readsHostRecords(asker)) return []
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

  /** Names a member already sees in the Space roster, for labelling memory scopes. */
  private scopeNames(asker: Asker): Record<string, string> {
    const names: Record<string, string> = {}
    // Only projects the asker may read are named; the page labels any other project without its id.
    for (const project of this.ctx.spaceRegistry.listProjects(asker.spaceId, asker.principalId)) {
      names[`project:${project.projectId}`] = project.title
    }
    const space = this.ctx.spaceRegistry.getSpace(asker.spaceId)
    if (space !== undefined) {
      names[`space:${asker.spaceId}`] = space.title
      // Work outside any project is remembered under the Space's own id, or `default` without one.
      names[`project:${asker.spaceId}`] = space.title
      names['project:default'] = space.title
    }
    for (const resident of this.ctx.residents.list()) {
      if (resident.state !== 'active' || resident.charter.personaPage.spaceId !== asker.spaceId) continue
      // A resident provisioned without a written persona page is listed under its record name.
      names[`agent:${resident.id}`] = this.ctx.spaceRegistry.getPage(resident.charter.personaPage.pageId)?.title ?? resident.name
    }
    return names
  }

  private namesOf(
    asker: Asker, stored: readonly MemoryEntitySummary[], facts: readonly MemoryExplorerFact[], edges: readonly MemoryExplorerEdge[],
  ): readonly MemoryExplorerEntitySummary[] {
    return mergeEntitySummaries(asker.spaceId, stored, facts, edges, names => knownNameTypes(this.ctx, asker, names))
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
    if (this.readsHostRecords(asker)) {
      add(ResidentId(`global:local-owner-${asker.spaceId}`))
    }
    add(ResidentId(`space:${asker.spaceId}`))
    add(ResidentId(`project:${asker.spaceId}`))
    if (this.isPrimarySpace(asker.spaceId, asker.principalId)) {
      if (this.readsHostRecords(asker)) add(ResidentId('global:default'))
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
    const residentIds = new Set<string>(this.ctx.residents.list().map(item => item.id))
    const previousAgentScopes = [...boundSessions, ...unboundSessions].filter(id => !residentIds.has(id))
    const canonical = resolveCanonicalMemoryScopes({
      principalId: asker.principalId,
      spaceId: asker.spaceId,
      projectId: asker.spaceId,
      extraSessionIds: [...boundSessions, ...unboundSessions, `space:${asker.spaceId}`],
      extraResidentIds: [...owners, ...previousAgentScopes],
      includeDefaultWorkspaceFallback: this.isPrimarySpace(asker.spaceId, asker.principalId),
      ...(effectiveLayers === undefined ? {} : { layers: effectiveLayers }),
    })
    if (this.readsHostRecords(asker)) {
      const includeGlobalLayer = effectiveLayers === undefined || effectiveLayers.includes('global')
      if (!includeGlobalLayer) return canonical.readScopes
      const legacyGlobalScope: MemoryScope = { layer: 'global', id: `local-owner-${asker.spaceId}` }
      const hasLegacy = canonical.readScopes.some(scope => scope.layer === 'global' && scope.id === legacyGlobalScope.id)
      return hasLegacy ? canonical.readScopes : [...canonical.readScopes, legacyGlobalScope]
    }
    return canonical.readScopes.filter(scope => scope.layer !== 'global' || scope.id !== 'default')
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
    return SessionId(`explorer:${asker.spaceId}:${randomUUID()}`)
  }

  private async authorizedScopes(asker: Asker, owner: ResidentId, signal: AbortSignal): Promise<readonly MemoryScope[]> {
    const sessions = await this.unboundLocalSessionIds(asker, signal)
    signal.throwIfAborted()
    this.assertAsker(asker)
    return this.explorerScopes(asker, this.candidateOwners(asker, owner, sessions), 'all', sessions)
  }

  private async factScope(asker: Asker, owner: ResidentId, factId: string, signal: AbortSignal): Promise<MemoryScope> {
    return (await this.factVersion(asker, owner, factId, signal)).scope
  }

  private async factVersion(
    asker: Asker, owner: ResidentId, factId: string, signal: AbortSignal,
  ): Promise<EngineBitemporalFactVersion> {
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined) throw unavailable('memory-search')
    const scopes = await this.authorizedScopes(asker, owner, signal)
    const history = await engine.getBitemporalHistory(owner, factId, { scopes })
    const target = history.versions.find(version => version.factId === factId)
    if (target === undefined || !scopes.some(s => s.layer === target.scope.layer && s.id === target.scope.id)) throw notFound()
    signal.throwIfAborted()
    this.assertAsker(asker)
    return target
  }

  private async procedure(asker: Asker, owner: ResidentId, id: string, signal: AbortSignal): Promise<EngineProceduralSkillItem> {
    const engine = this.ctx.get('memoryEngine')
    if (engine === undefined) throw unavailable('memory-search')
    const scopes = await this.authorizedScopes(asker, owner, signal)
    const matches = (await engine.listProceduralSkills(owner, scopes)).filter(item =>
      item.procedureId === id && scopes.some(s => s.layer === item.scope.layer && s.id === item.scope.id))
    signal.throwIfAborted()
    this.assertAsker(asker)
    const target = matches[0]
    if (target === undefined || matches.length !== 1) throw notFound()
    return target
  }

  private async forAuthorizedOwner<T>(
    asker: Asker,
    primary: ResidentId,
    signal: AbortSignal,
    action: (owner: ResidentId, scopes?: readonly MemoryScope[]) => Promise<T>,
  ): Promise<T> {
    const unboundSessions = await this.unboundLocalSessionIds(asker, signal)
    const owners = this.candidateOwners(asker, primary, unboundSessions)
    this.assertAsker(asker)
    signal.throwIfAborted()
    if (this.ctx.get('memoryEngine') !== undefined) {
      return action(primary, this.explorerScopes(asker, owners, 'all', unboundSessions))
    }
    let lastNotFound: unknown
    for (const candidate of owners) {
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
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'NOT_FOUND') throw notFound()
      if (error.code === 'VALIDATION_FAILED') throw badRequest()
    }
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

function parseListRequest(value: unknown): Omit<MemoryExplorerListRequest, 'layer' | 'asOf' | 'recordedBy' | 'includeArchived' | 'limit'> & {
  readonly layer: MemoryExplorerLayerFilter
  readonly asOf?: Date | undefined
  readonly recordedBy?: Date | undefined
  readonly includeArchived: boolean
  readonly limit: number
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
  const summary = value.summary === undefined ? undefined : optionalString(value.summary, 2000) ?? ''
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
  let parsed: URL
  try {
    parsed = new URL(connectionString)
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    throw badRequest()
  }
  if (sslMode !== undefined) parsed.searchParams.set('sslmode', sslMode)
  if (maxPoolSize !== undefined) parsed.searchParams.set('pool_max', String(maxPoolSize))
  return parsed.toString()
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
    .replace(/\b(postgres(?:ql)?:\/\/)[^/\s?#]*@/giu, '$1***:***@')
    .replace(/\bpassword\s*=\s*([^\s;]+)/giu, 'password=***')
}

function cleanEngineDetail(detail: string): string {
  return formatCleanMemoryText(redactPostgresCredentials(detail))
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

function parseOptionalIntRange(value: unknown, min: number, max?: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || (max !== undefined && value > max)) {
    throw badRequest()
  }
  return value
}

function parseOptionalTuningString(value: unknown, maxLen: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > maxLen) throw badRequest()
  return value.trim()
}

function parsePipelineTuning(value: unknown): EnginePipelineTuning | undefined {
  if (value === undefined) return undefined
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set([
    'idleFlushMs', 'consolidateTriggerTokens', 'maxContextTokens', 'rerankCandidates',
    'maxGapRounds', 'llmDeadlineMs', 'rerankDeadlineMs', 'pgMaxConnections',
    'localModelMirror', 'localModelDir',
  ]))
  const idleFlushMs = parseOptionalIntRange(value.idleFlushMs, 0)
  const consolidateTriggerTokens = parseOptionalIntRange(value.consolidateTriggerTokens, 1)
  const maxContextTokens = parseOptionalIntRange(value.maxContextTokens, 128)
  const rerankCandidates = parseOptionalIntRange(value.rerankCandidates, 1)
  const maxGapRounds = parseOptionalIntRange(value.maxGapRounds, 0)
  const llmDeadlineMs = parseOptionalIntRange(value.llmDeadlineMs, 100)
  const rerankDeadlineMs = parseOptionalIntRange(value.rerankDeadlineMs, 100)
  const pgMaxConnections = parseOptionalIntRange(value.pgMaxConnections, 1, 128)
  const localModelMirror = parseOptionalTuningString(value.localModelMirror, 512)
  const localModelDir = parseOptionalTuningString(value.localModelDir, 512)
  return {
    ...(idleFlushMs === undefined ? {} : { idleFlushMs }),
    ...(consolidateTriggerTokens === undefined ? {} : { consolidateTriggerTokens }),
    ...(maxContextTokens === undefined ? {} : { maxContextTokens }),
    ...(rerankCandidates === undefined ? {} : { rerankCandidates }),
    ...(maxGapRounds === undefined ? {} : { maxGapRounds }),
    ...(llmDeadlineMs === undefined ? {} : { llmDeadlineMs }),
    ...(rerankDeadlineMs === undefined ? {} : { rerankDeadlineMs }),
    ...(pgMaxConnections === undefined ? {} : { pgMaxConnections }),
    ...(localModelMirror === undefined ? {} : { localModelMirror }),
    ...(localModelDir === undefined ? {} : { localModelDir }),
  }
}

function isValidRecallSizeWireValue(value: unknown): value is 'auto' | 'small' | 'medium' | 'large' | number {
  if (value === 'auto' || value === 'small' || value === 'medium' || value === 'large') return true
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 64 && value <= 128_000
}

function parseUpdateEngineSettingsRequest(value: unknown): MemoryExplorerUpdateEngineSettingsRequest {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set([
    'storageMode', 'postgresUrl', 'sslMode', 'maxPoolSize', 'llmRoleOverrides',
    'modelCallsPerHour', 'recallSize', 'pipelineTuning',
  ]))
  const { modelCallsPerHour, recallSize } = value
  if (modelCallsPerHour !== undefined
    && (typeof modelCallsPerHour !== 'number' || !Number.isSafeInteger(modelCallsPerHour) || modelCallsPerHour < 0)) throw badRequest()
  if (recallSize !== undefined && !isValidRecallSizeWireValue(recallSize)) throw badRequest()
  const pipelineTuning = parsePipelineTuning(value.pipelineTuning)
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
    ...(modelCallsPerHour === undefined ? {} : { modelCallsPerHour }),
    ...(recallSize === undefined ? {} : { recallSize }),
    ...(pipelineTuning === undefined ? {} : { pipelineTuning }),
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

function assertNever(action: never): never {
  throw new Error(`Unhandled local model action ${String(action)}`)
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
  'retry_rejected_pieces',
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

const PROVIDER_FAILURES: Readonly<Record<string, MemoryExplorerRefreshFailure>> = {
  AUTH: 'credential', INVALID_CREDENTIAL: 'credential', MISSING_CREDENTIAL: 'credential',
  QUOTA: 'quota', ACCOUNT_QUOTA: 'quota', RATE_LIMIT: 'provider_busy', SERVER: 'provider_busy',
  TRANSPORT: 'network', STREAM_CLOSED: 'network', TIMEOUT: 'timeout', HTTP_408: 'timeout',
  UNKNOWN_MODEL: 'model_unknown', HTTP_404: 'model_unknown',
}

/** The cause to show for a failed summary refresh; undefined for failures that are not about the model or a write. */
function refreshFailure(error: unknown): MemoryExplorerRefreshFailure | undefined {
  if (!plain(error) && !(error instanceof Error)) return undefined
  const code = 'code' in error ? error.code : undefined
  const details = 'details' in error && plain(error.details) ? error.details : {}
  if (details.reason === 'memory_hourly_limit') return 'hourly_limit'
  if (code === 'DEADLINE_EXCEEDED') return 'timeout'
  if (code === 'VERSION_CONFLICT' || code === 'SLOT_CONFLICT') return 'busy'
  if (code !== 'DEPENDENCY_UNAVAILABLE') return undefined
  const provider = details.provider_code
  return typeof provider === 'string' ? PROVIDER_FAILURES[provider] ?? 'model_failed' : 'model_failed'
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
    sourceFactIds: [...item.sourceFactIds],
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
  readonly action: MemoryExplorerResolveGovernanceRequest['action']
  readonly statement?: string | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['itemId', 'action', 'statement']))
  const action = value.action
  if (action !== 'approve' && action !== 'keep-existing' && action !== 'keep-both' && action !== 'reject') throw badRequest()
  const itemId = requiredString(value.itemId, 240)
  if (action === 'keep-both' && !itemId.startsWith('conflict:')) throw badRequest()
  const statement = optionalString(value.statement, 4000)
  if (statement !== undefined && (action !== 'approve' || !itemId.startsWith('conflict:'))) throw badRequest()
  return { itemId, action, ...(statement === undefined ? {} : { statement }) }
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
  readonly scopeId?: string | undefined
  readonly entities?: readonly string[] | undefined
  readonly tokenBudget?: number | undefined
  readonly limit: number
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['query', 'layer', 'scopeId', 'entities', 'tokenBudget', 'limit']))
  const query = requiredString(value.query, 500)
  let layer: MemoryExplorerLayerFilter = 'all'
  if (value.layer !== undefined) {
    if (value.layer === 'all' || isLayer(value.layer)) layer = value.layer
    else throw badRequest()
  }
  const scopeId = value.scopeId === undefined ? undefined : requiredString(value.scopeId, 500)
  if (scopeId !== undefined && layer === 'all') throw badRequest()
  const entities = value.entities === undefined ? undefined : parseEntities(value.entities)
  let tokenBudget: number | undefined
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
    ...(scopeId === undefined ? {} : { scopeId }),
    ...(entities === undefined ? {} : { entities }),
    ...(tokenBudget === undefined ? {} : { tokenBudget }),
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
    trust: version.trust ?? trust,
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

/** One row per forgotten fact, from the earliest deletion naming it: a restore replays deletions and records them again. */
function forgottenFacts(records: readonly EngineDeletionRecord[]): NonNullable<MemoryExplorerSnapshot['deletionReceipts']> {
  const found = new Map<string, NonNullable<MemoryExplorerSnapshot['deletionReceipts']>[number]>()
  for (const record of [...records].sort((left, right) => left.completedAt.localeCompare(right.completedAt))) {
    const { factIds, completedAt, ...receipt } = record
    for (const factId of factIds) {
      if (!found.has(factId)) found.set(factId, { factId, at: completedAt, receipt: { ...receipt, purgedProjections: [] } })
    }
  }
  return [...found.values()]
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

function sanitizeLocalModel(model: EngineStatusSnapshot['localModel']): MemoryExplorerEngineStatus['localModel'] {
  const { reindex } = model
  return {
    ...model,
    ...(reindex === undefined || reindex.error === null
      ? {}
      : { reindex: { ...reindex, error: cleanEngineDetail(reindex.error) } }),
    ...(model.unsupportedReason === undefined
      ? {}
      : { unsupportedReason: formatCleanMemoryText(model.unsupportedReason) }),
    ...(model.tiers === undefined
      ? {}
      : {
        tiers: model.tiers.map(item => ({
          ...item,
          ...(item.ineligibleReason === undefined
            ? {}
            : { ineligibleReason: formatCleanMemoryText(item.ineligibleReason) }),
        })),
      }),
    ...(model.errorMessage === undefined
      ? {}
      : { errorMessage: cleanEngineDetail(model.errorMessage) }),
  }
}

function sanitizeEngineStatus(snapshot: EngineStatusSnapshot): MemoryExplorerEngineStatus {
  return {
    storageMode: snapshot.storageMode,
    ...(snapshot.engine_id === undefined ? {} : { engine_id: snapshot.engine_id }),
    ...(snapshot.pipeline_version === undefined ? {} : { pipeline_version: snapshot.pipeline_version }),
    ...(snapshot.schema_version === undefined ? {} : { schema_version: snapshot.schema_version }),
    ...(snapshot.storageSchemaVersion === undefined ? {} : { storageSchemaVersion: snapshot.storageSchemaVersion }),
    ...(snapshot.embedding_space_id === undefined ? {} : { embedding_space_id: snapshot.embedding_space_id }),
    ...(snapshot.raw_events_retained === undefined ? {} : { raw_events_retained: snapshot.raw_events_retained }),
    ...(snapshot.pending_derivation_jobs === undefined ? {} : { pending_derivation_jobs: snapshot.pending_derivation_jobs }),
    ...(snapshot.lastSuccessAt === undefined ? {} : { lastSuccessAt: snapshot.lastSuccessAt }),
    ...(snapshot.model_status === undefined ? {} : { model_status: snapshot.model_status }),
    ...(snapshot.embeddedPath === undefined ? {} : { embeddedPath: snapshot.embeddedPath }),
    postgresConfigured: snapshot.postgresConfigured,
    ...(snapshot.storageChoiceKept === undefined ? {} : { storageChoiceKept: snapshot.storageChoiceKept }),
    ...(snapshot.postgresSslMode === undefined ? {} : { postgresSslMode: snapshot.postgresSslMode }),
    ...(snapshot.postgresMaxPoolSize === undefined ? {} : { postgresMaxPoolSize: snapshot.postgresMaxPoolSize }),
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
    ...(snapshot.modelUse === undefined ? {} : { modelUse: { ...snapshot.modelUse, byTask: { ...snapshot.modelUse.byTask } } }),
    ...(snapshot.recallSize === undefined ? {} : { recallSize: snapshot.recallSize }),
    ...(snapshot.pipelineTuning === undefined ? {} : { pipelineTuning: { ...snapshot.pipelineTuning } }),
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
    localModel: sanitizeLocalModel(snapshot.localModel),
    doctor: sanitizeDoctorReport(snapshot.doctor),
  }
}

function sanitizeDoctorReport(report: EngineStatusSnapshot['doctor']): MemoryExplorerDoctorReport {
  return {
    status: report.status,
    checkedAt: report.checkedAt,
    ...(report.raw_events_retained === undefined ? {} : { raw_events_retained: report.raw_events_retained }),
    ...(report.pending_derivation_jobs === undefined ? {} : { pending_derivation_jobs: report.pending_derivation_jobs }),
    database: { ...report.database, detail: cleanEngineDetail(report.database.detail) },
    models: { ...report.models, detail: cleanEngineDetail(report.models.detail) },
    indexes: { ...report.indexes, detail: cleanEngineDetail(report.indexes.detail) },
    ...(report.retainFlush === undefined
      ? {}
      : { retainFlush: { ...report.retainFlush, detail: cleanEngineDetail(report.retainFlush.detail) } }),
    ...(report.remediationAction === undefined ? {} : { remediationAction: report.remediationAction }),
    ...(report.rejectedPieces === undefined ? {} : { rejectedPieces: report.rejectedPieces }),
    ...(report.modelLimitResumesInMs === undefined ? {} : { modelLimitResumesInMs: report.modelLimitResumesInMs }),
  }
}

function serializeFact(fact: MemoryFact, fallbackOwner: ResidentId): MemoryExplorerFact {
  const scope = fact.scope ?? defaultScopeForResident(fallbackOwner)
  const { embedded, statement, entities, entity, metadata: cleaned } = cleanFactFields(fact)
  const metadata = cleaned === undefined ? undefined : { ...cleaned }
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
    ...(fact.firstRecordedFrom === undefined ? {} : { firstRecordedFrom: fact.firstRecordedFrom.toISOString() }),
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

function serializeConsolidationRun(row: ConsolidationRunRecord): MemoryExplorerConsolidationRun {
  return {
    id: row.id,
    scopeKey: row.scopeKey,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt.toISOString(),
    promotedCount: row.promotedCount,
    mergedCount: row.mergedCount,
    invalidatedCount: row.invalidatedCount,
    contradictions: row.contradictions.map(serializeContradiction),
    summary: row.summary,
  }
}

/** Name a fact's source: the readable Session title, else the label of the reference its statement carried. */
function withSourceTitle<T extends { readonly sourceSessionId: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }>(
  fact: T, titles: ReadonlyMap<string, string>,
): T & { readonly sourceTitle: string | undefined } {
  const label = typeof fact.metadata?.['refLabel'] === 'string' ? fact.metadata['refLabel'].trim() : ''
  return { ...fact, sourceTitle: titles.get(fact.sourceSessionId) ?? (label.length > 0 ? label : undefined) }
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

function readStr(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const v = obj[key]
    if (typeof v === 'string' && v.trim().length > 0) return v.trim()
  }
  return undefined
}
function readScale(obj: Record<string, unknown>): string | number | undefined {
  const v = obj.displayScale ?? obj.display_scale ?? obj.scale
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  if (typeof v === 'string' && v.trim().length > 0) return v.trim()
  return undefined
}

function environmentFields(source: Record<string, unknown>, raw: string): MemoryExplorerEnvironmentFingerprint {
  const os = readStr(source, ['os', 'platform'])
  const arch = readStr(source, ['arch', 'cpuArch'])
  const appBundleId = readStr(source, ['appBundleId', 'app_bundle_id', 'bundleId'])
  const appName = readStr(source, ['appName', 'app_name', 'app'])
  const appVersion = readStr(source, ['appVersion', 'app_version', 'version'])
  const displayScale = readScale(source)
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

function parseEnvironmentFingerprint(rawInput: string): MemoryExplorerEnvironmentFingerprint | undefined {
  const raw = rawInput.trim()
  if (raw.length === 0) return undefined
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (plain(parsed)) {
        return environmentFields(parsed, raw)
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
  return environmentFields(kv, raw)
}

function skillContractText(skill: EngineProceduralSkillItem) {
  return {
    goalType: formatCleanMemoryText(skill.goalType),
    preconditions: skill.preconditions.map(item => formatCleanMemoryText(item)),
    steps: skill.steps.map(item => formatCleanMemoryText(item)),
    postconditions: skill.postconditions.map(item => formatCleanMemoryText(item)),
    failureSignals: skill.failureSignals.map(item => formatCleanMemoryText(item)),
    recovery: skill.recovery.map(item => formatCleanMemoryText(item)),
  }
}

function skillEvidence(skill: EngineProceduralSkillItem) {
  return {
    validationStatus: skill.validationStatus,
    ...(skill.validatedByPrincipalId === null || skill.validatedByPrincipalId.length === 0
      ? {}
      : { validatedByPrincipalId: skill.validatedByPrincipalId }),
    supportRunsCount: skill.supportRunsCount,
    counterexamplesCount: skill.counterexamplesCount,
  }
}

function serializeProceduralSkill(skill: EngineProceduralSkillItem): MemoryExplorerProceduralSkill {
  const citations = serializeSourceCitations(skill.sourceCitations)
  const parsedEnv = parseEnvironmentFingerprint(skill.environmentFingerprint)
  return {
    procedureId: skill.procedureId,
    ...(skill.backedByCuaFact === true ? { backedByCuaFact: true } : {}),
    scopeLayer: skill.scope.layer,
    scopeId: skill.scope.id,
    ...skillContractText(skill),
    ...(parsedEnv === undefined ? {} : { environmentFingerprint: parsedEnv.raw, parsedEnvironment: parsedEnv }),
    ...skillEvidence(skill),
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
      existingRecordedAt: conflict.existingRecordedAt,
      existingCitations: serializeSourceCitations(conflict.existingCitations),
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
        ...skillContractText(skill),
        ...skillEvidence(skill),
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
  spaceId: string,
  stored: readonly MemoryEntitySummary[],
  facts: readonly MemoryExplorerFact[],
  edges: readonly MemoryExplorerEdge[],
  knownKinds: (names: ReadonlySet<string>) => ReadonlyMap<string, string>,
): readonly MemoryExplorerEntitySummary[] {
  const byKey = new Map<string, MemoryExplorerEntitySummary>()
  const profiles = [...stored].sort((a, b) =>
    Number(b.scopeId === spaceId) - Number(a.scopeId === spaceId) || b.updatedAt.localeCompare(a.updatedAt))
  for (const item of profiles) {
    const key = item.entityName.trim().toLowerCase()
    if (key.length === 0 || byKey.has(key)) continue
    byKey.set(key, {
      entityName: item.entityName,
      entityType: item.entityType,
      summary: item.summary,
      mentionCount: item.mentionCount,
      updatedAt: item.updatedAt,
    })
  }
  const fallbackFacts = new Map<string, { name: string; statements: string[]; count: number; latest: string }>()
  const touch = (rawName: string, note: string, stamp: string): void => {
    const name = rawName.trim()
    const key = name.toLowerCase()
    if (key.length < 2) return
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
  const savedKeys = new Set(byKey.keys())
  // A stored profile keeps the type it was given; every other name takes the type of what the workspace knows by that name.
  const kinds = knownKinds(new Set([...fallbackFacts.keys()].filter(key => !savedKeys.has(key))))
  for (const [key, entry] of fallbackFacts) {
    const profile = byKey.get(key)
    if (profile !== undefined) {
      byKey.set(key, { ...profile, mentionCount: Math.max(profile.mentionCount, entry.count) })
      continue
    }
    byKey.set(key, {
      entityName: entry.name,
      entityType: kinds.get(key) ?? 'concept',
      summary: entry.statements.join(' · ').slice(0, 320),
      mentionCount: entry.count,
      updatedAt: entry.latest,
    })
  }
  return [...byKey.values()]
    .sort((left, right) => Number(savedKeys.has(right.entityName.trim().toLowerCase()))
      - Number(savedKeys.has(left.entityName.trim().toLowerCase()))
      || right.mentionCount - left.mentionCount || right.updatedAt.localeCompare(left.updatedAt))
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
