/**
 * Resolve and validate Orsus Memory deployment settings, including model resources and reader budgets.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/config
 */

import { MemoryPipelineError } from './errors.ts'
import type { PipelineConfig } from './types.ts'

/** Pinned default embedding space identifier shared across storage and model runtimes. */
export const DEFAULT_EMBEDDING_SPACE_ID =
  'emb-qwen-qwen3-embedding-0.6b-r97b0c614be4d-d1024-last_valid_token-ab1a3beade'

/** Default settings for the Orsus Memory pipeline. */
export const DEFAULT_PIPELINE_CONFIG: PipelineConfig = {
  schema_version: 'memory-system.v3',
  pipeline_version: 'pipeline.v9',
  retain: {
    window_target_tokens: 6000,
    window_max_tokens: 12000,
    max_parallel_windows: 8,
    recent_context_units: 8,
    window_max_spans: 64,
    flush_observation_page_size: 5000,
    session_hint_capacity: 256,
    worker_observation_page_size: 64,
    worker_poll_ms: 1_000,
    worker_lease_ms: 300_000,
    worker_retry_ms: 30_000,
    idle_flush_ms: 30_000,
    resume_session_limit: 20,
    flush_deadline_ms: 30_000,
    passage_target_tokens: 768,
    passage_max_tokens: 1024,
    source_span_max_codepoints: 8192,
    working_goal_max_chars: 240,
    working_constraint_max_chars: 400,
    working_unresolved_max_chars: 300,
    working_action_max_chars: 200,
    max_observation_bytes: 512 * 1024,
    working_state_max_recent: 24,
    working_state_max_constraints: 32,
    working_state_max_pending: 32,
    working_state_max_unresolved: 16,
    synthesis_enabled: true,
    synthesis_context_turns: 2,
    reconcile_batch_max_input_tokens: 8000,
    reconcile_subject_fact_limit: 120,
    reconcile_candidates_per_search: 6,
  },
  reflect: {
    active_fact_limit: 400,
    existing_models_per_kind_limit: 100,
    memcell_lookup_limit: 64,
    prompt_fact_limit: 60,
    prompt_memcell_limit: 12,
    prompt_memcell_excerpt_chars: 600,
    environment_observation_limit: 500,
    max_entity_models_per_run: 8,
    max_topic_models_per_run: 6,
    session_scenes_enabled: true,
    scene_prompt_max_tokens: 8_192,
    scene_cue_max_tokens: 384,
    consolidation_trigger_tokens: 24000,
    community_max_input_tokens: 16000,
  },
  recall: {
    update_chain_fact_limit: 12,
    mental_model_candidate_limit: 20,
    candidate_per_branch: 60,
    rrf_k: 60,
    reader_tokenizer: 'model_port',
    rerank_candidates: 96,
    max_returned_candidates: 160,
    rerank_max_item_tokens: 1500,
    max_context_tokens: 48_000,
    max_retrieval_model_tokens: 48_000,
    graph_max_hops: 2,
    graph_max_nodes: 120,
    source_neighbor_radius: 2,
    local_window_max_tokens: 420,
    bridge_subquery_max_entities: 8,
    ppr_damping: 0.5,
    ppr_query_temperature: 0.15,
    ppr_max_iterations: 50,
    ppr_tolerance: 1e-6,
    ppr_graph_max_facts: 2000,
    ppr_fact_seed_count: 16,
    ppr_entity_seed_count: 16,
    ppr_synonymy_max_neighbors: 3,
    ppr_synonymy_max_entities: 64,
    ppr_graph_max_passages: 2000,
    max_gap_rounds: 3,
    max_gap_queries_per_round: 2,
    submodular_facet_count: 64,
    submodular_cost_exponent: 0.5,
  },
  runtime: {
    embedding_space_id: DEFAULT_EMBEDDING_SPACE_ID,
    embedding_dim: 1024,
    llm_deadline_ms: 180_000,
    rerank_deadline_ms: 15_000,
    retain_max_output_tokens: 8192,
    writer_diagnostic_max_rows: 64,
    reflect_max_output_tokens: 8192,
    transient_retry_attempts: 3,
    transient_retry_base_ms: 1000,
    invalid_answer_limit: 5,
    model_requests_per_hour: 1200,
    model_tokens_per_hour: 10_000_000,
    storage_queue_limit: 2048,
    storage_call_timeout_ms: 60_000,
  },
  maintenance: {
    max_replay_jobs_per_run: 25,
    max_replay_token_budget: 32_000,
    archive_inactive_days: 90,
  },
}

type SectionName = Exclude<keyof PipelineConfig, 'schema_version' | 'pipeline_version'>
type ScalarConfig = Readonly<Record<string, string | number | boolean>>
type NumberBound = number | 'open_unit_interval' | 'closed_unit_interval' | 'positive_float'
type NumericField<T> = { [K in keyof T]-?: T[K] extends number ? K : never }[keyof T]

// All unspecified numeric fields are positive safe integers.
const NUMBER_BOUNDS = {
  retain: {
    window_target_tokens: 32,
    max_parallel_windows: 1,
    recent_context_units: 0,
    max_observation_bytes: 256,
    synthesis_context_turns: 0,
    idle_flush_ms: 0,
    resume_session_limit: 0,
    flush_deadline_ms: 100,
  },
  reflect: {
    consolidation_trigger_tokens: 1,
    community_max_input_tokens: 128,
  },
  recall: {
    max_retrieval_model_tokens: 0,
    source_neighbor_radius: 0,
    local_window_max_tokens: 32,
    bridge_subquery_max_entities: 0,
    rerank_max_item_tokens: 32,
    max_context_tokens: 128,
    ppr_damping: 'open_unit_interval',
    ppr_query_temperature: 'positive_float',
    ppr_tolerance: 'open_unit_interval',
    ppr_synonymy_max_neighbors: 0,
    max_gap_rounds: 0,
    max_gap_queries_per_round: 0,
    submodular_facet_count: 1,
    submodular_cost_exponent: 'closed_unit_interval',
  },
  runtime: {
    embedding_dim: 8,
    llm_deadline_ms: 100,
    rerank_deadline_ms: 100,
    storage_call_timeout_ms: 100,
    retain_max_output_tokens: 128,
    reflect_max_output_tokens: 128,
    transient_retry_attempts: 0,
    transient_retry_base_ms: 1,
  },
  maintenance: {},
} satisfies { [S in SectionName]: Partial<Record<NumericField<PipelineConfig[S]>, NumberBound>> }

function readOverrides(value: unknown, section?: SectionName): Readonly<Record<string, unknown>> {
  if (value === undefined) return {}
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return Object.fromEntries<unknown>(Object.entries(value))
  }
  throw new MemoryPipelineError({
    code: 'VALIDATION_FAILED',
    message: section === undefined ? 'Pipeline config must be an object' : `Config section "${section}" must be an object`,
    ...(section === undefined ? {} : { details: { section } }),
  })
}

function assertPositiveInteger(value: unknown, field: string, min = 1): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `${field} must be an integer >= ${String(min)}`,
      details: { field, value },
    })
  }
}

function validateNumber(value: unknown, field: string, bound: NumberBound = 1): void {
  if (typeof bound === 'number') {
    assertPositiveInteger(value, field, bound)
    return
  }
  if (bound === 'positive_float') {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `${field} must be a positive finite number`,
      details: { field, value },
    })
  }
  if (bound === 'closed_unit_interval') {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) return
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: `${field} must be a finite number in [0, 1]`,
      details: { field, value },
    })
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1) return
  throw new MemoryPipelineError({
    code: 'VALIDATION_FAILED',
    message: `${field} must be a finite number in (0, 1)`,
    details: { field, value },
  })
}

function ownValue(record: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function resolveSection<S extends SectionName>(
  section: S,
  patch: Readonly<Record<string, unknown>>,
): PipelineConfig[S] {
  const defaults = DEFAULT_PIPELINE_CONFIG[section]
  const defaultFields: ScalarConfig = defaults
  const bounds: Readonly<Record<string, NumberBound | undefined>> = NUMBER_BOUNDS[section]
  for (const [key, value] of Object.entries(patch)) {
    const field = `${section}.${key}`
    if (!Object.hasOwn(defaults, key)) {
      throw new MemoryPipelineError({
        code: 'UNKNOWN_CONFIG_KEY',
        message: `Unrecognized pipeline config key "${field}"`,
        details: { section, key },
      })
    }
    const original = defaultFields[key]
    if (typeof original === 'number') {
      validateNumber(value, field, Object.hasOwn(bounds, key) ? bounds[key] : undefined)
    } else if (typeof original === 'boolean') {
      if (typeof value !== 'boolean') {
        throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `${field} must be boolean`, details: { field, value } })
      }
    } else if (typeof value !== 'string' || value.trim().length === 0) {
      throw new MemoryPipelineError({ code: 'VALIDATION_FAILED', message: `${field} must be a non-empty string`, details: { field, value } })
    }
  }
  return { ...defaults, ...patch }
}

function resolveRecall(patch: Readonly<Record<string, unknown>>): PipelineConfig['recall'] {
  const recall = resolveSection('recall', patch)
  const tokenizer = patch['reader_tokenizer']
  if (tokenizer !== undefined && tokenizer !== 'model_port' && tokenizer !== 'o200k_base') {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'recall.reader_tokenizer must be model_port or o200k_base',
    })
  }
  const maxReturned = Object.hasOwn(patch, 'max_returned_candidates')
    ? Math.max(recall.rerank_candidates, recall.max_returned_candidates)
    : Object.hasOwn(patch, 'rerank_candidates') && recall.rerank_candidates < DEFAULT_PIPELINE_CONFIG.recall.rerank_candidates
      ? recall.rerank_candidates
      : Math.max(recall.rerank_candidates, recall.max_returned_candidates)
  return { ...recall, max_returned_candidates: maxReturned }
}

function resolveRetain(patch: Readonly<Record<string, unknown>>): PipelineConfig['retain'] {
  const retain = resolveSection('retain', patch)
  // Small batches configured before passage retrieval may use the older batch limits.
  const passageMax = Object.hasOwn(patch, 'passage_max_tokens')
    ? retain.passage_max_tokens
    : Math.min(retain.window_max_tokens, retain.passage_max_tokens)
  const passageTarget = Object.hasOwn(patch, 'passage_target_tokens')
    ? retain.passage_target_tokens
    : Math.min(passageMax, retain.passage_target_tokens)

  assertPositiveInteger(retain.window_max_tokens, 'retain.window_max_tokens', retain.window_target_tokens)
  assertPositiveInteger(passageTarget, 'retain.passage_target_tokens', 32)
  assertPositiveInteger(passageMax, 'retain.passage_max_tokens', passageTarget)
  if (passageMax > retain.window_max_tokens) {
    throw new MemoryPipelineError({
      code: 'VALIDATION_FAILED',
      message: 'retain.passage_max_tokens must not exceed retain.window_max_tokens',
      details: { field: 'retain.passage_max_tokens', value: passageMax, window_max_tokens: retain.window_max_tokens },
    })
  }
  return { ...retain, passage_target_tokens: passageTarget, passage_max_tokens: passageMax }
}

/**
 * Resolve operational overrides and validate every supplied field before use.
 * The schema and pipeline version are owned by Orsus. A supplied version must match the current one.
 * @param overrides - optional operational sections and current version fields.
 * @returns validated {@link PipelineConfig} with defaults and the current versions.
 * @throws {MemoryPipelineError} for an unknown key or invalid value.
 */
export function resolvePipelineConfig(
  overrides?: PipelineConfig | Readonly<Record<string, unknown>>,
): PipelineConfig {
  if (overrides === undefined) return DEFAULT_PIPELINE_CONFIG

  const raw = readOverrides(overrides)
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(DEFAULT_PIPELINE_CONFIG, key)) {
      throw new MemoryPipelineError({
        code: 'UNKNOWN_CONFIG_KEY',
        message: `Unrecognized pipeline config key "${key}"`,
        details: { key },
      })
    }
    if ((key === 'schema_version' || key === 'pipeline_version') && value !== undefined && value !== DEFAULT_PIPELINE_CONFIG[key]) {
      throw new MemoryPipelineError({
        code: 'VALIDATION_FAILED',
        message: `${key} must match ${DEFAULT_PIPELINE_CONFIG[key]} when supplied`,
        details: { field: key, value },
      })
    }
  }

  return {
    ...DEFAULT_PIPELINE_CONFIG,
    retain: resolveRetain(readOverrides(ownValue(raw, 'retain'), 'retain')),
    reflect: resolveSection('reflect', readOverrides(ownValue(raw, 'reflect'), 'reflect')),
    recall: resolveRecall(readOverrides(ownValue(raw, 'recall'), 'recall')),
    runtime: resolveSection('runtime', readOverrides(ownValue(raw, 'runtime'), 'runtime')),
    maintenance: resolveSection('maintenance', readOverrides(ownValue(raw, 'maintenance'), 'maintenance')),
  }
}
