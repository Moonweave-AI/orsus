/**
 * Portable real HTTP adapters for OpenAI, DeepSeek, vLLM, llama.cpp, and the
 * local <=3B Python model worker, with bounded jittered exponential backoff and
 * strict client-side numerical invariant checks.
 *
 * Uses standard Fetch API + AbortSignal so it runs identically across all 6
 * OS x Arch targets (win32/darwin/linux x x64/arm64) without native addons.
 *
 * @module @moonweaveai/orsus-experimental-memory-models/adapters
 */

import { setTimeout as sleep } from 'node:timers/promises'
import {
  type BackoffConfig,
  DEFAULT_BACKOFF_CONFIG,
  computeBackoffDelayMs,
  estimateTokensConservative,
  isRetryableHttpStatus,
} from './budget_and_cache.ts'
import {
  type ChatMessage,
  type EmbedBatchResult,
  type GenerativeModelRole,
  type JsonSchemaDefinition,
  type JsonSchemaNode,
  type ModelBackendKind,
  ModelGatewayError,
  type MultimodalCapabilityStatus,
  type NliItemResult,
  type NliPairInput,
  type RawChatCompletionResult,
  type RerankCandidateInput,
  type RerankItemResult,
  asEmbeddingSpaceId,
} from './types.ts'

/** Injectable fetch signature for unit fault-injection tests (defaults to global fetch). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** Common transport retry and timeout options shared across HTTP adapters. */
export interface HttpTransportOptions {
  readonly fetchImpl?: FetchLike
  readonly backoff?: BackoffConfig
  readonly defaultTimeoutMs?: number
  readonly sleepImpl?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly randomUnitImpl?: () => number
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return sleep(ms, undefined, { signal })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStr(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function readStrArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

function readErrorMessageFromBody(rawText: string): { readonly message: string; readonly code?: string | undefined } {
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (isRecord(parsed)) {
      if (isRecord(parsed.error)) {
        const msg = typeof parsed.error.message === 'string' ? parsed.error.message : rawText
        const code = typeof parsed.error.code === 'string' ? parsed.error.code : undefined
        return { message: msg, code }
      }
      if (typeof parsed.detail === 'string') {
        return { message: parsed.detail }
      }
    }
  } catch (_parseErr) {
    // Fall back to truncated raw error text below.
  }
  return { message: rawText.slice(0, 400) }
}

/** Numeric size estimates recorded only when a structured generation has a transport failure. */
interface GenerationDiagnostics {
  readonly role?: GenerativeModelRole | undefined
  readonly estimatedInputTokens: number
}

/**
 * Execute an HTTP JSON request with a total deadline covering headers, body, and backoff.
 * Generation can repeat after an explicit rate-limit rejection. An interrupted generation may
 * have reached the provider and is terminal. Repeatable retrieval and health calls retain
 * transient retries within the same deadline.
 *
 * @param params - URL, method, headers, JSON body, optional parent signal, deadline, and transport hooks.
 * @returns Parsed JSON response plus latency and attempt count.
 */
export async function fetchJsonWithRetry(params: {
  readonly url: string
  readonly method: 'GET' | 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body?: unknown
  readonly deadlineMs?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly generation?: GenerationDiagnostics | undefined
  readonly transport?: HttpTransportOptions | undefined
}): Promise<{ readonly status: number; readonly json: unknown; readonly latencyMs: number; readonly attempts: number }> {
  const fetchFn = params.transport?.fetchImpl ?? globalThis.fetch
  const backoff = params.transport?.backoff ?? DEFAULT_BACKOFF_CONFIG
  const sleepFn = params.transport?.sleepImpl ?? defaultSleep
  const randFn = params.transport?.randomUnitImpl ?? Math.random
  const totalDeadlineMs = params.deadlineMs ?? params.transport?.defaultTimeoutMs ?? 45_000

  const startMs = Date.now()
  const deadlineEpochMs = startMs + totalDeadlineMs
  const maxAttempts = Math.max(1, backoff.maxRetries + 1)
  const body = params.body === undefined ? undefined : JSON.stringify(params.body)
  const payloadBytes = body === undefined ? 0 : Buffer.byteLength(body)
  const deadline = new AbortController()
  const deadlineReason = new DOMException('Model request deadline exceeded', 'TimeoutError')
  const signal = params.signal === undefined ? deadline.signal : AbortSignal.any([params.signal, deadline.signal])
  const remainingMs = () => deadlineEpochMs - Date.now()
  const checkAbort = () => {
    if (remainingMs() <= 0 && !signal.aborted) deadline.abort(deadlineReason)
    signal.throwIfAborted()
  }
  const timer = setTimeout(() => {
    deadline.abort(deadlineReason)
  }, Math.max(0, remainingMs()))
  let attempt = 0
  let pendingSettlement = false

  const transportDetails = () => ({
    attempt,
    settlement: pendingSettlement ? 'unknown' : 'not_dispatched',
    deadlineMs: totalDeadlineMs,
    elapsedMs: Date.now() - startMs,
    payloadBytes,
    ...(params.generation?.role === undefined ? {} : { role: params.generation.role }),
    ...(params.generation === undefined ? {} : { estimatedInputTokens: params.generation.estimatedInputTokens }),
  })
  try {
    while (attempt < maxAttempts) {
      checkAbort()
      attempt += 1

      let failure: ModelGatewayError
      try {
        pendingSettlement = true
        const response = await fetchFn(params.url, {
          method: params.method,
          headers: params.headers,
          ...(body === undefined ? {} : { body }),
          signal,
        })
        const rawText = await response.text()
        checkAbort()
        if (response.ok) {
          let json: unknown
          try {
            json = JSON.parse(rawText)
          } catch (cause) {
            throw new ModelGatewayError('HTTP_ERROR', 'Model endpoint returned a non-JSON success response', {
              status: response.status,
              cause,
            })
          }
          return { status: response.status, json, latencyMs: Date.now() - startMs, attempts: attempt }
        }
        const parsedErr = readErrorMessageFromBody(rawText)
        const { status } = response
        pendingSettlement = status === 408 || status >= 500
        const retryable = isRetryableHttpStatus(status) && (params.generation === undefined || status === 429)
        const code =
          status === 401 || status === 403 ? 'AUTH_ERROR'
            : status === 422 ? 'VALIDATION_FAILED'
              : status === 501 ? 'UNSUPPORTED_OPERATION'
                : status === 429 ? 'RATE_LIMITED'
                  : 'HTTP_ERROR'
        failure = new ModelGatewayError(
          code,
          pendingSettlement && params.generation !== undefined
            ? `The model provider returned HTTP ${status} before confirming the generation outcome`
            : `HTTP ${status} at ${params.url}: ${parsedErr.message}`,
          {
            status,
            retryable,
            details: pendingSettlement && params.generation !== undefined
              ? { ...transportDetails(), transportCause: 'provider_http' }
              : {
                providerErrorCode: parsedErr.code ?? null,
                attempt,
                ...(params.generation === undefined ? {} : { settlement: 'model_rejected' }),
              },
          },
        )
      } catch (cause) {
        checkAbort()
        if (cause instanceof ModelGatewayError) throw cause
        failure = new ModelGatewayError('NETWORK_ERROR', 'The model connection ended without a complete response', {
          retryable: params.generation === undefined,
          cause,
          details: { ...transportDetails(), transportCause: 'network' },
        })
      }

      if (!failure.retryable || attempt >= maxAttempts) throw failure
      const delayMs = computeBackoffDelayMs(attempt - 1, backoff, randFn())
      checkAbort()
      await sleepFn(Math.min(delayMs, remainingMs()), signal)
    }
    throw new ModelGatewayError('NETWORK_ERROR', 'The model connection exhausted its allowed attempts')
  } catch (cause) {
    if (!signal.aborted) throw cause
    const isDeadline = signal.reason === deadlineReason
    throw new ModelGatewayError(
      isDeadline ? 'TIMEOUT' : 'CANCELLED',
      isDeadline ? 'The model request reached its local deadline' : 'The caller cancelled the model request',
      {
        details: { ...transportDetails(), transportCause: isDeadline ? 'local_deadline' : 'parent_cancelled' },
      },
    )
  } finally {
    clearTimeout(timer)
  }
}

/** Input parameters for executing a chat completion on a generative backend. */
export interface ChatCompletionInvokeParams {
  readonly backend: Extract<ModelBackendKind, 'openai' | 'deepseek' | 'gemini' | 'vllm' | 'llamacpp'>
  readonly baseUrl: string
  readonly apiKey?: string | undefined
  readonly model: string
  readonly modelRevision: string
  readonly messages: readonly ChatMessage[]
  readonly temperature: number
  readonly maxOutputTokens: number
  readonly thinkingMode: 'disabled' | 'enabled' | 'provider_default'
  readonly thinkingBudget?: number | undefined
  readonly jsonSchema?: JsonSchemaDefinition | undefined
  readonly preferJsonObjectFallback?: boolean | undefined
  readonly deadlineMs?: number | undefined
  /** Optional cancellation for the entire generation request. */
  readonly signal?: AbortSignal | undefined
  /** Gateway role attached to redacted transport failure diagnostics. */
  readonly role?: GenerativeModelRole | undefined
  readonly transport?: HttpTransportOptions | undefined
}

/**
 * Convert a JSON Schema subset node into Google Gemini API's OpenAPI-subset `responseSchema`.
 * Translates union nullability (`["string", "null"]` -> `{ type: "STRING", nullable: true }`)
 * and projects `anyOf` recursively. Layer 2 enforces `additionalProperties`.
 *
 * @param node - canonical JSON Schema node.
 * @returns Gemini-compatible `responseSchema` object.
 */
export function convertJsonSchemaToGeminiSchema(node: JsonSchemaNode): Record<string, unknown> {
  const out: Record<string, unknown> = {}

  if (node.type !== undefined) {
    const rawTypes: readonly string[] = typeof node.type === 'string' ? [node.type] : node.type
    const nullable = rawTypes.includes('null')
    const primary = rawTypes.find(t => t !== 'null') ?? 'string'
    out.type = primary.toUpperCase()
    if (nullable) out.nullable = true
  }

  if (node.enum !== undefined) {
    const nonNull = node.enum.filter((val): val is string | number | boolean => val !== null)
    if (nonNull.length !== node.enum.length) out.nullable = true
    if (out.type === undefined) out.type = 'STRING'
    out.enum = nonNull.map(String)
  }

  if (node.properties !== undefined) {
    const props: Record<string, unknown> = {}
    for (const [k, child] of Object.entries(node.properties)) {
      props[k] = convertJsonSchemaToGeminiSchema(child)
    }
    out.properties = props
  }

  if (node.required !== undefined && node.required.length > 0) {
    out.required = [...node.required]
  }

  if (node.items !== undefined) {
    out.items = convertJsonSchemaToGeminiSchema(node.items)
  }

  if (node.anyOf !== undefined) {
    out.anyOf = node.anyOf.map(convertJsonSchemaToGeminiSchema)
  }

  // Intentionally omit minItems/maxItems/minimum/maximum from Gemini's grammar-compiled
  // responseSchema to avoid FSM state-explosion HTTP 400 errors on nested schemas;
  // Layer 2 validateStructuredOutput enforces all numeric and length bounds deterministically.
  return out
}

function generationDiagnostics(params: Pick<ChatCompletionInvokeParams, 'role' | 'messages'>): GenerationDiagnostics {
  return {
    role: params.role,
    estimatedInputTokens: params.messages.reduce((sum, message) => sum + estimateTokensConservative(message.content), 0),
  }
}

function mapGeminiFinishReason(rawReason: string): string {
  switch (rawReason) {
    case 'STOP':
      return 'stop'
    case 'MAX_TOKENS':
      return 'length'
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
      return 'content_filter'
    default:
      return rawReason.toLowerCase()
  }
}

/**
 * Invoke Google Gemini `v1beta/models/{model}:generateContent` with native
 * `responseMimeType: "application/json"`, `responseSchema`, `thinkingConfig` control,
 * `x-goog-api-key` header (never in URL query string), and exact `usageMetadata` metering.
 *
 * @param params - Gemini invocation parameters.
 * @returns parsed {@link RawChatCompletionResult} and HTTP attempt count.
 */
export async function invokeGeminiGenerateContent(
  params: Omit<ChatCompletionInvokeParams, 'backend'>,
): Promise<{ readonly result: RawChatCompletionResult; readonly attempts: number }> {
  if (!params.apiKey) {
    throw new ModelGatewayError(
      'AUTH_ERROR',
      `Missing API key for backend 'gemini' (${params.model})`,
      { retryable: false },
    )
  }

  const systemParts: { readonly text: string }[] = []
  const contents: { readonly role: 'user' | 'model'; readonly parts: readonly { readonly text: string }[] }[] = []

  for (const msg of params.messages) {
    if (msg.role === 'system') {
      systemParts.push({ text: msg.content })
    } else {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      })
    }
  }

  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: params.maxOutputTokens,
  }
  if (params.thinkingMode !== 'enabled') {
    generationConfig.temperature = params.temperature
  }

  // Only send thinkingConfig on thinking-capable Gemini models (flash-lite rejects thinkingBudget=0 with HTTP 400).
  const isFlashLite = params.model.includes('flash-lite')
  if (params.thinkingBudget !== undefined) {
    generationConfig.thinkingConfig = { thinkingBudget: params.thinkingBudget }
  } else if (params.thinkingMode === 'disabled' && !isFlashLite) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 }
  } else if (params.thinkingMode === 'enabled' && !isFlashLite && params.model.includes('3.5-flash')) {
    generationConfig.thinkingConfig = { thinkingBudget: 1024 }
  }

  if (params.jsonSchema) {
    generationConfig.responseMimeType = 'application/json'
    if (!params.preferJsonObjectFallback) {
      generationConfig.responseSchema = convertJsonSchemaToGeminiSchema(params.jsonSchema.schema)
    }
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig,
  }
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: systemParts }
  }

  const encodedModel = encodeURIComponent(params.model)
  const url = `${stripTrailingSlash(params.baseUrl)}/models/${encodedModel}:generateContent`
  const { json, latencyMs, attempts } = await fetchJsonWithRetry({
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
    },
    body,
    deadlineMs: params.deadlineMs,
    signal: params.signal,
    generation: generationDiagnostics(params),
    transport: params.transport,
  })

  if (!isRecord(json)) {
    throw new ModelGatewayError('HTTP_ERROR', 'gemini response root is not a JSON object')
  }
  const candidates = json.candidates
  const first = Array.isArray(candidates) && isRecord(candidates[0]) ? candidates[0] : undefined
  const contentObj = isRecord(first?.content) ? first.content : {}
  const parts = Array.isArray(contentObj.parts) ? contentObj.parts : []
  const answerTexts: string[] = []
  const thoughtTexts: string[] = []

  for (const part of parts) {
    if (!isRecord(part) || typeof part.text !== 'string') continue
    if (part.thought === true) {
      thoughtTexts.push(part.text)
    } else {
      answerTexts.push(part.text)
    }
  }

  const promptFeedback = isRecord(json.promptFeedback) ? json.promptFeedback : {}
  const blocked = readStr(promptFeedback.blockReason, '') !== ''
  const finishReason = first === undefined
    ? (blocked ? 'content_filter' : 'stop')
    : mapGeminiFinishReason(readStr(first.finishReason, 'UNKNOWN'))
  const resolvedModel = readStr(json.modelVersion, params.model)
  const usage = isRecord(json.usageMetadata) ? json.usageMetadata : {}
  const promptTokens = typeof usage.promptTokenCount === 'number' ? usage.promptTokenCount : 0
  const completionTokens =
    typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : 0
  const reasoningTokens =
    typeof usage.thoughtsTokenCount === 'number' ? usage.thoughtsTokenCount : 0
  const totalTokens =
    typeof usage.totalTokenCount === 'number'
      ? usage.totalTokenCount
      : promptTokens + completionTokens + reasoningTokens

  return {
    result: {
      backend: 'gemini',
      requestedModel: params.model,
      resolvedModel,
      modelRevision: params.modelRevision,
      content: answerTexts.join(''),
      reasoningContent: thoughtTexts.length > 0 ? thoughtTexts.join('') : undefined,
      finishReason,
      promptTokens,
      completionTokens,
      reasoningTokens,
      totalTokens,
      latencyMs,
      providerRequestId: typeof json.responseId === 'string' ? json.responseId : undefined,
    },
    attempts,
  }
}

/**
 * Validated call defaults for adapter requests resolved up front (Spec Ch.9 / MATH-079).
 */
export interface AdapterCallDefaults {
  /** Default embedding vector dimensionality when caller omits `outputDimensionality` (Spec Ch.9.4: 1024). */
  readonly defaultEmbeddingDim: number
  /** Default per-call HTTP deadline for remote/local embedding & rerank requests in milliseconds. */
  readonly defaultRpcDeadlineMs: number
  /** Default max input token cap for local embedding calls (Spec Ch.9.4). */
  readonly defaultEmbedMaxTokens: number
  /** Default max pair token cap for cross-encoder reranking calls (Spec Ch.9.7). */
  readonly defaultRerankMaxPairTokens: number
  /** Default rerank budget deadline in milliseconds (Spec Ch.9.9.3). */
  readonly defaultRerankDeadlineMs: number
  /** Default max token cap for NLI premise-hypothesis pairs (Spec Ch.9.8). */
  readonly defaultNliMaxTokens: number
  /** Default deadline for local worker batch calls in milliseconds. */
  readonly defaultLocalWorkerDeadlineMs: number
}

/**
 * Resolve adapter call defaults explicitly up front (eliminating hidden inline defaults in run paths).
 * @param overrides - optional config overrides for token caps and deadlines.
 * @returns complete validated {@link AdapterCallDefaults}.
 */
export function resolveAdapterCallDefaults(overrides?: Partial<AdapterCallDefaults>): AdapterCallDefaults {
  return {
    defaultEmbeddingDim: overrides?.defaultEmbeddingDim ?? 1024,
    defaultRpcDeadlineMs: overrides?.defaultRpcDeadlineMs ?? 30_000,
    defaultEmbedMaxTokens: overrides?.defaultEmbedMaxTokens ?? 2048,
    defaultRerankMaxPairTokens: overrides?.defaultRerankMaxPairTokens ?? 2048,
    defaultRerankDeadlineMs: overrides?.defaultRerankDeadlineMs ?? 15_000,
    defaultNliMaxTokens: overrides?.defaultNliMaxTokens ?? 512,
    defaultLocalWorkerDeadlineMs: overrides?.defaultLocalWorkerDeadlineMs ?? 60_000,
  }
}

const DEFAULT_ADAPTER_CALL_SPEC: AdapterCallDefaults = resolveAdapterCallDefaults()

/**
 * Invoke Google Gemini `:batchEmbedContents` / `:embedContent` for optional `gemini-embedding-2`
 * cloud embeddings with strict client-side finite/norm/dimension checks.
 *
 * @param params - Gemini base URL, API key, model, role, texts, and target dimensionality.
 * @returns verified dense float vectors and latency.
 */
export async function invokeGeminiEmbedContent(params: {
  readonly baseUrl: string
  readonly apiKey?: string | undefined
  readonly model: string
  readonly role: 'query' | 'document'
  readonly texts: readonly string[]
  readonly outputDimensionality?: number | undefined
  readonly deadlineMs?: number | undefined
  readonly transport?: HttpTransportOptions | undefined
}): Promise<{ readonly vectors: readonly (readonly number[])[]; readonly dimensions: number; readonly latencyMs: number }> {
  if (!params.apiKey) {
    throw new ModelGatewayError('AUTH_ERROR', `Missing API key for gemini embeddings (${params.model})`)
  }
  const taskType = params.role === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT'
  const dim = params.outputDimensionality !== undefined ? params.outputDimensionality : DEFAULT_ADAPTER_CALL_SPEC.defaultEmbeddingDim
  const encodedModel = encodeURIComponent(params.model)
  const modelResource = `models/${params.model}`

  const requests = params.texts.map(text => ({
    model: modelResource,
    content: { parts: [{ text }] },
    taskType,
    outputDimensionality: dim,
  }))

  const url = `${stripTrailingSlash(params.baseUrl)}/models/${encodedModel}:batchEmbedContents`
  const { json, latencyMs } = await fetchJsonWithRetry({
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
    },
    body: { requests },
    deadlineMs: params.deadlineMs !== undefined ? params.deadlineMs : DEFAULT_ADAPTER_CALL_SPEC.defaultRpcDeadlineMs,
    transport: params.transport,
  })

  if (!isRecord(json) || !Array.isArray(json.embeddings)) {
    throw new ModelGatewayError('EMBEDDING_INVARIANT_FAILED', 'Invalid Gemini batchEmbedContents response')
  }

  const rawVectors: number[][] = json.embeddings.map((item) => {
    if (!isRecord(item) || !Array.isArray(item.values)) {
      throw new ModelGatewayError('EMBEDDING_INVARIANT_FAILED', 'Missing embedding.values in Gemini response')
    }
    return item.values.map(v => (typeof v === 'number' ? v : Number.NaN))
  })

  // Re-normalize to unit L2 length when Gemini returns unnormalized truncated MRL vectors.
  const normalized = rawVectors.map((vec) => {
    const norm = Math.sqrt(vec.reduce((acc, x) => acc + x * x, 0))
    if (!Number.isFinite(norm) || norm < 1e-6) return vec
    return Math.abs(norm - 1.0) <= 1e-3 ? vec : vec.map(x => x / norm)
  })
  validateDenseVectors(normalized, dim, true)
  return { vectors: normalized, dimensions: dim, latencyMs }
}

function buildChatCompletionRequestBody(params: ChatCompletionInvokeParams): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
  }

  // DeepSeek thinking-enabled calls ignore or disallow temperature in some modes; include when disabled/supported.
  if (!(params.backend === 'deepseek' && params.thinkingMode === 'enabled')) {
    payload.temperature = params.temperature
  }

  if (params.backend === 'openai') {
    payload.max_completion_tokens = params.maxOutputTokens
  } else {
    payload.max_tokens = params.maxOutputTokens
  }

  if (params.backend === 'deepseek') {
    if (params.thinkingMode === 'disabled') {
      payload.thinking = { type: 'disabled' }
    } else if (params.thinkingMode === 'enabled') {
      payload.thinking = { type: 'enabled' }
    }
  } else if (params.backend === 'vllm') {
    if (params.thinkingMode === 'disabled') {
      payload.chat_template_kwargs = { enable_thinking: false }
    } else if (params.thinkingMode === 'enabled') {
      payload.chat_template_kwargs = { enable_thinking: true }
    }
  }

  if (params.preferJsonObjectFallback) {
    payload.response_format = { type: 'json_object' }
  } else if (params.jsonSchema) {
    payload.response_format = {
      type: 'json_schema',
      json_schema: {
        name: params.jsonSchema.name,
        strict: true,
        schema: params.jsonSchema.schema,
      },
    }
  }

  return payload
}

function parseChatCompletionResponse(
  backend: ChatCompletionInvokeParams['backend'],
  requestedModel: string,
  modelRevision: string,
  json: unknown,
  latencyMs: number,
): RawChatCompletionResult {
  if (!isRecord(json)) {
    throw new ModelGatewayError('HTTP_ERROR', `${backend} response root is not a JSON object`)
  }
  const choices = json.choices
  if (!Array.isArray(choices) || choices.length === 0 || !isRecord(choices[0])) {
    throw new ModelGatewayError('HTTP_ERROR', `${backend} response missing choices[0]`)
  }
  const first = choices[0]
  const message = first.message
  if (!isRecord(message)) {
    throw new ModelGatewayError('HTTP_ERROR', `${backend} response missing choices[0].message`)
  }

  const content = typeof message.content === 'string' ? message.content : ''
  const reasoningContent =
    typeof message.reasoning_content === 'string' ? message.reasoning_content : undefined
  const finishReason = typeof message.refusal === 'string' && message.refusal.length > 0
    ? 'refusal'
    : typeof first.finish_reason === 'string' ? first.finish_reason : 'unknown'
  const resolvedModel = typeof json.model === 'string' ? json.model : requestedModel
  const providerRequestId = typeof json.id === 'string' ? json.id : undefined

  const usage = isRecord(json.usage) ? json.usage : {}
  const promptTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0
  const completionTokens = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0
  const totalTokens =
    typeof usage.total_tokens === 'number' ? usage.total_tokens : promptTokens + completionTokens
  const completionDetails = isRecord(usage.completion_tokens_details)
    ? usage.completion_tokens_details
    : {}
  const reasoningTokens =
    typeof completionDetails.reasoning_tokens === 'number' ? completionDetails.reasoning_tokens : 0

  return {
    backend,
    requestedModel,
    resolvedModel,
    modelRevision,
    content,
    reasoningContent,
    finishReason,
    promptTokens,
    completionTokens,
    reasoningTokens,
    totalTokens,
    latencyMs,
    providerRequestId,
  }
}

/**
 * Invoke an OpenAI, DeepSeek, vLLM, or llama.cpp `/chat/completions` endpoint with
 * strict JSON Schema `response_format` and bounded retry logic.
 *
 * @param params - backend, URL, credentials, messages, schema, and timeout configuration.
 * @returns parsed {@link RawChatCompletionResult} and attempt count.
 */
export async function invokeChatCompletionAdapter(
  params: ChatCompletionInvokeParams,
): Promise<{ readonly result: RawChatCompletionResult; readonly attempts: number }> {
  if (params.backend === 'gemini') {
    return invokeGeminiGenerateContent(params)
  }

  if ((params.backend === 'openai' || params.backend === 'deepseek') && !params.apiKey) {
    throw new ModelGatewayError(
      'AUTH_ERROR',
      `Missing API key for backend '${params.backend}' (${params.model})`,
      { retryable: false },
    )
  }

  const url = `${stripTrailingSlash(params.baseUrl)}/chat/completions`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`
  }

  const body = buildChatCompletionRequestBody(params)
  const { json, latencyMs, attempts } = await fetchJsonWithRetry({
    url,
    method: 'POST',
    headers,
    body,
    deadlineMs: params.deadlineMs,
    signal: params.signal,
    generation: generationDiagnostics(params),
    transport: params.transport,
  })

  const result = parseChatCompletionResponse(
    params.backend,
    params.model,
    params.modelRevision,
    json,
    latencyMs,
  )
  return { result, attempts }
}

/**
 * Validate dense embedding vectors client-side against finite-value, dimension,
 * and unit-norm invariants (MATH-074 / MATH-075). Rejects degenerate vectors even
 * if a faulty upstream server returns them.
 *
 * @param vectors - array of numeric vectors to validate.
 * @param expectedDim - expected vector length.
 * @param expectNormalized - whether vectors must satisfy `|L2(v) - 1| <= 1e-3`.
 * @param minNorm - minimum acceptable L2 norm before rejecting as near-zero.
 * @returns computed L2 norms for each vector.
 */
export function validateDenseVectors(
  vectors: readonly (readonly number[])[],
  expectedDim: number,
  expectNormalized: boolean,
  minNorm = 1e-6,
): readonly number[] {
  const norms: number[] = []
  for (let i = 0; i < vectors.length; i += 1) {
    const vec = vectors[i]
    if (!vec) {
      throw new ModelGatewayError('EMBEDDING_INVARIANT_FAILED', `Missing embedding vector at index ${i}`)
    }
    if (vec.length !== expectedDim) {
      throw new ModelGatewayError(
        'EMBEDDING_INVARIANT_FAILED',
        `Embedding dimension mismatch at index ${i}: expected ${expectedDim}, received ${vec.length}`,
      )
    }
    let sqSum = 0
    for (let j = 0; j < vec.length; j += 1) {
      const val = vec[j]
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        throw new ModelGatewayError(
          'EMBEDDING_INVARIANT_FAILED',
          `Non-finite embedding component at vector[${i}][${j}]`,
        )
      }
      sqSum += val * val
    }
    const norm = Math.sqrt(sqSum)
    if (!Number.isFinite(norm) || norm < minNorm) {
      throw new ModelGatewayError(
        'EMBEDDING_INVARIANT_FAILED',
        `Near-zero embedding norm (${norm}) at index ${i} < threshold ${minNorm}`,
      )
    }
    if (expectNormalized && Math.abs(norm - 1.0) > 1e-3) {
      throw new ModelGatewayError(
        'EMBEDDING_INVARIANT_FAILED',
        `Unnormalized embedding vector at index ${i}: L2 norm=${norm.toFixed(6)}`,
      )
    }
    norms.push(norm)
  }
  return norms
}

/** Local worker health payload returned by `GET /internal/health`. */
export interface LocalWorkerHealth {
  readonly status: string
  readonly uptimeSeconds: number
  readonly platform: string
  readonly machine: string
  readonly target: string
  readonly device: string
  readonly memory: Readonly<Record<string, unknown>>
  readonly memoryBudgetMb: number
  readonly loadedModels: readonly string[]
  readonly runtimeVersions: Readonly<Record<string, unknown>>
}

/**
 * HTTP client adapter for the local <=3B Python `memory-model-worker` service
 * (`POST /internal/embed`, `/internal/rerank`, `/internal/nli`, `/internal/tokenize`,
 * `/internal/multimodal`, `GET /internal/health`, `GET /internal/models`).
 */
export class LocalWorkerAdapter {
  /** Normalized base HTTP URL of the local model worker (no trailing slash). */
  readonly baseUrl: string
  private readonly transport?: HttpTransportOptions | undefined
  private readonly defaults: AdapterCallDefaults

  /**
   * Create a client targeting a running local model worker.
   * @param baseUrl - worker HTTP root (e.g. `http://127.0.0.1:8765`).
   * @param transport - optional timeout/retry/fetch hooks.
   * @param defaults - optional resolved {@link AdapterCallDefaults}.
   */
  constructor(baseUrl: string, transport?: HttpTransportOptions, defaults?: Partial<AdapterCallDefaults>) {
    this.baseUrl = stripTrailingSlash(baseUrl)
    this.transport = transport
    this.defaults = resolveAdapterCallDefaults(defaults)
  }

  /**
   * Query `GET /internal/health`.
   * @param deadlineMs - optional deadline in milliseconds.
   * @returns parsed {@link LocalWorkerHealth}.
   */
  async health(deadlineMs = 5000): Promise<LocalWorkerHealth> {
    const { json } = await fetchJsonWithRetry({
      url: `${this.baseUrl}/internal/health`,
      method: 'GET',
      headers: { Accept: 'application/json' },
      deadlineMs,
      transport: this.transport,
    })
    if (!isRecord(json)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Worker /internal/health returned non-object JSON')
    }
    return {
      status: readStr(json.status, 'unknown'),
      uptimeSeconds: typeof json.uptime_seconds === 'number' ? json.uptime_seconds : 0,
      platform: readStr(json.platform),
      machine: readStr(json.machine),
      target: readStr(json.target),
      device: readStr(json.device),
      memory: isRecord(json.memory) ? json.memory : {},
      memoryBudgetMb: typeof json.memory_budget_mb === 'number' ? json.memory_budget_mb : 0,
      loadedModels: readStrArray(json.loaded_models),
      runtimeVersions: isRecord(json.runtime_versions) ? json.runtime_versions : {},
    }
  }

  /**
   * Query `GET /internal/models`.
   * @param deadlineMs - optional deadline in milliseconds.
   * @returns raw structured model status inventory from the worker.
   */
  async listModels(deadlineMs = 5000): Promise<Readonly<Record<string, unknown>>> {
    const { json } = await fetchJsonWithRetry({
      url: `${this.baseUrl}/internal/models`,
      method: 'GET',
      headers: { Accept: 'application/json' },
      deadlineMs,
      transport: this.transport,
    })
    if (!isRecord(json)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Worker /internal/models returned non-object JSON')
    }
    return json
  }

  /**
   * Call `POST /internal/embed` and validate vector dimensions, finiteness, and L2 norm client-side.
   * @param params - embedding request parameters.
   * @returns verified embedding response fields.
   */
  async embed(params: {
    readonly requestId: string
    readonly model: string
    readonly role: 'query' | 'document'
    readonly texts: readonly string[]
    readonly instruction?: string | undefined
    readonly truncateDim?: number | undefined
    readonly maxInputTokens?: number | undefined
    readonly normalize?: boolean | undefined
    readonly returnSparse?: boolean | undefined
    readonly rejectOverlong?: boolean | undefined
    readonly deadlineMs?: number | undefined
  }): Promise<Omit<EmbedBatchResult, 'runId' | 'role' | 'cacheHit' | 'pooling'> & {
    readonly pooling: 'last_valid_token' | 'cls_token'
  }> {
    const body: Record<string, unknown> = {
      request_id: params.requestId,
      model: params.model,
      role: params.role,
      texts: [...params.texts],
      max_input_tokens: params.maxInputTokens !== undefined ? params.maxInputTokens : this.defaults.defaultEmbedMaxTokens,
      normalize: params.normalize !== undefined ? params.normalize : true,
      return_sparse: params.returnSparse !== undefined ? params.returnSparse : false,
      reject_overlong: params.rejectOverlong !== undefined ? params.rejectOverlong : false,
    }
    if (params.instruction !== undefined) body.instruction = params.instruction
    if (params.truncateDim !== undefined) body.truncate_dim = params.truncateDim

    const { json, latencyMs } = await fetchJsonWithRetry({
      url: `${this.baseUrl}/internal/embed`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      deadlineMs: params.deadlineMs !== undefined ? params.deadlineMs : this.defaults.defaultLocalWorkerDeadlineMs,
      transport: this.transport,
    })

    if (!isRecord(json) || !Array.isArray(json.vectors)) {
      throw new ModelGatewayError('EMBEDDING_INVARIANT_FAILED', 'Invalid /internal/embed response')
    }

    const vectors: number[][] = json.vectors.map((row) => {
      if (!Array.isArray(row)) {
        throw new ModelGatewayError('EMBEDDING_INVARIANT_FAILED', 'Non-array vector row in /internal/embed response')
      }
      return row.map(v => (typeof v === 'number' ? v : Number.NaN))
    })

    const dimensions = typeof json.dimensions === 'number' ? json.dimensions : 0
    const expectNorm = json.normalize !== false
    validateDenseVectors(vectors, dimensions, expectNorm)

    const poolingRaw = readStr(json.pooling)
    const pooling: 'last_valid_token' | 'cls_token' =
      poolingRaw === 'cls_token' ? 'cls_token' : 'last_valid_token'

    const sparseWeights = Array.isArray(json.sparse_weights)
      ? json.sparse_weights.map((entry) => {
        const out: Record<string, number> = {}
        if (isRecord(entry)) {
          for (const [k, v] of Object.entries(entry)) {
            if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
          }
        }
        return out
      })
      : null

    return {
      modelId: readStr(json.model_id, params.model),
      modelRevision: readStr(json.model_revision),
      tokenizerRevision: readStr(json.tokenizer_revision),
      chatTemplateHash: readStr(json.chat_template_hash),
      embeddingSpaceId: asEmbeddingSpaceId(readStr(json.embedding_space_id)),
      pooling,
      dimensions,
      rawDimensions: typeof json.raw_dimensions === 'number' ? json.raw_dimensions : dimensions,
      normalize: expectNorm,
      dtype: readStr(json.dtype, 'unknown'),
      device: readStr(json.device, 'unknown'),
      vectors,
      rawNorms: Array.isArray(json.raw_norms)
        ? json.raw_norms.map(n => (typeof n === 'number' ? n : 0))
        : [],
      tokenCounts: Array.isArray(json.token_counts)
        ? json.token_counts.map(n => (typeof n === 'number' ? n : 0))
        : [],
      truncatedIndices: Array.isArray(json.truncated_indices)
        ? json.truncated_indices.map(n => (typeof n === 'number' ? n : 0))
        : [],
      sparseType: json.sparse_type === 'bge_m3_learned_lexical' ? 'bge_m3_learned_lexical' : null,
      sparseWeights,
      latencyMs: typeof json.latency_ms === 'number' ? json.latency_ms : latencyMs,
    }
  }

  /**
   * Call `POST /internal/rerank` for true cross-encoder scoring (yes/no logit diff or cross-encoder logit).
   * @param params - query, candidate passages, budget, and optional deadline.
   * @returns scored items deterministically sorted by `(-rawScore, id)` plus `truncatedIds`.
   */
  async rerank(params: {
    readonly requestId: string
    readonly model: string
    readonly query: string
    readonly candidates: readonly RerankCandidateInput[]
    readonly instruction?: string | undefined
    readonly maxPairTokens?: number | undefined
    readonly deadlineMs?: number | undefined
    readonly includeSigmoid?: boolean | undefined
  }): Promise<{
    readonly modelId: string
    readonly modelRevision: string
    readonly tokenizerRevision: string
    readonly templateHash: string
    readonly scoreType: 'raw_logit_difference' | 'cross_encoder_logit'
    readonly items: readonly RerankItemResult[]
    readonly truncatedIds: readonly string[]
    readonly dtype: string
    readonly device: string
    readonly latencyMs: number
  }> {
    const body: Record<string, unknown> = {
      request_id: params.requestId,
      role: 'reranker_text',
      model: params.model,
      query: params.query,
      candidates: params.candidates.map(c => ({ id: c.id, text: c.text })),
      budget: {
        max_pair_tokens: params.maxPairTokens !== undefined ? params.maxPairTokens : this.defaults.defaultRerankMaxPairTokens,
        deadline_ms: params.deadlineMs !== undefined ? params.deadlineMs : this.defaults.defaultRerankDeadlineMs,
      },
      include_sigmoid: params.includeSigmoid !== undefined ? params.includeSigmoid : true,
    }
    if (params.instruction !== undefined) body.instruction = params.instruction

    const { json, latencyMs } = await fetchJsonWithRetry({
      url: `${this.baseUrl}/internal/rerank`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      deadlineMs: params.deadlineMs !== undefined ? params.deadlineMs : this.defaults.defaultLocalWorkerDeadlineMs,
      transport: this.transport,
    })

    if (!isRecord(json) || !Array.isArray(json.items)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Invalid /internal/rerank response')
    }

    const items: RerankItemResult[] = json.items.map((raw) => {
      if (!isRecord(raw) || typeof raw.raw_score !== 'number' || !Number.isFinite(raw.raw_score)) {
        throw new ModelGatewayError('HTTP_ERROR', 'Reranker returned invalid or non-finite item score')
      }
      return {
        id: readStr(raw.id),
        rawScore: raw.raw_score,
        sigmoidScore: typeof raw.sigmoid_score === 'number' ? raw.sigmoid_score : null,
        yesLogit: typeof raw.yes_logit === 'number' ? raw.yes_logit : null,
        noLogit: typeof raw.no_logit === 'number' ? raw.no_logit : null,
        truncated: raw.truncated === true,
        pairTokens: typeof raw.pair_tokens === 'number' ? raw.pair_tokens : 0,
      }
    })

    items.sort((a, b) => (b.rawScore !== a.rawScore ? b.rawScore - a.rawScore : a.id.localeCompare(b.id)))

    const scoreType =
      json.score_type === 'cross_encoder_logit' ? 'cross_encoder_logit' : 'raw_logit_difference'

    return {
      modelId: readStr(json.model_id, params.model),
      modelRevision: readStr(json.model_revision),
      tokenizerRevision: readStr(json.tokenizer_revision),
      templateHash: readStr(json.template_hash),
      scoreType,
      items,
      truncatedIds: readStrArray(json.truncated_ids),
      dtype: readStr(json.dtype, 'unknown'),
      device: readStr(json.device, 'unknown'),
      latencyMs: typeof json.latency_ms === 'number' ? json.latency_ms : latencyMs,
    }
  }

  /**
   * Call `POST /internal/nli` for multilingual entailment/contradiction/neutral triage.
   * @param params - model ID, premise-hypothesis pairs, token cap, and deadline.
   * @returns NLI predictions mapped dynamically via `model.config.id2label`.
   */
  async nli(params: {
    readonly requestId: string
    readonly model: string
    readonly pairs: readonly NliPairInput[]
    readonly maxTokens?: number | undefined
    readonly deadlineMs?: number | undefined
  }): Promise<{
    readonly modelId: string
    readonly modelRevision: string
    readonly tokenizerRevision: string
    readonly id2labelRaw: Readonly<Record<string, string>>
    readonly items: readonly NliItemResult[]
    readonly truncatedIds: readonly string[]
    readonly dtype: string
    readonly device: string
    readonly latencyMs: number
  }> {
    const { json, latencyMs } = await fetchJsonWithRetry({
      url: `${this.baseUrl}/internal/nli`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        request_id: params.requestId,
        model: params.model,
        pairs: params.pairs.map(p => ({ id: p.id, premise: p.premise, hypothesis: p.hypothesis })),
        max_tokens: params.maxTokens !== undefined ? params.maxTokens : this.defaults.defaultNliMaxTokens,
      },
      deadlineMs: params.deadlineMs !== undefined ? params.deadlineMs : this.defaults.defaultLocalWorkerDeadlineMs,
      transport: this.transport,
    })

    if (!isRecord(json) || !Array.isArray(json.items)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Invalid /internal/nli response')
    }

    const id2labelRaw: Record<string, string> = {}
    if (isRecord(json.id2label_raw)) {
      for (const [k, v] of Object.entries(json.id2label_raw)) {
        id2labelRaw[k] = String(v)
      }
    }

    const items: NliItemResult[] = json.items.map((raw) => {
      if (!isRecord(raw) || !isRecord(raw.probabilities) || !isRecord(raw.logits)) {
        throw new ModelGatewayError('HTTP_ERROR', 'Malformed item in /internal/nli response')
      }
      const label = raw.label
      if (label !== 'entailment' && label !== 'contradiction' && label !== 'neutral') {
        throw new ModelGatewayError('HTTP_ERROR', `Unexpected NLI label '${String(label)}'`)
      }
      return {
        id: readStr(raw.id),
        label,
        probabilities: {
          entailment: Number(raw.probabilities.entailment),
          contradiction: Number(raw.probabilities.contradiction),
          neutral: Number(raw.probabilities.neutral),
        },
        logits: {
          entailment: Number(raw.logits.entailment),
          contradiction: Number(raw.logits.contradiction),
          neutral: Number(raw.logits.neutral),
        },
        truncated: raw.truncated === true,
        pairTokens: typeof raw.pair_tokens === 'number' ? raw.pair_tokens : 0,
      }
    })

    return {
      modelId: readStr(json.model_id, params.model),
      modelRevision: readStr(json.model_revision),
      tokenizerRevision: readStr(json.tokenizer_revision),
      id2labelRaw,
      items,
      truncatedIds: readStrArray(json.truncated_ids),
      dtype: readStr(json.dtype, 'unknown'),
      device: readStr(json.device, 'unknown'),
      latencyMs: typeof json.latency_ms === 'number' ? json.latency_ms : latencyMs,
    }
  }

  /**
   * Call `POST /internal/tokenize` for exact HuggingFace token counts (MATH-079).
   * @param model - registered local model ID.
   * @param texts - list of strings to count.
   * @param deadlineMs - optional deadline in milliseconds.
   * @returns exact token count per string.
   */
  async tokenize(model: string, texts: readonly string[], deadlineMs = 15_000): Promise<readonly number[]> {
    const { json } = await fetchJsonWithRetry({
      url: `${this.baseUrl}/internal/tokenize`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { model, texts: [...texts], add_special_tokens: true },
      deadlineMs,
      transport: this.transport,
    })
    if (!isRecord(json) || !Array.isArray(json.token_counts)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Invalid /internal/tokenize response')
    }
    return json.token_counts.map(n => Number(n))
  }

  /**
   * Probe honest multimodal capabilities (`Qwen3-VL-Embedding-2B`, `Qwen3-VL-Reranker-2B`,
   * `Whisper`, `OCR`) via `POST /internal/multimodal`.
   * @param requestId - correlation identifier.
   * @param deadlineMs - optional deadline in milliseconds.
   * @returns list of {@link MultimodalCapabilityStatus} entries.
   */
  async probeMultimodal(
    requestId: string,
    deadlineMs = 10_000,
  ): Promise<readonly MultimodalCapabilityStatus[]> {
    const { json } = await fetchJsonWithRetry({
      url: `${this.baseUrl}/internal/multimodal`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { request_id: requestId, operation: 'probe' },
      deadlineMs,
      transport: this.transport,
    })
    if (!isRecord(json) || !Array.isArray(json.capabilities)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Invalid /internal/multimodal probe response')
    }
    return json.capabilities.map((raw) => {
      if (!isRecord(raw)) {
        throw new ModelGatewayError('HTTP_ERROR', 'Malformed multimodal capability entry')
      }
      const statusRaw = readStr(raw.status, 'missing_optional_deps')
      const status: MultimodalCapabilityStatus['status'] =
        statusRaw === 'ready_loaded' ||
        statusRaw === 'ready_lazy' ||
        statusRaw === 'over_memory_budget'
          ? statusRaw
          : 'missing_optional_deps'
      return {
        adapter: readStr(raw.adapter),
        modelId: readStr(raw.model_id),
        pinnedRevision: typeof raw.pinned_revision === 'string' ? raw.pinned_revision : null,
        estimatedRamMb: typeof raw.estimated_ram_mb === 'number' ? raw.estimated_ram_mb : 0,
        dependenciesAvailable: raw.dependencies_available === true,
        missingPackages: readStrArray(raw.missing_packages),
        fitsMemoryBudget: raw.fits_memory_budget === true,
        loaded: raw.loaded === true,
        status,
      }
    })
  }
}

/** Embedding vectors of an OpenAI-compatible response, in the order of their `index` fields. */
function orderedEmbeddingVectors(json: unknown, endpoint: string, server: string): number[][] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new ModelGatewayError('EMBEDDING_INVARIANT_FAILED', `Invalid ${endpoint} response`)
  }
  const rawEntries: readonly unknown[] = json.data
  const ordered = [...rawEntries].sort((a, b) => {
    const ia = isRecord(a) && typeof a.index === 'number' ? a.index : 0
    const ib = isRecord(b) && typeof b.index === 'number' ? b.index : 0
    return ia - ib
  })
  return ordered.map((item) => {
    if (!isRecord(item) || !Array.isArray(item.embedding)) {
      throw new ModelGatewayError('EMBEDDING_INVARIANT_FAILED', `Missing embedding vector in ${server} response`)
    }
    return item.embedding.map(v => (typeof v === 'number' ? v : Number.NaN))
  })
}

/** One cross-encoder score attributed to the candidate at `candIdx`. */
function crossEncoderItem(candidates: readonly RerankCandidateInput[], candIdx: number, score: number): RerankItemResult {
  const cand = candidates[candIdx]
  return {
    id: cand !== undefined ? cand.id : String(candIdx),
    rawScore: score,
    sigmoidScore: 1 / (1 + Math.exp(-score)),
    yesLogit: null,
    noLogit: null,
    truncated: false,
    pairTokens: 0,
  }
}

/** Sort rerank items in place by `(-rawScore, id)`. */
function sortByScore(items: RerankItemResult[]): void {
  items.sort((a, b) => (b.rawScore !== a.rawScore ? b.rawScore - a.rawScore : a.id.localeCompare(b.id)))
}

/**
 * Project rerank items to the score rows of the memory model port.
 * @param items - scored candidates.
 * @returns one row per item, deriving the normalized score when the item carries none.
 */
export function rerankPortScores(
  items: readonly RerankItemResult[],
): { id: string; raw_logit: number; normalized_score: number }[] {
  return items.map(item => ({
    id: item.id,
    raw_logit: item.rawScore,
    normalized_score: item.sigmoidScore ?? 1 / (1 + Math.exp(-item.rawScore)),
  }))
}

/**
 * Project a gateway embedding batch onto the retrieval port result.
 * @param res - Batch returned by the gateway.
 * @returns Vectors with the space, model and usage they came from.
 */
export function embedPortResult(res: {
  readonly vectors: readonly (readonly number[])[]
  readonly embeddingSpaceId: string
  readonly modelId: string
  readonly modelRevision: string
  readonly tokenCounts: readonly number[]
  readonly latencyMs: number
  readonly cacheHit: boolean
}): {
  readonly vectors: readonly (readonly number[])[]
  readonly embedding_space_id: string
  readonly model_id: string
  readonly model_revision: string
  readonly tokens_used: number
  readonly latency_ms: number
  readonly cache_hit: boolean
} {
  return {
    vectors: res.vectors,
    embedding_space_id: res.embeddingSpaceId,
    model_id: res.modelId,
    model_revision: res.modelRevision,
    tokens_used: res.tokenCounts.reduce((acc, n) => acc + n, 0),
    latency_ms: res.latencyMs,
    cache_hit: res.cacheHit,
  }
}

/**
 * Call vLLM's `/v1/embeddings` pooling endpoint (Spec Section 9.7.1 [M14]) with client-side vector validation.
 * @param params - vLLM base URL, model ID, input texts, expected dimension, and optional API key.
 * @returns normalized embeddings validated for finiteness and dimension match.
 */
export async function invokeVllmEmbeddings(params: {
  readonly baseUrl: string
  readonly apiKey?: string | undefined
  readonly model: string
  readonly texts: readonly string[]
  readonly expectedDim: number
  readonly deadlineMs?: number | undefined
  readonly transport?: HttpTransportOptions | undefined
}): Promise<{ readonly vectors: readonly (readonly number[])[]; readonly latencyMs: number }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`
  const { json, latencyMs } = await fetchJsonWithRetry({
    url: `${stripTrailingSlash(params.baseUrl)}/embeddings`,
    method: 'POST',
    headers,
    body: { model: params.model, input: [...params.texts], encoding_format: 'float' },
    deadlineMs: params.deadlineMs ?? 30_000,
    transport: params.transport,
  })
  const vectors = orderedEmbeddingVectors(json, 'vLLM /embeddings', 'vLLM')
  validateDenseVectors(vectors, params.expectedDim, false)
  return { vectors, latencyMs }
}

/**
 * Call vLLM's `/score` endpoint (Spec Section 9.7.1 [M15]) for self-hosted reranker clusters.
 * @param params - vLLM base URL, model ID, query, candidates, and optional API key.
 * @returns scored rerank items sorted deterministically by `(-rawScore, id)`.
 */
export async function invokeVllmScore(params: {
  readonly baseUrl: string
  readonly apiKey?: string | undefined
  readonly model: string
  readonly query: string
  readonly candidates: readonly RerankCandidateInput[]
  readonly deadlineMs?: number | undefined
  readonly transport?: HttpTransportOptions | undefined
}): Promise<{ readonly items: readonly RerankItemResult[]; readonly latencyMs: number }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`
  const rootUrl = stripTrailingSlash(params.baseUrl).replace(/\/v1$/, '')
  const { json, latencyMs } = await fetchJsonWithRetry({
    url: `${rootUrl}/score`,
    method: 'POST',
    headers,
    body: {
      model: params.model,
      text_1: params.query,
      text_2: params.candidates.map(c => c.text),
    },
    deadlineMs: params.deadlineMs ?? 30_000,
    transport: params.transport,
  })
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new ModelGatewayError('HTTP_ERROR', 'Invalid vLLM /score response')
  }
  const items: RerankItemResult[] = json.data.map((entry, idx) => {
    if (!isRecord(entry) || typeof entry.score !== 'number' || !Number.isFinite(entry.score)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Invalid score value in vLLM /score response')
    }
    return crossEncoderItem(params.candidates, typeof entry.index === 'number' ? entry.index : idx, entry.score)
  })
  sortByScore(items)
  return { items, latencyMs }
}

/**
 * Call a managed or self-hosted `llama-server` OpenAI-compatible `/embeddings` endpoint,
 * returning L2-normalized dense vectors validated for exact dimensionality, finiteness, and norm.
 *
 * @param params - `llama-server` `/v1` base URL, texts, optional expected dimension, and transport hooks.
 * @returns normalized vectors, raw L2 norms, resolved dimension, and latency.
 */
export async function invokeLlamaCppEmbeddings(params: {
  readonly baseUrl: string
  readonly apiKey?: string | undefined
  readonly model?: string | undefined
  readonly texts: readonly string[]
  readonly expectedDim?: number | undefined
  readonly normalize?: boolean | undefined
  readonly deadlineMs?: number | undefined
  readonly transport?: HttpTransportOptions | undefined
}): Promise<{
  readonly vectors: readonly (readonly number[])[]
  readonly rawNorms: readonly number[]
  readonly dimensions: number
  readonly latencyMs: number
}> {
  if (params.texts.length === 0) {
    return { vectors: [], rawNorms: [], dimensions: params.expectedDim !== undefined ? params.expectedDim : 0, latencyMs: 0 }
  }
  for (let i = 0; i < params.texts.length; i += 1) {
    const t = params.texts[i]
    if (t === undefined || t.trim().length === 0) {
      throw new ModelGatewayError('EMBEDDING_INVARIANT_FAILED', `Empty or whitespace-only text at index ${i}`)
    }
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`
  const normalizedBase = stripTrailingSlash(params.baseUrl)
  const url = normalizedBase.endsWith('/v1') ? `${normalizedBase}/embeddings` : `${normalizedBase}/v1/embeddings`
  const body: Record<string, unknown> = { input: [...params.texts] }
  if (params.model !== undefined && params.model.length > 0) body.model = params.model

  const { json, latencyMs } = await fetchJsonWithRetry({
    url,
    method: 'POST',
    headers,
    body,
    deadlineMs: params.deadlineMs !== undefined ? params.deadlineMs : DEFAULT_ADAPTER_CALL_SPEC.defaultRpcDeadlineMs,
    transport: params.transport,
  })

  const rawVectors = orderedEmbeddingVectors(json, 'llama-server /v1/embeddings', 'llama-server')
  if (rawVectors.length !== params.texts.length) {
    throw new ModelGatewayError(
      'EMBEDDING_INVARIANT_FAILED',
      `llama-server returned ${rawVectors.length} vectors for ${params.texts.length} inputs`,
    )
  }

  const firstVec = rawVectors[0]
  const resolvedDim = params.expectedDim !== undefined ? params.expectedDim : (firstVec !== undefined ? firstVec.length : 0)
  const rawNorms = validateDenseVectors(rawVectors, resolvedDim, false)
  const shouldNormalize = params.normalize !== false
  const vectors = shouldNormalize
    ? rawVectors.map((vec, idx) => {
      const norm = rawNorms[idx] ?? 1
      return vec.map(v => v / norm)
    })
    : rawVectors

  if (shouldNormalize) {
    validateDenseVectors(vectors, resolvedDim, true)
  }
  return { vectors, rawNorms, dimensions: resolvedDim, latencyMs }
}

/**
 * Call a managed or self-hosted `llama-server` `/v1/rerank` cross-encoder endpoint
 * (e.g. `bge-reranker-v2-m3` GGUF launched with `--reranking`), returning items sorted
 * deterministically by `(-rawScore, id)`.
 *
 * @param params - `llama-server` base URL, query, candidate passages, and transport hooks.
 * @returns scored rerank items and latency.
 */
export async function invokeLlamaCppRerank(params: {
  readonly baseUrl: string
  readonly apiKey?: string | undefined
  readonly model?: string | undefined
  readonly query: string
  readonly candidates: readonly RerankCandidateInput[]
  readonly deadlineMs?: number | undefined
  readonly transport?: HttpTransportOptions | undefined
}): Promise<{ readonly items: readonly RerankItemResult[]; readonly latencyMs: number }> {
  if (params.candidates.length === 0) {
    return { items: [], latencyMs: 0 }
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (params.apiKey) headers.Authorization = `Bearer ${params.apiKey}`
  const normalizedBase = stripTrailingSlash(params.baseUrl)
  const url = normalizedBase.endsWith('/v1') ? `${normalizedBase}/rerank` : `${normalizedBase}/v1/rerank`
  const body: Record<string, unknown> = {
    query: params.query,
    documents: params.candidates.map(c => c.text),
    top_n: params.candidates.length,
  }
  if (params.model !== undefined && params.model.length > 0) body.model = params.model

  const { json, latencyMs } = await fetchJsonWithRetry({
    url,
    method: 'POST',
    headers,
    body,
    deadlineMs: params.deadlineMs !== undefined ? params.deadlineMs : DEFAULT_ADAPTER_CALL_SPEC.defaultRerankDeadlineMs,
    transport: params.transport,
  })

  if (!isRecord(json) || !Array.isArray(json.results)) {
    throw new ModelGatewayError('HTTP_ERROR', 'Invalid llama-server /v1/rerank response')
  }
  const items: RerankItemResult[] = json.results.map((entry, idx) => {
    if (!isRecord(entry)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Malformed entry in llama-server /v1/rerank response')
    }
    const score =
      typeof entry.relevance_score === 'number'
        ? entry.relevance_score
        : typeof entry.score === 'number'
          ? entry.score
          : Number.NaN
    if (!Number.isFinite(score)) {
      throw new ModelGatewayError('HTTP_ERROR', 'Non-finite score in llama-server /v1/rerank response')
    }
    return crossEncoderItem(params.candidates, typeof entry.index === 'number' ? entry.index : idx, score)
  })
  sortByScore(items)
  return { items, latencyMs }
}
