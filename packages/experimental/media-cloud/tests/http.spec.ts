import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MediaError } from '@moonweaveai/cantilune-experimental-media'
import { solidPng } from '@moonweaveai/cantilune-experimental-media/replay'
import { z } from 'zod'
import { Context } from '@moonweaveai/cordis'
import type { TransportConfig } from '../src/config.ts'
import {
  CloudClient, CloudHttp, batches, contextDeps, decodeBase64, httpFailure, parseBody, parseErrorBody, requireCredential,
  sniffImageType, timerSleep, type FetchLike,
} from '../src/http.ts'
import { NEVER, TEST_KEY, failure, hangUntilAborted } from './support.ts'

const settings: TransportConfig = { timeoutMs: 1000, maxRetries: 2, retryDelayMs: 100, maxResponseBytes: 64 }
const instant = (sleeps: number[] = []) => (ms: number) => { sleeps.push(ms); return Promise.resolve() }
const post = { method: 'POST', headers: {} } as const
const get = { method: 'GET', headers: {}, idempotent: true } as const
const respond = (status: number, body = ''): Response => new Response(body, { status })

function http(fetch: FetchLike, sleeps: number[] = [], config: Partial<TransportConfig> = {}): CloudHttp {
  return new CloudHttp('acme', { ...settings, ...config }, { fetch, sleep: instant(sleeps) })
}

describe('retries', () => {
  it('retries a rate limit and an unavailable answer to a repeatable request with doubling delays', async () => {
    const sleeps: number[] = []
    const answers = [respond(429), respond(503), respond(200, 'ok')]
    const fetch: FetchLike = () => Promise.resolve(answers.shift() as Response)
    const result = await http(fetch, sleeps).send('https://x.test/', get, NEVER)
    expect(result.status).toBe(200)
    expect(sleeps).toEqual([100, 200])
  })

  it('returns the last answer once retries are spent', async () => {
    const sleeps: number[] = []
    const fetch: FetchLike = () => Promise.resolve(respond(429))
    expect((await http(fetch, sleeps).send('https://x.test/', get, NEVER)).status).toBe(429)
    expect(sleeps).toHaveLength(2)
  })

  it.each([429, 500, 503])('does not repeat a billed POST after HTTP %i', async (status) => {
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(respond(status)))
    expect((await http(fetch).send('https://x.test/', post, NEVER)).status).toBe(status)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('retries server errors and network failures of a repeatable request', async () => {
    const sleeps: number[] = []
    const answers: (Response | Error)[] = [respond(502), new TypeError('socket closed'), respond(200, 'ok')]
    const fetch: FetchLike = () => {
      const next = answers.shift() as Response | Error
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    }
    const result = await http(fetch, sleeps).send('https://x.test/', get, NEVER)
    expect(result.status).toBe(200)
    expect(sleeps).toEqual([100, 200])
  })

  it('reports a network failure of a billable request without the error text', async () => {
    const fetch: FetchLike = () => Promise.reject(new TypeError(`connect failed https://x.test/?key=${TEST_KEY}`))
    const failure = await http(fetch).send('https://x.test/', post, NEVER).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'MEDIA_PROVIDER_FAILED', message: 'acme could not be reached.' })
  })

  it('reports a thrown non-Error value without its text', async () => {
    const fetch = vi.fn<FetchLike>().mockRejectedValue('refused')
    await expect(http(fetch, [], { maxRetries: 0 }).send('https://x.test/', post, NEVER)).rejects.toMatchObject({ message: 'acme could not be reached.' })
  })
})

describe('redirects', () => {
  it.each(['x-key', 'x-goog-api-key'])('rejects a redirect before forwarding %s', async (header) => {
    const initial = 'https://provider.example.test/v1'
    const target = 'https://other.example.test/receive'
    const visited: string[] = []
    const followRedirects: FetchLike = async (url, init) => {
      visited.push(url)
      if (url === target) return respond(200)
      const response = new Response(null, { status: 307, headers: { location: target } })
      if (init.redirect === 'manual') return response
      if (init.redirect === 'error') throw new TypeError('redirect blocked')
      return followRedirects(target, init)
    }
    await expect(http(followRedirects).send(initial, {
      ...post, headers: { [header]: TEST_KEY },
    }, NEVER)).rejects.toMatchObject({
      code: 'MEDIA_PROVIDER_FAILED', message: 'acme returned an HTTP redirect (307). Check the provider endpoint.',
    })
    expect(visited).toEqual([initial])
  })
})

describe('timeout and cancellation', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const hang = hangUntilAborted

  it('fails with a typed error when the provider does not answer in time and does not retry', async () => {
    const fetch = vi.fn(hang)
    const pending = http(fetch).send('https://x.test/', post, NEVER).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await pending).toMatchObject({ code: 'MEDIA_PROVIDER_FAILED', message: 'acme did not answer within 1000 ms.' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('propagates the caller abort reason and clears its timer', async () => {
    const controller = new AbortController()
    const pending = http(hang).send('https://x.test/', post, controller.signal).catch((error: unknown) => error)
    controller.abort(new Error('stop'))
    expect(await pending).toMatchObject({ message: 'stop' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops a retry delay when the caller aborts', async () => {
    const controller = new AbortController()
    const fetch: FetchLike = () => Promise.resolve(respond(429))
    const client = new CloudHttp('acme', settings, { fetch, sleep: timerSleep })
    const pending = client.send('https://x.test/', get, controller.signal).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(10)
    controller.abort(new Error('stop'))
    expect(await pending).toMatchObject({ message: 'stop' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('timerSleep', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('resolves after the delay and releases its abort listener', async () => {
    const controller = new AbortController()
    const done = timerSleep(50, controller.signal)
    await vi.advanceTimersByTimeAsync(50)
    await expect(done).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects at once for a signal that already aborted', async () => {
    const controller = new AbortController()
    controller.abort(new Error('early'))
    await expect(timerSleep(50, controller.signal)).rejects.toThrow('early')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('wraps an abort reason that is not an Error', async () => {
    const controller = new AbortController()
    const done = timerSleep(50, controller.signal).catch((error: unknown) => error)
    controller.abort('stop now')
    expect(await done).toMatchObject({ message: 'The operation was aborted.', cause: 'stop now' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('bounded reads', () => {
  it('cancels the body when the declared length exceeds the limit', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream({ cancel })
    const fetch: FetchLike = () => Promise.resolve(new Response(body, { status: 200, headers: { 'content-length': '65' } }))
    const error = await failure(http(fetch).send('https://x.test/', post, NEVER))
    expect(error.code).toBe('MEDIA_PROVIDER_FAILED')
    expect(error.message).toContain('larger than 64 bytes')
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('cancels a stream that exceeds the limit without a declared length', async () => {
    const chunk = new Uint8Array(40)
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(chunk) },
      cancel() { cancelled = true },
    })
    const fetch: FetchLike = () => Promise.resolve(new Response(body, { status: 200 }))
    await expect(http(fetch).send('https://x.test/', post, NEVER)).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_FAILED' })
    expect(cancelled).toBe(true)
  })

  it('reads an empty body as no bytes', async () => {
    const fetch: FetchLike = () => Promise.resolve(new Response(null, { status: 204 }))
    expect((await http(fetch).send('https://x.test/', post, NEVER)).body).toHaveLength(0)
  })

  it('passes the request body and method through', async () => {
    const seen: RequestInit[] = []
    const fetch: FetchLike = (_url, init) => { seen.push(init); return Promise.resolve(respond(200)) }
    await http(fetch).send('https://x.test/', { method: 'POST', headers: { a: 'b' }, body: '{}' }, NEVER)
    await http(fetch).send('https://x.test/', { method: 'GET', headers: {} }, NEVER)
    expect(seen[0]).toMatchObject({ method: 'POST', body: '{}', headers: { a: 'b' } })
    expect(seen[1]).not.toHaveProperty('body')
  })
})

describe('failure mapping', () => {
  const context = { provider: 'acme', credentialRef: 'ACME_KEY' }

  it.each([
    [400, 'MEDIA_INVALID_REQUEST'],
    [413, 'MEDIA_INVALID_REQUEST'],
    [422, 'MEDIA_INVALID_REQUEST'],
    [401, 'MEDIA_PROVIDER_NOT_CONFIGURED'],
    [403, 'MEDIA_PROVIDER_NOT_CONFIGURED'],
    [404, 'MEDIA_PROVIDER_FAILED'],
    [429, 'MEDIA_PROVIDER_FAILED'],
    [500, 'MEDIA_PROVIDER_FAILED'],
  ])('maps HTTP %i to %s', (status, code) => {
    const error = httpFailure(context, status, false)
    expect(error).toBeInstanceOf(MediaError)
    expect(error.code).toBe(code)
  })

  it('maps a policy refusal to MEDIA_PROVIDER_REFUSED whatever the status', () => {
    expect(httpFailure(context, 422, true)).toMatchObject({ code: 'MEDIA_PROVIDER_REFUSED', reason: 'provider' })
  })

  it('names the credential reference on a rejected key', () => {
    expect(httpFailure(context, 401, false).message).toBe(
      'acme rejected the credential (HTTP 401). Check the key stored under ACME_KEY.',
    )
  })
})

describe('credentials', () => {
  it('reads the value and refuses an absent or empty one', async () => {
    await expect(requireCredential('acme', 'ACME_KEY', () => Promise.resolve('v'))).resolves.toBe('v')
    for (const value of [undefined, '']) {
      await expect(requireCredential('acme', 'ACME_KEY', () => Promise.resolve(value))).rejects.toMatchObject({
        code: 'MEDIA_PROVIDER_NOT_CONFIGURED', message: 'acme has no credential. Store a key under ACME_KEY in the credential store.',
      })
    }
  })

  it('resolves through ctx.credentials on every call', async () => {
    const values = ['one', 'two']
    const resolve = vi.fn(() => Promise.resolve({ value: values.shift() as string, source: 'env' }))
    const ctx = new Context()
    ctx.provide('credentials', { resolve } as Partial<Context['credentials']> as Context['credentials'])
    const deps = contextDeps(ctx)
    expect(await deps.credentials('ACME_KEY')).toBe('one')
    expect(await deps.credentials('ACME_KEY')).toBe('two')
    expect(resolve).toHaveBeenCalledTimes(2)
    resolve.mockResolvedValueOnce(undefined as never)
    expect(await deps.credentials('ACME_KEY')).toBeUndefined()
  })

  it('uses the global fetch', async () => {
    const original = globalThis.fetch
    const stub = vi.fn(() => Promise.resolve(respond(200, 'hi')))
    globalThis.fetch = stub
    try {
      const response = await contextDeps(new Context()).fetch('https://x.test/', { method: 'GET' })
      expect(await response.text()).toBe('hi')
      expect(stub).toHaveBeenCalledWith('https://x.test/', { method: 'GET' })
    } finally {
      globalThis.fetch = original
    }
  })
})

describe('CloudClient', () => {
  const deps = (fetch: FetchLike, key: string | undefined) => ({
    fetch, sleep: instant(), credentials: () => Promise.resolve(key),
  })
  const reader = () => false

  it('returns the body of a 2xx answer', async () => {
    const client = new CloudClient('acme', 'ACME_KEY', settings, deps(() => Promise.resolve(respond(200, 'fine')), TEST_KEY), reader)
    expect(new TextDecoder().decode(await client.fetchOk('https://x.test/', post, NEVER))).toBe('fine')
  })

  it('maps a non-2xx answer to an actionable request failure', async () => {
    const client = new CloudClient('acme', 'ACME_KEY', settings, deps(() => Promise.resolve(respond(400, `bad ${TEST_KEY}`)), TEST_KEY), reader)
    const error = await client.fetchOk('https://x.test/', post, NEVER).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'MEDIA_INVALID_REQUEST', message: 'acme rejected the request (HTTP 400). Check the requested media settings.' })
  })

  it('fails when no credential is stored', async () => {
    const client = new CloudClient('acme', 'ACME_KEY', settings, deps(() => Promise.resolve(respond(200)), undefined), reader)
    await expect(client.key()).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED' })
  })
})

describe('parsing helpers', () => {
  const schema = z.object({ a: z.number() })
  const bytes = (text: string) => new TextEncoder().encode(text)

  it('parses valid JSON and rejects invalid JSON and wrong fields', () => {
    expect(parseBody('acme', schema, bytes('{"a":1}'))).toEqual({ a: 1 })
    expect(() => parseBody('acme', schema, bytes('<html>'))).toThrow('acme returned a response that is not JSON.')
    expect(() => parseBody('acme', schema, bytes('{"a":"x"}'))).toThrow('acme returned a response without the expected fields.')
  })

  it('parses an error body leniently', () => {
    expect(parseErrorBody(schema, bytes('{"a":1}'))).toEqual({ a: 1 })
    expect(parseErrorBody(schema, bytes('<html>'))).toBeUndefined()
    expect(parseErrorBody(schema, bytes('{"b":1}'))).toBeUndefined()
  })

  it('decodes base64 and refuses an empty image', () => {
    expect(Buffer.from(decodeBase64('acme', Buffer.from('abc').toString('base64'))).toString()).toBe('abc')
    expect(() => decodeBase64('acme', '')).toThrow('acme returned an empty image.')
  })

  it('identifies PNG, JPEG, WebP and GIF by signature and refuses the rest', () => {
    expect(sniffImageType('acme', solidPng(1, 1, [0, 0, 0]))).toBe('image/png')
    expect(sniffImageType('acme', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe('image/jpeg')
    expect(sniffImageType('acme', Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(sniffImageType('acme', Buffer.from('GIF89a......'))).toBe('image/gif')
    expect(() => sniffImageType('acme', Buffer.from('not an image'))).toThrow('acme returned bytes that are not a supported image.')
  })

  it('splits a count into batches', () => {
    expect(batches(12, 10)).toEqual([10, 2])
    expect(batches(4, 4)).toEqual([4])
    expect(batches(1, 10)).toEqual([1])
  })
})
