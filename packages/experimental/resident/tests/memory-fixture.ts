/**
 * Shared test fixture that mounts the real zero-Docker embedded `@moonweaveai/orsus-experimental-memory-pipeline`
 * (`ctx.memory`, `ctx.memoryEngine`, `ctx.memoryExtractionEvidence`) with an isolated deterministic test `MemoryModelPort`
 * so Resident and Autonomy tests exercise real v3 SQLite persistence without consuming scripted `host.adapter` LLM turns.
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import { createEmbeddedMemoryStorage } from '@moonweaveai/orsus-experimental-memory-embedded'
import {
  MemoryPipeline,
  applyMemoryPipelineBridge,
  createMemoryMathAdapter,
  type MemoryModelPort,
} from '@moonweaveai/orsus-experimental-memory-pipeline'

/** Configuration for {@link createEmbeddedMemoryTestPlugin}. */
export interface EmbeddedMemoryTestPluginConfig {
  /** SQLite file path or `':memory:'`. */
  readonly path: string
  /** Optional tenant identifier (defaults to `'default'`). */
  readonly tenantId?: string | undefined
}

function createDeterministicTestModelPort(): MemoryModelPort {
  return {
    async embed(input) {
      return {
        vectors: input.texts.map(() => []),
        embedding_space_id: input.embedding_space_id,
        model_id: 'test-stub-embed',
        model_revision: 'test-v3',
        tokens_used: 0,
        latency_ms: 0,
        cache_hit: true,
      }
    },
    async rerank(input) {
      return {
        scores: input.candidates.map((candidate, index) => ({
          id: candidate.id,
          raw_logit: Math.max(0.1, 1 - index * 0.05),
          normalized_score: Math.max(0.1, 1 - index * 0.05),
        })),
        score_type: 'raw_logit_difference',
        model_id: 'test-stub-rerank',
        model_revision: 'test-v3',
        tokens_used: 0,
        latency_ms: 0,
      }
    },
    async generateJson<T>(input: {
      readonly role: 'router_llm' | 'writer_llm' | 'resolver_llm' | 'judge_llm'
      readonly task_type: string
      readonly prompt_version: string
      readonly schema_version: string
      readonly system: string
      readonly user: string
      readonly input_source_ids: readonly string[]
      readonly max_output_tokens?: number | undefined
      readonly deadline_ms?: number | undefined
    }) {
      const payload = input.task_type === 'recall_reflect'
        ? { status: 'sufficient', known_summary: '', missing_gaps: [], follow_up_queries: [], focus_entities: [] }
        : input.task_type === 'reflect_scope' || input.task_type === 'reflect_entity' || input.task_type === 'reflect_topic'
          ? { title: 'Test Profile', content: 'Test reflection summary.' }
          : { memories: [], relations: [], operations: [] }
      return {
        data: payload as T,
        model_run: {
          run_id: `run_test_${randomUUID().slice(0, 12)}`,
          task_type: input.task_type,
          model_id: 'test-stub-llm',
          model_revision: 'test-v3',
          served_name: 'test-stub-llm',
          prompt_version: input.prompt_version,
          schema_version: input.schema_version,
          input_source_ids: input.input_source_ids,
          input_hash: 'test-hash',
          temperature: 0,
          max_output_tokens: input.max_output_tokens ?? 256,
          attempt: 1,
          status: 'succeeded',
          validation_status: 'validated',
          usage: { input_tokens: 0, output_tokens: 0 },
          latency_ms: 0,
          cache_hit: true,
          created_at: new Date().toISOString(),
        },
      }
    },
    async checkHealth() {
      return { ready: true, degraded: false, detail: 'Deterministic test model stub ready' }
    },
  }
}

/**
 * Create a Cordis plugin mounting the unified v3 embedded `MemoryPipeline` with a deterministic test model stub.
 * @returns Cordis plugin compatible with `ctx.plugin(plugin, { path })`.
 */
export function createEmbeddedMemoryTestPlugin() {
  return {
    name: 'resident-test-memory-pipeline',
    apply(ctx: Context, config: EmbeddedMemoryTestPluginConfig): void {
      const storage = createEmbeddedMemoryStorage({ dbPath: config.path })
      const pipeline = new MemoryPipeline({
        storage,
        models: createDeterministicTestModelPort(),
        math: createMemoryMathAdapter(),
      })
      applyMemoryPipelineBridge(ctx, {
        pipeline,
        tenantId: config.tenantId ?? 'default',
        storageMode: 'embedded',
        embeddedPath: config.path,
        onDispose: () => {
          storage.close()
        },
      })
    },
  } as const
}
