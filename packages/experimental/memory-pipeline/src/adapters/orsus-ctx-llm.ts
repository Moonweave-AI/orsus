/**
 * Orsus native {@link MemoryModelPort} adapter binding directly into Orsus's existing `ctx.llm`
 * and `agentDefaultModel` settings with ZERO separate API keys and ZERO forced cloud calls.
 * Degrades cleanly to Tier-0 instant lexical BM25 mode when offline or when no LLM/local pack
 * is configured, and optionally routes embeddings/reranking through a compact local retrieval manager.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/orsus-ctx-llm
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { OrsusLocalModelManager } from '@moonweaveai/orsus-experimental-memory-models'
import { DEFAULT_PIPELINE_CONFIG } from '../config.ts'
import { MemoryPipelineError } from '../errors.ts'
import type { MemoryModelPort } from '../ports.ts'
import type { HealthReadinessReport } from '../types.ts'
import { estimateTokensConservative, sha256Hex } from '../utils.ts'

/** Optional per-role `provider/model` selections referencing Orsus's existing configured models. */
export interface OrsusLlmRoleOverrides {
  readonly router?: string | undefined
  readonly writer?: string | undefined
  readonly resolver?: string | undefined
  readonly answer?: string | undefined
}

/** One model entry exposed by Orsus's configured `ctx.llm` providers (contains zero secrets). */
export interface OrsusAvailableModelEntry {
  readonly provider: string
  readonly model: string
  readonly label?: string | undefined
}

/** Live read-only summary of Orsus's configured LLM state for Memory Settings UI. */
export interface OrsusLlmConfigSnapshot {
  readonly configured: boolean
  readonly defaultProvider?: string | undefined
  readonly defaultModel?: string | undefined
  readonly availableModels: readonly OrsusAvailableModelEntry[]
  readonly roleOverrides: OrsusLlmRoleOverrides
  readonly offlineFallbackActive: boolean
}

/** Structural contract for an optional local compact retrieval provider (e.g. `OrsusLocalModelManager`). */
export interface OrsusLocalRetrievalPort {
  /** Whether dense vector embeddings are currently loaded and ready locally. */
  isEmbeddingReady(): boolean
  /** Whether a local cross-encoder reranker is currently loaded and ready. */
  isRerankerReady(): boolean
  /** Optional async readiness refresh synchronizing with a managed runtime before embed/health calls. */
  refresh?(): Promise<boolean>
  /** Generate L2-normalized dense vectors for documents or queries. */
  embed(input: {
    readonly texts: readonly string[]
    readonly role: 'document' | 'query'
    readonly embedding_space_id: string
    readonly deadline_ms?: number | undefined
  }): Promise<{
    readonly vectors: readonly (readonly number[])[]
    readonly embedding_space_id: string
    readonly model_id: string
    readonly model_revision: string
    readonly tokens_used: number
    readonly latency_ms: number
    readonly cache_hit: boolean
  }>
  /** Score query-candidate pairs using a local cross-encoder reranker. */
  rerank?(input: {
    readonly query: string
    readonly candidates: readonly { readonly id: string; readonly text: string }[]
    readonly deadline_ms?: number | undefined
  }): Promise<{
    readonly scores: readonly { readonly id: string; readonly raw_logit: number; readonly normalized_score: number }[]
    readonly score_type: 'raw_logit_difference'
    readonly model_id: string
    readonly model_revision: string
    readonly tokens_used: number
    readonly latency_ms: number
    readonly cache_hit?: boolean | undefined
  }>
}

/** Configuration options for {@link createOrsusCtxLlmAdapter}. */
export interface OrsusCtxLlmAdapterOptions {
  /** Owning Orsus Cordis context exposing optional `llm` and `agentDefaultModel` services. */
  readonly ctx: Context
  /** Optional getter returning current role overrides (`router`, `writer`, `resolver`, `answer`). */
  readonly getRoleOverrides?: (() => OrsusLlmRoleOverrides) | undefined
  /** Optional compact local retrieval provider (Tier 1 local pack or worker). */
  readonly localRetrieval?: OrsusLocalRetrievalPort | undefined
  /** Per-call timeout for `ctx.llm` JSON calls in milliseconds (default `20000`). */
  readonly timeoutMs?: number | undefined
  /** Default max output tokens for structured JSON calls when caller omits `max_output_tokens`. */
  readonly defaultMaxOutputTokens?: number | undefined
}

interface ProviderEntryLike {
  readonly id: string
  readonly name?: string | undefined
}

interface ModelEntryLike {
  readonly id: string
  readonly name?: string | undefined
  readonly provider?: string | undefined
}

interface StreamChunkLike {
  readonly type: string
  readonly text?: string | undefined
  readonly usage?: { readonly inputTokens?: number | undefined; readonly outputTokens?: number | undefined } | undefined
  readonly reason?: {
    readonly kind?: string | undefined
    readonly failure?: { readonly code?: string | undefined; readonly message?: string | undefined } | undefined
  } | undefined
}

interface PreparedCallLike {
  readonly config: Readonly<Record<string, unknown>>
  stream(input: Readonly<Record<string, unknown>>): AsyncIterable<StreamChunkLike>
}

interface LlmRuntimeLike {
  listProviders?(): readonly ProviderEntryLike[]
  listModels?(providerId: string): Promise<readonly ModelEntryLike[]> | readonly ModelEntryLike[]
  prepareCall?(
    input: { readonly provider: string; readonly model: string; readonly maxTokens?: number | undefined },
    signal?: AbortSignal,
  ): Promise<PreparedCallLike>
  stream?(input: Readonly<Record<string, unknown>>): AsyncIterable<StreamChunkLike>
}

interface DefaultModelServiceLike {
  currentSelection?(): { readonly provider: string; readonly model: string } | undefined
}

function isLlmRuntimeLike(value: unknown): value is LlmRuntimeLike {
  if (typeof value !== 'object' || value === null) return false
  return 'prepareCall' in value || 'stream' in value || 'listProviders' in value
}

function isDefaultModelServiceLike(value: unknown): value is DefaultModelServiceLike {
  if (typeof value !== 'object' || value === null) return false
  return 'currentSelection' in value
}

function getContextService(ctx: Context, key: string): unknown {
  const getter: unknown = Reflect.get(ctx, 'get')
  if (typeof getter === 'function') {
    return Reflect.apply(getter, ctx, [key])
  }
  return undefined
}

function getLlmService(ctx: Context): LlmRuntimeLike | undefined {
  const candidate = getContextService(ctx, 'llm')
  return isLlmRuntimeLike(candidate) ? candidate : undefined
}

function getDefaultModelService(ctx: Context): DefaultModelServiceLike | undefined {
  const candidate = getContextService(ctx, 'agentDefaultModel')
  return isDefaultModelServiceLike(candidate) ? candidate : undefined
}

function parseProviderModel(spec: string | undefined): { readonly provider: string; readonly model: string } | undefined {
  if (spec === undefined) return undefined
  const trimmed = spec.trim()
  const slash = trimmed.indexOf('/')
  if (slash <= 0 || slash >= trimmed.length - 1) return undefined
  const provider = trimmed.slice(0, slash).trim()
  const model = trimmed.slice(slash + 1).trim()
  if (provider.length === 0 || model.length === 0) return undefined
  return { provider, model }
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed)
  if (fenced !== null && fenced[1] !== undefined) return fenced[1].trim()
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1)
  }
  return trimmed
}

/**
 * Inspect Orsus's currently configured `ctx.llm` providers, models, and default model selection
 * without accessing or exposing any credentials or API keys.
 * @param ctx - owning Orsus Cordis context.
 * @param roleOverrides - optional per-role `provider/model` overrides.
 * @returns read-only {@link OrsusLlmConfigSnapshot} safe for UI display.
 */
export async function inspectOrsusLlmConfig(
  ctx: Context,
  roleOverrides: OrsusLlmRoleOverrides = {},
): Promise<OrsusLlmConfigSnapshot> {
  const llm = getLlmService(ctx)
  const defaultSel = getDefaultModelService(ctx)?.currentSelection?.()
  const availableModels: OrsusAvailableModelEntry[] = []

  if (llm !== undefined && typeof llm.listProviders === 'function') {
    let providers: readonly ProviderEntryLike[] = []
    try {
      providers = llm.listProviders()
    } catch {
      providers = []
    }
    for (const provider of providers) {
      if (typeof llm.listModels !== 'function') continue
      try {
        const models = await Promise.resolve(llm.listModels(provider.id))
        for (const m of models) {
          if (typeof m.id === 'string' && m.id.trim().length > 0) {
            availableModels.push({
              provider: (m.provider ?? provider.id).trim(),
              model: m.id.trim(),
              ...(typeof m.name === 'string' && m.name.trim().length > 0 ? { label: m.name.trim() } : {}),
            })
          }
        }
      } catch {
        // Skip unconfigured or temporarily unreachable provider catalog cleanly.
      }
    }
  }

  const defaultProvider = defaultSel?.provider.trim() || undefined
  const defaultModel = defaultSel?.model.trim() || undefined
  const callable = llm !== undefined && (typeof llm.prepareCall === 'function' || typeof llm.stream === 'function')
  const configured = callable && (
    (defaultProvider !== undefined && defaultModel !== undefined)
    || availableModels.length > 0
  )

  return {
    configured,
    ...(defaultProvider === undefined ? {} : { defaultProvider }),
    ...(defaultModel === undefined ? {} : { defaultModel }),
    availableModels,
    roleOverrides,
    offlineFallbackActive: !configured,
  }
}

async function resolveRouteForRole(
  ctx: Context,
  role: 'router_llm' | 'writer_llm' | 'resolver_llm' | 'judge_llm' | 'answer_llm',
  overrides: OrsusLlmRoleOverrides,
): Promise<{ readonly provider: string; readonly model: string } | undefined> {
  const explicitRaw = role === 'router_llm'
    ? overrides.router
    : role === 'writer_llm'
      ? overrides.writer
      : role === 'resolver_llm' || role === 'judge_llm'
        ? overrides.resolver
        : overrides.answer
  const explicit = parseProviderModel(explicitRaw)
  if (explicit !== undefined) return explicit

  const snapshot = await inspectOrsusLlmConfig(ctx, overrides)
  if (!snapshot.configured) return undefined

  if (snapshot.defaultProvider !== undefined && snapshot.defaultModel !== undefined) {
    return { provider: snapshot.defaultProvider, model: snapshot.defaultModel }
  }
  const first = snapshot.availableModels[0]
  return first === undefined ? undefined : { provider: first.provider, model: first.model }
}

async function invokeOrsusLlmOnce(
  llm: LlmRuntimeLike,
  route: { readonly provider: string; readonly model: string },
  system: string,
  user: string,
  maxTokens: number,
  timeoutMs: number,
): Promise<{
  readonly text: string
  readonly inputTokens: number
  readonly outputTokens: number
}> {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  try {
    let text = ''
    let inputTokens = estimateTokensConservative(system) + estimateTokensConservative(user)
    let outputTokens = 0
    let errorMessage: string | undefined

    const consume = async (stream: AsyncIterable<StreamChunkLike>): Promise<void> => {
      for await (const chunk of stream) {
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          text += chunk.text
        } else if (chunk.type === 'finish') {
          if (typeof chunk.usage?.inputTokens === 'number') inputTokens = chunk.usage.inputTokens
          if (typeof chunk.usage?.outputTokens === 'number') outputTokens = chunk.usage.outputTokens
          if (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted') {
            errorMessage = chunk.reason.failure?.message ?? `LLM stream ended with ${chunk.reason.kind}`
          }
        }
      }
    }

    if (typeof llm.prepareCall === 'function') {
      const prepared = await llm.prepareCall(
        { provider: route.provider, model: route.model, maxTokens },
        controller.signal,
      )
      await consume(
        prepared.stream({
          ...prepared.config,
          system,
          messages: [{ role: 'user', content: [{ type: 'text', text: user }], source: { kind: 'user' } }],
          signal: controller.signal,
        }),
      )
    } else if (typeof llm.stream === 'function') {
      await consume(
        llm.stream({
          provider: route.provider,
          model: route.model,
          system,
          messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
          temperature: 0,
          maxTokens,
          signal: controller.signal,
        }),
      )
    } else {
      throw new MemoryPipelineError({
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Orsus ctx.llm exposes neither prepareCall nor stream',
      })
    }

    if (errorMessage !== undefined) {
      throw new MemoryPipelineError({
        code: 'DEPENDENCY_UNAVAILABLE',
        message: `Orsus ctx.llm call failed: ${errorMessage}`,
      })
    }
    if (outputTokens === 0) outputTokens = estimateTokensConservative(text)
    return { text: text.trim(), inputTokens, outputTokens }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Create a Release-ready {@link MemoryModelPort} bound directly to Orsus's existing `ctx.llm`
 * and `agentDefaultModel` services plus optional compact local retrieval (`OrsusLocalModelManager`).
 * Never requires separate API keys, Docker, or Python, and degrades smoothly offline to Tier-0 BM25.
 * @param options - Cordis context, optional role override getter, optional local retrieval port, and timeout.
 * @returns live {@link MemoryModelPort}.
 */
export function createOrsusCtxLlmAdapter(options: OrsusCtxLlmAdapterOptions): MemoryModelPort {
  const { ctx, localRetrieval } = options
  const timeoutMs = options.timeoutMs ?? DEFAULT_PIPELINE_CONFIG.runtime.llm_deadline_ms
  const defaultMaxOutputTokens = options.defaultMaxOutputTokens
    ?? DEFAULT_PIPELINE_CONFIG.runtime.retain_max_output_tokens
  const getOverrides = options.getRoleOverrides ?? (() => ({}))
  const purgedIds = new Set<string>()
  let consecutiveFailures = 0
  let circuitOpenUntilMs = 0

  return {
    async embed(input) {
      if (localRetrieval !== undefined) {
        if (!localRetrieval.isEmbeddingReady() && localRetrieval.refresh !== undefined) {
          await localRetrieval.refresh()
        }
        if (localRetrieval.isEmbeddingReady()) {
          return localRetrieval.embed(input)
        }
      }
      throw new MemoryPipelineError({
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Local dense embedding model pack is not active (running in Tier-0 lexical BM25 mode)',
      })
    },

    async rerank(input) {
      if (localRetrieval !== undefined && localRetrieval.isRerankerReady() && localRetrieval.rerank !== undefined) {
        return localRetrieval.rerank(input)
      }
      throw new MemoryPipelineError({
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Local cross-encoder reranker is not active (preserving RRF ranking order)',
      })
    },

    nli(input) {
      // No local NLI worker is attached to OrsusCtxLlmAdapter; return explicit neutral rather than keyword heuristics.
      return Promise.resolve(
        input.pairs.map(() => ({ entailment: 0, neutral: 1, contradiction: 0 })),
      )
    },

    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- matches MemoryModelPort.generateJson contract.
    async generateJson<T>(input: Parameters<MemoryModelPort['generateJson']>[0]) {
      const t0 = Date.now()
      const llm = getLlmService(ctx)
      const route = llm === undefined ? undefined : await resolveRouteForRole(ctx, input.role, getOverrides())
      if (llm === undefined || route === undefined) {
        throw new MemoryPipelineError({
          code: 'LLM_NOT_CONFIGURED',
          message: 'No Orsus LLM model is currently configured. Open Settings -> Models in Orsus to configure a default model.',
        })
      }
      if (Date.now() < circuitOpenUntilMs) {
        throw new MemoryPipelineError({
          code: 'DEPENDENCY_UNAVAILABLE',
          message: 'Orsus ctx.llm circuit breaker is temporarily open after repeated upstream failures',
        })
      }

      const maxTokens = input.max_output_tokens ?? defaultMaxOutputTokens
      const callTimeout = input.deadline_ms !== undefined ? Math.min(timeoutMs, Math.max(500, input.deadline_ms)) : timeoutMs
      const systemJson = `${input.system}\nReturn strictly valid JSON with no markdown prose outside the JSON object.`

      let lastErr: unknown
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          const userPrompt = attempt === 1
            ? input.user
            : `${input.user}\n\nRepair instruction: previous output was not valid JSON. Return ONLY one valid JSON object.`
          const resp = await invokeOrsusLlmOnce(llm, route, systemJson, userPrompt, maxTokens, callTimeout)
          // oxlint-disable-next-line typescript/no-unsafe-assignment -- validated non-null JSON object at wire boundary.
          const parsed: T = JSON.parse(stripJsonCodeFences(resp.text))
          if (typeof parsed !== 'object' || parsed === null) {
            throw new MemoryPipelineError({
              code: 'VALIDATION_FAILED',
              message: 'Orsus ctx.llm structured output must be a JSON object',
            })
          }
          consecutiveFailures = 0
          return {
            data: parsed,
            model_run: {
              run_id: `mrun_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
              task_type: input.task_type,
              model_id: `${route.provider}/${route.model}`,
              model_revision: 'orsus-configured',
              served_name: route.model,
              prompt_version: input.prompt_version,
              schema_version: input.schema_version,
              input_source_ids: input.input_source_ids,
              input_hash: sha256Hex(`${input.system}\n${input.user}`),
              temperature: 0,
              max_output_tokens: maxTokens,
              attempt,
              status: 'succeeded',
              validation_status: 'validated',
              usage: {
                input_tokens: resp.inputTokens,
                output_tokens: resp.outputTokens,
                estimated_usd: 0,
              },
              latency_ms: Math.max(0, Date.now() - t0),
              cache_hit: false,
              created_at: new Date().toISOString(),
            },
          }
        } catch (err: unknown) {
          lastErr = err
          if (err instanceof MemoryPipelineError && err.code === 'DEPENDENCY_UNAVAILABLE') {
            consecutiveFailures += 1
            if (consecutiveFailures >= 3) circuitOpenUntilMs = Date.now() + 60_000
            throw err
          }
        }
      }

      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: `Orsus ctx.llm failed to produce valid JSON after bounded syntax repair: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
      })
    },

    countTokens(text: string): number {
      return estimateTokensConservative(text)
    },

    async purgeCacheForObjects(_tenantId: string, objectIds: readonly string[]): Promise<number> {
      let purged = 0
      for (const id of objectIds) {
        if (!purgedIds.has(id)) {
          purgedIds.add(id)
          purged += 1
        }
      }
      return Promise.resolve(purged)
    },

    async checkHealth(): Promise<HealthReadinessReport['components']['models']> {
      const [snapshot] = await Promise.all([
        inspectOrsusLlmConfig(ctx, getOverrides()),
        localRetrieval?.refresh !== undefined ? localRetrieval.refresh().catch(() => false) : Promise.resolve(false),
      ])
      const embedReady = localRetrieval?.isEmbeddingReady() ?? false
      const rerankReady = localRetrieval?.isRerankerReady() ?? false
      const mode = embedReady ? 'tier1_compact_local' : 'tier0_lexical_bm25'
      const llmLabel = snapshot.configured
        ? `${snapshot.defaultProvider ?? 'configured'}/${snapshot.defaultModel ?? 'auto'}`
        : 'offline_no_llm'
      return {
        ready: true,
        degraded: !snapshot.configured || !embedReady,
        detail: `orsus_ctx_llm=${llmLabel};retrieval=${mode};reranker=${rerankReady ? 'ready' : 'rrf_only'}`,
      }
    },
  }
}

/**
 * Bridge an {@link OrsusLocalModelManager} instance to {@link OrsusLocalRetrievalPort}.
 * When Tier 1 compact local embeddings are active (`runtimeState === 'running'`), calls the managed
 * loopback `llama-server` `/v1/embeddings` endpoint and refreshes the idle-eviction timer; otherwise
 * signals Tier-0 lexical BM25 mode cleanly without starting downloads or blocking offline users.
 * @param manager - Release-ready local model manager instance.
 * @returns {@link OrsusLocalRetrievalPort} usable by {@link createOrsusCtxLlmAdapter}.
 */
export function createLocalModelManagerRetrievalPort(
  manager: OrsusLocalModelManager,
): OrsusLocalRetrievalPort {
  let cachedEndpoint: string | null = null
  let ready = false

  const refreshState = async (): Promise<string | null> => {
    const st = await manager.getStatus()
    ready = st.activeTier === 'tier1_compact_local' && st.runtimeState === 'running' && st.runtimeEndpointUrl !== null
    cachedEndpoint = ready ? st.runtimeEndpointUrl : null
    return cachedEndpoint
  }

  return {
    isEmbeddingReady(): boolean {
      return ready && cachedEndpoint !== null
    },

    isRerankerReady(): boolean {
      return false
    },

    async refresh(): Promise<boolean> {
      const endpoint = await refreshState()
      return endpoint !== null
    },

    async embed(input) {
      const endpoint = await refreshState()
      if (endpoint === null) {
        throw new MemoryPipelineError({
          code: 'DEPENDENCY_UNAVAILABLE',
          message: 'Tier 1 compact local runtime is not active; using Tier 0 lexical BM25 retrieval',
        })
      }
      const t0 = Date.now()
      manager.touchActivity()
      const timeoutMs = input.deadline_ms !== undefined ? Math.max(1000, input.deadline_ms) : 15_000
      const resp = await fetch(`${endpoint.replace(/\/$/u, '')}/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input: input.texts,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!resp.ok) {
        throw new MemoryPipelineError({
          code: 'DEPENDENCY_UNAVAILABLE',
          message: `Local embedding runtime returned HTTP ${String(resp.status)}`,
        })
      }
      const parsedRaw: unknown = await resp.json()
      const rawData = typeof parsedRaw === 'object' && parsedRaw !== null && 'data' in parsedRaw && Array.isArray(parsedRaw.data)
        ? parsedRaw.data
        : []
      const rawUsage = typeof parsedRaw === 'object' && parsedRaw !== null && 'usage' in parsedRaw && typeof parsedRaw.usage === 'object' && parsedRaw.usage !== null
        ? parsedRaw.usage
        : undefined
      const promptTokens = rawUsage !== undefined && 'prompt_tokens' in rawUsage && typeof rawUsage.prompt_tokens === 'number'
        ? rawUsage.prompt_tokens
        : undefined
      const vectors = rawData.map((row: unknown) => {
        const raw = typeof row === 'object' && row !== null && 'embedding' in row && Array.isArray(row.embedding)
          ? row.embedding.filter((n): n is number => typeof n === 'number')
          : []
        const norm = Math.hypot(...raw)
        return norm > 0 ? raw.map(v => v / norm) : raw
      })
      if (vectors.length !== input.texts.length) {
        throw new MemoryPipelineError({
          code: 'DEPENDENCY_UNAVAILABLE',
          message: `Local embedding runtime returned ${String(vectors.length)} vectors for ${String(input.texts.length)} texts`,
        })
      }
      manager.touchActivity()
      return {
        vectors,
        embedding_space_id: input.embedding_space_id,
        model_id: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
        model_revision: '370f27d7550e0def9b39c1f16d3fbaa13aa67728',
        tokens_used: promptTokens ?? input.texts.reduce((sum, t) => sum + estimateTokensConservative(t), 0),
        latency_ms: Math.max(0, Date.now() - t0),
        cache_hit: false,
      }
    },
  }
}
