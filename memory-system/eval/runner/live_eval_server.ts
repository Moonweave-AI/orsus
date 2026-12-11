/**
 * Live Evaluation Bridge Server for Orsus Memory v3 (memory-system/eval/runner/live_eval_server.ts).
 *
 * Drives the unified LLM-native 4-primitive `@moonweaveai/orsus-experimental-memory-pipeline`
 * (`Retain -> Reflect -> Recall -> Compose`) over either:
 *   - ParadeDB PostgreSQL 17 + pgvector + RLS (`--storage pg`, 127.0.0.1:5439, `memory_app` NOBYPASSRLS)
 *   - Release zero-Docker `node:sqlite` (`@moonweaveai/orsus-experimental-memory-embedded` schema v3, `--storage embedded`)
 * paired with:
 *   - `@moonweaveai/orsus-experimental-memory-math`
 *   - Apple M5 MPS local model worker (`http://127.0.0.1:8765`, `Qwen3-Embedding-0.6B` + `bge-reranker-v2-m3`)
 *   - Live Gemini (`api_gemini_balanced_local_light`) or DeepSeek (`api_deepseek_local_06b`) via `ModelGateway`
 *
 * Usage:
 *   pnpm exec tsx memory-system/eval/runner/live_eval_server.ts --port 8793 --provider gemini --storage pg
 *   pnpm exec tsx memory-system/eval/runner/live_eval_server.ts --port 8794 --provider gemini --storage embedded
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  ModelGateway,
  PINNED_LOCAL_MODEL_REVISIONS,
  loadRuntimeCredentials,
  resolveModelProfile,
  type ModelProfile,
  type ModelRunRecord,
} from '@moonweaveai/orsus-experimental-memory-models'
import { createPgMemoryEngine, type PgMemoryEngine } from '@moonweaveai/orsus-experimental-memory-pg'
import {
  DEFAULT_EMBEDDING_SPACE_ID,
  DEFAULT_PIPELINE_CONFIG,
  MemoryPipeline,
  PgStorageAdapter,
  createMemoryMathAdapter,
  createModelGatewayAdapter,
  resolvePipelineConfig,
  type MemCellRecord,
  type MemoryModelPort,
  type MemoryStoragePort,
  type PrincipalContext,
  type QualifiedNamespace,
  type RetrievalResult,
} from '@moonweaveai/orsus-experimental-memory-pipeline'

const EMBEDDING_SPACE_ID = DEFAULT_EMBEDDING_SPACE_ID
const WORKTREE = resolve(import.meta.dirname, '..', '..', '..')
const GEMINI_ENV_PATH = '/Users/chikakomari/.gemini/antigravity/brain/19d37ab4-af48-43ea-b7f5-fe02675e4306/scratch/.env.gemini'
const ENV_PATHS = [
  resolve(WORKTREE, '.env'),
  resolve(WORKTREE, '..', '..', '.env'),
  GEMINI_ENV_PATH,
].filter(p => existsSync(p))

type EvalProvider = 'deepseek' | 'gemini'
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
}

interface EvalQuestionInput {
  readonly question_id: string
  readonly question: string
  readonly permitted_observation_cutoff: string
  readonly as_of_valid_time: string
  readonly as_of_recorded_time: string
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

interface LayerOriginCounts {
  layer0: number
  layer1: number
  layer2: number
  unknown: number
}

interface ResolvedBridgeConditionSpec {
  readonly profile: 'api_deepseek_local_06b' | 'api_gemini_balanced_local_light'
  readonly simple_memcell_rag_only: boolean
  readonly retrieval_channels: 'bm25_only' | 'dense_only' | 'hybrid'
  readonly reflect_enabled: boolean
  readonly edge_invalidation: boolean
  readonly active_only: boolean
  readonly reranker_enabled: boolean
  readonly max_recall_rounds: number
  readonly max_context_tokens: number
  readonly window_target_tokens: number
  readonly window_max_tokens: number
  readonly rrf_k: number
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
  return provider === 'gemini' ? 'api_gemini_balanced_local_light' : 'api_deepseek_local_06b'
}

function buildGatewayProfile(provider: EvalProvider): ModelProfile {
  const base = resolveModelProfile(activeProfileFor(provider))
  if (provider !== 'gemini') return base
  return {
    ...base,
    roles: {
      ...base.roles,
      writer_llm: {
        ...base.roles.writer_llm,
        modelId: 'gemini-3.5-flash-lite',
        modelRevision: 'gemini-api:gemini-3.5-flash-lite',
        maxOutputTokens: 8192,
        thinkingMode: 'disabled',
        inputCostPerMillionUsd: 0.1,
        outputCostPerMillionUsd: 0.4,
      },
      router_llm: {
        ...base.roles.router_llm,
        modelId: 'gemini-3.5-flash-lite',
        modelRevision: 'gemini-api:gemini-3.5-flash-lite',
        maxOutputTokens: 1024,
        thinkingMode: 'disabled',
        inputCostPerMillionUsd: 0.1,
        outputCostPerMillionUsd: 0.4,
      },
      resolver_llm: {
        ...base.roles.resolver_llm,
        modelId: 'gemini-3.8-flash',
        modelRevision: 'gemini-api:gemini-3.8-flash',
        maxOutputTokens: 4096,
        inputCostPerMillionUsd: 0.5,
        outputCostPerMillionUsd: 3.0,
      },
      answer_llm: {
        ...base.roles.answer_llm,
        modelId: 'gemini-3.8-flash',
        modelRevision: 'gemini-api:gemini-3.8-flash',
        maxOutputTokens: 2048,
        thinkingMode: 'disabled',
        inputCostPerMillionUsd: 0.5,
        outputCostPerMillionUsd: 3.0,
      },
      judge_llm: {
        ...base.roles.judge_llm,
        modelId: 'gemini-3.8-flash',
        modelRevision: 'gemini-api:gemini-3.8-flash',
        maxOutputTokens: 4096,
        inputCostPerMillionUsd: 0.5,
        outputCostPerMillionUsd: 3.0,
      },
    },
  }
}

function toQualifiedNamespace(raw: string): QualifiedNamespace {
  const trimmed = raw.trim()
  const idx = trimmed.indexOf(':')
  if (idx > 0) {
    const kind = trimmed.slice(0, idx)
    const rest = trimmed.slice(idx + 1).replace(/:/gu, '_')
    if (rest.length > 0) {
      switch (kind) {
        case 'user':
          return `user:${rest}`
        case 'project':
          return `project:${rest}`
        case 'workspace':
          return `workspace:${rest}`
        case 'team':
          return `team:${rest}`
        case 'agent_private':
          return `agent_private:${rest}`
        case 'environment':
          return `environment:${rest}`
        default:
          break
      }
    }
  }
  const safe = trimmed.length > 0 ? trimmed.replace(/:/gu, '_') : 'default'
  return `project:${safe}`
}

function deriveSessionId(ns: string, obs: EvalObsInput): string {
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
    out.push({
      obs_id: obsId,
      scope,
      content: readString(item, 'content', ''),
      occurred_at: readString(item, 'occurred_at', ''),
      recorded_at: readString(item, 'recorded_at', ''),
      source_kind: readString(item, 'source_kind', 'direct_statement'),
      original_source_id: readString(item, 'original_source_id', obsId),
      target_ids: readStringArray(item['target_ids']),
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
  provider: EvalProvider,
): ResolvedBridgeConditionSpec {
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
  const maxRecallRounds = readNumber(
    overrides,
    'max_recall_rounds',
    readNumber(overrides, 'retrieval_rounds_max', DEFAULT_PIPELINE_CONFIG.recall.max_recall_rounds),
  )
  const edgeInvalidation = readBool(overrides, 'edge_invalidation', readBool(overrides, 'bitemporal_enabled', true))
  return {
    profile: activeProfileFor(provider),
    simple_memcell_rag_only: simpleRagOnly,
    retrieval_channels: retrievalChannels,
    reflect_enabled: !simpleRagOnly && readBool(overrides, 'reflect_enabled', true),
    edge_invalidation: !simpleRagOnly && edgeInvalidation,
    active_only: readBool(overrides, 'active_only', edgeInvalidation),
    reranker_enabled: !simpleRagOnly && readBool(overrides, 'reranker_enabled', true),
    max_recall_rounds: simpleRagOnly ? 1 : maxRecallRounds,
    max_context_tokens: maxContextTokens,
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
    rrf_k: readNumber(overrides, 'rrf_k', DEFAULT_PIPELINE_CONFIG.recall.rrf_k),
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

function wrapStorageForSpec(
  base: MemoryStoragePort,
  spec: ResolvedBridgeConditionSpec,
  telemetry?: V3ClusterTelemetry,
): MemoryStoragePort {
  if (
    telemetry === undefined
    && spec.edge_invalidation
    && spec.active_only
    && spec.retrieval_channels === 'hybrid'
  ) {
    return base
  }
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'commitMemCell' && telemetry !== undefined && target.commitMemCell !== undefined) {
        const orig = target.commitMemCell.bind(target)
        return async (input: Parameters<NonNullable<MemoryStoragePort['commitMemCell']>>[0]) => {
          const res = await orig(input)
          if (!res.dedup_hit) telemetry.memcell_count += 1
          return res
        }
      }
      if (prop === 'commitConsolidation' && telemetry !== undefined) {
        return async (input: Parameters<MemoryStoragePort['commitConsolidation']>[0]) => {
          const rows = await target.commitConsolidation(input)
          for (const r of rows) {
            if (r.epistemic_status === 'retracted' || r.epistemic_status === 'superseded' || r.valid_to !== null) {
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

const DOC_EMBED_MAX_BATCH_TEXTS = 32
const DOC_EMBED_COALESCE_MS = 30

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
      void withMpsLock(() => base.embed({
        ...first.input,
        texts: mergedTexts,
      })).then(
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
    if (input.role !== 'document' || input.texts.length >= DOC_EMBED_MAX_BATCH_TEXTS) {
      return withMpsLock(() => base.embed(input))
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
      return withMpsLock(() => base.rerank(input))
    },
  }
}

function buildConditionPipelineConfig(spec: ResolvedBridgeConditionSpec) {
  return resolvePipelineConfig({
    retain: {
      window_target_tokens: spec.window_target_tokens,
      window_max_tokens: spec.window_max_tokens,
      max_retain_concurrency: 4,
    },
    recall: {
      candidate_per_branch: 60,
      rrf_k: spec.rrf_k,
      rerank_candidates: 36,
      max_recall_rounds: spec.max_recall_rounds,
      max_context_tokens: spec.max_context_tokens,
    },
    runtime: {
      embedding_space_id: EMBEDDING_SPACE_ID,
      embedding_dim: 1024,
    },
  })
}

interface TenantStorageHandle {
  readonly baseStorage: MemoryStoragePort
  readonly cleanup: () => Promise<void>
}

async function openIsolatedTenantStorage(
  backend: EvalStorageBackend,
  pgEngine: PgMemoryEngine | null,
  tenantId: string,
  scopes: readonly QualifiedNamespace[],
): Promise<TenantStorageHandle> {
  if (backend === 'embedded') {
    const nonce = randomBytes(6).toString('hex')
    const dbPath = join(tmpdir(), `orsus-eval-embedded-v3-${nonce}.sqlite`)
    const embedded = createEmbeddedMemoryStorage({ dbPath })
    await embedded.registerEmbeddingSpace({
      tenant_id: tenantId,
      embedding_space_id: EMBEDDING_SPACE_ID,
      model_id: 'Qwen/Qwen3-Embedding-0.6B',
      model_revision: PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B'],
      tokenizer_revision: PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B'],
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
    const colonIdx = sc.indexOf(':')
    const nsKind = colonIdx > 0 ? sc.slice(0, colonIdx) : 'project'
    await pgEngine.scopes.ensureScope({ tenantId, scopeSet: [...scopes] }, { scopeId: sc, namespaceKind: nsKind })
  }
  await pgEngine.search.registerEmbeddingSpace(
    { tenantId, scopeSet: [...scopes] },
    {
      embeddingSpaceId: EMBEDDING_SPACE_ID,
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B'],
      tokenizerRevision: PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B'],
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
    cleanup: async () => {},
  }
}

function getPrimaryScope(scopes: readonly QualifiedNamespace[]): QualifiedNamespace {
  const first = scopes.at(0)
  if (first === undefined) {
    throw new Error('At least one authorized scope is required')
  }
  return first
}

function mapSpeakerRole(sk: string): 'tool' | 'assistant' | 'user' {
  if (sk === 'tool_result') return 'tool'
  if (sk === 'agent_output' || sk === 'agent_handoff') return 'assistant'
  return 'user'
}

function mapSourceKind(sk: string): 'tool_result' | 'quote' | 'agent_output' | 'direct_statement' {
  if (sk === 'tool_result') return 'tool_result'
  if (sk === 'quote') return 'quote'
  if (sk === 'agent_output' || sk === 'agent_handoff') return 'agent_output'
  return 'direct_statement'
}

function estimateTokensSimple(text: string): number {
  return Math.max(1, Math.ceil(text.length / 3.5))
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function collectEvidenceIds(
  searchRes: RetrievalResult,
  dbToOrigObs: ReadonlyMap<string, string>,
): string[] {
  const evidenceIds: string[] = []
  const seen = new Set<string>()
  const pushOrig = (id: string | undefined): void => {
    if (!id) return
    const mapped = dbToOrigObs.get(id) ?? id
    if (!seen.has(mapped)) {
      seen.add(mapped)
      evidenceIds.push(mapped)
    }
  }
  for (const cand of searchRes.candidates) {
    if (cand.source_refs.length > 0) {
      for (const sref of cand.source_refs) pushOrig(sref.observation_id)
    } else {
      pushOrig(cand.object_id)
    }
  }
  return evidenceIds
}

async function runSimpleMemCellRagCluster(
  storage: MemoryStoragePort,
  models: MemoryModelPort,
  tenantId: string,
  scopes: readonly QualifiedNamespace[],
  payload: RunClusterPayload,
  spec: ResolvedBridgeConditionSpec,
  isAborted: () => boolean,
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

  const orderedQuestions = [...payload.questions].sort((a, b) =>
    a.permitted_observation_cutoff.localeCompare(b.permitted_observation_cutoff)
    || a.question_id.localeCompare(b.question_id),
  )
  const allObs = [...payload.observations].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
  let obsIdx = 0
  const seqBySession = new Map<string, number>()
  const pendingBySession = new Map<string, { readonly ns: QualifiedNamespace; readonly sessionId: string; readonly items: EvalObsInput[] }>()
  const questionOutputs: Record<string, unknown>[] = []

  const flushSimpleMemCells = async (): Promise<void> => {
    if (storage.commitMemCell === undefined || storage.upsertMemCellEmbeddings === undefined) return
    const toCommit: MemCellRecord[] = []
    for (const group of pendingBySession.values()) {
      let chunk: EvalObsInput[] = []
      let chunkTokens = 0
      const pushChunk = (): void => {
        if (chunk.length === 0) return
        const first = chunk.at(0)
        const last = chunk.at(-1)
        if (first === undefined || last === undefined) return
        const prevSeq = seqBySession.get(group.sessionId) ?? 0
        const seqStart = prevSeq + 1
        const seqEnd = prevSeq + chunk.length
        seqBySession.set(group.sessionId, seqEnd)
        const lines = chunk.map(o => `[${o.occurred_at.slice(0, 16).replace('T', ' ')}] ${o.content}`)
        const text = lines.join('\n')
        const hash = sha256(`${group.ns}|${group.sessionId}|${String(seqStart)}|${text}`)
        toCommit.push({
          memcell_id: `mc_${hash.slice(0, 20)}`,
          tenant_id: tenantId,
          namespace: group.ns,
          session_id: group.sessionId,
          seq_start: seqStart,
          seq_end: seqEnd,
          observation_ids: chunk.map(o => o.obs_id),
          source_event_ids: chunk.map(o => o.obs_id),
          time_start: first.occurred_at || first.recorded_at,
          time_end: last.occurred_at || last.recorded_at,
          text,
          content_hash: hash,
          retention_status: 'active',
          embedding_space_id: EMBEDDING_SPACE_ID,
          created_at: last.recorded_at,
        })
        chunk = []
        chunkTokens = 0
      }
      for (const item of group.items) {
        const t = estimateTokensSimple(item.content)
        if (chunk.length > 0 && chunkTokens + t > spec.window_target_tokens) {
          pushChunk()
        }
        chunk.push(item)
        chunkTokens += t
      }
      pushChunk()
    }
    pendingBySession.clear()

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
        if (mc === undefined || vec === undefined) continue
        const list = byNs.get(mc.namespace) ?? []
        list.push({ memcell_id: mc.memcell_id, vector: vec })
        byNs.set(mc.namespace, list)
      }
      for (const [ns, embeddings] of byNs.entries()) {
        await storage.upsertMemCellEmbeddings({
          tenant_id: tenantId,
          namespace: ns,
          embedding_space_id: EMBEDDING_SPACE_ID,
          model_fingerprint: `${emb.model_id}@${emb.model_revision}`,
          embeddings,
        })
      }
    }
  }

  for (const q of orderedQuestions) {
    if (isAborted()) throw new Error('client_aborted')
    const tC0 = performance.now()
    while (obsIdx < allObs.length) {
      const obs = allObs.at(obsIdx)
      if (obs === undefined || obs.recorded_at > q.permitted_observation_cutoff) break
      obsIdx += 1
      if (obs.source_kind === 'deletion_request') continue
      const ns = toQualifiedNamespace(obs.scope)
      const sid = deriveSessionId(ns, obs)
      const key = `${ns}|${sid}`
      const existing = pendingBySession.get(key)
      if (existing === undefined) {
        pendingBySession.set(key, { ns, sessionId: sid, items: [obs] })
      } else {
        existing.items.push(obs)
      }
      v3Telemetry.observations_ingested += 1
    }
    await flushSimpleMemCells()
    retainUsage.latency_ms_total += performance.now() - tC0

    const tR0 = performance.now()
    const qEmb = await models.embed({
      texts: [q.question],
      role: 'query',
      embedding_space_id: EMBEDDING_SPACE_ID,
    })
    const qVec = qEmb.vectors.at(0)
    const [bmHits, denseHits] = await Promise.all([
      storage.searchMemCellsBm25 !== undefined
        ? storage.searchMemCellsBm25({
          tenant_id: tenantId,
          namespaces: scopes,
          query: q.question,
          valid_time: { relation: 'any' },
          recorded_time_cutoff: q.as_of_recorded_time,
          limit: 30,
        })
        : Promise.resolve([]),
      storage.searchMemCellsDense !== undefined && qVec !== undefined
        ? storage.searchMemCellsDense({
          tenant_id: tenantId,
          namespaces: scopes,
          query_vector: qVec,
          embedding_space_id: EMBEDDING_SPACE_ID,
          valid_time: { relation: 'any' },
          recorded_time_cutoff: q.as_of_recorded_time,
          limit: 30,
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
    const ranked = [...scores.values()].sort((a, b) => b.score - a.score)
    const lines: string[] = []
    const evidenceIds: string[] = []
    const seenEv = new Set<string>()
    let usedTokens = 0
    let includedCount = 0
    for (const entry of ranked) {
      const t = estimateTokensSimple(entry.mc.text)
      if (usedTokens > 0 && usedTokens + t > spec.max_context_tokens) break
      lines.push(entry.mc.text)
      usedTokens += t
      includedCount += 1
      for (const oid of entry.mc.observation_ids) {
        if (!seenEv.has(oid)) {
          seenEv.add(oid)
          evidenceIds.push(oid)
        }
      }
    }
    const contextText = lines.length > 0 ? `### Conversation Excerpts\n${lines.join('\n\n')}` : '(No relevant memories found.)'
    const retMs = performance.now() - tR0
    retrievalUsage.latency_ms_total += retMs
    questionOutputs.push({
      question_id: q.question_id,
      context_text: contextText,
      evidence_source_ids: evidenceIds,
      degraded_channels: [],
      retrieval_latency_ms: Math.round(retMs * 100) / 100,
      recall_rounds_used: 1,
      recall_status: includedCount > 0 ? 'sufficient' : 'no_evidence',
      follow_up_queries_count: 0,
      context_pack_tokens: usedTokens,
      layer_origin_counts: { layer0: includedCount, layer1: 0, layer2: 0, unknown: 0 },
      layer_origins: [],
    })
  }

  return { questions: questionOutputs, v3Telemetry, retainUsage, retrievalUsage }
}

async function syncExactFactCounts(
  baseStorage: MemoryStoragePort,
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
      if (f.valid_to !== null || f.epistemic_status === 'superseded' || f.epistemic_status === 'retracted') {
        invalidated += 1
      } else {
        active += 1
      }
    }
    telemetry.active_facts_count = active
    telemetry.invalidated_facts_count = invalidated
  } catch {
    // Keep incremental commitConsolidation counts if storage rejects listFacts
  }
}

async function handleRunCluster(
  backend: EvalStorageBackend,
  pgEngine: PgMemoryEngine | null,
  credentials: ReturnType<typeof loadRuntimeCredentials>,
  provider: EvalProvider,
  payload: RunClusterPayload,
  isAborted: () => boolean,
): Promise<Record<string, unknown>> {
  const tenantId = payload.tenant_id
  const scopes = payload.scopes.map(toQualifiedNamespace)
  const primaryScope = getPrimaryScope(scopes)
  const extraScopes = scopes.slice(1)
  const spec = resolveBridgeConditionSpec(payload.condition_id, payload.overrides, provider)

  const principal: PrincipalContext = {
    tenant_id: tenantId,
    principal_id: 'eval_harness',
    actor_type: 'user',
    allowed_namespaces: scopes,
    writable_namespaces: scopes,
    deletable_namespaces: scopes,
    acl_version: 1,
  }

  const handle = await openIsolatedTenantStorage(backend, pgEngine, tenantId, scopes)
  try {
    let simClock = new Date('2026-01-01T00:00:00Z')
    const setClock = (iso: string | undefined): void => {
      if (!iso) return
      const ms = Date.parse(iso)
      if (!Number.isNaN(ms)) simClock = new Date(ms)
    }

    const gateway = new ModelGateway({ profile: buildGatewayProfile(provider), credentials, enableCaching: false })
    const baseModels = createModelGatewayAdapter({ gateway, defaultTenantId: tenantId })
    const models = wrapModelsForSpec(baseModels)
    const v3Telemetry: V3ClusterTelemetry = {
      memcell_count: 0,
      active_facts_count: 0,
      invalidated_facts_count: 0,
      mental_models_count: 0,
      observations_ingested: 0,
    }
    const storage = wrapStorageForSpec(handle.baseStorage, spec, spec.simple_memcell_rag_only ? undefined : v3Telemetry)

    if (spec.simple_memcell_rag_only) {
      const simpleRes = await runSimpleMemCellRagCluster(
        storage,
        models,
        tenantId,
        scopes,
        payload,
        spec,
        isAborted,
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
      }
    }

    const math = createMemoryMathAdapter()
    const config = buildConditionPipelineConfig(spec)
    const pipeline = new MemoryPipeline({ storage, models, math, config, now: () => simClock })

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

    const orderedQuestions = [...payload.questions].sort((a, b) =>
      a.permitted_observation_cutoff.localeCompare(b.permitted_observation_cutoff)
      || a.question_id.localeCompare(b.question_id),
    )
    const allObs = [...payload.observations].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
    const obsDbMap = new Map<string, string>()
    const dbToOrigObs = new Map<string, string>()
    let obsIdx = 0
    const questionOutputs: Record<string, unknown>[] = []

    for (const q of orderedQuestions) {
      if (isAborted()) throw new Error('client_aborted')
      const touchedSessions = new Map<string, { readonly ns: QualifiedNamespace; readonly sessionId: string }>()
      const touchedScopes = new Set<QualifiedNamespace>()
      const tRetainStart = performance.now()

      while (obsIdx < allObs.length) {
        const obs = allObs.at(obsIdx)
        if (obs === undefined || obs.recorded_at > q.permitted_observation_cutoff) break
        obsIdx += 1
        setClock(obs.recorded_at)
        const ns = toQualifiedNamespace(obs.scope)
        if (obs.source_kind === 'deletion_request') {
          const mapped = obs.target_ids.map(tid => obsDbMap.get(tid) ?? tid)
          const tM0 = performance.now()
          await pipeline.forget(principal, {
            request_id: `del_${tenantId}_${obs.obs_id}`,
            idempotency_key: `del:${tenantId}:${obs.obs_id}`,
            namespace: ns,
            target_observation_ids: mapped,
            reason: obs.content,
          })
          maintenanceUsage.latency_ms_total += performance.now() - tM0
          flushLedger(maintenanceUsage)
        } else {
          const sid = deriveSessionId(ns, obs)
          const ing = await pipeline.ingest(principal, {
            idempotency_key: `obs:${tenantId}:${obs.obs_id}`,
            namespace: ns,
            session_id: sid,
            source_id: obs.original_source_id,
            source_event_id: obs.obs_id,
            event_time: obs.occurred_at,
            speaker_id: 'eval_actor',
            speaker_role: mapSpeakerRole(obs.source_kind),
            source_kind: mapSourceKind(obs.source_kind),
            original_source_id: obs.original_source_id,
            content: obs.content,
          })
          v3Telemetry.observations_ingested += 1
          obsDbMap.set(obs.obs_id, ing.observation_id)
          dbToOrigObs.set(ing.observation_id, obs.obs_id)
          touchedSessions.set(`${ns}|${sid}`, { ns, sessionId: sid })
          touchedScopes.add(ns)
        }
      }

      for (const sess of touchedSessions.values()) {
        if (isAborted()) throw new Error('client_aborted')
        await pipeline.flushSession(principal, {
          namespace: sess.ns,
          session_id: sess.sessionId,
        })
      }
      retainUsage.latency_ms_total += performance.now() - tRetainStart
      flushLedger(retainUsage)

      if (spec.reflect_enabled && touchedScopes.size > 0) {
        const tRef0 = performance.now()
        for (const sc of touchedScopes) {
          if (isAborted()) throw new Error('client_aborted')
          const refRes = await pipeline.reflect(principal, { namespace: sc, force: true })
          v3Telemetry.mental_models_count += refRes.updated_models.length
        }
        reflectUsage.latency_ms_total += performance.now() - tRef0
        flushLedger(reflectUsage)
      }

      setClock(q.as_of_recorded_time)
      const tRet0 = performance.now()
      const searchRes = await pipeline.search(principal, {
        namespace: primaryScope,
        additional_namespaces: extraScopes,
        query: q.question,
        ...(spec.active_only
          ? { valid_time: { relation: 'at' as const, at_utc: q.as_of_valid_time } }
          : { valid_time: { relation: 'any' as const } }),
        recorded_time_cutoff: q.as_of_recorded_time,
        retrieval_mode: spec.retrieval_channels,
        budget: { max_rounds: spec.max_recall_rounds, memory_tokens: spec.max_context_tokens },
        disable_reranker: !spec.reranker_enabled,
        include_mental_models: spec.reflect_enabled,
      })
      const pack = await pipeline.buildContext(principal, {
        namespace: primaryScope,
        session_id: `eval_sess_${primaryScope.replace(/[^a-zA-Z0-9_-]/gu, '_')}`,
        retrieval: searchRes,
        budget: {
          c_ctx: spec.max_context_tokens + 2048,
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
      flushLedger(retrievalUsage)

      const evidenceIds = collectEvidenceIds(searchRes, dbToOrigObs)
      const layerSummary = extractLayerOriginSummary(searchRes.candidates)
      const followUps = searchRes.follow_up_queries_used ?? searchRes.plan.rewrites
      const recallStatus = searchRes.recall_status
        ?? searchRes.evidence_state.stop_reason
        ?? searchRes.evidence_state.terminal_action
        ?? 'sufficient'

      questionOutputs.push({
        question_id: q.question_id,
        context_text: pack.rendered_untrusted_section,
        evidence_source_ids: evidenceIds,
        degraded_channels: [...searchRes.degraded_channels],
        retrieval_latency_ms: Math.round(retMs * 100) / 100,
        recall_rounds_used: Math.max(1, searchRes.evidence_state.round),
        recall_status: recallStatus,
        follow_up_queries_count: followUps.length,
        context_pack_tokens: estimateTokensSimple(pack.rendered_untrusted_section),
        memr3_rounds_used: Math.max(1, searchRes.evidence_state.round),
        memr3_bridge_queries_count: followUps.length,
        memr3_stop_reason: recallStatus,
        layer_origin_counts: layerSummary.counts,
        layer_origins: layerSummary.items,
      })
    }

    await syncExactFactCounts(handle.baseStorage, tenantId, scopes, v3Telemetry)
    const totalConstructionUsage = mergeUsage(retainUsage, reflectUsage)
    return {
      tenant_id: tenantId,
      storage_backend: backend,
      condition_id: payload.condition_id,
      questions: questionOutputs,
      v3_cluster_telemetry: v3Telemetry,
      usage: {
        construction: totalConstructionUsage,
        retain: retainUsage,
        reflect: reflectUsage,
        retrieval: retrievalUsage,
        maintenance: maintenanceUsage,
      },
    }
  } finally {
    await handle.cleanup()
  }
}

async function handleRunConsolidatedArms(
  backend: EvalStorageBackend,
  pgEngine: PgMemoryEngine | null,
  credentials: ReturnType<typeof loadRuntimeCredentials>,
  provider: EvalProvider,
  payload: RunRetrievalArmsPayload,
  isAborted: () => boolean,
): Promise<Record<string, unknown>> {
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

  const handle = await openIsolatedTenantStorage(backend, pgEngine, tenantId, scopes)
  try {
    let simClock = new Date('2026-01-01T00:00:00Z')
    const setClock = (iso: string | undefined): void => {
      if (!iso) return
      const ms = Date.parse(iso)
      if (!Number.isNaN(ms)) simClock = new Date(ms)
    }

    const firstArm = payload.arms.at(0)
    if (firstArm === undefined) throw new Error('At least one arm is required')
    const baseSpec = resolveBridgeConditionSpec(firstArm.arm_id, firstArm.overrides, provider)

    const gateway = new ModelGateway({ profile: buildGatewayProfile(provider), credentials, enableCaching: false })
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
    const constructPipeline = new MemoryPipeline({
      storage: wrapStorageForSpec(handle.baseStorage, baseSpec, v3Telemetry),
      models,
      math,
      config: buildConditionPipelineConfig(baseSpec),
      now: () => simClock,
    })

    const armEntries = payload.arms.map((arm) => {
      const armSpec = resolveBridgeConditionSpec(arm.arm_id, arm.overrides, provider)
      const armPipeline = new MemoryPipeline({
        storage: wrapStorageForSpec(handle.baseStorage, armSpec),
        models,
        math,
        config: buildConditionPipelineConfig(armSpec),
        now: () => simClock,
      })
      const outputs: Record<string, unknown>[] = []
      return {
        arm_id: arm.arm_id,
        spec: armSpec,
        pipeline: armPipeline,
        outputs,
        retrievalUsage: emptyUsage(),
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

    const orderedQuestions = [...payload.questions].sort((a, b) =>
      a.permitted_observation_cutoff.localeCompare(b.permitted_observation_cutoff)
      || a.question_id.localeCompare(b.question_id),
    )
    const allObs = [...payload.observations].sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
    const obsDbMap = new Map<string, string>()
    const dbToOrigObs = new Map<string, string>()
    let obsIdx = 0

    for (const q of orderedQuestions) {
      if (isAborted()) throw new Error('client_aborted')
      const touchedSessions = new Map<string, { readonly ns: QualifiedNamespace; readonly sessionId: string }>()
      const touchedScopes = new Set<QualifiedNamespace>()
      const tR0 = performance.now()
      while (obsIdx < allObs.length) {
        const obs = allObs.at(obsIdx)
        if (obs === undefined || obs.recorded_at > q.permitted_observation_cutoff) break
        obsIdx += 1
        setClock(obs.recorded_at)
        const ns = toQualifiedNamespace(obs.scope)
        if (obs.source_kind === 'deletion_request') {
          const mapped = obs.target_ids.map(tid => obsDbMap.get(tid) ?? tid)
          const tM0 = performance.now()
          await constructPipeline.forget(principal, {
            request_id: `del_${tenantId}_${obs.obs_id}`,
            idempotency_key: `del:${tenantId}:${obs.obs_id}`,
            namespace: ns,
            target_observation_ids: mapped,
            reason: obs.content,
          })
          sharedMaintenanceUsage.latency_ms_total += performance.now() - tM0
          flushLedger(sharedMaintenanceUsage)
        } else {
          const sid = deriveSessionId(ns, obs)
          const ing = await constructPipeline.ingest(principal, {
            idempotency_key: `obs:${tenantId}:${obs.obs_id}`,
            namespace: ns,
            session_id: sid,
            source_id: obs.original_source_id,
            source_event_id: obs.obs_id,
            event_time: obs.occurred_at,
            speaker_id: 'eval_actor',
            speaker_role: mapSpeakerRole(obs.source_kind),
            source_kind: mapSourceKind(obs.source_kind),
            original_source_id: obs.original_source_id,
            content: obs.content,
          })
          v3Telemetry.observations_ingested += 1
          obsDbMap.set(obs.obs_id, ing.observation_id)
          dbToOrigObs.set(ing.observation_id, obs.obs_id)
          touchedSessions.set(`${ns}|${sid}`, { ns, sessionId: sid })
          touchedScopes.add(ns)
        }
      }
      for (const sess of touchedSessions.values()) {
        await constructPipeline.flushSession(principal, {
          namespace: sess.ns,
          session_id: sess.sessionId,
        })
      }
      sharedRetainUsage.latency_ms_total += performance.now() - tR0
      flushLedger(sharedRetainUsage)

      if (touchedScopes.size > 0) {
        const tRef0 = performance.now()
        for (const sc of touchedScopes) {
          const refRes = await constructPipeline.reflect(principal, { namespace: sc, force: true })
          v3Telemetry.mental_models_count += refRes.updated_models.length
        }
        sharedReflectUsage.latency_ms_total += performance.now() - tRef0
        flushLedger(sharedReflectUsage)
      }

      for (const arm of armEntries) {
        if (isAborted()) throw new Error('client_aborted')
        setClock(q.as_of_recorded_time)
        const tQ0 = performance.now()
        const searchRes = await arm.pipeline.search(principal, {
          namespace: primaryScope,
          additional_namespaces: extraScopes,
          query: q.question,
          ...(arm.spec.active_only
            ? { valid_time: { relation: 'at' as const, at_utc: q.as_of_valid_time } }
            : { valid_time: { relation: 'any' as const } }),
          recorded_time_cutoff: q.as_of_recorded_time,
          retrieval_mode: arm.spec.retrieval_channels,
          budget: { max_rounds: arm.spec.max_recall_rounds, memory_tokens: arm.spec.max_context_tokens },
          disable_reranker: !arm.spec.reranker_enabled,
          include_mental_models: arm.spec.reflect_enabled,
        })
        const pack = await arm.pipeline.buildContext(principal, {
          namespace: primaryScope,
          session_id: `eval_sess_${primaryScope.replace(/[^a-zA-Z0-9_-]/gu, '_')}`,
          retrieval: searchRes,
          budget: {
            c_ctx: arm.spec.max_context_tokens + 2048,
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
        flushLedger(arm.retrievalUsage)

        const evidenceIds = collectEvidenceIds(searchRes, dbToOrigObs)
        const layerSummary = extractLayerOriginSummary(searchRes.candidates)
        const followUps = searchRes.follow_up_queries_used ?? searchRes.plan.rewrites
        const recallStatus = searchRes.recall_status
          ?? searchRes.evidence_state.stop_reason
          ?? searchRes.evidence_state.terminal_action
          ?? 'sufficient'

        arm.outputs.push({
          question_id: q.question_id,
          context_text: pack.rendered_untrusted_section,
          evidence_source_ids: evidenceIds,
          degraded_channels: [...searchRes.degraded_channels],
          retrieval_latency_ms: Math.round(retMs * 100) / 100,
          recall_rounds_used: Math.max(1, searchRes.evidence_state.round),
          recall_status: recallStatus,
          follow_up_queries_count: followUps.length,
          context_pack_tokens: estimateTokensSimple(pack.rendered_untrusted_section),
          memr3_rounds_used: Math.max(1, searchRes.evidence_state.round),
          memr3_bridge_queries_count: followUps.length,
          memr3_stop_reason: recallStatus,
          layer_origin_counts: layerSummary.counts,
          layer_origins: layerSummary.items,
        })
      }
    }

    await syncExactFactCounts(handle.baseStorage, tenantId, scopes, v3Telemetry)
    const sharedConstructionUsage = mergeUsage(sharedRetainUsage, sharedReflectUsage)
    const armsPayload: Record<string, unknown> = {}
    for (const arm of armEntries) {
      armsPayload[arm.arm_id] = {
        storage_backend: backend,
        questions: arm.outputs,
        v3_cluster_telemetry: { ...v3Telemetry },
        construction_latency_ms: Math.round(sharedConstructionUsage.latency_ms_total * 100) / 100,
        usage: {
          construction: { ...sharedConstructionUsage },
          retain: { ...sharedRetainUsage },
          reflect: { ...sharedReflectUsage },
          retrieval: arm.retrievalUsage,
          maintenance: { ...sharedMaintenanceUsage },
        },
      }
    }
    return {
      tenant_id: tenantId,
      storage_backend: backend,
      shared_snapshot: true,
      arms: armsPayload,
      construction_latency_ms: Math.round(sharedConstructionUsage.latency_ms_total * 100) / 100,
    }
  } finally {
    await handle.cleanup()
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

async function main(): Promise<void> {
  const portArgIdx = process.argv.indexOf('--port')
  const port = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 8793
  const provArgIdx = process.argv.indexOf('--provider')
  const provider: EvalProvider = provArgIdx >= 0 && process.argv[provArgIdx + 1] === 'gemini' ? 'gemini' : 'deepseek'
  const storArgIdx = process.argv.indexOf('--storage')
  const storageBackend: EvalStorageBackend = storArgIdx >= 0 && process.argv[storArgIdx + 1] === 'embedded' ? 'embedded' : 'pg'

  const credentials = loadRuntimeCredentials({ envFilePaths: ENV_PATHS })
  let pgEngine: PgMemoryEngine | null = null
  if (storageBackend === 'pg') {
    pgEngine = createPgMemoryEngine({
      host: process.env.MEMORY_PG_HOST ?? '127.0.0.1',
      port: Number(process.env.MEMORY_PG_PORT ?? '5439'),
      database: process.env.POSTGRES_DB ?? 'agent_memory',
      appUser: process.env.MEMORY_PG_APP_USER ?? 'memory_app',
      appPassword: process.env.MEMORY_PG_APP_PASSWORD ?? 'memory_app_dev',
      migratorUser: process.env.MEMORY_PG_MIGRATOR_USER ?? 'memory_migrator',
      migratorPassword: process.env.MEMORY_PG_MIGRATOR_PASSWORD ?? 'memory_migrator_dev',
      maxPoolSize: 20,
      statementTimeoutMs: 30_000,
    })
    await pgEngine.migrate()
    const pgHealth = await pgEngine.healthReady()
    if (!pgHealth.ready) throw new Error(`PG17 not ready: ${JSON.stringify(pgHealth)}`)
  }

  const server = createServer((req, res) => {
    void (async () => {
      try {
        if (req.method === 'GET' && req.url === '/health') {
          writeJson(res, 200, {
            status: 'ok',
            engine_version: 'v3_unified',
            provider,
            profile: activeProfileFor(provider),
            storage_backend: storageBackend,
            pg_ready: pgEngine !== null,
            embedded_ready: storageBackend === 'embedded',
            embedding_space_id: EMBEDDING_SPACE_ID,
          })
          return
        }
        if (req.method === 'POST' && req.url === '/eval/run_cluster') {
          let aborted = false
          res.on('close', () => {
            if (!res.writableEnded) aborted = true
          })
          const raw = await readBody(req)
          const payload = parseRunClusterPayload(raw)
          const out = await handleRunCluster(storageBackend, pgEngine, credentials, provider, payload, () => aborted)
          writeJson(res, 200, out)
          return
        }
        if (req.method === 'POST' && (req.url === '/eval/run_consolidated_arms' || req.url === '/eval/run_retrieval_arms')) {
          let aborted = false
          res.on('close', () => {
            if (!res.writableEnded) aborted = true
          })
          const raw = await readBody(req)
          const payload = parseRunRetrievalArmsPayload(raw)
          const out = await handleRunConsolidatedArms(storageBackend, pgEngine, credentials, provider, payload, () => aborted)
          writeJson(res, 200, out)
          return
        }
        writeJson(res, 404, { error: 'Not found' })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!res.destroyed && !res.writableEnded) {
          writeJson(res, 500, { error: msg })
        }
      }
    })()
  })

  server.requestTimeout = 7_200_000
  server.headersTimeout = 7_210_000

  server.listen(port, '127.0.0.1', () => {
    console.log(JSON.stringify({
      status: 'listening',
      engine_version: 'v3_unified',
      provider,
      profile: activeProfileFor(provider),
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
