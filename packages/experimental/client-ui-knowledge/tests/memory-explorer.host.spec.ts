/** Host controller tests for the 5-layer Memory Explorer Remote methods. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { SESSION_FORMAT_VERSION, SessionSeq, type SessionId } from '@moonweaveai/orsus-session'
import type { SessionTitleObservationResult } from '@moonweaveai/orsus-session-query'
import { brandString } from '@moonweaveai/orsus-brand'
import {
  ConsolidationRunId,
  EpisodeId,
  FactId,
  MemoryEdgeId,
  MemoryError,
  MemoryService,
  ProcedureId,
  defaultScopeForResident,
  resolveScopeChain,
  scopeKey,
  type ConsolidationOptions,
  type ConsolidationReport,
  type ConsolidationRunRecord,
  type ConsolidationWindow,
  type CompileOptions,
  type CompileQuery,
  type MemoryBundle,
  type MemoryActor,
  type MemoryClientAnalytics,
  type MemoryEdge,
  type MemoryEdgeQuery,
  type MemoryEdgeWrite,
  type MemoryEpisode,
  type MemoryEpisodeItem,
  type MemoryEpisodeQuery,
  type MemoryFact,
  type MemoryFactUpdate,
  type MemoryGovernanceProposal,
  type MemoryGovernanceQuery,
  type MemoryGovernanceResolutionAction,
  type MemoryItem,
  type MemoryLifecycleEvent,
  type MemoryLifecycleQuery,
  type MemoryListQuery,
  type RecallWithTraceResult,
  type MemoryPage,
  type MemoryPageRequest,
  type MemoryProcedure,
  type MemoryScope,
  type MemoryWrite,
  type ProcedureQuery,
  type ProcedureWrite,
  type RecallQuery,
  type ResidentId,
} from '@moonweaveai/orsus-experimental-memory'
import type { ApprovalRef, CharterResolver } from '@moonweaveai/orsus-experimental-resident'
import * as residentPlugin from '@moonweaveai/orsus-experimental-resident'
import { knowledgeAssistantCharter } from '@moonweaveai/orsus-experimental-resident'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import Space from '@moonweaveai/orsus-space'
import type { SessionBinding } from '@moonweaveai/orsus-space'
import { RemoteError, type PeerScope, type RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { JsonStorageBackend } from '@moonweaveai/orsus-storage-json'
import { Config } from '../src/controller.ts'
import * as knowledgePlugin from '../src/index.ts'

const contexts: Context[] = []
const roots: string[] = []
const acceptAll: CharterResolver = {
  hasPreset: () => true,
  hasSkill: () => true,
  hasScope: () => true,
  hasHuman: () => true,
  verifyApproval: () => 'accepted',
}
const approval: ApprovalRef = {
  kind: 'human',
  principal: 'principal-owner',
  at: new Date('2026-11-08T08:00:00.000Z'),
  requestId: 'request-1',
}

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

interface StoredFact {
  readonly resident: ResidentId
  fact: MemoryFact
}

class InMemoryLayeredMemory extends MemoryService {
  private seq = 0
  private readonly facts = new Map<FactId, StoredFact>()
  private readonly episodes: { readonly scope: MemoryScope; readonly item: MemoryEpisodeItem }[] = []
  private readonly procedures: MemoryProcedure[] = []
  private readonly edges: MemoryEdge[] = []
  private readonly runs: { readonly resident: ResidentId; readonly record: ConsolidationRunRecord }[] = []
  private readonly lifecycle: MemoryLifecycleEvent[] = []
  readonly proposals: MemoryGovernanceProposal[] = []

  override async recall(_query: RecallQuery): Promise<readonly MemoryItem[]> {
    return []
  }

  override async remember(write: MemoryWrite): Promise<FactId> {
    const id = FactId(`fact-${++this.seq}`)
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    if (write.supersedes !== undefined) {
      const prior = this.facts.get(write.supersedes)
      if (prior === undefined || prior.resident !== write.resident) {
        throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact: write.supersedes })
      }
      prior.fact = { ...prior.fact, invalidAt: write.validFrom }
    }
    const stored: MemoryFact = {
      id,
      statement: write.statement,
      entities: [...write.entities],
      ...(write.entity === undefined ? {} : { entity: write.entity }),
      ...(write.predicate === undefined ? {} : { predicate: write.predicate }),
      scope,
      kind: write.kind ?? 'fact',
      pinned: write.pinned === true,
      accessCount: 0,
      validFrom: write.validFrom,
      source: write.source,
      trust: write.trust,
    }
    this.facts.set(id, { resident: write.resident, fact: stored })
    for (const rel of write.relations ?? []) {
      await this.recordEdge({
        resident: write.resident,
        scope,
        sourceEntity: rel.sourceEntity,
        relation: rel.relation,
        targetEntity: rel.targetEntity,
        factId: id,
        validFrom: write.validFrom,
      })
    }
    return id
  }

  override async invalidate(id: FactId, at: Date, _reason: string, _actor: MemoryActor): Promise<void> {
    const entry = this.facts.get(id)
    if (entry === undefined) throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact: id })
    entry.fact = { ...entry.fact, invalidAt: at }
  }

  override async correctFact(
    resident: ResidentId, fact: FactId, at: Date, _reason: string, _actor: MemoryActor,
  ): Promise<void> {
    const entry = this.facts.get(fact)
    if (entry === undefined || entry.resident !== resident || entry.fact.invalidAt !== undefined) {
      throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    entry.fact = { ...entry.fact, invalidAt: at, archivedAt: at }
  }

  override async listCurrent(resident: ResidentId, page: MemoryPageRequest): Promise<MemoryPage<MemoryFact>> {
    const items = [...this.facts.values()]
      .filter(entry => entry.resident === resident && entry.fact.invalidAt === undefined)
      .map(entry => entry.fact)
      .slice(0, page.limit)
    return { items }
  }

  override async listFacts(query: MemoryListQuery): Promise<MemoryPage<MemoryFact>> {
    const scopes = new Set(resolveScopeChain(query.resident, query.scope, query.scopes, query.layers).map(scopeKey))
    const needle = query.search?.trim().toLowerCase()
    const items = [...this.facts.values()]
      .map(entry => entry.fact)
      .filter((fact) => {
        const s = fact.scope ?? defaultScopeForResident(query.resident)
        if (!scopes.has(scopeKey(s))) return false
        if (!query.includeArchived && fact.invalidAt !== undefined) return false
        if (needle !== undefined && needle.length > 0 && !fact.statement.toLowerCase().includes(needle)) return false
        return true
      })
      .slice(0, query.limit)
    return { items }
  }

  override async updateFact(resident: ResidentId, fact: FactId, update: MemoryFactUpdate): Promise<FactId> {
    const entry = this.facts.get(fact)
    if (entry === undefined || entry.resident !== resident || entry.fact.invalidAt !== undefined) {
      throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    const at = update.at ?? new Date()
    entry.fact = { ...entry.fact, invalidAt: at }
    return this.remember({
      resident,
      scope: update.scope ?? entry.fact.scope,
      kind: update.kind ?? entry.fact.kind,
      statement: update.statement,
      entities: update.entities ?? entry.fact.entities,
      ...(entry.fact.entity === undefined ? {} : { entity: entry.fact.entity }),
      ...(entry.fact.predicate === undefined ? {} : { predicate: entry.fact.predicate }),
      validFrom: at,
      source: entry.fact.source,
      trust: entry.fact.trust,
      pinned: entry.fact.pinned,
    })
  }

  override async setFactPinned(resident: ResidentId, fact: FactId, pinned: boolean): Promise<void> {
    const entry = this.facts.get(fact)
    if (entry === undefined || entry.resident !== resident) {
      throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    entry.fact = { ...entry.fact, pinned }
  }

  override async pauseFact(resident: ResidentId, fact: FactId, paused: boolean, clientId = 'orsus'): Promise<void> {
    const entry = this.facts.get(fact)
    if (entry === undefined || entry.resident !== resident) {
      throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    entry.fact = { ...entry.fact, paused, ...(paused ? { pausedAt: new Date() } : { pausedAt: undefined }) }
    this.lifecycle.unshift({
      id: `ev-${++this.seq}`,
      scopeLayer: entry.fact.scope?.layer ?? 'agent',
      scopeId: entry.fact.scope?.id ?? resident,
      factId: fact,
      operation: paused ? 'PAUSE' : 'RESUME',
      clientId,
      previousStatement: entry.fact.statement,
      newStatement: entry.fact.statement,
      recordedAt: new Date().toISOString(),
    })
  }

  override async listLifecycleEvents(query: MemoryLifecycleQuery): Promise<readonly MemoryLifecycleEvent[]> {
    return this.lifecycle.slice(0, query.limit)
  }

  override async getClientAccessAnalytics(): Promise<readonly MemoryClientAnalytics[]> {
    const map = new Map<string, MemoryClientAnalytics>()
    for (const ev of this.lifecycle) {
      const cur = map.get(ev.clientId) ?? {
        clientId: ev.clientId,
        totalEvents: 0,
        adds: 0,
        updates: 0,
        deletes: 0,
        noops: 0,
        pauses: 0,
        recalls: 0,
        lastActivityAt: ev.recordedAt,
      }
      map.set(ev.clientId, {
        ...cur,
        totalEvents: cur.totalEvents + 1,
        pauses: cur.pauses + (ev.operation === 'PAUSE' || ev.operation === 'RESUME' ? 1 : 0),
      })
    }
    return [...map.values()]
  }

  override async listGovernanceProposals(query: MemoryGovernanceQuery): Promise<readonly MemoryGovernanceProposal[]> {
    return this.proposals
      .filter(item => query.status === undefined || query.status === 'all' || item.status === query.status)
      .slice(0, query.limit)
  }

  override async resolveGovernanceProposal(
    resident: ResidentId,
    proposalId: string,
    action: MemoryGovernanceResolutionAction,
    _actor: MemoryActor,
    at: Date,
  ): Promise<FactId | undefined> {
    const idx = this.proposals.findIndex(item => item.id === proposalId)
    if (idx === -1) throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND')
    const proposal = this.proposals[idx]!
    if (action === 'approve' && proposal.targetFactId !== undefined && proposal.candidateStatement !== undefined) {
      const nextId = await this.updateFact(resident, proposal.targetFactId, { statement: proposal.candidateStatement, at })
      this.proposals[idx] = { ...proposal, status: 'approved', resolvedAt: at.toISOString() }
      return nextId
    }
    this.proposals[idx] = {
      ...proposal,
      status: action === 'keep-existing' ? 'kept-existing' : 'rejected',
      resolvedAt: at.toISOString(),
    }
    return undefined
  }

  override async restoreFact(resident: ResidentId, fact: FactId, at: Date): Promise<FactId> {
    const entry = this.facts.get(fact)
    if (entry === undefined || entry.resident !== resident) {
      throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    return this.remember({
      resident,
      scope: entry.fact.scope,
      kind: entry.fact.kind,
      statement: entry.fact.statement,
      entities: entry.fact.entities,
      validFrom: at,
      source: entry.fact.source,
      trust: entry.fact.trust,
      pinned: entry.fact.pinned,
    })
  }

  override async resolveContradiction(
    resident: ResidentId, winnerFactId: FactId, loserFactIds: readonly FactId[], at: Date, _actor: MemoryActor,
  ): Promise<void> {
    const winner = this.facts.get(winnerFactId)
    if (winner === undefined || winner.resident !== resident) {
      throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact: winnerFactId })
    }
    for (const loser of loserFactIds) {
      const entry = this.facts.get(loser)
      if (entry !== undefined && entry.resident === resident && entry.fact.invalidAt === undefined) {
        entry.fact = { ...entry.fact, invalidAt: at }
      }
    }
  }

  override async recordEpisode(episode: MemoryEpisode): Promise<void> {
    const scope = episode.scope ?? defaultScopeForResident(episode.resident)
    this.episodes.push({
      scope,
      item: {
        id: EpisodeId(`ep-${++this.seq}`),
        session: episode.session,
        fromSeq: episode.fromSeq,
        toSeq: episode.toSeq,
        summary: episode.summary,
        trust: episode.trust ?? 'internal',
        recordedAt: new Date(),
        score: 1,
        untrustedMarker: episode.trust === 'untrusted',
      },
    })
  }

  override async listEpisodes(resident: ResidentId, query: MemoryEpisodeQuery): Promise<readonly MemoryEpisodeItem[]> {
    const scopes = new Set(resolveScopeChain(resident, query.scope, query.scopes, query.layers).map(scopeKey))
    return this.episodes
      .filter(entry => scopes.has(scopeKey(entry.scope)))
      .map(entry => entry.item)
      .slice(0, query.limit)
  }

  override async recordProcedure(write: ProcedureWrite): Promise<ProcedureId> {
    const id = ProcedureId(`proc-${++this.seq}`)
    this.procedures.push({
      id,
      resident: write.resident,
      scope: write.scope ?? defaultScopeForResident(write.resident),
      name: write.name,
      skill: write.skill,
      description: write.description,
      source: write.source,
      trust: write.trust,
      successes: 0,
      failures: 0,
      recordedAt: new Date(),
    })
    return id
  }

  override async listProcedures(resident: ResidentId, query: ProcedureQuery): Promise<readonly MemoryProcedure[]> {
    return this.procedures.filter(proc => proc.resident === resident).slice(0, query.limit)
  }

  override async recordEdge(write: MemoryEdgeWrite): Promise<MemoryEdgeId> {
    const id = MemoryEdgeId(`edge-${++this.seq}`)
    const scope = write.scope ?? defaultScopeForResident(write.resident)
    this.edges.push({
      id,
      scope,
      sourceEntity: write.sourceEntity,
      relation: write.relation,
      targetEntity: write.targetEntity,
      ...(write.factId === undefined ? {} : { factId: write.factId }),
      weight: write.weight ?? 1,
      validFrom: write.validFrom,
      ...(write.validTo === undefined ? {} : { validTo: write.validTo }),
      recordedAt: new Date(),
    })
    return id
  }

  override async listEdges(resident: ResidentId, query: MemoryEdgeQuery): Promise<readonly MemoryEdge[]> {
    const scopes = new Set(resolveScopeChain(resident, query.scope, query.scopes, query.layers).map(scopeKey))
    return this.edges
      .filter((edge) => {
        if (!scopes.has(scopeKey(edge.scope))) return false
        if (!query.includeInvalidated && edge.invalidatedAt !== undefined) return false
        if (query.entity !== undefined && edge.sourceEntity !== query.entity && edge.targetEntity !== query.entity) return false
        return true
      })
      .slice(0, query.limit)
  }

  override async invalidateEdge(_resident: ResidentId, edgeId: MemoryEdgeId, at: Date): Promise<void> {
    const idx = this.edges.findIndex(edge => edge.id === edgeId)
    if (idx === -1) throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND')
    const current = this.edges[idx]!
    this.edges[idx] = { ...current, invalidatedAt: at }
  }

  override async consolidate(
    resident: ResidentId, window: ConsolidationWindow, options?: ConsolidationOptions,
  ): Promise<ConsolidationReport> {
    const runId = ConsolidationRunId(`run-${++this.seq}`)
    const targetScope = options?.scope ?? defaultScopeForResident(resident)
    const promoted = options?.promoteToScope === undefined ? 0 : 1
    const summary = `Consolidated ${scopeKey(targetScope)} (promoted ${promoted}).`
    this.runs.push({
      resident,
      record: {
        id: runId,
        scopeKey: scopeKey(targetScope),
        startedAt: new Date(),
        finishedAt: new Date(),
        promotedCount: promoted,
        mergedCount: 0,
        invalidatedCount: 0,
        contradictions: [],
        summary,
      },
    })
    return {
      resident,
      window,
      runId,
      promoted,
      merged: 0,
      invalidated: [],
      decayed: 0,
      contradictions: [],
      summary,
    }
  }

  override async recallWithTrace(query: RecallQuery): Promise<RecallWithTraceResult> {
    const scopes = resolveScopeChain(query.resident, query.scope, query.scopes, query.layers)
    const scopeKeys = new Set(scopes.map(scopeKey))
    const needle = (query.text ?? '').toLowerCase()
    const matched = [...this.facts.values()]
      .map(entry => entry.fact)
      .filter((fact) => {
        const s = fact.scope ?? defaultScopeForResident(query.resident)
        if (!scopeKeys.has(scopeKey(s)) || fact.invalidAt !== undefined) return false
        return needle === '' || fact.statement.toLowerCase().includes(needle)
          || fact.entities.some(entity => needle.includes(entity.toLowerCase()))
      })
      .slice(0, query.limit ?? 10)
    return {
      items: matched.map(fact => ({
        ...fact,
        score: 0.85,
        untrustedMarker: fact.trust === 'untrusted',
      })),
      trace: {
        query: query.text ?? '',
        scopesSearched: scopes,
        seedEntities: matched.flatMap(fact => fact.entities).slice(0, 4),
        pprHops: 1,
        pprPaths: matched.length > 0 && matched[0]!.entities.length >= 2
          ? [{
            entities: [matched[0]!.entities[0]!, matched[0]!.entities[1]!],
            hops: 1,
            score: 0.42,
          }]
          : [],
        candidatesEvaluated: matched.length,
        scoreBreakdown: matched.map(fact => ({
          factId: fact.id,
          statement: fact.statement,
          scopeLayer: (fact.scope ?? defaultScopeForResident(query.resident)).layer,
          scopeId: (fact.scope ?? defaultScopeForResident(query.resident)).id,
          trust: fact.trust,
          fts: 0.5,
          vector: 0.2,
          ppr: 0.1,
          recency: 0.05,
          entityBonus: 1,
          trustWeight: 1,
          total: 0.85,
        })),
        contradictionsDetected: 0,
        tokenBudgetUsed: 24,
        tokenBudgetMax: 1200,
        layerTokenUsage: { session: 24 },
        durationMs: 1.5,
      },
    }
  }

  override async compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle> {
    const recalled = await this.recallWithTrace(query)
    return {
      facts: recalled.items,
      episodes: [],
      procedures: [],
      contradictions: [],
      tokens: recalled.items.length * 12,
      trustFloor: 'untrusted',
      omitted: 0,
      trace: {
        ...recalled.trace,
        tokenBudgetUsed: recalled.items.length * 12,
        tokenBudgetMax: options.tokenBudget,
      },
    }
  }

  override async listConsolidationRuns(
    resident: ResidentId, limit: number, _scope?: MemoryScope,
  ): Promise<readonly ConsolidationRunRecord[]> {
    return this.runs.filter(entry => entry.resident === resident).map(entry => entry.record).slice(0, limit)
  }
}

function makePeer(ctx: Context, id: string): PeerScope {
  const controller = new AbortController()
  return {
    id: brandString<PeerScope['id']>(id),
    ctx,
    principal: { kind: 'owner' },
    signal: controller.signal,
    interactions: 'none',
    async dispose() { controller.abort() },
  }
}

function invocationFor(current: PeerScope): RemoteInvocation {
  return {
    peer: current,
    signal: current.signal,
    service: 'knowledgePage',
    request: { namespace: 'knowledgePage', method: 'listMemories', args: {} },
    uplink: async function* () {},
  }
}

function makeBinding(sessionId: string, spaceId: string): SessionBinding {
  return {
    pageId: 'page',
    purpose: 'conversation',
    sessionId,
    agentId: 'agent',
    spaceId,
    name: 'agent',
    avatar: { kind: 'monogram' },
    location: { spaceTitle: 'Knowledge', project: null, pages: [], incomplete: false },
  }
}

async function createHostFixture() {
  const root = await mkdtemp(join(tmpdir(), 'orsus-mem-explorer-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  const backend = new JsonStorageBackend(root)
  ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  ctx.effect(() => () => backend.close(), 'test.backendClose')
  await ctx.plugin(residentPlugin, residentPlugin.Config({}))
  ctx.residents.registerCharterResolver(acceptAll)
  await ctx.plugin(Space)
  const space = ctx.spaceRegistry
  const { id: spaceId } = await space.createSpace('Orsus HQ')
  const alice = await space.inviteMember(spaceId, 'owner', 'Alice', 'member', 'fixture-password')
  const persona = await space.createPage({
    spaceId, kind: 'content', title: 'Persona', text: 'Knowledge assistant persona', bodyKind: 'prose', mediaType: 'text/plain',
  })
  const draft = knowledgeAssistantCharter({
    presetId: 'default',
    personaPage: { spaceId, pageId: persona.page.id },
    pages: [],
  })
  const resident = await ctx.residents.provision({ name: 'Knowledge Assistant', charter: draft }, approval)

  const memory = new InMemoryLayeredMemory(ctx)
  const readTitles = vi.fn<Context['sessionQuery']['readTitleSnapshots']>(async () => [])
  ctx.provide('sessionQuery', { searchSessions: vi.fn(), readTitleSnapshots: readTitles } as never)

  const alicePeer = makePeer(ctx, 'peer-alice')
  const strangerPeer = makePeer(ctx, 'peer-stranger')
  const verified = new Map<PeerScope, VerifiedSpaceMember>([
    [alicePeer, {
      kind: 'space-member',
      spaceId: brandString<VerifiedSpaceMember['spaceId']>(spaceId),
      principalId: brandString<VerifiedSpaceMember['principalId']>(alice.principalId),
    }],
  ])
  let currentInvocation: RemoteInvocation | undefined
  ctx.root.accessor('invocation', { get: () => currentInvocation })
  ctx.provide('verifiedSpaceMember', (candidate: PeerScope) => verified.get(candidate))
  vi.spyOn(space, 'sessionBindings').mockImplementation(principal =>
    principal === alice.principalId ? [makeBinding('ses-alice-1', spaceId)] : [],
  )

  const fiber = ctx.plugin(knowledgePlugin, Config({}))
  await fiber.await()
  const controller = ctx.knowledgePage

  const asAlice = async <T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    currentInvocation = invocationFor(alicePeer)
    return run(alicePeer.signal)
  }
  const asStranger = async <T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    currentInvocation = invocationFor(strangerPeer)
    return run(strangerPeer.signal)
  }

  return { ctx, spaceId, resident, memory, controller, asAlice, asStranger, readTitles, revoke: () => verified.delete(alicePeer) }
}

describe('KnowledgeController Memory Explorer RPCs', () => {
  it('rejects unauthenticated callers on Memory Explorer methods', async () => {
    const { controller, asStranger } = await createHostFixture()
    await expect(asStranger(signal => controller.listMemories({}, signal)))
      .rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
  })

  it('forwards browsing filters before pagination and rejects malformed paused inclusion', async () => {
    const { controller, asAlice, memory } = await createHostFixture()
    const list = vi.spyOn(memory, 'listFacts')
    await asAlice(signal => controller.listMemories({ includePaused: false, kinds: ['preference'], trust: 'verified', pinnedOnly: true, limit: 150, lite: true }, signal))
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ includePaused: false, kinds: ['preference'], trust: 'verified', pinnedOnly: true, limit: 150 }))
    await expect(asAlice(signal => controller.listMemories({ includePaused: 'false' } as never, signal)))
      .rejects.toMatchObject({ code: 'knowledge/bad-request' })
  })

  it('resolves only readable conversation titles and preserves fact continuation cursors', async () => {
    const { controller, asAlice, memory, readTitles } = await createHostFixture()
    await asAlice(signal => controller.createMemory({ statement: 'A named conversation memory', layer: 'project', kind: 'fact', entities: [] }, signal))
    readTitles.mockImplementation(async ids => ids.map(id => ({
      sessionId: id,
      status: 'fulfilled' as const,
      value: {
        session: { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false },
        title: { title: 'Release planning', source: { kind: 'user' as const }, messageSeqs: [], eventSeq: SessionSeq(1), updatedAt: 1 },
      },
    })))
    const original = memory.listFacts.bind(memory)
    const list = vi.spyOn(memory, 'listFacts')
    list.mockImplementation(async query => ({ ...await original(query), next: FactId('continued-fact') }))
    const first = await asAlice(signal => controller.listMemories({}, signal))
    expect(first.facts[0]?.sourceTitle).toBe('Release planning')
    expect(first.next).toBe('continued-fact')
    expect(readTitles).toHaveBeenCalledWith(['ses-alice-1'], expect.any(AbortSignal))
    await asAlice(signal => controller.listMemories({ after: FactId('continued-fact') }, signal))
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ after: 'continued-fact' }))
  })

  it('does not publish titles after membership is revoked during the batch read', async () => {
    const { controller, asAlice, readTitles, revoke } = await createHostFixture()
    await asAlice(signal => controller.createMemory({ statement: 'A private memory', layer: 'project', kind: 'fact', entities: [] }, signal))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<SessionTitleObservationResult[]>()
    readTitles.mockImplementation(() => { entered.resolve(undefined); return release.promise })
    const pending = asAlice(signal => controller.listMemories({}, signal))
    await entered.promise
    revoke()
    const denied = expect(pending).rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
    release.resolve([])
    await denied
  })

  it('removes a source title when its Session becomes hidden while title lookup is pending', async () => {
    const { ctx, controller, asAlice, readTitles } = await createHostFixture()
    await asAlice(signal => controller.createMemory({ statement: 'A visible memory', layer: 'project', kind: 'fact', entities: [] }, signal))
    readTitles.mockImplementation(async (ids) => {
      vi.spyOn(ctx.spaceRegistry, 'sessionBindings').mockReturnValue([])
      vi.spyOn(ctx.spaceRegistry, 'sessionCatalog').mockReturnValue({ bindings: [], managedSessionIds: ['ses-alice-1'] })
      return ids.map(id => ({ sessionId: id, status: 'fulfilled' as const, value: {
        session: { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false },
        title: { title: 'Now private', source: { kind: 'user' as const }, messageSeqs: [], eventSeq: SessionSeq(1), updatedAt: 1 },
      } }))
    })
    const result = await asAlice(signal => controller.listMemories({}, signal))
    expect(result.facts[0]?.sourceTitle).toBeUndefined()
  })

  it('names an actual source beyond the bounded Session-owner discovery window', async () => {
    const { ctx, controller, asAlice, memory, resident, spaceId, readTitles } = await createHostFixture()
    const localIds = Array.from({ length: 60 }, (_, index) => brandString<SessionId>(`local-${index}`))
    ctx.provide('sessions', { list: () => localIds.map(id => ({ id })) } as never)
    const sourceId = localIds[59]!
    await memory.remember({
      resident: resident.id, scope: { layer: 'space', id: spaceId },
      statement: 'A workspace fact from an older conversation', entities: [], trust: 'internal',
      validFrom: new Date('2026-11-03T00:00:00Z'), source: { session: sourceId, seq: 1 },
    })
    readTitles.mockImplementation(async ids => ids.map(id => ({ sessionId: id, status: 'fulfilled' as const, value: {
      session: { id, version: SESSION_FORMAT_VERSION, createdAt: 0, isSeeded: false },
      title: { title: 'Earlier planning', source: { kind: 'user' as const }, messageSeqs: [], eventSeq: SessionSeq(1), updatedAt: 1 },
    } })))
    const result = await asAlice(signal => controller.listMemories({}, signal))
    expect(readTitles).toHaveBeenCalledWith([sourceId], expect.any(AbortSignal))
    expect(result.facts[0]?.sourceTitle).toBe('Earlier planning')
  })

  it('supports 5-layer creation, graph edges, inline edit, verify, pin, forget, restore, conflicts, and consolidation', async () => {
    const { controller, memory, resident, asAlice } = await createHostFixture()

    // Create a project fact with a bi-temporal knowledge graph relation edge
    const created = await asAlice(signal => controller.createMemory({
      statement: 'Orsus uses SQLite WAL mode for local memory.',
      layer: 'project',
      kind: 'fact',
      entities: ['Orsus', 'SQLite'],
      relationSource: 'Orsus',
      relationName: 'uses_storage',
      relationTarget: 'SQLite WAL',
    }, signal))
    expect(created.ok).toBe(true)
    expect(created.factId).toBeDefined()

    // Create a global preference, an episode, and a procedural playbook
    await asAlice(signal => controller.createMemory({
      statement: 'Prefer concise engineering summaries.',
      layer: 'global',
      kind: 'preference',
      entities: ['Style'],
    }, signal))
    await asAlice(signal => controller.createMemory({
      statement: 'Reviewed release checklist during sprint planning.',
      layer: 'session',
      kind: 'episode',
      entities: ['Release'],
    }, signal))
    await asAlice(signal => controller.createMemory({
      statement: 'Run vitest, oxlint, and typecheck before merging.',
      layer: 'project',
      kind: 'procedure',
      entities: ['CI'],
      entity: 'Pre-merge checks',
      predicate: 'ci-gate',
    }, signal))

    // List all layers
    const full = await asAlice(signal => controller.listMemories({ layer: 'all' }, signal))
    expect(full.facts.length).toBeGreaterThanOrEqual(3)
    expect(full.episodes).toHaveLength(1)
    expect(full.procedures).toHaveLength(1)
    expect(full.edges).toHaveLength(1)
    expect(full.edges[0]).toMatchObject({
      sourceEntity: 'Orsus',
      relation: 'uses_storage',
      targetEntity: 'SQLite WAL',
      scopeLayer: 'project',
    })

    // Layer filter isolates global layer cleanly
    const globalOnly = await asAlice(signal => controller.listMemories({ layer: 'global' }, signal))
    expect(globalOnly.facts).toHaveLength(1)
    expect(globalOnly.facts[0]?.scopeLayer).toBe('global')

    // Inline edit supersedes fact
    const edited = await asAlice(signal => controller.updateMemory({
      factId: created.factId ?? '',
      statement: 'Orsus uses SQLite WAL mode with bi-temporal edges.',
      entities: ['Orsus', 'SQLite', 'Graph'],
    }, signal))
    expect(edited.ok).toBe(true)
    expect(edited.factId).not.toBe(created.factId)

    // Pin, forget, then restore the edited fact
    const editedId = edited.factId ?? ''
    await asAlice(signal => controller.pinMemory({ factId: editedId, pinned: true }, signal))
    const afterPin = await asAlice(signal => controller.listMemories({ layer: 'project' }, signal))
    expect(afterPin.facts.find(f => f.id === editedId)?.pinned).toBe(true)

    await asAlice(signal => controller.forgetMemory({ factId: editedId, reason: 'superseded test' }, signal))
    const activeAfterForget = await asAlice(signal => controller.listMemories({ layer: 'project' }, signal))
    expect(activeAfterForget.facts.find(f => f.id === editedId)).toBeUndefined()

    const archivedIncluded = await asAlice(signal => controller.listMemories({ layer: 'project', includeArchived: true }, signal))
    expect(archivedIncluded.facts.find(f => f.id === editedId)?.archivedAt).toBeDefined()

    const restored = await asAlice(signal => controller.restoreMemory({ factId: editedId }, signal))
    expect(restored.ok).toBe(true)
    expect(restored.factId).toBeDefined()

    // Verify an internal fact raises trust to verified
    const internalId = await memory.remember({
      resident: resident.id,
      statement: 'Deploy window is Tuesday 10:00 UTC.',
      entities: ['Deploy'],
      entity: 'Deploy',
      predicate: 'window',
      validFrom: new Date('2026-11-01T00:00:00Z'),
      source: { session: brandString<SessionId>('ses-alice-1'), seq: 1 },
      trust: 'internal',
    })
    const verified = await asAlice(signal => controller.verifyMemory({ factId: internalId }, signal))
    expect(verified.ok).toBe(true)
    const afterVerify = await asAlice(signal => controller.listMemories({ layer: 'agent' }, signal))
    expect(afterVerify.facts.find(f => f.id === verified.factId)?.trust).toBe('verified')

    // Create a conflicting lower-trust fact and resolve the contradiction
    const conflictLoser = await memory.remember({
      resident: resident.id,
      statement: 'Deploy window is Friday 22:00 UTC.',
      entities: ['Deploy'],
      entity: 'Deploy',
      predicate: 'window',
      validFrom: new Date('2026-11-02T00:00:00Z'),
      source: { session: brandString<SessionId>('ses-alice-1'), seq: 2 },
      trust: 'untrusted',
    })
    const withConflict = await asAlice(signal => controller.listMemories({ layer: 'agent' }, signal))
    expect(withConflict.contradictions).toHaveLength(1)
    expect(withConflict.contradictions[0]?.preferred).toBe(verified.factId)

    await asAlice(signal => controller.resolveContradiction({
      winnerFactId: verified.factId ?? '',
      loserFactIds: [conflictLoser],
    }, signal))
    const resolved = await asAlice(signal => controller.listMemories({ layer: 'agent' }, signal))
    expect(resolved.contradictions).toHaveLength(0)

    // Consolidate now and verify audit log appears in snapshot
    const consolidated = await asAlice(signal => controller.consolidateMemories({
      layer: 'agent',
      promoteToLayer: 'space',
    }, signal))
    expect(consolidated.promoted).toBe(1)
    expect(consolidated.runId).toBeDefined()

    const finalSnap = await asAlice(signal => controller.listMemories({ layer: 'all' }, signal))
    expect(finalSnap.consolidationRuns).toHaveLength(1)
    expect(finalSnap.consolidationRuns[0]?.id).toBe(consolidated.runId)
  })

  it('runs traceRecall returning PPR paths, score breakdown, and layer token packing, and includes unbound local sessions', async () => {
    const { ctx, controller, memory, resident, asAlice } = await createHostFixture()
    ctx.provide('sessions', {
      list: () => [{ id: brandString<SessionId>('ses-unbound-local') }],
    } as never)

    await memory.remember({
      resident: resident.id,
      scope: { layer: 'session', id: 'ses-unbound-local' },
      statement: 'Unbound local session tracks Atlas Redis cache.',
      entities: ['Atlas', 'Redis'],
      validFrom: new Date('2026-11-03T00:00:00Z'),
      source: { session: brandString<SessionId>('ses-unbound-local'), seq: 1 },
      trust: 'internal',
    })

    const snap = await asAlice(signal => controller.listMemories({ layer: 'all' }, signal))
    expect(snap.facts.some(f => f.statement.includes('Unbound local session tracks Atlas Redis cache.'))).toBe(true)

    const trace = await asAlice(signal => controller.traceRecall({
      query: 'Atlas Redis',
      layer: 'all',
      limit: 10,
      tokenBudget: 1200,
    }, signal))

    expect(trace.query).toBe('Atlas Redis')
    expect(trace.seedEntities).toContain('Atlas')
    expect(trace.pprPaths.length).toBeGreaterThanOrEqual(1)
    expect(trace.scoreBreakdown.length).toBeGreaterThanOrEqual(1)
    expect(trace.scoreBreakdown[0]?.total).toBeGreaterThan(0)
    expect(trace.tokenBudgetUsed).toBeGreaterThan(0)
  })

  it('rejects malformed requests with knowledge/bad-request', async () => {
    const { controller, asAlice } = await createHostFixture()
    await expect(asAlice(signal => controller.createMemory({
      statement: '   ',
      layer: 'project',
      kind: 'fact',
      entities: [],
    }, signal))).rejects.toBeInstanceOf(RemoteError)
  })

  it('populates 5 Sovereign Vaults, communities, pauseMemory, resolveGovernance, and lifecycle analytics', async () => {
    const { controller, memory, resident, spaceId, asAlice } = await createHostFixture()
    const created = await asAlice(signal => controller.createMemory({
      statement: 'Atlas runs on PostgreSQL 16.',
      layer: 'project',
      kind: 'fact',
      entities: ['Atlas', 'PostgreSQL'],
      entity: 'Atlas',
      predicate: 'database',
      relationSource: 'Atlas',
      relationName: 'uses',
      relationTarget: 'PostgreSQL',
    }, signal))
    const factId = created.factId ?? ''
    await asAlice(signal => controller.pinMemory({ factId, pinned: true }, signal))
    await asAlice(signal => controller.pauseMemory({ factId, paused: true }, signal))

    memory.proposals.push({
      id: 'gov-1',
      spaceId,
      scopeLayer: 'project',
      scopeId: spaceId,
      kind: 'protected-update',
      targetFactId: FactId(factId),
      candidateStatement: 'Atlas runs on PostgreSQL 17.',
      entity: 'Atlas',
      predicate: 'database',
      reason: 'Protected fact conflict',
      status: 'pending',
      createdAt: new Date().toISOString(),
    })

    const snap = await asAlice(signal => controller.listMemories({ layer: 'all' }, signal))
    expect(snap.vaults).toHaveLength(5)
    expect(snap.vaults?.find(v => v.layer === 'global')?.isolationMode).toBe('inheritable')
    expect(snap.vaults?.find(v => v.layer === 'project')?.pausedCount).toBe(1)
    expect(snap.vaults?.find(v => v.layer === 'project')?.protectedCount).toBe(1)
    expect(snap.communities?.length ?? 0).toBeGreaterThanOrEqual(1)
    expect(snap.governanceQueue?.some(item => item.id === 'gov-1')).toBe(true)
    expect(snap.lifecycleEvents?.some(ev => ev.operation === 'PAUSE')).toBe(true)
    expect(snap.clientAnalytics?.some(c => c.clientId === 'orsus')).toBe(true)

    const resolved = await asAlice(signal => controller.resolveGovernance({ itemId: 'gov-1', action: 'approve' }, signal))
    expect(resolved.ok).toBe(true)
    expect(resolved.factId).toBeDefined()
    expect(resident.id).toBeDefined()
  })

  it('supports batch mutations, edge lifecycle, entity profile/merge, export, ACLs, history, graph queries, and unbound session mutations', async () => {
    const { ctx, controller, memory, spaceId, asAlice } = await createHostFixture()
    ctx.provide('sessions', {
      list: () => [{ id: brandString<SessionId>('ses-unbound-mutate') }],
    } as never)

    const unboundFactId = await memory.remember({
      resident: brandString<ResidentId>('session:ses-unbound-mutate'),
      scope: { layer: 'session', id: 'ses-unbound-mutate' },
      statement: 'Unbound session uses VitePress for documentation.',
      entities: ['VitePress'],
      validFrom: new Date('2026-11-04T00:00:00Z'),
      source: { session: brandString<SessionId>('ses-unbound-mutate'), seq: 1 },
      trust: 'internal',
    })

    // Pinning an unbound session fact succeeds via candidateOwners unbound session discovery.
    const pinnedUnbound = await asAlice(signal => controller.pinMemory({ factId: unboundFactId, pinned: true }, signal))
    expect(pinnedUnbound.ok).toBe(true)

    const c1 = await asAlice(signal => controller.createMemory({
      statement: 'Atlas deploys on Cloudflare Workers.',
      layer: 'project',
      kind: 'fact',
      entities: ['Atlas', 'Cloudflare'],
      pinned: true,
      tags: ['infra', 'deploy'],
    }, signal))
    const c2 = await asAlice(signal => controller.createMemory({
      statement: 'Atlas monitors traces in OpenTelemetry.',
      layer: 'space',
      kind: 'fact',
      entities: ['Atlas', 'OpenTelemetry'],
    }, signal))
    const id1 = c1.factId ?? ''
    const id2 = c2.factId ?? ''

    // Batch pause across multiple facts
    const batch = await asAlice(signal => controller.batchMutateMemories({
      factIds: [id1, id2],
      action: 'pause',
    }, signal))
    expect(batch.succeeded).toHaveLength(2)
    expect(batch.failed).toHaveLength(0)

    // Direct edge creation, graph query, and non-destructive edge invalidation
    const createdEdge = await asAlice(signal => controller.createEdge({
      sourceEntity: 'Atlas',
      relation: 'deploys_on',
      targetEntity: 'Cloudflare',
      layer: 'project',
      factId: id1,
    }, signal))
    expect(createdEdge.ok).toBe(true)
    expect(createdEdge.edgeId).toBeDefined()

    const graphActive = await asAlice(signal => controller.queryGraph({
      entity: 'Atlas',
      includeInvalidated: false,
    }, signal))
    expect(graphActive.edges.some(e => e.id === createdEdge.edgeId)).toBe(true)

    await asAlice(signal => controller.invalidateEdge({ edgeId: createdEdge.edgeId ?? '' }, signal))
    const graphAfterInv = await asAlice(signal => controller.queryGraph({
      entity: 'Atlas',
      includeInvalidated: false,
    }, signal))
    expect(graphAfterInv.edges.some(e => e.id === createdEdge.edgeId)).toBe(false)

    // Entity profile update, merge, backfill, history, export, and client ACL
    const profile = await asAlice(signal => controller.updateEntityProfile({
      entityName: 'Atlas',
      entityType: 'project',
      summary: 'Core orchestration platform.',
    }, signal))
    expect(profile.entityName).toBe('Atlas')
    expect(profile.summary).toBe('Core orchestration platform.')

    const merged = await asAlice(signal => controller.mergeEntities({
      canonicalName: 'Atlas',
      aliasNames: ['Atlas Platform'],
    }, signal))
    expect(merged.ok).toBe(true)

    const backfill = await asAlice(signal => controller.triggerBackfill({ force: false }, signal))
    expect(backfill.processedSources).toBeGreaterThanOrEqual(0)

    const readHistory = vi.spyOn(memory, 'getFactHistory')
    const history = await asAlice(signal => controller.getFactHistory({ factId: id1 }, signal))
    expect(history.factId).toBe(id1)
    expect(readHistory.mock.calls[0]?.[2]).toEqual(expect.arrayContaining([{ layer: 'project', id: spaceId }]))

    const exportedJson = await asAlice(signal => controller.exportMemories({ format: 'json' }, signal))
    expect(exportedJson.format).toBe('json')
    expect(exportedJson.factCount).toBeGreaterThanOrEqual(2)
    expect(exportedJson.content).toContain('Atlas deploys on Cloudflare Workers.')

    const exportedMd = await asAlice(signal => controller.exportMemories({ format: 'markdown' }, signal))
    expect(exportedMd.format).toBe('markdown')
    expect(exportedMd.content).toContain('# Memory Export')

    const acl = await asAlice(signal => controller.setClientAcl({
      clientId: 'cursor',
      paused: true,
      canRead: true,
      canWrite: false,
    }, signal))
    expect(acl.clientId).toBe('cursor')
    expect(acl.paused).toBe(true)
    expect(acl.canWrite).toBe(false)

    // Lite pagination call skips heavy analytics/vaults while returning facts
    const lite = await asAlice(signal => controller.listMemories({
      layers: ['project', 'space'],
      lite: true,
      limit: 10,
    }, signal))
    expect(lite.vaults).toBeUndefined()
    expect(lite.facts.length).toBeGreaterThanOrEqual(2)
  })
})
