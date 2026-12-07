/** Host controller tests for the 5-layer Memory Explorer Remote methods. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session'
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
  type MemoryActor,
  type MemoryEdge,
  type MemoryEdgeQuery,
  type MemoryEdgeWrite,
  type MemoryEpisode,
  type MemoryEpisodeItem,
  type MemoryEpisodeQuery,
  type MemoryFact,
  type MemoryFactUpdate,
  type MemoryItem,
  type MemoryListQuery,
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
    return this.edges.filter(edge => scopes.has(scopeKey(edge.scope))).slice(0, query.limit)
  }

  override async consolidate(
    resident: ResidentId, window: ConsolidationWindow, options?: ConsolidationOptions | undefined,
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

  override async listConsolidationRuns(
    resident: ResidentId, limit: number, _scope?: MemoryScope | undefined,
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
  ctx.provide('sessionQuery', { searchSessions: vi.fn() } as never)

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

  return { ctx, spaceId, resident, memory, controller, asAlice, asStranger }
}

describe('KnowledgeController Memory Explorer RPCs', () => {
  it('rejects unauthenticated callers on Memory Explorer methods', async () => {
    const { controller, asStranger } = await createHostFixture()
    await expect(asStranger(signal => controller.listMemories({}, signal)))
      .rejects.toMatchObject({ code: 'knowledge/unauthenticated' })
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

  it('rejects malformed requests with knowledge/bad-request', async () => {
    const { controller, asAlice } = await createHostFixture()
    await expect(asAlice(signal => controller.createMemory({
      statement: '   ',
      layer: 'project',
      kind: 'fact',
      entities: [],
    }, signal))).rejects.toBeInstanceOf(RemoteError)
  })
})
