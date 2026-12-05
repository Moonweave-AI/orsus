/** Default fetch transport: redirects inside allowed hosts, size caps, and failure mapping, over a fake `fetch`. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScholarError, createFetchTransport, type ScholarHttpRequest } from '../src/index.ts'
import { rejectedWith } from './support/harness.ts'

const REQUEST: ScholarHttpRequest = {
  url: 'https://api.openalex.org/works?search=x',
  headers: { 'user-agent': 'test' },
  allowedHosts: ['api.openalex.org', 'cdn.openalex.org'],
  maxBytes: 1000,
  timeoutMs: 5000,
  maxRedirects: 2,
  source: 'openalex',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

interface FetchCall {
  readonly url: string
  readonly init: RequestInit | undefined
}

function fakeFetch(...responses: (Response | Error)[]): { readonly send: typeof fetch; readonly calls: FetchCall[] } {
  const calls: FetchCall[] = []
  const queue = [...responses]
  const send: typeof fetch = (input, init) => {
    calls.push({ url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init })
    const next = queue.shift()
    if (next === undefined) return Promise.reject(new Error('no response scripted'))
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
  }
  return { send, calls }
}

describe('response reading', () => {
  it('returns status, lowercase headers, and body bytes, sending a manual-redirect GET', async () => {
    const { send, calls } = fakeFetch(new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json', 'Retry-After': '3' } }))

    const response = await createFetchTransport(send)(REQUEST)

    expect(new TextDecoder().decode(response.body)).toBe('{"ok":true}')
    expect(response.status).toBe(200)
    expect(response.headers).toMatchObject({ 'content-type': 'application/json', 'retry-after': '3' })
    expect(calls[0]!.init).toMatchObject({ method: 'GET', redirect: 'manual', headers: { 'user-agent': 'test' } })
    expect(calls[0]!.init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('returns an empty body for a bodiless response', async () => {
    const { send } = fakeFetch(new Response(null, { status: 204 }))
    const response = await createFetchTransport(send)(REQUEST)
    expect(response).toMatchObject({ status: 204, body: new Uint8Array() })
  })

  it('refuses a body that declares more than maxBytes before reading it', async () => {
    const { send } = fakeFetch(new Response('x', { headers: { 'content-length': '5000' } }))
    await rejectedWith(createFetchTransport(send)(REQUEST), 'SCHOLAR_TOO_LARGE')
  })

  it('stops reading a body that grows past maxBytes without declaring its length', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(600))
        controller.enqueue(new Uint8Array(600))
        controller.close()
      },
    })
    const { send } = fakeFetch(new Response(stream))
    await rejectedWith(createFetchTransport(send)(REQUEST), 'SCHOLAR_TOO_LARGE')
  })

  it('maps a body stream failure to SCHOLAR_TRANSPORT_FAILED and keeps the cause', async () => {
    const cause = new Error('socket reset')
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.error(cause) } })
    const { send } = fakeFetch(new Response(stream))

    const error = await rejectedWith(createFetchTransport(send)(REQUEST), 'SCHOLAR_TRANSPORT_FAILED')

    expect(error.cause).toBe(cause)
  })

  it('reports a caller abort during the body as SCHOLAR_ABORTED', async () => {
    const controller = new AbortController()
    const stream = new ReadableStream<Uint8Array>({ start() { controller.abort() }, pull() { throw new Error('aborted') } })
    const { send } = fakeFetch(new Response(stream))
    await rejectedWith(createFetchTransport(send)(REQUEST, controller.signal), 'SCHOLAR_ABORTED')
  })
})

describe('redirects', () => {
  const redirect = (location: string, status = 302): Response => new Response(null, { status, headers: { location } })

  it('follows relative and absolute redirects inside the allowed hosts', async () => {
    const { send, calls } = fakeFetch(redirect('/v2/works'), redirect('https://cdn.openalex.org/file', 301), new Response('done'))

    const response = await createFetchTransport(send)(REQUEST)

    expect(new TextDecoder().decode(response.body)).toBe('done')
    expect(calls.map(call => call.url)).toEqual(['https://api.openalex.org/works?search=x', 'https://api.openalex.org/v2/works', 'https://cdn.openalex.org/file'])
  })

  it('refuses a redirect to another host, to plain HTTP, and past maxRedirects', async () => {
    for (const location of ['https://evil.example/steal', 'http://api.openalex.org/works']) {
      const { send } = fakeFetch(redirect(location))
      await rejectedWith(createFetchTransport(send)(REQUEST), 'SCHOLAR_TRANSPORT_FAILED')
    }
    const { send } = fakeFetch(redirect('/a'), redirect('/b'), redirect('/c'))
    const error = await rejectedWith(createFetchTransport(send)(REQUEST), 'SCHOLAR_TRANSPORT_FAILED')
    expect(error.message).toBe('too many redirects')
  })

  it('refuses a first request outside the allowed hosts', async () => {
    const { send, calls } = fakeFetch()
    await rejectedWith(createFetchTransport(send)({ ...REQUEST, url: 'https://evil.example/' }), 'SCHOLAR_TRANSPORT_FAILED')
    expect(calls).toHaveLength(0)
  })

  it('returns a redirect status that names no location as the response', async () => {
    const { send } = fakeFetch(new Response(null, { status: 304 }), new Response(null, { status: 301 }))
    expect((await createFetchTransport(send)(REQUEST)).status).toBe(304)
    expect((await createFetchTransport(send)(REQUEST)).status).toBe(301)
  })

  it('maps a malformed redirect location to SCHOLAR_TRANSPORT_FAILED', async () => {
    const { send } = fakeFetch(redirect('https://[::1'))
    const error = await rejectedWith(createFetchTransport(send)(REQUEST), 'SCHOLAR_TRANSPORT_FAILED')
    expect(error.source).toBe('openalex')
    expect(error.cause).toBeInstanceOf(TypeError)
  })
})

describe('failures', () => {
  it('maps a rejected fetch to SCHOLAR_TRANSPORT_FAILED without echoing the URL', async () => {
    const cause = new TypeError('fetch failed')
    const { send } = fakeFetch(cause)

    const error = await rejectedWith(createFetchTransport(send)(REQUEST), 'SCHOLAR_TRANSPORT_FAILED')

    expect(error.cause).toBe(cause)
    expect(error.message).not.toContain('openalex')
    expect(error.source).toBe('openalex')
  })

  it('maps a caller abort to SCHOLAR_ABORTED', async () => {
    const send: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>{  reject(new DOMException('aborted', 'AbortError')) })
    })
    const controller = new AbortController()
    const pending = rejectedWith(createFetchTransport(send)(REQUEST, controller.signal), 'SCHOLAR_ABORTED')

    controller.abort()

    await pending
  })

  it('abandons a request after timeoutMs and reports it as a transport failure', async () => {
    const send: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>{  reject(new DOMException('timed out', 'TimeoutError')) })
    })
    const error = await rejectedWith(createFetchTransport(send)({ ...REQUEST, timeoutMs: 10 }), 'SCHOLAR_TRANSPORT_FAILED')
    expect(error).toBeInstanceOf(ScholarError)
  })
})

describe('default fetch', () => {
  it('calls the runtime fetch when none is injected', async () => {
    const stub = vi.fn<typeof fetch>(() => Promise.resolve(new Response('global')))
    vi.stubGlobal('fetch', stub)

    const response = await createFetchTransport()(REQUEST)

    expect(new TextDecoder().decode(response.body)).toBe('global')
    expect(stub).toHaveBeenCalledOnce()
  })
})
