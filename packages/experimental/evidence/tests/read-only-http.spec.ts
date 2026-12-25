import { describe, expect, it, vi } from 'vitest'
import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import {
  ReadOnlyHttpClient,
  connectorCallResult,
  createReadOnlyFetchTransport,
  normalizeHttpBaseUrl,
  readOnlyHttpLimitFields,
  sleepUnlessAborted,
  type ReadOnlyHttpErrors,
  type ReadOnlyHttpRequest,
  type ReadOnlyHttpResponse,
} from '../src/index.ts'

class OwnedError extends Error {
  readonly code: string
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}

const ERRORS: ReadOnlyHttpErrors<'a' | 'b'> = {
  aborted: cause => new OwnedError('ABORTED', 'aborted', { cause }),
  unsupportedMethod: method => new OwnedError('METHOD', method),
  network: cause => new OwnedError('NETWORK', 'network', { cause }),
  bodyTooLarge: maxBytes => new OwnedError('BODY', String(maxBytes)),
  disposing: () => new OwnedError('DISPOSING', 'disposing'),
  disposed: () => new OwnedError('DISPOSED', 'disposed'),
  disabled: source => new OwnedError('DISABLED', source),
  responseTooLarge: (source, maxBytes) => new OwnedError('TOO_LARGE', `${source} ${String(maxBytes)}`),
  notFound: source => new OwnedError('NOT_FOUND', source),
  rateLimited: (source, attempts, status) => new OwnedError('RATE_LIMITED', `${source} ${String(attempts)} ${String(status)}`),
  retryAfterTooLong: (source, delayMs, maxBackoffMs) => new OwnedError('RETRY_AFTER', `${source} ${String(delayMs)} ${String(maxBackoffMs)}`),
  http: (source, status) => new OwnedError('HTTP', `${source} ${String(status)}`),
}

const LIMITS = {
  enabledSet: new Set<'a' | 'b'>(['a']),
  minIntervalMs: { a: 100, b: 0 },
  maxResponseBytes: 8,
  maxRetries: 2,
  baseBackoffMs: 10,
  maxBackoffMs: 50,
  requestTimeoutMs: 1000,
}

function fakeClock(start = 1_000_000): Clock & { advance: (ms: number) => void } {
  let now = start
  return { ...systemClock, now: () => new Date(now), advance: (ms) => { now += ms } }
}

function response(status: number, body = 'ok', headers: Record<string, string> = {}): ReadOnlyHttpResponse {
  return { status, headers, body: new TextEncoder().encode(body) }
}

function client(responses: ReadOnlyHttpResponse[], overrides: { readonly clock?: ReturnType<typeof fakeClock> } = {}) {
  const clock = overrides.clock ?? fakeClock()
  const sent: ReadOnlyHttpRequest[] = []
  const sleeps: number[] = []
  const http = new ReadOnlyHttpClient({
    limits: LIMITS,
    headers: { 'user-agent': 'ua', accept: 'application/json' },
    transport: {
      send: (request) => {
        sent.push(request)
        const next = responses.shift()
        if (next === undefined) throw new Error('no response queued')
        return Promise.resolve(next)
      },
    },
    clock,
    sleep: (ms) => {
      sleeps.push(ms)
      clock.advance(ms)
      return Promise.resolve()
    },
    errors: ERRORS,
  })
  return { http, sent, sleeps, clock }
}

async function failure(promise: Promise<unknown>): Promise<OwnedError> {
  const error = await promise.then(() => undefined, (cause: unknown) => cause)
  if (!(error instanceof OwnedError)) throw new Error('expected an OwnedError')
  return error
}

describe('ReadOnlyHttpClient', () => {
  it('sends default and request headers and stamps the retrieval time', async () => {
    const { http, sent, clock } = client([response(200)])
    const result = await http.request({ source: 'a', method: 'POST', url: 'https://x/q', body: '{}', headers: { accept: 'text/plain' } })
    expect(result.retrievedAt).toBe(clock.now().getTime())
    expect(sent[0]).toMatchObject({ method: 'POST', url: 'https://x/q', body: '{}', maxBytes: 8, headers: { 'user-agent': 'ua', accept: 'text/plain' } })
  })

  it('omits an absent body and spaces requests of one source', async () => {
    const { http, sent, sleeps } = client([response(200), response(200)])
    await http.request({ source: 'a', method: 'GET', url: 'https://x/1' })
    await http.request({ source: 'a', method: 'GET', url: 'https://x/2' })
    expect('body' in (sent[0] ?? {})).toBe(false)
    expect(sleeps).toEqual([100])
  })

  it('does not wait once the spacing of a source has already passed', async () => {
    const { http, sleeps, clock } = client([response(200), response(200)])
    await http.request({ source: 'a', method: 'GET', url: 'https://x/1' })
    clock.advance(LIMITS.minIntervalMs.a)
    await http.request({ source: 'a', method: 'GET', url: 'https://x/2' })
    expect(sleeps).toEqual([])
  })

  it('retries 429 and 503 after a backoff or Retry-After seconds, then waits out the rest of the spacing', async () => {
    const { http, sleeps } = client([response(429), response(503, '', { 'retry-after': '0' }), response(200)])
    await http.request({ source: 'a', method: 'GET', url: 'https://x' })
    expect(sleeps).toEqual([10, 90, 0, 100])
  })

  it('honors an HTTP-date Retry-After, then waits out the spacing', async () => {
    const clock = fakeClock(Date.parse('2026-01-01T00:00:00Z'))
    const { http, sleeps } = client([response(429, '', { 'retry-after': 'Thu, 01 Jan 2026 00:00:00 GMT' }), response(200)], { clock })
    await http.request({ source: 'a', method: 'GET', url: 'https://x' })
    expect(sleeps).toEqual([0, 100])
  })

  it('backs off when Retry-After is not a time it can read', async () => {
    const { http, sleeps } = client([response(429, '', { 'retry-after': 'soon' }), response(200)])
    await http.request({ source: 'a', method: 'GET', url: 'https://x' })
    expect(sleeps[0]).toBe(10)
  })

  it('cancels a request with its caller, and serves the next one after a wait that was cancelled', async () => {
    const clock = fakeClock()
    const seen: AbortSignal[] = []
    let cancelled = false
    const http = new ReadOnlyHttpClient({
      limits: LIMITS,
      headers: {},
      transport: {
        send: (request) => {
          seen.push(request.signal)
          return Promise.resolve(response(200))
        },
      },
      clock,
      sleep: () => cancelled ? Promise.resolve() : Promise.reject(new OwnedError('ABORTED', 'wait cancelled')),
      errors: ERRORS,
    })
    const caller = new AbortController()
    await http.request({ source: 'a', method: 'GET', url: 'u', signal: caller.signal })
    const waiting = failure(http.request({ source: 'a', method: 'GET', url: 'u' }))
    const next = waiting.then(() => { cancelled = true })
    const queued = http.request({ source: 'a', method: 'GET', url: 'u' })
    expect((await waiting).code).toBe('ABORTED')
    await next
    await queued.catch(() => undefined)
    await http.request({ source: 'a', method: 'GET', url: 'u' })
    caller.abort()
    expect(seen[0]?.aborted).toBe(true)
    expect(seen.at(-1)?.aborted).toBe(false)
  })

  it('builds each request failure through the caller errors', async () => {
    expect(await failure(client([]).http.request({ source: 'b', method: 'GET', url: 'u' }))).toMatchObject({ code: 'DISABLED', message: 'b' })
    expect((await failure(client([response(200, '123456789')]).http.request({ source: 'a', method: 'GET', url: 'u' }))).code).toBe('TOO_LARGE')
    expect((await failure(client([response(404)]).http.request({ source: 'a', method: 'GET', url: 'u' }))).code).toBe('NOT_FOUND')
    expect((await failure(client([response(500)]).http.request({ source: 'a', method: 'GET', url: 'u' }))).message).toBe('a 500')
    expect((await failure(client([response(429), response(429), response(429)]).http.request({ source: 'a', method: 'GET', url: 'u' }))).message)
      .toBe('a 2 429')
    expect((await failure(client([response(503, '', { 'retry-after': '60' })]).http.request({ source: 'a', method: 'GET', url: 'u' }))).message)
      .toBe('a 60000 50')
  })

  it('rejects later requests after disposal and aborts with the disposing reason', async () => {
    const { http } = client([])
    await http.dispose()
    await http.dispose()
    expect((await failure(http.request({ source: 'a', method: 'GET', url: 'u' }))).code).toBe('DISPOSED')

    let seen: AbortSignal | undefined
    const pending = new ReadOnlyHttpClient({
      limits: LIMITS,
      headers: {},
      transport: {
        send: (request) => {
          seen = request.signal
          return new Promise<ReadOnlyHttpResponse>((_resolve, reject) => {
            request.signal.addEventListener('abort', () => { reject(request.signal.reason as Error) })
          })
        },
      },
      clock: fakeClock(),
      sleep: () => Promise.resolve(),
      errors: ERRORS,
    })
    const running = failure(pending.request({ source: 'a', method: 'GET', url: 'u' }))
    await vi.waitFor(() => { expect(seen).toBeDefined() })
    await pending.dispose()
    expect((await running).code).toBe('DISPOSING')
  })
})

describe('sleepUnlessAborted', () => {
  it('resolves at once for no wait, after the wait, and rejects on abort', async () => {
    await expect(sleepUnlessAborted(0, undefined, ERRORS)).resolves.toBeUndefined()
    await expect(sleepUnlessAborted(1, new AbortController().signal, ERRORS)).resolves.toBeUndefined()
    const aborted = new AbortController()
    aborted.abort('gone')
    expect(await failure(sleepUnlessAborted(5, aborted.signal, ERRORS))).toMatchObject({ code: 'ABORTED', cause: 'gone' })
    const later = new AbortController()
    const waiting = failure(sleepUnlessAborted(10_000, later.signal, ERRORS))
    later.abort('late')
    expect(await waiting).toMatchObject({ code: 'ABORTED', cause: 'late' })
  })
})

describe('createReadOnlyFetchTransport', () => {
  const request = (overrides: Partial<ReadOnlyHttpRequest> = {}): ReadOnlyHttpRequest => ({
    method: 'GET', url: 'https://x', headers: { a: '1' }, signal: new AbortController().signal, maxBytes: 4, ...overrides,
  })

  it('refuses methods outside the accepted set and wraps fetch failures', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    expect((await failure(createReadOnlyFetchTransport(fetchImpl, ['GET'], ERRORS).send(request({ method: 'POST' })))).message).toBe('POST')
    expect(fetchImpl).not.toHaveBeenCalled()
    const cause = new Error('offline')
    fetchImpl.mockRejectedValueOnce(cause)
    expect(await failure(createReadOnlyFetchTransport(fetchImpl, ['GET'], ERRORS).send(request()))).toMatchObject({ code: 'NETWORK', cause })
  })

  it('returns lowercased headers and the body, forwarding a body only when present', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(new Response('abc', { status: 201, headers: { 'X-Test': 'v' } })))
    const transport = createReadOnlyFetchTransport(fetchImpl, ['GET', 'POST'], ERRORS)
    const result = await transport.send(request())
    expect(result.status).toBe(201)
    expect(result.headers['x-test']).toBe('v')
    expect(new TextDecoder().decode(result.body)).toBe('abc')
    expect(fetchImpl.mock.calls[0]?.[1]).not.toHaveProperty('body')
    await transport.send(request({ method: 'POST', body: '{}' }))
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: '{}', redirect: 'manual' })
  })

  it('follows redirects, giving the key only to the server it was meant for', async () => {
    const answers: Record<string, [number, string?]> = {
      'http://a/1': [301, 'https://a/2'], 'https://a/2': [307, '/3'], 'https://a/3': [302, 'https://b/4'], 'https://b/4': [200],
      'https://a/loop': [302, '/loop'], 'https://a/file': [302, 'file:///etc/passwd'], 'https://a/bare': [304],
    }
    const fetchImpl = vi.fn<typeof fetch>((input) => {
      const [status, location] = answers[input as string]!
      return Promise.resolve(new Response(null, { status, ...location === undefined ? {} : { headers: { location } } }))
    })
    const transport = createReadOnlyFetchTransport(fetchImpl, ['GET', 'POST'], ERRORS)
    const headers = { 'x-api-key': 'k', accept: 'json' }
    expect((await transport.send(request({ url: 'http://a/1', headers }))).status).toBe(200)
    expect(fetchImpl.mock.calls.map(([url, init]) => [url, init?.headers])).toEqual([
      ['http://a/1', headers], ['https://a/2', headers], ['https://a/3', headers], ['https://b/4', { accept: 'json' }],
    ])
    fetchImpl.mockClear()
    await transport.send(request({ method: 'POST', url: 'https://a/3', body: '{}', headers: { ...headers, 'content-type': 'json' } }))
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({ method: 'GET', headers: { accept: 'json' } })
    expect(fetchImpl.mock.calls[1]?.[1]).not.toHaveProperty('body')
    for (const url of ['https://a/loop', 'https://a/file']) {
      expect(await failure(transport.send(request({ url })))).toMatchObject({ code: 'NETWORK' })
    }
    expect((await transport.send(request({ url: 'https://a/bare' }))).status).toBe(304)
  })

  it('reads a body whose declared size is within the cap', async () => {
    const small = createReadOnlyFetchTransport(() => Promise.resolve(new Response('ab', { headers: { 'content-length': '2' } })), ['GET'], ERRORS)
    expect((await small.send(request())).body.byteLength).toBe(2)
  })

  it('caps declared and streamed bodies, and reads a missing body as empty', async () => {
    const declared = createReadOnlyFetchTransport(() => Promise.resolve(new Response('abcdef', { headers: { 'content-length': '6' } })), ['GET'], ERRORS)
    expect((await failure(declared.send(request()))).code).toBe('BODY')
    const streamed = createReadOnlyFetchTransport(() => Promise.resolve(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('abc'))
        controller.enqueue(new TextEncoder().encode('def'))
        controller.close()
      },
    }))), ['GET'], ERRORS)
    expect((await failure(streamed.send(request()))).code).toBe('BODY')
    const empty = createReadOnlyFetchTransport(() => Promise.resolve(new Response(null, { status: 204 })), ['GET'], ERRORS)
    expect((await empty.send(request())).body.byteLength).toBe(0)
  })
})

describe('configuration helpers', () => {
  it('normalizes http base URLs and rejects others through the caller', () => {
    const reject = (message: string): never => { throw new Error(message) }
    expect(normalizeHttpBaseUrl('baseUrls.x', ' https://example.org/api/// ', reject)).toBe('https://example.org/api')
    expect(() => normalizeHttpBaseUrl('baseUrls.x', 'not a url', reject)).toThrow('baseUrls.x must be a valid http or https URL')
    expect(() => normalizeHttpBaseUrl('baseUrls.x', 'ftp://example.org', reject)).toThrow('without embedded credentials')
    expect(() => normalizeHttpBaseUrl('baseUrls.x', 'https://user:pw@example.org', reject)).toThrow('without embedded credentials')
  })

  it('declares the limit fields with their defaults', () => {
    expect(readOnlyHttpLimitFields.requestTimeoutMs(undefined)).toBe(30_000)
    expect(readOnlyHttpLimitFields.maxResponseBytes(undefined)).toBe(10 * 1024 * 1024)
    expect(readOnlyHttpLimitFields.maxRetries(undefined)).toBe(3)
    expect(readOnlyHttpLimitFields.baseBackoffMs(undefined)).toBe(1000)
    expect(readOnlyHttpLimitFields.maxBackoffMs(undefined)).toBe(60_000)
  })
})

describe('connectorCallResult', () => {
  const isOwned = (error: unknown): error is OwnedError => error instanceof OwnedError

  it('returns the value as JSON text, a coded failure as error text, and rethrows other errors', async () => {
    expect(await connectorCallResult(() => Promise.resolve({ a: 1 }), isOwned)).toEqual({ content: [{ type: 'text', text: '{"a":1}' }] })
    expect(await connectorCallResult(() => Promise.reject(new OwnedError('X_CODE', 'bad input')), isOwned))
      .toEqual({ content: [{ type: 'text', text: 'X_CODE: bad input' }], isError: true })
    const other = new Error('boom')
    await expect(connectorCallResult(() => Promise.reject(other), isOwned)).rejects.toBe(other)
  })
})
