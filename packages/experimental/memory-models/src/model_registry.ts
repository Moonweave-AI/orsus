/**
 * Named model profile registry, pinned HuggingFace revisions, embedding space
 * binding enforcement, cross-platform target detection, and runtime credential
 * resolution (never logging or serializing secret values).
 *
 * @module @moonweaveai/orsus-experimental-memory-models/model_registry
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { arch, platform } from 'node:os'
import { resolve } from 'node:path'
import { env as processEnv } from 'node:process'
import {
  type EmbeddingSpaceBinding,
  type EmbeddingSpaceId,
  ModelGatewayError,
  type ModelProfile,
  type NamedProfileId,
  type PlatformArchTarget,
  type RoleModelBinding,
  asEmbeddingSpaceId,
  asModelProfileId,
} from './types.ts'

/** Placeholder revision forbidden from deployment per Spec Section 9.10. */
export const UNPINNED_REVISION_PLACEHOLDER = 'RESOLVE_AND_PIN_BEFORE_DEPLOYMENT'

/** Six supported OS x architecture targets for cross-platform portability. */
export const SUPPORTED_PLATFORM_TARGETS: readonly PlatformArchTarget[] = [
  'win32-x64',
  'win32-arm64',
  'darwin-x64',
  'darwin-arm64',
  'linux-x64',
  'linux-arm64',
] as const

/** Exact HuggingFace commit SHAs resolved from HuggingFace Hub API on 2026-12-09. */
export const PINNED_LOCAL_MODEL_REVISIONS: Readonly<Record<string, string>> = {
  'Qwen/Qwen3-Embedding-0.6B': '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3',
  'Qwen/Qwen3-Reranker-0.6B': 'e61197ed45024b0ed8a2d74b80b4d909f1255473',
  'MoritzLaurer/mDeBERTa-v3-base-mnli-xnli': '8adb042d524ecd5c26d3e3ba0e3fbcf7e2d0864c',
  'BAAI/bge-m3': '5617a9f61b028005a4858fdac845db406aefb181',
  'BAAI/bge-reranker-v2-m3': '953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e',
  'Qwen/Qwen3-VL-Embedding-2B': '9f2f7e710d6d81056aa5c0a4f04764fec6bb7bda',
  'Qwen/Qwen3-VL-Reranker-2B': '4bd860ac4f15ad1897a214615cccc700f8f71818',
}

/** Default official Qwen3-Embedding query instruction per Spec Section 9.3.3. */
export const QWEN3_EMBEDDING_QUERY_INSTRUCTION =
  'Retrieve prior user interactions and verified facts that provide evidence for the current request.'

/** Default local worker HTTP endpoint. */
export const DEFAULT_LOCAL_WORKER_URL = 'http://127.0.0.1:8765'

/** Default DeepSeek OpenAI-compatible API root. */
export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1'

/** Default OpenAI API root. */
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'

/** Default Google Gemini API v1beta root. */
export const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

/** Default self-hosted vLLM API root. */
export const DEFAULT_VLLM_BASE_URL = 'http://127.0.0.1:8000/v1'

/** Default cross-platform llama.cpp server root. */
export const DEFAULT_LLAMACPP_BASE_URL = 'http://127.0.0.1:8080/v1'

/**
 * Compute deterministic collision-resistant {@link EmbeddingSpaceId} binding model,
 * revision, dimensions, pooling strategy, and paired query/document template versions.
 * @param params - canonical embedding space parameters.
 * @returns branded EmbeddingSpaceId.
 */
export function computeEmbeddingSpaceId(params: {
  readonly modelId: string
  readonly modelRevision: string
  readonly dimensions: number
  readonly pooling: 'last_valid_token' | 'cls_token' | 'mean_token'
  readonly queryTemplateVersion: string
  readonly documentTemplateVersion: string
}): EmbeddingSpaceId {
  const shortModel = params.modelId.toLowerCase().replaceAll('/', '-').replaceAll('_', '-')
  const revPrefix = params.modelRevision.slice(0, 12)
  const payload = JSON.stringify({
    dimensions: params.dimensions,
    document_template_version: params.documentTemplateVersion,
    model_id: params.modelId,
    model_revision: params.modelRevision,
    pooling: params.pooling,
    query_template_version: params.queryTemplateVersion,
  })
  const digest = createHash('sha256').update(payload).digest('hex').slice(0, 10)
  return asEmbeddingSpaceId(`emb-${shortModel}-r${revPrefix}-d${params.dimensions}-${params.pooling}-${digest}`)
}

/**
 * Detect the current host's canonical OS x Arch identifier.
 * @returns canonical platform target string (e.g. `darwin-arm64`, `win32-x64`, `linux-arm64`).
 */
export function detectHostPlatformTarget(): string {
  const osName = platform()
  const rawArch = arch()
  const normalizedArch = rawArch === 'aarch64' ? 'arm64' : rawArch === 'x86_64' ? 'x64' : rawArch
  return `${osName}-${normalizedArch}`
}

/**
 * Check whether a platform target is among the 6 officially supported OS x Arch pairs.
 * @param target - canonical `<os>-<arch>` string.
 * @returns true when target is in {@link SUPPORTED_PLATFORM_TARGETS}.
 */
export function isSupportedPlatformTarget(target: string): target is PlatformArchTarget {
  return SUPPORTED_PLATFORM_TARGETS.some(candidate => candidate === target)
}

/**
 * Create a pinned {@link EmbeddingSpaceBinding} for Qwen3-Embedding-0.6B or BGE-M3.
 * @param kind - built-in embedding space family (`qwen3_06b` or `bge_m3`).
 * @param dimensions - output vector dimension (defaults to 1024).
 * @returns complete EmbeddingSpaceBinding.
 */
export function createEmbeddingSpaceBinding(
  kind: 'qwen3_06b' | 'bge_m3',
  dimensions = 1024,
): EmbeddingSpaceBinding {
  if (kind === 'qwen3_06b') {
    const modelId = 'Qwen/Qwen3-Embedding-0.6B'
    const modelRevision = PINNED_LOCAL_MODEL_REVISIONS[modelId] ?? UNPINNED_REVISION_PLACEHOLDER
    const queryTemplateVersion = 'memory-query-v1'
    const documentTemplateVersion = 'memory-document-v1'
    return {
      spaceId: computeEmbeddingSpaceId({
        modelId,
        modelRevision,
        dimensions,
        pooling: 'last_valid_token',
        queryTemplateVersion,
        documentTemplateVersion,
      }),
      modelId,
      modelRevision,
      tokenizerRevision: modelRevision,
      dimensions,
      pooling: 'last_valid_token',
      normalize: true,
      queryTemplateVersion,
      documentTemplateVersion,
      maxInputTokens: 2048,
      outputDtype: 'float32',
    }
  }

  const modelId = 'BAAI/bge-m3'
  const modelRevision = PINNED_LOCAL_MODEL_REVISIONS[modelId] ?? UNPINNED_REVISION_PLACEHOLDER
  const queryTemplateVersion = 'bge-m3-raw-v1'
  const documentTemplateVersion = 'bge-m3-raw-v1'
  return {
    spaceId: computeEmbeddingSpaceId({
      modelId,
      modelRevision,
      dimensions,
      pooling: 'cls_token',
      queryTemplateVersion,
      documentTemplateVersion,
    }),
    modelId,
    modelRevision,
    tokenizerRevision: modelRevision,
    dimensions,
    pooling: 'cls_token',
    normalize: true,
    queryTemplateVersion,
    documentTemplateVersion,
    maxInputTokens: 2048,
    outputDtype: 'float32',
  }
}

const QWEN3_06B_SPACE = createEmbeddingSpaceBinding('qwen3_06b', 1024)
const BGE_M3_SPACE = createEmbeddingSpaceBinding('bge_m3', 1024)

/**
 * Shared local <=3B embedding, reranker, and NLI role bindings for local_worker profiles.
 * @param workerBaseUrl - local worker HTTP root URL.
 * @returns role bindings for embedding_text, reranker_text, and nli_triage.
 */
function buildLocal06bSupportRoles(workerBaseUrl: string): {
  readonly embedding_text: RoleModelBinding
  readonly reranker_text: RoleModelBinding
  readonly nli_triage: RoleModelBinding
} {
  return {
    embedding_text: {
      role: 'embedding_text',
      backend: 'local_worker',
      modelId: 'Qwen/Qwen3-Embedding-0.6B',
      modelRevision: PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B'] ?? UNPINNED_REVISION_PLACEHOLDER,
      baseUrl: workerBaseUrl,
      contextLimitTokens: 2048,
      maxOutputTokens: 0,
      temperature: 0,
      thinkingMode: 'disabled',
      supportsStrictJsonSchema: false,
      inputCostPerMillionUsd: 0,
      outputCostPerMillionUsd: 0,
      estimatedLatencyMs: 60,
      estimatedErrorRisk: 0.02,
    },
    reranker_text: {
      role: 'reranker_text',
      backend: 'local_worker',
      modelId: 'Qwen/Qwen3-Reranker-0.6B',
      modelRevision: PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Reranker-0.6B'] ?? UNPINNED_REVISION_PLACEHOLDER,
      baseUrl: workerBaseUrl,
      contextLimitTokens: 2048,
      maxOutputTokens: 0,
      temperature: 0,
      thinkingMode: 'disabled',
      supportsStrictJsonSchema: false,
      inputCostPerMillionUsd: 0,
      outputCostPerMillionUsd: 0,
      estimatedLatencyMs: 180,
      estimatedErrorRisk: 0.03,
    },
    nli_triage: {
      role: 'nli_triage',
      backend: 'local_worker',
      modelId: 'MoritzLaurer/mDeBERTa-v3-base-mnli-xnli',
      modelRevision:
        PINNED_LOCAL_MODEL_REVISIONS['MoritzLaurer/mDeBERTa-v3-base-mnli-xnli'] ??
        UNPINNED_REVISION_PLACEHOLDER,
      baseUrl: workerBaseUrl,
      contextLimitTokens: 512,
      maxOutputTokens: 0,
      temperature: 0,
      thinkingMode: 'disabled',
      supportsStrictJsonSchema: false,
      inputCostPerMillionUsd: 0,
      outputCostPerMillionUsd: 0,
      estimatedLatencyMs: 80,
      estimatedErrorRisk: 0.08,
    },
  }
}

/** Built-in named profiles enforcing explicit substitution transparency. */
export const MODEL_PROFILES: Readonly<Record<NamedProfileId, ModelProfile>> = {
  spec_qwen_local_reference: {
    profileId: asModelProfileId('spec_qwen_local_reference'),
    name: 'spec_qwen_local_reference',
    description:
      'Verbatim Spec Section 9.1 / 9.12 local reference configuration (Qwen3-4B / Qwen3.5-9B / Qwen3.6-27B + local 0.6B embedding/reranker). Requires dedicated GPU cluster for >3B models.',
    isSpecVerbatimReference: true,
    embeddingSpace: QWEN3_06B_SPACE,
    replacements: [],
    requirePinnedRevisions: true,
    roles: {
      router_llm: {
        role: 'router_llm',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3-4B-Instruct-2507',
        modelRevision: UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 8192,
        maxOutputTokens: 1024,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 350,
        estimatedErrorRisk: 0.12,
      },
      writer_llm: {
        role: 'writer_llm',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3.5-9B',
        modelRevision: UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 8192,
        maxOutputTokens: 2048,
        temperature: 0.2,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 900,
        estimatedErrorRisk: 0.06,
      },
      resolver_llm: {
        role: 'resolver_llm',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3.6-27B',
        modelRevision: UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 16384,
        maxOutputTokens: 2048,
        temperature: 0.1,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 2400,
        estimatedErrorRisk: 0.025,
      },
      answer_llm: {
        role: 'answer_llm',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3.5-9B',
        modelRevision: UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 8192,
        maxOutputTokens: 2048,
        temperature: 0.2,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 900,
        estimatedErrorRisk: 0.06,
      },
      judge_llm: {
        role: 'judge_llm',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3.6-27B',
        modelRevision: UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 16384,
        maxOutputTokens: 2048,
        temperature: 0,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 2400,
        estimatedErrorRisk: 0.02,
      },
      ...buildLocal06bSupportRoles(DEFAULT_LOCAL_WORKER_URL),
    },
  },

  api_deepseek_local_06b: {
    profileId: asModelProfileId('api_deepseek_local_06b'),
    name: 'api_deepseek_local_06b',
    description:
      'Active live-verified host profile on Apple M5 (16GB RAM): >3B LLM roles replaced transparently with live DeepSeek API models (deepseek-flash non-thinking for router/answer, deepseek-v4-pro non-thinking for writer, deepseek-v4-pro thinking for resolver/judge); <=3B embedding, reranker, and NLI models run locally on MPS/CUDA/CPU.',
    isSpecVerbatimReference: false,
    embeddingSpace: QWEN3_06B_SPACE,
    requirePinnedRevisions: true,
    replacements: [
      {
        role: 'router_llm',
        specModelId: 'Qwen/Qwen3-4B-Instruct-2507',
        specParamBillions: 4,
        activeBackend: 'deepseek',
        activeModelId: 'deepseek-flash',
        reason: 'Spec router_llm exceeds 3B local limit; replaced with live DeepSeek deepseek-flash (thinking disabled) as explicit profile decision.',
      },
      {
        role: 'writer_llm',
        specModelId: 'Qwen/Qwen3.5-9B',
        specParamBillions: 9,
        activeBackend: 'deepseek',
        activeModelId: 'deepseek-v4-pro',
        reason: 'Spec writer_llm exceeds 3B local limit; replaced with live DeepSeek deepseek-v4-pro (thinking disabled, strict json_schema) as explicit profile decision.',
      },
      {
        role: 'resolver_llm',
        specModelId: 'Qwen/Qwen3.6-27B',
        specParamBillions: 27,
        activeBackend: 'deepseek',
        activeModelId: 'deepseek-v4-pro',
        reason: 'Spec resolver_llm exceeds 3B local limit; replaced with live DeepSeek deepseek-v4-pro (thinking enabled) as explicit profile decision.',
      },
      {
        role: 'answer_llm',
        specModelId: 'Qwen/Qwen3.5-9B',
        specParamBillions: 9,
        activeBackend: 'deepseek',
        activeModelId: 'deepseek-flash',
        reason: 'Independent answer_llm configured on deepseek-flash separately from writer/resolver to prevent coupling.',
      },
      {
        role: 'judge_llm',
        specModelId: 'Qwen/Qwen3.6-27B',
        specParamBillions: 27,
        activeBackend: 'deepseek',
        activeModelId: 'deepseek-v4-pro',
        reason: 'Offline judge_llm runs deepseek-v4-pro with reasoning enabled; paired with executable/gold checks, never sole judge.',
      },
    ],
    roles: {
      router_llm: {
        role: 'router_llm',
        backend: 'deepseek',
        modelId: 'deepseek-flash',
        modelRevision: 'deepseek-api:deepseek-flash:nothink',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 1024,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.14,
        outputCostPerMillionUsd: 0.28,
        estimatedLatencyMs: 650,
        estimatedErrorRisk: 0.08,
      },
      writer_llm: {
        role: 'writer_llm',
        backend: 'deepseek',
        modelId: 'deepseek-v4-pro',
        modelRevision: 'deepseek-api:deepseek-v4-pro:nothink',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 2048,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.55,
        outputCostPerMillionUsd: 2.19,
        estimatedLatencyMs: 1100,
        estimatedErrorRisk: 0.04,
      },
      resolver_llm: {
        role: 'resolver_llm',
        backend: 'deepseek',
        modelId: 'deepseek-v4-pro',
        modelRevision: 'deepseek-api:deepseek-v4-pro:thinking',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.55,
        outputCostPerMillionUsd: 2.19,
        estimatedLatencyMs: 2500,
        estimatedErrorRisk: 0.015,
      },
      answer_llm: {
        role: 'answer_llm',
        backend: 'deepseek',
        modelId: 'deepseek-flash',
        modelRevision: 'deepseek-api:deepseek-flash:nothink',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 2048,
        temperature: 0.2,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.14,
        outputCostPerMillionUsd: 0.28,
        estimatedLatencyMs: 750,
        estimatedErrorRisk: 0.05,
      },
      judge_llm: {
        role: 'judge_llm',
        backend: 'deepseek',
        modelId: 'deepseek-v4-pro',
        modelRevision: 'deepseek-api:deepseek-v4-pro:thinking',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.55,
        outputCostPerMillionUsd: 2.19,
        estimatedLatencyMs: 2500,
        estimatedErrorRisk: 0.015,
      },
      ...buildLocal06bSupportRoles(DEFAULT_LOCAL_WORKER_URL),
    },
  },

  api_gpt_deepseek_local_06b: {
    profileId: asModelProfileId('api_gpt_deepseek_local_06b'),
    name: 'api_gpt_deepseek_local_06b',
    description:
      'Hybrid OpenAI GPT + DeepSeek API profile with local <=3B embedding/reranker/NLI: keeps writer/resolver and answer/judge separated across distinct model families when both OPENAI_API_KEY and DEEPSEEK_API_KEY are active. Never silently falls back when OpenAI auth fails.',
    isSpecVerbatimReference: false,
    embeddingSpace: QWEN3_06B_SPACE,
    requirePinnedRevisions: true,
    replacements: [
      {
        role: 'router_llm',
        specModelId: 'Qwen/Qwen3-4B-Instruct-2507',
        specParamBillions: 4,
        activeBackend: 'deepseek',
        activeModelId: 'deepseek-flash',
        reason: 'Spec >3B router replaced with DeepSeek deepseek-flash (thinking disabled).',
      },
      {
        role: 'writer_llm',
        specModelId: 'Qwen/Qwen3.5-9B',
        specParamBillions: 9,
        activeBackend: 'openai',
        activeModelId: 'gpt-4.1-mini',
        reason: 'Spec >3B writer replaced with OpenAI gpt-4.1-mini using strict json_schema.',
      },
      {
        role: 'resolver_llm',
        specModelId: 'Qwen/Qwen3.6-27B',
        specParamBillions: 27,
        activeBackend: 'deepseek',
        activeModelId: 'deepseek-v4-pro',
        reason: 'Spec >3B resolver replaced with DeepSeek deepseek-v4-pro (thinking enabled), cross-family from OpenAI writer.',
      },
      {
        role: 'answer_llm',
        specModelId: 'Qwen/Qwen3.5-9B',
        specParamBillions: 9,
        activeBackend: 'openai',
        activeModelId: 'gpt-4.1-mini',
        reason: 'Independent OpenAI answer_llm.',
      },
      {
        role: 'judge_llm',
        specModelId: 'Qwen/Qwen3.6-27B',
        specParamBillions: 27,
        activeBackend: 'openai',
        activeModelId: 'gpt-4.1',
        reason: 'Independent OpenAI gpt-4.1 offline judge (requires live OPENAI_API_KEY; fails loud if expired).',
      },
    ],
    roles: {
      router_llm: {
        role: 'router_llm',
        backend: 'deepseek',
        modelId: 'deepseek-flash',
        modelRevision: 'deepseek-api:deepseek-flash:nothink',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 1024,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.14,
        outputCostPerMillionUsd: 0.28,
        estimatedLatencyMs: 650,
        estimatedErrorRisk: 0.08,
      },
      writer_llm: {
        role: 'writer_llm',
        backend: 'openai',
        modelId: 'gpt-4.1-mini',
        modelRevision: 'openai-api:gpt-4.1-mini',
        baseUrl: DEFAULT_OPENAI_BASE_URL,
        contextLimitTokens: 128000,
        maxOutputTokens: 2048,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.4,
        outputCostPerMillionUsd: 1.6,
        estimatedLatencyMs: 900,
        estimatedErrorRisk: 0.04,
      },
      resolver_llm: {
        role: 'resolver_llm',
        backend: 'deepseek',
        modelId: 'deepseek-v4-pro',
        modelRevision: 'deepseek-api:deepseek-v4-pro:thinking',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.55,
        outputCostPerMillionUsd: 2.19,
        estimatedLatencyMs: 2500,
        estimatedErrorRisk: 0.015,
      },
      answer_llm: {
        role: 'answer_llm',
        backend: 'openai',
        modelId: 'gpt-4.1-mini',
        modelRevision: 'openai-api:gpt-4.1-mini',
        baseUrl: DEFAULT_OPENAI_BASE_URL,
        contextLimitTokens: 128000,
        maxOutputTokens: 2048,
        temperature: 0.2,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.4,
        outputCostPerMillionUsd: 1.6,
        estimatedLatencyMs: 900,
        estimatedErrorRisk: 0.05,
      },
      judge_llm: {
        role: 'judge_llm',
        backend: 'openai',
        modelId: 'gpt-4.1',
        modelRevision: 'openai-api:gpt-4.1',
        baseUrl: DEFAULT_OPENAI_BASE_URL,
        contextLimitTokens: 128000,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 2.0,
        outputCostPerMillionUsd: 8.0,
        estimatedLatencyMs: 1800,
        estimatedErrorRisk: 0.015,
      },
      ...buildLocal06bSupportRoles(DEFAULT_LOCAL_WORKER_URL),
    },
  },

  api_gemini_balanced_local_light: {
    profileId: asModelProfileId('api_gemini_balanced_local_light'),
    name: 'api_gemini_balanced_local_light',
    description:
      'Balanced live Gemini Flash + lightweight local <=3B profile: >3B LLM roles replaced transparently with balanced Gemini Flash models (gemini-3.5-flash-lite for router/answer, gemini-3.5-flash thinkingBudget=0 for writer, gemini-3.5-flash thinking for resolver, distinct gemini-3.8-flash for judge); local retrieval uses Qwen3-Embedding-0.6B + fast BAAI/bge-reranker-v2-m3 (22ms p50 on M5) + mDeBERTa-v3 NLI.',
    isSpecVerbatimReference: false,
    embeddingSpace: QWEN3_06B_SPACE,
    requirePinnedRevisions: true,
    replacements: [
      {
        role: 'router_llm',
        specModelId: 'Qwen/Qwen3-4B-Instruct-2507',
        specParamBillions: 4,
        activeBackend: 'gemini',
        activeModelId: 'gemini-3.5-flash-lite',
        reason: 'Spec >3B router replaced with fast non-thinking Gemini 3.5 Flash-Lite as explicit balanced profile decision.',
      },
      {
        role: 'writer_llm',
        specModelId: 'Qwen/Qwen3.5-9B',
        specParamBillions: 9,
        activeBackend: 'gemini',
        activeModelId: 'gemini-3.5-flash',
        reason: 'Spec >3B writer replaced with Gemini 3.5 Flash (thinkingBudget=0, strict responseSchema) as explicit balanced profile decision.',
      },
      {
        role: 'resolver_llm',
        specModelId: 'Qwen/Qwen3.6-27B',
        specParamBillions: 27,
        activeBackend: 'gemini',
        activeModelId: 'gemini-3.5-flash',
        reason: 'Spec >3B resolver replaced with Gemini 3.5 Flash with thinking enabled for conflict and temporal reasoning.',
      },
      {
        role: 'answer_llm',
        specModelId: 'Qwen/Qwen3.5-9B',
        specParamBillions: 9,
        activeBackend: 'gemini',
        activeModelId: 'gemini-3.5-flash-lite',
        reason: 'Independent balanced answer_llm on Gemini 3.5 Flash-Lite kept separate from writer/resolver/judge.',
      },
      {
        role: 'judge_llm',
        specModelId: 'Qwen/Qwen3.6-27B',
        specParamBillions: 27,
        activeBackend: 'gemini',
        activeModelId: 'gemini-3.8-flash',
        reason: 'Independent offline judge_llm on Gemini 3.8 Flash (distinct from answer_llm and writer_llm), paired with executable/gold checks.',
      },
      {
        role: 'reranker_text',
        specModelId: 'Qwen/Qwen3-Reranker-0.6B',
        specParamBillions: 0.6,
        activeBackend: 'local_worker',
        activeModelId: 'BAAI/bge-reranker-v2-m3',
        reason: 'Fast cross-encoder baseline (~22ms p50 vs ~311ms on Apple M5 MPS); Qwen3-Reranker-0.6B remains available on the same worker.',
      },
    ],
    roles: {
      router_llm: {
        role: 'router_llm',
        backend: 'gemini',
        modelId: 'gemini-3.5-flash-lite',
        modelRevision: 'gemini-api:gemini-3.5-flash-lite',
        baseUrl: DEFAULT_GEMINI_BASE_URL,
        contextLimitTokens: 1_000_000,
        maxOutputTokens: 1024,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.1,
        outputCostPerMillionUsd: 0.4,
        estimatedLatencyMs: 650,
        estimatedErrorRisk: 0.06,
      },
      writer_llm: {
        role: 'writer_llm',
        backend: 'gemini',
        modelId: 'gemini-3.5-flash',
        modelRevision: 'gemini-api:gemini-3.5-flash:nothink',
        baseUrl: DEFAULT_GEMINI_BASE_URL,
        contextLimitTokens: 1_000_000,
        maxOutputTokens: 2048,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.3,
        outputCostPerMillionUsd: 2.5,
        estimatedLatencyMs: 900,
        estimatedErrorRisk: 0.035,
      },
      resolver_llm: {
        role: 'resolver_llm',
        backend: 'gemini',
        modelId: 'gemini-3.5-flash',
        modelRevision: 'gemini-api:gemini-3.5-flash:thinking',
        baseUrl: DEFAULT_GEMINI_BASE_URL,
        contextLimitTokens: 1_000_000,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.3,
        outputCostPerMillionUsd: 2.5,
        estimatedLatencyMs: 1800,
        estimatedErrorRisk: 0.018,
      },
      answer_llm: {
        role: 'answer_llm',
        backend: 'gemini',
        modelId: 'gemini-3.5-flash-lite',
        modelRevision: 'gemini-api:gemini-3.5-flash-lite',
        baseUrl: DEFAULT_GEMINI_BASE_URL,
        contextLimitTokens: 1_000_000,
        maxOutputTokens: 2048,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.1,
        outputCostPerMillionUsd: 0.4,
        estimatedLatencyMs: 700,
        estimatedErrorRisk: 0.05,
      },
      judge_llm: {
        role: 'judge_llm',
        backend: 'gemini',
        modelId: 'gemini-3.8-flash',
        modelRevision: 'gemini-api:gemini-3.8-flash',
        baseUrl: DEFAULT_GEMINI_BASE_URL,
        contextLimitTokens: 1_000_000,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.3,
        outputCostPerMillionUsd: 2.5,
        estimatedLatencyMs: 2800,
        estimatedErrorRisk: 0.012,
      },
      embedding_text: buildLocal06bSupportRoles(DEFAULT_LOCAL_WORKER_URL).embedding_text,
      reranker_text: {
        role: 'reranker_text',
        backend: 'local_worker',
        modelId: 'BAAI/bge-reranker-v2-m3',
        modelRevision: PINNED_LOCAL_MODEL_REVISIONS['BAAI/bge-reranker-v2-m3'] ?? UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_LOCAL_WORKER_URL,
        contextLimitTokens: 2048,
        maxOutputTokens: 0,
        temperature: 0,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: false,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 25,
        estimatedErrorRisk: 0.03,
      },
      nli_triage: buildLocal06bSupportRoles(DEFAULT_LOCAL_WORKER_URL).nli_triage,
    },
  },

  orsus_desktop_embedded_default: {
    profileId: asModelProfileId('orsus_desktop_embedded_default'),
    name: 'orsus_desktop_embedded_default',
    description:
      'Release-ready default Orsus desktop/web profile: zero hardcoded API keys, zero Docker, zero Python required. Generative calls bind to Orsus existing ctx.llm settings; retrieval defaults to Tier 0 instant zero-download lexical/BM25+subword with optional Tier 1 compact local GGUF pack via OrsusLocalModelManager.',
    isSpecVerbatimReference: false,
    embeddingSpace: QWEN3_06B_SPACE,
    requirePinnedRevisions: true,
    replacements: [
      {
        role: 'embedding_text',
        specModelId: 'Qwen/Qwen3-Embedding-0.6B',
        specParamBillions: 0.6,
        activeBackend: 'llamacpp',
        activeModelId: 'Qwen3-Embedding-0.6B-Q8_0.gguf',
        reason: 'Optional Tier 1 compact local GGUF embedding managed by OrsusLocalModelManager (zero Python/Docker; defaults to Tier 0 zero-download lexical until user enables pack).',
      },
    ],
    roles: {
      embedding_text: {
        role: 'embedding_text',
        backend: 'llamacpp',
        modelId: 'Qwen3-Embedding-0.6B-Q8_0.gguf',
        modelRevision: '370f27d7550e0def9b39c1f16d3fbaa13aa67728',
        baseUrl: DEFAULT_LLAMACPP_BASE_URL,
        contextLimitTokens: 2048,
        maxOutputTokens: 0,
        temperature: 0,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: false,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 90,
        estimatedErrorRisk: 0.025,
      },
      reranker_text: {
        role: 'reranker_text',
        backend: 'llamacpp',
        modelId: 'bge-reranker-v2-m3-Q4_0.gguf',
        modelRevision: '3093af03b1a635e67b084b1d8c03c5f5e020fd05',
        baseUrl: DEFAULT_LLAMACPP_BASE_URL,
        contextLimitTokens: 2048,
        maxOutputTokens: 0,
        temperature: 0,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: false,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 25,
        estimatedErrorRisk: 0.02,
      },
    },
  },

  comparison_bge_m3: {
    profileId: asModelProfileId('comparison_bge_m3'),
    name: 'comparison_bge_m3',
    description:
      'Comparison baseline using BAAI/bge-m3 (1024-dim CLS pooling, NO query instruction, optional learned lexical sparse) and BAAI/bge-reranker-v2-m3 in an isolated embedding_space_id.',
    isSpecVerbatimReference: false,
    embeddingSpace: BGE_M3_SPACE,
    requirePinnedRevisions: true,
    replacements: [
      {
        role: 'embedding_text',
        specModelId: 'Qwen/Qwen3-Embedding-0.6B',
        specParamBillions: 0.6,
        activeBackend: 'local_worker',
        activeModelId: 'BAAI/bge-m3',
        reason: 'Spec Section 9.3.2 comparison baseline with separate embedding_space_id and no query instruction [M06].',
      },
      {
        role: 'reranker_text',
        specModelId: 'Qwen/Qwen3-Reranker-0.6B',
        specParamBillions: 0.6,
        activeBackend: 'local_worker',
        activeModelId: 'BAAI/bge-reranker-v2-m3',
        reason: 'Spec Section 9.4.1 multilingual cross-encoder comparison baseline [M07].',
      },
    ],
    roles: {
      router_llm: {
        role: 'router_llm',
        backend: 'deepseek',
        modelId: 'deepseek-flash',
        modelRevision: 'deepseek-api:deepseek-flash:nothink',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 1024,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.14,
        outputCostPerMillionUsd: 0.28,
        estimatedLatencyMs: 650,
        estimatedErrorRisk: 0.08,
      },
      writer_llm: {
        role: 'writer_llm',
        backend: 'deepseek',
        modelId: 'deepseek-v4-pro',
        modelRevision: 'deepseek-api:deepseek-v4-pro:nothink',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 2048,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.55,
        outputCostPerMillionUsd: 2.19,
        estimatedLatencyMs: 1100,
        estimatedErrorRisk: 0.04,
      },
      resolver_llm: {
        role: 'resolver_llm',
        backend: 'deepseek',
        modelId: 'deepseek-v4-pro',
        modelRevision: 'deepseek-api:deepseek-v4-pro:thinking',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.55,
        outputCostPerMillionUsd: 2.19,
        estimatedLatencyMs: 2500,
        estimatedErrorRisk: 0.015,
      },
      embedding_text: {
        role: 'embedding_text',
        backend: 'local_worker',
        modelId: 'BAAI/bge-m3',
        modelRevision: PINNED_LOCAL_MODEL_REVISIONS['BAAI/bge-m3'] ?? UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_LOCAL_WORKER_URL,
        contextLimitTokens: 2048,
        maxOutputTokens: 0,
        temperature: 0,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: false,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 75,
        estimatedErrorRisk: 0.025,
      },
      reranker_text: {
        role: 'reranker_text',
        backend: 'local_worker',
        modelId: 'BAAI/bge-reranker-v2-m3',
        modelRevision: PINNED_LOCAL_MODEL_REVISIONS['BAAI/bge-reranker-v2-m3'] ?? UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_LOCAL_WORKER_URL,
        contextLimitTokens: 2048,
        maxOutputTokens: 0,
        temperature: 0,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: false,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 160,
        estimatedErrorRisk: 0.035,
      },
      nli_triage: buildLocal06bSupportRoles(DEFAULT_LOCAL_WORKER_URL).nli_triage,
    },
  },

  vllm_cluster: {
    profileId: asModelProfileId('vllm_cluster'),
    name: 'vllm_cluster',
    description:
      'Self-hosted GPU cluster using vLLM /v1/chat/completions (response_format JSON Schema + chat_template_kwargs), /v1/embeddings pooling runner, and dedicated /score or local worker reranker.',
    isSpecVerbatimReference: false,
    embeddingSpace: QWEN3_06B_SPACE,
    requirePinnedRevisions: true,
    replacements: [],
    roles: {
      router_llm: {
        role: 'router_llm',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3-4B-Instruct-2507',
        modelRevision: 'vllm-cluster-pin',
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 8192,
        maxOutputTokens: 1024,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 300,
        estimatedErrorRisk: 0.1,
      },
      writer_llm: {
        role: 'writer_llm',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3.5-9B',
        modelRevision: 'vllm-cluster-pin',
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 8192,
        maxOutputTokens: 2048,
        temperature: 0.2,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 850,
        estimatedErrorRisk: 0.05,
      },
      resolver_llm: {
        role: 'resolver_llm',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3.6-27B',
        modelRevision: 'vllm-cluster-pin',
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 16384,
        maxOutputTokens: 2048,
        temperature: 0.1,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 2200,
        estimatedErrorRisk: 0.02,
      },
      embedding_text: {
        role: 'embedding_text',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3-Embedding-0.6B',
        modelRevision: PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Embedding-0.6B'] ?? UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 2048,
        maxOutputTokens: 0,
        temperature: 0,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: false,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 40,
        estimatedErrorRisk: 0.02,
      },
      reranker_text: {
        role: 'reranker_text',
        backend: 'vllm',
        modelId: 'Qwen/Qwen3-Reranker-0.6B',
        modelRevision: PINNED_LOCAL_MODEL_REVISIONS['Qwen/Qwen3-Reranker-0.6B'] ?? UNPINNED_REVISION_PLACEHOLDER,
        baseUrl: DEFAULT_VLLM_BASE_URL,
        contextLimitTokens: 2048,
        maxOutputTokens: 0,
        temperature: 0,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: false,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 90,
        estimatedErrorRisk: 0.03,
      },
      nli_triage: buildLocal06bSupportRoles(DEFAULT_LOCAL_WORKER_URL).nli_triage,
    },
  },

  llamacpp_cross_platform: {
    profileId: asModelProfileId('llamacpp_cross_platform'),
    name: 'llamacpp_cross_platform',
    description:
      'Cross-platform self-hosted llama.cpp server profile portable across win32/darwin/linux x x64/arm64 (Metal/CUDA/Vulkan/CPU) paired with local <=3B model worker.',
    isSpecVerbatimReference: false,
    embeddingSpace: QWEN3_06B_SPACE,
    requirePinnedRevisions: true,
    replacements: [
      {
        role: 'router_llm',
        specModelId: 'Qwen/Qwen3-4B-Instruct-2507',
        specParamBillions: 4,
        activeBackend: 'llamacpp',
        activeModelId: 'qwen3-4b-instruct-2507-q4_k_m',
        reason: 'Quantized GGUF execution via portable llama-server across 6 OS x Arch targets.',
      },
      {
        role: 'writer_llm',
        specModelId: 'Qwen/Qwen3.5-9B',
        specParamBillions: 9,
        activeBackend: 'llamacpp',
        activeModelId: 'qwen3.5-9b-q4_k_m',
        reason: 'Quantized GGUF execution via portable llama-server across 6 OS x Arch targets.',
      },
    ],
    roles: {
      router_llm: {
        role: 'router_llm',
        backend: 'llamacpp',
        modelId: 'qwen3-4b-instruct-2507-q4_k_m',
        modelRevision: 'llamacpp-gguf-local',
        baseUrl: DEFAULT_LLAMACPP_BASE_URL,
        contextLimitTokens: 8192,
        maxOutputTokens: 1024,
        temperature: 0.1,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 800,
        estimatedErrorRisk: 0.12,
      },
      writer_llm: {
        role: 'writer_llm',
        backend: 'llamacpp',
        modelId: 'qwen3.5-9b-q4_k_m',
        modelRevision: 'llamacpp-gguf-local',
        baseUrl: DEFAULT_LLAMACPP_BASE_URL,
        contextLimitTokens: 8192,
        maxOutputTokens: 2048,
        temperature: 0.15,
        thinkingMode: 'disabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0,
        outputCostPerMillionUsd: 0,
        estimatedLatencyMs: 1600,
        estimatedErrorRisk: 0.08,
      },
      resolver_llm: {
        role: 'resolver_llm',
        backend: 'deepseek',
        modelId: 'deepseek-v4-pro',
        modelRevision: 'deepseek-api:deepseek-v4-pro:thinking',
        baseUrl: DEFAULT_DEEPSEEK_BASE_URL,
        contextLimitTokens: 65536,
        maxOutputTokens: 4096,
        temperature: 0,
        thinkingMode: 'enabled',
        supportsStrictJsonSchema: true,
        inputCostPerMillionUsd: 0.55,
        outputCostPerMillionUsd: 2.19,
        estimatedLatencyMs: 2500,
        estimatedErrorRisk: 0.015,
      },
      ...buildLocal06bSupportRoles(DEFAULT_LOCAL_WORKER_URL),
    },
  },
}

/** Optional URL and reranker model overrides applied cleanly when resolving a named profile. */
export interface ProfileUrlOverrides {
  readonly localWorkerUrl?: string
  readonly deepseekBaseUrl?: string
  readonly openaiBaseUrl?: string
  readonly geminiBaseUrl?: string
  readonly vllmBaseUrl?: string
  readonly llamacppBaseUrl?: string
  /** Optional explicit override for the `reranker_text` model ID (e.g. fast `BAAI/bge-reranker-v2-m3` vs `Qwen/Qwen3-Reranker-0.6B`). */
  readonly defaultRerankerModel?: string | undefined
}

const MODEL_ROLE_KEYS: readonly (keyof ModelProfile['roles'])[] = [
  'router_llm',
  'writer_llm',
  'resolver_llm',
  'answer_llm',
  'judge_llm',
  'embedding_text',
  'reranker_text',
  'nli_triage',
  'vl_embedding',
  'vl_reranker',
  'asr',
  'ocr',
] as const

/**
 * Type guard verifying whether an arbitrary string is a registered {@link NamedProfileId}.
 * @param value - candidate profile identifier string.
 * @returns `true` if `value` is a key of {@link MODEL_PROFILES}.
 */
export function isNamedProfileId(value: string): value is NamedProfileId {
  return Object.prototype.hasOwnProperty.call(MODEL_PROFILES, value)
}

/**
 * Resolve a registered {@link ModelProfile} by name, applying explicit base URL and reranker model overrides.
 * @param profileId - named profile identifier.
 * @param overrides - optional endpoint URL and fast reranker overrides for self-hosted/local deployments.
 * @returns resolved immutable ModelProfile.
 */
export function resolveModelProfile(
  profileId: NamedProfileId,
  overrides?: ProfileUrlOverrides,
): ModelProfile {
  const base = MODEL_PROFILES[profileId]
  if (!overrides) return base

  const updatedRoles: Partial<Record<keyof ModelProfile['roles'], NonNullable<ModelProfile['roles'][keyof ModelProfile['roles']]>>> = {}
  for (const roleKey of MODEL_ROLE_KEYS) {
    const binding = base.roles[roleKey]
    if (binding === undefined) continue
    let baseUrl = binding.baseUrl
    if (binding.backend === 'local_worker' && overrides.localWorkerUrl) baseUrl = overrides.localWorkerUrl
    if (binding.backend === 'deepseek' && overrides.deepseekBaseUrl) baseUrl = overrides.deepseekBaseUrl
    if (binding.backend === 'openai' && overrides.openaiBaseUrl) baseUrl = overrides.openaiBaseUrl
    if (binding.backend === 'gemini' && overrides.geminiBaseUrl) baseUrl = overrides.geminiBaseUrl
    if (binding.backend === 'vllm' && overrides.vllmBaseUrl) baseUrl = overrides.vllmBaseUrl
    if (binding.backend === 'llamacpp' && overrides.llamacppBaseUrl) baseUrl = overrides.llamacppBaseUrl
    const modelId =
      roleKey === 'reranker_text' && overrides.defaultRerankerModel !== undefined && overrides.defaultRerankerModel.trim().length > 0
        ? overrides.defaultRerankerModel.trim()
        : binding.modelId
    updatedRoles[roleKey] = { ...binding, baseUrl, modelId }
  }

  return {
    ...base,
    roles: updatedRoles,
  }
}

/**
 * Reject deployment configurations containing unpinned placeholder revisions per Spec Section 9.10.
 * @param profile - resolved model profile to validate.
 * @returns list of deployment violations (empty when safe to deploy).
 */
export function validateProfileForDeployment(profile: ModelProfile): readonly string[] {
  const violations: string[] = []
  if (!profile.requirePinnedRevisions) return violations

  if (
    profile.embeddingSpace.modelRevision === UNPINNED_REVISION_PLACEHOLDER ||
    profile.embeddingSpace.tokenizerRevision === UNPINNED_REVISION_PLACEHOLDER ||
    profile.embeddingSpace.modelRevision === 'main'
  ) {
    violations.push(
      `Profile ${profile.name}: embeddingSpace (${profile.embeddingSpace.modelId}) uses unpinned revision`,
    )
  }

  for (const [role, binding] of Object.entries(profile.roles)) {
    if (
      binding.modelRevision === UNPINNED_REVISION_PLACEHOLDER ||
      binding.modelRevision === 'main' ||
      binding.modelRevision.trim() === ''
    ) {
      violations.push(`Profile ${profile.name}: role ${role} (${binding.modelId}) has unpinned revision`)
    }
  }
  return violations
}

/**
 * Enforce strict embedding space isolation so vectors from different models,
 * revisions, pooling modes, dimensions, or prompt templates are NEVER mixed.
 * @param expected - expected bound EmbeddingSpaceId.
 * @param actual - returned or stored EmbeddingSpaceId.
 * @returns void when identical; throws {@link ModelGatewayError} on mismatch.
 */
export function assertMatchingEmbeddingSpace(
  expected: EmbeddingSpaceId,
  actual: EmbeddingSpaceId,
): void {
  if (expected !== actual) {
    throw new ModelGatewayError(
      'EMBEDDING_SPACE_MISMATCH',
      `Refusing to mix embedding vectors across incompatible spaces: expected ${expected}, received ${actual}`,
      {
        retryable: false,
        details: { expectedSpaceId: expected, actualSpaceId: actual },
      },
    )
  }
}

/** Runtime credentials resolved from process.env and optional `.env` files. */
export interface RuntimeCredentials {
  readonly deepseekApiKey?: string | undefined
  readonly openaiApiKey?: string | undefined
  readonly geminiApiKey?: string | undefined
  readonly vllmApiKey?: string | undefined
  readonly llamacppApiKey?: string | undefined
  readonly localWorkerUrl: string
  readonly deepseekBaseUrl: string
  readonly openaiBaseUrl: string
  readonly geminiBaseUrl: string
  readonly vllmBaseUrl: string
  readonly llamacppBaseUrl: string
}

/**
 * Parse key=value lines from a dotenv file without executing code or logging values.
 * @param content - UTF-8 text of a `.env` file.
 * @returns key-value record.
 */
function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx).trim()
    let val = line.slice(eqIdx + 1).trim()
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1)
    }
    out[key] = val
  }
  return out
}

/**
 * Load runtime API keys and service URLs from environment variables and optional `.env` files.
 * Environment variables always take precedence over file values. Secret values are never logged.
 * @param options - optional candidate `.env` file paths and explicit overrides.
 * @returns sanitized {@link RuntimeCredentials} container.
 */
export function loadRuntimeCredentials(options?: {
  readonly envFilePaths?: readonly string[] | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): RuntimeCredentials {
  const fileValues: Record<string, string> = {}
  const paths = options?.envFilePaths ?? [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), '..', '..', '.env'),
  ]

  for (const candidate of paths) {
    if (!existsSync(candidate)) continue
    try {
      const parsed = parseDotEnv(readFileSync(candidate, 'utf8'))
      for (const [k, v] of Object.entries(parsed)) {
        if (fileValues[k] === undefined && v.length > 0) {
          fileValues[k] = v
        }
      }
    } catch (_readErr) {
      // Ignore unreadable optional .env locations; explicit env vars remain authoritative.
    }
  }

  const activeEnv = options?.env ?? processEnv
  const pick = (name: string): string | undefined => {
    const fromEnv = activeEnv[name]?.trim()
    if (fromEnv && fromEnv.length > 0) return fromEnv
    const fromFile = fileValues[name]?.trim()
    return fromFile && fromFile.length > 0 ? fromFile : undefined
  }

  return {
    deepseekApiKey: pick('DEEPSEEK_API_KEY'),
    openaiApiKey: pick('OPENAI_API_KEY'),
    geminiApiKey: pick('GEMINI_API_KEY'),
    vllmApiKey: pick('VLLM_API_KEY'),
    llamacppApiKey: pick('LLAMACPP_API_KEY'),
    localWorkerUrl: pick('MEMORY_MODEL_WORKER_URL') ?? DEFAULT_LOCAL_WORKER_URL,
    deepseekBaseUrl: pick('DEEPSEEK_BASE_URL') ?? DEFAULT_DEEPSEEK_BASE_URL,
    openaiBaseUrl: pick('OPENAI_BASE_URL') ?? DEFAULT_OPENAI_BASE_URL,
    geminiBaseUrl: pick('GEMINI_BASE_URL') ?? DEFAULT_GEMINI_BASE_URL,
    vllmBaseUrl: pick('VLLM_BASE_URL') ?? DEFAULT_VLLM_BASE_URL,
    llamacppBaseUrl: pick('LLAMACPP_BASE_URL') ?? DEFAULT_LLAMACPP_BASE_URL,
  }
}
