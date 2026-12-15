/**
 * Core typed domain contracts for the Orsus Agent Memory System model runtime and gateway.
 *
 * Keeps probability, logit, similarity, NLI distribution, and discrete model
 * uncertainty strictly separated so downstream retrieval and knowledge layers
 * never conflate distinct numerical spaces.
 *
 * @module @moonweaveai/orsus-experimental-memory-models/types
 */

import { type Branded, brandString } from '@moonweaveai/orsus-brand'

/** Unique identifier for a single recorded model execution in the metered ledger. */
export type ModelRunId = Branded<'ModelRunId'>

/** Immutable identifier binding embedding model, revision, dimensions, pooling, and prompt templates. */
export type EmbeddingSpaceId = Branded<'EmbeddingSpaceId'>

/** Deterministic SHA-256 cache key per COMM-01 / MATH-085. */
export type ModelCacheKey = Branded<'ModelCacheKey'>

/** Explicit named model profile identifier. */
export type ModelProfileId = Branded<'ModelProfileId'>

/**
 * Brand a string as a {@link ModelRunId}.
 * @param value - non-empty run identifier string.
 * @returns branded ModelRunId.
 */
export function asModelRunId(value: string): ModelRunId {
  return brandString<ModelRunId>(value)
}

/**
 * Brand a string as an {@link EmbeddingSpaceId}.
 * @param value - non-empty canonical embedding space identifier.
 * @returns branded EmbeddingSpaceId.
 */
export function asEmbeddingSpaceId(value: string): EmbeddingSpaceId {
  return brandString<EmbeddingSpaceId>(value)
}

/**
 * Brand a string as a {@link ModelCacheKey}.
 * @param value - SHA-256 hex digest string.
 * @returns branded ModelCacheKey.
 */
export function asModelCacheKey(value: string): ModelCacheKey {
  return brandString<ModelCacheKey>(value)
}

/**
 * Brand a string as a {@link ModelProfileId}.
 * @param value - registered profile identifier string.
 * @returns branded ModelProfileId.
 */
export function asModelProfileId(value: string): ModelProfileId {
  return brandString<ModelProfileId>(value)
}

/** Logical model execution roles defined in Spec Section 9.1 and 9.11. */
export type ModelRole =
  | 'router_llm'
  | 'writer_llm'
  | 'resolver_llm'
  | 'answer_llm'
  | 'judge_llm'
  | 'embedding_text'
  | 'reranker_text'
  | 'nli_triage'
  | 'vl_embedding'
  | 'vl_reranker'
  | 'asr'
  | 'ocr'

/** Generative LLM roles eligible for escalation and structured JSON generation. */
export type GenerativeModelRole =
  | 'router_llm'
  | 'writer_llm'
  | 'resolver_llm'
  | 'answer_llm'
  | 'judge_llm'

/** Supported inference transport adapters. */
export type ModelBackendKind =
  | 'openai'
  | 'deepseek'
  | 'gemini'
  | 'vllm'
  | 'llamacpp'
  | 'local_worker'

/** Six canonical cross-platform OS x Arch targets required for runtime portability. */
export type PlatformArchTarget =
  | 'win32-x64'
  | 'win32-arm64'
  | 'darwin-x64'
  | 'darwin-arm64'
  | 'linux-x64'
  | 'linux-arm64'

/** Built-in named profile identifiers isolating active substitutions from verbatim spec baselines. */
export type NamedProfileId =
  | 'spec_qwen_local_reference'
  | 'api_deepseek_local_06b'
  | 'api_gpt_deepseek_local_06b'
  | 'api_gemini_balanced_local_light'
  | 'orsus_desktop_embedded_default'
  | 'comparison_bge_m3'
  | 'vllm_cluster'
  | 'llamacpp_cross_platform'

/** Explicit audit record when a >3B spec model is substituted in an active profile. */
export interface ModelReplacementRecord {
  readonly role: ModelRole
  readonly specModelId: string
  readonly specParamBillions: number
  readonly activeBackend: ModelBackendKind
  readonly activeModelId: string
  readonly reason: string
}

/** Concrete binding of one logical role inside a named {@link ModelProfile}. */
export interface RoleModelBinding {
  readonly role: ModelRole
  readonly backend: ModelBackendKind
  readonly modelId: string
  readonly modelRevision: string
  readonly baseUrl: string
  readonly contextLimitTokens: number
  /** Output reserve used when a direct gateway call omits its override. */
  readonly maxOutputTokens: number
  readonly temperature: number
  readonly thinkingMode: 'disabled' | 'enabled' | 'provider_default'
  readonly supportsStrictJsonSchema: boolean
  readonly inputCostPerMillionUsd: number
  readonly outputCostPerMillionUsd: number
  readonly estimatedLatencyMs: number
  readonly estimatedErrorRisk: number
}

/** Strict embedding space metadata per Spec Section 9.10. */
export interface EmbeddingSpaceBinding {
  readonly spaceId: EmbeddingSpaceId
  readonly modelId: string
  readonly modelRevision: string
  readonly tokenizerRevision: string
  readonly dimensions: number
  readonly pooling: 'last_valid_token' | 'cls_token'
  readonly normalize: boolean
  readonly queryTemplateVersion: string
  readonly documentTemplateVersion: string
  readonly maxInputTokens: number
  readonly outputDtype: 'float32'
}

/** Complete named runtime profile with explicit replacement records and space bindings. */
export interface ModelProfile {
  readonly profileId: ModelProfileId
  readonly name: NamedProfileId
  readonly description: string
  readonly isSpecVerbatimReference: boolean
  readonly roles: Readonly<Partial<Record<ModelRole, RoleModelBinding>>>
  readonly embeddingSpace: EmbeddingSpaceBinding
  readonly replacements: readonly ModelReplacementRecord[]
  readonly requirePinnedRevisions: boolean
}

/** Single chat completion message. */
export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: string
}

/** Restricted JSON Schema subset validated deterministically in Layer 2. */
export interface JsonSchemaNode {
  readonly type?: string | readonly string[]
  readonly enum?: readonly (string | number | boolean | null)[]
  readonly anyOf?: readonly JsonSchemaNode[]
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean
  readonly items?: JsonSchemaNode
  readonly minItems?: number
  readonly maxItems?: number
  readonly minLength?: number
  readonly maxLength?: number
  readonly minimum?: number
  readonly maximum?: number
}

/** Named JSON Schema definition attached to structured generation calls. */
export interface JsonSchemaDefinition {
  readonly name: string
  readonly version: string
  readonly schema: JsonSchemaNode
}

/** Request to execute a structured generative LLM call through the gateway. */
export interface StructuredGenerationRequest {
  /** Preserve a rejected authored response instead of requesting a full syntax rewrite. */
  readonly skipSyntaxSchemaRepair?: boolean
  readonly requestId?: string
  readonly tenantId: string
  readonly taskType: string
  readonly role: GenerativeModelRole
  readonly systemPrompt: string
  readonly userContent: string
  /** Optional prior entries. The gateway may omit entries to fit the request. */
  readonly priorContext?: readonly string[]
  readonly schema: JsonSchemaDefinition
  readonly promptVersion: string
  readonly policyVersion?: string
  readonly aclEpoch?: number
  readonly snapshotVersion?: number
  readonly temperature?: number
  /** Explicit reserve by default. In ceiling mode this is the largest allowed reserve. */
  readonly maxOutputTokens?: number
  /** Use the smaller configured role default only if the caller ceiling cannot fit. */
  readonly useRoleOutputFallback?: true
  /** Caller already embedded the JSON Schema text inside `systemPrompt`, preventing double-counting. */
  readonly systemPromptIncludesSchema?: boolean
  readonly deadlineMs?: number
  /** Optional caller cancellation for the structured generation. */
  readonly signal?: AbortSignal
  readonly bypassCache?: boolean
  readonly validationContext?: BusinessValidationContext
  readonly sourceIds?: readonly string[]
}

/** Raw HTTP chat completion response returned by a backend adapter. */
export interface RawChatCompletionResult {
  readonly backend: ModelBackendKind
  readonly requestedModel: string
  readonly resolvedModel: string
  readonly modelRevision: string
  readonly content: string
  readonly reasoningContent?: string | undefined
  readonly finishReason: string
  readonly promptTokens: number
  readonly completionTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly latencyMs: number
  readonly providerRequestId?: string | undefined
}

/** Source category used for anti-self-confirmation checks in Layer 4 validation. */
export type SourceKind =
  | 'direct_statement'
  | 'quote'
  | 'tool_result'
  | 'external_document'
  | 'agent_output'
  | 'agent_inference'

/** Metadata for a single supplied source message checked in Layer 4 evidence validation. */
export interface SuppliedSourceRecord {
  readonly messageId: string
  readonly sourceKind: SourceKind
  readonly contentLength?: number
}

/** Domain context required for Layer 3 (business) and Layer 4 (evidence) validation. */
export interface BusinessValidationContext {
  readonly expectedEpisodeId?: string
  readonly expectedSnapshotVersion?: number
  readonly expectedScope?: string
  readonly knownTargetIds?: ReadonlySet<string>
  readonly suppliedSources?: ReadonlyMap<string, SuppliedSourceRecord>
  readonly forbidAgentOnlySelfConfirmation?: boolean
}

/** Single structured validation failure produced by the 4-layer validator. */
export interface ValidationIssue {
  readonly layer: 'syntax' | 'schema' | 'business' | 'evidence'
  readonly path: string
  readonly code: string
  readonly message: string
}

/** Output of the 4-layer structured output validator. */
export interface FourLayerValidationResult {
  readonly valid: boolean
  readonly failedLayer: 'syntax' | 'schema' | 'business' | 'evidence' | null
  /** Schema-validated JSON on success, or null on failure. Consumers narrow to the fields they use. */
  readonly parsed: unknown
  readonly issues: readonly ValidationIssue[]
}

/** Spec 9.5.2 single atomic knowledge action proposal. */
export interface MemoryActionProposal {
  readonly op: 'new' | 'reinforce' | 'update' | 'invalidate' | 'noop' | 'defer'
  readonly target_id: string | null
  readonly statement: string
  readonly source_message_ids: readonly string[]
  readonly valid_from: string | null
  readonly valid_until: string | null
  readonly uncertainty: 'low' | 'medium' | 'high'
  readonly reason_code:
    | 'new_evidence'
    | 'confirmation'
    | 'state_change'
    | 'correction'
    | 'insufficient_evidence'
}

/** Spec 9.5.2 atomic knowledge action batch envelope. */
export interface MemoryActionsEnvelope {
  readonly episode_id: string
  readonly snapshot_version: number
  readonly actions: readonly MemoryActionProposal[]
}

/** Result returned by {@link ModelGateway.generateStructured}. */
export interface StructuredGenerationResult {
  readonly runId: ModelRunId
  readonly role: GenerativeModelRole
  readonly backend: ModelBackendKind
  readonly modelId: string
  readonly resolvedModel: string
  readonly modelRevision: string
  /** Schema-validated response JSON. Consumers narrow it before treating it as a domain value. */
  readonly data: unknown
  readonly rawContent: string
  readonly reasoningContent?: string | undefined
  readonly validation: FourLayerValidationResult
  readonly cacheHit: boolean
  readonly cacheKey: ModelCacheKey
  readonly repairAttempted: boolean
  readonly attempts: number
  readonly temperature: number
  readonly maxOutputTokens: number
  readonly inputHash: string
  readonly usage: {
    readonly promptTokens: number
    readonly completionTokens: number
    readonly reasoningTokens: number
    readonly totalTokens: number
  }
  readonly estimatedCostUsd: number
  readonly latencyMs: number
}

/** Request to compute embeddings via the local worker or compatible backend. */
export interface EmbedBatchRequest {
  readonly requestId?: string
  readonly tenantId: string
  readonly role: 'query' | 'document'
  readonly texts: readonly string[]
  readonly model?: string
  readonly instruction?: string
  readonly truncateDim?: number
  readonly maxInputTokens?: number
  readonly normalize?: boolean
  readonly returnSparse?: boolean
  readonly rejectOverlong?: boolean
  readonly expectedSpaceId?: EmbeddingSpaceId
  readonly bypassCache?: boolean
  readonly deadlineMs?: number | undefined
  readonly sourceIds?: readonly string[]
}

/** Verified embedding batch result with strict space binding and norm metadata. */
export interface EmbedBatchResult {
  readonly runId: ModelRunId
  readonly modelId: string
  readonly modelRevision: string
  readonly tokenizerRevision: string
  readonly chatTemplateHash: string
  readonly embeddingSpaceId: EmbeddingSpaceId
  readonly pooling: 'last_valid_token' | 'cls_token' | 'mean_token'
  readonly role: 'query' | 'document'
  readonly dimensions: number
  readonly rawDimensions: number
  readonly normalize: boolean
  readonly dtype: string
  readonly device: string
  readonly vectors: readonly (readonly number[])[]
  readonly rawNorms: readonly number[]
  readonly tokenCounts: readonly number[]
  readonly truncatedIndices: readonly number[]
  readonly sparseType: 'bge_m3_learned_lexical' | null
  readonly sparseWeights: readonly Readonly<Record<string, number>>[] | null
  readonly cacheHit: boolean
  readonly latencyMs: number
}

/** Single candidate passage submitted to cross-encoder reranking. */
export interface RerankCandidateInput {
  readonly id: string
  readonly text: string
}

/** Request to rerank candidate memories via true cross-encoder scoring. */
export interface RerankBatchRequest {
  readonly requestId?: string
  readonly tenantId: string
  readonly query: string
  readonly candidates: readonly RerankCandidateInput[]
  readonly model?: string
  readonly instruction?: string
  readonly maxPairTokens?: number
  readonly deadlineMs?: number | undefined
  readonly includeSigmoid?: boolean
  readonly degradeToInputOrderOnTimeout?: boolean
}

/** Single cross-encoder rerank score item (raw logit strictly distinct from sigmoid). */
export interface RerankItemResult {
  readonly id: string
  readonly rawScore: number
  readonly sigmoidScore: number | null
  readonly yesLogit: number | null
  readonly noLogit: number | null
  readonly truncated: boolean
  readonly pairTokens: number
}

/** Result returned by {@link ModelGateway.rerank}. */
export interface RerankBatchResult {
  readonly runId: ModelRunId
  readonly modelId: string
  readonly modelRevision: string
  readonly tokenizerRevision: string
  readonly templateHash: string
  readonly scoreType: 'raw_logit_difference' | 'cross_encoder_logit' | 'degraded_rrf_order'
  readonly items: readonly RerankItemResult[]
  readonly truncatedIds: readonly string[]
  readonly degraded: boolean
  readonly degradationReason?: string
  readonly dtype: string
  readonly device: string
  readonly latencyMs: number
}

/** Single premise-hypothesis pair for NLI triage. */
export interface NliPairInput {
  readonly id: string
  readonly premise: string
  readonly hypothesis: string
}

/** Request to classify premise-hypothesis entailment/contradiction/neutral via mDeBERTa. */
export interface NliBatchRequest {
  readonly requestId?: string
  readonly tenantId: string
  readonly pairs: readonly NliPairInput[]
  readonly model?: string
  readonly maxTokens?: number
  readonly deadlineMs?: number
}

/** Single NLI result mapped dynamically from model.config.id2label. */
export interface NliItemResult {
  readonly id: string
  readonly label: 'entailment' | 'contradiction' | 'neutral'
  readonly probabilities: Readonly<Record<'entailment' | 'contradiction' | 'neutral', number>>
  readonly logits: Readonly<Record<'entailment' | 'contradiction' | 'neutral', number>>
  readonly truncated: boolean
  readonly pairTokens: number
}

/** Result returned by {@link ModelGateway.nliTriage}. */
export interface NliBatchResult {
  readonly runId: ModelRunId
  readonly modelId: string
  readonly modelRevision: string
  readonly tokenizerRevision: string
  readonly id2labelRaw: Readonly<Record<string, string>>
  readonly items: readonly NliItemResult[]
  readonly truncatedIds: readonly string[]
  readonly dtype: string
  readonly device: string
  readonly latencyMs: number
}

/** Multimodal capability status reported honestly by the local worker. */
export interface MultimodalCapabilityStatus {
  readonly adapter: string
  readonly modelId: string
  readonly pinnedRevision: string | null
  readonly estimatedRamMb: number
  readonly dependenciesAvailable: boolean
  readonly missingPackages: readonly string[]
  readonly fitsMemoryBudget: boolean
  readonly loaded: boolean
  readonly status: 'ready_loaded' | 'ready_lazy' | 'missing_optional_deps' | 'over_memory_budget'
}

/** Content-free validation outcome for one structured completion. */
export interface StructuredAttemptRecord {
  readonly finishReason: 'stop' | 'length' | 'refusal' | 'content_filter' | 'tool_calls' | 'unknown'
  readonly failedLayer: FourLayerValidationResult['failedLayer']
  readonly issueCount: number
  readonly issues: readonly Pick<ValidationIssue, 'code' | 'path'>[]
}

/** Metered execution ledger entry (sanitized; never holds credentials or raw auth headers). */
export interface ModelRunRecord {
  readonly runId: ModelRunId
  readonly tenantId: string
  readonly taskType: string
  readonly role: ModelRole
  readonly profileId: ModelProfileId
  readonly backend: ModelBackendKind
  readonly modelId: string
  readonly resolvedModel: string
  readonly modelRevision: string
  readonly promptVersion: string
  readonly schemaVersion: string
  readonly inputHash: string
  readonly cacheKey: ModelCacheKey | null
  readonly cacheHit: boolean
  readonly attempt: number
  readonly structuredAttempts?: readonly StructuredAttemptRecord[]
  readonly schemaProjection?: string
  readonly status: 'succeeded' | 'failed' | 'degraded'
  readonly validationStatus: 'validated' | 'repaired' | 'rejected' | 'not_applicable'
  readonly promptTokens: number
  readonly completionTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly estimatedCostUsd: number
  readonly latencyMs: number
  readonly finishReason: string | null
  readonly degraded: boolean
  readonly errorCode: string | null
  readonly createdAt: string
}

/** Deterministic error classification for adapter and gateway failures. */
export type ModelErrorCode =
  | 'AUTH_ERROR'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'BUDGET_EXCEEDED'
  | 'VALIDATION_FAILED'
  | 'TRUNCATED_OUTPUT'
  | 'OUTPUT_INCOMPLETE'
  | 'EMBEDDING_INVARIANT_FAILED'
  | 'EMBEDDING_SPACE_MISMATCH'
  | 'CONFIGURATION_ERROR'
  | 'UNSUPPORTED_OPERATION'
  | 'MEMORY_BUDGET_EXCEEDED'

/** Typed error thrown across adapters, validators, and gateway operations. */
export class ModelGatewayError extends Error {
  /** Canonical gateway error classification code. */
  readonly code: ModelErrorCode
  /** Optional upstream HTTP response status code. */
  readonly status?: number | undefined
  /** Whether the failure represents a transient retryable transport error. */
  readonly retryable: boolean
  /** Optional sanitized structured error details. */
  readonly details?: Readonly<Record<string, unknown>> | undefined

  /**
   * Construct a structured gateway error without sensitive credential material.
   * @param code - canonical error classification code.
   * @param message - actionable human-readable failure description.
   * @param options - optional HTTP status, retryability, cause, and structured details.
   */
  constructor(
    code: ModelErrorCode,
    message: string,
    options?: {
      readonly status?: number | undefined
      readonly retryable?: boolean | undefined
      readonly cause?: unknown
      readonly details?: Readonly<Record<string, unknown>> | undefined
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'ModelGatewayError'
    this.code = code
    this.status = options?.status
    this.retryable = options?.retryable ?? false
    this.details = options?.details
  }
}

/** Single diagnostic check outcome emitted by the live doctor command. */
export interface DoctorCheckResult {
  readonly id: string
  readonly category:
    | 'platform'
    | 'local_worker'
    | 'embedding'
    | 'reranker'
    | 'nli'
    | 'deepseek_api'
    | 'openai_api'
    | 'gemini_api'
    | 'fault_injection'
  readonly status: 'pass' | 'fail' | 'skipped' | 'auth_expired' | 'not_configured'
  readonly requiredForActiveProfile: boolean
  readonly latencyMs: number
  readonly summary: string
  readonly details: Readonly<Record<string, unknown>>
}

/** Complete machine-readable diagnostic report emitted by `runDoctor`. */
export interface DoctorReport {
  readonly generatedAt: string
  readonly hostTarget: string
  readonly activeProfile: NamedProfileId
  readonly overallPassed: boolean
  readonly requiredChecksPassed: number
  readonly requiredChecksTotal: number
  readonly resolvedRevisions: Readonly<Record<string, string>>
  readonly workerMemorySnapshot: Readonly<Record<string, unknown>> | null
  readonly checks: readonly DoctorCheckResult[]
}
