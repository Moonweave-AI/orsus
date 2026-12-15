import { describe, expect, it } from 'vitest'
import { DEFAULT_PIPELINE_CONFIG, resolvePipelineConfig } from '../src/config.ts'

describe('Memory operating limits', () => {
  it('uses the V9 algorithm identity and rejects historical configuration pins', () => {
    expect(resolvePipelineConfig().pipeline_version).toBe('pipeline.v9')
    expect(resolvePipelineConfig({ pipeline_version: 'pipeline.v9' }).pipeline_version).toBe('pipeline.v9')
    for (const pipelineVersion of ['pipeline.v7.3', 'pipeline.v7.4', 'pipeline.v7.5', 'pipeline.v8']) {
      expect(() => resolvePipelineConfig({ pipeline_version: pipelineVersion })).toThrow(/pipeline_version must match pipeline\.v9/u)
    }
  })

  it('configures original span length independently of the writer batch and the shared reader budget', () => {
    const config = resolvePipelineConfig({ retain: { source_span_max_codepoints: 320 }, recall: { max_context_tokens: 2048 } })
    expect(resolvePipelineConfig({ recall: { source_neighbor_radius: 0 } }).recall.source_neighbor_radius).toBe(0)
    expect(config.retain.source_span_max_codepoints).toBe(320)
    expect(config.retain.window_max_tokens).toBe(DEFAULT_PIPELINE_CONFIG.retain.window_max_tokens)
    expect(config.recall.max_context_tokens).toBe(2048)
    expect(config.recall.max_retrieval_model_tokens).toBe(DEFAULT_PIPELINE_CONFIG.recall.max_retrieval_model_tokens)
    expect(resolvePipelineConfig({ recall: { max_retrieval_model_tokens: 0 } }).recall.max_retrieval_model_tokens).toBe(0)
    expect(() => resolvePipelineConfig({ retain: { source_span_max_codepoints: 0 } })).toThrow('source_span_max_codepoints')
  })

  it('preserves a smaller caller-defined extraction window when passage sizes are omitted', () => {
    const { retain } = resolvePipelineConfig({ retain: { window_target_tokens: 128, window_max_tokens: 256 } })
    expect(retain.passage_target_tokens).toBe(256)
    expect(retain.passage_max_tokens).toBe(256)
    expect(DEFAULT_PIPELINE_CONFIG.retain.passage_max_tokens).toBeLessThanOrEqual(
      DEFAULT_PIPELINE_CONFIG.recall.rerank_max_item_tokens,
    )
  })

  it('identifies settings for retired discovery and reader mechanisms', () => {
    const retired = {
      adjacent_memcell_radius: 1,
      max_recall_rounds: 3,
      observation_log_context_tokens: 32_000,
      observation_log_max_segments: 64,
      evidence_gap_state_enabled: true,
      verifier_max_candidates: 5,
      max_consecutive_reflects: 2,
      ppr_passage_weight: 0.05,
      ppr_mode: 'rank_seeded',
      ppr_seed_count: 12,
      ppr_synonymy_min_similarity: 0.8,
      ppr_synonymy_batch_size: 64,
    }
    for (const [key, value] of Object.entries(retired)) {
      expect(() => resolvePipelineConfig({ recall: { [key]: value } })).toThrow(key)
    }
  })

  it('accepts zero learned neighbors and validates the request-local entity cap', () => {
    const { recall } = resolvePipelineConfig({ recall: { ppr_synonymy_max_neighbors: 0, ppr_synonymy_max_entities: 4 } })
    expect(recall.ppr_synonymy_max_neighbors).toBe(0)
    expect(recall.ppr_synonymy_max_entities).toBe(4)
  })

  it('rejects retired log authoring and fold options by name', () => {
    for (const [section, key, value] of [
      ['retain', 'observation_log_enabled', true],
      ['retain', 'observer_prior_log_max_tokens', 2048],
      ['reflect', 'observation_log_max_tokens', 40000],
      ['reflect', 'timeline_fold_max_attempts', 4],
      ['runtime', 'observe_max_output_tokens', 4096],
    ] as const) {
      expect(() => resolvePipelineConfig({ [section]: { [key]: value } })).toThrow(key)
    }
  })

  it('validates the Writer diagnostic sample cap independently of row counts', () => {
    expect(resolvePipelineConfig().runtime.writer_diagnostic_max_rows).toBe(64)
    expect(resolvePipelineConfig({ runtime: { writer_diagnostic_max_rows: 5 } }).runtime.writer_diagnostic_max_rows).toBe(5)
    for (const bound of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(() => resolvePipelineConfig({ runtime: { writer_diagnostic_max_rows: bound } })).toThrow('writer_diagnostic_max_rows')
    }
  })

  it('rejects invalid settings at configuration load', () => {
    const invalid = [
      { retain: { synthesis_enabled: 1 } },
      { retain: { reconcile_batch_max_input_tokens: 0 } },
      { recall: { source_neighbor_radius: -1 } },
      { recall: { max_retrieval_model_tokens: -1 } },
      { recall: { ppr_synonymy_max_neighbors: -1 } },
      { recall: { ppr_synonymy_max_entities: 0 } },
      { runtime: { embedding_space_id: null } },
    ]
    for (const config of invalid) expect(() => resolvePipelineConfig(config)).toThrow()
  })
})
