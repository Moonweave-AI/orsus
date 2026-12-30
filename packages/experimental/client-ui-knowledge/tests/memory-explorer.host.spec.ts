/** Host controller tests for the 5-layer Memory Explorer Remote methods. */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
  type MemoryListQuery,
  type RecallWithTraceResult,
  type MemoryPage,
  type MemoryPageRequest,
  type MemoryProcedure,
  type MemoryScope,
  type MemoryWrite,
  type OrsusMemoryEngineService,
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

  override async pauseFact(resident: ResidentId, fact: FactId, paused: boolean): Promise<void> {
    const entry = this.facts.get(fact)
    if (entry === undefined || entry.resident !== resident) {
      throw new MemoryError('missing', 'MEMORY_FACT_NOT_FOUND', { fact })
    }
    entry.fact = { ...entry.fact, paused, ...(paused ? { pausedAt: new Date() } : { pausedAt: undefined }) }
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
  // Alice is the Space owner: the Host's unattributed records (unbound Sessions, `global:default`) are hers to read.
  const alice = await space.inviteMember(spaceId, 'owner', 'Alice', 'owner', 'fixture-password')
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

  /** Add another human member and return a caller bound to them. */
  const asMember = async (name: string, role: 'member' | 'guest') => {
    const member = await space.inviteMember(spaceId, 'owner', name, role, 'fixture-password')
    const peer = makePeer(ctx, `peer-${name}`)
    verified.set(peer, {
      kind: 'space-member',
      spaceId: brandString<VerifiedSpaceMember['spaceId']>(spaceId),
      principalId: brandString<VerifiedSpaceMember['principalId']>(member.principalId),
    })
    return async <T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      currentInvocation = invocationFor(peer)
      return run(peer.signal)
    }
  }

  const revoke = () => verified.delete(alicePeer)
  return { ctx, spaceId, resident, memory, controller, alice, asAlice, asMember, asStranger, readTitles, revoke }
}

describe('KnowledgeController Memory Explorer RPCs', () => {
  it('rejects unauthenticated callers on Memory Explorer methods', async () => {
    const { controller, asStranger } = await createHostFixture()
    await expect(asStranger(signal => controller.listMemories({}, signal)))
      .rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
  })

  it.each(['member', 'guest'] as const)('keeps the owner\'s personal and unattributed records from another %s', async (role) => {
    const { ctx, controller, asAlice, asMember, alice, memory, resident, spaceId } = await createHostFixture()
    ctx.provide('sessions', { list: () => [{ id: brandString<SessionId>('ses-owner-local') }] } as never)
    const remember = (statement: string, scope: MemoryScope) => memory.remember({
      resident: resident.id, scope, statement, entities: [], trust: 'internal', validFrom: new Date(),
      source: { session: brandString<SessionId>('ses-owner-local'), seq: 1 },
    })
    await remember('Owner personal preference', { layer: 'global', id: alice.principalId })
    await remember('Unattributed personal preference', { layer: 'global', id: 'default' })
    await remember('Local conversation note', { layer: 'session', id: 'ses-owner-local' })
    await remember('Shared Space fact', { layer: 'space', id: spaceId })
    const statements = async (as: typeof asAlice) =>
      (await as(signal => controller.listMemories({}, signal))).facts.map(fact => fact.statement).sort()

    await expect(statements(asAlice)).resolves.toEqual(
      ['Local conversation note', 'Owner personal preference', 'Shared Space fact', 'Unattributed personal preference'])
    await expect(statements(await asMember('Bob', role))).resolves.toEqual(['Shared Space fact'])
  })

  it('forwards browsing filters before pagination and rejects malformed paused inclusion', async () => {
    const { controller, asAlice, memory } = await createHostFixture()
    const list = vi.spyOn(memory, 'listFacts')
    const sync = vi.spyOn(memory, 'backfillWorkspaceMemory')
    await asAlice(signal => controller.listMemories({ includePaused: false, kinds: ['preference'], trust: 'verified', pinnedOnly: true, limit: 150, lite: true }, signal))
    expect(sync).not.toHaveBeenCalled()
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ includePaused: false, kinds: ['preference'], trust: 'verified', pinnedOnly: true, limit: 150 }))
    await expect(asAlice(signal => controller.listMemories({ includePaused: 'false' } as never, signal)))
      .rejects.toMatchObject({ code: 'knowledge/bad-request' })
  })

  it('sends the summaries with a first page only, and says nothing when they cannot be read', async () => {
    const { ctx, controller, asAlice } = await createHostFixture()
    const listMentalModels = vi.fn(async () => [])
    ctx.provide('memoryEngine', { listMentalModels, listConflicts: async () => [], listProceduralSkills: async () => [] } as never)
    await expect(asAlice(signal => controller.listMemories({ lite: true }, signal))).resolves.toMatchObject({ mentalModels: [] })
    const next = await asAlice(signal => controller.listMemories({ lite: true, after: FactId('fact-1') }, signal))
    expect(next.mentalModels).toBeUndefined()
    expect(listMentalModels).toHaveBeenCalledOnce()
    listMentalModels.mockRejectedValueOnce(new Error('busy'))
    const without = await asAlice(signal => controller.listMemories({ lite: true }, signal))
    expect(without.mentalModels).toBeUndefined()
    expect(without.facts).toEqual([])
  })

  it('keeps manually entered memories independent of the first visible conversation', async () => {
    const { controller, asAlice, readTitles } = await createHostFixture()
    for (const statement of ['First note', 'Second note']) {
      await asAlice(signal => controller.createMemory({ statement, layer: 'project', kind: 'fact', entities: [] }, signal))
    }
    const { facts } = await asAlice(signal => controller.listMemories({ lite: true }, signal))
    expect(facts).toHaveLength(2)
    expect(new Set(facts.map(fact => fact.sourceSessionId)).size).toBe(2)
    expect(facts.every(fact => fact.sourceSessionId.startsWith('explorer:'))).toBe(true)
    expect(readTitles).not.toHaveBeenCalled()
  })

  it('resolves only readable conversation titles and preserves fact continuation cursors', async () => {
    const { controller, asAlice, memory, resident, spaceId, readTitles } = await createHostFixture()
    await memory.remember({
      resident: resident.id, scope: { layer: 'project', id: spaceId }, statement: 'A named conversation memory', entities: [],
      source: { session: brandString<SessionId>('ses-alice-1'), seq: 1 }, validFrom: new Date(), trust: 'internal',
    })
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
    const { controller, asAlice, memory, resident, spaceId, readTitles, revoke } = await createHostFixture()
    await memory.remember({
      resident: resident.id, scope: { layer: 'project', id: spaceId }, statement: 'A private memory', entities: [],
      source: { session: brandString<SessionId>('ses-alice-1'), seq: 1 }, validFrom: new Date(), trust: 'internal',
    })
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
    const { ctx, controller, asAlice, memory, resident, spaceId, readTitles } = await createHostFixture()
    await memory.remember({
      resident: resident.id, scope: { layer: 'project', id: spaceId }, statement: 'A visible memory', entities: [],
      source: { session: brandString<SessionId>('ses-alice-1'), seq: 1 }, validFrom: new Date(), trust: 'internal',
    })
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

  it('gives up on a conversation listing that never answers, and lists again for the next request', async () => {
    const { ctx, controller, asAlice } = await createHostFixture()
    const listSessions = vi.fn(() => new Promise<never>(() => {}))
    Object.assign(ctx.sessionQuery, { listSessions })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (const attempts of [1, 2]) {
        const read = asAlice(signal => controller.listMemories({ layer: 'all' }, signal))
        await vi.advanceTimersByTimeAsync(10_000)
        await read
        expect(listSessions).toHaveBeenCalledTimes(attempts)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('limits a traceRecall by the context window of the default model, as a conversation does', async () => {
    const { ctx, controller, memory, asAlice } = await createHostFixture()
    const recallTokenBudget = vi.fn((contextWindow?: number) => contextWindow === undefined ? 2000 : contextWindow / 100)
    Object.assign(memory, { recallTokenBudget })
    const trace = () => asAlice(signal => controller.traceRecall({ query: 'Atlas' }, signal))
    expect((await trace()).tokenBudgetMax).toBe(2000)

    const resolveModelInfo = vi.fn(async () => ({ context: { contextWindow: 400_000 } }))
    ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'acme', model: 'large' }) } as never)
    ctx.provide('llm', { resolveModelInfo } as never)
    expect((await trace()).tokenBudgetMax).toBe(4000)
    expect(resolveModelInfo).toHaveBeenCalledWith('acme', 'large', expect.any(AbortSignal))

    resolveModelInfo.mockRejectedValue(new Error('no such model'))
    expect((await trace()).tokenBudgetMax).toBe(2000)
  })

  it('keeps traceRecall to the one chosen scope, with and without the engine', async () => {
    const { ctx, controller, memory, resident, spaceId, asAlice } = await createHostFixture()
    for (const [scope, statement] of [
      [{ layer: 'agent', id: String(resident.id) }, 'Atlas agent note.'],
      [{ layer: 'space', id: spaceId }, 'Atlas space note.'],
    ] as const) {
      await memory.remember({
        resident: resident.id, scope, statement, entities: ['Atlas'], validFrom: new Date('2026-11-03T00:00:00Z'),
        source: { session: brandString<SessionId>('ses-alice-1'), seq: 1 }, trust: 'internal',
      })
    }
    const request = { query: 'Atlas note', layer: 'space' as const, scopeId: spaceId }
    const plain = await asAlice(signal => controller.traceRecall(request, signal))
    expect(plain.scopesSearched).toEqual([{ layer: 'space', id: spaceId }])
    expect(plain.scoreBreakdown.map(item => item.statement)).toEqual(['Atlas space note.'])
    const hinted = await asAlice(signal => controller.traceRecall({ ...request, entities: ['Atlas'] }, signal))
    expect(hinted.scoreBreakdown.map(item => item.statement)).toEqual(['Atlas space note.'])
    const wholeLayer = await asAlice(signal => controller.traceRecall({ query: 'Atlas note', layer: 'space', entities: ['Atlas'] }, signal))
    expect(wholeLayer.scoreBreakdown.map(item => item.statement)).toEqual(['Atlas space note.'])

    const searchWithEvidenceGaps = vi.fn(async (_resident: unknown, _request: unknown) => {
      throw new Error('captured')
    })
    ctx.provide('memoryEngine', { searchWithEvidenceGaps } as never)
    await expect(asAlice(signal => controller.traceRecall(request, signal))).rejects.toThrow()
    expect(searchWithEvidenceGaps.mock.calls[0]?.[1]).toMatchObject({ scopes: [{ layer: 'space', id: spaceId }] })

    await expect(asAlice(signal => controller.traceRecall({ ...request, scopeId: 'someone-else' }, signal)))
      .rejects.toMatchObject({ code: 'knowledge/not-found' })
    await expect(asAlice(signal => controller.traceRecall({ query: 'Atlas', scopeId: spaceId }, signal)))
      .rejects.toMatchObject({ code: 'knowledge/bad-request' })
    expect(searchWithEvidenceGaps).toHaveBeenCalledTimes(1)
  })

  it('rejects a governance resolution that is not an object', async () => {
    const { controller, asAlice } = await createHostFixture()
    await expect(asAlice(signal => controller.resolveGovernance('gov-1' as never, signal)))
      .rejects.toMatchObject({ code: 'knowledge/bad-request' })
  })

  it('returns the versions of a remembered fact', async () => {
    const { controller, asAlice, memory, spaceId } = await createHostFixture()
    const factId = 'fact-kept'
    vi.spyOn(memory, 'getFactHistory').mockResolvedValue({
      factId: FactId(factId),
      versions: [{
        id: FactId(factId), statement: 'Atlas ships weekly.', entities: [], scope: { layer: 'space', id: spaceId }, kind: 'fact',
        trust: 'verified', pinned: false, accessCount: 0, validFrom: new Date('2026-11-01T00:00:00Z'),
        source: { session: brandString<SessionId>('ses-alice-1'), seq: 1 },
      } as never],
    })
    const history = await asAlice(signal => controller.getFactHistory({ factId }, signal))
    expect(history.versions.map(version => version.statement)).toEqual(['Atlas ships weekly.'])
  })

  it('labels the agents of this Space by persona page or record name, and leaves out an unknown Space title', async () => {
    const { ctx, controller, asAlice, resident, spaceId } = await createHostFixture()
    const agent = `agent:${resident.id}`
    const names = async () => (await asAlice(signal => controller.listMemories({}, signal))).scopeNames
    expect(await names()).toMatchObject({ [`space:${spaceId}`]: 'Orsus HQ', [agent]: 'Persona' })
    const listed = ctx.residents.list()
    const list = vi.spyOn(ctx.residents, 'list')
    list.mockReturnValue(listed.map(item => ({ ...item, state: 'archived' as const })))
    expect(await names()).not.toHaveProperty(agent)
    list.mockRestore()
    vi.spyOn(ctx.spaceRegistry, 'getPage').mockReturnValue(undefined)
    vi.spyOn(ctx.spaceRegistry, 'getSpace').mockReturnValue(undefined)
    const unnamed = await names()
    expect(unnamed).toMatchObject({ [agent]: resident.name })
    expect(unnamed).not.toHaveProperty(`space:${spaceId}`)
  })

  it('names the projects the asker may read, and the Space for work outside any project', async () => {
    const { ctx, controller, asAlice, spaceId } = await createHostFixture()
    const project = await ctx.spaceRegistry.applyProject({
      spaceId, actorId: 'owner', requestId: 'named-project', action: 'create', project: { title: 'Launch' },
    })
    const names = async () => (await asAlice(signal => controller.listMemories({}, signal))).scopeNames
    expect(await names()).toMatchObject({
      [`project:${project.projectId}`]: 'Launch', [`project:${spaceId}`]: 'Orsus HQ', 'project:default': 'Orsus HQ',
    })
    const listProjects = vi.spyOn(ctx.spaceRegistry, 'listProjects').mockReturnValue([])
    expect(await names()).not.toHaveProperty(`project:${project.projectId}`)
    expect(listProjects).toHaveBeenCalledWith(spaceId, expect.not.stringMatching(/^owner$/u))
  })

  it('reports engine status without backup files for a database that has no local path', async () => {
    const { ctx, controller, asAlice } = await createHostFixture()
    const getEngineStatus = vi.fn(async () => ({
      storageMode: 'postgres', postgresConfigured: true,
      llm: { configured: false, availableModels: [], roleOverrides: {}, offlineFallbackActive: false },
      localModel: { tier: 'tier0_bm25', diskMb: 0, ramMb: 0, maxRecommendedDiskMb: 1, maxRecommendedRamMb: 1, lowRamProtected: false, state: 'ready' },
      doctor: { status: 'ready', checkedAt: '2026-11-05T00:00:00.000Z', database: { ready: true, detail: '' }, models: { ready: true, detail: '' }, indexes: { ready: true, detail: '' } },
    }))
    ctx.provide('memoryEngine', { getEngineStatus } as never)
    const status = await asAlice(signal => controller.getEngineStatus({}, signal))
    expect(status.storageMode).toBe('postgres')
    expect(status).not.toHaveProperty('backups')
  })

  it('rejects malformed requests with knowledge/bad-request and does not swallow invalid episode graph relations', async () => {
    const { controller, memory, asAlice } = await createHostFixture()
    await expect(asAlice(signal => controller.createMemory({
      statement: '   ',
      layer: 'project',
      kind: 'fact',
      entities: [],
    }, signal))).rejects.toBeInstanceOf(RemoteError)

    vi.spyOn(memory, 'recordEdge').mockRejectedValueOnce(
      new MemoryError('memory: invalid relation', 'MEMORY_INVALID_REQUEST'),
    )
    await expect(asAlice(signal => controller.createMemory({
      statement: 'Incident postmortem completed.',
      layer: 'session',
      kind: 'episode',
      entities: ['Incident'],
      relationSource: 'Incident',
      relationName: 'caused_by',
      relationTarget: 'Deploy',
    }, signal))).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    const afterFailedEpisode = await asAlice(signal => controller.listMemories({ layer: 'all' }, signal))
    expect(afterFailedEpisode.episodes).toHaveLength(0)
  })

  it('populates 5 Sovereign Vaults, communities, pauseMemory, and resolveGovernance', async () => {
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
    expect('lifecycleEvents' in snap).toBe(false)

    await expect(asAlice(signal => controller.resolveGovernance({ itemId: 'conflict:gov-1', action: 'keep-both' }, signal))).rejects.toThrow()
    const resolved = await asAlice(signal => controller.resolveGovernance({ itemId: 'gov-1', action: 'approve' }, signal))
    expect(resolved.ok).toBe(true)
    expect(resolved.factId).toBeDefined()
    expect(resident.id).toBeDefined()
  })

  it('shows a cleared Space profile ahead of a more frequent imported fallback and synthesized summaries', async () => {
    const { controller, asAlice, memory, resident, spaceId } = await createHostFixture()
    const updatedAt = '2026-01-01T00:00:00.000Z'
    vi.spyOn(memory, 'listEntitySummaries').mockResolvedValue([
      { scopeId: 'default', entityName: 'Atlas', entityType: 'concept', summary: 'Imported', mentionCount: 32, updatedAt },
      { scopeId: spaceId, entityName: 'Atlas', entityType: 'project', summary: '', mentionCount: 1, updatedAt },
    ])
    await memory.remember({
      resident: resident.id, scope: { layer: 'space', id: spaceId }, statement: 'Older narrative', trust: 'verified',
      entities: ['Atlas', ...Array.from({ length: 130 }, (_, index) => `Topic ${index}`)],
      source: { session: brandString<SessionId>('ses-alice-1'), seq: 1 }, validFrom: new Date('2026-11-03T00:00:00Z'),
    })
    const { entitySummaries } = await asAlice(signal => controller.listMemories({}, signal))
    expect(entitySummaries).toHaveLength(120)
    expect(entitySummaries?.[0]).toMatchObject({ entityName: 'Atlas', summary: '', entityType: 'project' })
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
    const cleared = await asAlice(signal => controller.updateEntityProfile({ entityName: 'Atlas', summary: '' }, signal))
    expect(cleared.summary).toBe('')

    const merged = await asAlice(signal => controller.mergeEntities({
      canonicalName: 'Atlas',
      aliasNames: ['Atlas Platform'],
    }, signal))
    expect(merged.ok).toBe(true)

    const sync = vi.spyOn(memory, 'backfillWorkspaceMemory')
    await asAlice(signal => controller.triggerBackfill({ force: false }, signal))
    const options = sync.mock.calls[0]?.[0]
    expect(options?.spaceId).toBe(spaceId)
    expect(options?.authorize).toBeTypeOf('function')
    expect(options?.sources).toBeDefined()
    expect(options?.signal).toBeInstanceOf(AbortSignal)

    const readHistory = vi.spyOn(memory, 'getFactHistory')
    const history = await asAlice(signal => controller.getFactHistory({ factId: id1 }, signal))
    expect(history.factId).toBe(id1)
    expect(readHistory.mock.calls[0]?.[2]).toEqual(expect.arrayContaining([{ layer: 'project', id: spaceId }]))

    const exportedJson = await asAlice(signal => controller.exportMemories({ format: 'json' }, signal))
    expect(exportedJson.format).toBe('json')
    expect(exportedJson.filename).toMatch(/^orsus-memory-.*\.json$/u)
    const today = new Date()
    const localDay = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map(part => String(part).padStart(2, '0')).join('-')
    expect(exportedJson.filename).toBe(`orsus-memory-${localDay}.json`)
    expect(exportedJson.factCount).toBeGreaterThanOrEqual(2)
    expect(exportedJson.content).toContain('Atlas deploys on Cloudflare Workers.')

    const exportedMd = await asAlice(signal => controller.exportMemories({ format: 'markdown' }, signal))
    expect(exportedMd.format).toBe('markdown')
    expect(exportedMd.filename).toMatch(/^orsus-memory-.*\.md$/u)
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

  it('publishes exact timed history and preserves an empty result after revocation', async () => {
    const { ctx, controller, memory, spaceId, asAlice } = await createHostFixture()
    const first = await asAlice(signal => controller.createMemory({
      statement: 'Gauge is on shelf C.', layer: 'project', kind: 'fact', entities: ['Gauge'],
    }, signal))
    const factId = first.factId
    if (factId === undefined) throw new Error('Expected an existing legacy fact for the timed read')
    const validAt = '2026-01-20T00:00:00.000Z'
    const early = '2026-02-15T00:00:00.000Z'
    const late = '2026-04-01T00:00:00.000Z'
    const known = '2026-03-01T00:00:00.000Z'
    const ask = (recordedAt: string) => asAlice(signal => controller.getFactHistory({ factId, validAt, recordedAt }, signal))
    await expect(ask(early)).rejects.toMatchObject({ code: 'knowledge/unavailable' })

    let revoked = false
    const read = vi.fn<OrsusMemoryEngineService['getBitemporalHistory']>(async (_owner, id, options) => {
      const beforeChange = options?.recordedAt === early
      return {
        factId: id,
        versions: revoked && !beforeChange ? [] : [{
          factId: id,
          revision: beforeChange ? 1 : 2,
          statement: 'Gauge is on shelf C.',
          subjectId: 'Gauge',
          predicate: 'storage',
          scope: { layer: 'project', id: spaceId },
          epistemicKind: 'reported_fact',
          epistemicStatus: 'supported',
          retentionStatus: 'active',
          validFrom: '2026-01-01T00:00:00.000Z',
          validTo: beforeChange ? null : '2026-02-01T00:00:00.000Z',
          recordedFrom: beforeChange ? '2026-01-05T00:00:00.000Z' : known,
          recordedTo: beforeChange ? known : null,
          supersedesFactId: null,
          mandatoryConstraint: false,
          sourceCitations: [],
        }],
        sourceObservations: [],
      }
    })
    ctx.provide('memoryEngine', { getBitemporalHistory: read })
    const legacyHistory = vi.spyOn(memory, 'getFactHistory')
    const before = await ask(early)
    const after = await ask(late)
    revoked = true
    const afterForget = await ask(late)
    expect(legacyHistory).not.toHaveBeenCalled()
    const scopes = read.mock.calls[0]?.[2]?.scopes
    expect(scopes).toContainEqual({ layer: 'project', id: spaceId })
    expect(read.mock.calls.map(([, id, options]) => [id, options])).toEqual(
      [early, late, late].map(recordedAt => [factId, { validAt, recordedAt, scopes, includeLineage: true }]),
    )
    const recorded = await readFile(new URL('./expected/timed-fact-history.json', import.meta.url), 'utf8')
    const expected: unknown = JSON.parse(recorded.replaceAll('__SPACE_ID__', spaceId).replaceAll('__FACT_ID__', factId))
    const response: unknown = JSON.parse(JSON.stringify({ before, after, afterForget }))
    expect(response).toEqual(expected)
  })

  it('verifies an unverified fact that a person corrects, and leaves a verified one as it is', async () => {
    const { ctx, controller, asAlice, memory, spaceId } = await createHostFixture()
    const scope = { layer: 'project' as const, id: spaceId }
    let trust: 'untrusted' | 'verified' = 'untrusted'
    ctx.provide('memoryEngine', { getBitemporalHistory: (async (_owner, id) => ({
      factId: id, sourceObservations: [],
      versions: [{
        factId: id, revision: 1, statement: 'Launch is in May.', subjectId: 'Launch', predicate: 'date', scope, trust,
        epistemicKind: 'reported_fact', epistemicStatus: 'supported', retentionStatus: 'active',
        validFrom: '2026-01-01T00:00:00.000Z', validTo: null, recordedFrom: '2026-01-01T00:00:00.000Z', recordedTo: null,
        supersedesFactId: null, mandatoryConstraint: false, sourceCitations: [],
      }],
    })) satisfies OrsusMemoryEngineService['getBitemporalHistory'] })
    const update = vi.spyOn(memory, 'updateFact').mockResolvedValue(FactId('corrected'))
    const confirm = vi.spyOn(memory, 'confirmFact').mockResolvedValue(FactId('verified'))
    const correct = () => asAlice(signal => controller.updateMemory({ factId: 'fact-1', statement: 'Launch is in June.' }, signal))
    expect(await correct()).toEqual({ ok: true, factId: 'verified' })
    expect(confirm.mock.calls[0]?.[1]).toBe('corrected')
    trust = 'verified'
    expect(await correct()).toEqual({ ok: true, factId: 'corrected' })
    expect(update).toHaveBeenCalledTimes(2)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('refuses to report working storage or completed settings without an engine', async () => {
    const { controller, asAlice } = await createHostFixture()
    await expect(asAlice(signal => controller.getEngineStatus({}, signal))).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    await expect(asAlice(signal => controller.getLocalModelStatus({}, signal))).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    await expect(asAlice(signal => controller.runEngineDoctor({}, signal))).rejects.toMatchObject({ code: 'knowledge/unavailable' })
    await expect(asAlice(signal => controller.updateEngineSettings({ storageMode: 'embedded' }, signal)))
      .rejects.toMatchObject({ code: 'knowledge/unavailable' })
    await expect(asAlice(signal => controller.manageLocalModel({ action: 'download' }, signal)))
      .rejects.toMatchObject({ code: 'knowledge/unavailable' })
  })

  it('does not simulate verification, delete every pack, or claim cancellation on an older provider', async () => {
    const { controller, asAlice, ctx } = await createHostFixture()
    const unloadLocalModelPack = vi.fn()
    const runDoctor = vi.fn()
    ctx.provide('memoryEngine', { unloadLocalModelPack, runDoctor, getEngineStatus: vi.fn() } as never)
    for (const action of ['verify', 'remove-pack', 'cancel-reindex'] as const) {
      await expect(asAlice(signal => controller.manageLocalModel({ action, tier: 'tier1_eco' }, signal)))
        .rejects.toMatchObject({ code: 'knowledge/unavailable' })
    }
    expect(unloadLocalModelPack).not.toHaveBeenCalled()
    expect(runDoctor).not.toHaveBeenCalled()
  })

  it('delegates bitemporal As-Of, conflicts/skills review, MemR3 gaps, D_closure deletion, and zero-API-key settings to ctx.memoryEngine', async () => {
    const { ctx, spaceId, asAlice, memory } = await createHostFixture()
    const engineStatus = {
      storageMode: 'embedded' as const,
      embeddedPath: 'memory/orsus-memory.sqlite',
      postgresConfigured: false,
      llm: {
        configured: true,
        defaultProvider: 'gemini',
        defaultModel: 'gemini-3.5-flash',
        availableModels: [{ provider: 'gemini', model: 'gemini-3.5-flash' }],
        roleOverrides: {},
        offlineFallbackActive: false,
      },
      localModel: {
        tier: 'tier0_bm25' as const,
        diskMb: 0,
        ramMb: 0,
        maxRecommendedDiskMb: 600,
        maxRecommendedRamMb: 1024,
        lowRamProtected: false,
        state: 'ready' as const,
      },
      doctor: {
        status: 'ready' as const,
        checkedAt: '2026-12-09T12:00:00.000Z',
        database: { ready: true, detail: 'Embedded SQLite ready' },
        models: { ready: true, detail: 'Tier 0 BM25 ready' },
        indexes: { ready: true, detail: 'FTS5 ready' },
      },
      experimental: {
        fsrsAffectRanking: false,
        graphPprEnabled: true,
        bitemporalViewEnabled: true,
      },
    }
    const resolveConflictSpy = vi.fn<OrsusMemoryEngineService['resolveConflict']>(async (_resident, req) => ({
      ok: true as const,
      factId: req.targetFactId,
    }))
    const reviewSkillSpy = vi.fn<OrsusMemoryEngineService['reviewProceduralSkill']>(async (_resident, req) => ({
      ok: true as const,
      procedureId: req.procedureId,
      validationStatus: req.decision === 'approve' ? 'in_use' as const : 'deprecated' as const,
    }))
    const mockEngine: OrsusMemoryEngineService = {
      getBitemporalHistory: vi.fn<OrsusMemoryEngineService['getBitemporalHistory']>(async (_resident, factId) => ({
        factId,
        versions: [{
          factId,
          revision: 2,
          statement: 'Orsus runs embedded SQLite by default.',
          subjectId: 'Orsus',
          predicate: 'storage',
          scope: { layer: 'project', id: spaceId },
          epistemicKind: 'observed_fact',
          epistemicStatus: 'supported',
          retentionStatus: 'active',
          validFrom: '2026-12-01T00:00:00.000Z',
          validTo: null,
          recordedFrom: '2026-12-01T00:01:00.000Z',
          recordedTo: null,
          supersedesFactId: null,
          mandatoryConstraint: true,
          sourceCitations: [{ ref: 'arch', excerpt: 'Zero-Docker default.' }],
        }],
        sourceObservations: [{
          observationId: 'obs-1',
          sessionId: 'ses-1',
          speakerRole: 'user',
          content: 'Use embedded SQLite by default.',
          eventTime: '2026-12-01T00:00:00.000Z',
          receivedAt: '2026-12-01T00:01:00.000Z',
        }],
      })),
      queryFactsAsOf: vi.fn<OrsusMemoryEngineService['queryFactsAsOf']>(async (_resident, opts) => ({
        validAt: opts.validAt,
        recordedAt: opts.recordedAt ?? opts.validAt,
        facts: [{
          factId: 'fact-asof-1',
          revision: 1,
          statement: 'Historical Orsus storage fact.',
          subjectId: 'Orsus',
          predicate: 'storage',
          scope: { layer: 'project', id: spaceId },
          epistemicKind: 'observed_fact',
          epistemicStatus: 'supported',
          retentionStatus: 'active',
          validFrom: '2026-11-01T00:00:00.000Z',
          validTo: '2026-12-01T00:00:00.000Z',
          recordedFrom: '2026-11-01T00:05:00.000Z',
          recordedTo: null,
          supersedesFactId: null,
          mandatoryConstraint: false,
          sourceCitations: [],
        }],
      })),
      listConflicts: vi.fn<OrsusMemoryEngineService['listConflicts']>(async () => [{
        id: 'c1',
        targetFactId: 'fact-conflict-1',
        existingFactId: 'fact-conflict-2',
        slotKey: 'orsus:region',
        subjectId: 'Orsus',
        predicate: 'region',
        scope: { layer: 'space', id: spaceId },
        epistemicStatus: 'disputed',
        existingStatement: 'Orsus uses us-west.',
        existingRecordedAt: '2026-11-02T00:00:00.000Z',
        existingCitations: [{ ref: 'minutes', excerpt: 'Region chosen.' }],
        candidateStatement: 'Orsus uses eu-central.',
        competingFactIds: ['fact-conflict-1', 'fact-conflict-2'],
        sourceCitations: [{ ref: 'ops', excerpt: 'Region update.' }],
        createdAt: '2026-12-05T00:00:00.000Z',
      }]),
      resolveConflict: resolveConflictSpy,
      listProceduralSkills: vi.fn<OrsusMemoryEngineService['listProceduralSkills']>(async () => [{
        procedureId: 'proc-1',
        revision: 1,
        goalType: 'Verify release tarball',
        scope: { layer: 'project', id: spaceId },
        preconditions: ['Build clean'],
        steps: ['Run pack', 'Run smoke'],
        postconditions: ['Zero missing externals'],
        failureSignals: [],
        recovery: [],
        environmentFingerprint: 'node-22',
        validationStatus: 'candidate',
        validatedByPrincipalId: null,
        supportRunsCount: 2,
        counterexamplesCount: 0,
        sourceCitations: [{ ref: 'ci', excerpt: 'Verified in CI.' }],
        createdAt: '2026-12-05T00:00:00.000Z',
        updatedAt: '2026-12-05T00:00:00.000Z',
      }]),
      reviewProceduralSkill: reviewSkillSpy,
      searchWithEvidenceGaps: vi.fn<OrsusMemoryEngineService['searchWithEvidenceGaps']>(async (_resident, req) => ({
        query: req.query,
        answer: 'Orsus runs embedded SQLite by default.',
        candidates: [{
          memoryVersionId: 'fact-asof-1:1',
          objectId: 'fact-asof-1',
          objectKind: 'fact' as const,
          text: 'Orsus runs embedded SQLite by default.',
          scope: { layer: 'project' as const, id: spaceId },
          epistemicStatus: 'supported' as const,
          validFrom: '2026-12-01T00:00:00.000Z',
          validTo: null,
          recordedFrom: '2026-12-01T00:01:00.000Z',
          score: 0.95,
          sourceCitations: [],
        }],
        counterEvidence: [],
        unresolvedGaps: ['Backup encryption rotation schedule is unknown.'],
        chronologicalChains: [],
        degraded: false,
        degradedChannels: [],
        abstentionRequired: false,
        tokenBudgetUsed: 24,
        tokenBudgetMax: req.tokenBudget ?? 1200,
        durationMs: 3,
      })),
      listDeletionReceipts: vi.fn<NonNullable<OrsusMemoryEngineService['listDeletionReceipts']>>(async () => {
        const record = {
          deletionEpoch: 7, purgedFactsCount: 1, purgedEpisodesCount: 0, purgedChunksCount: 0, purgedEdgesCount: 0,
          purgedObservationsCount: 0, revalidatedSurvivorsCount: 0,
        }
        // A restore records the same fact again; the first deletion is the one shown.
        return [
          { ...record, deletionReceiptId: 'del-replay', completedAt: '2026-12-10T00:00:00.000Z', factIds: ['gone'] },
          { ...record, deletionReceiptId: 'del-first', completedAt: '2026-12-09T00:00:00.000Z', factIds: ['gone'] },
        ]
      }),
      forgetWithClosure: vi.fn<OrsusMemoryEngineService['forgetWithClosure']>(async () => ({
        deletionReceiptId: 'del-1',
        deletionEpoch: 7,
        readBarrierActive: false,
        purgedFactsCount: 2,
        purgedEpisodesCount: 1,
        purgedChunksCount: 4,
        purgedEdgesCount: 1,
        purgedObservationsCount: 2,
        revalidatedFactIds: ['fact-survivor-1'],
        purgedProjections: ['facts', 'episodes', 'chunks', 'bm25', 'graph'],
        backupRetentionNotice: 'Local store purged; backups expire per retention policy.',
        completedAt: '2026-12-09T12:00:00.000Z',
      })),
      getEngineStatus: vi.fn<OrsusMemoryEngineService['getEngineStatus']>(async () => engineStatus),
      updateEngineSettings: vi.fn<OrsusMemoryEngineService['updateEngineSettings']>(async patch => ({
        ...engineStatus,
        storageMode: patch.storageMode ?? engineStatus.storageMode,
        experimental: {
          ...engineStatus.experimental,
          ...(patch.experimental ?? {}),
        },
      })),
      testPostgresConnection: vi.fn<OrsusMemoryEngineService['testPostgresConnection']>(async () => ({
        ok: true,
        latencyMs: 8,
        detail: 'Connected',
      })),
      downloadLocalModelPack: vi.fn<NonNullable<OrsusMemoryEngineService['downloadLocalModelPack']>>(async () => ({
        ...engineStatus,
        localModel: { ...engineStatus.localModel, tier: 'tier1_local_pack' as const, state: 'ready' as const, diskMb: 395, ramMb: 512 },
      })),
      unloadLocalModelPack: vi.fn<NonNullable<OrsusMemoryEngineService['unloadLocalModelPack']>>(async () => engineStatus),
      runDoctor: vi.fn<NonNullable<OrsusMemoryEngineService['runDoctor']>>(async () => engineStatus.doctor),
    }

    ctx.provide('memoryEngine', mockEngine)
    const controller = ctx.knowledgePage

    const list = vi.spyOn(memory, 'listFacts').mockResolvedValueOnce({ items: [{
      id: FactId('fact-asof-1'), scope: { layer: 'project', id: spaceId },
      statement: 'Historical Orsus storage fact.', entities: ['Orsus'], trust: 'verified',
      validFrom: new Date('2026-11-01T00:00:00.000Z'), recordedFrom: new Date('2026-11-01T00:05:00.000Z'),
      source: { session: brandString<SessionId>('ses-alice-1'), seq: 1 },
    }] })
    const historicalQuery = vi.spyOn(mockEngine, 'queryFactsAsOf')
    const asOfList = await asAlice(signal => controller.listMemories({
      asOf: '2026-11-15T00:00:00.000Z',
    }, signal))
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ asOf: new Date('2026-11-15T00:00:00.000Z') }))
    expect(historicalQuery).not.toHaveBeenCalled()
    expect(asOfList.facts[0]?.statement).toBe('Historical Orsus storage fact.')
    expect(asOfList.facts[0]?.recordedFrom).toBe('2026-11-01T00:05:00.000Z')
    expect(asOfList.governanceQueue?.some(i => i.kind === 'disputed-fact')).toBe(true)
    expect(asOfList.governanceQueue?.some(i => i.kind === 'skill-contract')).toBe(true)

    expect(asOfList.governanceQueue?.find(i => i.id === 'conflict:fact-conflict-1')).toMatchObject({
      existingRecordedAt: '2026-11-02T00:00:00.000Z',
      existingCitations: [{ ref: 'minutes', excerpt: 'Region chosen.' }],
    })

    const settled = async (action: 'approve' | 'keep-existing' | 'keep-both' | 'reject') => {
      await asAlice(signal => controller.resolveGovernance({ itemId: 'conflict:fact-conflict-1', action }, signal))
      return resolveConflictSpy.mock.lastCall?.[1]
    }
    expect(await settled('approve')).toMatchObject({ resolution: 'keep_fact', targetFactId: 'fact-conflict-1' })
    expect(await settled('keep-existing')).toMatchObject({ resolution: 'keep_fact', targetFactId: 'fact-conflict-2' })
    expect(await settled('reject')).toMatchObject({ resolution: 'invalidate_fact', targetFactId: 'fact-conflict-1' })
    expect(await settled('keep-both')).toMatchObject({ resolution: 'keep_both', targetFactId: 'fact-conflict-1' })
    await expect(asAlice(signal => controller.resolveGovernance({ itemId: 'skill:proc-1', action: 'keep-both' }, signal))).rejects.toThrow()
    await asAlice(signal => controller.resolveGovernance({ itemId: 'conflict:fact-conflict-1', action: 'approve', statement: 'Orsus uses eu-north.' }, signal))
    expect(resolveConflictSpy).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ resolution: 'supersede_with_statement', statement: 'Orsus uses eu-north.' }))
    await expect(asAlice(signal => controller.resolveGovernance({ itemId: 'skill:proc-1', action: 'approve', statement: 'x' }, signal))).rejects.toThrow()
    await expect(asAlice(signal => controller.resolveGovernance({ itemId: 'conflict:fact-conflict-1', action: 'reject', statement: 'x' }, signal))).rejects.toThrow()
    const lite = await asAlice(signal => controller.listMemories({ lite: true }, signal))
    expect(lite.deletionReceipts).toBeUndefined()

    await asAlice(signal => controller.resolveGovernance({ itemId: 'skill:proc-1', action: 'approve' }, signal))
    expect(reviewSkillSpy).toHaveBeenCalled()

    const hist = await asAlice(signal => controller.getFactHistory({ factId: 'fact-asof-1', validAt: '2026-12-02T00:00:00.000Z' }, signal))
    expect(hist.versions[0]?.recordedFrom).toBe('2026-12-01T00:01:00.000Z')
    expect(hist.sourceObservations?.[0]?.content).toContain('embedded SQLite')

    const trace = await asAlice(signal => controller.traceRecall({ query: 'storage and backups' }, signal))
    expect(trace.unresolvedGaps).toEqual(['Backup encryption rotation schedule is unknown.'])
    expect(trace.verifiedEvidenceCount).toBe(1)

    const withForgets = await asAlice(signal => controller.listMemories({}, signal))
    expect(withForgets.deletionReceipts).toEqual([expect.objectContaining({ factId: 'gone', at: '2026-12-09T00:00:00.000Z' })])
    expect(withForgets.deletionReceipts?.[0]?.receipt.deletionReceiptId).toBe('del-first')

    const forgotFact = await asAlice(signal => controller.forgetMemory({ factId: 'fact-asof-1' }, signal))
    expect(forgotFact.deletionReceipt?.purgedFactsCount).toBe(2)
    expect(forgotFact.deletionReceipt?.revalidatedSurvivorsCount).toBe(1)

    const forgotSource = await asAlice(signal => controller.forgetSource({ episodeId: 'ep-1' }, signal))
    expect(forgotSource.deletionReceipt?.purgedEpisodesCount).toBe(1)

    const status = await asAlice(signal => controller.getEngineStatus({}, signal))
    expect(status.llm.defaultModel).toBe('gemini-3.5-flash')

    // Wire validation MUST reject stray apiKey, retired extractionMode, and retired experimental fields
    await expect(
      asAlice(signal => controller.updateEngineSettings({ apiKey: 'forbidden-secret' } as never, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    await expect(
      asAlice(signal => controller.updateEngineSettings({ extractionMode: 'local_only' } as never, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    await expect(
      asAlice(signal => controller.updateEngineSettings({ experimental: { fsrsAffectRanking: true } } as never, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/bad-request' })

    const updated = await asAlice(signal => controller.updateEngineSettings({ storageMode: 'embedded' }, signal))
    expect(updated.storageMode).toBe('embedded')

    const pgTest = await asAlice(signal => controller.testPostgresConnection({ connectionString: 'postgresql://localhost:5439/orsus' }, signal))
    expect(pgTest.ok).toBe(true)

    const localDl = await asAlice(signal => controller.manageLocalModel({ action: 'download' }, signal))
    expect(localDl.localModel.tier).toBe('tier1_local_pack')

    const doc = await asAlice(signal => controller.runEngineDoctor({}, signal))
    expect(doc.status).toBe('ready')
  })

  it('exposes unified settings, token usage, 3-tier local runtime, backup/tombstone restore, doctor repair, and 5-kind Mental Models + Reflect RPCs', async () => {
    const { ctx, spaceId, asAlice } = await createHostFixture()
    let doctorStatus: 'ready' | 'degraded' = 'degraded'
    let llmConfigured = true
    let unusableAnswer = false
    let providerCode: string | undefined

    const makeStatus = () => ({
      storageMode: 'embedded' as const,
      embeddedPath: '/Users/demo/.orsus/agent-memory.sqlite',
      postgresConfigured: false,
      tokenUsage: {
        totalCalls: 9,
        totalPromptTokens: 4200,
        totalCompletionTokens: 950,
        estimatedCostUsd: 0.0042,
      },
      llm: {
        configured: llmConfigured,
        ...(llmConfigured ? { defaultProvider: 'gemini', defaultModel: 'gemini-3.5-flash' } : {}),
        availableModels: llmConfigured ? [{ provider: 'gemini', model: 'gemini-3.5-flash' }] : [],
        roleOverrides: {},
        offlineFallbackActive: false,
      },
      localModel: {
        tier: 'tier0_bm25' as const,
        hardwareTier: 'tier0_zero_download' as const,
        state: 'not_downloaded' as const,
        diskMb: 0,
        ramMb: 0,
        maxRecommendedDiskMb: 420,
        maxRecommendedRamMb: 600,
        lowRamProtected: false,
        lowDiskProtected: false,
        hostRamGb: 16,
        runtimeSource: 'missing' as const,
        platformSupported: true,
        tiers: [
          { tier: 'tier0_zero_download' as const, diskMb: 0, ramMb: 0, eligible: true, recommended: false, installed: true },
          { tier: 'tier1_eco' as const, diskMb: 420, ramMb: 550, eligible: true, recommended: true, installed: false },
          { tier: 'tier1_balanced' as const, diskMb: 1100, ramMb: 1800, eligible: true, recommended: false, installed: false },
        ],
      },
      doctor: {
        status: doctorStatus,
        database: { ready: true, detail: 'Embedded SQLite ready' },
        models: { ready: llmConfigured, degraded: !llmConfigured, detail: llmConfigured ? 'Orsus LLM ready' : 'LLM_NOT_CONFIGURED' },
        retainFlush: { ready: false, detail: 'Flush failed on db.example.test. postgresql://:private-key@db.example.test/app password=private-key' },
        indexes: { ready: doctorStatus === 'ready', detail: doctorStatus === 'ready' ? 'FTS5 healthy' : 'FTS5 index needs rebuild' },
        ...(doctorStatus === 'degraded' ? { remediationAction: 'reindex_storage' as const } : {}),
        checkedAt: '2026-12-10T00:00:00.000Z',
      },
    })

    const sampleModels = [
      {
        modelId: 'mm-profile-1',
        modelKey: 'scope_profile',
        modelKind: 'profile' as const,
        title: 'Workspace Profile (sessionId=11111111-2222-4333-8444-555555555555)',
        content: 'Orsus defaults to embedded SQLite with unified LLM-native retention.',
        scope: { layer: 'space' as const, id: spaceId },
        sourceFactIds: ['f1', 'f2'],
        sourceObservationIds: ['o1', 'o2', 'o3'],
        version: 2,
        dirty: false,
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        modelId: 'mm-timeline-1',
        modelKey: 'scope_timeline',
        modelKind: 'timeline' as const,
        title: 'Chronological Timeline',
        content: '[2026-12-10] Migrated default storage to embedded SQLite.',
        scope: { layer: 'space' as const, id: spaceId },
        sourceFactIds: ['f1'],
        sourceObservationIds: ['o1'],
        version: 1,
        dirty: false,
        updatedAt: '2026-12-10T10:01:00.000Z',
      },
      {
        modelId: 'mm-topic-1',
        modelKey: 'topic:storage',
        modelKind: 'topic' as const,
        title: 'Storage Architecture MemScene',
        content: 'Prefers embedded SQLite locally; avoids mandatory Docker containers.',
        scope: { layer: 'space' as const, id: spaceId },
        sourceFactIds: ['f1', 'f2'],
        sourceObservationIds: ['o1', 'o2'],
        version: 3,
        dirty: false,
        clusterCount: 4,
        updatedAt: '2026-12-10T10:02:00.000Z',
      },
      {
        modelId: 'mm-env-1',
        modelKey: 'env:orsus-desktop',
        modelKind: 'environment' as const,
        title: 'Orsus Desktop Environment',
        content: 'Open Settings -> Models to bind a default LLM provider before running Reflect.',
        scope: { layer: 'space' as const, id: spaceId },
        sourceFactIds: ['f2'],
        sourceObservationIds: ['o3'],
        version: 1,
        dirty: false,
        updatedAt: '2026-12-10T10:03:00.000Z',
      },
    ]
    const listMentalModelsSpy = vi.fn<NonNullable<OrsusMemoryEngineService['listMentalModels']>>(async (_r, opts) => {
      if (opts?.kind === undefined) return sampleModels
      return sampleModels.filter(item => item.modelKind === opts.kind)
    })
    const triggerReflectSpy = vi.fn<NonNullable<OrsusMemoryEngineService['triggerReflect']>>(async () => {
      if (!llmConfigured) {
        const err = Object.assign(new Error('LLM_NOT_CONFIGURED: configure an Orsus model'), { code: 'LLM_NOT_CONFIGURED' })
        throw err
      }
      if (unusableAnswer) throw Object.assign(new Error('The answer has no summary_text'), { code: 'VALIDATION_FAILED' })
      if (providerCode !== undefined) {
        throw Object.assign(new Error('refused'), { code: 'DEPENDENCY_UNAVAILABLE', details: { provider_code: providerCode } })
      }
      return {
        scope: { layer: 'space' as const, id: spaceId },
        updatedModels: [{ ...sampleModels[0]!, version: 3 }],
      }
    })

    const downloadSpy = vi.fn<NonNullable<OrsusMemoryEngineService['downloadLocalModelPack']>>(async () => ({
      ...makeStatus(),
      localModel: {
        ...makeStatus().localModel,
        tier: 'tier1_local_pack' as const,
        hardwareTier: 'tier1_eco' as const,
        state: 'ready' as const,
        runtimeSource: 'provisioned' as const,
        runtimeReleaseTag: 'b5000',
        diskMb: 420,
        ramMb: 550,
      },
    }))
    const createBackupSpy = vi.fn<NonNullable<OrsusMemoryEngineService['createBackup']>>(async () => ({
      ok: true,
      backupPath: '/tmp/orsus-backups/memory-2026-12-10.sqlite',
      bytes: 16384,
      tombstonesCount: 3,
      createdAt: '2026-12-10T01:00:00.000Z',
      detail: 'Backup created with 3 durable tombstones.',
    }))
    const restoreBackupSpy = vi.fn<NonNullable<OrsusMemoryEngineService['restoreBackup']>>(async req => ({
      ok: true,
      restoredFromPath: req.backupPath,
      factsPurgedByTombstones: 2,
      readBarrierLifted: true,
      restoredAt: '2026-12-10T01:05:00.000Z',
      detail: 'Restored backup and replayed tombstones; 2 deleted facts purged.',
    }))
    const repairSpy = vi.fn<NonNullable<OrsusMemoryEngineService['repairEngine']>>(async () => {
      doctorStatus = 'ready'
      return makeStatus()
    })

    const mockEngine: OrsusMemoryEngineService = {
      getBitemporalHistory: vi.fn<OrsusMemoryEngineService['getBitemporalHistory']>(async (_r, factId) => ({
        factId,
        versions: [],
        sourceObservations: [],
      })),
      queryFactsAsOf: vi.fn<OrsusMemoryEngineService['queryFactsAsOf']>(async (_r, opts) => ({
        validAt: opts.validAt,
        recordedAt: opts.recordedAt ?? opts.validAt,
        facts: [],
      })),
      listConflicts: vi.fn<OrsusMemoryEngineService['listConflicts']>(async () => []),
      resolveConflict: vi.fn<OrsusMemoryEngineService['resolveConflict']>(async (_r, req) => ({
        ok: true as const,
        factId: req.targetFactId,
      })),
      listProceduralSkills: vi.fn<OrsusMemoryEngineService['listProceduralSkills']>(async () => []),
      reviewProceduralSkill: vi.fn<OrsusMemoryEngineService['reviewProceduralSkill']>(async (_r, req) => ({
        ok: true as const,
        procedureId: req.procedureId,
        validationStatus: 'in_use' as const,
      })),
      searchWithEvidenceGaps: vi.fn<OrsusMemoryEngineService['searchWithEvidenceGaps']>(async (_r, req) => ({
        query: req.query,
        answer: '',
        candidates: [],
        counterEvidence: [],
        unresolvedGaps: [],
        chronologicalChains: [],
        degraded: false,
        degradedChannels: [],
        abstentionRequired: false,
        tokenBudgetUsed: 0,
        tokenBudgetMax: req.tokenBudget ?? 1200,
        durationMs: 1,
      })),
      forgetWithClosure: vi.fn<OrsusMemoryEngineService['forgetWithClosure']>(async () => ({
        deletionReceiptId: 'del-noop',
        deletionEpoch: 1,
        readBarrierActive: false,
        purgedFactsCount: 0,
        purgedEpisodesCount: 0,
        purgedChunksCount: 0,
        purgedEdgesCount: 0,
        purgedObservationsCount: 0,
        revalidatedFactIds: [],
        purgedProjections: [],
        backupRetentionNotice: 'Purged.',
        completedAt: '2026-12-10T00:00:00.000Z',
      })),
      getEngineStatus: vi.fn<OrsusMemoryEngineService['getEngineStatus']>(async () => makeStatus()),
      getLocalModelStatus: vi.fn<NonNullable<OrsusMemoryEngineService['getLocalModelStatus']>>(async () => ({
        ...makeStatus().localModel, state: 'downloading', progressPercent: 35,
      })),
      runDoctor: vi.fn<NonNullable<OrsusMemoryEngineService['runDoctor']>>(async () => makeStatus().doctor),
      updateEngineSettings: vi.fn<OrsusMemoryEngineService['updateEngineSettings']>(async () => makeStatus()),
      testPostgresConnection: vi.fn<OrsusMemoryEngineService['testPostgresConnection']>(async () => ({ ok: true, latencyMs: 5, detail: 'OK' })),
      downloadLocalModelPack: downloadSpy,
      createBackup: createBackupSpy,
      restoreBackup: restoreBackupSpy,
      repairEngine: repairSpy,
      listMentalModels: listMentalModelsSpy,
      triggerReflect: triggerReflectSpy,
    }

    ctx.provide('memoryEngine', mockEngine)
    const controller = ctx.knowledgePage

    const statusCheck = vi.spyOn(mockEngine, 'getEngineStatus')
    const diagnostic = vi.spyOn(mockEngine, 'runDoctor')
    const initial = await asAlice(signal => controller.getEngineStatus({}, signal))
    expect(initial.tokenUsage?.totalCalls).toBe(9)
    expect(initial.localModel.tiers?.length).toBe(3)
    expect(initial.doctor.remediationAction).toBe('reindex_storage')
    const progress = await asAlice(signal => controller.getLocalModelStatus({}, signal))
    expect(progress).toMatchObject({ state: 'downloading', progressPercent: 35 })
    expect(statusCheck).toHaveBeenCalledOnce()
    expect(diagnostic).not.toHaveBeenCalled()
    const report = await asAlice(signal => controller.runEngineDoctor({}, signal))
    expect(initial.doctor.retainFlush?.detail).not.toContain('private-key')
    expect(report.retainFlush?.detail).toBe(initial.doctor.retainFlush?.detail)
    expect(report.retainFlush?.detail).toContain('db.example.test')

    // Mental Models list sanitizes raw UUIDs, supports all 5 kinds, and exposes counts + clusterCount
    const listedAll = await asAlice(signal => controller.listMentalModels({}, signal))
    expect(listedAll.models).toHaveLength(4)
    const listedProfile = await asAlice(signal => controller.listMentalModels({ kind: 'profile' }, signal))
    expect(listedProfile.models).toHaveLength(1)
    expect(listedProfile.models[0]?.title).not.toContain('11111111-2222-4333-8444-555555555555')
    expect(listedProfile.models[0]?.sourceFactCount).toBe(2)
    expect(listedProfile.models[0]?.sourceObservationCount).toBe(3)
    const listedTopic = await asAlice(signal => controller.listMentalModels({ kind: 'topic' }, signal))
    expect(listedTopic.models[0]?.clusterCount).toBe(4)
    const listedTimeline = await asAlice(signal => controller.listMentalModels({ kind: 'timeline' }, signal))
    expect(listedTimeline.models[0]?.modelKind).toBe('timeline')
    const listedEnv = await asAlice(signal => controller.listMentalModels({ kind: 'environment' }, signal))
    expect(listedEnv.models[0]?.modelKind).toBe('environment')
    await expect(
      asAlice(signal => controller.listMentalModels({ kind: 'invalid' } as never, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/bad-request' })

    // Trigger Reflect succeeds when LLM configured, and returns llmNotConfigured when unconfigured
    const reflected = await asAlice(signal => controller.triggerReflect({ force: true }, signal))
    expect(reflected.updatedModels[0]?.version).toBe(3)
    llmConfigured = false
    const unconfiguredReflect = await asAlice(signal => controller.triggerReflect({ force: true }, signal))
    expect(unconfiguredReflect.llmNotConfigured).toBe(true)
    expect(unconfiguredReflect.updatedModels).toEqual([])
    llmConfigured = true
    // An answer of the model without the summary format is told apart from a refused request.
    unusableAnswer = true
    expect(await asAlice(signal => controller.triggerReflect({ force: true }, signal))).toEqual({ updatedModels: [], unusableAnswer: true })
    unusableAnswer = false
    providerCode = 'QUOTA'
    expect(await asAlice(signal => controller.triggerReflect({ force: true }, signal))).toEqual({ updatedModels: [], failure: 'quota' })
    providerCode = undefined

    // 3-tier local runtime download passes tier + provisionRuntimeIfMissing; invalid tier rejected
    const downloaded = await asAlice(signal => controller.manageLocalModel({
      action: 'download',
      tier: 'tier1_eco',
      provisionRuntimeIfMissing: true,
    }, signal))
    expect(downloaded.localModel.runtimeSource).toBe('provisioned')
    expect(downloadSpy).toHaveBeenCalledWith({ tier: 'tier1_eco', provisionRuntimeIfMissing: true })
    await expect(
      asAlice(signal => controller.manageLocalModel({ action: 'download', tier: 'tier9_fake' } as never, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/bad-request' })

    // Backup & Tombstone-Safe Restore
    const backup = await asAlice(signal => controller.createBackup({}, signal))
    expect(backup.ok).toBe(true)
    expect(backup.tombstonesCount).toBe(3)
    await expect(
      asAlice(signal => controller.restoreBackup({ backupPath: '   ' }, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    const restored = await asAlice(signal => controller.restoreBackup({
      backupPath: backup.backupPath,
      replayTombstones: true,
    }, signal))
    expect(restored.ok).toBe(true)
    expect(restored.factsPurgedByTombstones).toBe(2)
    expect(restored.readBarrierLifted).toBe(true)

    // Self-healing Doctor repair + invalid action wire rejection
    await expect(
      asAlice(signal => controller.repairEngine({ action: 'drop_everything' } as never, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    const repaired = await asAlice(signal => controller.repairEngine({ action: 'reindex_storage' }, signal))
    expect(repairSpy).toHaveBeenCalledWith({ action: 'reindex_storage' })
    expect(repaired.doctor.status).toBe('ready')
    expect(repaired.doctor.remediationAction).toBeUndefined()
  })

  it('refuses a replacement statement for anything but an approved conflict, and unknown decisions', async () => {
    const { controller, asAlice } = await createHostFixture()
    for (const request of [
      { itemId: 'conflict:one', action: 'discard' },
      { itemId: 'conflict:one', action: 'reject', statement: 'Other.' },
      { itemId: 'gov-1', action: 'approve', statement: 'Other.' },
    ]) {
      await expect(asAlice(signal => controller.resolveGovernance(request as never, signal)))
        .rejects.toMatchObject({ code: 'knowledge/bad-request' })
    }
  })

  it('lists past consolidation runs beside a recall trace', async () => {
    const { controller, asAlice, memory } = await createHostFixture()
    const at = new Date('2026-11-05T00:00:00.000Z')
    vi.spyOn(memory, 'listConsolidationRuns').mockResolvedValue([{
      id: ConsolidationRunId('run-1'), scopeKey: 'space:s1', startedAt: at, finishedAt: at, promotedCount: 1,
      mergedCount: 2, invalidatedCount: 0, contradictions: [], summary: 'Merged two memories.',
    }])
    const trace = await asAlice(signal => controller.traceRecall({ query: 'Atlas' }, signal))
    expect(trace.recentConsolidations).toEqual([expect.objectContaining({ id: 'run-1', summary: 'Merged two memories.' })])
  })

  it('names a memory by the reference its statement carried when no conversation title is known', async () => {
    const { controller, asAlice, memory } = await createHostFixture()
    vi.spyOn(memory, 'listFacts').mockResolvedValue({ items: [{
      id: FactId('fact-ref'), statement: 'Ship [Release checklist](orsus://task/t-1) on Friday.', entities: [], trust: 'internal',
      validFrom: new Date('2026-11-01T00:00:00Z'), source: { session: brandString<SessionId>('ses-gone'), seq: 1 },
      metadata: { origin: 'import' },
    }] })
    const snap = await asAlice(signal => controller.listMemories({ layer: 'all' }, signal))
    expect(snap.facts[0]).toMatchObject({
      sourceTitle: 'Release checklist',
      metadata: { origin: 'import', refKind: 'task', refLabel: 'Release checklist' },
    })
  })

  it.each([
    ['a JSON record with blank and mistyped fields', '{"os":" ","platform":"linux","arch":7,"scale":"1.5x"}',
      { os: 'linux', displayScale: '1.5x' }],
    ['key and value pairs', 'os=macOS; arch:arm64 | scale=0', { os: 'macOS', arch: 'arm64', displayScale: '0' }],
    ['unreadable JSON', '{not json}', {}],
    ['a blank value', '   ', undefined],
  ])('reads the environment of a learned procedure from %s', async (_name, environmentFingerprint, read) => {
    const { ctx, spaceId, asAlice, controller } = await createHostFixture()
    ctx.provide('memoryEngine', {
      listConflicts: vi.fn(async () => []),
      listProceduralSkills: vi.fn(async () => [{
        procedureId: 'proc-env', revision: 1, goalType: 'Export', scope: { layer: 'space' as const, id: spaceId },
        preconditions: [], steps: [], postconditions: [], failureSignals: [], recovery: [], environmentFingerprint,
        validationStatus: 'candidate' as const, validatedByPrincipalId: null, supportRunsCount: 0, counterexamplesCount: 0,
        sourceCitations: [], createdAt: '2026-11-04T00:00:00.000Z', updatedAt: '2026-11-04T00:00:00.000Z',
      }]),
    } as never)
    const skill = (await asAlice(signal => controller.listMemories({ layer: 'all' }, signal))).proceduralSkills?.[0]
    expect(skill?.procedureId).toBe('proc-env')
    expect(skill?.parsedEnvironment).toEqual(read === undefined ? undefined : { ...read, raw: environmentFingerprint.trim() })
  })

  it('wires flushSession, CUA procedure review/environmentFingerprint, doctor.retainFlush, PostgreSQL SSL/pool credential redaction, and local pack lifecycle actions', async () => {
    const { ctx, spaceId, asAlice } = await createHostFixture()
    const envJson = JSON.stringify({
      os: 'darwin',
      arch: 'arm64',
      appBundleId: 'com.apple.Safari',
      appName: 'Safari',
      appVersion: '18.2',
      displayScale: 2,
    })

    const pending = vi.fn<NonNullable<OrsusMemoryEngineService['pendingRetainSessions']>>()
    const flushSpy = vi.fn<NonNullable<OrsusMemoryEngineService['flushSession']>>(async (_resident, sessionId, scope) => ({
      scope: scope ?? { layer: 'space', id: spaceId },
      sessionId,
      memcellsCount: 2,
      addedFactsCount: 3,
      updatedFactsCount: 1,
      extendedFactsCount: 0,
      invalidatedFactsCount: 0,
      unresolvedTransitionCount: 0,
      sessionUnresolvedTransitionCount: 0,
      retainProjection: { status: 'complete' as const },
    }))
    const forgetWithClosureSpy = vi.fn()
    const deletionReceipt = {
      deletionReceiptId: 'rcpt-proc-1',
      deletionEpoch: 7,
      purgedFactsCount: 1,
      purgedEpisodesCount: 0,
      purgedChunksCount: 2,
      purgedEdgesCount: 1,
      purgedObservationsCount: 1,
      revalidatedFactIds: ['fact-survivor-1'],
      purgedProjections: ['facts', 'fts', 'vectors'],
      backupRetentionNotice: 'Tombstone persisted for restore replay.',
    }
    const reviewSkillSpy = vi.fn(async (_resident, req: { decision: string }) =>
      req.decision === 'delete' ? { deletionReceipt } : {})
    const testPgSpy = vi.fn(async (input: { readonly connectionString: string }) => ({
      ok: false,
      latencyMs: 12,
      detail: `Failed auth for ${input.connectionString} password=super_secret_pw`,
    }))
    const updateSettingsSpy = vi.fn(async () => ({
      ...mockStatus,
      storageMode: 'postgres' as const,
      postgresSslMode: 'verify-full' as const,
      postgresMaxPoolSize: 12,
    }))
    const verifyPackSpy = vi.fn(async () => ({
      ...mockStatus,
      localModel: { ...mockStatus.localModel, verified: true },
    }))
    const removePackSpy = vi.fn(async () => mockStatus)
    const cancelReindexSpy = vi.fn(async () => ({
      ...mockStatus,
      localModel: {
        ...mockStatus.localModel,
        reindex: {
          jobId: 'reindex-1',
          phase: 'cancelled',
          fromTier: 'tier0_zero_download',
          toTier: 'tier1_eco',
          fromSpaceId: null,
          toSpaceId: 'space-eco',
          processedItems: 3,
          totalItems: 10,
          percent: 30,
          startedAt: '2026-11-05T00:00:00.000Z',
          completedAt: '2026-11-05T00:00:02.000Z',
          error: null,
        },
      },
    }))

    const mockStatus = {
      storageMode: 'embedded' as const,
      embeddedPath: '/tmp/orsus-test/agent-memory.sqlite',
      postgresConfigured: false,
      llm: {
        configured: true,
        defaultProvider: 'openai',
        defaultModel: 'gpt-4o-mini',
        availableModels: [{ provider: 'openai', model: 'gpt-4o-mini' }],
        roleOverrides: {},
        offlineFallbackActive: false,
      },
      localModel: {
        tier: 'tier1_local_pack' as const,
        resolvedHardwareTier: 'tier1_eco' as const,
        recommendedHardwareTier: 'tier1_eco' as const,
        diskMb: 395,
        ramMb: 550,
        maxRecommendedDiskMb: 600,
        maxRecommendedRamMb: 1024,
        lowRamProtected: false,
        state: 'ready' as const,
        verified: true,
        reindex: {
          jobId: 'reindex-1',
          phase: 'running',
          fromTier: 'tier0_zero_download',
          toTier: 'tier1_eco',
          fromSpaceId: null,
          toSpaceId: 'space-eco',
          processedItems: 3,
          totalItems: 10,
          percent: 30,
          startedAt: '2026-11-05T00:00:00.000Z',
          completedAt: null,
          error: null,
        },
      },
      doctor: {
        status: 'ready' as const,
        checkedAt: '2026-11-05T00:00:00.000Z',
        database: { ready: true, detail: 'Embedded SQLite ready' },
        models: { ready: true, detail: 'Tier 1-Eco ready' },
        indexes: { ready: true, detail: 'FTS5 + vectors ready' },
        retainFlush: { ready: true, detail: 'Zero pending retain failures' },
      },
    }

    ctx.provide('memoryEngine', {
      getEngineStatus: vi.fn(async () => mockStatus),
      updateEngineSettings: updateSettingsSpy,
      testPostgresConnection: testPgSpy,
      runDoctor: vi.fn(async () => mockStatus.doctor),
      listConflicts: vi.fn(async () => []),
      listProceduralSkills: vi.fn(async () => [
        {
          procedureId: 'proc-cua-1',
          backedByCuaFact: true,
          scope: { layer: 'space' as const, id: spaceId },
          goalType: 'Export Safari reading list',
          preconditions: ['Safari is frontmost'],
          steps: ['Open File menu', 'Click Export Bookmarks'],
          postconditions: ['Bookmarks HTML saved'],
          failureSignals: ['Menu item disabled'],
          recovery: ['Focus main browser window'],
          environmentFingerprint: envJson,
          validationStatus: 'in_use' as const,
          validatedByPrincipalId: 'principal-alice',
          supportRunsCount: 5,
          counterexamplesCount: 1,
          revision: 2,
          sourceCitations: [],
          createdAt: '2026-11-04T00:00:00.000Z',
          updatedAt: '2026-11-05T00:00:00.000Z',
        },
      ]),
      reviewProceduralSkill: reviewSkillSpy,
      forgetWithClosure: forgetWithClosureSpy,
      flushSession: flushSpy,
      pendingRetainSessions: pending,
      verifyLocalModelPack: verifyPackSpy,
      removeLocalModelPack: removePackSpy,
      cancelLocalModelReindex: cancelReindexSpy,
    } as never)
    const controller = ctx.knowledgePage

    // 1. listMemories surfaces full proceduralSkills with parsed environmentFingerprint
    const listed = await asAlice(signal => controller.listMemories({ layer: 'all', limit: 50 }, signal))
    expect(listed.proceduralSkills).toHaveLength(1)
    expect(listed.proceduralSkills?.[0]).toMatchObject({
      procedureId: 'proc-cua-1',
      goalType: 'Export Safari reading list',
      validationStatus: 'in_use',
      supportRunsCount: 5,
      counterexamplesCount: 1,
      failureSignals: ['Menu item disabled'],
      recovery: ['Focus main browser window'],
      parsedEnvironment: {
        os: 'darwin',
        arch: 'arm64',
        appBundleId: 'com.apple.Safari',
        appName: 'Safari',
        appVersion: '18.2',
        displayScale: 2,
      },
    })

    // 2. reviewProcedure supports approve, deprecate, supersede, and delete (with closure receipt)
    const superseded = await asAlice(signal => controller.reviewProcedure({
      procedureId: 'proc-cua-1',
      decision: 'supersede',
      replacementSteps: ['Press Cmd+Shift+E', 'Confirm export'],
    }, signal))
    expect(superseded.ok).toBe(true)
    expect(reviewSkillSpy).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      procedureId: 'proc-cua-1',
      decision: 'deprecate',
    }))

    const deleted = await asAlice(signal => controller.reviewProcedure({
      procedureId: 'proc-cua-1',
      decision: 'delete',
    }, signal))
    expect(deleted.ok).toBe(true)
    expect(deleted.deletionReceipt?.deletionReceiptId).toBe('rcpt-proc-1')
    expect(deleted.deletionReceipt?.deletionEpoch).toBe(7)
    expect(forgetWithClosureSpy).not.toHaveBeenCalled()
    expect(reviewSkillSpy).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      decision: 'delete', scope: { layer: 'space', id: spaceId },
    }))

    // 3. The flush visits only pending scopes, including targets beyond the first five Sessions.
    const bindings = Array.from({ length: 7 }, (_, index) => makeBinding(`ses-alice-${index + 1}`, spaceId))
    vi.spyOn(ctx.spaceRegistry, 'sessionBindings').mockReturnValue(bindings)
    const target = { scope: { layer: 'session' as const, id: 'ses-alice-7' }, sessionId: 'ses-alice-7' }
    pending.mockResolvedValueOnce([target])
    const flushed = await asAlice(signal => controller.flushSession({}, signal))
    expect(flushed).toMatchObject({
      ok: true,
      flushedSessions: 1,
      memcellsWritten: 2,
      factsExtracted: 4,
      projectionStatus: 'ready',
    })
    expect(flushSpy).toHaveBeenCalledOnce()
    expect(pending).toHaveBeenCalledWith(expect.arrayContaining([target.scope]), expect.arrayContaining([target.sessionId]))
    expect(flushSpy).toHaveBeenCalledWith(expect.any(String), target.sessionId, target.scope)
    pending.mockResolvedValueOnce([])
    expect(await asAlice(signal => controller.flushSession({}, signal))).toMatchObject({ ok: true, flushedSessions: 0 })
    expect(flushSpy).toHaveBeenCalledOnce()
    pending.mockResolvedValueOnce([target, { scope: { layer: 'space', id: spaceId }, sessionId: 'ses-alice-1' }])
    flushSpy.mockResolvedValueOnce({
      ...target, memcellsCount: 0, addedFactsCount: 0, updatedFactsCount: 0, extendedFactsCount: 0,
      invalidatedFactsCount: 0, unresolvedTransitionCount: 0, sessionUnresolvedTransitionCount: 0,
      retainProjection: { status: 'partial', reason: 'derivation_failed' },
      derivationFailure: { code: 'MODEL_UNAVAILABLE', seqStart: 1, seqEnd: 1 },
    })
    expect(await asAlice(signal => controller.flushSession({}, signal))).toMatchObject({
      ok: false, flushedSessions: 2, memcellsWritten: 2, factsExtracted: 4,
      projectionStatus: 'degraded', derivationFailure: 'MODEL_UNAVAILABLE',
    })
    pending.mockResolvedValueOnce([{ ...target, scope: { layer: 'space', id: 'foreign-space' } }])
    await expect(asAlice(signal => controller.flushSession({ sessionId: target.sessionId }, signal)))
      .rejects.toMatchObject({ code: 'knowledge/forbidden' })
    await expect(
      asAlice(signal => controller.flushSession({ sessionId: 'foreign-session-999' }, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/forbidden' })

    // 4. doctor.retainFlush and localModel.reindex preserved cleanly
    const status = await asAlice(signal => controller.getEngineStatus({}, signal))
    expect(status.doctor.retainFlush).toEqual({ ready: true, detail: 'Zero pending retain failures' })
    expect(status.localModel.reindex?.phase).toBe('running')
    expect(status.localModel.reindex?.percent).toBe(30)
    const doctor = await asAlice(signal => controller.runEngineDoctor({}, signal))
    expect(doctor.retainFlush).toEqual({ ready: true, detail: 'Zero pending retain failures' })

    // 5. testPostgresConnection appends SSL/pool params, returns sanitizedHostDisplay, and redacts passwords
    const pgProbe = await asAlice(signal => controller.testPostgresConnection({
      connectionString: 'postgresql://memory_app:super_secret_pw@db.example.test:5439/orsus_memory?sslmode=disable&pool_max=4',
      sslMode: 'require',
      maxPoolSize: 16,
    }, signal))
    expect(testPgSpy).toHaveBeenCalledWith({
      connectionString: 'postgresql://memory_app:super_secret_pw@db.example.test:5439/orsus_memory?sslmode=require&pool_max=16',
    })
    expect(pgProbe.sanitizedHostDisplay).toBe('db.example.test:5439/orsus_memory')
    expect(pgProbe.detail).not.toContain('super_secret_pw')
    expect(pgProbe.detail).toContain('***')

    // Reject out-of-range pool size & invalid SSL mode
    await expect(
      asAlice(signal => controller.testPostgresConnection({
        connectionString: 'postgresql://db.example.test:5439/orsus_memory',
        maxPoolSize: 999,
      }, signal)),
    ).rejects.toMatchObject({ code: 'knowledge/bad-request' })

    await expect(asAlice(signal => controller.testPostgresConnection({
      connectionString: 'invalid connection', sslMode: 'verify-full',
    }, signal))).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    await expect(asAlice(signal => controller.updateEngineSettings({
      storageMode: 'postgres', maxPoolSize: 4,
    }, signal))).rejects.toMatchObject({ code: 'knowledge/bad-request' })

    // 6. manageLocalModel routes verify, remove-pack, and cancel-reindex cleanly
    await asAlice(signal => controller.manageLocalModel({ action: 'verify', tier: 'tier1_eco' }, signal))
    expect(verifyPackSpy).toHaveBeenCalledWith({ tier: 'tier1_eco' })
    await asAlice(signal => controller.manageLocalModel({ action: 'remove-pack', tier: 'tier1_eco' }, signal))
    expect(removePackSpy).toHaveBeenCalledWith({ tier: 'tier1_eco' })
    const cancelledReindex = await asAlice(signal => controller.manageLocalModel({ action: 'cancel-reindex' }, signal))
    expect(cancelReindexSpy).toHaveBeenCalledOnce()
    expect(cancelledReindex.localModel.reindex?.phase).toBe('cancelled')

    // 7. updateEngineSettings forwards SSL/pool configuration
    const updated = await asAlice(signal => controller.updateEngineSettings({
      storageMode: 'postgres',
      postgresUrl: 'postgresql://memory_app:pw@db.example.test:5439/orsus_memory',
      sslMode: 'verify-full',
      maxPoolSize: 12,
    }, signal))
    expect(updateSettingsSpy).toHaveBeenCalledWith({
      storageMode: 'postgres',
      postgresUrl: 'postgresql://memory_app:pw@db.example.test:5439/orsus_memory?sslmode=verify-full&pool_max=12',
    })
    expect(updated.postgresSslMode).toBe('verify-full')
    expect(updated.postgresMaxPoolSize).toBe(12)

    // 8. updateEngineSettings accepts custom numeric recallSize and pipelineTuning, rejecting out-of-range values
    await asAlice(signal => controller.updateEngineSettings({
      modelCallsPerHour: 45,
      recallSize: 3600,
      pipelineTuning: { idleFlushMs: 12_000, rerankCandidates: 80, pgMaxConnections: 24 },
    }, signal))
    expect(updateSettingsSpy).toHaveBeenLastCalledWith({
      modelCallsPerHour: 45,
      recallSize: 3600,
      pipelineTuning: { idleFlushMs: 12_000, rerankCandidates: 80, pgMaxConnections: 24 },
    })
    await expect(asAlice(signal => controller.updateEngineSettings({
      recallSize: 32,
    }, signal))).rejects.toMatchObject({ code: 'knowledge/bad-request' })
    await expect(asAlice(signal => controller.updateEngineSettings({
      pipelineTuning: { pgMaxConnections: 200 },
    }, signal))).rejects.toMatchObject({ code: 'knowledge/bad-request' })
  })

  it('selects the automatic visible Space as primary over orphan Spaces and includes legacy local-owner global scope for owners', async () => {
    const { ctx, spaceId, resident, memory, controller, alice, asAlice, asMember } = await createHostFixture()
    const asBob = await asMember('Bob', 'member')

    // Simulate an orphan Space with an earlier id that is NOT visible to Alice, plus an automatic personal Space.
    const existing = ctx.spaceRegistry.getSpace(spaceId)!
    const orphanSpace = {
      ...existing,
      id: '00000000-0000-0000-0000-000000000001',
      title: 'Orphan Manual Space',
      titleSource: 'manual' as const,
      createdAt: '2025-01-01T00:00:00.000Z',
    }
    const personalSpace = {
      ...existing,
      title: 'Chika Komari Personal',
      titleSource: 'automatic' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    vi.spyOn(ctx.spaceRegistry, 'listSpaces').mockReturnValue([orphanSpace, personalSpace])
    vi.spyOn(ctx.spaceRegistry, 'visibleSpaces').mockImplementation(actorId =>
      actorId === alice.principalId ? [personalSpace] : [orphanSpace, personalSpace],
    )

    // Record one fact in global:default (requires primary space + owner) and one in legacy global:local-owner-<spaceId>.
    await memory.remember({
      resident: resident.id,
      scope: { layer: 'global', id: 'default' },
      kind: 'fact',
      statement: 'Primary default global fact',
      entities: ['Orsus'],
      validFrom: new Date('2026-06-01T00:00:00.000Z'),
      source: { session: 'ses-alice-1' as never, seq: 1 },
      trust: 'internal',
    })
    await memory.remember({
      resident: resident.id,
      scope: { layer: 'global', id: `local-owner-${spaceId}` },
      kind: 'fact',
      statement: 'Pre-migration local owner fact',
      entities: ['Orsus'],
      validFrom: new Date('2026-06-01T00:01:00.000Z'),
      source: { session: 'ses-alice-1' as never, seq: 2 },
      trust: 'internal',
    })

    const alicePage = await asAlice(signal => controller.listMemories({ layer: 'all', limit: 50 }, signal))
    const aliceStatements = alicePage.facts.map(fact => fact.statement)
    expect(aliceStatements).toContain('Primary default global fact')
    expect(aliceStatements).toContain('Pre-migration local owner fact')

    const bobPage = await asBob(signal => controller.listMemories({ layer: 'all', limit: 50 }, signal))
    const bobStatements = bobPage.facts.map(fact => fact.statement)
    expect(bobStatements).not.toContain('Primary default global fact')
    expect(bobStatements).not.toContain('Pre-migration local owner fact')
  })
})
