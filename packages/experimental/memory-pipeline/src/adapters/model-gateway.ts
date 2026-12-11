/**
 * Real adapter binding {@link MemoryModelPort} directly to `@moonweaveai/orsus-experimental-memory-models`
 * (`ModelGateway`), routing embeddings/reranking/NLI to the local `<=3B` worker and generative tasks to
 * the configured API/self-hosted profile with metered runs, COMM-01 caching, and deletion cache purge.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/model-gateway
 */

import {
  asEmbeddingSpaceId,
  estimateTokensConservative,
  type JsonSchemaNode,
  type ModelGateway,
} from '@moonweaveai/orsus-experimental-memory-models'
import { DEFAULT_PIPELINE_CONFIG } from '../config.ts'
import type { MemoryModelPort } from '../ports.ts'
import type { HealthReadinessReport } from '../types.ts'
import { sha256Hex } from '../utils.ts'

/** Options for adapting a {@link ModelGateway} to {@link MemoryModelPort}. */
export interface ModelGatewayAdapterOptions {
  readonly gateway: ModelGateway
  readonly defaultTenantId?: string | undefined
  readonly defaultMaxOutputTokens?: number | undefined
}

const GENERIC_OBJECT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: true,
}

const RETAIN_WINDOW_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    operations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['ADD', 'UPDATE', 'EXTENDS', 'INVALIDATE', 'NOOP'] },
          target_fact_id: { type: ['string', 'null'] },
          memory_kind: { type: 'string', enum: ['fact', 'preference', 'experience', 'constraint'] },
          subject_id: { type: 'string' },
          predicate: { type: 'string' },
          value: { type: 'string' },
          statement: { type: 'string' },
          valid_from: { type: ['string', 'null'] },
          mandatory_constraint: { type: 'boolean' },
          source_observation_ids: { type: 'array', items: { type: 'string' } },
        },
        required: ['op', 'subject_id', 'predicate', 'value', 'statement', 'source_observation_ids'],
      },
    },
    relations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          subject: { type: 'string' },
          predicate: { type: 'string' },
          object: { type: 'string' },
          valid_from: { type: ['string', 'null'] },
          supersedes_existing: { type: 'boolean' },
          source_observation_ids: { type: 'array', items: { type: 'string' } },
        },
        required: ['subject', 'predicate', 'object', 'source_observation_ids'],
      },
    },
  },
  required: ['operations', 'relations'],
}

const RECONCILE_FACTS_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          candidate_index: { type: 'integer' },
          op: { type: 'string', enum: ['ADD', 'UPDATE', 'EXTENDS', 'INVALIDATE', 'NOOP'] },
          target_fact_id: { type: ['string', 'null'] },
          additional_invalidate_fact_ids: { type: 'array', items: { type: 'string' } },
        },
        required: ['candidate_index', 'op'],
      },
    },
  },
  required: ['decisions'],
}

const REFLECT_MENTAL_MODEL_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    content: { type: 'string' },
    cited_fact_ids: { type: 'array', items: { type: 'string' } },
  },
  required: ['title', 'content', 'cited_fact_ids'],
}

const RECALL_VERIFIER_SCHEMA: JsonSchemaNode = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['sufficient', 'need_more', 'no_evidence'] },
    known_summary: { type: 'string' },
    missing_gaps: { type: 'array', items: { type: 'string' } },
    follow_up_queries: { type: 'array', items: { type: 'string' } },
    focus_entities: { type: 'array', items: { type: 'string' } },
  },
  required: ['status', 'known_summary', 'missing_gaps', 'follow_up_queries', 'focus_entities'],
}

/**
 * Resolve the explicit typed {@link JsonSchemaNode} for a unified v3 generative task so
 * grammar-constrained providers (such as Gemini `responseSchema`) emit populated structured JSON
 * instead of empty `{}` objects.
 * @param taskType - generative task identifier (`retain_window`, `reconcile_facts`, `reflect_mental_model`, `recall_verifier`).
 * @returns typed {@link JsonSchemaNode} for the task, falling back to generic object schema for custom tasks.
 */
export function resolveV3TaskJsonSchema(taskType: string): JsonSchemaNode {
  switch (taskType) {
    case 'retain_window':
      return RETAIN_WINDOW_SCHEMA
    case 'reconcile_facts':
      return RECONCILE_FACTS_SCHEMA
    case 'reflect_mental_model':
      return REFLECT_MENTAL_MODEL_SCHEMA
    case 'recall_verifier':
      return RECALL_VERIFIER_SCHEMA
    default:
      return GENERIC_OBJECT_SCHEMA
  }
}

/**
 * Wrap a live {@link ModelGateway} from `@moonweaveai/orsus-experimental-memory-models` as a {@link MemoryModelPort}.
 * @param options - configured `ModelGateway` instance and optional fallback tenant ID.
 * @returns live {@link MemoryModelPort} wired to real embeddings, cross-encoder reranker, NLI, and LLM APIs.
 */
export function createModelGatewayAdapter(options: ModelGatewayAdapterOptions): MemoryModelPort {
  const { gateway } = options
  const tenantId = options.defaultTenantId ?? 'default'
  const defaultMaxOutputTokens = options.defaultMaxOutputTokens
    ?? DEFAULT_PIPELINE_CONFIG.runtime.retain_max_output_tokens

  return {
    async embed(input) {
      const res = await gateway.embed({
        tenantId,
        role: input.role,
        texts: input.texts,
        ...(input.embedding_space_id.length > 0 ? { expectedSpaceId: asEmbeddingSpaceId(input.embedding_space_id) } : {}),
        normalize: true,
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

    async rerank(input) {
      const res = await gateway.rerank({
        tenantId,
        query: input.query,
        candidates: input.candidates,
        ...(input.deadline_ms === undefined ? {} : { deadlineMs: input.deadline_ms }),
        includeSigmoid: true,
        degradeToInputOrderOnTimeout: false,
      })
      return {
        scores: res.items.map(item => ({
          id: item.id,
          raw_logit: item.rawScore,
          normalized_score: item.sigmoidScore ?? (1 / (1 + Math.exp(-item.rawScore))),
        })),
        score_type: 'raw_logit_difference',
        model_id: res.modelId,
        model_revision: res.modelRevision,
        tokens_used: res.items.reduce((acc, item) => acc + item.pairTokens, 0),
        latency_ms: res.latencyMs,
      }
    },

    async nli(input) {
      const res = await gateway.nliTriage({
        tenantId,
        pairs: input.pairs.map((p, idx) => ({ id: `pair_${idx}`, premise: p.premise, hypothesis: p.hypothesis })),
      })
      return res.items.map(item => ({
        entailment: item.probabilities.entailment,
        contradiction: item.probabilities.contradiction,
        neutral: item.probabilities.neutral,
      }))
    },

    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- matches MemoryModelPort.generateJson contract.
    async generateJson<T>(input: Parameters<MemoryModelPort['generateJson']>[0]) {
      const res = await gateway.generateStructured<T>({
        tenantId,
        taskType: input.task_type,
        role: input.role,
        systemPrompt: input.system,
        userContent: input.user,
        promptVersion: input.prompt_version,
        schema: {
          name: input.task_type,
          version: input.schema_version,
          schema: resolveV3TaskJsonSchema(input.task_type),
        },
        ...(input.max_output_tokens === undefined ? {} : { maxOutputTokens: input.max_output_tokens }),
        ...(input.deadline_ms === undefined ? {} : { deadlineMs: input.deadline_ms }),
        sourceIds: input.input_source_ids,
      })
      return {
        data: res.data,
        model_run: {
          run_id: String(res.runId),
          task_type: input.task_type,
          model_id: res.modelId,
          model_revision: res.modelRevision,
          served_name: res.resolvedModel,
          prompt_version: input.prompt_version,
          schema_version: input.schema_version,
          input_source_ids: input.input_source_ids,
          input_hash: sha256Hex(`${input.system}\n${input.user}`),
          temperature: 0,
          max_output_tokens: input.max_output_tokens ?? defaultMaxOutputTokens,
          attempt: res.attempts,
          status: res.repairAttempted ? 'repaired' : 'succeeded',
          validation_status: res.validation.valid ? 'validated' : 'rejected',
          usage: { input_tokens: res.usage.promptTokens, output_tokens: res.usage.completionTokens },
          latency_ms: res.latencyMs,
          cache_hit: res.cacheHit,
          created_at: new Date().toISOString(),
        },
      }
    },

    countTokens(text) {
      return estimateTokensConservative(text)
    },

    purgeCacheForObjects(targetTenantId, objectIds) {
      return Promise.resolve(gateway.purgeDeletedSources(targetTenantId, objectIds))
    },

    async checkHealth(): Promise<HealthReadinessReport['components']['models']> {
      try {
        const health = await gateway.localWorker.health()
        return {
          ready: health.status === 'ok',
          degraded: health.status !== 'ok',
          detail: `profile=${gateway.profile.name};worker=${health.status};device=${health.device}`,
        }
      } catch (error: unknown) {
        return {
          ready: false,
          degraded: true,
          detail: error instanceof Error ? error.message : 'local_worker_unreachable',
        }
      }
    },
  }
}
