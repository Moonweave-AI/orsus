/** HTTP deadline ownership and generation retry behavior. */
import { describe, expect, it, vi } from 'vitest'
import {
  type ChatCompletionInvokeParams,
  type FetchLike,
  estimateTokensConservative,
  fetchJsonWithRetry,
  invokeChatCompletionAdapter,
} from '../src/index.ts'

const request: ChatCompletionInvokeParams = {
  backend: 'openai',
  baseUrl: 'https://models.example.test/v1',
  apiKey: 'secret',
  model: 'writer',
  modelRevision: 'rev',
  role: 'writer_llm',
  messages: [{ role: 'user', content: 'private context' }],
  temperature: 0,
  maxOutputTokens: 32,
  thinkingMode: 'disabled',
  deadlineMs: 100,
}

function abortingFetch(stage: 'headers' | 'body'): FetchLike {
  return async (_url, init) => {
    const signal = init?.signal
    if (signal == null) throw new Error('Expected an attempt signal')
    if (stage === 'headers') {
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new TypeError('Interrupted before headers'))
        }, { once: true })
      })
    }
    return new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => {
          controller.error(new TypeError('Interrupted during body'))
        }, { once: true })
      },
    }))
  }
}

describe('HTTP deadline and cancellation', () => {
  it.each(['headers', 'body'] as const)('reports local timeout during %s with one dispatch', async (stage) => {
    vi.useFakeTimers()
    try {
      const fetchImpl = vi.fn(abortingFetch(stage))
      const invoked = invokeChatCompletionAdapter({ ...request, transport: { fetchImpl } })
      const body = fetchImpl.mock.calls.at(0)?.[1]?.body
      if (typeof body !== 'string') throw new Error('Expected a serialized request body')
      const rejected = expect(invoked).rejects.toMatchObject({
        code: 'TIMEOUT',
        retryable: false,
        details: {
          attempt: 1,
          transportCause: 'local_deadline',
          settlement: 'unknown',
          deadlineMs: 100,
          elapsedMs: 100,
          role: 'writer_llm',
          payloadBytes: Buffer.byteLength(body),
          estimatedInputTokens: estimateTokensConservative('private context'),
        },
      })
      await vi.advanceTimersByTimeAsync(100)
      await rejected
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([true, false])('reports parent cancellation with accurate dispatch state (pre-cancelled=%s)', async (preCancelled) => {
    const controller = new AbortController()
    const fetchImpl = vi.fn(abortingFetch('headers'))
    if (preCancelled) controller.abort(new Error('private parent reason'))
    const rejected = expect(invokeChatCompletionAdapter({
      ...request,
      transport: { fetchImpl },
      signal: controller.signal,
    })).rejects.toMatchObject({
      code: 'CANCELLED',
      retryable: false,
      details: { transportCause: 'parent_cancelled', settlement: preCancelled ? 'not_dispatched' : 'unknown' },
    })
    if (!preCancelled) controller.abort(new Error('private parent reason'))
    await rejected
    expect(fetchImpl).toHaveBeenCalledTimes(preCancelled ? 0 : 1)
  })

  it('does not replay a generation after a connection failure', async () => {
    const network = vi.fn<FetchLike>().mockRejectedValue(new Error('unavailable'))
    await expect(invokeChatCompletionAdapter({ ...request, transport: { fetchImpl: network } })).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      retryable: false,
      details: { transportCause: 'network', settlement: 'unknown' },
    })
    expect(network).toHaveBeenCalledTimes(1)
  })

  it.each([408, 503])('reports HTTP %s as an ambiguous provider failure without replay', async (status) => {
    const busy = vi.fn<FetchLike>().mockResolvedValue(new Response('provider failure', { status }))
    await expect(invokeChatCompletionAdapter({ ...request, transport: { fetchImpl: busy } })).rejects.toMatchObject({
      code: 'HTTP_ERROR',
      status,
      retryable: false,
      details: { transportCause: 'provider_http', settlement: 'unknown' },
    })
    expect(busy).toHaveBeenCalledTimes(1)
  })

  it('can retry an explicit transient response for repeatable retrieval', async () => {
    const fetchImpl = vi.fn<FetchLike>()
      .mockResolvedValueOnce(new Response('backend busy', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ready: true }))
    await expect(fetchJsonWithRetry({
      url: 'https://models.example.test/health',
      method: 'GET',
      headers: {},
      transport: { fetchImpl, sleepImpl: () => Promise.resolve() },
    })).resolves.toMatchObject({ attempts: 2, json: { ready: true } })
  })
})
