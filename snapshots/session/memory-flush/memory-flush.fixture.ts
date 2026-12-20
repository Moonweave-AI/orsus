/**
 * Scenario provider for `snapshots/session/memory-flush`:
 * mounts the real zero-Docker embedded `MemoryPipeline` with MM-2 automatic Session close/idle
 * retain flush lifecycle, runs Turn 1 in prior Session A, closes Session A so MM-2 flushes it
 * automatically into durable L2 facts, and lets the brand-new headless Session B recall the fact.
 */

import { equal, ok } from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mock } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@moonweaveai/cordis'
import type { EngineBitemporalFactVersion, EngineEvidenceSearchResult, EngineFactsAsOfResult, OrsusMemoryEngineService } from '@moonweaveai/orsus-experimental-memory'
import type { MemoryModelPort } from '@moonweaveai/orsus-experimental-memory-pipeline'
import type { ForgetReceipt, ForgetRequest } from '@moonweaveai/orsus-experimental-resident'
import { loadFixtureModule } from '../load-fixture-module.mjs'

const { createUserMessage } = await loadFixtureModule('packages/llm/llm/src/index.ts') as typeof import('@moonweaveai/orsus-llm')
const { MemoryError, ResidentId } = await loadFixtureModule('packages/experimental/memory/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-memory')
const { createEmbeddedMemoryStorage } = await loadFixtureModule('packages/experimental/memory-embedded/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-memory-embedded')
const { DEFAULT_EMBEDDING_SPACE_ID, MemoryPipeline, applyMemoryPipelineBridge, createMemoryMathAdapter } = await loadFixtureModule('packages/experimental/memory-pipeline/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-memory-pipeline')
const { ResidentMemoryLink } = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('@moonweaveai/orsus-experimental-resident')
const { SessionId } = await loadFixtureModule('packages/core/session/src/index.ts') as typeof import('@moonweaveai/orsus-session')
const { createStubModelPort, makePrincipal, modelFixtureRows } = await import('../../../packages/experimental/memory-pipeline/tests/helpers.ts') as typeof import('../../../packages/experimental/memory-pipeline/tests/helpers.ts')
export const name = 'memory-flush-fixture'
export const inject = ['sessions']

const RESIDENT = ResidentId('snapshot-resident')
const SNAPSHOT_CLOCK = '2026-11-15T12:00:00.000Z'
const PRIOR_SESSION_ID = SessionId('prior-session-a')
const TURN_CONTENT = 'Our deployment freeze window is Thursdays at 16:00 UTC.'
const DERIVED_STATEMENT = 'The deployment freeze window is Thursdays at 16:00 UTC.'

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function createDeterministicFlushModelPort(): MemoryModelPort {
  return createStubModelPort({
    customJsonHandler(input) {
      if (input.task_type === 'extract_window') {
        const units = modelFixtureRows(input, 'units')
        const idx = units.findIndex(unit => typeof unit['text'] === 'string' && unit['text'].includes('deployment freeze window'))
        if (idx === -1) return { episodes: [], assertions: [] }
        return {
          episodes: [{
            narrative_text: 'Prior session established the weekly deployment freeze window.',
            valid_from: SNAPSHOT_CLOCK,
            valid_to: null,
            unit_indices: [idx],
          }],
          assertions: [{
            statement: DERIVED_STATEMENT,
            valid_from: SNAPSHOT_CLOCK,
            valid_to: null,
            relations: [{ source: 'deployment freeze window', relation: 'scheduled_at', target: 'Thursday 16:00 UTC' }],
            unit_indices: [idx],
          }],
        }
      }
      if (input.task_type === 'reconcile_state') {
        const candidates = modelFixtureRows(input, 'candidates')
        return {
          decisions: candidates.map(cand => ({
            assertion_index: typeof cand['assertion_index'] === 'number' ? cand['assertion_index'] : 0,
            op: 'ADD',
            target_fact_ids: [],
            refined_statement: null,
            effective_at: null,
          })),
        }
      }
      return undefined
    },
  })
}

class SnapshotResidentMemory extends ResidentMemoryLink {
  async residentOf(): Promise<ResidentId> {
    return RESIDENT
  }

  async requestForget(request: ForgetRequest): Promise<ForgetReceipt> {
    throw new MemoryError(`unexpected forget request for ${request.fact}`, 'MEMORY_FACT_NOT_FOUND', { fact: request.fact })
  }
}

/**
 * Wrap `queryFactsAsOf` and `searchWithEvidenceGaps` on the real embedded `OrsusMemoryEngineService`
 * so SQLite-generated UUIDs replay identically across macOS and Linux without changing normalizers.
 */
function installDeterministicIdCanonicalizer(real: OrsusMemoryEngineService): void {
  const factIds = new Map<string, string>()
  const obsIds = new Map<string, string>()
  const epIds = new Map<string, string>()
  let querySeq = 0

  const rawQueryFactsAsOf = real.queryFactsAsOf.bind(real)
  const rawSearchWithEvidenceGaps = real.searchWithEvidenceGaps.bind(real)

  const stableId = (map: Map<string, string>, prefix: string, raw: string): string => {
    const existing = map.get(raw)
    if (existing !== undefined) return existing
    const assigned = `${prefix}-${map.size + 1}`
    map.set(raw, assigned)
    return assigned
  }

  const normalizeVersionId = (raw: string): string => {
    const factMatch = /^F:([^:]+):v(\d+)$/u.exec(raw)
    if (factMatch !== null && factMatch[1] !== undefined && factMatch[2] !== undefined) {
      return `F:${stableId(factIds, 'fact-flushed', factMatch[1])}:v${factMatch[2]}`
    }
    const epMatch = /^(E|L1):([^:]+):v(\d+)$/u.exec(raw)
    if (epMatch !== null && epMatch[1] !== undefined && epMatch[2] !== undefined && epMatch[3] !== undefined) {
      return `${epMatch[1]}:${stableId(epIds, 'ep-flushed', epMatch[2])}:v${epMatch[3]}`
    }
    const sourceMatch = /^L0:source:([^:]+):(\d+):(\d+):v(\d+)$/u.exec(raw)
    if (
      sourceMatch !== null
      && sourceMatch[1] !== undefined
      && sourceMatch[2] !== undefined
      && sourceMatch[3] !== undefined
      && sourceMatch[4] !== undefined
    ) {
      return `L0:source:${stableId(obsIds, 'obs-flushed', sourceMatch[1])}:${sourceMatch[2]}:${sourceMatch[3]}:v${sourceMatch[4]}`
    }
    return raw
  }

  const normalizeRenderedText = (text: string): string => {
    let out = text
    for (const [raw, stable] of factIds) out = out.replaceAll(raw, stable)
    for (const [raw, stable] of obsIds) out = out.replaceAll(raw, stable)
    for (const [raw, stable] of epIds) out = out.replaceAll(raw, stable)
    return out
  }

  const normalizeCitationRef = (rawRef: string, rawObsId: string, stableObsId: string): string =>
    rawRef.replaceAll(rawObsId, stableObsId)

  const normalizeFactVersion = (fact: EngineBitemporalFactVersion): EngineBitemporalFactVersion => ({
    ...fact,
    factId: stableId(factIds, 'fact-flushed', fact.factId),
    sourceCitations: fact.sourceCitations.map((citation) => {
      const stableObs = stableId(obsIds, 'obs-flushed', citation.observationId)
      return {
        ...citation,
        ref: normalizeCitationRef(citation.ref, citation.observationId, stableObs),
        observationId: stableObs,
      }
    }),
  })

  Object.assign(real, {
    async queryFactsAsOf(
      resident: Parameters<OrsusMemoryEngineService['queryFactsAsOf']>[0],
      request: Parameters<OrsusMemoryEngineService['queryFactsAsOf']>[1],
    ): Promise<EngineFactsAsOfResult> {
      const result = await rawQueryFactsAsOf(resident, request)
      return {
        ...result,
        facts: result.facts.map(normalizeFactVersion),
      }
    },
    async searchWithEvidenceGaps(
      resident: Parameters<OrsusMemoryEngineService['searchWithEvidenceGaps']>[0],
      request: Parameters<OrsusMemoryEngineService['searchWithEvidenceGaps']>[1],
    ): Promise<EngineEvidenceSearchResult> {
      const result = await rawSearchWithEvidenceGaps(resident, request)
      const qNum = ++querySeq
      const candidates = result.candidates.map(candidate => ({
        ...candidate,
        memoryVersionId: normalizeVersionId(candidate.memoryVersionId),
        objectId: candidate.objectKind === 'fact'
          ? stableId(factIds, 'fact-flushed', candidate.objectId)
          : candidate.objectKind === 'episode'
            ? stableId(epIds, 'ep-flushed', candidate.objectId)
            : stableId(obsIds, 'obs-flushed', candidate.objectId),
        sourceCitations: candidate.sourceCitations.map((citation) => {
          const stableObs = stableId(obsIds, 'obs-flushed', citation.observationId)
          return {
            ...citation,
            ref: normalizeCitationRef(citation.ref, citation.observationId, stableObs),
            observationId: stableObs,
          }
        }),
      }))
      const sourceEvidence = result.sourceEvidence?.map(item => ({
        ...item,
        memoryVersionId: normalizeVersionId(item.memoryVersionId),
        observationId: stableId(obsIds, 'obs-flushed', item.observationId),
      }))
      const renderedContext = result.renderedContext === undefined ? undefined : normalizeRenderedText(result.renderedContext)
      const readerReceipt = result.readerReceipt === undefined
        ? undefined
        : {
          ...result.readerReceipt,
          contextPackId: `ctx_flush_${qNum}`,
          queryId: `qry_flush_${qNum}`,
          presentedIds: result.readerReceipt.presentedIds.map(normalizeVersionId),
          ...(renderedContext === undefined ? {} : { renderedHash: sha256(renderedContext) }),
        }
      return {
        ...result,
        candidates,
        ...(sourceEvidence === undefined ? {} : { sourceEvidence }),
        ...(renderedContext === undefined ? {} : { renderedContext }),
        ...(readerReceipt === undefined ? {} : { readerReceipt }),
        durationMs: 0,
      }
    },
  })
}

/**
 * Mount the real embedded memory pipeline with MM-2 automatic close flush, execute Turn 1 in prior
 * Session A, close Session A so MM-2 flushes it automatically, and verify Session B recalls the fact.
 * @param ctx - the headless Host plugin context.
 */
export async function apply(ctx: Context): Promise<void> {
  mock.timers.enable({ apis: ['Date'], now: new Date(SNAPSHOT_CLOCK) })
  ctx.on('dispose', () => { mock.timers.reset() })

  const storage = createEmbeddedMemoryStorage({ dbPath: ':memory:' })
  await storage.registerEmbeddingSpace({
    tenant_id: 'default',
    embedding_space_id: DEFAULT_EMBEDDING_SPACE_ID,
    model_id: 'Qwen/Qwen3-Embedding-0.6B',
    model_revision: 'pinned-test-rev-001',
    tokenizer_revision: 'pinned-test-rev-001',
    dimensions: 1024,
    pooling: 'last_valid_token',
    normalize: true,
    query_template_version: 'memory-query-v1',
    document_template_version: 'none',
    status: 'active',
    created_at: SNAPSHOT_CLOCK,
  })
  const pipeline = new MemoryPipeline({
    storage,
    models: createDeterministicFlushModelPort(),
    math: createMemoryMathAdapter(),
    now: () => new Date(SNAPSHOT_CLOCK),
    config: {
      retain: {
        idle_flush_ms: 60_000,
        flush_deadline_ms: 10_000,
      },
      recall: {
        max_gap_rounds: 0,
      },
    },
  })

  await ctx.plugin(applyMemoryPipelineBridge, {
    pipeline,
    tenantId: 'default',
    storageMode: 'embedded',
    embeddedPath: ':memory:',
    onDispose: () => { storage.close() },
  })
  await ctx.plugin(SnapshotResidentMemory)

  const realEngine = ctx.get('memoryEngine')
  ok(realEngine !== undefined, 'memory-flush fixture requires ctx.memoryEngine')
  installDeterministicIdCanonicalizer(realEngine)

  let priorSessionFlushed = false
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    if (!priorSessionFlushed) {
      priorSessionFlushed = true
      const namespace = `agent_private:${RESIDENT}` as const
      const principal = makePrincipal('default', [namespace], { principalId: RESIDENT })

      // 1. Open prior Session A (createdAt +1ms after Session B so Session B stays primary log index 0).
      const priorSession = ctx.sessions.prepare(PRIOR_SESSION_ID, {
        meta: {
          createdAt: Date.parse(SNAPSHOT_CLOCK) + 1,
          cwd: agent.session.header.cwd ?? process.cwd(),
        },
      })
      const closePriorSession = ctx.sessions.enter(priorSession)
      ctx.sessions.announce(priorSession)

      priorSession.append('turn/start', { turn: 1 })
      priorSession.append('user/message', createUserMessage({
        content: [{ type: 'text', text: TURN_CONTENT }],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })

      await pipeline.ingest(principal, {
        idempotency_key: 'memory-flush-turn-1',
        namespace,
        session_id: priorSession.id,
        source_id: 'orsus-session',
        source_event_id: 'turn-1',
        event_time: SNAPSHOT_CLOCK,
        speaker_id: 'owner',
        speaker_role: 'user',
        source_kind: 'direct_statement',
        content: TURN_CONTENT,
      })
      priorSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

      // 2. Verify no derived fact exists yet before Session A closes.
      const beforeClose = await realEngine.queryFactsAsOf(RESIDENT, {
        validAt: '2026-11-16T00:00:00.000Z',
        query: 'deployment freeze window',
      })
      equal(beforeClose.facts.length, 0, 'fact must not be derived before close flush triggers')

      // 3. Close Session A (emits `session/disposed` -> triggers automatic MM-2 close flush, NO manual flushSession).
      closePriorSession()

      // 4. Wait for MM-2 automatic close flush to commit the derived L2 fact into SQLite.
      let flushed = false
      for (let attempt = 0; attempt < 250; attempt += 1) {
        const afterClose = await realEngine.queryFactsAsOf(RESIDENT, {
          validAt: '2026-11-16T00:00:00.000Z',
          query: 'deployment freeze window',
        })
        if (afterClose.facts.some(fact => fact.statement === DERIVED_STATEMENT)) {
          flushed = true
          break
        }
        await delay(10)
      }
      ok(flushed, 'automatic close flush must derive the fact from Session A for Session B')
      const doctor = await realEngine.runDoctor?.()
      equal(doctor?.status, 'ready', 'memory engine health must remain ready after automatic close flush')
      equal(doctor?.retainFlush?.ready, true, 'retainFlush doctor component must report ready')
    }
    return next()
  })
}
