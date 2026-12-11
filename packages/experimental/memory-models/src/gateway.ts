/**
 * Unified ModelGateway orchestrating named model profiles, HTTP & local adapters,
 * MATH-079 budget pre-checks, COMM-01 deletion-aware caching, 4-layer structured
 * output validation with bounded max-1 syntax/schema repair, deterministic
 * escalation routing, and metered ModelRun ledger tracking.
 *
 * @module @moonweaveai/orsus-experimental-memory-models/gateway
 */

import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import {
  type HttpTransportOptions,
  LocalWorkerAdapter,
  invokeChatCompletionAdapter,
  invokeGeminiEmbedContent,
  invokeLlamaCppEmbeddings,
  invokeLlamaCppRerank,
  invokeVllmEmbeddings,
  invokeVllmScore,
} from './adapters.ts'
import {
  type ManagedLocalRetrievalPort,
  type OrsusLocalModelManager,
} from './local-manager.ts'
import {
  DeletionAwareModelCache,
  ModelRunLedger,
  checkAndTrimTokenBudget,
  computeEmbeddingCacheKey,
  computeGenerationCacheKey,
  estimateRunCostUsd,
  sha256Hex,
} from './budget_and_cache.ts'
import {
  type RuntimeCredentials,
  assertMatchingEmbeddingSpace,
  loadRuntimeCredentials,
  resolveModelProfile,
} from './model_registry.ts'
import {
  type ChatMessage,
  type EmbedBatchRequest,
  type EmbedBatchResult,
  type GenerativeModelRole,
  ModelGatewayError,
  type ModelProfile,
  type ModelRunRecord,
  type NamedProfileId,
  type NliBatchRequest,
  type NliBatchResult,
  type RerankBatchRequest,
  type RerankBatchResult,
  type RoleModelBinding,
  type StructuredGenerationRequest,
  type StructuredGenerationResult,
  asModelRunId,
} from './types.ts'
import {
  buildSyntaxSchemaRepairPrompt,
  routeDeterministicEscalation,
  validateStructuredOutput,
} from './validator.ts'

/** Configuration options for constructing a {@link ModelGateway}. */
export interface ModelGatewayOptions {
  readonly profile?: NamedProfileId | ModelProfile
  readonly credentials?: RuntimeCredentials
  readonly transport?: HttpTransportOptions
  readonly cache?: DeletionAwareModelCache
  readonly ledger?: ModelRunLedger
  readonly enableCaching?: boolean
  readonly maxSyntaxSchemaRepairs?: 0 | 1
  /** Optional managed local `llama.cpp` runtime for Tier 1-Eco / Tier 1-Balanced embedding & reranking. */
  readonly localManager?: OrsusLocalModelManager | undefined
  /** Optional explicit override for the default fast reranker model ID (e.g. `BAAI/bge-reranker-v2-m3`). */
  readonly defaultRerankerModel?: string | undefined
}

/** Validated gateway runtime configuration resolved up front (Spec Ch.9 / 20.5). */
export interface ResolvedModelGatewayConfig {
  readonly enableCaching: boolean
  readonly maxSyntaxSchemaRepairs: 0 | 1
  readonly defaultRerankerModel: string | undefined
}

/**
 * Resolve {@link ModelGateway} boolean/numeric/model defaults up front.
 * @param options - optional gateway configuration overrides.
 * @returns validated {@link ResolvedModelGatewayConfig}.
 */
export function resolveModelGatewayConfig(options?: ModelGatewayOptions): ResolvedModelGatewayConfig {
  return {
    enableCaching: options?.enableCaching !== undefined ? options.enableCaching : true,
    maxSyntaxSchemaRepairs: options?.maxSyntaxSchemaRepairs !== undefined ? options.maxSyntaxSchemaRepairs : 1,
    defaultRerankerModel:
      options?.defaultRerankerModel !== undefined && options.defaultRerankerModel.trim().length > 0
        ? options.defaultRerankerModel.trim()
        : undefined,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(v => typeof v === 'number')
}

function isEmbedBatchResult(value: unknown): value is EmbedBatchResult {
  if (!isRecord(value)) return false
  if (
    typeof value.modelId !== 'string' ||
    typeof value.modelRevision !== 'string' ||
    typeof value.embeddingSpaceId !== 'string' ||
    typeof value.dimensions !== 'number' ||
    !Array.isArray(value.vectors)
  ) {
    return false
  }
  return value.vectors.every(isNumberArray)
}

interface CachedStructuredEnvelope {
  readonly rawContent: string
  readonly reasoningContent?: string | undefined
  readonly resolvedModel: string
  readonly modelRevision: string
  readonly repairAttempted: boolean
  readonly attempts: number
  readonly usage: {
    readonly promptTokens: number
    readonly completionTokens: number
    readonly reasoningTokens: number
    readonly totalTokens: number
  }
}

function isCachedStructuredEnvelope(value: unknown): value is CachedStructuredEnvelope {
  if (!isRecord(value) || !isRecord(value.usage)) return false
  return (
    typeof value.rawContent === 'string' &&
    typeof value.resolvedModel === 'string' &&
    typeof value.modelRevision === 'string' &&
    typeof value.repairAttempted === 'boolean' &&
    typeof value.attempts === 'number' &&
    typeof value.usage.promptTokens === 'number' &&
    typeof value.usage.completionTokens === 'number' &&
    typeof value.usage.reasoningTokens === 'number' &&
    typeof value.usage.totalTokens === 'number'
  )
}

/**
 * High-level runtime facade consumed by the 8-stage memory pipeline, REST API,
 * evaluation runners, and `doctor` diagnostics.
 */
export class ModelGateway {
  /** Active resolved model profile governing role bindings and space isolation. */
  readonly profile: ModelProfile
  /** Sanitized runtime credentials and service endpoint URLs. */
  readonly credentials: RuntimeCredentials
  /** Append-only metered execution ledger recording fresh calls and cache hits. */
  readonly ledger: ModelRunLedger
  /** Tenant-isolated deletion-aware response cache. */
  readonly cache: DeletionAwareModelCache
  /** Client adapter targeting the local <=3B Python model worker. */
  readonly localWorker: LocalWorkerAdapter
  /** Optional managed local `llama.cpp` runtime manager for consumer Tier 1 execution. */
  readonly localManager: OrsusLocalModelManager | undefined
  private readonly transport?: HttpTransportOptions | undefined
  private readonly enableCaching: boolean
  private readonly maxSyntaxSchemaRepairs: 0 | 1

  /**
   * Initialize a {@link ModelGateway} bound to an explicit named profile.
   * @param options - profile selection, runtime credentials, cache, ledger, local manager, and transport hooks.
   */
  constructor(options?: ModelGatewayOptions) {
    const resolvedConfig = resolveModelGatewayConfig(options)
    this.credentials = options?.credentials ?? loadRuntimeCredentials()
    const profileInput = options?.profile ?? 'api_deepseek_local_06b'
    this.profile =
      typeof profileInput === 'string'
        ? resolveModelProfile(profileInput, {
          localWorkerUrl: this.credentials.localWorkerUrl,
          deepseekBaseUrl: this.credentials.deepseekBaseUrl,
          openaiBaseUrl: this.credentials.openaiBaseUrl,
          geminiBaseUrl: this.credentials.geminiBaseUrl,
          vllmBaseUrl: this.credentials.vllmBaseUrl,
          llamacppBaseUrl: this.credentials.llamacppBaseUrl,
          defaultRerankerModel: resolvedConfig.defaultRerankerModel,
        })
        : resolvedConfig.defaultRerankerModel !== undefined && profileInput.roles.reranker_text !== undefined
          ? {
            ...profileInput,
            roles: {
              ...profileInput.roles,
              reranker_text: {
                ...profileInput.roles.reranker_text,
                modelId: resolvedConfig.defaultRerankerModel,
              },
            },
          }
          : profileInput
    this.transport = options?.transport
    this.cache = options?.cache ?? new DeletionAwareModelCache()
    this.ledger = options?.ledger ?? new ModelRunLedger()
    this.enableCaching = resolvedConfig.enableCaching
    this.maxSyntaxSchemaRepairs = resolvedConfig.maxSyntaxSchemaRepairs
    this.localManager = options?.localManager

    const workerUrl =
      this.profile.roles.embedding_text?.backend === 'local_worker'
        ? this.profile.roles.embedding_text.baseUrl
        : this.credentials.localWorkerUrl
    this.localWorker = new LocalWorkerAdapter(workerUrl, this.transport)
  }

  private resolveApiKey(binding: RoleModelBinding): string | undefined {
    switch (binding.backend) {
      case 'deepseek':
        return this.credentials.deepseekApiKey
      case 'openai':
        return this.credentials.openaiApiKey
      case 'gemini':
        return this.credentials.geminiApiKey
      case 'vllm':
        return this.credentials.vllmApiKey
      case 'llamacpp':
        return this.credentials.llamacppApiKey
      case 'local_worker':
        return undefined
    }
  }

  private requireRoleBinding(role: keyof ModelProfile['roles']): RoleModelBinding {
    const binding = this.profile.roles[role]
    if (!binding) {
      throw new ModelGatewayError(
        'CONFIGURATION_ERROR',
        `Profile '${this.profile.name}' does not define role '${role}'`,
      )
    }
    return binding
  }

  /**
   * Execute a structured JSON generative call with:
   * - MATH-079 pre-call token budget check
   * - COMM-01 SHA-256 cache lookup (tagged `cacheHit: true`, never disguised as fresh inference)
   * - 4-layer validation (Syntax -> Schema -> Business -> Evidence)
   * - Bounded max-1 syntax/schema repair ONLY on Layer 1/2 failures (never altering evidence)
   * - Full metered {@link ModelRunRecord} ledger entry
   *
   * @param request - structured generation request, JSON Schema, and optional Layer 3/4 context.
   * @returns validated {@link StructuredGenerationResult}.
   */
  async generateStructured<T = unknown>(
    request: StructuredGenerationRequest,
  ): Promise<StructuredGenerationResult<T>> {
    const binding = this.requireRoleBinding(request.role)
    if (binding.backend === 'local_worker') {
      throw new ModelGatewayError(
        'CONFIGURATION_ERROR',
        `Generative role '${request.role}' cannot be bound to local_worker`,
      )
    }
    const chatBackend = binding.backend

    const temperature = request.temperature ?? binding.temperature
    const maxOutputTokens = request.maxOutputTokens ?? binding.maxOutputTokens
    const policyVersion = request.policyVersion ?? 'policy.v1'
    const aclEpoch = request.aclEpoch ?? 0
    const snapshotVersion = request.snapshotVersion ?? 0
    const schemaJsonText = JSON.stringify(request.schema.schema)

    // Pre-call MATH-079 budget verification.
    await checkAndTrimTokenBudget({
      systemPrompt: request.systemPrompt,
      inputContent: request.userContent,
      priorItems: (request.priorContext ?? []).map((text, idx) => ({
        id: `prior-${idx}`,
        text,
      })),
      schemaJsonText,
      schemaInjectedIntoPrompt: binding.backend !== 'vllm',
      reserveOutputTokens: maxOutputTokens,
      serveContextLimitTokens: binding.contextLimitTokens,
    })

    const combinedUserContent =
      request.priorContext && request.priorContext.length > 0
        ? `${request.userContent}\n\n[PRIOR_CONTEXT]\n${request.priorContext.join('\n')}`
        : request.userContent

    const inputHash = sha256Hex({
      systemPrompt: request.systemPrompt,
      userContent: combinedUserContent,
      schema: request.schema,
    })

    const cacheKey = computeGenerationCacheKey({
      tenantId: request.tenantId,
      taskType: request.taskType,
      role: request.role,
      inputHash,
      modelId: binding.modelId,
      modelRevision: binding.modelRevision,
      promptVersion: request.promptVersion,
      schemaVersion: request.schema.version,
      policyVersion,
      aclEpoch,
      snapshotVersion,
      generationConfig: {
        temperature,
        maxOutputTokens,
        thinkingMode: binding.thinkingMode,
      },
    })

    const useCache = this.enableCaching && request.bypassCache !== true
    if (useCache) {
      const hit = this.cache.get(cacheKey, request.tenantId)
      if (hit && isCachedStructuredEnvelope(hit.value)) {
        const cached = hit.value
        const revalidated = validateStructuredOutput<T>(cached.rawContent, request.schema, {
          context: request.validationContext,
        })
        if (revalidated.valid && revalidated.parsed !== null) {
          const runId = asModelRunId(request.requestId ?? `run-${randomUUID()}`)
          this.ledger.record({
            runId,
            tenantId: request.tenantId,
            taskType: request.taskType,
            role: request.role,
            profileId: this.profile.profileId,
            backend: binding.backend,
            modelId: binding.modelId,
            resolvedModel: cached.resolvedModel,
            modelRevision: cached.modelRevision,
            promptVersion: request.promptVersion,
            schemaVersion: request.schema.version,
            inputHash,
            cacheKey,
            cacheHit: true,
            attempt: 0,
            status: 'succeeded',
            validationStatus: 'validated',
            promptTokens: 0,
            completionTokens: 0,
            reasoningTokens: 0,
            totalTokens: 0,
            estimatedCostUsd: 0,
            latencyMs: 0,
            finishReason: 'cache_hit',
            degraded: false,
            errorCode: null,
            createdAt: new Date().toISOString(),
          })
          return {
            runId,
            role: request.role,
            backend: binding.backend,
            modelId: binding.modelId,
            resolvedModel: cached.resolvedModel,
            modelRevision: cached.modelRevision,
            data: revalidated.parsed,
            rawContent: cached.rawContent,
            reasoningContent: cached.reasoningContent,
            validation: revalidated,
            cacheHit: true,
            cacheKey,
            repairAttempted: cached.repairAttempted,
            attempts: cached.attempts,
            usage: cached.usage,
            estimatedCostUsd: 0,
            latencyMs: 0,
          }
        }
      }
    }

    const baseMessages: ChatMessage[] = [
      { role: 'system', content: request.systemPrompt },
      { role: 'user', content: combinedUserContent },
    ]

    const apiKey = this.resolveApiKey(binding)
    const runId = asModelRunId(request.requestId ?? `run-${randomUUID()}`)
    const startEpoch = Date.now()
    let totalPromptTokens = 0
    let totalCompletionTokens = 0
    let totalReasoningTokens = 0
    let totalHttpAttempts = 0
    let repairAttempted = false

    const executeAttempt = async (messages: readonly ChatMessage[]) => {
      const invoked = await invokeChatCompletionAdapter({
        backend: chatBackend,
        baseUrl: binding.baseUrl,
        apiKey,
        model: binding.modelId,
        modelRevision: binding.modelRevision,
        messages,
        temperature,
        maxOutputTokens,
        thinkingMode: binding.thinkingMode,
        jsonSchema: binding.supportsStrictJsonSchema ? request.schema : undefined,
        preferJsonObjectFallback: !binding.supportsStrictJsonSchema,
        deadlineMs: request.deadlineMs,
        transport: this.transport,
      })
      totalHttpAttempts += invoked.attempts
      totalPromptTokens += invoked.result.promptTokens
      totalCompletionTokens += invoked.result.completionTokens
      totalReasoningTokens += invoked.result.reasoningTokens
      return invoked.result
    }

    let rawResult
    try {
      rawResult = await executeAttempt(baseMessages)
    } catch (err) {
      const code = err instanceof ModelGatewayError ? err.code : 'HTTP_ERROR'
      this.ledger.record({
        runId,
        tenantId: request.tenantId,
        taskType: request.taskType,
        role: request.role,
        profileId: this.profile.profileId,
        backend: binding.backend,
        modelId: binding.modelId,
        resolvedModel: binding.modelId,
        modelRevision: binding.modelRevision,
        promptVersion: request.promptVersion,
        schemaVersion: request.schema.version,
        inputHash,
        cacheKey,
        cacheHit: false,
        attempt: Math.max(1, totalHttpAttempts),
        status: 'failed',
        validationStatus: 'rejected',
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        reasoningTokens: totalReasoningTokens,
        totalTokens: totalPromptTokens + totalCompletionTokens,
        estimatedCostUsd: estimateRunCostUsd(
          totalPromptTokens,
          totalCompletionTokens,
          binding.inputCostPerMillionUsd,
          binding.outputCostPerMillionUsd,
        ),
        latencyMs: Date.now() - startEpoch,
        finishReason: null,
        degraded: false,
        errorCode: code,
        createdAt: new Date().toISOString(),
      })
      throw err
    }

    let validation = validateStructuredOutput<T>(rawResult.content, request.schema, {
      finishReason: rawResult.finishReason,
      context: request.validationContext,
    })

    // Bounded max-1 syntax/schema repair ONLY when syntax/schema fails AND output was NOT truncated.
    if (
      !validation.valid &&
      this.maxSyntaxSchemaRepairs === 1 &&
      rawResult.finishReason !== 'length' &&
      (validation.failedLayer === 'syntax' || validation.failedLayer === 'schema')
    ) {
      repairAttempted = true
      const repairPrompt = buildSyntaxSchemaRepairPrompt(validation.issues, rawResult.content)
      rawResult = await executeAttempt([
        ...baseMessages,
        { role: 'assistant', content: rawResult.content },
        { role: 'user', content: repairPrompt },
      ])
      validation = validateStructuredOutput<T>(rawResult.content, request.schema, {
        finishReason: rawResult.finishReason,
        context: request.validationContext,
      })
    }

    const totalTokens = totalPromptTokens + totalCompletionTokens
    const estimatedCostUsd = estimateRunCostUsd(
      totalPromptTokens,
      totalCompletionTokens,
      binding.inputCostPerMillionUsd,
      binding.outputCostPerMillionUsd,
    )
    const latencyMs = Date.now() - startEpoch

    if (!validation.valid || validation.parsed === null) {
      const errorCode =
        rawResult.finishReason === 'length' ? 'TRUNCATED_OUTPUT' : 'VALIDATION_FAILED'
      this.ledger.record({
        runId,
        tenantId: request.tenantId,
        taskType: request.taskType,
        role: request.role,
        profileId: this.profile.profileId,
        backend: binding.backend,
        modelId: binding.modelId,
        resolvedModel: rawResult.resolvedModel,
        modelRevision: rawResult.modelRevision,
        promptVersion: request.promptVersion,
        schemaVersion: request.schema.version,
        inputHash,
        cacheKey,
        cacheHit: false,
        attempt: totalHttpAttempts,
        status: 'failed',
        validationStatus: 'rejected',
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        reasoningTokens: totalReasoningTokens,
        totalTokens,
        estimatedCostUsd,
        latencyMs,
        finishReason: rawResult.finishReason,
        degraded: false,
        errorCode,
        createdAt: new Date().toISOString(),
      })

      throw new ModelGatewayError(
        errorCode,
        `Structured output rejected at layer '${validation.failedLayer}' (${validation.issues.map(i => i.code).join(', ')})`,
        {
          retryable: false,
          details: {
            failedLayer: validation.failedLayer,
            issues: validation.issues,
            repairAttempted,
            finishReason: rawResult.finishReason,
          },
        },
      )
    }

    const ledgerRecord: ModelRunRecord = {
      runId,
      tenantId: request.tenantId,
      taskType: request.taskType,
      role: request.role,
      profileId: this.profile.profileId,
      backend: binding.backend,
      modelId: binding.modelId,
      resolvedModel: rawResult.resolvedModel,
      modelRevision: rawResult.modelRevision,
      promptVersion: request.promptVersion,
      schemaVersion: request.schema.version,
      inputHash,
      cacheKey,
      cacheHit: false,
      attempt: totalHttpAttempts,
      status: 'succeeded',
      validationStatus: repairAttempted ? 'repaired' : 'validated',
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
      reasoningTokens: totalReasoningTokens,
      totalTokens,
      estimatedCostUsd,
      latencyMs,
      finishReason: rawResult.finishReason,
      degraded: false,
      errorCode: null,
      createdAt: new Date().toISOString(),
    }
    this.ledger.record(ledgerRecord)

    const result: StructuredGenerationResult<T> = {
      runId,
      role: request.role,
      backend: binding.backend,
      modelId: binding.modelId,
      resolvedModel: rawResult.resolvedModel,
      modelRevision: rawResult.modelRevision,
      data: validation.parsed,
      rawContent: rawResult.content,
      reasoningContent: rawResult.reasoningContent,
      validation,
      cacheHit: false,
      cacheKey,
      repairAttempted,
      attempts: totalHttpAttempts,
      usage: {
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        reasoningTokens: totalReasoningTokens,
        totalTokens,
      },
      estimatedCostUsd,
      latencyMs,
    }

    if (useCache) {
      this.cache.set(cacheKey, result, {
        tenantId: request.tenantId,
        sourceIds: request.sourceIds,
      })
    }

    return result
  }

  /**
   * Execute a structured generation call with deterministic escalation along
   * `router_llm -> writer_llm -> resolver_llm -> defer` on validation failures.
   *
   * @param request - initial structured generation request.
   * @returns either a validated result or a structured `deferred` outcome when the ladder exhausts.
   */
  async generateWithEscalation<T = unknown>(
    request: StructuredGenerationRequest,
  ): Promise<
    | { readonly outcome: 'succeeded'; readonly result: StructuredGenerationResult<T>; readonly escalatedFrom: readonly GenerativeModelRole[] }
    | { readonly outcome: 'deferred'; readonly reason: string; readonly triedRoles: readonly GenerativeModelRole[]; readonly lastError: ModelGatewayError }
  > {
    const triedRoles: GenerativeModelRole[] = []
    let activeRole: GenerativeModelRole = request.role

    while (true) {
      triedRoles.push(activeRole)
      try {
        const result = await this.generateStructured<T>({
          ...request,
          role: activeRole,
        })
        return {
          outcome: 'succeeded',
          result,
          escalatedFrom: triedRoles.slice(0, -1),
        }
      } catch (err) {
        if (!(err instanceof ModelGatewayError)) throw err
        if (err.code !== 'VALIDATION_FAILED' && err.code !== 'TRUNCATED_OUTPUT') {
          throw err
        }
        const failedLayer =
          err.details && typeof err.details.failedLayer === 'string'
            ? err.details.failedLayer
            : 'schema'
        const failureKind =
          failedLayer === 'evidence'
            ? 'evidence_conflict'
            : failedLayer === 'business'
              ? 'business_constraint_conflict'
              : 'schema_repair_exhausted'
        const decision = routeDeterministicEscalation({
          currentRole: activeRole,
          failureKind,
        })
        if (decision.action === 'defer' || decision.nextRole === null || !this.profile.roles[decision.nextRole]) {
          return {
            outcome: 'deferred',
            reason: decision.reason,
            triedRoles,
            lastError: err,
          }
        }
        activeRole = decision.nextRole
      }
    }
  }

  /**
   * Compute verified embeddings bound strictly to an immutable {@link EmbeddingSpaceId}.
   * Rejects empty strings, non-finite values, near-zero norms, and cross-space mixing.
   *
   * @param request - tenant, query/document role, texts, optional MRL truncateDim, and expected space.
   * @returns verified {@link EmbedBatchResult}.
   */
  async embed(request: EmbedBatchRequest): Promise<EmbedBatchResult> {
    const binding = this.requireRoleBinding('embedding_text')
    const modelId = request.model ?? binding.modelId
    const expectedSpaceId =
      request.expectedSpaceId ??
      (request.truncateDim === undefined && modelId === this.profile.embeddingSpace.modelId
        ? this.profile.embeddingSpace.spaceId
        : undefined)

    const inputHash = sha256Hex({
      role: request.role,
      texts: request.texts,
      instruction: request.instruction ?? null,
      truncateDim: request.truncateDim ?? null,
      returnSparse: request.returnSparse ?? false,
    })

    const cacheKey = computeEmbeddingCacheKey({
      tenantId: request.tenantId,
      modelId,
      modelRevision: binding.modelRevision,
      role: request.role,
      dimensions: request.truncateDim ?? this.profile.embeddingSpace.dimensions,
      normalize: request.normalize ?? true,
      pooling: this.profile.embeddingSpace.pooling,
      templateVersion:
        request.role === 'query'
          ? this.profile.embeddingSpace.queryTemplateVersion
          : this.profile.embeddingSpace.documentTemplateVersion,
      returnSparse: request.returnSparse ?? false,
      inputHash,
    })

    const runId = asModelRunId(request.requestId ?? `emb-${randomUUID()}`)
    const useCache = this.enableCaching && request.bypassCache !== true
    if (useCache) {
      const hit = this.cache.get(cacheKey, request.tenantId)
      if (hit && isEmbedBatchResult(hit.value)) {
        const cached = hit.value
        if (expectedSpaceId) {
          assertMatchingEmbeddingSpace(expectedSpaceId, cached.embeddingSpaceId)
        }
        this.ledger.record({
          runId,
          tenantId: request.tenantId,
          taskType: `embed_${request.role}`,
          role: 'embedding_text',
          profileId: this.profile.profileId,
          backend: binding.backend,
          modelId,
          resolvedModel: cached.modelId,
          modelRevision: cached.modelRevision,
          promptVersion: request.role,
          schemaVersion: 'embed.v1',
          inputHash,
          cacheKey,
          cacheHit: true,
          attempt: 0,
          status: 'succeeded',
          validationStatus: 'validated',
          promptTokens: 0,
          completionTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: 0,
          finishReason: 'cache_hit',
          degraded: false,
          errorCode: null,
          createdAt: new Date().toISOString(),
        })
        return { ...cached, runId, cacheHit: true, latencyMs: 0 }
      }
    }

    if (binding.backend === 'gemini') {
      const dim = request.truncateDim ?? this.profile.embeddingSpace.dimensions
      const gemRes = await invokeGeminiEmbedContent({
        baseUrl: binding.baseUrl,
        apiKey: this.resolveApiKey(binding),
        model: modelId,
        role: request.role,
        texts: request.texts,
        outputDimensionality: dim,
        transport: this.transport,
      })
      const spaceId = this.profile.embeddingSpace.spaceId
      if (expectedSpaceId) assertMatchingEmbeddingSpace(expectedSpaceId, spaceId)
      return {
        runId,
        modelId,
        modelRevision: binding.modelRevision,
        tokenizerRevision: binding.modelRevision,
        chatTemplateHash: 'gemini-embed',
        embeddingSpaceId: spaceId,
        pooling: this.profile.embeddingSpace.pooling,
        role: request.role,
        dimensions: gemRes.dimensions,
        rawDimensions: gemRes.dimensions,
        normalize: true,
        dtype: 'float32',
        device: 'gemini-api',
        vectors: gemRes.vectors,
        rawNorms: gemRes.vectors.map(() => 1.0),
        tokenCounts: request.texts.map(() => 0),
        truncatedIndices: [],
        sparseType: null,
        sparseWeights: null,
        cacheHit: false,
        latencyMs: gemRes.latencyMs,
      }
    }

    if (binding.backend === 'llamacpp') {
      const dim = request.truncateDim ?? this.profile.embeddingSpace.dimensions
      const spaceId = this.profile.embeddingSpace.spaceId
      if (expectedSpaceId) assertMatchingEmbeddingSpace(expectedSpaceId, spaceId)

      if (this.localManager !== undefined) {
        const managedRes = await this.localManager.embed({
          texts: request.texts,
          role: request.role,
          instruction: request.instruction,
          expectedDim: request.truncateDim,
          deadlineMs: request.deadlineMs,
        })
        return {
          runId,
          modelId: managedRes.modelId,
          modelRevision: managedRes.modelRevision,
          tokenizerRevision: managedRes.modelRevision,
          chatTemplateHash: 'llamacpp-managed',
          embeddingSpaceId: spaceId,
          pooling: this.profile.embeddingSpace.pooling,
          role: request.role,
          dimensions: managedRes.dimensions,
          rawDimensions: managedRes.dimensions,
          normalize: true,
          dtype: 'gguf',
          device: 'llamacpp-managed',
          vectors: managedRes.vectors,
          rawNorms: managedRes.rawNorms,
          tokenCounts: request.texts.map(() => 0),
          truncatedIndices: [],
          sparseType: null,
          sparseWeights: null,
          cacheHit: false,
          latencyMs: managedRes.latencyMs,
        }
      }

      const llamaRes = await invokeLlamaCppEmbeddings({
        baseUrl: binding.baseUrl,
        apiKey: this.resolveApiKey(binding),
        model: modelId,
        texts: request.texts,
        expectedDim: dim,
        normalize: request.normalize ?? true,
        deadlineMs: request.deadlineMs,
        transport: this.transport,
      })
      return {
        runId,
        modelId,
        modelRevision: binding.modelRevision,
        tokenizerRevision: binding.modelRevision,
        chatTemplateHash: 'llamacpp-server',
        embeddingSpaceId: spaceId,
        pooling: this.profile.embeddingSpace.pooling,
        role: request.role,
        dimensions: llamaRes.dimensions,
        rawDimensions: this.profile.embeddingSpace.dimensions,
        normalize: request.normalize ?? true,
        dtype: 'gguf',
        device: 'llamacpp',
        vectors: llamaRes.vectors,
        rawNorms: llamaRes.rawNorms,
        tokenCounts: request.texts.map(() => 0),
        truncatedIndices: [],
        sparseType: null,
        sparseWeights: null,
        cacheHit: false,
        latencyMs: llamaRes.latencyMs,
      }
    }

    if (binding.backend === 'vllm') {
      const dim = request.truncateDim ?? this.profile.embeddingSpace.dimensions
      const vllmRes = await invokeVllmEmbeddings({
        baseUrl: binding.baseUrl,
        apiKey: this.resolveApiKey(binding),
        model: modelId,
        texts: request.texts,
        expectedDim: dim,
        transport: this.transport,
      })
      const spaceId = this.profile.embeddingSpace.spaceId
      if (expectedSpaceId) assertMatchingEmbeddingSpace(expectedSpaceId, spaceId)
      const out: EmbedBatchResult = {
        runId,
        modelId,
        modelRevision: binding.modelRevision,
        tokenizerRevision: binding.modelRevision,
        chatTemplateHash: 'vllm-pooling',
        embeddingSpaceId: spaceId,
        pooling: this.profile.embeddingSpace.pooling,
        role: request.role,
        dimensions: dim,
        rawDimensions: this.profile.embeddingSpace.dimensions,
        normalize: request.normalize ?? true,
        dtype: 'float32',
        device: 'vllm',
        vectors: vllmRes.vectors,
        rawNorms: vllmRes.vectors.map(() => 1.0),
        tokenCounts: request.texts.map(() => 0),
        truncatedIndices: [],
        sparseType: null,
        sparseWeights: null,
        cacheHit: false,
        latencyMs: vllmRes.latencyMs,
      }
      return out
    }

    const res = await this.localWorker.embed({
      requestId: runId,
      model: modelId,
      role: request.role,
      texts: request.texts,
      instruction: request.instruction,
      truncateDim: request.truncateDim,
      maxInputTokens: request.maxInputTokens,
      normalize: request.normalize,
      returnSparse: request.returnSparse,
      rejectOverlong: request.rejectOverlong,
    })

    if (expectedSpaceId) {
      assertMatchingEmbeddingSpace(expectedSpaceId, res.embeddingSpaceId)
    }

    const totalInputTokens = res.tokenCounts.reduce((acc, n) => acc + n, 0)
    this.ledger.record({
      runId,
      tenantId: request.tenantId,
      taskType: `embed_${request.role}`,
      role: 'embedding_text',
      profileId: this.profile.profileId,
      backend: binding.backend,
      modelId: res.modelId,
      resolvedModel: res.modelId,
      modelRevision: res.modelRevision,
      promptVersion: request.role,
      schemaVersion: 'embed.v1',
      inputHash,
      cacheKey,
      cacheHit: false,
      attempt: 1,
      status: 'succeeded',
      validationStatus: 'validated',
      promptTokens: totalInputTokens,
      completionTokens: 0,
      reasoningTokens: 0,
      totalTokens: totalInputTokens,
      estimatedCostUsd: 0,
      latencyMs: res.latencyMs,
      finishReason: 'stop',
      degraded: false,
      errorCode: null,
      createdAt: new Date().toISOString(),
    })

    const result: EmbedBatchResult = {
      runId,
      modelId: res.modelId,
      modelRevision: res.modelRevision,
      tokenizerRevision: res.tokenizerRevision,
      chatTemplateHash: res.chatTemplateHash,
      embeddingSpaceId: res.embeddingSpaceId,
      pooling: res.pooling,
      role: request.role,
      dimensions: res.dimensions,
      rawDimensions: res.rawDimensions,
      normalize: res.normalize,
      dtype: res.dtype,
      device: res.device,
      vectors: res.vectors,
      rawNorms: res.rawNorms,
      tokenCounts: res.tokenCounts,
      truncatedIndices: res.truncatedIndices,
      sparseType: res.sparseType,
      sparseWeights: res.sparseWeights,
      cacheHit: false,
      latencyMs: res.latencyMs,
    }

    if (useCache) {
      this.cache.set(cacheKey, result, {
        tenantId: request.tenantId,
        sourceIds: request.sourceIds,
      })
    }

    return result
  }

  /**
   * Cross-encoder rerank candidate passages.
   * When `degradeToInputOrderOnTimeout` is true and the reranker times out, preserves the
   * input RRF order with `degraded: true` and `scoreType: 'degraded_rrf_order'` (NEVER
   * injecting zero relevance scores or dropping candidates per Spec Section 9.9.3).
   *
   * @param request - query, candidate passages, budget, and optional degradation policy.
   * @returns {@link RerankBatchResult}.
   */
  async rerank(request: RerankBatchRequest): Promise<RerankBatchResult> {
    const binding = this.requireRoleBinding('reranker_text')
    const modelId = request.model ?? binding.modelId
    const runId = asModelRunId(request.requestId ?? `rr-${randomUUID()}`)
    const inputHash = sha256Hex({
      query: request.query,
      candidateIds: request.candidates.map(c => c.id),
      modelId,
    })

    try {
      if (binding.backend === 'llamacpp') {
        if (this.localManager !== undefined) {
          const managedRes = await this.localManager.rerank({
            query: request.query,
            candidates: request.candidates,
            deadlineMs: request.deadlineMs,
          })
          return {
            runId,
            modelId: managedRes.modelId,
            modelRevision: managedRes.modelRevision,
            tokenizerRevision: managedRes.modelRevision,
            templateHash: 'llamacpp-managed-rerank',
            scoreType: 'cross_encoder_logit',
            items: managedRes.items,
            truncatedIds: [],
            degraded: false,
            dtype: 'gguf',
            device: 'llamacpp-managed',
            latencyMs: managedRes.latencyMs,
          }
        }
        const llamaRes = await invokeLlamaCppRerank({
          baseUrl: binding.baseUrl,
          apiKey: this.resolveApiKey(binding),
          model: modelId,
          query: request.query,
          candidates: request.candidates,
          deadlineMs: request.deadlineMs,
          transport: this.transport,
        })
        return {
          runId,
          modelId,
          modelRevision: binding.modelRevision,
          tokenizerRevision: binding.modelRevision,
          templateHash: 'llamacpp-rerank',
          scoreType: 'cross_encoder_logit',
          items: llamaRes.items,
          truncatedIds: [],
          degraded: false,
          dtype: 'gguf',
          device: 'llamacpp',
          latencyMs: llamaRes.latencyMs,
        }
      }

      if (binding.backend === 'vllm') {
        const vllmRes = await invokeVllmScore({
          baseUrl: binding.baseUrl,
          apiKey: this.resolveApiKey(binding),
          model: modelId,
          query: request.query,
          candidates: request.candidates,
          deadlineMs: request.deadlineMs,
          transport: this.transport,
        })
        return {
          runId,
          modelId,
          modelRevision: binding.modelRevision,
          tokenizerRevision: binding.modelRevision,
          templateHash: 'vllm-score',
          scoreType: 'raw_logit_difference',
          items: vllmRes.items,
          truncatedIds: [],
          degraded: false,
          dtype: 'float32',
          device: 'vllm',
          latencyMs: vllmRes.latencyMs,
        }
      }

      const res = await this.localWorker.rerank({
        requestId: runId,
        model: modelId,
        query: request.query,
        candidates: request.candidates,
        instruction: request.instruction,
        maxPairTokens: request.maxPairTokens,
        deadlineMs: request.deadlineMs,
        includeSigmoid: request.includeSigmoid,
      })

      this.ledger.record({
        runId,
        tenantId: request.tenantId,
        taskType: 'rerank_text',
        role: 'reranker_text',
        profileId: this.profile.profileId,
        backend: binding.backend,
        modelId: res.modelId,
        resolvedModel: res.modelId,
        modelRevision: res.modelRevision,
        promptVersion: 'rerank.v1',
        schemaVersion: 'rerank.v1',
        inputHash,
        cacheKey: null,
        cacheHit: false,
        attempt: 1,
        status: 'succeeded',
        validationStatus: 'validated',
        promptTokens: res.items.reduce((acc, item) => acc + item.pairTokens, 0),
        completionTokens: 0,
        reasoningTokens: 0,
        totalTokens: res.items.reduce((acc, item) => acc + item.pairTokens, 0),
        estimatedCostUsd: 0,
        latencyMs: res.latencyMs,
        finishReason: 'stop',
        degraded: false,
        errorCode: null,
        createdAt: new Date().toISOString(),
      })

      return {
        runId,
        modelId: res.modelId,
        modelRevision: res.modelRevision,
        tokenizerRevision: res.tokenizerRevision,
        templateHash: res.templateHash,
        scoreType: res.scoreType,
        items: res.items,
        truncatedIds: res.truncatedIds,
        degraded: false,
        dtype: res.dtype,
        device: res.device,
        latencyMs: res.latencyMs,
      }
    } catch (err) {
      if (
        request.degradeToInputOrderOnTimeout === true &&
        err instanceof ModelGatewayError &&
        (err.code === 'TIMEOUT' || err.code === 'NETWORK_ERROR' || err.code === 'HTTP_ERROR')
      ) {
        this.ledger.record({
          runId,
          tenantId: request.tenantId,
          taskType: 'rerank_text',
          role: 'reranker_text',
          profileId: this.profile.profileId,
          backend: binding.backend,
          modelId,
          resolvedModel: modelId,
          modelRevision: binding.modelRevision,
          promptVersion: 'rerank.v1',
          schemaVersion: 'rerank.v1',
          inputHash,
          cacheKey: null,
          cacheHit: false,
          attempt: 1,
          status: 'degraded',
          validationStatus: 'not_applicable',
          promptTokens: 0,
          completionTokens: 0,
          reasoningTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          latencyMs: request.deadlineMs ?? 0,
          finishReason: 'degraded_timeout',
          degraded: true,
          errorCode: err.code,
          createdAt: new Date().toISOString(),
        })
        // Preserve exact upstream RRF order without fabricating relevance scores.
        return {
          runId,
          modelId,
          modelRevision: binding.modelRevision,
          tokenizerRevision: binding.modelRevision,
          templateHash: 'degraded-passthrough',
          scoreType: 'degraded_rrf_order',
          items: request.candidates.map((cand, idx) => ({
            id: cand.id,
            rawScore: Number.NaN,
            sigmoidScore: null,
            yesLogit: null,
            noLogit: null,
            truncated: false,
            pairTokens: idx,
          })),
          truncatedIds: [],
          degraded: true,
          degradationReason: err.message,
          dtype: 'none',
          device: 'degraded',
          latencyMs: 0,
        }
      }
      throw err
    }
  }

  /**
   * Run multilingual NLI triage (`entailment` / `contradiction` / `neutral`) via
   * `MoritzLaurer/mDeBERTa-v3-base-mnli-xnli` reading `model.config.id2label` dynamically.
   *
   * @param request - premise/hypothesis pairs and token limit.
   * @returns {@link NliBatchResult}.
   */
  async nliTriage(request: NliBatchRequest): Promise<NliBatchResult> {
    const binding = this.requireRoleBinding('nli_triage')
    const modelId = request.model ?? binding.modelId
    const runId = asModelRunId(request.requestId ?? `nli-${randomUUID()}`)
    const res = await this.localWorker.nli({
      requestId: runId,
      model: modelId,
      pairs: request.pairs,
      maxTokens: request.maxTokens,
      deadlineMs: request.deadlineMs,
    })

    const totalTokens = res.items.reduce((acc, item) => acc + item.pairTokens, 0)
    this.ledger.record({
      runId,
      tenantId: request.tenantId,
      taskType: 'nli_triage',
      role: 'nli_triage',
      profileId: this.profile.profileId,
      backend: binding.backend,
      modelId: res.modelId,
      resolvedModel: res.modelId,
      modelRevision: res.modelRevision,
      promptVersion: 'nli.v1',
      schemaVersion: 'nli.v1',
      inputHash: sha256Hex(request.pairs),
      cacheKey: null,
      cacheHit: false,
      attempt: 1,
      status: 'succeeded',
      validationStatus: 'validated',
      promptTokens: totalTokens,
      completionTokens: 0,
      reasoningTokens: 0,
      totalTokens,
      estimatedCostUsd: 0,
      latencyMs: res.latencyMs,
      finishReason: 'stop',
      degraded: false,
      errorCode: null,
      createdAt: new Date().toISOString(),
    })

    return {
      runId,
      modelId: res.modelId,
      modelRevision: res.modelRevision,
      tokenizerRevision: res.tokenizerRevision,
      id2labelRaw: res.id2labelRaw,
      items: res.items,
      truncatedIds: res.truncatedIds,
      dtype: res.dtype,
      device: res.device,
      latencyMs: res.latencyMs,
    }
  }

  /**
   * Expose this gateway's embedding and fast cross-encoder reranking bindings as a structural
   * {@link ManagedLocalRetrievalPort} consumable directly by `memory-pipeline`.
   *
   * @param tenantId - owning tenant ID used for metering and deletion-aware cache isolation.
   * @returns {@link ManagedLocalRetrievalPort}.
   */
  createRetrievalPort(tenantId: string): ManagedLocalRetrievalPort {
    return {
      isEmbeddingReady: () => this.profile.roles.embedding_text !== undefined,
      isRerankerReady: () => this.profile.roles.reranker_text !== undefined,
      refresh: async () => {
        if (this.localManager !== undefined) {
          const doc = await this.localManager.runLocalDoctor()
          return doc.embedderHealthy
        }
        return this.profile.roles.embedding_text !== undefined
      },
      embed: async (input) => {
        const res = await this.embed({
          tenantId,
          role: input.role,
          texts: input.texts,
          deadlineMs: input.deadline_ms,
        })
        return {
          vectors: res.vectors,
          embedding_space_id: String(res.embeddingSpaceId),
          model_id: res.modelId,
          model_revision: res.modelRevision,
          tokens_used: res.tokenCounts.reduce((acc, n) => acc + n, 0),
          latency_ms: res.latencyMs,
          cache_hit: res.cacheHit,
        }
      },
      rerank: async (input) => {
        const res = await this.rerank({
          tenantId,
          query: input.query,
          candidates: input.candidates,
          deadlineMs: input.deadline_ms,
        })
        return {
          scores: res.items.map(item => ({
            id: item.id,
            raw_logit: item.rawScore,
            normalized_score: item.sigmoidScore ?? 1 / (1 + Math.exp(-item.rawScore)),
          })),
          score_type: 'raw_logit_difference',
          model_id: res.modelId,
          model_revision: res.modelRevision,
          tokens_used: res.items.reduce((acc, item) => acc + item.pairTokens, 0),
          latency_ms: res.latencyMs,
          cache_hit: false,
        }
      },
    }
  }

  /**
   * Purge cached model responses referencing deleted memory IDs for deletion closure.
   * @param tenantId - owning tenant ID.
   * @param deletedSourceIds - deleted observation, episode, or fact IDs.
   * @returns number of purged cache entries.
   */
  purgeDeletedSources(tenantId: string, deletedSourceIds: readonly string[]): number {
    return this.cache.purgeBySourceIds(tenantId, deletedSourceIds)
  }
}
