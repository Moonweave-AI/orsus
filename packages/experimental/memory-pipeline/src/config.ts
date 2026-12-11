/**
 * Unified Orsus Memory v3 operational configuration resolver and validator.
 * Contains strictly operational structural/resource bounds (zero arithmetic semantic gates,
 * zero legacy profile sprawl, zero degraded non-LLM fallback modes).
 * Unknown configuration keys fail loudly at load time with `UNKNOWN_CONFIG_KEY`.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/config
 */

import { MemoryPipelineError } from './errors.ts'
import type { PipelineConfig } from './types.ts'

/** Pinned default embedding space identifier shared across storage and model runtimes. */
export const DEFAULT_EMBEDDING_SPACE_ID =
  'emb-qwen-qwen3-embedding-0.6b-r97b0c614be4d-d1024-last_valid_token-ab1a3beade'

/** Canonical unified operational defaults for Orsus Memory v3 (`Retain -> Reflect -> Recall -> Compose`). */
export const DEFAULT_PIPELINE_CONFIG: PipelineConfig = {
  schema_version: 'memory-system.v3',
  pipeline_version: 'pipeline.v3',
  retain: {
    window_target_tokens: 1600,
    window_max_tokens: 3000,
    max_retain_concurrency: 4,
    related_facts_top_k: 15,
    max_observation_bytes: 512 * 1024,
    working_state_max_recent: 24,
    working_state_max_constraints: 32,
    working_state_max_pending: 32,
    working_state_max_unresolved: 16,
  },
  reflect: {
    min_new_facts: 6,
    entity_min_facts: 3,
    max_entity_models_per_run: 8,
  },
  recall: {
    candidate_per_branch: 60,
    rrf_k: 60,
    rerank_candidates: 36,
    rerank_max_item_tokens: 1500,
    reranker_model: 'BAAI/bge-reranker-v2-m3',
    max_recall_rounds: 3,
    max_context_tokens: 6000,
    graph_max_hops: 2,
    graph_max_nodes: 80,
  },
  runtime: {
    embedding_space_id: DEFAULT_EMBEDDING_SPACE_ID,
    embedding_dim: 1024,
    llm_deadline_ms: 45_000,
    rerank_deadline_ms: 15_000,
    retain_max_output_tokens: 8192,
    reflect_max_output_tokens: 4096,
    recall_max_output_tokens: 1024,
  },
  maintenance: {
    max_replay_jobs_per_run: 25,
    max_replay_token_budget: 32_000,
    archive_inactive_days: 90,
  },
}

const TOP_LEVEL_KEYS = new Set([
  'schema_version',
  'pipeline_version',
  'retain',
  'reflect',
  'recall',
  'runtime',
  'maintenance',
])

const NESTED_ALLOWED_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  retain: new Set([
    'window_target_tokens',
    'window_max_tokens',
    'max_retain_concurrency',
    'related_facts_top_k',
    'max_observation_bytes',
    'working_state_max_recent',
    'working_state_max_constraints',
    'working_state_max_pending',
    'working_state_max_unresolved',
  ]),
  reflect: new Set([
    'min_new_facts',
    'entity_min_facts',
    'max_entity_models_per_run',
  ]),
  recall: new Set([
    'candidate_per_branch',
    'rrf_k',
    'rerank_candidates',
    'rerank_max_item_tokens',
    'reranker_model',
    'max_recall_rounds',
    'max_context_tokens',
    'graph_max_hops',
    'graph_max_nodes',
  ]),
  runtime: new Set([
    'embedding_space_id',
    'embedding_dim',
    'llm_deadline_ms',
    'rerank_deadline_ms',
    'retain_max_output_tokens',
    'reflect_max_output_tokens',
    'recall_max_output_tokens',
  ]),
  maintenance: new Set([
    'max_replay_jobs_per_run',
    'max_replay_token_budget',
    'archive_inactive_days',
  ]),
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertPositiveInteger(value: number, fieldName: string, minValue = 1): void {
  if (!Number.isInteger(value) || value < minValue) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `${fieldName} must be an integer >= ${String(minValue)}`,
      details: { field: fieldName, value },
    })
  }
}

/**
 * Resolve and strictly validate a unified v3 {@link PipelineConfig} with optional overrides.
 * Rejects any unrecognized configuration field with `UNKNOWN_CONFIG_KEY`.
 * @param overrides - optional raw configuration overrides keyed by operational section.
 * @returns validated immutable {@link PipelineConfig}.
 * @throws {MemoryPipelineError} when any unknown field or invalid numeric bound is encountered.
 */
export function resolvePipelineConfig(
  overrides?: PipelineConfig | Readonly<Record<string, unknown>>,
): PipelineConfig {
  if (overrides === undefined) return DEFAULT_PIPELINE_CONFIG

  const raw: Record<string, unknown> = Object.fromEntries(Object.entries(overrides))
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      throw new MemoryPipelineError({
        code: 'UNKNOWN_CONFIG_KEY',
        message: `Unrecognized pipeline config key "${key}"`,
        details: { key },
      })
    }
    const allowed = NESTED_ALLOWED_KEYS[key]
    const nested = raw[key]
    if (allowed !== undefined && nested !== undefined) {
      if (!isPlainRecord(nested)) {
        throw new MemoryPipelineError({
          code: 'VALIDATION_FAILED',
          message: `Config section "${key}" must be an object`,
          details: { section: key },
        })
      }
      for (const subKey of Object.keys(nested)) {
        if (!allowed.has(subKey)) {
          throw new MemoryPipelineError({
            code: 'UNKNOWN_CONFIG_KEY',
            message: `Unrecognized pipeline config key "${key}.${subKey}"`,
            details: { section: key, key: subKey },
          })
        }
      }
    }
  }

  const retainRaw = isPlainRecord(raw['retain']) ? raw['retain'] : {}
  const reflectRaw = isPlainRecord(raw['reflect']) ? raw['reflect'] : {}
  const recallRaw = isPlainRecord(raw['recall']) ? raw['recall'] : {}
  const runtimeRaw = isPlainRecord(raw['runtime']) ? raw['runtime'] : {}
  const maintRaw = isPlainRecord(raw['maintenance']) ? raw['maintenance'] : {}

  const rrfKRaw = recallRaw['rrf_k']
  if (rrfKRaw !== undefined && rrfKRaw !== 30 && rrfKRaw !== 60) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `recall.rrf_k must be 30 or 60 (got ${JSON.stringify(rrfKRaw)})`,
    })
  }

  const merged: PipelineConfig = {
    schema_version: 'memory-system.v3',
    pipeline_version: 'pipeline.v3',
    retain: { ...DEFAULT_PIPELINE_CONFIG.retain, ...retainRaw },
    reflect: { ...DEFAULT_PIPELINE_CONFIG.reflect, ...reflectRaw },
    recall: { ...DEFAULT_PIPELINE_CONFIG.recall, ...recallRaw },
    runtime: { ...DEFAULT_PIPELINE_CONFIG.runtime, ...runtimeRaw },
    maintenance: { ...DEFAULT_PIPELINE_CONFIG.maintenance, ...maintRaw },
  }

  assertPositiveInteger(merged.retain.window_target_tokens, 'retain.window_target_tokens', 32)
  assertPositiveInteger(merged.retain.window_max_tokens, 'retain.window_max_tokens', merged.retain.window_target_tokens)
  assertPositiveInteger(merged.retain.max_retain_concurrency, 'retain.max_retain_concurrency', 1)
  assertPositiveInteger(merged.retain.related_facts_top_k, 'retain.related_facts_top_k', 0)
  assertPositiveInteger(merged.retain.max_observation_bytes, 'retain.max_observation_bytes', 256)
  assertPositiveInteger(merged.reflect.min_new_facts, 'reflect.min_new_facts', 1)
  assertPositiveInteger(merged.reflect.entity_min_facts, 'reflect.entity_min_facts', 1)
  assertPositiveInteger(merged.reflect.max_entity_models_per_run, 'reflect.max_entity_models_per_run', 1)
  assertPositiveInteger(merged.recall.candidate_per_branch, 'recall.candidate_per_branch', 1)
  assertPositiveInteger(merged.recall.rerank_candidates, 'recall.rerank_candidates', 1)
  assertPositiveInteger(merged.recall.rerank_max_item_tokens, 'recall.rerank_max_item_tokens', 32)
  assertPositiveInteger(merged.recall.max_recall_rounds, 'recall.max_recall_rounds', 1)
  assertPositiveInteger(merged.recall.max_context_tokens, 'recall.max_context_tokens', 128)
  assertPositiveInteger(merged.recall.graph_max_hops, 'recall.graph_max_hops', 1)
  assertPositiveInteger(merged.recall.graph_max_nodes, 'recall.graph_max_nodes', 1)
  assertPositiveInteger(merged.runtime.embedding_dim, 'runtime.embedding_dim', 8)
  assertPositiveInteger(merged.runtime.llm_deadline_ms, 'runtime.llm_deadline_ms', 100)
  assertPositiveInteger(merged.runtime.rerank_deadline_ms, 'runtime.rerank_deadline_ms', 100)
  assertPositiveInteger(merged.runtime.retain_max_output_tokens, 'runtime.retain_max_output_tokens', 128)
  assertPositiveInteger(merged.runtime.reflect_max_output_tokens, 'runtime.reflect_max_output_tokens', 128)
  assertPositiveInteger(merged.runtime.recall_max_output_tokens, 'runtime.recall_max_output_tokens', 64)

  if (merged.runtime.embedding_space_id.trim().length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'runtime.embedding_space_id must be a non-empty string',
    })
  }
  if (merged.recall.reranker_model.trim().length === 0) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'recall.reranker_model must be a non-empty string',
    })
  }

  return merged
}
