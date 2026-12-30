/**
 * Orsus native {@link MemoryModelPort} adapter binding directly into Orsus's existing `ctx.llm`
 * and `agentDefaultModel` settings with ZERO separate API keys and ZERO forced cloud calls.
 * Uses the configured LLM for memory operations and optionally routes embeddings and reranking
 * through a compact local retrieval manager.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/orsus-ctx-llm
 */

import type { ManagedLocalRetrievalPort } from '@moonweaveai/orsus-experimental-memory-models'
import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { EngineLlmRoleOverrides } from '@moonweaveai/orsus-experimental-memory'
import {
  buildSyntaxSchemaRepairPrompt,
  canRepairStructuredOutput,
  compileOpenAiSchema,
  validateStructuredOutput,
  type JsonSchemaDefinition,
  type ManagedEmbeddingSpace,
  type OrsusLocalModelManager,
} from '@moonweaveai/orsus-experimental-memory-models'
import { DEFAULT_PIPELINE_CONFIG } from '../config.ts'
import { MemoryPipelineError } from '../errors.ts'
import type { MemoryModelPort } from '../ports.ts'
import type { HealthReadinessReport } from '../types.ts'
import { estimateTokensConservative, sha256Hex } from '../utils.ts'
import { allowsStructuredSyntaxRepair, describeRequestedTask, describeStructuredTask, structuredTaskSystemPrompt } from './structured-task.ts'

/** Optional per-role `provider/model` selections referencing Orsus's existing configured models. */
export type OrsusLlmRoleOverrides = EngineLlmRoleOverrides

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
  /** Return the active managed encoding space for a memory operation. */
  currentEmbeddingSpace?(): ManagedEmbeddingSpace | undefined
  /** Whether dense vector embeddings are currently loaded and ready locally. */
  isEmbeddingReady(): boolean
  /** Whether a local cross-encoder reranker is currently loaded and ready. */
  isRerankerReady(): boolean
  /** Optional async readiness refresh synchronizing with a managed runtime before embed/health calls. */
  refresh?(): Promise<boolean>
  /** Generate L2-normalized dense vectors for documents or queries. */
  embed: ManagedLocalRetrievalPort['embed']
  /** Score query-candidate pairs using a local cross-encoder reranker. */
  rerank?(input: Parameters<MemoryModelPort['rerank']>[0]): Promise<
    Awaited<ReturnType<MemoryModelPort['rerank']>> & { readonly cache_hit?: boolean | undefined }
  >
}

/** Configuration options for {@link createOrsusCtxLlmAdapter}. */
export interface OrsusCtxLlmAdapterOptions {
  /** Owning Orsus Cordis context exposing optional `llm` and `agentDefaultModel` services. */
  readonly ctx: Context
  /** Optional getter returning current role overrides (`router`, `writer`, `resolver`, `answer`). */
  readonly getRoleOverrides?: (() => OrsusLlmRoleOverrides) | undefined
  /** Optional compact local retrieval provider (Tier 1 local pack or worker). */
  readonly localRetrieval?: OrsusLocalRetrievalPort | undefined
  /** Per-call timeout for `ctx.llm` JSON calls in milliseconds. Defaults to the pipeline LLM deadline. */
  readonly timeoutMs?: number | undefined
  /** Optional getter returning the live per-call timeout in milliseconds. */
  readonly getTimeoutMs?: (() => number) | undefined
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
  readonly usage?: {
    readonly inputTokens: number
    readonly cacheReadTokens?: number | undefined
    readonly cacheWriteTokens?: number | undefined
    readonly outputTokens: number
  } | undefined
  readonly reason?: {
    readonly kind?: string | undefined
    readonly failure?: { readonly code?: string | undefined; readonly message?: string | undefined } | undefined
  } | undefined
}

interface PreparedCallLike {
  readonly supportsJsonSchemaOutput?: true
  /** Resolved call settings. {@link stream} rejects a request that changes any of them. */
  readonly config: Readonly<Record<string, unknown>>
  readonly context?: { readonly contextWindow?: number | undefined } | undefined
  stream(input: Readonly<Record<string, unknown>>): AsyncIterable<StreamChunkLike>
}

/** Model limits that bound one memory request. */
interface ModelLimitsLike {
  readonly context?: { readonly contextWindow?: number | undefined } | undefined
  readonly defaultMaxTokens?: number | undefined
  /** Reasoning levels the model offers, least first. */
  readonly reasoning?: { readonly efforts: readonly { readonly id: string }[] } | undefined
}

interface LlmRuntimeLike {
  listProviders?(): readonly ProviderEntryLike[]
  listModels?(providerId: string): Promise<readonly ModelEntryLike[]> | readonly ModelEntryLike[]
  prepareCall?(
    input: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    configure?: (controls: Readonly<Record<string, unknown>>, model: ModelLimitsLike) => Readonly<Record<string, unknown>>,
  ): Promise<PreparedCallLike>
  stream?(input: Readonly<Record<string, unknown>>): AsyncIterable<StreamChunkLike>
}

interface ModelRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string | undefined
}

type PipelineModelRole = Parameters<MemoryModelPort['generateJson']>[0]['role']

interface DefaultModelServiceLike {
  currentSelection?(): ModelRoute | undefined
}

function unavailableLlm(): MemoryPipelineError {
  return new MemoryPipelineError({
    code: 'LLM_NOT_CONFIGURED',
    message: 'Configure a model route in Orsus Settings → Models to use Agent Memory.',
  })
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
    offlineFallbackActive: false,
  }
}

const configuredRoleKeys: Record<PipelineModelRole, keyof OrsusLlmRoleOverrides> = {
  router_llm: 'router',
  writer_llm: 'writer',
  resolver_llm: 'resolver',
  judge_llm: 'judge',
  answer_llm: 'answer',
}

async function resolveRouteForRole(
  ctx: Context,
  role: PipelineModelRole,
  overrides: OrsusLlmRoleOverrides,
): Promise<ModelRoute | undefined> {
  const requestedOverride = overrides[configuredRoleKeys[role]] ?? (role === 'judge_llm' ? overrides.resolver : undefined)
  if (requestedOverride !== undefined) {
    const explicit = parseProviderModel(requestedOverride)
    if (explicit === undefined) {
      throw new MemoryPipelineError({
        code: 'LLM_NOT_CONFIGURED',
        message: `Configure the Orsus Agent Memory ${configuredRoleKeys[role]} route as provider/model.`,
      })
    }
    return explicit
  }

  const current = getDefaultModelService(ctx)?.currentSelection?.()
  if (current !== undefined && current.provider.trim() !== '' && current.model.trim() !== '') {
    return { ...current, provider: current.provider.trim(), model: current.model.trim() }
  }
  const snapshot = await inspectOrsusLlmConfig(ctx, overrides)
  const first = snapshot.availableModels[0]
  return snapshot.configured && first !== undefined ? { provider: first.provider, model: first.model } : undefined
}

const ORSUS_CTX_FRAMING_OVERHEAD_TOKENS = 24

/**
 * Failure codes after which the same request can succeed later: the provider was not reachable, or a person has to
 * correct the credential, the quota, or the selected model. Every other code can be caused by the request itself.
 */
const REPEATABLE_FAILURE_CODES: ReadonlySet<string> = new Set([
  'ABORTED', 'HTTP_408', 'RATE_LIMIT', 'SERVER', 'STREAM_CLOSED', 'TIMEOUT', 'TRANSPORT',
  'ACCOUNT_QUOTA', 'AUTH', 'HTTP_404', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'QUOTA', 'UNKNOWN_MODEL',
])

/** Convert a failure of the model service into the error that memory callers classify. */
function toMemoryError(error: unknown, signal: AbortSignal): MemoryPipelineError {
  if (signal.aborted) {
    return new MemoryPipelineError({ code: 'DEADLINE_EXCEEDED', message: 'The Orsus memory model request exceeded its deadline.' })
  }
  if (error instanceof MemoryPipelineError) return error
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'NO_ADAPTER') return unavailableLlm()
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
  return new MemoryPipelineError({
    code: 'DEPENDENCY_UNAVAILABLE',
    message: 'The configured Orsus model could not complete the memory request.',
    ...(code === undefined ? {} : { details: { provider_code: code } }),
    cause: error,
  })
}

function negotiateOrsusCtxMaxTokens(requestedMaxTokens: number, model: ModelLimitsLike): number {
  const contextWindow = model.context?.contextWindow
  const routeMax = model.defaultMaxTokens
  let effective = routeMax !== undefined && requestedMaxTokens > routeMax ? routeMax : requestedMaxTokens
  if (contextWindow !== undefined && effective >= Math.floor(contextWindow * 0.5)) {
    const safeCap = Math.max(256, Math.floor(contextWindow * 0.375))
    effective = Math.min(effective, routeMax !== undefined && routeMax < contextWindow ? Math.min(routeMax, safeCap) : safeCap)
  }
  return effective
}

/**
 * Prepare one call whose output limit fits the route, so that the prepared settings can be dispatched unchanged. The
 * model reasons as little as it can: a memory task fills in a fixed form, and reasoning counts towards the output
 * limit, so a model that reasons at length is cut off before it answers.
 */
async function prepareMemoryCall(llm: LlmRuntimeLike, route: ModelRoute, requestedMaxTokens: number, signal: AbortSignal) {
  let maxTokens = requestedMaxTokens
  const prepared = await llm.prepareCall?.({ ...route }, signal, (controls, model) => {
    maxTokens = negotiateOrsusCtxMaxTokens(requestedMaxTokens, model)
    const leastEffort = model.reasoning?.efforts[0]?.id
    return { ...controls, maxTokens, ...(leastEffort === undefined ? {} : { reasoningEffort: leastEffort }) }
  })
  return { prepared, maxTokens }
}

async function invokeOrsusLlmOnce(
  llm: LlmRuntimeLike,
  route: ModelRoute,
  taskSystem: string,
  user: string,
  schema: JsonSchemaDefinition,
  maxTokens: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const { prepared, maxTokens: effectiveMaxTokens } = await prepareMemoryCall(llm, route, maxTokens, signal)
  const wire = prepared?.supportsJsonSchemaOutput === true ? compileOpenAiSchema(schema) : undefined
  const system = wire === undefined
    ? structuredTaskSystemPrompt(taskSystem, schema)
    : `${taskSystem}

Use null for optional output fields without a value.`
  let text = ''
  let inputTokens = estimateTokensConservative(system) + estimateTokensConservative(user)
    + (wire === undefined ? 0 : estimateTokensConservative(JSON.stringify(wire.schema.schema)))
  let outputTokens: number | undefined
  let finishReason = 'incomplete'
  const request = {
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
    ...(wire === undefined ? {} : { jsonSchemaOutput: { name: wire.schema.name, schema: { ...wire.schema.schema } } }),
    signal,
  }

  signal.throwIfAborted()
  const actual: Readonly<Record<string, unknown>> = prepared?.config ?? { ...route, maxTokens: effectiveMaxTokens }
  const chunks = prepared === undefined
    ? llm.stream?.({ ...actual, ...request })
    : prepared.stream({ ...actual, ...request })
  if (chunks === undefined) throw unavailableLlm()

  for await (const chunk of chunks) {
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    if (chunk.type === 'usage' && chunk.usage !== undefined) {
      const { usage } = chunk
      inputTokens = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
      outputTokens = usage.outputTokens
    }
    if (chunk.type !== 'finish') continue

    const { reason } = chunk
    finishReason = reason?.kind === 'max-tokens' ? 'length' : reason?.kind ?? 'incomplete'
    if (reason?.kind === 'error' || reason?.kind === 'aborted') {
      const code = reason.failure?.code
      if (code === 'NO_ADAPTER') throw unavailableLlm()
      signal.throwIfAborted()
      throw new MemoryPipelineError({
        // The caller splits an oversized request, as it does for an answer that was cut off.
        code: code === 'CONTEXT_WINDOW_EXCEEDED' ? 'VALIDATION_FAILED' : 'DEPENDENCY_UNAVAILABLE',
        message: 'The configured Orsus model could not complete the memory request.',
        ...(code === undefined ? {} : { details: { provider_code: code, repeat_later: REPEATABLE_FAILURE_CODES.has(code) } }),
      })
    }
  }
  signal.throwIfAborted()
  return {
    text,
    finishReason,
    system,
    wire,
    inputTokens,
    outputTokens: outputTokens ?? estimateTokensConservative(text),
    model: typeof actual['model'] === 'string' ? actual['model'] : route.model,
    provider: typeof actual['provider'] === 'string' ? actual['provider'] : route.provider,
    temperature: typeof actual['temperature'] === 'number' ? actual['temperature'] : null,
    maxTokens: effectiveMaxTokens,
  }
}

/**
 * Create a Release-ready {@link MemoryModelPort} bound directly to Orsus's existing `ctx.llm`
 * and `agentDefaultModel` services plus optional compact local retrieval (`OrsusLocalModelManager`).
 * @param options - Cordis context, optional role override getter, optional local retrieval port, and timeout.
 * @returns live {@link MemoryModelPort}.
 */
export function createOrsusCtxLlmAdapter(options: OrsusCtxLlmAdapterOptions): MemoryModelPort {
  const { ctx, localRetrieval } = options
  const timeoutMs = options.timeoutMs ?? DEFAULT_PIPELINE_CONFIG.runtime.llm_deadline_ms
  const resolveTimeoutMs = (): number => options.getTimeoutMs?.() ?? timeoutMs
  const defaultMaxOutputTokens = options.defaultMaxOutputTokens
    ?? DEFAULT_PIPELINE_CONFIG.runtime.retain_max_output_tokens
  const getOverrides = options.getRoleOverrides ?? (() => ({}))
  const purgedIds = new Set<string>()

  const requireRoute = async (role: PipelineModelRole) => {
    const llm = getLlmService(ctx)
    const route = llm === undefined ? undefined : await resolveRouteForRole(ctx, role, getOverrides())
    if (llm === undefined || route === undefined || (llm.prepareCall === undefined && llm.stream === undefined)) {
      throw unavailableLlm()
    }
    return { llm, route }
  }

  return {
    currentEmbeddingSpace: () => localRetrieval?.currentEmbeddingSpace?.(),

    async resolveEmbeddingSpace() {
      if (localRetrieval !== undefined && !localRetrieval.isEmbeddingReady()) await localRetrieval.refresh?.()
      return localRetrieval?.currentEmbeddingSpace?.()
    },

    async assertLlmConfigured(role) {
      await requireRoute(role)
    },

    async embed(input) {
      if (localRetrieval !== undefined) {
        if (!localRetrieval.isEmbeddingReady() && localRetrieval.refresh !== undefined) {
          await localRetrieval.refresh()
        }
        if (localRetrieval.isEmbeddingReady()) {
          const result = await localRetrieval.embed(input)
          return result.tokens_used > 0 ? result : {
            ...result,
            tokens_used: input.texts.reduce((sum, text) => sum + estimateTokensConservative(text), 0),
          }
        }
      }
      throw new MemoryPipelineError({
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Local dense embedding model pack is not active (running in Tier-0 lexical BM25 mode)',
      })
    },

    async rerank(input) {
      if (localRetrieval !== undefined && localRetrieval.isRerankerReady() && localRetrieval.rerank !== undefined) {
        const result = await localRetrieval.rerank(input)
        if (result.tokens_used > 0) return result
        const queryTokens = estimateTokensConservative(input.query)
        return {
          ...result,
          tokens_used: input.candidates.reduce((sum, candidate) => sum + queryTokens + estimateTokensConservative(candidate.text), 0),
        }
      }
      throw new MemoryPipelineError({
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Local cross-encoder reranker is not active (preserving RRF ranking order)',
      })
    },

    async planStructuredRequest(input) {
      const { llm, route } = await requireRoute(input.role)
      const schema = describeRequestedTask(input)
      const maxTokens = input.max_output_tokens ?? defaultMaxOutputTokens
      const signal = AbortSignal.timeout(resolveTimeoutMs())
      const { prepared, maxTokens: effectiveMaxTokens } = await prepareMemoryCall(llm, route, maxTokens, signal)
        .catch((error: unknown) => { throw toMemoryError(error, signal) })
      const contextWindow = prepared?.context?.contextWindow
      const wire = prepared?.supportsJsonSchemaOutput === true ? compileOpenAiSchema(schema) : undefined
      const system = wire === undefined
        ? structuredTaskSystemPrompt(input.system, schema)
        : `${input.system}

Use null for optional output fields without a value.`
      const systemTokens = estimateTokensConservative(system)
      const userTokens = estimateTokensConservative(input.user)
      const schemaTokens = wire === undefined ? 0 : estimateTokensConservative(JSON.stringify(wire.schema.schema))
      const totalTokens = systemTokens + userTokens + schemaTokens + effectiveMaxTokens + ORSUS_CTX_FRAMING_OVERHEAD_TOKENS
      const serveLimitTokens = contextWindow ?? Math.max(totalTokens, effectiveMaxTokens + DEFAULT_PIPELINE_CONFIG.retain.window_max_tokens)
      const availableUserTokens = Math.max(
        0,
        serveLimitTokens - systemTokens - schemaTokens - effectiveMaxTokens - ORSUS_CTX_FRAMING_OVERHEAD_TOKENS,
      )
      return {
        system_tokens: systemTokens,
        user_tokens: userTokens,
        schema_tokens: schemaTokens,
        reserve_output_tokens: effectiveMaxTokens,
        framing_tokens: ORSUS_CTX_FRAMING_OVERHEAD_TOKENS,
        total_tokens: totalTokens,
        serve_limit_tokens: serveLimitTokens,
        available_user_tokens: availableUserTokens,
        within_budget: totalTokens <= serveLimitTokens && effectiveMaxTokens < serveLimitTokens,
      }
    },

    async generateJson(input) {
      const t0 = Date.now()
      const { llm, route } = await requireRoute(input.role)
      const schema = describeStructuredTask(input)
      const maxTokens = input.max_output_tokens ?? defaultMaxOutputTokens
      const effectiveTimeoutMs = resolveTimeoutMs()
      const deadline = AbortSignal.timeout(Math.min(effectiveTimeoutMs, input.deadline_ms ?? effectiveTimeoutMs))
      const signal = input.signal === undefined ? deadline : AbortSignal.any([deadline, input.signal])
      const invoke = (user: string) => invokeOrsusLlmOnce(llm, route, input.system, user, schema, maxTokens, signal)
      try {
        const first = await invoke(input.user)
        let final = first
        const validate = (response: Awaited<ReturnType<typeof invoke>>) => validateStructuredOutput(
          response.text, schema, {
            finishReason: response.finishReason,
            ...(response.wire === undefined ? {} : { wire: response.wire }),
          },
        )
        let validation = validate(first)
        let attempt = 1
        if (allowsStructuredSyntaxRepair(input) && first.wire === undefined
          && canRepairStructuredOutput(validation, first.finishReason)) {
          attempt += 1
          const repair = buildSyntaxSchemaRepairPrompt(validation.issues, first.text)
          final = await invoke(`${input.user}

${repair}`)
          validation = validate(final)
        }
        if (!validation.valid || validation.parsed === null) {
          const incomplete = final.finishReason !== 'stop' && final.finishReason !== 'length'
          throw new MemoryPipelineError({
            code: incomplete ? 'DEPENDENCY_UNAVAILABLE' : 'VALIDATION_FAILED',
            message: `Orsus rejected structured model output (${validation.issues.map(issue => issue.code).join(', ')}).`,
            details: { failed_layer: validation.failedLayer, finish_reason: final.finishReason, attempts: attempt, repeat_later: final.finishReason === 'incomplete' },
          })
        }
        return {
          data: validation.parsed,
          model_run: {
            run_id: `mrun_${randomUUID().replaceAll('-', '').slice(0, 18)}`,
            task_type: input.task_type,
            model_id: `${final.provider}/${final.model}`,
            model_revision: 'unknown',
            served_name: final.model,
            prompt_version: input.prompt_version,
            schema_version: input.schema_version,
            input_source_ids: input.input_source_ids,
            input_hash: sha256Hex(first.wire === undefined
              ? `${first.system}
${input.user}`
              : JSON.stringify([first.system, input.user, first.wire.version, first.wire.schema])),
            temperature: final.temperature,
            max_output_tokens: final.maxTokens,
            attempt,
            status: attempt === 2 ? 'repaired' : 'succeeded',
            validation_status: 'validated',
            usage: {
              input_tokens: first.inputTokens + (attempt === 2 ? final.inputTokens : 0),
              output_tokens: first.outputTokens + (attempt === 2 ? final.outputTokens : 0),
            },
            latency_ms: Math.max(0, Date.now() - t0),
            cache_hit: false,
            created_at: new Date().toISOString(),
          },
        }
      } catch (error) {
        throw toMemoryError(error, signal)
      }
    },

    countTokens(text: string): number {
      return estimateTokensConservative(text)
    },
    countTokensMeasurement: 'estimated:conservative-cjk',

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
      const [snapshot, probedEmbedding] = await Promise.all([
        inspectOrsusLlmConfig(ctx, getOverrides()),
        localRetrieval?.refresh !== undefined ? localRetrieval.refresh().catch(() => false) : Promise.resolve(undefined),
      ])
      const embedReady = probedEmbedding ?? localRetrieval?.isEmbeddingReady() ?? false
      const rerankReady = localRetrieval?.isRerankerReady() ?? false
      const mode = embedReady ? 'tier1_compact_local' : 'tier0_lexical_bm25'
      const llmLabel = snapshot.configured
        ? `${snapshot.defaultProvider ?? 'configured'}/${snapshot.defaultModel ?? 'auto'}`
        : 'offline_no_llm'
      return {
        ready: snapshot.configured,
        degraded: !snapshot.configured || !embedReady,
        detail: `orsus_ctx_llm=${llmLabel};retrieval=${mode};reranker=${rerankReady ? 'ready' : 'rrf_only'}`,
      }
    },
  }
}

/**
 * Bind the configured memory model adapter to the manager's actual running embedding and reranker.
 * @param manager - local compact retrieval manager.
 * @returns managed retrieval configured with the asset's paired encoding protocol and space.
 */
export function createLocalModelManagerRetrievalPort(manager: OrsusLocalModelManager): OrsusLocalRetrievalPort {
  return manager.createLocalRetrievalPort()
}
