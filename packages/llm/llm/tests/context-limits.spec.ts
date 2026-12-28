import { Context } from '@moonweaveai/cordis'
import { describe, expect, it } from 'vitest'
import LlmRuntime, {
  estimateTextTokens,
  fitAnswerTokens,
  isContextWindowExceededError,
  LlmAdapter,
  parseProviderLimits,
  retryAnswerTokens,
} from '../src/index.ts'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '../src/index.ts'

const DEEPSEEK = '400: {"message":"This model\'s maximum context length is 1048576 tokens. However, you requested '
  + '1128821 tokens (735205 in the messages, 393616 in the completion). Please reduce the length of the messages '
  + 'or completion.","type":"invalid_request_error","code":"invalid_request_error"}'

class SizedAdapter extends LlmAdapter {
  readonly sent: (number | undefined)[] = []

  constructor(
    private readonly window: number | undefined,
    private readonly answer: (options: GenerateOptions, call: number) => StreamChunk[],
  ) { super() }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({
      provider, id: model, name: model, maxOutputTokens: 393_216,
      ...this.window === undefined ? {} : { context: { contextWindow: this.window } },
    })
  }

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.sent.push(options.maxTokens)
    yield * this.answer(options, this.sent.length)
  }
}

const stop: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }
const rejected = (message: string): StreamChunk => (
  { type: 'finish', reason: { kind: 'error', failure: { message, code: 'CONTEXT_WINDOW_EXCEEDED' } } }
)

async function call(adapter: SizedAdapter, text: string, maxTokens?: number): Promise<StreamChunk[]> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['p'], adapter)
  const chunks: StreamChunk[] = []
  for await (const chunk of ctx.llm.stream({
    provider: 'p', model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    ...maxTokens === undefined ? {} : { maxTokens },
  })) chunks.push(chunk)
  return chunks
}

describe('answer length fitted to the window', () => {
  it('asks for a bounded answer instead of the model maximum', async () => {
    const adapter = new SizedAdapter(1_048_576, () => [stop])
    await call(adapter, 'hello')
    expect(adapter.sent).toEqual([32_768])
  })

  it('lowers a configured length so that a large Chinese prompt still fits', async () => {
    const adapter = new SizedAdapter(1_048_576, () => [stop])
    await call(adapter, '汉'.repeat(700_000), 393_216)
    const [sent] = adapter.sent
    expect(sent).toBeLessThan(1_048_576 - 700_000)
    expect(sent).toBeGreaterThan(300_000)
  })

  it('answers a too-long rejection with a shorter answer length and shows no failure', async () => {
    const usage: StreamChunk = { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
    const adapter = new SizedAdapter(undefined, (_options, n) => n === 1 ? [usage, rejected(DEEPSEEK)] : [stop])
    const chunks = await call(adapter, 'hello', 393_616)
    expect(adapter.sent).toHaveLength(2)
    expect(adapter.sent[1]).toBeLessThanOrEqual(1_048_576 - 735_205)
    expect(chunks.at(-1)).toEqual(stop)
    expect(chunks.filter(chunk => chunk.type === 'finish')).toHaveLength(1)
  })

  it('lets the rejection stand when only less history can help, without repeating the call', async () => {
    const full = 'This model\'s maximum context length is 1000 tokens. However, you requested 5000 tokens '
      + '(4000 in the messages, 1000 in the completion).'
    const adapter = new SizedAdapter(undefined, () => [rejected(full)])
    const chunks = await call(adapter, 'hello', 1_000)
    expect(adapter.sent).toHaveLength(1)
    expect(chunks).toEqual([rejected(full)])
  })

  it('stops after two corrections', async () => {
    let limit = 300_000
    const adapter = new SizedAdapter(undefined, () => {
      limit -= 100_000
      return [rejected(`Invalid max_tokens value, the valid range of max_tokens is [1, ${limit}]`)]
    })
    await call(adapter, 'hello', 393_216)
    expect(adapter.sent).toEqual([393_216, 200_000, 100_000])
  })
})

describe('provider wordings', () => {
  it.each([
    [DEEPSEEK, { contextWindow: 1_048_576, inputTokens: 735_205 }],
    ['prompt is too long: 213462 tokens > 200000 maximum', { contextWindow: 200_000, inputTokens: 213_462 }],
    ['input length and `max_tokens` exceed context limit: 190000 + 32000 > 200000',
      { contextWindow: 200_000, inputTokens: 190_000 }],
    ['The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)',
      { contextWindow: 1_048_575, inputTokens: 1_196_265 }],
    ['max_tokens: 500000 > 128000, which is the maximum allowed number of output tokens', { maxOutputTokens: 128_000 }],
  ])('reads %s', (message, limits) => {
    expect(parseProviderLimits(message)).toEqual(limits)
  })

  it.each([
    'prompt is too long: 213462 tokens > 200000 maximum',
    '413 {"error":{"type":"request_too_large"}}',
    'input length and `max_tokens` exceed context limit: 190000 + 32000 > 200000',
    'The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)',
    '请求超过了模型的最大上下文',
  ])('knows %s as too long', (message) => {
    expect(isContextWindowExceededError(message)).toBe(true)
  })

  it('prices Chinese text near one token per character', () => {
    expect(estimateTextTokens('汉字汉字')).toBe(4)
    expect(estimateTextTokens('abcdefg')).toBe(2)
  })

  it('keeps a length that fits and never raises one', () => {
    expect(fitAnswerTokens(8, 500, 128)).toBe(8)
    expect(fitAnswerTokens(4_096, 1_000, 200_000)).toBe(4_096)
    expect(fitAnswerTokens(undefined, 1_000, 200_000)).toBeUndefined()
    expect(retryAnswerTokens({ maxOutputTokens: 9_000 }, 8_000)).toBeUndefined()
  })
})
