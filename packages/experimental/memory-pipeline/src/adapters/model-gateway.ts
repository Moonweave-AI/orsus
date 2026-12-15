/**
 * Real adapter binding {@link MemoryModelPort} directly to `@moonweaveai/orsus-experimental-memory-models`
 * (`ModelGateway`), routing embeddings and reranking to the local `<=3B` worker and generative tasks to
 * the configured API/self-hosted profile with metered runs, COMM-01 caching, and deletion cache purge.
 * @module @moonweaveai/orsus-experimental-memory-pipeline/src/adapters/model-gateway
 */

import {
  asEmbeddingSpaceId,
  estimateTokensConservative,
  ModelGatewayError,
  type ModelGateway,
} from '@moonweaveai/orsus-experimental-memory-models'
import { MemoryPipelineError } from '../errors.ts'
import type { MemoryModelPort } from '../ports.ts'
import type { HealthReadinessReport } from '../types.ts'
import { allowsStructuredSyntaxRepair, describeStructuredTask, structuredTaskSystemPrompt } from './structured-task.ts'

export { resolveV3TaskJsonSchema } from './structured-task.ts'

/** Options for adapting a {@link ModelGateway} to {@link MemoryModelPort}. */
export interface ModelGatewayAdapterOptions {
  readonly gateway: ModelGateway
  readonly defaultTenantId?: string | undefined
  readonly defaultMaxOutputTokens?: number | undefined
}

/**
 * Wrap a live {@link ModelGateway} from `@moonweaveai/orsus-experimental-memory-models` as a {@link MemoryModelPort}.
 * @param options - configured `ModelGateway` instance and optional fallback tenant ID.
 * @returns live {@link MemoryModelPort} wired to real embeddings, cross-encoder reranking, and structured generation.
 */
export function createModelGatewayAdapter(options: ModelGatewayAdapterOptions): MemoryModelPort {
  const { gateway } = options
  const tenantId = options.defaultTenantId ?? 'default'

  return {
    documentEmbeddingEncoder(spaceId) {
      const space = gateway.profile.embeddingSpace
      const binding = gateway.profile.roles.embedding_text
      if (space.spaceId !== spaceId || binding === undefined
        || binding.modelId !== space.modelId || binding.modelRevision !== space.modelRevision) return undefined
      return {
        modelId: space.modelId, modelRevision: space.modelRevision,
        documentTemplateVersion: space.documentTemplateVersion, maxInputTokens: space.maxInputTokens,
      }
    },

    async embed(input) {
      const res = await gateway.embed({
        tenantId,
        role: input.role,
        texts: input.texts,
        ...(input.deadline_ms === undefined ? {} : { deadlineMs: input.deadline_ms }),
        ...(input.embedding_space_id.length > 0 ? { expectedSpaceId: asEmbeddingSpaceId(input.embedding_space_id) } : {}),
        normalize: true,
        ...(input.bypass_cache === undefined ? {} : { bypassCache: input.bypass_cache }),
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

    async planStructuredRequest(input) {
      const schema = describeStructuredTask({
        role: input.role,
        task_type: input.task_type,
        prompt_version: input.prompt_version,
        schema_version: input.schema_version,
        system: input.system,
        user: input.user,
        input_source_ids: [],
        ...(input.response_schema === undefined ? {} : { response_schema: input.response_schema }),
        ...(input.max_output_tokens === undefined ? {} : { max_output_tokens: input.max_output_tokens }),
      })
      const maxOutputTokens = input.max_output_tokens ?? options.defaultMaxOutputTokens
      const binding = gateway.profile.roles[input.role]
      const providerConstrainsSchema = binding?.supportsStrictJsonSchema === true
        && (binding.backend === 'openai' || binding.backend === 'llamacpp' || binding.backend === 'vllm' || binding.backend === 'gemini')
      const plan = await gateway.planStructured({
        tenantId,
        taskType: input.task_type,
        role: input.role,
        systemPrompt: providerConstrainsSchema ? input.system : structuredTaskSystemPrompt(input.system, schema),
        systemPromptIncludesSchema: !providerConstrainsSchema,
        userContent: input.user,
        promptVersion: input.prompt_version,
        schema,
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens, useRoleOutputFallback: true }),
      })
      return {
        system_tokens: plan.systemTokens,
        user_tokens: plan.inputTokens,
        schema_tokens: plan.schemaTokens,
        reserve_output_tokens: plan.reserveTokens,
        framing_tokens: plan.framingTokens,
        total_tokens: plan.totalTokens,
        serve_limit_tokens: plan.serveLimitTokens,
        available_user_tokens: plan.availableInputTokens,
        within_budget: plan.withinBudget,
      }
    },

    async generateJson(input) {
      const schema = describeStructuredTask(input)
      const maxOutputTokens = input.max_output_tokens ?? options.defaultMaxOutputTokens
      const binding = gateway.profile.roles[input.role]
      const providerConstrainsSchema = binding?.supportsStrictJsonSchema === true
        && (binding.backend === 'openai' || binding.backend === 'llamacpp' || binding.backend === 'vllm' || binding.backend === 'gemini')
      try {
        const res = await gateway.generateStructured({
          tenantId,
          taskType: input.task_type,
          role: input.role,
          systemPrompt: providerConstrainsSchema ? input.system : structuredTaskSystemPrompt(input.system, schema),
          systemPromptIncludesSchema: !providerConstrainsSchema,
          userContent: input.user,
          promptVersion: input.prompt_version,
          schema,
          ...(allowsStructuredSyntaxRepair(input) ? {} : { skipSyntaxSchemaRepair: true }),
          ...(maxOutputTokens === undefined ? {} : { maxOutputTokens, useRoleOutputFallback: true }),
          ...(input.deadline_ms === undefined ? {} : { deadlineMs: input.deadline_ms }),
          sourceIds: input.input_source_ids,
          // A write-side generation can finish after its sources are forgotten.
          bypassCache: input.task_type === 'retain_window'
          || input.task_type === 'reconcile_facts'
          || input.task_type === 'reflect_mental_model'
          || input.task_type === 'reflect_scene_memberships'
          || input.task_type === 'answer_citations',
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
            input_hash: res.inputHash,
            temperature: res.temperature,
            max_output_tokens: res.maxOutputTokens,
            attempt: Math.max(1, res.attempts),
            status: res.repairAttempted && !res.cacheHit ? 'repaired' : 'succeeded',
            validation_status: 'validated',
            usage: { input_tokens: res.usage.promptTokens, output_tokens: res.usage.completionTokens },
            latency_ms: res.latencyMs,
            cache_hit: res.cacheHit,
            created_at: new Date().toISOString(),
          },
        }
      } catch (error) {
        if (!(error instanceof ModelGatewayError)) throw error
        if (error.code === 'OUTPUT_INCOMPLETE' || (error.code === 'VALIDATION_FAILED' && error.status !== undefined)) {
          throw new MemoryPipelineError({
            code: 'DEPENDENCY_UNAVAILABLE',
            message: 'The configured model did not complete the memory request.',
          })
        }
        if (error.code === 'TRUNCATED_OUTPUT' || error.code === 'VALIDATION_FAILED') {
          throw new MemoryPipelineError({
            code: 'VALIDATION_FAILED',
            message: error.message,
            details: {
              provider_code: error.code,
              failed_layer: error.details?.['failedLayer'],
              finish_reason: error.code === 'TRUNCATED_OUTPUT' ? 'length' : error.details?.['finishReason'],
            },
          })
        }
        throw error
      }
    },

    countTokens(text) {
      return estimateTokensConservative(text)
    },
    countTokensMeasurement: 'estimated:conservative-cjk',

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
