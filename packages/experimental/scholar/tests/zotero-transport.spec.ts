/** The default transport: one origin, no redirects, bounded bodies, and failures that do not carry the request. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import { createZoteroFetchTransport, zoteroItemKey, type ZoteroHttpRequest } from '../src/zotero.ts'
import { SECRET, bootZotero, call, LoopbackServer, rejectedWith, textOf, type ZoteroWorld } from './support/zotero-harness.ts'

const servers: LoopbackServer[] = []
let world: ZoteroWorld | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  await world?.dispose()
  world = undefined
  await Promise.all(servers.splice(0).map(server => server.close()))
})

async function serve(handler?: Parameters<typeof LoopbackServer.start>[0]): Promise<LoopbackServer> {
  const server = await LoopbackServer.start(handler)
  servers.push(server)
  return server
}

function request(server: LoopbackServer, patch: Partial<ZoteroHttpRequest> = {}): ZoteroHttpRequest {
  return {
    method: 'GET',
    url: `${server.url}/users/1/items`,
    headers: { 'zotero-api-key': SECRET, accept: 'application/json' },
    origin: server.url,
    maxBytes: 1000,
    timeoutMs: 2000,
    ...patch,
  }
}

describe('over a loopback server', () => {
  it('sends method, headers, and body, and returns status, lowercase headers, and bytes', async () => {
    const server = await serve(() => ({ status: 201, headers: { 'Last-Modified-Version': '9' }, body: '{"ok":true}' }))
    const transport = createZoteroFetchTransport()

    const response = await transport(request(server, { method: 'POST', body: '[1]', headers: { 'zotero-api-key': SECRET, 'content-type': 'application/json' } }))

    expect(response.status).toBe(201)
    expect(response.headers['last-modified-version']).toBe('9')
    expect(new TextDecoder().decode(response.body)).toBe('{"ok":true}')
    expect(server.requests[0]).toMatchObject({ method: 'POST', body: '[1]', headers: { 'zotero-api-key': SECRET } })
  })

  it('passes a 304 through and reads an empty body', async () => {
    const server = await serve(() => ({ status: 304 }))
    const response = await createZoteroFetchTransport()(request(server))
    expect(response.status).toBe(304)
    expect(response.body).toHaveLength(0)
  })

  it('does not follow a redirect and does not send the key to its target', async () => {
    const target = await serve()
    const server = await serve(() => ({ status: 302, headers: { location: `${target.url}/stolen` } }))
    const error = await createZoteroFetchTransport()(request(server)).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'ZOTERO_TRANSPORT_FAILED', status: 302 })
    expect(target.requests).toHaveLength(0)
  })

  it('refuses a URL outside the request origin without sending it', async () => {
    const server = await serve()
    const other = await serve()
    const error = await createZoteroFetchTransport()(request(server, { url: `${other.url}/users/1/items` })).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'ZOTERO_TRANSPORT_FAILED' })
    expect(other.requests).toHaveLength(0)
  })

  it('rejects a body above the limit by its declared length', async () => {
    const server = await serve(() => ({ body: 'x'.repeat(2000) }))
    await expect(createZoteroFetchTransport()(request(server))).rejects.toMatchObject({ code: 'ZOTERO_TOO_LARGE' })
  })

  it('fails with a transport error when nothing listens, without the key', async () => {
    const server = await serve()
    const req = request(server)
    await server.close()
    servers.length = 0
    const error = await createZoteroFetchTransport()(req).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'ZOTERO_TRANSPORT_FAILED' })
    expect(JSON.stringify(error) + (error as Error).message).not.toContain(SECRET)
    expect((error as Error).cause).toBeUndefined()
  })

  it('abandons a slow response at the timeout and at a caller abort', async () => {
    const server = await serve(() => ({ delayMs: 500, body: '[]' }))
    await expect(createZoteroFetchTransport()(request(server, { timeoutMs: 30 }))).rejects.toMatchObject({ code: 'ZOTERO_TRANSPORT_FAILED' })
    const controller = new AbortController()
    const pending = createZoteroFetchTransport()(request(server), controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'ZOTERO_ABORTED' })
  })

  it('uses the runtime fetch when none is injected', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('[]', { status: 200 }))
    const response = await createZoteroFetchTransport()({ method: 'GET', url: 'https://api.zotero.org/users/1/items', headers: {}, origin: 'https://api.zotero.org', maxBytes: 10, timeoutMs: 1000 })
    expect(response.status).toBe(200)
    expect(spy).toHaveBeenCalledOnce()
    expect(spy.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual', method: 'GET' })
  })
})

describe('over an injected fetch', () => {
  const GET: ZoteroHttpRequest = { method: 'GET', url: 'https://api.zotero.org/users/1/items', headers: { 'zotero-api-key': SECRET }, origin: 'https://api.zotero.org', maxBytes: 10, timeoutMs: 1000 }

  it('rejects a streamed body above the limit that declared no length', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8))
        controller.enqueue(new Uint8Array(8))
        controller.close()
      },
    })
    const transport = createZoteroFetchTransport(() => Promise.resolve(new Response(stream)))
    await expect(transport(GET)).rejects.toMatchObject({ code: 'ZOTERO_TOO_LARGE' })
  })

  it('reports a body stream that fails without carrying the underlying error', async () => {
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.error(new Error(`stream broke with ${SECRET}`)) } })
    const transport = createZoteroFetchTransport(() => Promise.resolve(new Response(stream)))
    const error = await transport(GET).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'ZOTERO_TRANSPORT_FAILED' })
    expect((error as Error).message).not.toContain(SECRET)
  })

  it('reports a rejected fetch as a transport failure without the underlying message', async () => {
    const transport = createZoteroFetchTransport(() => Promise.reject(new TypeError(`fetch failed for ${SECRET}`)))
    const error = await transport(GET).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'ZOTERO_TRANSPORT_FAILED', message: 'request failed before a response arrived' })
  })

  it('reports an aborted caller as an abort', async () => {
    const controller = new AbortController()
    controller.abort()
    const transport = createZoteroFetchTransport(() => Promise.reject(new DOMException('aborted', 'AbortError')))
    await expect(transport(GET, controller.signal)).rejects.toMatchObject({ code: 'ZOTERO_ABORTED' })
  })
})

describe('plugin over a local Zotero server', () => {
  it('reads the library and performs an approved write through real HTTP', async () => {
    const server = await serve((received) => {
      if (received.method === 'POST') return { headers: { 'Last-Modified-Version': '8' }, body: JSON.stringify({ successful: { 0: { key: 'NEWW2222', version: 8 } }, failed: {} }) }
      return { headers: { 'Last-Modified-Version': '7', 'Total-Results': '1' }, body: JSON.stringify([{ key: 'KAAA2222', version: 7, data: { name: 'Local' } }]) }
    })
    world = await bootZotero({
      transport: createZoteroFetchTransport(),
      approval: 'allowed-once',
      config: { libraryId: 12345, apiKeyRef: 'ZOTERO_API_KEY', baseUrl: server.url, minIntervalMs: 0 },
    })

    expect((await world.zotero.collections()).collections.map(collection => collection.name)).toEqual(['Local'])
    const written = await call(world, 'zotero_write', { action: 'add_note', parentItem: 'PAPR2222', note: 'hello' })
    expect(textOf(written)).toContain('item NEWW2222 is now at library version 8')

    expect(server.requests.map(received => `${received.method} ${received.url.split('?')[0]}`)).toEqual(['GET /users/12345/collections', 'POST /users/12345/items'])
    expect(server.requests.every(received => received.headers['zotero-api-key'] === SECRET)).toBe(true)
    expect(server.requests.every(received => !received.url.includes(SECRET))).toBe(true)
    await rejectedWith(world.zotero.write({ kind: 'add-note', parentItem: zoteroItemKey('PAPR2222'), note: 'x' }, { sessionId: SessionId('none'), callId: ToolCallId('none') }), 'ZOTERO_APPROVAL_REQUIRED')
  })
})
