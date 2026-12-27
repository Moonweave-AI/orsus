/**
 * Isolated plain-Node worker measuring Tier-0 embedded memory recall over 50,000 active facts
 * and asynchronous reply-path retain latency (`PF-2`):
 * 1. Seeds 50,000 deterministic active facts into `fact_versions` and `memory_fts` inside a
 *    private temporary `node:sqlite` database opened via `openEmbeddedDatabase`.
 * 2. Measures real Tier-0 embedded `MemoryPipeline.search` (offline BM25 over `memory_fts` JOIN
 *    `fact_versions`, bitemporal & tombstone read-gate verification, RRF fusion) across 30 queries.
 * 3. Measures reply-turn completion with `SessionFlushLifecycleController` disabled vs enabled
 *    while background `executeFlush` incurs a 25 ms async delay, verifying zero reply-path blocking.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Context } from '@moonweaveai/cordis'
import { ResidentId, type MemoryScope } from '@moonweaveai/orsus-experimental-memory'
import {
  buildCjkLexicalIndexText,
  buildCodeIdentifierIndexText,
  createEmbeddedMemoryStorage,
  openEmbeddedDatabase,
  runImmediateTransaction,
} from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  createMemoryMathAdapter,
  MemoryPipeline,
  MemoryPipelineError,
  SessionFlushLifecycleController,
  type MemoryModelPort,
  type PrincipalContext,
  type QualifiedNamespace,
} from '@moonweaveai/orsus-experimental-memory-pipeline'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import Sessions, { SessionId } from '@moonweaveai/orsus-session'
import { assertBuiltBenchmarkRuntime } from '../support/built-worker.ts'
import {
  MEMORY_RECALL_FACT_COUNT,
  MEMORY_RECALL_QUERIES,
  MEMORY_RECALL_WARMUP_QUERIES,
  MEMORY_REPLY_TURNS,
  MEMORY_SIMULATED_FLUSH_MS,
  summarizeLatencies,
  thousandths,
  type LatencySummary,
} from './budgets.ts'

/** Structured report emitted on stdout by one isolated worker run. */
export interface MemoryRecallTurnWorkerReport {
  /** Number of synthetic active facts seeded into SQLite (`fact_versions` + `memory_fts`). */
  readonly factCount: number
  /** Milliseconds spent seeding the 50k synthetic facts (outside the recall measurement window). */
  readonly seedMs: number
  /** Number of measured Tier-0 recall queries executed. */
  readonly recallQueries: number
  /** Queries that returned the expected needle fact in the top candidates. */
  readonly needleHits: number
  /** Tier-0 embedded recall latency summary in milliseconds. */
  readonly recallLatencyMs: LatencySummary
  /** Sum of wall-clock milliseconds spent inside measured Tier-0 recalls. */
  readonly totalRecallWallMs: number
  /** Process CPU milliseconds consumed inside measured Tier-0 recalls. */
  readonly totalRecallCpuMs: number
  /** Measured reply-turn latency with memory retain lifecycle disabled. */
  readonly replyOffLatencyMs: LatencySummary
  /** Measured reply-turn latency with async `SessionFlushLifecycleController` enabled. */
  readonly replyOnLatencyMs: LatencySummary
  /** Clamped p95 delta (`max(0, replyOn.p95 - replyOff.p95)`) in milliseconds. */
  readonly retainReplyDeltaP95Ms: number
  /** Number of async retain flushes accidentally executed synchronously before `turn/end` returned. */
  readonly syncFlushBlocks: number
  /** Number of async background retain flushes scheduled after reply completion. */
  readonly asyncFlushesScheduled: number
  /** Whole-process peak resident set size in megabytes. */
  readonly peakRssMb: number
}

const TENANT_ID = 'bench-tenant'
const NAMESPACE: QualifiedNamespace = 'user:bench-person'
const BASE_ISO = '2026-12-16T00:00:00.000Z'

const DOMAINS = [
  'billing',
  'calendar',
  'deployment',
  'design',
  'documentation',
  'hardware',
  'onboarding',
  'procurement',
  'security',
  'travel',
] as const

const ACTIONS = [
  'prefers quarterly summary in markdown format',
  'uses weekly Wednesday review window at 14:00 UTC',
  'archives signed contracts in vault folder',
  'routes release checklists to staging before production',
  'keeps backup credentials inside hardware security key',
  'schedules dentist appointments on Tuesday mornings',
  'exports expense receipts as PDF every Friday',
  'uses dark monochrome palette on secondary display',
  'requires two reviewers for database migrations',
  'tracks supplier invoices by purchase order number',
] as const

interface NeedleSpec {
  readonly index: number
  readonly token: string
  readonly query: string
  readonly statement: string
  readonly factId: string
}

const NEEDLES: readonly NeedleSpec[] = Array.from({ length: MEMORY_RECALL_QUERIES }, (_, idx) => {
  const index = Math.min(
    MEMORY_RECALL_FACT_COUNT - 1,
    Math.floor(((idx + 0.5) * MEMORY_RECALL_FACT_COUNT) / MEMORY_RECALL_QUERIES),
  )
  const token = `needle_ledger_${String(idx).padStart(3, '0')}`
  const domain = DOMAINS[idx % DOMAINS.length] as string
  return {
    index,
    token,
    query: `${token} ${domain} schedule`,
    statement: `Benchmark person ${token} prefers ${domain} schedule sync via offline local queue ${String(idx)}.`,
    factId: `fact_${String(index).padStart(6, '0')}`,
  }
})

function verifyBuiltPackages(): void {
  const require = createRequire(import.meta.url)
  assertBuiltBenchmarkRuntime(import.meta.url, {
    '@moonweaveai/orsus-experimental-memory-embedded': require.resolve('@moonweaveai/orsus-experimental-memory-embedded'),
    '@moonweaveai/orsus-experimental-memory-pipeline': require.resolve('@moonweaveai/orsus-experimental-memory-pipeline'),
    '@moonweaveai/orsus-experimental-memory-math': require.resolve('@moonweaveai/orsus-experimental-memory-math'),
    '@moonweaveai/orsus-session': require.resolve('@moonweaveai/orsus-session'),
  })
}

function createTier0OfflineModelPort(): MemoryModelPort {
  const notConfigured = (op: string): MemoryPipelineError => new MemoryPipelineError({
    code: 'LLM_NOT_CONFIGURED',
    message: `Tier-0 offline embedded benchmark has no external model for ${op}.`,
  })
  return {
    embed: () => Promise.reject(notConfigured('embed')),
    rerank: () => Promise.reject(notConfigured('rerank')),
    generateJson: () => Promise.reject(notConfigured('generateJson')),
    checkHealth: () => Promise.resolve({
      ready: true,
      degraded: false,
      detail: 'tier0-offline-bm25',
    }),
  }
}

function seedFiftyThousandFacts(db: ReturnType<typeof openEmbeddedDatabase>): number {
  const startedAt = performance.now()
  const needleByIndex = new Map<number, NeedleSpec>(NEEDLES.map(item => [item.index, item]))

  runImmediateTransaction(db, () => {
    db.prepare(
      `INSERT OR IGNORE INTO scope_state (
         tenant_id, namespace, deletion_epoch, acl_version, ingestion_enabled, next_log_position, updated_at
       ) VALUES (?, ?, 0, 1, 1, 0, ?)`,
    ).run(TENANT_ID, NAMESPACE, BASE_ISO)

    const insertFact = db.prepare(
      `INSERT INTO fact_versions (
         tenant_id, fact_id, revision, namespace, slot_key, proposition_key, cardinality,
         subject_id, predicate, epistemic_kind, epistemic_status, retention_status, statement,
         valid_from, valid_to, recorded_from, recorded_to, supersedes_fact_id,
         mandatory_constraint, embedding_space_id, needs_revalidation, record_json,
         supersedes_fact_ids_json, extends_fact_ids_json
       ) VALUES (
         ?, ?, 1, ?, ?, ?, 'single',
         ?, ?, 'preference', 'supported', 'active', ?,
         ?, NULL, ?, NULL, NULL,
         0, NULL, 0, ?,
         '[]', '[]'
       )`,
    )

    const insertFts = db.prepare(
      `INSERT INTO memory_fts (
         doc_key, tenant_id, namespace, object_kind, object_id, revision,
         chunk_start, chunk_end, cjk_text, code_text
       ) VALUES (?, ?, ?, 'fact', ?, '1', 0, ?, ?, ?)`,
    )

    for (let i = 0; i < MEMORY_RECALL_FACT_COUNT; i += 1) {
      const factId = `fact_${String(i).padStart(6, '0')}`
      const needle = needleByIndex.get(i)
      const domain = DOMAINS[i % DOMAINS.length] as string
      const action = ACTIONS[(i >> 2) % ACTIONS.length] as string
      const statement = needle !== undefined
        ? needle.statement
        : `Account member ${String(i % 997)} in ${domain} team ${action} for batch ${String(i)}.`
      const slotKey = `user:bench-person:${domain}:slot_${String(i)}`
      const propKey = `prop_${String(i)}`
      const recordJson = JSON.stringify({
        fact_id: factId,
        revision: 1,
        tenant_id: TENANT_ID,
        namespace: NAMESPACE,
        slot_key: slotKey,
        proposition_key: propKey,
        cardinality: 'single',
        subject_id: 'user:bench-person',
        predicate: `pref_${domain}`,
        epistemic_kind: 'preference',
        epistemic_status: 'supported',
        retention_status: 'active',
        statement,
        valid_from: BASE_ISO,
        valid_to: null,
        recorded_from: BASE_ISO,
        recorded_to: null,
        supersedes_fact_id: null,
        mandatory_constraint: false,
        embedding_space_id: null,
        needs_revalidation: false,
        source_refs: [],
      })

      insertFact.run(
        TENANT_ID,
        factId,
        NAMESPACE,
        slotKey,
        propKey,
        'user:bench-person',
        `pref_${domain}`,
        statement,
        BASE_ISO,
        BASE_ISO,
        recordJson,
      )
      insertFts.run(
        `fact:${factId}:1`,
        TENANT_ID,
        NAMESPACE,
        factId,
        statement.length,
        buildCjkLexicalIndexText(statement),
        buildCodeIdentifierIndexText(statement),
      )
    }
  })

  return thousandths(performance.now() - startedAt)
}

async function measureReplyPath(
  enableRetain: boolean,
): Promise<{
  readonly latencyMs: LatencySummary
  readonly syncFlushBlocks: number
  readonly asyncFlushesScheduled: number
}> {
  const ctx = new Context()
  await ctx.plugin(Sessions)

  let syncFlushBlocks = 0
  let asyncFlushesScheduled = 0
  let insideTurn = false
  let controller: SessionFlushLifecycleController | undefined
  const scope: MemoryScope = { layer: 'global', id: 'bench-person' }
  const resident = ResidentId('bench-person')

  if (enableRetain) {
    controller = new SessionFlushLifecycleController({
      idleFlushMs: 1,
      flushDeadlineMs: 5_000,
      retryMs: 30_000,
      maxTrackedSessions: 128,
      executeFlush: async (_resident, sessionId, flushScope) => {
        if (insideTurn) syncFlushBlocks += 1
        await new Promise<void>(resolve => setTimeout(resolve, MEMORY_SIMULATED_FLUSH_MS))
        return {
          scope: flushScope,
          sessionId,
          memcellsCount: 1,
          addedFactsCount: 0,
          updatedFactsCount: 0,
          extendedFactsCount: 0,
          invalidatedFactsCount: 0,
          unresolvedTransitionCount: 0,
          sessionUnresolvedTransitionCount: 0,
          retainProjection: { status: 'complete' },
        }
      },
      resumeSessionLimit: 0,
      listPendingSessions: async () => [],
      listObservedNamespaces: () => [NAMESPACE],
      namespaceToScope: () => scope,
      reportWarning: () => undefined,
      timerHost: {
        setTimeout: (_cb, _delayMs) => {
          asyncFlushesScheduled += 1
          return setTimeout(() => undefined, 0)
        },
        clearTimeout: handle => { clearTimeout(handle) },
        now: () => Date.now(),
      },
    })
    controller.attach(ctx)
  }

  try {
    const session = ctx.sessions.create(SessionId(enableRetain ? 'bench-reply-on' : 'bench-reply-off'))
    const samples: number[] = []

    for (let i = 0; i < MEMORY_REPLY_TURNS; i += 1) {
      const turn = i + 1
      const startedAt = performance.now()
      insideTurn = true
      session.append('turn/start', { turn })
      session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: `Check status for item ${String(i)}` }],
        source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      if (controller !== undefined) {
        controller.noteSessionTarget(session.id, resident, scope, true)
      }
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      insideTurn = false
      samples.push(performance.now() - startedAt)
    }

    return {
      latencyMs: summarizeLatencies(samples),
      syncFlushBlocks,
      asyncFlushesScheduled,
    }
  } finally {
    await controller?.dispose()
    await ctx.fiber.dispose()
  }
}

async function runWorker(): Promise<MemoryRecallTurnWorkerReport> {
  verifyBuiltPackages()

  const tempDir = mkdtempSync(join(tmpdir(), 'orsus-bench-memory-recall-'))
  const dbPath = join(tempDir, 'memory.sqlite')
  let storage: ReturnType<typeof createEmbeddedMemoryStorage> | undefined

  try {
    const seedDb = openEmbeddedDatabase({ dbPath, journalMode: 'wal' })
    let seedMs = 0
    try {
      seedMs = seedFiftyThousandFacts(seedDb)
    } finally {
      seedDb.close()
    }

    storage = createEmbeddedMemoryStorage({ dbPath, journalMode: 'wal' })
    const pipeline = new MemoryPipeline({
      storage,
      models: createTier0OfflineModelPort(),
      math: createMemoryMathAdapter(),
      now: () => new Date(BASE_ISO),
    })

    const principal: PrincipalContext = {
      tenant_id: TENANT_ID,
      principal_id: 'bench-person',
      actor_type: 'user',
      allowed_namespaces: [NAMESPACE],
      writable_namespaces: [NAMESPACE],
      deletable_namespaces: [NAMESPACE],
      acl_version: 1,
    }

    for (let i = 0; i < MEMORY_RECALL_WARMUP_QUERIES; i += 1) {
      const needle = NEEDLES[i % NEEDLES.length] as NeedleSpec
      const res = await pipeline.search(principal, {
        namespace: NAMESPACE,
        query: needle.query,
        retrieval_mode: 'bm25_only',
        disable_reranker: true,
        include_mental_models: false,
        graph_expansion: false,
      }, { evidenceMode: 'fact' })
      if (!res.candidates.some(item => item.object_id === needle.factId)) {
        throw new Error(`Warm-up recall missed expected needle ${needle.factId}.`)
      }
    }

    const recallLatencies: number[] = []
    let needleHits = 0
    let totalRecallWallMs = 0
    let totalRecallCpuMs = 0

    for (const needle of NEEDLES) {
      const cpuBefore = process.cpuUsage()
      const startedAt = performance.now()
      const result = await pipeline.search(principal, {
        namespace: NAMESPACE,
        query: needle.query,
        retrieval_mode: 'bm25_only',
        disable_reranker: true,
        include_mental_models: false,
        graph_expansion: false,
      }, { evidenceMode: 'fact' })
      const wallMs = performance.now() - startedAt
      const cpuDelta = process.cpuUsage(cpuBefore)
      const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000

      recallLatencies.push(wallMs)
      totalRecallWallMs += wallMs
      totalRecallCpuMs += cpuMs
      if (result.candidates.some(item => item.object_id === needle.factId)) {
        needleHits += 1
      }
    }

    const replyOff = await measureReplyPath(false)
    const replyOn = await measureReplyPath(true)
    const retainReplyDeltaP95Ms = thousandths(Math.max(0, replyOn.latencyMs.p95 - replyOff.latencyMs.p95))

    return {
      factCount: MEMORY_RECALL_FACT_COUNT,
      seedMs,
      recallQueries: NEEDLES.length,
      needleHits,
      recallLatencyMs: summarizeLatencies(recallLatencies),
      totalRecallWallMs: thousandths(totalRecallWallMs),
      totalRecallCpuMs: thousandths(totalRecallCpuMs),
      replyOffLatencyMs: replyOff.latencyMs,
      replyOnLatencyMs: replyOn.latencyMs,
      retainReplyDeltaP95Ms,
      syncFlushBlocks: replyOn.syncFlushBlocks,
      asyncFlushesScheduled: replyOn.asyncFlushesScheduled,
      peakRssMb: Math.round(process.resourceUsage().maxRSS / 102.4) / 10,
    }
  } finally {
    await storage?.close()
    rmSync(tempDir, { recursive: true, force: true })
  }
}

const report = await runWorker()
console.log(JSON.stringify(report))
