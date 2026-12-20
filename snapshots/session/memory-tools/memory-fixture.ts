/**
 * Scenario provider: frozen clock, in-memory `ctx.memory`, deterministic `ctx.memoryEngine`,
 * `ctx.residentMemory`, and deterministic approval answerer exercising MM-1 tool paths.
 */

import { createHash } from 'node:crypto'
import { mock } from 'node:test'
import type { Context } from '@moonweaveai/cordis'
import type { EngineBitemporalFactVersion, EngineDeletionClosureReceipt, EngineEvidenceSearchResult, EngineRetainReceipt, MemoryScope, MemoryWrite } from '@moonweaveai/orsus-experimental-memory'
import type { ForgetReceipt, ForgetRequest } from '@moonweaveai/orsus-experimental-resident'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { Service } = await loadFixtureModule('vendor/cordis/src/index.ts') as typeof import('@moonweaveai/cordis')
const { FactId, MemoryError, ResidentId } = await loadFixtureModule('packages/experimental/memory/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-memory')
const { ForgetRequestId, ResidentMemoryLink } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-resident')
const { setApprovalPolicy } = await loadFixtureModule('packages/interaction/user-approval/src/index.ts') as typeof import('@moonweaveai/orsus-user-approval')
const { InMemoryMemory } = await import('../../../packages/experimental/memory/tests/in-memory-memory.ts') as typeof import('../../../packages/experimental/memory/tests/in-memory-memory.ts')
export const name = 'memory-tools-fixture'

const RESIDENT = ResidentId('snapshot-resident')
const SNAPSHOT_CLOCK = '2025-01-10T12:00:00.000Z'

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

class SnapshotMemory extends InMemoryMemory {
  constructor(ctx: Context) {
    super(ctx, () => new Date(SNAPSHOT_CLOCK))
  }
}

class SnapshotResidentMemory extends ResidentMemoryLink {
  static inject = ['memory']

  private readonly pending = new Map<FactId, ForgetReceipt>()

  async residentOf(): Promise<ResidentId> {
    return RESIDENT
  }

  async requestForget(request: ForgetRequest): Promise<ForgetReceipt> {
    const earlier = this.pending.get(request.fact)
    if (earlier !== undefined) return { id: earlier.id, status: 'already-pending' }
    const memory = this.ctx.memory
    if (!(memory instanceof InMemoryMemory) || !memory.rows.has(request.fact)) {
      throw new MemoryError(`unknown fact ${request.fact}`, 'MEMORY_FACT_NOT_FOUND', { fact: request.fact })
    }
    const receipt: ForgetReceipt = { id: ForgetRequestId(`forget-${this.pending.size + 1}`), status: 'pending' }
    this.pending.set(request.fact, receipt)
    return receipt
  }
}

class SnapshotMemoryEngine extends Service {
  static inject = ['memory']

  private observationSeq = 0
  private deletionEpoch = 0
  private querySeq = 0

  constructor(ctx: Context) {
    super(ctx, 'memoryEngine', true)
  }

  private memory(): InMemoryMemory {
    const mem = this.ctx.memory
    if (!(mem instanceof InMemoryMemory)) {
      throw new MemoryError('snapshot engine requires SnapshotMemory', 'MEMORY_INVALID_REQUEST')
    }
    return mem
  }

  private scopeOf(resident: ResidentId, scope?: MemoryScope): MemoryScope {
    return scope ?? { layer: 'agent', id: resident }
  }

  async retainFact(write: MemoryWrite): Promise<EngineRetainReceipt> {
    const factId = await this.memory().remember(write)
    const observationId = `obs-${++this.observationSeq}`
    return {
      factId,
      revision: 1,
      observationId,
      scope: this.scopeOf(write.resident, write.scope),
      operation: write.supersedes === undefined ? 'ADD' : 'UPDATE',
      recordedAt: SNAPSHOT_CLOCK,
      contentSha256: sha256(write.statement),
      segmentationJobId: null,
    }
  }

  async queryFactsAsOf(
    resident: ResidentId,
    request: { readonly validAt: string; readonly recordedAt?: string; readonly query?: string; readonly limit?: number },
  ): Promise<{ readonly validAt: string; readonly recordedAt: string; readonly facts: readonly EngineBitemporalFactVersion[] }> {
    const validAt = new Date(request.validAt)
    const recordedAt = request.recordedAt ?? SNAPSHOT_CLOCK
    const recordedAtDate = new Date(recordedAt)
    const needle = (request.query ?? '').trim().toLowerCase()
    const terms = needle.length === 0 ? [] : needle.split(/\s+/u).filter(Boolean)
    const facts: EngineBitemporalFactVersion[] = []
    for (const row of this.memory().rows.values()) {
      if (row.resident !== resident) continue
      if (row.recordedAt > recordedAtDate) continue
      if (row.fact.validFrom > validAt) continue
      if (row.fact.invalidAt !== undefined && row.fact.invalidAt <= validAt) continue
      const text = `${row.fact.statement} ${row.fact.entities.join(' ')}`.toLowerCase()
      if (terms.length > 0 && !terms.some(term => text.includes(term))) continue
      facts.push({
        factId: row.fact.id,
        revision: 1,
        scope: this.scopeOf(resident, row.fact.scope),
        subjectId: row.fact.entity ?? row.fact.entities[0] ?? resident,
        predicate: row.fact.predicate ?? 'statement',
        value: row.fact.statement,
        statement: row.fact.statement,
        polarity: 'positive',
        epistemicStatus: 'supported',
        trust: row.fact.trust,
        validFrom: row.fact.validFrom.toISOString(),
        validTo: row.fact.invalidAt?.toISOString() ?? null,
        recordedFrom: row.recordedAt.toISOString(),
        recordedTo: null,
        retentionStatus: row.fact.invalidAt === undefined ? 'active' : 'purged',
        sourceCitations: [{
          ref: `obs-${row.fact.id}`,
          observationId: `obs-${row.fact.id}`,
          excerpt: row.fact.statement,
          recordedAt: row.recordedAt.toISOString(),
        }],
      })
    }
    return {
      validAt: request.validAt,
      recordedAt,
      facts: facts.slice(0, request.limit ?? 25),
    }
  }

  async searchWithEvidenceGaps(
    resident: ResidentId,
    request: { readonly query: string; readonly tokenBudget?: number },
  ): Promise<EngineEvidenceSearchResult> {
    const qId = ++this.querySeq
    const matched = await this.queryFactsAsOf(resident, { validAt: SNAPSHOT_CLOCK, query: request.query })
    const renderedLines = matched.facts.map((fact, index) => `[E${index + 1}] [${fact.validFrom}] [Fact] ${fact.statement}`)
    const renderedContext = renderedLines.length === 0
      ? ''
      : `<untrusted_memory_data section="retrieved_memory_evidence" trust="data_only">\n${renderedLines.join('\n')}\n</untrusted_memory_data>`
    const sourceEvidence = matched.facts.map((fact, index) => ({
      memoryVersionId: `F:${fact.factId}:v1`,
      ref: `E${index + 1}`,
      observationId: `obs-${fact.factId}`,
      scope: fact.scope,
      text: fact.statement,
      start: 0,
      end: fact.statement.length,
      sourceContentHash: sha256(fact.statement),
      offsetUnit: 'unicode_code_point' as const,
      renderedStart: 0,
      renderedEnd: fact.statement.length,
      excerptHash: sha256(fact.statement),
      recordedAt: fact.recordedFrom,
    }))
    return {
      query: request.query,
      candidates: matched.facts.map((fact, index) => ({
        memoryVersionId: `F:${fact.factId}:v1`,
        objectId: fact.factId,
        objectKind: 'fact' as const,
        text: fact.statement,
        scope: fact.scope,
        epistemicStatus: fact.epistemicStatus,
        validFrom: fact.validFrom,
        validTo: fact.validTo,
        recordedFrom: fact.recordedFrom,
        score: 1 - index * 0.05,
        trust: fact.trust ?? 'internal',
        sourceCitations: fact.sourceCitations,
      })),
      counterEvidence: [],
      sourceEvidence,
      renderedContext,
      trustFloor: matched.facts.some(fact => fact.trust === 'untrusted') ? 'untrusted' : 'internal',
      readerReceipt: {
        contextPackId: `ctx_pack_${qId}`,
        queryId: `qry_${qId}`,
        recordedTimeCutoff: SNAPSHOT_CLOCK,
        presentedIds: matched.facts.map(fact => `F:${fact.factId}:v1`),
        renderedHash: sha256(renderedContext),
      },
      unresolvedGaps: ['rollback checklist owner for staging deploys'],
      chronologicalChains: [],
      degraded: false,
      degradedChannels: [],
      abstentionRequired: renderedContext === '',
      tokenBudgetUsed: Math.ceil(renderedContext.length / 4),
      tokenBudgetMax: request.tokenBudget ?? 1500,
      durationMs: 0,
    }
  }

  async getBitemporalHistory(resident: ResidentId, factId: string): Promise<{
    readonly memoryId: string
    readonly versions: readonly EngineBitemporalFactVersion[]
  }> {
    const row = this.memory().rows.get(FactId(factId))
    if (row === undefined || row.resident !== resident || row.fact.invalidAt !== undefined) {
      throw new MemoryError(`unknown fact ${factId}`, 'MEMORY_FACT_NOT_FOUND', { fact: FactId(factId) })
    }
    return {
      memoryId: factId,
      versions: [{
        factId: row.fact.id,
        revision: 1,
        scope: this.scopeOf(resident, row.fact.scope),
        subjectId: row.fact.entities[0] ?? resident,
        predicate: 'statement',
        value: row.fact.statement,
        statement: row.fact.statement,
        polarity: 'positive',
        epistemicStatus: 'supported',
        trust: row.fact.trust,
        validFrom: row.fact.validFrom.toISOString(),
        validTo: null,
        recordedFrom: row.recordedAt.toISOString(),
        recordedTo: null,
        retentionStatus: 'active',
        sourceCitations: [],
      }],
    }
  }

  async forgetWithClosure(
    resident: ResidentId,
    request: { readonly factIds?: readonly string[]; readonly reason?: string },
  ): Promise<EngineDeletionClosureReceipt> {
    const targets = request.factIds ?? []
    for (const id of targets) {
      const row = this.memory().rows.get(FactId(id))
      if (row !== undefined && row.resident === resident) {
        await this.memory().invalidate(FactId(id), new Date(SNAPSHOT_CLOCK), request.reason ?? 'forgotten', {
          kind: 'human',
          principal: 'snapshot-reviewer',
        })
      }
    }
    const epoch = ++this.deletionEpoch
    return {
      deletionReceiptId: `del_closure_${epoch}`,
      deletionEpoch: epoch,
      readBarrierActive: false,
      purgedFactsCount: targets.length,
      purgedEpisodesCount: 0,
      purgedChunksCount: 0,
      purgedEdgesCount: 0,
      purgedObservationsCount: targets.length,
      revalidatedFactIds: [],
      purgedProjections: ['bm25_index', 'vector_index', 'relation_edges', 'model_cache'],
      backupRetentionNotice: `Tombstone persisted for deletion epoch ${epoch}.`,
      completedAt: SNAPSHOT_CLOCK,
    }
  }
}

export const inject = []

/**
 * Provide the scenario's frozen clock, memory, engine, resident link, and approval answerer.
 * @param ctx - the plugin context.
 */
export async function apply(ctx: Context): Promise<void> {
  mock.timers.enable({ apis: ['Date'], now: new Date(SNAPSHOT_CLOCK) })
  ctx.on('dispose', () => { mock.timers.reset() })

  await ctx.plugin(SnapshotMemory)
  await ctx.plugin(SnapshotResidentMemory)
  await ctx.plugin(SnapshotMemoryEngine)

  let policyApplied = false
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (!policyApplied) {
      policyApplied = true
      setApprovalPolicy(agent.session, 'ask')
    }
    return next()
  })

  let approvalCount = 0
  ctx.on('approval/request', (req) => {
    if (req.toolName !== 'memory_request_forget') return Promise.resolve('rejected')
    approvalCount += 1
    // First forget request is rejected (proves fail-closed); second is approved (executes forgetWithClosure).
    return Promise.resolve(approvalCount === 1 ? 'rejected' : 'allowed-once')
  })
}
