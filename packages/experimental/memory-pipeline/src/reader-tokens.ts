/** Reader text counting, independent of budgeting for retrieval and model tools. */
import type { MemoryModelPort } from './ports.ts'
import type { ReaderTokenMeasurement, ReaderTokenizer } from './types.ts'
import { estimateTokensConservative } from './utils.ts'

/** Measurement identity for the pinned OpenAI reader encoding. */
export const OPENAI_READER_TOKEN_MEASUREMENT = 'gpt-tokenizer@4.1.2:o200k_base'

/** Reader text counter and its measurement identity. */
export interface ReaderTokenCounter {
  readonly measurement: ReaderTokenMeasurement
  /**
   * Count text with its supplied framing.
   * @param text - exact string whose tokens count against the reader budget.
   * @returns its text token count or estimate.
   */
  readonly count: (text: string) => number
}

/**
 * Resolve a reader text counter without consulting the model provider.
 * @param tokenizer - configured encoding. Omission or `model_port` uses the model-port counter or approximate fallback.
 * @param models - legacy token counter and its optional measurement label.
 * @returns a counter and the measurement identity for reported context budget usage.
 */
export async function resolveReaderTokenCounter(
  tokenizer: ReaderTokenizer | undefined,
  models: Pick<MemoryModelPort, 'countTokens' | 'countTokensMeasurement'>,
): Promise<ReaderTokenCounter> {
  if (tokenizer === 'o200k_base') {
    const encoding = await import('gpt-tokenizer/encoding/o200k_base')
    // The tokenizer's process-wide merge cache must not retain arbitrary reader text.
    encoding.setMergeCacheSize(0)
    const ordinaryText = { disallowedSpecial: new Set<string>() }
    return {
      measurement: OPENAI_READER_TOKEN_MEASUREMENT,
      count: text => encoding.countTokens(text.toWellFormed(), ordinaryText),
    }
  }
  return models.countTokens === undefined
    ? { measurement: 'estimated:conservative-cjk', count: estimateTokensConservative }
    : {
      measurement: models.countTokensMeasurement ?? 'model-port:unspecified',
      count: models.countTokens.bind(models),
    }
}
