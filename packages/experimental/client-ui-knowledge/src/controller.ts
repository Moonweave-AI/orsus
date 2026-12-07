/** Knowledge questions for one verified Space member. Retrieval stays off the model-visible surface. */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import {
  FactId,
  MemoryError,
  ResidentId,
  conflictingGroups,
  defaultScopeForResident,
  describeConflict,
  type ConsolidationOptions,
  type MemoryEdge,
  type MemoryEpisodeItem,
  type MemoryFact,
  type MemoryItem,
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
  MemoryExplorerConsolidateRequest,
  MemoryExplorerConsolidateResult,
  MemoryExplorerConsolidationRun,
  MemoryExplorerContradiction,
  MemoryExplorerCreateRequest,
  MemoryExplorerEdge,
  MemoryExplorerEpisode,
  MemoryExplorerFact,
  MemoryExplorerFactRequest,
  MemoryExplorerForgetRequest,
  MemoryExplorerKind,
  MemoryExplorerLayer,
  MemoryExplorerLayerFilter,
  MemoryExplorerListRequest,
  MemoryExplorerMutationResult,
  MemoryExplorerPinRequest,
  MemoryExplorerProcedure,
  MemoryExplorerResolveConflictRequest,
  MemoryExplorerSnapshot,
  MemoryExplorerUpdateRequest,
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

/** Remote `knowledgePage` controller. */
export class KnowledgeController extends TypertRemoteService {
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
    const owners = this.candidateOwners(asker, owner)
    const scopes = this.explorerScopes(asker, owners, parsed.layer)
    const layers = parsed.layer === 'all' ? undefined : [parsed.layer]
    try {
      const factPage = await this.ctx.memory.listFacts({
        resident: owner,
        scopes,
        ...(layers === undefined ? {} : { layers }),
        ...(parsed.search === undefined ? {} : { search: parsed.search }),
        includeArchived: parsed.includeArchived,
        limit: parsed.limit,
      })
      signal.throwIfAborted()

      const episodesRaw = await optionalMemoryRead(
        () => this.ctx.memory.listEpisodes(owner, {
          scopes,
          ...(layers === undefined ? {} : { layers }),
          limit: parsed.limit,
        }),
        [],
      )
      signal.throwIfAborted()

      const proceduresById = new Map<string, MemoryProcedure>()
      for (const candidate of owners) {
        const rows = await optionalMemoryRead(
          () => this.ctx.memory.listProcedures(candidate, { limit: parsed.limit }),
          [],
        )
        for (const row of rows) proceduresById.set(row.id, row)
      }
      signal.throwIfAborted()

      const edgesRaw = await optionalMemoryRead(
        () => this.ctx.memory.listEdges(owner, {
          scopes,
          ...(layers === undefined ? {} : { layers }),
          includeInvalidated: true,
          limit: parsed.limit * 2,
        }),
        [],
      )
      signal.throwIfAborted()

      const runsById = new Map<string, MemoryExplorerConsolidationRun>()
      for (const candidate of owners) {
        const rows = await optionalMemoryRead(
          () => this.ctx.memory.listConsolidationRuns(candidate, parsed.limit),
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
      signal.throwIfAborted()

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

      return {
        spaceId: asker.spaceId,
        facts,
        episodes,
        procedures,
        edges,
        contradictions,
        consolidationRuns,
      }
    } catch (error) {
      throw this.mapMemoryError(error, signal, 'memory-search')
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

      const factId = await this.ctx.memory.remember({
        resident: owner,
        scope,
        kind: parsed.kind,
        statement: parsed.statement,
        entities: parsed.entities,
        ...(parsed.entity === undefined ? {} : { entity: parsed.entity }),
        ...(parsed.predicate === undefined ? {} : { predicate: parsed.predicate }),
        ...(relations === undefined ? {} : { relations }),
        validFrom: now,
        source: { session: sourceSession, seq: 0 },
        trust: 'verified',
      })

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

      return { ok: true, factId }
    } catch (error) {
      throw this.mapMemoryError(error, signal, 'publication')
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
      const nextId = await this.forAuthorizedOwner(asker, owner, candidate =>
        this.ctx.memory.updateFact(candidate, FactId(parsed.factId), {
          statement: parsed.statement,
          ...(parsed.entities === undefined ? {} : { entities: parsed.entities }),
          ...(scope === undefined ? {} : { scope }),
          ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
          at: new Date(),
        }))
      return { ok: true, factId: nextId }
    } catch (error) {
      throw this.mapMemoryError(error, signal, 'publication')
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
      const verifiedId = await this.forAuthorizedOwner(asker, owner, candidate =>
        this.ctx.memory.confirmFact(candidate, FactId(factId), new Date()))
      return { ok: true, factId: verifiedId }
    } catch (error) {
      throw this.mapMemoryError(error, signal, 'publication')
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
      await this.forAuthorizedOwner(asker, owner, candidate =>
        this.ctx.memory.setFactPinned(candidate, FactId(parsed.factId), parsed.pinned))
      return { ok: true, factId: parsed.factId }
    } catch (error) {
      throw this.mapMemoryError(error, signal, 'publication')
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
    try {
      await this.forAuthorizedOwner(asker, owner, candidate =>
        this.ctx.memory.correctFact(
          candidate,
          FactId(parsed.factId),
          new Date(),
          reason,
          { kind: 'human', principal: asker.principalId },
        ))
      return { ok: true, factId: parsed.factId }
    } catch (error) {
      throw this.mapMemoryError(error, signal, 'publication')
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
      const restoredId = await this.forAuthorizedOwner(asker, owner, candidate =>
        this.ctx.memory.restoreFact(candidate, FactId(factId), new Date()))
      return { ok: true, factId: restoredId }
    } catch (error) {
      throw this.mapMemoryError(error, signal, 'publication')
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
      await this.forAuthorizedOwner(asker, owner, candidate =>
        this.ctx.memory.resolveContradiction(
          candidate,
          FactId(parsed.winnerFactId),
          parsed.loserFactIds.map(FactId),
          new Date(),
          { kind: 'human', principal: asker.principalId },
        ))
      return { ok: true, factId: parsed.winnerFactId }
    } catch (error) {
      throw this.mapMemoryError(error, signal, 'publication')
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
      throw this.mapMemoryError(error, signal, 'publication')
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

  private candidateOwners(asker: Asker, primary: ResidentId): readonly ResidentId[] {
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
    add(ResidentId(`space:${asker.spaceId}`))
    return owners
  }

  private explorerScopes(
    asker: Asker,
    owners: readonly ResidentId[],
    layer: MemoryExplorerLayerFilter,
  ): readonly MemoryScope[] {
    const scopes: MemoryScope[] = []
    const seen = new Set<string>()
    const push = (scope: MemoryScope): void => {
      if (layer !== 'all' && scope.layer !== layer) return
      const key = `${scope.layer}:${scope.id}`
      if (seen.has(key)) return
      seen.add(key)
      scopes.push(scope)
    }
    for (const sessionId of allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)) {
      push({ layer: 'session', id: sessionId })
    }
    push({ layer: 'session', id: `space:${asker.spaceId}` })
    for (const candidate of owners) push({ layer: 'agent', id: candidate })
    push({ layer: 'project', id: asker.spaceId })
    push({ layer: 'space', id: asker.spaceId })
    push({ layer: 'global', id: 'default' })
    push({ layer: 'global', id: asker.principalId })
    return scopes
  }

  private writeScopeForLayer(asker: Asker, owner: ResidentId, layer: MemoryExplorerLayer): MemoryScope {
    switch (layer) {
      case 'global':
        return { layer: 'global', id: 'default' }
      case 'space':
        return { layer: 'space', id: asker.spaceId }
      case 'project':
        return { layer: 'project', id: asker.spaceId }
      case 'agent':
        return { layer: 'agent', id: owner }
      case 'session': {
        const firstSession = [...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)][0]
        return { layer: 'session', id: firstSession ?? `space:${asker.spaceId}` }
      }
    }
  }

  private explorerSourceSession(asker: Asker): SessionId {
    const firstSession = [...allowedSessions(this.ctx.spaceRegistry, asker.principalId, asker.spaceId)][0]
    return SessionId(firstSession ?? `explorer:${asker.spaceId}`)
  }

  private async forAuthorizedOwner<T>(
    asker: Asker,
    primary: ResidentId,
    action: (owner: ResidentId) => Promise<T>,
  ): Promise<T> {
    let lastNotFound: unknown
    for (const candidate of this.candidateOwners(asker, primary)) {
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
    throw lastNotFound ?? notFound()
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
  return { kind: 'fact', factId: item.id, sourceSessionId: session, excerpt: item.statement.slice(0, excerptChars) }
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

function unavailable(stage: RemoteErrorDetailsMap['knowledge/unavailable']['stage'] = 'publication'): RemoteError<'knowledge/unavailable'> {
  return new RemoteError('knowledge/unavailable', 'Knowledge answers are unavailable.', { stage })
}

function forbidden(): RemoteError<'knowledge/forbidden'> {
  return new RemoteError('knowledge/forbidden', 'The page cannot be created.', {})
}

function notFound(): RemoteError<'knowledge/not-found'> {
  return new RemoteError('knowledge/not-found', 'The question thread is unavailable.', {})
}

const MEMORY_LAYERS = new Set<MemoryExplorerLayer>(['session', 'agent', 'project', 'space', 'global'])
const MEMORY_KINDS = new Set<MemoryExplorerKind>(['fact', 'episode', 'procedure', 'preference'])

function isLayer(value: unknown): value is MemoryExplorerLayer {
  return typeof value === 'string' && MEMORY_LAYERS.has(value as MemoryExplorerLayer)
}

function isKind(value: unknown): value is MemoryExplorerKind {
  return typeof value === 'string' && MEMORY_KINDS.has(value as MemoryExplorerKind)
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
  readonly layer: MemoryExplorerLayerFilter
  readonly search?: string | undefined
  readonly includeArchived: boolean
  readonly limit: number
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['layer', 'search', 'includeArchived', 'limit']))
  let layer: MemoryExplorerLayerFilter = 'all'
  if (value.layer !== undefined) {
    if (value.layer === 'all' || isLayer(value.layer)) layer = value.layer
    else throw badRequest()
  }
  const search = optionalString(value.search, 500)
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
    ...(search === undefined ? {} : { search }),
    includeArchived: value.includeArchived === true,
    limit,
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
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set([
    'statement', 'layer', 'kind', 'entities', 'entity', 'predicate',
    'relationSource', 'relationName', 'relationTarget',
  ]))
  const statement = requiredString(value.statement, 4000)
  if (!isLayer(value.layer) || !isKind(value.kind)) throw badRequest()
  const entities = parseEntities(value.entities)
  const entity = optionalString(value.entity, 160)
  const predicate = optionalString(value.predicate, 160)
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
  }
}

function parseUpdateRequest(value: unknown): {
  readonly factId: string
  readonly statement: string
  readonly entities?: readonly string[] | undefined
  readonly layer?: MemoryExplorerLayer | undefined
  readonly kind?: MemoryExplorerKind | undefined
} {
  if (!plain(value)) throw badRequest()
  assertAllowedKeys(value, new Set(['factId', 'statement', 'entities', 'layer', 'kind']))
  const factId = requiredString(value.factId, 160)
  const statement = requiredString(value.statement, 4000)
  const entities = value.entities === undefined ? undefined : parseEntities(value.entities)
  if (value.layer !== undefined && !isLayer(value.layer)) throw badRequest()
  if (value.kind !== undefined && !isKind(value.kind)) throw badRequest()
  return {
    factId,
    statement,
    ...(entities === undefined ? {} : { entities }),
    ...(value.layer === undefined ? {} : { layer: value.layer }),
    ...(value.kind === undefined ? {} : { kind: value.kind }),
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

async function optionalMemoryRead<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof MemoryError && error.code === 'MEMORY_INVALID_REQUEST') return fallback
    throw error
  }
}

function serializeFact(fact: MemoryFact, fallbackOwner: ResidentId): MemoryExplorerFact {
  const scope = fact.scope ?? defaultScopeForResident(fallbackOwner)
  return {
    id: fact.id,
    statement: fact.statement,
    entities: [...fact.entities],
    ...(fact.entity === undefined ? {} : { entity: fact.entity }),
    ...(fact.predicate === undefined ? {} : { predicate: fact.predicate }),
    scopeLayer: scope.layer,
    scopeId: scope.id,
    kind: fact.kind ?? 'fact',
    trust: fact.trust,
    pinned: fact.pinned === true,
    accessCount: fact.accessCount ?? 0,
    validFrom: fact.validFrom.toISOString(),
    ...(fact.invalidAt === undefined ? {} : { invalidAt: fact.invalidAt.toISOString() }),
    ...(fact.archivedAt === undefined ? {} : { archivedAt: fact.archivedAt.toISOString() }),
    sourceSessionId: fact.source.session,
    sourceSeq: fact.source.seq,
  }
}

function serializeEpisode(episode: MemoryEpisodeItem): MemoryExplorerEpisode {
  return {
    id: episode.id,
    sessionId: episode.session,
    fromSeq: episode.fromSeq,
    toSeq: episode.toSeq,
    summary: episode.summary,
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
