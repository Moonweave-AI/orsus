import { describe, expect, it } from 'vitest'
import { resolvePipelineConfig } from '../src/config.ts'
import { OPENAI_READER_TOKEN_MEASUREMENT, resolveReaderTokenCounter } from '../src/reader-tokens.ts'
import { createTestPipeline, makePrincipal } from './helpers.ts'

describe('Reader token measurement', () => {
  it('uses the pinned o200k_base encoding for ordinary text', async () => {
    const text = await resolveReaderTokenCounter('o200k_base', { countTokens: () => 999 })
    expect(text.measurement).toBe(OPENAI_READER_TOKEN_MEASUREMENT)
    // Counts from OpenAI's tiktoken comparison examples.
    expect(text.count('お誕生日おめでとう')).toBe(8)
    expect(text.count('antidisestablishmentarianism')).toBe(6)
    expect(text.count('<|endoftext|>')).toBeGreaterThan(1)
    expect(text.count('')).toBe(0)
  })

  it('preserves the counter supplied by an existing model port and labels default estimates', async () => {
    const port = await resolveReaderTokenCounter(undefined, { countTokens: () => 17 })
    expect(port.measurement).toBe('model-port:unspecified')
    expect(port.count('hello')).toBe(17)
    const fallback = await resolveReaderTokenCounter('model_port', {})
    expect(fallback.measurement).toBe('estimated:conservative-cjk')
    expect(resolvePipelineConfig().recall.reader_tokenizer).toBe('model_port')
    expect(() => resolvePipelineConfig({ recall: { reader_tokenizer: 'cl100k_base' } }))
      .toThrow('recall.reader_tokenizer must be model_port or o200k_base')
  })

  it('applies the configured encoding to the entire emitted context', async () => {
    const { pipeline } = createTestPipeline({ config: { recall: { reader_tokenizer: 'o200k_base' } } })
    const namespace = 'user:reader-tokens' as const
    const reader = makePrincipal('tenant_reader_tokens', [namespace])
    await pipeline.ingest(reader, {
      namespace, session_id: 'greetings', source_id: 'chat', source_event_id: 'hello', idempotency_key: 'hello',
      speaker_id: 'Mira', speaker_role: 'user', content: 'Hello from Montréal.',
    })
    const retrieval = await pipeline.search(reader, { namespace, query: 'Hello', retrieval_mode: 'bm25_only' })
    const pack = await pipeline.buildContext(reader, { namespace, retrieval, budget: { memory_tokens: 2000 } })
    const text = await resolveReaderTokenCounter('o200k_base', {})
    expect(pack.rendered_untrusted_section).toContain('Hello from Montréal.')
    expect(pack.token_count_measurement).toBe(OPENAI_READER_TOKEN_MEASUREMENT)
    expect(pack.token_count).toBe(text.count(pack.rendered_untrusted_section))

    const bounded = await pipeline.buildContext(reader, {
      namespace, retrieval, budget: { memory_tokens: pack.token_count - 1 },
    })
    expect(bounded.rendered_untrusted_section).toBe('')
    expect(bounded.token_count).toBe(0)
  })
})
