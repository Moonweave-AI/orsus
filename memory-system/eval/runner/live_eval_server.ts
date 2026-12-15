/**
 * V8 validation bridge for the native source pipeline and independent hybrid raw passage search.
 * A metered invocation records model usage while exposing exact reader text and authenticated source intervals.
 */

import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createEmbeddedMemoryStorage, EMBEDDED_SCHEMA_VERSION } from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  DEFAULT_BACKOFF_CONFIG,
  ModelGateway,
  loadRuntimeCredentials,
  resolveModelProfile,
  type ModelProfile,
  type ModelRunRecord,
} from '@moonweaveai/orsus-experimental-memory-models'
import { createPgMemoryEngine, type PgHealthReport, type PgMemoryEngine } from '@moonweaveai/orsus-experimental-memory-pg'
import {
  DEFAULT_EMBEDDING_SPACE_ID,
  DEFAULT_PIPELINE_CONFIG,
  MemoryPipeline,
  MemoryPipelineError,
  MemoryTelemetry,
  OPENAI_READER_TOKEN_MEASUREMENT,
  SOURCE_DOCUMENT_VERSION,
  PgStorageAdapter,
  createMemoryMathAdapter,
  createModelGatewayAdapter,
  estimateTokensConservative,
  resolvePipelineConfig,
  resolveReaderTokenCounter,
  sourceDocumentText,
  type ContextPack,
  type FlushSessionResult,
  type IngestReceipt,
  type MemCellRecord,
  type MemoryModelPort,
  type CompleteMemoryStoragePort,
  type MemoryStoragePort,
  type PipelineConfig,
  type PrincipalContext,
  type QualifiedNamespace,
  type ReaderTokenizer,
  type RetrievalResult,
} from '@moonweaveai/orsus-experimental-memory-pipeline'

import { buildBalancedOpenAiProfile, requirePinnedModelRevision, requireRoleModelBinding } from './balanced_openai.ts'
import { evalNamespaceKind, requireEvalNamespace as toQualifiedNamespace } from './eval_namespace.ts'
import { EvalClusterFailure, classifyEvalFailure, type EvalFailure } from './eval-failure.ts'
import { selectRawView } from './raw-eval-view.ts'
import { createV8FrozenBudget } from './v8-frozen-budget.ts'

const EMBEDDING_SPACE_ID = DEFAULT_EMBEDDING_SPACE_ID
const EMBEDDING_MODEL = 'Qwen/Qwen3-Embedding-0.6B'
const ENGINE_VERSION = 'v9'
const RETAIN_PROJECTION_PROTOCOL = 'retain-projection.v3'
const WORKTREE = resolve(import.meta.dirname, '..', '..', '..')
const GEMINI_ENV_PATH = '/Users/chikakomari/.gemini/antigravity/brain/19d37ab4-af48-43ea-b7f5-fe02675e4306/scratch/.env.gemini'
const OPENAI_ENV_PATH = '/Users/chikakomari/.gemini/antigravity/brain/19d37ab4-af48-43ea-b7f5-fe02675e4306/scratch/.env.openai'
const ENV_PATHS = [
  OPENAI_ENV_PATH,
  GEMINI_ENV_PATH,
  resolve(WORKTREE, '.env'),
  resolve(WORKTREE, '..', '..', '.env'),
].filter(p => existsSync(p))

type SourceJob = Awaited<ReturnType<MemoryPipeline['getJob']>>

class EvalSourceEncoding {
  readonly #sources = new Map<string, {
    readonly namespace: QualifiedNamespace
    readonly jobId: string | undefined
    job?: SourceJob
  }>()

  ingest(namespace: QualifiedNamespace, receipt: IngestReceipt): void {
    if (this.#sources.has(receipt.observation_id)) return
    this.#sources.set(receipt.observation_id, { namespace, jobId: receipt.source_embedding_job_id })
  }

  withdraw(observationIds: readonly string[]): void {
    for (const id of observationIds) this.#sources.delete(id)
  }

  async converge(pipeline: MemoryPipeline, service: PrincipalContext, isAborted: () => boolean): Promise<void> {
    const pending = [...this.#sources.values()].filter(source => source.jobId !== undefined
      && source.job?.status !== 'succeeded' && source.job?.status !== 'dead' && source.job?.status !== 'cancelled')
    const workersPerNs = process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1' ? 4 : 1
    for (const namespace of new Set(pending.map(source => source.namespace))) {
      await Promise.all(Array.from({ length: workersPerNs }, async () => {
        for (;;) {
          if (isAborted()) throw new Error('client_aborted')
          const batch = await pipeline.drainSourceEncoding(service, namespace)
          if (batch.idle) break
        }
      }))
    }
    for (const source of pending) {
      if (source.jobId !== undefined) source.job = await pipeline.getJob(service, source.jobId)
    }
  }

  summarize(scopes: readonly QualifiedNamespace[]) {
    const counts = (job: SourceJob | undefined, key: string): number => {
      const count = job?.result_ref?.[key]
      return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : 0
    }
    return scopes.map(namespace => {
      const sources = [...this.#sources.entries()].filter(([, source]) => source.namespace === namespace)
        .map(([observationId, source]) => {
          const space = source.job?.result_ref?.['embedding_space_id']
          const fingerprint = source.job?.result_ref?.['model_fingerprint']
          return {
            observation_id: observationId,
            job_id: source.jobId ?? null,
            state: source.job?.status ?? (source.jobId === undefined ? 'no_job' : 'pending'),
            failure_reported: source.job?.last_error !== undefined,
            embedding_space_id: typeof space === 'string' ? space : null,
            model_fingerprint: typeof fingerprint === 'string' ? fingerprint : null,
            indexed_spans: counts(source.job, 'indexed'),
            already_indexed_spans: counts(source.job, 'already_indexed'),
            skipped_too_large_spans: counts(source.job, 'skipped_too_large'),
          }
        })
      const jobsByStatus: Record<string, number> = {}
      for (const source of sources) jobsByStatus[source.state] = (jobsByStatus[source.state] ?? 0) + 1
      return {
        namespace,
        jobs_by_status: jobsByStatus,
        indexed_spans: sources.reduce((sum, source) => sum + source.indexed_spans, 0),
        already_indexed_spans: sources.reduce((sum, source) => sum + source.already_indexed_spans, 0),
        skipped_too_large_spans: sources.reduce((sum, source) => sum + source.skipped_too_large_spans, 0),
        sources,
      }
    })
  }
}

type EvalProvider = 'deepseek' | 'gemini' | 'openai'
type EvalStorageBackend = 'pg' | 'embedded'
type EvalMemoryLayer = 'layer0' | 'layer1' | 'layer2' | 'unknown'

interface EvalObsInput {
  readonly obs_id: string
  readonly scope: string
  readonly content: string
  readonly occurred_at: string
  readonly recorded_at: string
  readonly source_kind: string
  readonly original_source_id: string
  readonly target_ids: readonly string[]
  readonly speaker_id?: string
  readonly speaker_identity_kind?: 'declared' | 'role' | 'unavailable'
  readonly speaker_role?: 'tool' | 'assistant' | 'user' | 'system' | 'external'
  readonly metadata?: Readonly<Record<string, unknown>>
}

interface EvalQuestionInput {
  readonly question_id: string
  readonly question: string
  readonly permitted_observation_cutoff: string
  readonly as_of_valid_time: string
  readonly as_of_recorded_time: string
}

type SourceDisposition = NonNullable<FlushSessionResult['source_receipts']>[number]['source_dispositions'][number]['disposition']

type RetainProjection = (
  | { readonly status: 'complete' }
  | { readonly status: 'partial'; readonly reason: 'unresolved_source' | 'unsupported_source' | 'source_only' | 'derivation_pending' }
  | { readonly status: 'unknown'; readonly reason: 'source_disposition_unknown' }
) & {
  readonly source_coverage: {
    readonly expected_source_count: number
    readonly grounded_source_count: number
    readonly nonassertion_source_count: number
    readonly unsupported_source_count: number
    readonly unresolved_source_count: number
    readonly source_only_source_count: number
    readonly unknown_source_count: number
    readonly searchable_text_source_count: number
    readonly locator_only_source_count: number
    readonly pending_derivation_count: number
    readonly failed_derivation_count: number
  }
}

interface EvalRetainSource {
  readonly namespace: QualifiedNamespace
  readonly observedAt: number
  readonly materialization?: 'searchable_text' | 'locator_only'
  readonly derivationJobId: string | null
  withdrawnAt?: number
  readonly derivationStates: { readonly time: number; readonly status: NonNullable<SourceJob>['status'] }[]
  readonly dispositions: { readonly recordedAt: number; readonly generation: number; readonly value: SourceDisposition }[]
}

type EvalDerivationFailure = NonNullable<IngestReceipt['derivation_failure']>['code']

class EvalRetainProjection {
  readonly #sourceBySequence = new Map<string, EvalRetainSource>()
  readonly #sourceById = new Map<string, EvalRetainSource>()
  readonly #deletions = new Map<QualifiedNamespace, { readonly epoch: number; readonly recordedAt: number }[]>()
  readonly #derivationFailures: { readonly namespace: QualifiedNamespace; readonly time: number; readonly code: EvalDerivationFailure }[] = []
  readonly #pendingJobs = new Map<string, Set<EvalRetainSource>>()

  ingest(namespace: QualifiedNamespace, sessionId: string, now: Date, receipt: IngestReceipt): void {
    const key = JSON.stringify([namespace, sessionId, receipt.sequence])
    if (!this.#sourceBySequence.has(key)) {
      const materialization = receipt.source_materialization
      const source: EvalRetainSource = {
        namespace, observedAt: now.getTime(), dispositions: [],
        derivationJobId: receipt.segmentation_job_id,
        derivationStates: [],
        ...(materialization === undefined ? {} : { materialization }),
      }
      this.#sourceBySequence.set(key, source)
      this.#sourceById.set(receipt.observation_id, source)
      if (source.derivationJobId !== null) {
        const sessionKey = JSON.stringify([namespace, sessionId])
        const pending = this.#pendingJobs.get(sessionKey) ?? new Set<EvalRetainSource>()
        pending.add(source)
        this.#pendingJobs.set(sessionKey, pending)
      }
    }
    this.record(namespace, sessionId, now, receipt)
  }

  withdraw(namespace: QualifiedNamespace, now: Date, epoch: number, ids: readonly string[]): void {
    const time = now.getTime()
    const events = this.#deletions.get(namespace) ?? []
    if (epoch > (events.at(-1)?.epoch ?? 0)) {
      events.push({ epoch, recordedAt: time })
      this.#deletions.set(namespace, events)
    }
    for (const id of ids) {
      const source = this.#sourceById.get(id)
      if (source?.namespace === namespace) source.withdrawnAt ??= time
    }
  }

  async convergeSession(
    pipeline: MemoryPipeline, service: PrincipalContext, namespace: QualifiedNamespace, sessionId: string,
    now: Date, isAborted: () => boolean,
  ): Promise<void> {
    const sessionKey = JSON.stringify([namespace, sessionId])
    const pending = this.#pendingJobs.get(sessionKey)
    if (pending === undefined) return
    for (;;) {
      if (isAborted()) throw new Error('client_aborted')
      const result = await pipeline.drainSessionDerivations(service, { namespace, session_id: sessionId })
      if (result.ready_queue_empty) break
    }
    for (const source of pending) {
      if (source.withdrawnAt !== undefined) {
        pending.delete(source)
        continue
      }
      if (source.derivationJobId === null) continue
      const job = await pipeline.getJob(service, source.derivationJobId)
      source.derivationStates.push({ time: now.getTime(), status: job.status })
      if (job.status === 'succeeded' || job.status === 'dead' || job.status === 'cancelled') pending.delete(source)
    }
    if (pending.size === 0) this.#pendingJobs.delete(sessionKey)
  }

  record(
    namespace: QualifiedNamespace,
    sessionId: string,
    now: Date,
    receipt: Pick<IngestReceipt, 'source_receipts' | 'derivation_failure'>,
  ): void {
    const time = now.getTime()
    if (receipt.derivation_failure !== undefined) {
      this.#derivationFailures.push({ namespace, time, code: receipt.derivation_failure.code })
    }
    const generation = this.#deletions.get(namespace)?.at(-1)?.epoch ?? 0
    for (const window of receipt.source_receipts ?? []) {
      for (const item of window.source_dispositions) {
        const source = this.#sourceBySequence.get(JSON.stringify([namespace, sessionId, item.sequence]))
        if (source === undefined || source.withdrawnAt !== undefined) continue
        const previous = source.dispositions.at(-1)
        if (previous?.generation !== generation) {
          source.dispositions.push({ recordedAt: time, generation, value: item.disposition })
        } else if (previous.value !== item.disposition) {
          throw new MemoryPipelineError({ code: 'INTERNAL_INVARIANT', message: 'An authored source receipt changed disposition' })
        }
      }
    }
  }

  failureCodes(scopes: readonly QualifiedNamespace[], question?: EvalQuestionInput): EvalDerivationFailure[] {
    const cutoff = question === undefined
      ? Number.POSITIVE_INFINITY
      : Math.min(Date.parse(question.permitted_observation_cutoff), Date.parse(question.as_of_recorded_time))
    return [...new Set(this.#derivationFailures
      .filter(failure => failure.time <= cutoff && scopes.includes(failure.namespace))
      .map(failure => failure.code))].sort()
  }

  summarize(scopes: readonly QualifiedNamespace[], question?: EvalQuestionInput): RetainProjection {
    const cutoff = question === undefined
      ? Number.POSITIVE_INFINITY
      : Math.min(Date.parse(question.permitted_observation_cutoff), Date.parse(question.as_of_recorded_time))
    const counts = { grounded: 0, nonassertion: 0, unsupported: 0, unresolved: 0, source_only: 0, unknown: 0 }
    const materialized = { searchable_text: 0, locator_only: 0 }
    const scopeGenerations = new Map(scopes.map(scope => [
      scope, this.#deletions.get(scope)?.findLast(event => event.recordedAt <= cutoff)?.epoch ?? 0,
    ]))
    let expected = 0
    let pendingDerivation = 0
    let failedDerivation = 0
    for (const source of this.#sourceBySequence.values()) {
      const generation = scopeGenerations.get(source.namespace)
      if (generation === undefined || source.observedAt > cutoff
        || (source.withdrawnAt !== undefined && source.withdrawnAt <= cutoff)) {
        continue
      }
      expected += 1
      if (source.derivationJobId !== null) {
        const status = source.derivationStates.findLast(state => state.time <= cutoff)?.status
        if (status === 'dead' || status === 'cancelled') failedDerivation += 1
        else if (status !== 'succeeded') pendingDerivation += 1
      }
      if (source.materialization !== undefined) materialized[source.materialization] += 1
      const disposition = source.dispositions.findLast(row => row.generation === generation && row.recordedAt <= cutoff)
      const key = disposition?.value ?? 'unknown'
      counts[key] += 1
    }
    const source_coverage = {
      expected_source_count: expected,
      grounded_source_count: counts.grounded,
      nonassertion_source_count: counts.nonassertion,
      unsupported_source_count: counts.unsupported,
      unresolved_source_count: counts.unresolved,
      source_only_source_count: counts.source_only,
      unknown_source_count: counts.unknown,
      searchable_text_source_count: materialized.searchable_text,
      locator_only_source_count: materialized.locator_only,
      pending_derivation_count: pendingDerivation,
      failed_derivation_count: failedDerivation,
    }
    if (counts.unresolved > 0) return { status: 'partial', reason: 'unresolved_source', source_coverage }
    if (counts.unsupported > 0) return { status: 'partial', reason: 'unsupported_source', source_coverage }
    if (counts.unknown > 0) return { status: 'unknown', reason: 'source_disposition_unknown', source_coverage }
    if (counts.source_only > 0) return { status: 'partial', reason: 'source_only', source_coverage }
    if (pendingDerivation > 0 || failedDerivation > 0) return { status: 'partial', reason: 'derivation_pending', source_coverage }
    return { status: 'complete', source_coverage }
  }
}

interface RunClusterPayload {
  readonly tenant_id: string
  readonly scopes: readonly string[]
  readonly condition_id: string
  readonly overrides: Readonly<Record<string, unknown>>
  readonly observations: readonly EvalObsInput[]
  readonly questions: readonly EvalQuestionInput[]
}

interface ArmSpecInput {
  readonly arm_id: string
  readonly overrides: Readonly<Record<string, unknown>>
}

interface RunRetrievalArmsPayload {
  readonly tenant_id: string
  readonly scopes: readonly string[]
  readonly observations: readonly EvalObsInput[]
  readonly questions: readonly EvalQuestionInput[]
  readonly arms: readonly ArmSpecInput[]
}

interface BucketUsage {
  prompt_tokens: number
  completion_tokens: number
  thoughts_tokens: number
  estimated_usd: number
  latency_ms_total: number
  model_calls: number
  cache_hits: number
}

interface V3ClusterTelemetry {
  memcell_count: number
  active_facts_count: number
  invalidated_facts_count: number
  mental_models_count: number
  observations_ingested: number
}

interface V4ClusterTelemetry {
  superseded_memcells_shielded: number
  mental_model_kinds_breakdown: Record<string, number>
}

interface LayerOriginCounts {
  layer0: number
  layer1: number
  layer2: number
  unknown: number
}

interface ResolvedBridgeConditionSpec {
  readonly synthesis_enabled: boolean
  readonly ppr_fact_seed_count: number
  readonly ppr_synonymy_max_neighbors: number
  readonly ppr_synonymy_max_entities: number
  readonly simple_memcell_rag_only: boolean
  readonly retrieval_channels: 'bm25_only' | 'dense_only' | 'hybrid'
  readonly reflect_enabled: boolean
  readonly manual_reflect: boolean
  readonly edge_invalidation: boolean
  readonly active_only: boolean
  readonly reranker_enabled: boolean
  readonly max_context_tokens: number
  readonly max_retrieval_model_tokens: number
  readonly context_pack_budget_tokens: number
  readonly reader_tokenizer: ReaderTokenizer
  readonly window_target_tokens: number
  readonly window_max_tokens: number
  readonly window_max_spans: number
  readonly passage_target_tokens: number
  readonly passage_max_tokens: number
  readonly rrf_k: number
  readonly temporal_timeline_enabled: boolean
  readonly memscenes_enabled: boolean
  readonly superseded_shield_enabled: boolean
  readonly source_neighbor_radius: number
  readonly skip_semantic_derivation: boolean
  readonly navigate_sources: boolean
  readonly include_source_speaker: boolean
  readonly env_extractor_enabled: boolean
  /** Keep observation-log segments and `scope_timeline` (both `timeline` Mental Models). */
  /** Run Personalized PageRank over the active entity–fact–passage graph during recall. */
  readonly graph_expansion_enabled: boolean
  readonly max_parallel_windows: number
  readonly recent_context_units: number
  readonly reconcile_batch_max_input_tokens: number
  readonly reconcile_candidates_per_search: number
  readonly consolidation_trigger_tokens: number
  readonly community_max_input_tokens: number
  readonly rerank_candidates: number
  readonly ppr_damping: number
  readonly ppr_query_temperature: number
  readonly max_gap_rounds: number
  readonly max_gap_queries_per_round: number
  readonly submodular_facet_count: number
  readonly submodular_cost_exponent: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(obj: Readonly<Record<string, unknown>>, key: string, fallback: string): string {
  const val = obj[key]
  return typeof val === 'string' ? val : fallback
}

function readBool(obj: Readonly<Record<string, unknown>>, key: string, fallback: boolean): boolean {
  const val = obj[key]
  return typeof val === 'boolean' ? val : fallback
}

function readNumber(obj: Readonly<Record<string, unknown>>, key: string, fallback: number): number {
  const val = obj[key]
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback
}

function readStringArray(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') out.push(item)
  }
  return out
}

function activeProfileFor(provider: EvalProvider): 'api_deepseek_local_06b' | 'api_gemini_balanced_local_light' {
  return provider === 'deepseek' ? 'api_deepseek_local_06b' : 'api_gemini_balanced_local_light'
}

function buildGatewayProfile(provider: EvalProvider): ModelProfile {
  if (provider === 'openai') return buildBalancedOpenAiProfile()
  const base = resolveModelProfile(activeProfileFor(provider))
  if (provider !== 'gemini') return base
  return {
    ...base,
    roles: {
      ...base.roles,
      writer_llm: {
        ...requireRoleModelBinding(base, 'writer_llm'),
        modelId: 'gemini-3.5-flash-lite',
        modelRevision: 'gemini-api:gemini-3.5-flash-lite',
        maxOutputTokens: 8192,
        thinkingMode: 'disabled',
        inputCostPerMillionUsd: 0.1,
        outputCostPerMillionUsd: 0.4,
      },
      router_llm: {
        ...requireRoleModelBinding(base, 'router_llm'),
        modelId: 'gemini-3.5-flash-lite',
        modelRevision: 'gemini-api:gemini-3.5-flash-lite',
        maxOutputTokens: 1024,
        thinkingMode: 'disabled',
        inputCostPerMillionUsd: 0.1,
        outputCostPerMillionUsd: 0.4,
      },
      resolver_llm: {
        ...requireRoleModelBinding(base, 'resolver_llm'),
        modelId: 'gemini-3.8-flash',
        modelRevision: 'gemini-api:gemini-3.8-flash',
        maxOutputTokens: 8192,
        thinkingMode: 'disabled',
        inputCostPerMillionUsd: 0.5,
        outputCostPerMillionUsd: 3.0,
      },
      answer_llm: {
        ...requireRoleModelBinding(base, 'answer_llm'),
        modelId: 'gemini-3.8-flash',
        modelRevision: 'gemini-api:gemini-3.8-flash',
        maxOutputTokens: 2048,
        thinkingMode: 'disabled',
        inputCostPerMillionUsd: 0.5,
        outputCostPerMillionUsd: 3.0,
      },
      judge_llm: {
        ...requireRoleModelBinding(base, 'judge_llm'),
        modelId: 'gemini-3.8-flash',
        modelRevision: 'gemini-api:gemini-3.8-flash',
        maxOutputTokens: 4096,
        inputCostPerMillionUsd: 0.5,
        outputCostPerMillionUsd: 3.0,
      },
    },
  }
}

function deriveSessionId(ns: string, obs: EvalObsInput): string {
  const declared = obs.metadata?.['session_id'] ?? obs.metadata?.['session_num']
  if (typeof declared === 'string' || typeof declared === 'number') {
    return `eval_sess_${sha256(JSON.stringify([obs.scope, declared]))}`
  }
  const parts = obs.obs_id.split(':')
  if (parts.length >= 3) {
    const sessPart = parts.slice(0, -1).join('_').replace(/[^a-zA-Z0-9_-]/gu, '_')
    return `sess_${sessPart}`
  }
  return `eval_sess_${ns.replace(/[^a-zA-Z0-9_-]/gu, '_')}`
}

function parseObsList(raw: unknown): EvalObsInput[] {
  if (!Array.isArray(raw)) throw new Error('Invalid payload: observations must be an array')
  const out: EvalObsInput[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error('Invalid payload: observation entry must be an object')
    const obsId = readString(item, 'obs_id', '')
    const scope = readString(item, 'scope', '')
    if (!obsId || !scope) throw new Error('Invalid payload: observation missing obs_id or scope')
    const metaRaw = item['metadata']
    const speakerId = readString(item, 'speaker_id', '')
    const identityKind = item['speaker_identity_kind']
    const speakerRole = item['speaker_role']
    if (speakerRole != null && speakerRole !== 'tool' && speakerRole !== 'assistant'
      && speakerRole !== 'user' && speakerRole !== 'system' && speakerRole !== 'external') {
      throw new Error('Invalid payload: unsupported observation speaker_role')
    }
    if (identityKind != null && identityKind !== 'declared' && identityKind !== 'role' && identityKind !== 'unavailable') {
      throw new Error('Invalid payload: unsupported observation speaker_identity_kind')
    }
    out.push({
      obs_id: obsId,
      scope,
      content: readString(item, 'content', ''),
      occurred_at: readString(item, 'occurred_at', ''),
      recorded_at: readString(item, 'recorded_at', ''),
      source_kind: readString(item, 'source_kind', 'direct_statement'),
      original_source_id: readString(item, 'original_source_id', obsId),
      target_ids: readStringArray(item['target_ids']),
      ...(speakerId ? { speaker_id: speakerId } : {}),
      ...(identityKind != null ? { speaker_identity_kind: identityKind } : {}),
      ...(speakerRole != null ? { speaker_role: speakerRole } : {}),
      ...(isRecord(metaRaw) && Object.keys(metaRaw).length > 0 ? { metadata: metaRaw } : {}),
    })
  }
  return out
}

function parseQuestionList(raw: unknown): EvalQuestionInput[] {
  if (!Array.isArray(raw)) throw new Error('Invalid payload: questions must be an array')
  const out: EvalQuestionInput[] = []
  for (const item of raw) {
    if (!isRecord(item)) throw new Error('Invalid payload: question entry must be an object')
    const qid = readString(item, 'question_id', '')
    if (!qid) throw new Error('Invalid payload: question missing question_id')
    out.push({
      question_id: qid,
      question: readString(item, 'question', ''),
      permitted_observation_cutoff: readString(item, 'permitted_observation_cutoff', ''),
      as_of_valid_time: readString(item, 'as_of_valid_time', ''),
      as_of_recorded_time: readString(item, 'as_of_recorded_time', ''),
    })
  }
  return out
}

function effectiveRecordedTime(question: EvalQuestionInput): string {
  const cutoffs = [Date.parse(question.permitted_observation_cutoff), Date.parse(question.as_of_recorded_time)]
  if (!cutoffs.every(Number.isFinite)) throw new Error('Invalid question recorded-time cutoff')
  return new Date(Math.min(...cutoffs)).toISOString()
}

function compareCausalQuestions(a: EvalQuestionInput, b: EvalQuestionInput): number {
  return effectiveRecordedTime(a).localeCompare(effectiveRecordedTime(b)) || a.question_id.localeCompare(b.question_id)
}

function compareSourceRecordedTime(a: EvalObsInput, b: EvalObsInput): number {
  return Date.parse(a.recorded_at) - Date.parse(b.recorded_at)
}

function parseRunClusterPayload(rawText: string): RunClusterPayload {
  const parsed: unknown = JSON.parse(rawText)
  if (!isRecord(parsed)) throw new Error('Invalid JSON body: expected object')
  const tenantId = readString(parsed, 'tenant_id', '')
  const scopes = readStringArray(parsed['scopes'])
  if (!tenantId || scopes.length === 0) throw new Error('Invalid payload: tenant_id and non-empty scopes required')
  const overridesRaw = parsed['overrides']
  return {
    tenant_id: tenantId,
    scopes,
    condition_id: readString(parsed, 'condition_id', 'unknown'),
    overrides: isRecord(overridesRaw) ? overridesRaw : {},
    observations: parseObsList(parsed['observations']),
    questions: parseQuestionList(parsed['questions']),
  }
}

function parseRunRetrievalArmsPayload(rawText: string): RunRetrievalArmsPayload {
  const parsed: unknown = JSON.parse(rawText)
  if (!isRecord(parsed)) throw new Error('Invalid JSON body: expected object')
  const tenantId = readString(parsed, 'tenant_id', '')
  const scopes = readStringArray(parsed['scopes'])
  if (!tenantId || scopes.length === 0) throw new Error('Invalid payload: tenant_id and non-empty scopes required')
  const armsRaw = parsed['arms']
  if (!Array.isArray(armsRaw) || armsRaw.length === 0) throw new Error('Invalid payload: non-empty arms required')
  const arms: ArmSpecInput[] = []
  for (const entry of armsRaw) {
    if (!isRecord(entry)) throw new Error('Invalid payload: arm must be an object')
    const armId = readString(entry, 'arm_id', '')
    if (!armId) throw new Error('Invalid payload: arm missing arm_id')
    const ov = entry['overrides']
    arms.push({ arm_id: armId, overrides: isRecord(ov) ? ov : {} })
  }
  return {
    tenant_id: tenantId,
    scopes,
    observations: parseObsList(parsed['observations']),
    questions: parseQuestionList(parsed['questions']),
    arms,
  }
}

function resolveBridgeConditionSpec(
  conditionId: string,
  overrides: Readonly<Record<string, unknown>>,
): ResolvedBridgeConditionSpec {
  if (
    /^V\d+_/u.test(conditionId)
    && (!conditionId.startsWith('V9_') || readString(overrides, 'engine_version', '') !== ENGINE_VERSION)
  ) {
    throw new Error(`Condition ${conditionId} requires its pinned historical runtime`)
  }
  const retired = [
    'observation_log_enabled', 'observation_log_context_tokens', 'observation_log_max_tokens',
    'observation_log_max_segments', 'observer_prior_log_max_tokens', 'observer_prior_log_max_segments',
    'observer_coreference_turns', 'observer_tool_result_max_tokens', 'observe_max_output_tokens',
    'timeline_max_tokens', 'timeline_fold_max_input_tokens', 'timeline_fold_max_attempts', 'evidence_gap_state_enabled',
    'max_recall_rounds', 'retrieval_rounds_max', 'stall_limit', 'ppr_passage_weight',
  ]
  const retiredSetting = retired.find(key => Object.hasOwn(overrides, key))
  if (retiredSetting !== undefined) {
    throw new Error(`The V9 engine cannot run retired setting "${retiredSetting}"`)
  }
  const rawChannels = readString(overrides, 'retrieval_channels', 'hybrid')
  const retrievalChannels: 'bm25_only' | 'dense_only' | 'hybrid' =
    rawChannels === 'bm25_only' ? 'bm25_only' : rawChannels === 'dense_only' ? 'dense_only' : 'hybrid'
  const consolidationMode = readString(overrides, 'consolidation_mode', 'v3_llm_native')
  const simpleRagOnly = conditionId === 'B2_event_rag' || consolidationMode === 'disabled'
  const maxContextTokens = readNumber(
    overrides,
    'max_context_tokens',
    readNumber(overrides, 'memory_context_tokens', DEFAULT_PIPELINE_CONFIG.recall.max_context_tokens),
  )
  const packBudgetTokens = readNumber(overrides, 'context_pack_budget_tokens', maxContextTokens)
  if (!Number.isSafeInteger(packBudgetTokens) || packBudgetTokens < 1) {
    throw new Error('The context pack budget must be a positive token count')
  }
  const readerTokenizer = overrides['reader_tokenizer']
  if (readerTokenizer !== undefined && readerTokenizer !== 'model_port' && readerTokenizer !== 'o200k_base') {
    throw new Error('The reader tokenizer must be model_port or o200k_base')
  }
  const edgeInvalidation = readBool(overrides, 'edge_invalidation', readBool(overrides, 'bitemporal_enabled', true))
  const sourceOnly = readBool(overrides, 'source_only', false)
  return {
    synthesis_enabled: !sourceOnly && readBool(overrides, 'synthesis_enabled', DEFAULT_PIPELINE_CONFIG.retain.synthesis_enabled),
    ppr_fact_seed_count: readNumber(overrides, 'ppr_fact_seed_count', DEFAULT_PIPELINE_CONFIG.recall.ppr_fact_seed_count),
    ppr_synonymy_max_neighbors: readNumber(overrides, 'ppr_synonymy_max_neighbors', DEFAULT_PIPELINE_CONFIG.recall.ppr_synonymy_max_neighbors),
    ppr_synonymy_max_entities: readNumber(overrides, 'ppr_synonymy_max_entities', DEFAULT_PIPELINE_CONFIG.recall.ppr_synonymy_max_entities),
    simple_memcell_rag_only: simpleRagOnly,
    retrieval_channels: retrievalChannels,
    reflect_enabled: !simpleRagOnly && !sourceOnly && readBool(overrides, 'reflect_enabled', true),
    manual_reflect: !simpleRagOnly && !sourceOnly && readBool(overrides, 'manual_reflect', false),
    edge_invalidation: !simpleRagOnly && edgeInvalidation,
    active_only: readBool(overrides, 'active_only', edgeInvalidation),
    reranker_enabled: readBool(overrides, 'reranker_enabled', true),
    max_context_tokens: maxContextTokens,
    max_retrieval_model_tokens: readNumber(overrides, 'max_retrieval_model_tokens', DEFAULT_PIPELINE_CONFIG.recall.max_retrieval_model_tokens),
    context_pack_budget_tokens: packBudgetTokens,
    reader_tokenizer: readerTokenizer ?? 'model_port',
    window_target_tokens: readNumber(
      overrides,
      'window_target_tokens',
      DEFAULT_PIPELINE_CONFIG.retain.window_target_tokens,
    ),
    window_max_tokens: readNumber(
      overrides,
      'max_window_tokens',
      DEFAULT_PIPELINE_CONFIG.retain.window_max_tokens,
    ),
    window_max_spans: readNumber(
      overrides,
      'window_max_spans',
      DEFAULT_PIPELINE_CONFIG.retain.window_max_spans,
    ),
    passage_target_tokens: readNumber(
      overrides,
      'passage_target_tokens',
      DEFAULT_PIPELINE_CONFIG.retain.passage_target_tokens,
    ),
    passage_max_tokens: readNumber(
      overrides,
      'passage_max_tokens',
      DEFAULT_PIPELINE_CONFIG.retain.passage_max_tokens,
    ),
    rrf_k: readNumber(overrides, 'rrf_k', DEFAULT_PIPELINE_CONFIG.recall.rrf_k),
    temporal_timeline_enabled: !simpleRagOnly && readBool(overrides, 'temporal_timeline_enabled', true),
    memscenes_enabled: !simpleRagOnly && readBool(overrides, 'memscenes_enabled', DEFAULT_PIPELINE_CONFIG.reflect.session_scenes_enabled),
    superseded_shield_enabled: !simpleRagOnly && readBool(overrides, 'superseded_shield_enabled', true),
    source_neighbor_radius: readNumber(overrides, 'source_neighbor_radius', DEFAULT_PIPELINE_CONFIG.recall.source_neighbor_radius),
    skip_semantic_derivation: sourceOnly,
    navigate_sources: !sourceOnly && readBool(overrides, 'navigate_sources', true),
    include_source_speaker: readBool(overrides, 'include_source_speaker', true),
    env_extractor_enabled: !simpleRagOnly && readBool(overrides, 'env_extractor_enabled', true),
    graph_expansion_enabled: !simpleRagOnly && readBool(overrides, 'graph_expansion_enabled', true),
    max_parallel_windows: readNumber(overrides, 'max_parallel_windows', DEFAULT_PIPELINE_CONFIG.retain.max_parallel_windows),
    recent_context_units: readNumber(overrides, 'recent_context_units', DEFAULT_PIPELINE_CONFIG.retain.recent_context_units),
    reconcile_batch_max_input_tokens: readNumber(overrides, 'reconcile_batch_max_input_tokens', DEFAULT_PIPELINE_CONFIG.retain.reconcile_batch_max_input_tokens),
    reconcile_candidates_per_search: readNumber(overrides, 'reconcile_candidates_per_search', DEFAULT_PIPELINE_CONFIG.retain.reconcile_candidates_per_search),
    consolidation_trigger_tokens: readNumber(overrides, 'consolidation_trigger_tokens', DEFAULT_PIPELINE_CONFIG.reflect.consolidation_trigger_tokens),
    community_max_input_tokens: readNumber(overrides, 'community_max_input_tokens', DEFAULT_PIPELINE_CONFIG.reflect.community_max_input_tokens),
    rerank_candidates: readNumber(overrides, 'rerank_candidates', DEFAULT_PIPELINE_CONFIG.recall.rerank_candidates),
    ppr_damping: readNumber(overrides, 'ppr_damping', DEFAULT_PIPELINE_CONFIG.recall.ppr_damping),
    ppr_query_temperature: readNumber(overrides, 'ppr_query_temperature', DEFAULT_PIPELINE_CONFIG.recall.ppr_query_temperature),
    max_gap_rounds: readNumber(overrides, 'max_gap_rounds', DEFAULT_PIPELINE_CONFIG.recall.max_gap_rounds),
    max_gap_queries_per_round: readNumber(overrides, 'max_gap_queries_per_round', DEFAULT_PIPELINE_CONFIG.recall.max_gap_queries_per_round),
    submodular_facet_count: readNumber(overrides, 'submodular_facet_count', DEFAULT_PIPELINE_CONFIG.recall.submodular_facet_count),
    submodular_cost_exponent: readNumber(overrides, 'submodular_cost_exponent', DEFAULT_PIPELINE_CONFIG.recall.submodular_cost_exponent),
  }
}

function emptyUsage(): BucketUsage {
  return { prompt_tokens: 0, completion_tokens: 0, thoughts_tokens: 0, estimated_usd: 0, latency_ms_total: 0, model_calls: 0, cache_hits: 0 }
}

function addLedgerEntries(target: BucketUsage, entries: readonly ModelRunRecord[]): void {
  for (const e of entries) {
    target.prompt_tokens += Number(e.promptTokens ?? 0)
    target.completion_tokens += Number(e.completionTokens ?? 0)
    target.estimated_usd += Number(e.estimatedCostUsd ?? 0)
    target.latency_ms_total += Number(e.latencyMs ?? 0)
    target.model_calls += 1
    if (e.cacheHit) target.cache_hits += 1
  }
}

function mergeUsage(a: BucketUsage, b: BucketUsage): BucketUsage {
  return {
    prompt_tokens: a.prompt_tokens + b.prompt_tokens,
    completion_tokens: a.completion_tokens + b.completion_tokens,
    thoughts_tokens: a.thoughts_tokens + b.thoughts_tokens,
    estimated_usd: a.estimated_usd + b.estimated_usd,
    latency_ms_total: a.latency_ms_total + b.latency_ms_total,
    model_calls: a.model_calls + b.model_calls,
    cache_hits: a.cache_hits + b.cache_hits,
  }
}

function classifyMemoryLayer(candidate: unknown): EvalMemoryLayer {
  if (!isRecord(candidate)) return 'unknown'
  const kind = readString(candidate, 'object_kind', '')
  if (kind === 'memcell' || kind === 'raw_passage' || kind === 'raw_observation') return 'layer0'
  if (kind === 'mental_model' || kind === 'episode' || kind === 'trajectory') return 'layer1'
  if (kind === 'fact' || kind === 'procedure') return 'layer2'
  const objId = readString(candidate, 'object_id', '')
  if (objId.startsWith('mc_') || objId.startsWith('MC:') || objId.startsWith('psg_')) return 'layer0'
  if (objId.startsWith('mm_') || objId.startsWith('MM:') || objId.startsWith('ep_')) return 'layer1'
  if (objId.startsWith('fact_') || objId.startsWith('F:')) return 'layer2'
  return 'unknown'
}

function extractLayerOriginSummary(candidates: readonly unknown[]): {
  readonly counts: LayerOriginCounts
  readonly items: readonly { readonly object_id: string; readonly layer: EvalMemoryLayer }[]
} {
  const counts: LayerOriginCounts = { layer0: 0, layer1: 0, layer2: 0, unknown: 0 }
  const items: { readonly object_id: string; readonly layer: EvalMemoryLayer }[] = []
  for (const cand of candidates) {
    const layer = classifyMemoryLayer(cand)
    counts[layer] += 1
    if (isRecord(cand)) {
      items.push({ object_id: readString(cand, 'object_id', ''), layer })
    }
  }
  return { counts, items: items.slice(0, 20) }
}

function sumTelemetryCounter(telemetry: MemoryTelemetry, counterName: string): number {
  const counters = telemetry.snapshot().counters
  let total = 0
  for (const [k, v] of Object.entries(counters)) {
    if (k === counterName || k.startsWith(`${counterName}{`) || k.startsWith(`${counterName}|`)) {
      total += v
    }
  }
  return total
}

function wrapStorageForSpec(
  base: CompleteMemoryStoragePort,
  spec: ResolvedBridgeConditionSpec,
  telemetry?: V3ClusterTelemetry,
): CompleteMemoryStoragePort {
  if (
    telemetry === undefined
    && spec.edge_invalidation
    && spec.active_only
    && spec.retrieval_channels === 'hybrid'
    && spec.temporal_timeline_enabled
    && spec.memscenes_enabled
    && spec.superseded_shield_enabled
    && spec.env_extractor_enabled
  ) {
    return base
  }
  const timelineEnabled = spec.temporal_timeline_enabled
  const modelEnabled = (model: { readonly model_kind: string }): boolean =>
    (timelineEnabled || model.model_kind !== 'timeline')
    && (spec.memscenes_enabled || model.model_kind !== 'topic')
    && (spec.env_extractor_enabled || model.model_kind !== 'environment')
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'searchByTimeRange' && !spec.temporal_timeline_enabled) {
        return async () => ({ memcells: [], facts: [] })
      }
      if (prop === 'markMemCellsSupersededByFact' && !spec.superseded_shield_enabled) {
        return async () => 0
      }
      if (prop === 'upsertMentalModel') {
        const orig = target.upsertMentalModel.bind(target)
        return async (...args: Parameters<CompleteMemoryStoragePort['upsertMentalModel']>) => {
          return modelEnabled(args[0]) ? orig(...args) : args[0]
        }
      }
      if (prop === 'upsertMentalModelIfCurrent') {
        const orig = target.upsertMentalModelIfCurrent.bind(target)
        return async (...args: Parameters<CompleteMemoryStoragePort['upsertMentalModelIfCurrent']>) =>
          modelEnabled(args[0]) ? orig(...args) : null
      }
      if (prop === 'listMentalModels') {
        const orig = target.listMentalModels.bind(target)
        return async (query: Parameters<CompleteMemoryStoragePort['listMentalModels']>[0]) => {
          const rows = await orig(query)
          return rows.filter(modelEnabled)
        }
      }
      if (prop === 'searchMentalModelsBm25') {
        const orig = target.searchMentalModelsBm25.bind(target)
        return async (query: Parameters<CompleteMemoryStoragePort['searchMentalModelsBm25']>[0]) => {
          const rows = await orig(query)
          return rows.filter(hit => modelEnabled(hit.model))
        }
      }
      if (prop === 'searchMentalModelsDense') {
        const orig = target.searchMentalModelsDense.bind(target)
        return async (query: Parameters<CompleteMemoryStoragePort['searchMentalModelsDense']>[0]) => {
          const rows = await orig(query)
          return rows.filter(hit => modelEnabled(hit.model))
        }
      }
      if (prop === 'commitMemCell' && telemetry !== undefined) {
        const orig = target.commitMemCell.bind(target)
        return async (...args: Parameters<CompleteMemoryStoragePort['commitMemCell']>) => {
          const res = await orig(...args)
          if (!res.dedup_hit) telemetry.memcell_count += 1
          return res
        }
      }
      if (prop === 'commitConsolidation' && telemetry !== undefined) {
        return async (input: Parameters<MemoryStoragePort['commitConsolidation']>[0]) => {
          const rows = await target.commitConsolidation(input)
          for (const r of rows) {
            if (r.epistemic_status === 'invalidated' || r.epistemic_status === 'superseded' || r.valid_to !== null) {
              telemetry.invalidated_facts_count += 1
            } else {
              telemetry.active_facts_count += 1
            }
          }
          return rows
        }
      }
      if (prop === 'invalidateGraphEdges' && !spec.edge_invalidation) {
        return async () => 0
      }
      if (prop === 'listFacts' && !spec.active_only) {
        return async (query: Parameters<MemoryStoragePort['listFacts']>[0]) =>
          target.listFacts({ ...query, activeOnly: false, include_superseded: true })
      }
      if (prop === 'searchBm25') {
        return async (query: Parameters<MemoryStoragePort['searchBm25']>[0]) => {
          if (spec.retrieval_channels === 'dense_only') return []
          return target.searchBm25({
            ...query,
            ...(spec.active_only ? {} : { activeOnly: false, valid_time: { relation: 'any' as const } }),
          })
        }
      }
      if (prop === 'searchDense') {
        return async (query: Parameters<MemoryStoragePort['searchDense']>[0]) => {
          if (spec.retrieval_channels === 'bm25_only') return []
          return target.searchDense({
            ...query,
            ...(spec.active_only ? {} : { activeOnly: false, valid_time: { relation: 'any' as const } }),
          })
        }
      }
      if (prop === 'listAuthorizedGraphEdges' && !spec.active_only) {
        return async (query: Parameters<MemoryStoragePort['listAuthorizedGraphEdges']>[0]) =>
          target.listAuthorizedGraphEdges({ ...query, activeOnly: false })
      }
      const val: unknown = Reflect.get(target, prop, receiver)
      return typeof val === 'function' ? val.bind(target) : val
    },
  })
}

let mpsLockTail: Promise<void> = Promise.resolve()
async function withMpsLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = mpsLockTail
  let release = (): void => {}
  mpsLockTail = new Promise<void>((r) => { release = r })
  await prev
  try {
    return await fn()
  } finally {
    release()
  }
}

type EmbedInput = Parameters<MemoryModelPort['embed']>[0]
type EmbedOutput = Awaited<ReturnType<MemoryModelPort['embed']>>

interface PendingDocEmbed {
  readonly input: EmbedInput
  readonly resolve: (value: EmbedOutput) => void
  readonly reject: (reason: unknown) => void
}

const DOC_EMBED_MAX_BATCH_TEXTS = process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1' ? 128 : 32
const DOC_EMBED_COALESCE_MS = 30

async function embedLengthSorted(base: MemoryModelPort, input: EmbedInput): Promise<EmbedOutput> {
  if (input.texts.length <= 1) {
    return withMpsLock(() => base.embed(input))
  }
  const order = input.texts.map((text, idx) => ({ text, idx })).sort((a, b) => a.text.length - b.text.length)
  const sortedTexts = order.map(item => item.text)
  const res = await withMpsLock(() => base.embed({ ...input, texts: sortedTexts }))
  const restoredVectors = new Array<EmbedOutput['vectors'][number]>(order.length)
  for (let i = 0; i < order.length; i += 1) {
    const item = order[i]
    const vec = res.vectors[i]
    if (item !== undefined && vec !== undefined) {
      restoredVectors[item.idx] = vec
    }
  }
  return { ...res, vectors: restoredVectors }
}

function createCoalescedEmbedder(base: MemoryModelPort): MemoryModelPort['embed'] {
  const queues = new Map<string, PendingDocEmbed[]>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const flushKey = (spaceId: string): void => {
    const existingTimer = timers.get(spaceId)
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer)
      timers.delete(spaceId)
    }
    const pending = queues.get(spaceId)
    if (pending === undefined || pending.length === 0) return
    queues.delete(spaceId)

    let cursor = 0
    while (cursor < pending.length) {
      const batch: PendingDocEmbed[] = []
      const mergedTexts: string[] = []
      while (cursor < pending.length) {
        const entry = pending.at(cursor)
        if (entry === undefined) break
        if (batch.length > 0 && mergedTexts.length + entry.input.texts.length > DOC_EMBED_MAX_BATCH_TEXTS) {
          break
        }
        batch.push(entry)
        for (const t of entry.input.texts) mergedTexts.push(t)
        cursor += 1
      }
      const first = batch.at(0)
      if (first === undefined) continue
      void embedLengthSorted(base, {
        ...first.input,
        texts: mergedTexts,
      }).then(
        (res) => {
          let offset = 0
          const totalTexts = Math.max(1, mergedTexts.length)
          for (const entry of batch) {
            const count = entry.input.texts.length
            const slice = res.vectors.slice(offset, offset + count)
            offset += count
            entry.resolve({
              ...res,
              vectors: slice,
              tokens_used: Math.round((res.tokens_used * count) / totalTexts),
              latency_ms: Math.round((res.latency_ms * count) / totalTexts),
            })
          }
        },
        (err: unknown) => {
          for (const entry of batch) entry.reject(err)
        },
      )
    }
  }

  return async (input: EmbedInput): Promise<EmbedOutput> => {
    if (input.bypass_cache === true || input.role !== 'document' || input.texts.length >= DOC_EMBED_MAX_BATCH_TEXTS) {
      return embedLengthSorted(base, input)
    }
    const spaceId = input.embedding_space_id
    return new Promise<EmbedOutput>((resolve, reject) => {
      const list = queues.get(spaceId) ?? []
      list.push({ input, resolve, reject })
      queues.set(spaceId, list)
      let bufferedTexts = 0
      for (const item of list) bufferedTexts += item.input.texts.length
      if (bufferedTexts >= DOC_EMBED_MAX_BATCH_TEXTS) {
        flushKey(spaceId)
        return
      }
      if (!timers.has(spaceId)) {
        timers.set(spaceId, setTimeout(() => { flushKey(spaceId) }, DOC_EMBED_COALESCE_MS))
      }
    })
  }
}

function wrapModelsForSpec(base: MemoryModelPort): MemoryModelPort {
  const coalescedEmbed = createCoalescedEmbedder(base)
  return {
    ...base,
    async embed(input) {
      return coalescedEmbed(input)
    },
    async rerank(input) {
      const sorted = [...input.candidates].sort((a, b) => a.text.length - b.text.length)
      return withMpsLock(() => base.rerank({ ...input, candidates: sorted }))
    },
  }
}

function buildConditionPipelineConfig(spec: ResolvedBridgeConditionSpec) {
  const resilient = process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1'
  return resolvePipelineConfig({
    retain: {
      synthesis_enabled: spec.synthesis_enabled,
      window_target_tokens: spec.window_target_tokens,
      window_max_tokens: spec.window_max_tokens,
      window_max_spans: spec.window_max_spans,
      passage_target_tokens: spec.passage_target_tokens,
      passage_max_tokens: spec.passage_max_tokens,
      max_parallel_windows: spec.max_parallel_windows,
      recent_context_units: spec.recent_context_units,
      reconcile_batch_max_input_tokens: spec.reconcile_batch_max_input_tokens,
      reconcile_candidates_per_search: spec.reconcile_candidates_per_search,
    },
    reflect: {
      session_scenes_enabled: spec.memscenes_enabled,
      consolidation_trigger_tokens: spec.consolidation_trigger_tokens,
      community_max_input_tokens: spec.community_max_input_tokens,
    },
    recall: {
      ppr_fact_seed_count: spec.ppr_fact_seed_count,
      ppr_synonymy_max_neighbors: spec.ppr_synonymy_max_neighbors,
      ppr_synonymy_max_entities: spec.ppr_synonymy_max_entities,
      ppr_damping: spec.ppr_damping,
      ppr_query_temperature: spec.ppr_query_temperature,
      candidate_per_branch: DEFAULT_PIPELINE_CONFIG.recall.candidate_per_branch,
      rrf_k: spec.rrf_k,
      reader_tokenizer: spec.reader_tokenizer,
      rerank_candidates: spec.rerank_candidates,
      max_gap_rounds: spec.max_gap_rounds,
      max_gap_queries_per_round: spec.max_gap_queries_per_round,
      submodular_facet_count: spec.submodular_facet_count,
      submodular_cost_exponent: spec.submodular_cost_exponent,
      max_context_tokens: spec.max_context_tokens,
      max_retrieval_model_tokens: spec.max_retrieval_model_tokens,
      source_neighbor_radius: spec.source_neighbor_radius,
    },
    runtime: {
      embedding_space_id: EMBEDDING_SPACE_ID,
      embedding_dim: 1024,
      ...(resilient ? {
        llm_deadline_ms: 900_000,
        rerank_deadline_ms: 300_000,
        transient_retry_attempts: 6,
        retain_max_output_tokens: 32_768,
        reflect_max_output_tokens: 32_768,
      } : {}),
    },
  } satisfies { [Section in 'retain' | 'reflect' | 'recall' | 'runtime']: Partial<PipelineConfig[Section]> })
}

interface TenantStorageHandle {
  readonly baseStorage: CompleteMemoryStoragePort
  readonly cleanup: () => Promise<void>
}

async function openIsolatedTenantStorage(
  backend: EvalStorageBackend,
  pgEngine: PgMemoryEngine | null,
  tenantId: string,
  scopes: readonly QualifiedNamespace[],
): Promise<TenantStorageHandle> {
  const embeddingRevision = requirePinnedModelRevision(EMBEDDING_MODEL)
  if (backend === 'embedded') {
    const nonce = randomBytes(6).toString('hex')
    const dbPath = join(tmpdir(), `orsus-eval-embedded-v3-${nonce}.sqlite`)
    const embedded = createEmbeddedMemoryStorage({ dbPath })
    await embedded.registerEmbeddingSpace({
      tenant_id: tenantId,
      embedding_space_id: EMBEDDING_SPACE_ID,
      model_id: EMBEDDING_MODEL,
      model_revision: embeddingRevision,
      tokenizer_revision: embeddingRevision,
      dimensions: 1024,
      pooling: 'last_valid_token',
      normalize: true,
      query_template_version: 'memory-query-v1',
      document_template_version: 'none',
      status: 'active',
      created_at: new Date().toISOString(),
    })
    return {
      baseStorage: embedded,
      cleanup: async () => {
        embedded.close()
        for (const suffix of ['', '-wal', '-shm']) {
          const p = `${dbPath}${suffix}`
          if (existsSync(p)) {
            rmSync(p, { force: true })
          }
        }
      },
    }
  }

  if (pgEngine === null) {
    throw new Error('PG engine unavailable for --storage pg')
  }
  for (const sc of scopes) {
    await pgEngine.scopes.ensureScope({ tenantId, scopeSet: scopes }, { scopeId: sc, namespaceKind: evalNamespaceKind(sc) })
  }
  await pgEngine.search.registerEmbeddingSpace(
    { tenantId, scopeSet: [...scopes] },
    {
      embeddingSpaceId: EMBEDDING_SPACE_ID,
      modelId: EMBEDDING_MODEL,
      modelRevision: embeddingRevision,
      tokenizerRevision: embeddingRevision,
      dimensions: 1024,
      storageType: 'vector_1024',
      pooling: 'last_valid_token',
      normalize: true,
      queryTemplateVersion: 'memory-query-v1',
      documentTemplateVersion: 'none',
      maxInputTokens: 8192,
      outputDtype: 'float16',
      distanceMetric: 'cosine',
      status: 'active',
    },
  )
  return {
    baseStorage: new PgStorageAdapter(pgEngine),
    cleanup: async () => {
      if (process.env.ORSUS_EVAL_RESILIENT_TRANSPORT !== '1') return
      try {
        await purgePgTenantRows(pgEngine, tenantId)
      } catch (_cleanupErr) {
        // Ignore best-effort tenant cleanup failure after cluster response succeeded.
      }
    },
  }
}

let cachedTenantTables: readonly string[] | null = null

async function purgePgTenantRows(pgEngine: PgMemoryEngine, tenantId: string): Promise<void> {
  await pgEngine.conn.withMigratorClient(async (client) => {
    if (cachedTenantTables === null) {
      const tblRes = await client.query<{ readonly table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_schema = 'memory' AND column_name = 'tenant_id'
         ORDER BY table_name`,
      )
      const priorityLast = new Set(['observations', 'scope_state', 'embedding_spaces'])
      const all = tblRes.rows.map(r => r.table_name)
      cachedTenantTables = [
        ...all.filter(t => !priorityLast.has(t)),
        ...all.filter(t => priorityLast.has(t)),
      ]
    }
    const tables = cachedTenantTables
    for (let pass = 0; pass < 2; pass += 1) {
      let hadFkErr = false
      for (const tbl of tables) {
        try {
          await client.query(`DELETE FROM memory."${tbl}" WHERE tenant_id = $1`, [tenantId])
        } catch (_fkErr) {
          hadFkErr = true
        }
      }
      if (!hadFkErr) break
    }
  })
}

const FAST_SOURCE_UNIT_DENSE_SQL = `WITH top_pe AS MATERIALIZED (
  SELECT rp.passage_id, rp.namespace, rp.observation_id, rp.session_id, rp.sequence,
         rp.start_code_point, rp.end_code_point, rp.speaker_id, rp.epistemic_role,
         rp.event_time, rp.recorded_at, rp.superseded_at, rp.superseded_by_fact_id, rp.text,
         o.content_sha256, o.canonical_content_sha256,
         o.metadata->>'original_source_id' AS original_source_id,
         o.metadata->>'evidence_family_id' AS evidence_family_id,
         (1.0 - (pe.vector_1024 <=> $4::vector(1024)))::double precision AS score
  FROM memory.passage_embeddings pe
  JOIN memory.raw_passages rp ON rp.tenant_id = pe.tenant_id AND rp.namespace = pe.namespace AND rp.passage_id = pe.passage_id
  JOIN memory.observations o ON o.tenant_id = rp.tenant_id AND o.namespace = rp.namespace AND o.observation_id = rp.observation_id
  WHERE pe.tenant_id = $1 AND pe.embedding_space_id = $2 AND pe.namespace = ANY($3::text[])
    AND pe.dimensions = $5 AND pe.vector_1024 IS NOT NULL
    AND rp.source_atom AND rp.retention_status = 'active'
    AND o.retention_status = 'active' AND o.parent_observation_id IS NULL
    AND rp.recorded_at <= $6::timestamptz
    AND ($7::timestamptz IS NULL OR COALESCE(rp.event_time, rp.recorded_at) <= $7::timestamptz)
    AND ($8::timestamptz IS NULL OR rp.superseded_at IS NULL OR $8::timestamptz < rp.superseded_at)
    AND NOT EXISTS (SELECT 1 FROM memory.layer0_tombstones lt WHERE lt.tenant_id = $1 AND lt.target_type = 'passage' AND lt.target_id = rp.passage_id)
    AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND ((t.target_type = 'scope' AND t.scope_id = rp.namespace) OR (t.target_type = 'observation' AND t.target_id IN (o.observation_id, o.metadata->>'original_source_id'))))
  ORDER BY (1.0 - (pe.vector_1024 <=> $4::vector(1024)))::double precision DESC
  LIMIT $9
)
SELECT tp.passage_id, tp.namespace, tp.observation_id, tp.session_id, tp.sequence,
       tp.start_code_point, tp.end_code_point, tp.speaker_id, tp.epistemic_role,
       tp.event_time, tp.recorded_at, tp.superseded_at, tp.superseded_by_fact_id, tp.text,
       tp.content_sha256, tp.canonical_content_sha256,
       tp.original_source_id, tp.evidence_family_id,
       pe2.vector_1024::text AS vector_text,
       tp.score
FROM top_pe tp
JOIN memory.passage_embeddings pe2
  ON pe2.tenant_id = $1 AND pe2.passage_id = tp.passage_id AND pe2.embedding_space_id = $2
ORDER BY tp.score DESC`

const FAST_ASSERTION_DENSE_SQL = `WITH top_facts AS MATERIALIZED (
  SELECT f.fact_id, f.revision, f.namespace, f.statement, f.valid_from, f.valid_to,
         f.recorded_from, f.recorded_to, f.source_refs, f.supersedes_fact_id,
         f.supersedes_fact_ids, f.extends_fact_ids, f.epistemic_kind, f.epistemic_status,
         (1.0 - (er.vector_1024 <=> $4::vector(1024)))::double precision AS score
  FROM memory.embedding_records er
  JOIN memory.fact_versions f ON f.tenant_id = er.tenant_id AND f.fact_id = er.object_id AND f.revision = er.object_revision
  WHERE er.tenant_id = $1 AND er.object_type = 'fact' AND er.chunk_index = 0
    AND er.embedding_space_id = $2 AND er.namespace = ANY($3::text[]) AND er.dimensions = $5 AND er.vector_1024 IS NOT NULL
    AND f.retention_status = 'active' AND f.epistemic_status NOT IN ('invalidated', 'pending_revalidation')
    AND f.recorded_from <= $6::timestamptz AND (f.recorded_to IS NULL OR $6::timestamptz < f.recorded_to)
    AND ($7::timestamptz IS NULL OR f.valid_from <= $7::timestamptz)
    AND ($8::timestamptz IS NULL OR f.valid_to IS NULL OR $8::timestamptz < f.valid_to)
    AND NOT EXISTS (SELECT 1 FROM memory.tombstones t WHERE t.tenant_id = $1 AND ((t.target_type = 'scope' AND t.scope_id = f.namespace) OR (t.target_type = 'fact' AND t.target_id = f.fact_id)))
  ORDER BY (1.0 - (er.vector_1024 <=> $4::vector(1024)))::double precision DESC
  LIMIT $9
),
filtered_facts AS MATERIALIZED (
  SELECT * FROM top_facts tf
  WHERE (tf.source_refs = '[]'::jsonb OR memory.select_fact_assertion_refs($1, tf.namespace, tf.source_refs, tf.recorded_from) <> '[]'::jsonb)
  ORDER BY tf.score DESC
  LIMIT $10
)
SELECT ff.fact_id, ff.revision, ff.namespace, ff.statement, ff.valid_from, ff.valid_to,
       ff.recorded_from, ff.recorded_to, ff.source_refs, ff.supersedes_fact_id,
       ff.supersedes_fact_ids, ff.extends_fact_ids, ff.epistemic_kind, ff.epistemic_status,
       er2.vector_1024::text AS vector_text,
       ff.score
FROM filtered_facts ff
JOIN memory.embedding_records er2
  ON er2.tenant_id = $1 AND er2.object_type = 'fact' AND er2.object_id = ff.fact_id
 AND er2.object_revision = ff.revision AND er2.embedding_space_id = $2 AND er2.chunk_index = 0
ORDER BY ff.score DESC`

function installFastDenseQueryWrapper(pgEngine: PgMemoryEngine): void {
  const conn = pgEngine.conn
  const origWithTx = conn.withTenantTransaction.bind(conn)
  conn.withTenantTransaction = (ctx, fn, options) => origWithTx(ctx, (client) => {
    const wrappedClient = new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === 'query') {
          const origQuery = target.query.bind(target)
          return (...args: Parameters<typeof target.query>) => {
            const sql = args[0]
            const values = args[1]
            if (typeof sql === 'string' && Array.isArray(values)) {
              if (sql.includes('FROM memory.passage_embeddings pe') && sql.includes('COALESCE(pe.vector_1024::text') && values.length === 9 && values[4] === 1024) {
                return origQuery(FAST_SOURCE_UNIT_DENSE_SQL, values)
              }
              if (sql.includes('WITH top_facts AS MATERIALIZED') && sql.includes('COALESCE(er.vector_1024::text') && values.length === 10 && values[4] === 1024) {
                return origQuery(FAST_ASSERTION_DENSE_SQL, values)
              }
            }
            return origQuery(...args)
          }
        }
        const val: unknown = Reflect.get(target, prop, receiver)
        return typeof val === 'function' ? val.bind(target) : val
      },
    })
    return fn(wrappedClient)
  }, options)
}

function getPrimaryScope(scopes: readonly QualifiedNamespace[]): QualifiedNamespace {
  const first = scopes.at(0)
  if (first === undefined) {
    throw new Error('At least one authorized scope is required')
  }
  return first
}

function mapSpeakerRole(sk: string): 'tool' | 'assistant' | 'external' {
  if (sk === 'tool_result' || sk === 'tool_output') return 'tool'
  if (sk === 'agent_output' || sk === 'agent_handoff') return 'assistant'
  return 'external'
}

function observationSpeakerId(obs: EvalObsInput): string {
  return obs.speaker_id ?? `Unattributed source ${sha256(JSON.stringify([obs.scope, 'unavailable', obs.obs_id]))}`
}

function mapSourceKind(
  sk: string,
  envExtractorEnabled = true,
): 'tool_result' | 'tool_output' | 'quote' | 'agent_output' | 'direct_statement' {
  if (!envExtractorEnabled && (sk === 'tool_result' || sk === 'tool_output')) return 'direct_statement'
  if (sk === 'tool_output') return 'tool_output'
  if (sk === 'tool_result') return 'tool_result'
  if (sk === 'quote') return 'quote'
  if (sk === 'agent_output' || sk === 'agent_handoff') return 'agent_output'
  return 'direct_statement'
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function collectEvidenceIds(
  candidates: RetrievalResult['candidates'],
  dbToOrigObs: ReadonlyMap<string, string>,
): string[] {
  const evidenceIds: string[] = []
  const seen = new Set<string>()
  const pushOrig = (id: string | undefined): void => {
    if (!id) return
    const mapped = dbToOrigObs.get(id)
    if (mapped !== undefined && !seen.has(mapped)) {
      seen.add(mapped)
      evidenceIds.push(mapped)
    }
  }
  for (const cand of candidates) {
    const observations = [...(cand.source_observation_ids ?? []), ...cand.source_refs.map(ref => ref.observation_id)]
    for (const id of observations) pushOrig(id)
  }
  return evidenceIds
}

function collectPresentedEvidenceIds(
  pack: ContextPack,
  retrieval: RetrievalResult,
  dbToOrigObs: ReadonlyMap<string, string>,
  itemIds: readonly string[] = pack.reader_presented_ids,
): string[] {
  const presentedIds = new Set(itemIds)
  const candidates = retrieval.candidates
    .filter(candidate => presentedIds.has(candidate.memory_version_id))
  const observations = new Set(candidates.flatMap(candidate =>
    [...(candidate.source_observation_ids ?? []), ...candidate.source_refs.map(ref => ref.observation_id)]
      .map(id => dbToOrigObs.get(id)).filter(id => id !== undefined),
  ))
  for (const chain of pack.chronological_chains ?? []) {
    for (const entry of chain.superseded_entries) {
      if (!presentedIds.has(`F:${entry.fact_id}:v${entry.revision}`)) continue
      for (const ref of entry.source_refs ?? []) {
        const id = dbToOrigObs.get(ref.observation_id)
        if (id !== undefined) observations.add(id)
      }
    }
  }
  return [...observations]
}

interface EvalExactSourceSpan {
  readonly source_id: string
  readonly start: number
  readonly end: number
  readonly offset_unit: 'unicode_code_point'
  readonly source_sha256: string
  readonly rendered_start: number
  readonly rendered_end: number
  readonly excerpt_sha256: string
}

function verifyPresentedSourceSpans(
  pack: ContextPack,
  dbToOrigObs: ReadonlyMap<string, string>,
  observations: ReadonlyMap<string, EvalObsInput>,
): EvalExactSourceSpan[] {
  if (pack.presented_rendered_sha256 !== sha256(pack.rendered_untrusted_section)) {
    throw new Error('The rendered source pack checksum does not match the reader input')
  }
  const rendered = Array.from(pack.rendered_untrusted_section)
  if (pack.presented_source_spans === undefined) throw new Error('The bridge received no chronological source span receipt')
  return pack.presented_source_spans.flatMap(span => {
    if (span.source_coordinate_space !== 'literal_v2') return []
    const sourceId = dbToOrigObs.get(span.observation_id)
    const source = sourceId === undefined ? undefined : observations.get(sourceId)
    if (source === undefined || span.namespace !== toQualifiedNamespace(source.scope)) {
      throw new Error('The rendered source span lacks authenticated source identity')
    }
    const original = Array.from(source.content)
    const sourceHash = sha256(source.content)
    const excerpt = original.slice(span.start, span.end).join('')
    if (span.offset_unit !== 'unicode_code_point' || span.source_content_hash !== sourceHash
      || span.start < 0 || span.end <= span.start || span.end > original.length
      || span.rendered_start < 0 || span.rendered_end > rendered.length
      || span.rendered_end - span.rendered_start !== span.end - span.start
      || rendered.slice(span.rendered_start, span.rendered_end).join('') !== excerpt
      || span.excerpt_sha256 !== sha256(excerpt)) {
      throw new Error('The rendered source span does not match its authenticated source text')
    }
    return [{
      source_id: source.obs_id, start: span.start, end: span.end,
      source_sha256: sourceHash, offset_unit: 'unicode_code_point',
      rendered_start: span.rendered_start, rendered_end: span.rendered_end, excerpt_sha256: span.excerpt_sha256,
    }]
  })
}

function collectNonLiteralSourceIds(pack: ContextPack, dbToOrigObs: ReadonlyMap<string, string>): string[] {
  const ids = new Set<string>()
  for (const span of pack.presented_source_spans ?? []) {
    if (span.source_coordinate_space === 'literal_v2') continue
    const sourceId = dbToOrigObs.get(span.observation_id)
    if (sourceId !== undefined) ids.add(sourceId)
  }
  return [...ids]
}

function collectRenderedEvidence(
  pack: ContextPack,
  retrieval: RetrievalResult,
  dbToOrigObs: ReadonlyMap<string, string>,
  observations: ReadonlyMap<string, EvalObsInput>,
  validAtIso?: string,
  recordedCutoffIso?: string,
) {
  const exactSpans = verifyPresentedSourceSpans(pack, dbToOrigObs, observations)
  const validAtMs = validAtIso === undefined ? undefined : Date.parse(validAtIso)
  const recordedMs = recordedCutoffIso === undefined ? undefined : Date.parse(recordedCutoffIso)
  const withinQueryTime = (sourceId: string): boolean => {
    if (validAtMs === undefined && recordedMs === undefined) return true
    const obs = observations.get(sourceId)
    if (obs === undefined) return false
    if (validAtMs !== undefined && Number.isFinite(validAtMs) && Date.parse(obs.occurred_at) > validAtMs) return false
    if (recordedMs !== undefined && Number.isFinite(recordedMs) && Date.parse(obs.recorded_at) > recordedMs) return false
    return true
  }
  const spans = new Set(pack.presented_source_spans?.map(span => span.memory_version_id) ?? [])
  const supportIds = pack.reader_presented_ids.filter(id => !spans.has(id))
  const supportingSources = collectPresentedEvidenceIds(pack, retrieval, dbToOrigObs, supportIds).filter(withinQueryTime)
  const nonLiteralSources = collectNonLiteralSourceIds(pack, dbToOrigObs).filter(withinQueryTime)
  return {
    presented_source_ids: [...new Set([...exactSpans.map(span => span.source_id), ...supportingSources, ...nonLiteralSources])],
    presented_exact_spans: exactSpans,
    presented_non_literal_source_ids: nonLiteralSources,
    presented_support_source_ids: supportingSources,
    navigation_source_ids: collectPresentedEvidenceIds(pack, retrieval, dbToOrigObs, pack.supporting_navigation_ids ?? []).filter(withinQueryTime),
  }
}

async function runSimpleMemCellRagCluster(
  openView: (tenantId: string) => Promise<TenantStorageHandle>,
  models: MemoryModelPort,
  tenantId: string,
  scopes: readonly QualifiedNamespace[],
  payload: RunClusterPayload,
  spec: ResolvedBridgeConditionSpec,
  isAborted: () => boolean,
  flushLedger: (bucket: BucketUsage) => void,
): Promise<{
  readonly questions: readonly Record<string, unknown>[]
  readonly v3Telemetry: V3ClusterTelemetry
  readonly retainUsage: BucketUsage
  readonly retrievalUsage: BucketUsage
}> {
  const retainUsage = emptyUsage()
  const retrievalUsage = emptyUsage()
  const v3Telemetry: V3ClusterTelemetry = {
    memcell_count: 0,
    active_facts_count: 0,
    invalidated_facts_count: 0,
    mental_models_count: 0,
    observations_ingested: 0,
  }

  const orderedQuestions = [...payload.questions].sort(compareCausalQuestions)
  const allObs = [...payload.observations].sort(compareSourceRecordedTime)
  type RawFragment = EvalObsInput & { readonly offset: number; readonly sourceHash: string }
  const spansByPassage = new Map<string, EvalExactSourceSpan[]>()
  const displayTextByPassage = new Map<string, string>()
  const questionOutputs: Record<string, unknown>[] = []
  const distinctIndexedSources = new Set<string>()
  const sourceFingerprints = new Map<EvalObsInput, string>()
  let openedViews = 0
  let view: (TenantStorageHandle & { readonly key: string; readonly tenantId: string }) | undefined
  const countTokens = (text: string): number => models.countTokens?.(text) ?? estimateTokensConservative(text)
  const readerTokens = await resolveReaderTokenCounter(spec.reader_tokenizer, models)
  const contextBudget = spec.context_pack_budget_tokens
  const observationHeader = (item: EvalObsInput): string => {
    const attribution = item.speaker_identity_kind === 'declared' ? observationSpeakerId(item) : 'unavailable'
    const session = item.metadata?.['session_id'] ?? item.metadata?.['session_num'] ?? deriveSessionId(item.scope, item)
    return `[occurred=${item.occurred_at} recorded=${item.recorded_at} session=${JSON.stringify(session)} speaker=${JSON.stringify(attribution)} role=${item.speaker_role ?? mapSpeakerRole(item.source_kind)}] `
  }
  const renderObservation = (item: EvalObsInput): string => observationHeader(item) + item.content
  const retrievalDocument = (item: EvalObsInput): string => sourceDocumentText({
    text: item.content,
    speaker_id: item.speaker_id,
    speaker_identity_kind: item.speaker_identity_kind ?? 'unavailable',
    speaker_role: item.speaker_role ?? mapSpeakerRole(item.source_kind),
    event_time: item.occurred_at,
  })

  const indexView = async (storage: CompleteMemoryStoragePort, viewTenantId: string, observations: readonly EvalObsInput[]): Promise<void> => {
    const sessions = new Map<string, { readonly ns: QualifiedNamespace; readonly sessionId: string; readonly items: EvalObsInput[] }>()
    for (const obs of observations) {
      const ns = toQualifiedNamespace(obs.scope)
      const sessionId = deriveSessionId(ns, obs)
      const key = JSON.stringify([ns, sessionId])
      const previous = sessions.get(key)
      if (previous === undefined) sessions.set(key, { ns, sessionId, items: [obs] })
      else previous.items.push(obs)
    }
    const toCommit: MemCellRecord[] = []
    for (const group of sessions.values()) {
      let sequence = 0
      let chunk: RawFragment[] = []
      let chunkTokens = 0
      const pushChunk = (): void => {
        if (chunk.length === 0) return
        const last = chunk.at(-1)
        if (last === undefined) return
        const seqStart = sequence + 1
        const seqEnd = sequence + chunk.length
        sequence = seqEnd
        const text = chunk.map(retrievalDocument).join('\n')
        const hash = sha256(`${group.ns}|${group.sessionId}|${String(seqStart)}|${text}`)
        const memcellId = `mc_${hash.slice(0, 20)}`
        displayTextByPassage.set(memcellId, chunk.map(renderObservation).join('\n'))
        const spans: EvalExactSourceSpan[] = []
        let renderedOffset = 0
        for (const item of chunk) {
          const excerptLength = Array.from(item.content).length
          const renderedStart = renderedOffset + Array.from(observationHeader(item)).length
          const renderedEnd = renderedStart + excerptLength
          if (excerptLength > 0) spans.push({
            source_id: item.obs_id, start: item.offset, end: item.offset + excerptLength,
            source_sha256: item.sourceHash, offset_unit: 'unicode_code_point',
            rendered_start: renderedStart, rendered_end: renderedEnd, excerpt_sha256: sha256(item.content),
          })
          renderedOffset = renderedEnd + 1
        }
        spansByPassage.set(memcellId, spans)
        const eventTimes = chunk.map(item => Date.parse(item.occurred_at))
        toCommit.push({
          memcell_id: memcellId,
          tenant_id: viewTenantId,
          namespace: group.ns,
          session_id: group.sessionId,
          seq_start: seqStart,
          seq_end: seqEnd,
          observation_ids: chunk.map(o => o.obs_id),
          source_event_ids: chunk.map(o => o.obs_id),
          time_start: new Date(Math.min(...eventTimes)).toISOString(),
          time_end: new Date(Math.max(...eventTimes)).toISOString(),
          text,
          content_hash: hash,
          retention_status: 'active',
          embedding_space_id: EMBEDDING_SPACE_ID,
          created_at: new Date(last.recorded_at).toISOString(),
        })
        chunk = []
        chunkTokens = 0
      }
      const append = (item: RawFragment): void => {
        const tokenCount = countTokens(retrievalDocument(item) + '\n')
        if (tokenCount > spec.passage_max_tokens) {
          const characters = Array.from(item.content)
          const middle = Math.floor(characters.length / 2)
          if (middle < 1) throw new Error('Raw passage token budget cannot fit an observation fragment')
          append({ ...item, content: characters.slice(0, middle).join('') })
          append({ ...item, offset: item.offset + middle, content: characters.slice(middle).join('') })
          return
        }
        if (chunk.length > 0 && chunkTokens + tokenCount > spec.passage_target_tokens) {
          pushChunk()
        }
        chunk.push(item)
        chunkTokens += tokenCount
      }
      for (const item of group.items) {
        append({ ...item, offset: 0, sourceHash: sha256(item.content) })
      }
      pushChunk()
    }

    if (toCommit.length === 0) return
    const committed: MemCellRecord[] = []
    for (const mc of toCommit) {
      const res = await storage.commitMemCell(mc)
      committed.push(res.memcell)
      if (!res.dedup_hit) v3Telemetry.memcell_count += 1
    }
    for (let i = 0; i < committed.length; i += DOC_EMBED_MAX_BATCH_TEXTS) {
      const slice = committed.slice(i, i + DOC_EMBED_MAX_BATCH_TEXTS)
      const emb = await models.embed({
        texts: slice.map(c => c.text),
        role: 'document',
        embedding_space_id: EMBEDDING_SPACE_ID,
      })
      const byNs = new Map<QualifiedNamespace, { readonly memcell_id: string; readonly vector: readonly number[] }[]>()
      for (let j = 0; j < slice.length; j += 1) {
        const mc = slice.at(j)
        const vec = emb.vectors.at(j)
        if (mc === undefined || vec === undefined) throw new Error('Raw indexing did not receive a vector for every eligible passage')
        const list = byNs.get(mc.namespace) ?? []
        list.push({ memcell_id: mc.memcell_id, vector: vec })
        byNs.set(mc.namespace, list)
      }
      for (const [ns, embeddings] of byNs.entries()) {
        await storage.upsertMemCellEmbeddings({
          tenant_id: viewTenantId,
          namespace: ns,
          embedding_space_id: EMBEDDING_SPACE_ID,
          model_fingerprint: `${emb.model_id}@${emb.model_revision}`,
          embeddings,
        })
      }
    }
  }

  try {
    for (const q of orderedQuestions) {
      if (isAborted()) throw new Error('client_aborted')
      const tC0 = performance.now()
      const cutoff = effectiveRecordedTime(q)
      const eligible = selectRawView(allObs, scopes, cutoff, q.as_of_valid_time)
      const members = eligible.map(obs => {
        const existing = sourceFingerprints.get(obs)
        if (existing !== undefined) return existing
        const fingerprint = sha256(JSON.stringify(obs))
        sourceFingerprints.set(obs, fingerprint)
        return fingerprint
      })
      const viewKey = sha256(JSON.stringify(members))
      const viewReused = view?.key === viewKey
      if (view === undefined || view.key !== viewKey) {
        const previous = view
        view = undefined
        await previous?.cleanup()
        const viewTenantId = `${tenantId}-raw-${++openedViews}`
        view = { ...await openView(viewTenantId), key: viewKey, tenantId: viewTenantId }
        spansByPassage.clear()
        displayTextByPassage.clear()
        await indexView(view.baseStorage, view.tenantId, eligible)
        for (const key of members) distinctIndexedSources.add(key)
        v3Telemetry.observations_ingested = distinctIndexedSources.size
      }
      const storage = view.baseStorage
      const viewConstructionMs = performance.now() - tC0
      retainUsage.latency_ms_total += viewConstructionMs
      flushLedger(retainUsage)

      const tR0 = performance.now()
      const deadlineMs = DEFAULT_PIPELINE_CONFIG.runtime.llm_deadline_ms
      const remainingMs = () => Math.max(0, Math.floor(deadlineMs - (performance.now() - tR0)))
      const modelDeadline = () => Math.min(DEFAULT_PIPELINE_CONFIG.runtime.rerank_deadline_ms, remainingMs())
      const queryTokens = countTokens(q.question)
      const embedDeadline = modelDeadline()
      const qEmb = eligible.length > 0 && queryTokens <= spec.max_retrieval_model_tokens && embedDeadline > 0 ? await models.embed({
        texts: [q.question],
        role: 'query',
        embedding_space_id: EMBEDDING_SPACE_ID,
        deadline_ms: embedDeadline,
      }) : undefined
      const qVec = qEmb?.vectors.at(0)
      let retrievalModelTokens = qEmb?.tokens_used ?? 0
      let retrievalModelCalls = qEmb === undefined ? 0 : 1
      const degradedChannels = eligible.length > 0 && qVec === undefined ? ['dense'] : []
      // Every passage in this tenant was built from the query's authorized source view.
      const [bmHits, denseHits] = await Promise.all([
        storage.searchMemCellsBm25({
          tenant_id: view.tenantId,
          namespaces: scopes,
          query: q.question,
          valid_time: { relation: 'any' },
          recorded_time_cutoff: cutoff,
          limit: DEFAULT_PIPELINE_CONFIG.recall.candidate_per_branch,
        }),
        qVec !== undefined
          ? storage.searchMemCellsDense({
            tenant_id: view.tenantId,
            namespaces: scopes,
            query_vector: qVec,
            embedding_space_id: EMBEDDING_SPACE_ID,
            valid_time: { relation: 'any' },
            recorded_time_cutoff: cutoff,
            limit: DEFAULT_PIPELINE_CONFIG.recall.candidate_per_branch,
          })
          : Promise.resolve([]),
      ])

      const scores = new Map<string, { readonly mc: MemCellRecord; score: number }>()
      for (let i = 0; i < bmHits.length; i += 1) {
        const h = bmHits.at(i)
        if (h === undefined) continue
        const cur = scores.get(h.memcell.memcell_id)
        const inc = 1 / (spec.rrf_k + i + 1)
        if (cur === undefined) scores.set(h.memcell.memcell_id, { mc: h.memcell, score: inc })
        else cur.score += inc
      }
      for (let i = 0; i < denseHits.length; i += 1) {
        const h = denseHits.at(i)
        if (h === undefined) continue
        const cur = scores.get(h.memcell.memcell_id)
        const inc = 1 / (spec.rrf_k + i + 1)
        if (cur === undefined) scores.set(h.memcell.memcell_id, { mc: h.memcell, score: inc })
        else cur.score += inc
      }
      const ranked = [...scores.values()]
        .sort((a, b) => b.score - a.score || a.mc.memcell_id.localeCompare(b.mc.memcell_id))
        .slice(0, DEFAULT_PIPELINE_CONFIG.recall.rerank_candidates)
      let rerankTokensAvailable = Math.max(0, spec.max_retrieval_model_tokens - Math.max(queryTokens, retrievalModelTokens))
      const rerankable = []
      for (const candidate of ranked) {
        const cost = queryTokens + countTokens(candidate.mc.text)
        if (cost > rerankTokensAvailable) break
        rerankable.push(candidate)
        rerankTokensAvailable -= cost
      }
      if (spec.reranker_enabled && rerankable.length < ranked.length) degradedChannels.push('reranker_budget')
      const rerankDeadline = modelDeadline()
      if (spec.reranker_enabled && rerankable.length > 0 && rerankDeadline === 0) degradedChannels.push('reranker_deadline')
      if (spec.reranker_enabled && rerankable.length > 0 && rerankDeadline > 0) {
        const reranked = await models.rerank({
          query: q.question,
          candidates: rerankable.map(({ mc }) => ({ id: mc.memcell_id, text: mc.text })),
          deadline_ms: rerankDeadline,
        })
        retrievalModelTokens += reranked.tokens_used
        retrievalModelCalls += 1
        const logits = new Map(reranked.scores.map(result => [result.id, result.raw_logit]))
        ranked.sort((a, b) =>
          (logits.get(b.mc.memcell_id) ?? -Infinity) - (logits.get(a.mc.memcell_id) ?? -Infinity) || b.score - a.score,
        )
      }
      const lines: string[] = []
      const presentedIds = new Set<string>()
      const presentedSpans: EvalExactSourceSpan[] = []
      const header = '### Conversation Excerpts'
      const emptyContext = '(No relevant memories found.)'
      const emptyContextTokens = readerTokens.count(emptyContext)
      let contextText = emptyContextTokens <= contextBudget ? emptyContext : ''
      let contextPackTokens = contextText === '' ? 0 : emptyContextTokens
      let nextPassageOffset = Array.from(header).length + 1
      for (const entry of ranked) {
        const display = displayTextByPassage.get(entry.mc.memcell_id)
        if (display === undefined) throw new Error('Raw retrieval returned a passage without an authenticated display receipt')
        const next = `${header}\n${[...lines, display].join('\n\n')}`
        const nextTokens = readerTokens.count(next)
        if (nextTokens > contextBudget) continue
        contextText = next
        contextPackTokens = nextTokens
        lines.push(display)
        for (const oid of entry.mc.observation_ids) presentedIds.add(oid)
        for (const span of spansByPassage.get(entry.mc.memcell_id) ?? []) {
          presentedSpans.push({
            ...span, rendered_start: nextPassageOffset + span.rendered_start, rendered_end: nextPassageOffset + span.rendered_end,
          })
        }
        nextPassageOffset += Array.from(display).length + 2
      }
      const retMs = performance.now() - tR0
      retrievalUsage.latency_ms_total += retMs
      flushLedger(retrievalUsage)
      questionOutputs.push({
        question_id: q.question_id,
        raw_view: {
          eligible_source_count: eligible.length,
          membership_sha256: viewKey,
          index_reused: viewReused,
          construction_latency_ms: Math.round(viewConstructionMs * 100) / 100,
        },
        context_text: contextText,
        context_text_sha256: sha256(contextText),
        evidence_source_ids: [...new Set(ranked.flatMap(({ mc }) => mc.observation_ids))],
        presented_source_ids: [...presentedIds],
        presented_exact_spans: presentedSpans,
        presented_support_source_ids: [],
        navigation_source_ids: [],
        degraded_channels: degradedChannels,
        retrieval_latency_ms: Math.round(retMs * 100) / 100,
        retrieval_stop_reason: remainingMs() === 0 ? 'deadline' : 'candidate_pool_exhausted',
        retrieval_remaining_budget: {
          retrieval_model_tokens: Math.max(0, spec.max_retrieval_model_tokens - retrievalModelTokens),
          deadline_ms: remainingMs(),
        },
        retrieved_candidate_count: ranked.length,
        context_pack_tokens: contextPackTokens,
        context_pack_token_measurement: readerTokens.measurement,
        retrieval_model_tokens: retrievalModelTokens,
        retrieval_model_calls: retrievalModelCalls,
        retrieval_model_token_limit: spec.max_retrieval_model_tokens,
        retrieval_document_version: SOURCE_DOCUMENT_VERSION,
        layer_origin_counts: { layer0: lines.length, layer1: 0, layer2: 0, unknown: 0 },
        layer_origins: [],
      })
    }
  } finally {
    const cleanupStarted = performance.now()
    await view?.cleanup()
    retainUsage.latency_ms_total += performance.now() - cleanupStarted
  }

  return { questions: questionOutputs, v3Telemetry, retainUsage, retrievalUsage }
}

async function syncExactFactCounts(
  baseStorage: CompleteMemoryStoragePort,
  tenantId: string,
  scopes: readonly QualifiedNamespace[],
  telemetry: V3ClusterTelemetry,
): Promise<void> {
  try {
    const allFacts = await baseStorage.listFacts({
      tenant_id: tenantId,
      namespaces: scopes,
      activeOnly: false,
      include_superseded: true,
      limit: 20_000,
    })
    let active = 0
    let invalidated = 0
    for (const f of allFacts) {
      if (f.valid_to !== null || f.epistemic_status === 'superseded' || f.epistemic_status === 'invalidated') {
        invalidated += 1
      } else {
        active += 1
      }
    }
    telemetry.active_facts_count = active
    telemetry.invalidated_facts_count = invalidated
    const syns = await baseStorage.listV9Syntheses(tenantId, scopes)
    if (syns.length > telemetry.mental_models_count) telemetry.mental_models_count = syns.length
  } catch {
    // Keep incremental commitConsolidation counts if storage rejects listFacts
  }
}

function appendModelReceiptBatch(path: string, entries: readonly ModelRunRecord[], phase: string, armId?: string): void {
  const records = entries.map(entry => JSON.stringify({
    state: 'metered',
    phase,
    ...(armId === undefined ? {} : { arm_id: armId }),
    role: entry.role,
    task: entry.taskType,
    model: entry.modelId,
    returned_model: entry.resolvedModel,
    model_revision: entry.modelRevision,
    attempt: entry.attempt,
    status: entry.status,
    error_code: entry.errorCode,
    validation_status: entry.validationStatus,
    prompt_version: entry.promptVersion,
    schema_version: entry.schemaVersion,
    schema_projection: entry.schemaProjection ?? null,
    structured_attempts: entry.structuredAttempts?.map(attempt => ({
      finish_reason: attempt.finishReason,
      failed_layer: attempt.failedLayer,
      issue_count: attempt.issueCount,
      issues: attempt.issues,
    })) ?? [],
    input_tokens: entry.promptTokens,
    output_tokens: entry.completionTokens,
    reasoning_tokens: entry.reasoningTokens,
    estimated_usd: entry.estimatedCostUsd,
  }))
  if (records.length === 0) return
  appendFileSync(path, `${records.join('\n')}\n`, { encoding: 'utf8', flush: true })
}

async function handleRunCluster(
  backend: EvalStorageBackend,
  pgEngine: PgMemoryEngine | null,
  credentials: ReturnType<typeof loadRuntimeCredentials>,
  provider: EvalProvider,
  payload: RunClusterPayload,
  requestAborted: () => boolean,
  frozenHistoryLimit?: number,
  validationReceiptDirectory?: string,
): Promise<Record<string, unknown>> {
  const tenantId = payload.tenant_id
  const scopes = payload.scopes.map(toQualifiedNamespace)
  const primaryScope = getPrimaryScope(scopes)
  const extraScopes = scopes.slice(1)
  const spec = resolveBridgeConditionSpec(payload.condition_id, payload.overrides)

  const principal: PrincipalContext = {
    tenant_id: tenantId,
    principal_id: 'eval_harness',
    actor_type: 'user',
    allowed_namespaces: scopes,
    writable_namespaces: scopes,
    deletable_namespaces: scopes,
    acl_version: 1,
  }

  const receiptPath = validationReceiptDirectory === undefined
    ? undefined
    : join(validationReceiptDirectory, `${createHash('sha256').update(tenantId).digest('hex')}.jsonl`)
  if (receiptPath !== undefined) {
    writeFileSync(receiptPath, `${JSON.stringify({
      state: 'started', condition_id: payload.condition_id, storage_backend: backend,
    })}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true })
  }
  let modelReceiptPhase = 'setup'
  let terminalFailure: EvalFailure | undefined
  let terminalProjection: RetainProjection | undefined
  let pipeline: MemoryPipeline | undefined
  let cleanupStorage: (() => Promise<void>) | undefined
  let receiptFailure: unknown
  let flushModelReceipts: (() => void) | undefined
  let receiptTimer: ReturnType<typeof setInterval> | undefined
  const frozenBudget = frozenHistoryLimit === undefined ? undefined : createV8FrozenBudget(frozenHistoryLimit)
  const isAborted = (): boolean => {
    if (receiptFailure !== undefined) throw new Error('Cannot persist validation model receipts', { cause: receiptFailure })
    return requestAborted()
  }
  try {
    let simClock = new Date('2026-01-01T00:00:00Z')
    const setClock = (iso: string | undefined): void => {
      if (!iso) return
      const ms = Date.parse(iso)
      if (!Number.isNaN(ms)) simClock = new Date(ms)
    }

    const resilient = process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1'
    const gateway = new ModelGateway({
      profile: buildGatewayProfile(provider),
      credentials,
      enableCaching: false,
      ...(frozenBudget !== undefined || validationReceiptDirectory !== undefined ? {
        transport: {
          backoff: { ...DEFAULT_BACKOFF_CONFIG, maxRetries: 0 },
          ...(frozenBudget === undefined ? {} : { fetchImpl: frozenBudget.fetchImpl }),
        },
      } : resilient ? {
        transport: {
          defaultTimeoutMs: 900_000,
          backoff: { ...DEFAULT_BACKOFF_CONFIG, maxRetries: 6, maxDelayMs: 60_000 },
        },
      } : {}),
    })
    if (receiptPath !== undefined) {
      let modelReceiptCursor = 0
      flushModelReceipts = () => {
        const entries = gateway.ledger.list()
        appendModelReceiptBatch(receiptPath, entries.slice(modelReceiptCursor), modelReceiptPhase)
        modelReceiptCursor = entries.length
      }
      const flush = flushModelReceipts
      receiptTimer = setInterval(() => {
        try {
          flush()
        } catch (error) {
          receiptFailure = error
        }
      }, 1_000)
      receiptTimer.unref()
    }
    const baseModels = createModelGatewayAdapter({ gateway, defaultTenantId: tenantId })
    const models = wrapModelsForSpec(baseModels)
    const v3Telemetry: V3ClusterTelemetry = {
      memcell_count: 0,
      active_facts_count: 0,
      invalidated_facts_count: 0,
      mental_models_count: 0,
      observations_ingested: 0,
    }
    const v4Telemetry: V4ClusterTelemetry = {
      superseded_memcells_shielded: 0,
      mental_model_kinds_breakdown: {},
    }
    if (spec.simple_memcell_rag_only) {
      modelReceiptPhase = 'raw_index_and_retrieval'
      let ledgerCursor = 0
      const simpleRes = await runSimpleMemCellRagCluster(
        viewTenantId => openIsolatedTenantStorage(backend, pgEngine, viewTenantId, scopes),
        models,
        tenantId,
        scopes,
        payload,
        spec,
        isAborted,
        (bucket) => {
          const entries = gateway.ledger.list()
          addLedgerEntries(bucket, entries.slice(ledgerCursor))
          ledgerCursor = entries.length
        },
      )
      return {
        tenant_id: tenantId,
        storage_backend: backend,
        condition_id: payload.condition_id,
        questions: simpleRes.questions,
        v3_cluster_telemetry: simpleRes.v3Telemetry,
        usage: {
          construction: simpleRes.retainUsage,
          retain: simpleRes.retainUsage,
          reflect: emptyUsage(),
          retrieval: simpleRes.retrievalUsage,
          maintenance: emptyUsage(),
        },
        raw_retrieval_only: true,
        frozen_history_budget: frozenBudget?.snapshot(),
        writer_model_calls: gateway.ledger.list().filter(entry =>
          entry.role === 'writer_llm' || entry.role === 'resolver_llm',
        ).length,
      }
    }

    const handle = await openIsolatedTenantStorage(backend, pgEngine, tenantId, scopes)
    cleanupStorage = handle.cleanup
    const storage = wrapStorageForSpec(handle.baseStorage, spec, v3Telemetry)
    const math = createMemoryMathAdapter()
    const config = buildConditionPipelineConfig(spec)
    const pipeTelemetry = new MemoryTelemetry()
    const activePipeline = new MemoryPipeline({ storage, models, math, config, telemetry: pipeTelemetry, now: () => simClock })
    pipeline = activePipeline

    const retainUsage = emptyUsage()
    const reflectUsage = emptyUsage()
    const retrievalUsage = emptyUsage()
    const maintenanceUsage = emptyUsage()

    let ledgerCursor = 0
    const flushLedger = (bucket: BucketUsage): void => {
      const all = gateway.ledger.list()
      if (all.length > ledgerCursor) {
        addLedgerEntries(bucket, all.slice(ledgerCursor))
        ledgerCursor = all.length
      }
    }

    const orderedQuestions = [...payload.questions].sort(compareCausalQuestions)
    const allObs = [...payload.observations].sort(compareSourceRecordedTime)
    const obsDbMap = new Map<string, string>()
    const inputObservations = new Map(allObs.map(obs => [obs.obs_id, obs]))
    const dbToOrigObs = new Map<string, string>()
    const retainProjection = new EvalRetainProjection()
    const sourceEncoding = new EvalSourceEncoding()
    const sourceEncodingService: PrincipalContext = {
      ...principal, actor_type: 'service', principal_id: 'eval_source_encoding', deletable_namespaces: [],
    }
    let obsIdx = 0
    let writeParallelWindows = 0
    let episodesCommitted = 0
    const questionOutputs: Record<string, unknown>[] = []
    const queryConcurrency = resilient ? Math.max(1, Number(process.env.ORSUS_EVAL_QUERY_CONCURRENCY ?? '8')) : 1
    const cutoffGroups: { readonly cutoff: string; readonly questions: EvalQuestionInput[] }[] = []
    for (const q of orderedQuestions) {
      const c = effectiveRecordedTime(q)
      const prev = cutoffGroups.at(-1)
      if (prev !== undefined && prev.cutoff === c) prev.questions.push(q)
      else cutoffGroups.push({ cutoff: c, questions: [q] })
    }

    for (const group of cutoffGroups) {
      const cutoff = group.cutoff
      if (isAborted()) throw new Error('client_aborted')
      flushModelReceipts?.()
      modelReceiptPhase = 'retain'
      const touchedSessions = new Map<string, { readonly ns: QualifiedNamespace; readonly sessionId: string }>()
      const touchedScopes = new Set<QualifiedNamespace>()
      const tRetainStart = performance.now()

      while (obsIdx < allObs.length) {
        const obs = allObs.at(obsIdx)
        if (obs === undefined || Date.parse(obs.recorded_at) > Date.parse(cutoff)) break
        obsIdx += 1
        setClock(obs.recorded_at)
        const ns = toQualifiedNamespace(obs.scope)
        if (obs.source_kind === 'deletion_request') {
          flushModelReceipts?.()
          modelReceiptPhase = 'maintenance'
          const mapped = obs.target_ids.map(tid => obsDbMap.get(tid) ?? tid)
          const tM0 = performance.now()
          const forgotten = await pipeline.forget(principal, {
            request_id: `del_${tenantId}_${obs.obs_id}`,
            idempotency_key: `del:${tenantId}:${obs.obs_id}`,
            namespace: ns,
            target_observation_ids: mapped,
            reason: obs.content,
          })
          retainProjection.withdraw(ns, simClock, forgotten.deletion_epoch, forgotten.closure.observation_ids)
          sourceEncoding.withdraw(forgotten.closure.observation_ids)
          maintenanceUsage.latency_ms_total += performance.now() - tM0
          flushLedger(maintenanceUsage)
          flushModelReceipts?.()
          modelReceiptPhase = 'retain'
        } else {
          const sid = deriveSessionId(ns, obs)
          const ing = await pipeline.ingest(principal, {
            idempotency_key: `obs:${tenantId}:${obs.obs_id}`,
            namespace: ns,
            session_id: sid,
            source_id: obs.original_source_id,
            source_event_id: obs.obs_id,
            event_time: obs.occurred_at,
            speaker_id: observationSpeakerId(obs),
            speaker_role: obs.speaker_role ?? mapSpeakerRole(obs.source_kind),
            source_kind: mapSourceKind(obs.source_kind, spec.env_extractor_enabled),
            original_source_id: obs.original_source_id,
            content: obs.content,
            ...(spec.env_extractor_enabled && obs.metadata ? { metadata: obs.metadata } : {}),
          })
          retainProjection.ingest(ns, sid, simClock, ing)
          sourceEncoding.ingest(ns, ing)
          v3Telemetry.observations_ingested += 1
          obsDbMap.set(obs.obs_id, ing.observation_id)
          dbToOrigObs.set(ing.observation_id, obs.obs_id)
          touchedSessions.set(`${ns}|${sid}`, { ns, sessionId: sid })
          touchedScopes.add(ns)
        }
      }

      await sourceEncoding.converge(pipeline, sourceEncodingService, isAborted)
      const sessionsByNs = new Map<QualifiedNamespace, string[]>()
      for (const sess of touchedSessions.values()) {
        const list = sessionsByNs.get(sess.ns) ?? []
        list.push(sess.sessionId)
        sessionsByNs.set(sess.ns, list)
      }
      for (const [ns, sessionIds] of sessionsByNs) {
        if (isAborted()) throw new Error('client_aborted')
        const flushedBatch = await pipeline.flushSessions(principal, {
          namespace: ns,
          session_ids: sessionIds,
        })
        for (const flushed of flushedBatch) {
          writeParallelWindows = Math.max(writeParallelWindows, flushed.write_parallel_windows ?? 0)
          episodesCommitted += flushed.episodes_committed ?? 0
          retainProjection.record(flushed.namespace, flushed.session_id, simClock, flushed)
          if (flushed.derivation_failure === undefined) {
            await retainProjection.convergeSession(pipeline, sourceEncodingService, flushed.namespace, flushed.session_id, simClock, isAborted)
          }
        }
      }
      await pipeline.waitForConsolidation()
      retainUsage.latency_ms_total += performance.now() - tRetainStart
      flushLedger(retainUsage)
      flushModelReceipts?.()

      if (!spec.skip_semantic_derivation && (spec.manual_reflect || spec.reflect_enabled) && touchedScopes.size > 0) {
        modelReceiptPhase = 'reflect'
        const tRef0 = performance.now()
        for (const sc of touchedScopes) {
          if (isAborted()) throw new Error('client_aborted')
          const refRes = await pipeline.reflect(principal, { namespace: sc, force: false })
          v3Telemetry.mental_models_count += refRes.updated_models.length
          for (const mm of refRes.updated_models) {
            const mk = mm.model_kind
            v4Telemetry.mental_model_kinds_breakdown[mk] = (v4Telemetry.mental_model_kinds_breakdown[mk] ?? 0) + 1
          }
        }
        reflectUsage.latency_ms_total += performance.now() - tRef0
        flushLedger(reflectUsage)
        flushModelReceipts?.()
      }

      modelReceiptPhase = 'retrieval'
      setClock(cutoff)
      const groupQuestions = group.questions
      const groupOutputs = new Array<Record<string, unknown>>(groupQuestions.length)
      let nextQi = 0
      const runWorker = async (): Promise<void> => {
        for (;;) {
          const qi = nextQi
          nextQi += 1
          if (qi >= groupQuestions.length) return
          if (isAborted()) throw new Error('client_aborted')
          const q = groupQuestions[qi]
          if (q === undefined) continue
          const prevTimeRangeQ = sumTelemetryCounter(pipeTelemetry, 'memory_v4_time_range_queries_total')
          const prevAdjExp = sumTelemetryCounter(pipeTelemetry, 'memory_v4_adjacent_memcell_expansions_total')
          const prevSupShield = sumTelemetryCounter(pipeTelemetry, 'memory_v4_superseded_memcells_shielded_total')
          const tRet0 = performance.now()
          const explicitHistoricalValidTime = Date.parse(q.as_of_valid_time) < Date.parse(cutoff)
          const searchRes = await pipeline.search(principal, {
            namespace: primaryScope,
            additional_namespaces: extraScopes,
            query: q.question,
            ...(!spec.active_only
              ? { valid_time: { relation: 'any' as const } }
              : explicitHistoricalValidTime
                ? { valid_time: { relation: 'at' as const, at_utc: q.as_of_valid_time } }
                : {}),
            recorded_time_cutoff: cutoff,
            retrieval_mode: spec.retrieval_channels,
            budget: { memory_tokens: spec.max_context_tokens, retrieval_model_tokens: spec.max_retrieval_model_tokens },
            disable_reranker: !spec.reranker_enabled,
            include_mental_models: spec.reflect_enabled,
            graph_expansion: spec.graph_expansion_enabled,
          }, { navigateSources: spec.navigate_sources, referenceTime: new Date(cutoff) })
          const pack = await pipeline.buildContext(principal, {
            namespace: primaryScope,
            retrieval: searchRes,
            include_source_speaker: spec.include_source_speaker,
            budget: {
              c_ctx: spec.context_pack_budget_tokens + 2048,
              b_sys: 400,
              b_user: 256,
              b_tools: 256,
              b_recent: 256,
              b_out: 512,
              b_margin: 368,
            },
          })
          const retMs = performance.now() - tRet0
          retrievalUsage.latency_ms_total += retMs
          const qTimeRangeCount = Math.max(0, sumTelemetryCounter(pipeTelemetry, 'memory_v4_time_range_queries_total') - prevTimeRangeQ)
          const qAdjExpCount = Math.max(0, sumTelemetryCounter(pipeTelemetry, 'memory_v4_adjacent_memcell_expansions_total') - prevAdjExp)
          const qSupShieldCount = Math.max(0, sumTelemetryCounter(pipeTelemetry, 'memory_v4_superseded_memcells_shielded_total') - prevSupShield)
          v4Telemetry.superseded_memcells_shielded += qSupShieldCount

          const evidenceIds = collectEvidenceIds(searchRes.candidates, dbToOrigObs)
          const layerSummary = extractLayerOriginSummary(searchRes.candidates)

          groupOutputs[qi] = {
            question_id: q.question_id,
            retain_projection: retainProjection.summarize(scopes, q),
            retain_derivation_failure_codes: retainProjection.failureCodes(scopes, q),
            source_encoding: sourceEncoding.summarize(scopes),
            context_text: pack.rendered_untrusted_section,
            context_text_sha256: pack.presented_rendered_sha256,
            evidence_source_ids: evidenceIds,
            ...collectRenderedEvidence(pack, searchRes, dbToOrigObs, inputObservations, q.as_of_valid_time, cutoff),
            degraded_channels: [...searchRes.degraded_channels],
            retrieval_latency_ms: Math.round(retMs * 100) / 100,
            retrieval_stop_reason: searchRes.execution.stop_reason,
            retrieval_remaining_budget: searchRes.execution.remaining_budget,
            retrieved_candidate_count: searchRes.candidates.length,
            time_range_queries_count: qTimeRangeCount,
            adjacent_memcell_expansions_count: qAdjExpCount,
            superseded_memcells_filtered_count: qSupShieldCount,
            context_pack_tokens: pack.token_count,
            context_pack_token_measurement: pack.token_count_measurement,
            retrieval_model_tokens: searchRes.cost.tokens_used,
            retrieval_model_calls: searchRes.cost.model_calls,
            retrieval_model_token_limit: spec.max_retrieval_model_tokens,
            gap_rounds_used: searchRes.gap_rounds_used ?? 0,
            query_temporal_mode: searchRes.query_temporal_mode ?? 'longitudinal',
            celf_selected_by_granularity: pack.celf_selected_by_granularity ?? null,
            layer_origin_counts: layerSummary.counts,
            layer_origins: layerSummary.items,
          }
        }
      }
      const workers = Array.from({ length: Math.min(queryConcurrency, groupQuestions.length) }, () => runWorker())
      await Promise.all(workers)
      flushLedger(retrievalUsage)
      for (const out of groupOutputs) questionOutputs.push(out)
    }

    await syncExactFactCounts(handle.baseStorage, tenantId, scopes, v3Telemetry)
    const totalConstructionUsage = mergeUsage(retainUsage, reflectUsage)
    terminalProjection = retainProjection.summarize(scopes)
    return {
      tenant_id: tenantId,
      storage_backend: backend,
      condition_id: payload.condition_id,
      questions: questionOutputs,
      retain_projection: terminalProjection,
      frozen_history_budget: frozenBudget?.snapshot(),
      source_encoding: sourceEncoding.summarize(scopes),
      v3_cluster_telemetry: v3Telemetry,
      v4_cluster_telemetry: v4Telemetry,
      write_parallel_windows: writeParallelWindows,
      episodes_committed: episodesCommitted,
      writer_model_calls: gateway.ledger.list().filter(entry =>
        entry.role === 'writer_llm' || entry.role === 'resolver_llm',
      ).length,
      usage: {
        construction: totalConstructionUsage,
        retain: retainUsage,
        reflect: reflectUsage,
        retrieval: retrievalUsage,
        maintenance: maintenanceUsage,
      },
    }
  } catch (error: unknown) {
    if (process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1') {
      const msg = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      const cause = error instanceof Error && error.cause !== undefined ? ` | cause=${String(error.cause)}` : ''
      console.error(`[BRIDGE FAIL] tenant=${tenantId} phase=${modelReceiptPhase} err=${msg}${cause}`)
    }
    terminalFailure = classifyEvalFailure(error, modelReceiptPhase)
    throw new EvalClusterFailure(terminalFailure)
  } finally {
    if (receiptTimer !== undefined) clearInterval(receiptTimer)
    try {
      try {
        flushModelReceipts?.()
      } finally {
        await pipeline?.waitForConsolidation().catch(() => undefined)
        await cleanupStorage?.()
      }
    } catch (error: unknown) {
      terminalFailure ??= classifyEvalFailure(error, modelReceiptPhase)
      throw new EvalClusterFailure(terminalFailure)
    } finally {
      if (receiptPath !== undefined) {
        const terminal = terminalFailure === undefined
          ? { state: 'completed', retain_projection: terminalProjection }
          : { state: 'interrupted', failure: terminalFailure }
        appendFileSync(receiptPath, `${JSON.stringify({ ...terminal, frozen_history_budget: frozenBudget?.snapshot() })}\n`, { encoding: 'utf8', flush: true })
      }
    }
  }
}

async function handleRunConsolidatedArms(
  backend: EvalStorageBackend,
  pgEngine: PgMemoryEngine | null,
  credentials: ReturnType<typeof loadRuntimeCredentials>,
  provider: EvalProvider,
  payload: RunRetrievalArmsPayload,
  requestAborted: () => boolean,
  validationReceiptDirectory?: string,
): Promise<Record<string, unknown>> {
  const resilient = process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1'
  const isV9Grouped = resilient && payload.arms.length >= 1 && payload.arms.every(arm => arm.arm_id.startsWith('V9_'))
  const full = payload.arms[0]
  if (full === undefined) throw new Error('Consolidated arms require at least one arm')
  const baseSpec = resolveBridgeConditionSpec(full.arm_id, full.overrides)
  if (isV9Grouped) {
    const readOnlyKeys = new Set([
      'navigate_sources', 'include_source_speaker', 'max_context_tokens',
      'memory_context_tokens', 'context_pack_budget_tokens', 'max_retrieval_model_tokens',
    ])
    const commonOverrides = (overrides: Readonly<Record<string, unknown>>): string => JSON.stringify(
      Object.entries(overrides).filter(([key]) => !readOnlyKeys.has(key))
        .sort(([a], [b]) => a.localeCompare(b)),
    )
    if (baseSpec.simple_memcell_rag_only || baseSpec.skip_semantic_derivation
      || payload.arms.some(arm => commonOverrides(arm.overrides) !== commonOverrides(full.overrides))) {
      throw new Error('Grouped V9 controls must reuse the same authored construction and differ only at their declared read stage')
    }
  } else {
    const [, noRouting, noSpeaker] = payload.arms
    if (payload.arms.length !== 3 || full.arm_id !== 'V8_orsus_full'
      || noRouting?.arm_id !== 'V8_no_source_routing' || noSpeaker?.arm_id !== 'V8_no_speaker_context') {
      throw new Error('Grouped V8 validation requires the registered Full, no-routing, and no-speaker controls in order')
    }
    const commonOverrides = (overrides: Readonly<Record<string, unknown>>): string => JSON.stringify(
      Object.entries(overrides).filter(([key]) => key !== 'navigate_sources' && key !== 'include_source_speaker')
        .sort(([a], [b]) => a.localeCompare(b)),
    )
    const routingSpec = resolveBridgeConditionSpec(noRouting.arm_id, noRouting.overrides)
    const speakerSpec = resolveBridgeConditionSpec(noSpeaker.arm_id, noSpeaker.overrides)
    if (baseSpec.simple_memcell_rag_only || baseSpec.skip_semantic_derivation
      || !baseSpec.navigate_sources || !baseSpec.include_source_speaker
      || routingSpec.navigate_sources || !routingSpec.include_source_speaker
      || !speakerSpec.navigate_sources || speakerSpec.include_source_speaker
      || payload.arms.some(arm => commonOverrides(arm.overrides) !== commonOverrides(full.overrides))) {
      throw new Error('Grouped V8 controls must reuse the same authored construction and differ only at their declared read stage')
    }
  }
  const tenantId = payload.tenant_id
  const scopes = payload.scopes.map(toQualifiedNamespace)
  const primaryScope = getPrimaryScope(scopes)
  const extraScopes = scopes.slice(1)
  const principal: PrincipalContext = {
    tenant_id: tenantId,
    principal_id: 'eval_harness',
    actor_type: 'user',
    allowed_namespaces: scopes,
    writable_namespaces: scopes,
    deletable_namespaces: scopes,
    acl_version: 1,
  }

  const receiptPath = validationReceiptDirectory === undefined ? undefined : join(validationReceiptDirectory, `${sha256(tenantId)}.jsonl`)
  if (receiptPath !== undefined) {
    writeFileSync(receiptPath, `${JSON.stringify({
      state: 'started', condition_id: full.arm_id, shared_arm_ids: payload.arms.map(arm => arm.arm_id), storage_backend: backend,
    })}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true })
  }
  let phase = 'setup'
  let meteredArm: string | undefined
  let receiptFailure: unknown
  let receiptTimer: ReturnType<typeof setInterval> | undefined
  let flushReceipts: (() => void) | undefined
  let constructPipeline: MemoryPipeline | undefined
  let cleanup: (() => Promise<void>) | undefined
  let terminalFailure: EvalFailure | undefined
  let terminalProjection: RetainProjection | undefined
  const isAborted = (): boolean => {
    if (receiptFailure !== undefined) throw new Error('Cannot persist grouped model receipts', { cause: receiptFailure })
    return requestAborted()
  }
  const nextMeteredPhase = (next: string, armId?: string): void => {
    flushReceipts?.()
    phase = next
    meteredArm = armId
  }
  try {
    const handle = await openIsolatedTenantStorage(backend, pgEngine, tenantId, scopes)
    cleanup = handle.cleanup
    let simClock = new Date('2026-01-01T00:00:00Z')
    const setClock = (iso: string | undefined): void => {
      if (!iso) return
      const ms = Date.parse(iso)
      if (!Number.isNaN(ms)) simClock = new Date(ms)
    }

    const gateway = new ModelGateway({
      profile: buildGatewayProfile(provider), credentials, enableCaching: false,
      ...(receiptPath === undefined
        ? (resilient ? {
            transport: {
              defaultTimeoutMs: 900_000,
              backoff: { ...DEFAULT_BACKOFF_CONFIG, maxRetries: 6, maxDelayMs: 60_000 },
            },
          } : {})
        : { transport: { backoff: { ...DEFAULT_BACKOFF_CONFIG, maxRetries: 0 } } }),
    })
    if (receiptPath !== undefined) {
      let cursor = 0
      flushReceipts = () => {
        const entries = gateway.ledger.list()
        appendModelReceiptBatch(receiptPath, entries.slice(cursor), phase, meteredArm)
        cursor = entries.length
      }
      const flush = flushReceipts
      receiptTimer = setInterval(() => {
        try {
          flush()
        } catch (error) {
          receiptFailure = error
        }
      }, 1000)
      receiptTimer.unref()
    }
    const baseModels = createModelGatewayAdapter({ gateway, defaultTenantId: tenantId })
    const models = wrapModelsForSpec(baseModels)
    const math = createMemoryMathAdapter()

    const sharedRetainUsage = emptyUsage()
    const sharedReflectUsage = emptyUsage()
    const sharedMaintenanceUsage = emptyUsage()
    const v3Telemetry: V3ClusterTelemetry = {
      memcell_count: 0,
      active_facts_count: 0,
      invalidated_facts_count: 0,
      mental_models_count: 0,
      observations_ingested: 0,
    }
    const v4Telemetry: V4ClusterTelemetry = {
      superseded_memcells_shielded: 0,
      mental_model_kinds_breakdown: {},
    }
    const activeConstructPipeline = new MemoryPipeline({
      storage: wrapStorageForSpec(handle.baseStorage, baseSpec, v3Telemetry),
      models,
      math,
      config: buildConditionPipelineConfig(baseSpec),
      now: () => simClock,
    })
    constructPipeline = activeConstructPipeline

    const armEntries = payload.arms.map((arm) => {
      const armSpec = resolveBridgeConditionSpec(arm.arm_id, arm.overrides)
      const armTelemetry = new MemoryTelemetry()
      const armPipeline = new MemoryPipeline({
        storage: wrapStorageForSpec(handle.baseStorage, armSpec),
        models,
        math,
        config: buildConditionPipelineConfig(armSpec),
        telemetry: armTelemetry,
        now: () => simClock,
      })
      const outputs: Record<string, unknown>[] = []
      return {
        arm_id: arm.arm_id,
        spec: armSpec,
        retrievalIdentity: JSON.stringify([armSpec.navigate_sources, armSpec.max_retrieval_model_tokens]),
        pipeline: armPipeline,
        telemetry: armTelemetry,
        outputs,
        retrievalUsage: emptyUsage(),
        supersededShielded: 0,
      }
    })
    let ledgerCursor = 0
    const flushLedger = (bucket: BucketUsage): void => {
      const all = gateway.ledger.list()
      if (all.length > ledgerCursor) {
        addLedgerEntries(bucket, all.slice(ledgerCursor))
        ledgerCursor = all.length
      }
    }

    const orderedQuestions = [...payload.questions].sort(compareCausalQuestions)
    const allObs = [...payload.observations].sort(compareSourceRecordedTime)
    const obsDbMap = new Map<string, string>()
    const inputObservations = new Map(allObs.map(obs => [obs.obs_id, obs]))
    const dbToOrigObs = new Map<string, string>()
    const retainProjection = new EvalRetainProjection()
    const sourceEncoding = new EvalSourceEncoding()
    const sourceEncodingService: PrincipalContext = {
      ...principal, actor_type: 'service', principal_id: 'eval_source_encoding', deletable_namespaces: [],
    }
    let obsIdx = 0
    const queryConcurrency = resilient ? Math.max(1, Number(process.env.ORSUS_EVAL_QUERY_CONCURRENCY ?? '8')) : 1
    const cutoffGroups: { readonly cutoff: string; readonly questions: EvalQuestionInput[] }[] = []
    for (const q of orderedQuestions) {
      const c = effectiveRecordedTime(q)
      const prev = cutoffGroups.at(-1)
      if (prev !== undefined && prev.cutoff === c) prev.questions.push(q)
      else cutoffGroups.push({ cutoff: c, questions: [q] })
    }

    for (const group of cutoffGroups) {
      const cutoff = group.cutoff
      if (isAborted()) throw new Error('client_aborted')
      const touchedSessions = new Map<string, { readonly ns: QualifiedNamespace; readonly sessionId: string }>()
      const touchedScopes = new Set<QualifiedNamespace>()
      const tR0 = performance.now()
      nextMeteredPhase('retain')
      while (obsIdx < allObs.length) {
        const obs = allObs.at(obsIdx)
        if (obs === undefined || Date.parse(obs.recorded_at) > Date.parse(cutoff)) break
        obsIdx += 1
        setClock(obs.recorded_at)
        const ns = toQualifiedNamespace(obs.scope)
        if (obs.source_kind === 'deletion_request') {
          flushLedger(sharedRetainUsage)
          nextMeteredPhase('maintenance')
          const mapped = obs.target_ids.map(tid => obsDbMap.get(tid) ?? tid)
          const tM0 = performance.now()
          const forgotten = await constructPipeline.forget(principal, {
            request_id: `del_${tenantId}_${obs.obs_id}`,
            idempotency_key: `del:${tenantId}:${obs.obs_id}`,
            namespace: ns,
            target_observation_ids: mapped,
            reason: obs.content,
          })
          retainProjection.withdraw(ns, simClock, forgotten.deletion_epoch, forgotten.closure.observation_ids)
          sourceEncoding.withdraw(forgotten.closure.observation_ids)
          sharedMaintenanceUsage.latency_ms_total += performance.now() - tM0
          flushLedger(sharedMaintenanceUsage)
          nextMeteredPhase('retain')
        } else {
          const sid = deriveSessionId(ns, obs)
          const ing = await constructPipeline.ingest(principal, {
            idempotency_key: `obs:${tenantId}:${obs.obs_id}`,
            namespace: ns,
            session_id: sid,
            source_id: obs.original_source_id,
            source_event_id: obs.obs_id,
            event_time: obs.occurred_at,
            speaker_id: observationSpeakerId(obs),
            speaker_role: obs.speaker_role ?? mapSpeakerRole(obs.source_kind),
            source_kind: mapSourceKind(obs.source_kind, baseSpec.env_extractor_enabled),
            original_source_id: obs.original_source_id,
            content: obs.content,
            ...(baseSpec.env_extractor_enabled && obs.metadata ? { metadata: obs.metadata } : {}),
          })
          retainProjection.ingest(ns, sid, simClock, ing)
          sourceEncoding.ingest(ns, ing)
          v3Telemetry.observations_ingested += 1
          obsDbMap.set(obs.obs_id, ing.observation_id)
          dbToOrigObs.set(ing.observation_id, obs.obs_id)
          touchedSessions.set(`${ns}|${sid}`, { ns, sessionId: sid })
          touchedScopes.add(ns)
        }
      }
      await sourceEncoding.converge(activeConstructPipeline, sourceEncodingService, isAborted)
      const sessionsByNs = new Map<QualifiedNamespace, string[]>()
      for (const sess of touchedSessions.values()) {
        const list = sessionsByNs.get(sess.ns) ?? []
        list.push(sess.sessionId)
        sessionsByNs.set(sess.ns, list)
      }
      for (const [ns, sessionIds] of sessionsByNs) {
        const flushedBatch = await activeConstructPipeline.flushSessions(principal, {
          namespace: ns,
          session_ids: sessionIds,
        })
        for (const flushed of flushedBatch) {
          retainProjection.record(flushed.namespace, flushed.session_id, simClock, flushed)
          if (flushed.derivation_failure === undefined) {
            await retainProjection.convergeSession(activeConstructPipeline, sourceEncodingService, flushed.namespace, flushed.session_id, simClock, isAborted)
          }
        }
      }
      await activeConstructPipeline.waitForConsolidation()
      sharedRetainUsage.latency_ms_total += performance.now() - tR0
      flushLedger(sharedRetainUsage)

      if (!baseSpec.skip_semantic_derivation && (baseSpec.manual_reflect || baseSpec.reflect_enabled) && touchedScopes.size > 0) {
        nextMeteredPhase('reflect')
        const tRef0 = performance.now()
        for (const sc of touchedScopes) {
          const refRes = await activeConstructPipeline.reflect(principal, { namespace: sc, force: false })
          v3Telemetry.mental_models_count += refRes.updated_models.length
          for (const mm of refRes.updated_models) {
            const mk = mm.model_kind
            v4Telemetry.mental_model_kinds_breakdown[mk] = (v4Telemetry.mental_model_kinds_breakdown[mk] ?? 0) + 1
          }
        }
        sharedReflectUsage.latency_ms_total += performance.now() - tRef0
        flushLedger(sharedReflectUsage)
      }

      const constructionSnapshot = sha256(JSON.stringify([tenantId, cutoff, obsIdx]))
      setClock(cutoff)
      const groupQuestions = group.questions
      const armGroupOutputs = new Map<string, Record<string, unknown>[]>(
        armEntries.map(arm => [arm.arm_id, new Array<Record<string, unknown>>(groupQuestions.length)]),
      )
      let nextQi = 0
      const runArmWorker = async (): Promise<void> => {
        for (;;) {
          const qi = nextQi
          nextQi += 1
          if (qi >= groupQuestions.length) return
          const q = groupQuestions[qi]
          if (q === undefined) continue
          const sharedRanking = new Map<string, {
            readonly armId: string
            readonly retrieval: RetrievalResult
          }>()
          for (const arm of armEntries) {
            if (isAborted()) throw new Error('client_aborted')
            nextMeteredPhase('retrieval', arm.arm_id)
            const previous = sharedRanking.get(arm.retrievalIdentity)
            const prevTimeRangeQ = sumTelemetryCounter(arm.telemetry, 'memory_v4_time_range_queries_total')
            const prevAdjExp = sumTelemetryCounter(arm.telemetry, 'memory_v4_adjacent_memcell_expansions_total')
            const prevSupShield = sumTelemetryCounter(arm.telemetry, 'memory_v4_superseded_memcells_shielded_total')
            const tQ0 = performance.now()
            const explicitHistoricalValidTime = Date.parse(q.as_of_valid_time) < Date.parse(cutoff)
            const searchRes = previous?.retrieval ?? await arm.pipeline.search(principal, {
              namespace: primaryScope,
              additional_namespaces: extraScopes,
              query: q.question,
              ...(!arm.spec.active_only
                ? { valid_time: { relation: 'any' as const } }
                : explicitHistoricalValidTime
                  ? { valid_time: { relation: 'at' as const, at_utc: q.as_of_valid_time } }
                  : {}),
              recorded_time_cutoff: cutoff,
              retrieval_mode: arm.spec.retrieval_channels,
              budget: { memory_tokens: arm.spec.max_context_tokens, retrieval_model_tokens: arm.spec.max_retrieval_model_tokens },
              disable_reranker: !arm.spec.reranker_enabled,
              include_mental_models: arm.spec.reflect_enabled,
              graph_expansion: arm.spec.graph_expansion_enabled,
            }, { navigateSources: arm.spec.navigate_sources, referenceTime: new Date(cutoff) })
            if (previous === undefined) sharedRanking.set(arm.retrievalIdentity, { armId: arm.arm_id, retrieval: searchRes })
            const pack = await arm.pipeline.buildContext(principal, {
              namespace: primaryScope,
              retrieval: searchRes,
              include_source_speaker: arm.spec.include_source_speaker,
              budget: {
                c_ctx: arm.spec.context_pack_budget_tokens + 2048,
                b_sys: 400,
                b_user: 256,
                b_tools: 256,
                b_recent: 256,
                b_out: 512,
                b_margin: 368,
              },
            })
            const retMs = performance.now() - tQ0
            arm.retrievalUsage.latency_ms_total += retMs
            const qTimeRangeCount = Math.max(0, sumTelemetryCounter(arm.telemetry, 'memory_v4_time_range_queries_total') - prevTimeRangeQ)
            const qAdjExpCount = Math.max(0, sumTelemetryCounter(arm.telemetry, 'memory_v4_adjacent_memcell_expansions_total') - prevAdjExp)
            const qSupShieldCount = Math.max(0, sumTelemetryCounter(arm.telemetry, 'memory_v4_superseded_memcells_shielded_total') - prevSupShield)
            arm.supersededShielded += qSupShieldCount

            const evidenceIds = collectEvidenceIds(searchRes.candidates, dbToOrigObs)
            const layerSummary = extractLayerOriginSummary(searchRes.candidates)

            const output = {
              question_id: q.question_id,
              construction_snapshot_sha256: constructionSnapshot,
              ranked_candidates_sha256: sha256(JSON.stringify(searchRes.candidates.map(candidate => candidate.memory_version_id))),
              ...(previous === undefined ? {} : { retrieval_shared_from_condition: previous.armId }),
              retain_projection: retainProjection.summarize(scopes, q),
              retain_derivation_failure_codes: retainProjection.failureCodes(scopes, q),
              source_encoding: sourceEncoding.summarize(scopes),
              context_text: pack.rendered_untrusted_section,
              context_text_sha256: pack.presented_rendered_sha256,
              evidence_source_ids: evidenceIds,
              ...collectRenderedEvidence(pack, searchRes, dbToOrigObs, inputObservations, q.as_of_valid_time, cutoff),
              degraded_channels: [...searchRes.degraded_channels],
              retrieval_latency_ms: Math.round(retMs * 100) / 100,
              retrieval_stop_reason: searchRes.execution.stop_reason,
              retrieval_remaining_budget: searchRes.execution.remaining_budget,
              retrieved_candidate_count: searchRes.candidates.length,
              time_range_queries_count: qTimeRangeCount,
              adjacent_memcell_expansions_count: qAdjExpCount,
              superseded_memcells_filtered_count: qSupShieldCount,
              context_pack_tokens: pack.token_count,
              context_pack_token_measurement: pack.token_count_measurement,
              retrieval_model_tokens: previous === undefined ? searchRes.cost.tokens_used : 0,
              retrieval_model_calls: previous === undefined ? searchRes.cost.model_calls : 0,
              standalone_retrieval_model_tokens: searchRes.cost.tokens_used,
              retrieval_model_token_limit: arm.spec.max_retrieval_model_tokens,
              gap_rounds_used: searchRes.gap_rounds_used ?? 0,
              query_temporal_mode: searchRes.query_temporal_mode ?? 'longitudinal',
              celf_selected_by_granularity: pack.celf_selected_by_granularity ?? null,
              layer_origin_counts: layerSummary.counts,
              layer_origins: layerSummary.items,
            }
            armGroupOutputs.get(arm.arm_id)![qi] = output
          }
        }
      }
      const workers = Array.from({ length: Math.min(queryConcurrency, groupQuestions.length) }, () => runArmWorker())
      await Promise.all(workers)
      if (armEntries[0] !== undefined) flushLedger(armEntries[0].retrievalUsage)
      for (const arm of armEntries) {
        const list = armGroupOutputs.get(arm.arm_id) ?? []
        for (const out of list) arm.outputs.push(out)
      }
    }

    await syncExactFactCounts(handle.baseStorage, tenantId, scopes, v3Telemetry)
    const sharedConstructionUsage = mergeUsage(sharedRetainUsage, sharedReflectUsage)
    terminalProjection = retainProjection.summarize(scopes)
    const armsPayload: Record<string, unknown> = {}
    for (const arm of armEntries) {
      armsPayload[arm.arm_id] = {
        storage_backend: backend,
        questions: arm.outputs,
        retain_projection: terminalProjection,
        source_encoding: sourceEncoding.summarize(scopes),
        v3_cluster_telemetry: { ...v3Telemetry },
        writer_model_calls: gateway.ledger.list().filter(entry =>
          entry.role === 'writer_llm' || entry.role === 'resolver_llm',
        ).length,
        v4_cluster_telemetry: {
          superseded_memcells_shielded: arm.supersededShielded,
          mental_model_kinds_breakdown: { ...v4Telemetry.mental_model_kinds_breakdown },
        },
        construction_latency_ms: Math.round(sharedConstructionUsage.latency_ms_total * 100) / 100,
        construction_shared_from_condition: full.arm_id,
        standalone_construction_usage: sharedConstructionUsage,
        usage: {
          construction: arm.arm_id === full.arm_id ? sharedConstructionUsage : emptyUsage(),
          retain: arm.arm_id === full.arm_id ? sharedRetainUsage : emptyUsage(),
          reflect: arm.arm_id === full.arm_id ? sharedReflectUsage : emptyUsage(),
          retrieval: arm.retrievalUsage,
          maintenance: arm.arm_id === full.arm_id ? sharedMaintenanceUsage : emptyUsage(),
        },
      }
    }
    return {
      tenant_id: tenantId,
      storage_backend: backend,
      shared_snapshot: true,
      arms: armsPayload,
      usage: {
        construction: sharedConstructionUsage, retain: sharedRetainUsage, reflect: sharedReflectUsage,
        retrieval: armEntries.reduce((usage, arm) => mergeUsage(usage, arm.retrievalUsage), emptyUsage()),
        maintenance: sharedMaintenanceUsage,
      },
      construction_latency_ms: Math.round(sharedConstructionUsage.latency_ms_total * 100) / 100,
    }
  } catch (error) {
    terminalFailure = classifyEvalFailure(error, phase)
    throw new EvalClusterFailure(terminalFailure)
  } finally {
    if (receiptTimer !== undefined) clearInterval(receiptTimer)
    try {
      try {
        flushReceipts?.()
      } finally {
        await constructPipeline?.waitForConsolidation().catch(() => undefined)
        await cleanup?.()
      }
    } catch (error) {
      terminalFailure ??= classifyEvalFailure(error, phase)
      throw new EvalClusterFailure(terminalFailure)
    } finally {
      if (receiptPath !== undefined) {
        const terminal = terminalFailure === undefined
          ? { state: 'completed', retain_projection: terminalProjection }
          : { state: 'interrupted', failure: terminalFailure }
        appendFileSync(receiptPath, `${JSON.stringify(terminal)}\n`, { encoding: 'utf8', flush: true })
      }
    }
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const ch of req) {
    chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(String(ch)))
  }
  return Buffer.concat(chunks).toString('utf8')
}

function writeJson(res: ServerResponse, statusCode: number, body: unknown): void {
  if (res.destroyed) return
  res.writeHead(statusCode, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function engineArtifactDigest(): string {
  const hash = createHash('sha256')
  const roots = ['memory', 'memory-pipeline', 'memory-pg', 'memory-embedded', 'memory-models', 'memory-math']
  const addFile = (absolute: string | URL, label: string): void => {
    hash.update(label).update('\0').update(createHash('sha256').update(readFileSync(absolute)).digest()).update('\0')
  }
  const addDirectory = (absolute: string, label: string): void => {
    for (const entry of readdirSync(absolute, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(absolute, entry.name)
      const relative = join(label, entry.name)
      if (entry.isDirectory() && entry.name !== 'node_modules') {
        addDirectory(path, relative)
      } else if (entry.isFile() && !entry.name.endsWith('.map')) {
        addFile(path, relative)
      }
    }
  }
  for (const root of roots) {
    const label = join('packages', 'experimental', root)
    addFile(join(WORKTREE, label, 'package.json'), join(label, 'package.json'))
    for (const tree of ['src', 'lib', 'dist', 'prebuilds']) {
      const path = join(WORKTREE, label, tree)
      if (existsSync(path)) addDirectory(path, join(label, tree))
    }
  }
  const requireFromPipeline = createRequire(join(WORKTREE, 'packages/experimental/memory-pipeline/lib/index.js'))
  const graphEntry = requireFromPipeline.resolve('mnemonist')
  const privatePackages = [
    { path: requireFromPipeline.resolve('gpt-tokenizer/package.json'), name: 'gpt-tokenizer', version: '4.1.2' },
    { path: join(dirname(graphEntry), 'package.json'), name: 'mnemonist', version: '0.40.8' },
    { path: createRequire(graphEntry).resolve('obliterator/package.json'), name: 'obliterator', version: '2.0.5' },
  ]
  for (const { path, name, version } of privatePackages) {
    const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isRecord(manifest) || manifest['name'] !== name || manifest['version'] !== version) {
      throw new Error(`The validation bridge requires ${name}@${version}`)
    }
    addDirectory(dirname(path), join('installed', name))
  }
  for (const file of [
    'pnpm-lock.yaml',
    'memory-system/eval/tsconfig.artifacts.json',
    'memory-system/eval/runner/balanced_openai.ts',
    'memory-system/eval/runner/eval_namespace.ts',
    'memory-system/eval/runner/raw-eval-view.ts',
    'memory-system/eval/runner/v8-frozen-budget.ts',
    'memory-system/eval/runner/eval-failure.ts',
    'packages/experimental/memory-models/runtime-manifest.json',
  ]) addFile(join(WORKTREE, file), file)
  addFile(new URL(import.meta.url), 'memory-system/eval/runner/live_eval_server.ts')
  return hash.digest('hex')
}

async function main(): Promise<void> {
  if (process.argv.includes('--release-plan')) {
    throw new Error('Historical release plans require their separately pinned bridge runtime')
  }
  const portArgIdx = process.argv.indexOf('--port')
  const port = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 8793
  const provArgIdx = process.argv.indexOf('--provider')
  const rawProv = provArgIdx >= 0 ? process.argv[provArgIdx + 1] : 'deepseek'
  const provider: EvalProvider = rawProv === 'openai' ? 'openai' : rawProv === 'gemini' ? 'gemini' : 'deepseek'
  const storArgIdx = process.argv.indexOf('--storage')
  const storageBackend: EvalStorageBackend = storArgIdx >= 0 && process.argv[storArgIdx + 1] === 'embedded' ? 'embedded' : 'pg'

  const profile = buildGatewayProfile(provider)
  const engineArtifactSha256 = engineArtifactDigest()
  const modelRoles = Object.fromEntries(Object.entries(profile.roles).map(([name, role]) => [name, role.modelId]))
  const modelBindings = Object.fromEntries(Object.entries(profile.roles).map(([name, role]) => [name, {
    id: role.modelId,
    revision: role.modelRevision,
    backend: role.backend,
    endpoint: new URL(role.baseUrl).origin,
    context_limit_tokens: role.contextLimitTokens,
    max_output_tokens: role.maxOutputTokens,
    temperature: role.temperature,
    thinking: role.thinkingMode,
    strict_schema: role.supportsStrictJsonSchema,
  }]))
  const receiptArgIndex = process.argv.indexOf('--val-receipts')
  const receiptDirectory = receiptArgIndex >= 0 ? process.argv[receiptArgIndex + 1] : undefined
  if (receiptArgIndex >= 0 && (receiptDirectory === undefined || receiptDirectory.startsWith('--'))) {
    throw new Error('Supply a private --val-receipts directory for the validation bridge')
  }
  if (receiptDirectory !== undefined) mkdirSync(receiptDirectory, { recursive: true, mode: 0o700 })
  const freezeIndex = process.argv.indexOf('--v8-final-plan-sha256')
  const frozenSha = freezeIndex < 0 ? undefined : process.argv[freezeIndex + 1]
  if (freezeIndex >= 0 && (provider !== 'openai' || receiptDirectory === undefined || !/^[a-f0-9]{64}$/u.test(frozenSha ?? ''))) {
    throw new Error('A final V8 bridge requires its plan digest, OpenAI pin and private receipt directory')
  }
  const profileLabel = provider === 'openai' ? 'openai_gpt_4_1_mini' : profile.name
  const credentials = loadRuntimeCredentials({ envFilePaths: ENV_PATHS })
  let pgEngine: PgMemoryEngine | null = null
  let storageIdentity: PgHealthReport | { readonly sqliteVersion: string; readonly schemaVersion: number }
  if (storageBackend === 'pg') {
    pgEngine = createPgMemoryEngine({
      host: process.env.MEMORY_PG_HOST ?? '127.0.0.1',
      port: Number(process.env.MEMORY_PG_PORT ?? '5439'),
      database: process.env.POSTGRES_DB ?? 'agent_memory',
      appUser: process.env.MEMORY_PG_APP_USER ?? 'memory_app',
      appPassword: process.env.MEMORY_PG_APP_PASSWORD ?? 'memory_app_dev',
      migratorUser: process.env.MEMORY_PG_MIGRATOR_USER ?? 'memory_migrator',
      migratorPassword: process.env.MEMORY_PG_MIGRATOR_PASSWORD ?? 'memory_migrator_dev',
      maxPoolSize: Math.max(4, Number(process.env.MEMORY_PG_MAX_POOL_SIZE ?? '16')),
      statementTimeoutMs: process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1' ? 180_000 : 30_000,
    })
    await pgEngine.migrate()
    if (process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1') {
      installFastDenseQueryWrapper(pgEngine)
    }
    const pgHealth = await pgEngine.healthReady()
    if (!pgHealth.ready) throw new Error(`PG17 not ready: ${JSON.stringify(pgHealth)}`)
    storageIdentity = pgHealth
  } else {
    const sqlite = new DatabaseSync(':memory:')
    try {
      const version = sqlite.prepare('SELECT sqlite_version() AS version').get()?.['version']
      if (typeof version !== 'string') throw new Error('SQLite did not report its runtime version')
      storageIdentity = { sqliteVersion: version, schemaVersion: EMBEDDED_SCHEMA_VERSION }
    } finally {
      sqlite.close()
    }
  }

  const resilient = process.env.ORSUS_EVAL_RESILIENT_TRANSPORT === '1'
  const server = createServer((req, res) => {
    if (resilient) {
      req.socket.setTimeout(0)
      req.socket.setKeepAlive(true, 15_000)
    }
    void (async () => {
      try {
        if (req.method === 'GET' && req.url === '/health') {
          writeJson(res, 200, {
            status: 'ok',
            engine_version: ENGINE_VERSION,
            pipeline_version: DEFAULT_PIPELINE_CONFIG.pipeline_version,
            retain_projection_protocol: RETAIN_PROJECTION_PROTOCOL,
            provider,
            profile: profileLabel,
            model_roles: modelRoles,
            model_bindings: modelBindings,
            engine_artifact_sha256: engineArtifactSha256,
            graph_defaults: {
              ppr_synonymy_max_neighbors: DEFAULT_PIPELINE_CONFIG.recall.ppr_synonymy_max_neighbors,
              ppr_synonymy_max_entities: DEFAULT_PIPELINE_CONFIG.recall.ppr_synonymy_max_entities,
            },
            node_version: process.version,
            reader_tokenizer: OPENAI_READER_TOKEN_MEASUREMENT,
            source_document_version: SOURCE_DOCUMENT_VERSION,
            release_plan_sha256: frozenSha ?? null,
            model_http_max_retries: receiptDirectory !== undefined
              ? 0
              : (resilient ? 6 : DEFAULT_BACKOFF_CONFIG.maxRetries),
            storage_backend: storageBackend,
            storage_identity: storageIdentity,
            pg_ready: pgEngine !== null,
            embedded_ready: storageBackend === 'embedded',
            embedding_space_id: EMBEDDING_SPACE_ID,
          })
          return
        }
        if (req.method === 'POST' && req.url === '/eval/run_cluster') {
          const claim = req.headers['x-orsus-eval-release']
          if (claim !== frozenSha) {
            writeJson(res, 409, { error: 'This bridge requires the matching release mode and plan digest' })
            return
          }
          let aborted = false
          res.on('close', () => {
            if (!res.writableEnded) aborted = true
          })
          const raw = await readBody(req)
          const payload = parseRunClusterPayload(raw)
          const amount = req.headers['x-orsus-v8-bridge-limit-usd']
          const limit = frozenSha === undefined ? undefined : typeof amount === 'string' && /^\d+(?:\.\d+)?$/u.test(amount) ? Number(amount) : NaN
          if (frozenSha !== undefined && ((!Number.isFinite(limit))
            || !['V9_orsus_full', 'V9_orsus_4k', 'V9_raw_rag', 'V8_orsus_full', 'V8_raw_rag'].includes(payload.condition_id)
            || ((payload.condition_id === 'V9_raw_rag' || payload.condition_id === 'V8_raw_rag') && limit !== 0))) {
            writeJson(res, 409, { error: 'This final bridge requires a registered primary condition and explicit history allowance' })
            return
          }
          const out = await handleRunCluster(storageBackend, pgEngine, credentials, provider, payload, () => aborted, limit, receiptDirectory)
          writeJson(res, 200, out)
          return
        }
        if (req.method === 'POST' && (req.url === '/eval/run_consolidated_arms' || req.url === '/eval/run_retrieval_arms')) {
          if (frozenSha !== undefined) {
            writeJson(res, 409, { error: 'The V8 final bridge accepts primary standalone arms only' })
            return
          }
          let aborted = false
          res.on('close', () => {
            if (!res.writableEnded) aborted = true
          })
          const raw = await readBody(req)
          const payload = parseRunRetrievalArmsPayload(raw)
          const out = await handleRunConsolidatedArms(storageBackend, pgEngine, credentials, provider, payload, () => aborted, receiptDirectory)
          writeJson(res, 200, out)
          return
        }
        writeJson(res, 404, { error: 'Not found' })
      } catch (err) {
        if (!res.destroyed && !res.writableEnded) {
          const failure = err instanceof EvalClusterFailure ? err.diagnostic : classifyEvalFailure(err, 'setup')
          writeJson(res, 500, { error: 'Evaluation bridge request failed', failure })
        }
      }
    })()
  })

  if (resilient) {
    server.timeout = 0
    server.keepAliveTimeout = 28_800_000
    server.requestTimeout = 28_800_000
    server.headersTimeout = 28_810_000
  } else {
    server.requestTimeout = 7_200_000
    server.headersTimeout = 7_210_000
  }

  server.listen(port, '127.0.0.1', () => {
    console.log(JSON.stringify({
      status: 'listening',
      engine_version: ENGINE_VERSION,
      provider,
      profile: profileLabel,
      model_roles: modelRoles,
      storage_backend: storageBackend,
      url: `http://127.0.0.1:${port}`,
    }))
  })

  const shutdown = (): void => {
    server.close(() => {
      if (pgEngine !== null) {
        void pgEngine.close().then(() => process.exit(0))
      } else {
        process.exit(0)
      }
    })
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

void main()
