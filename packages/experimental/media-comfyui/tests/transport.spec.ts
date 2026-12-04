import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { tunnelTransport, type TunnelTransportOptions } from '../src/transport.ts'

interface Seen {
  method: string | undefined
  url: string | undefined
  headers: IncomingMessage['headers']
  body: string
}

describe('tunnelTransport', () => {
  let server: Server
  let port: number
  let seen: Seen[]
  let handler: (request: IncomingMessage, response: ServerResponse) => void
  let opened: number

  beforeEach(async () => {
    seen = []
    opened = 0
    handler = (_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}') }
    server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        seen.push({ method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString('utf8') })
        handler(request, response)
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })
  afterEach(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => { resolve() }))
  })

  function transport(overrides: Partial<TunnelTransportOptions> = {}): ReturnType<typeof tunnelTransport> {
    return tunnelTransport({
      connect: () => { opened += 1; return connect({ host: '127.0.0.1', port }) },
      host: 'comfy.internal', port: 8188, requestTimeoutMs: 5000, maxResponseBytes: 1024, ...overrides,
    })
  }

  it('sends a GET over a fresh stream and returns status and body', async () => {
    const response = await transport()({ method: 'GET', path: '/queue?x=1' }, new AbortController().signal)
    expect(response.status).toBe(200)
    expect(Buffer.from(response.body).toString()).toBe('{"ok":true}')
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/queue?x=1', body: '' })
    expect(seen[0]?.headers.host).toBe('comfy.internal:8188')
    expect(seen[0]?.headers.connection).toBe('close')
    expect(opened).toBe(1)
  })

  it('sends a body with its length and caller headers', async () => {
    const body = Buffer.from('{"a":1}')
    await transport()({ method: 'POST', path: '/prompt', headers: { 'content-type': 'application/json' }, body }, new AbortController().signal)
    expect(seen[0]).toMatchObject({ method: 'POST', body: '{"a":1}' })
    expect(seen[0]?.headers['content-length']).toBe('7')
    expect(seen[0]?.headers['content-type']).toBe('application/json')
  })

  it('returns error statuses as responses', async () => {
    handler = (_request, response) => { response.writeHead(404).end('nope') }
    const response = await transport()({ method: 'GET', path: '/x' }, new AbortController().signal)
    expect(response.status).toBe(404)
  })

  it('fails when the response is larger than the limit', async () => {
    handler = (_request, response) => { response.writeHead(200).end('x'.repeat(4096)) }
    await expect(transport({ maxResponseBytes: 100 })({ method: 'GET', path: '/big' }, new AbortController().signal)).rejects.toThrow()
  })

  it('fails with the opener error as the cause when the stream cannot be opened', async () => {
    const failing = transport({ connect: () => { throw new Error('relay refused') } })
    await expect(failing({ method: 'GET', path: '/' }, new AbortController().signal))
      .rejects.toMatchObject({ message: 'could not open a stream to the server', cause: { message: 'relay refused' } })
  })

  it('fails when the connection breaks before an answer', async () => {
    handler = (request) => { request.socket.destroy() }
    await expect(transport()({ method: 'GET', path: '/' }, new AbortController().signal)).rejects.toThrow()
  })

  it('times out and ends the stream', async () => {
    handler = () => {}
    const slow = transport({ requestTimeoutMs: 50 })
    await expect(slow({ method: 'GET', path: '/' }, new AbortController().signal)).rejects.toMatchObject({ name: 'TimeoutError' })
  })

  it('ends the request when the caller aborts, also when it was aborted before', async () => {
    handler = () => {}
    const controller = new AbortController()
    const pending = transport()({ method: 'GET', path: '/' }, controller.signal)
    await expect.poll(() => seen.length).toBe(1)
    controller.abort(new Error('stop now'))
    await expect(pending).rejects.toThrow('stop now')
    const aborted = new AbortController()
    aborted.abort(new Error('already'))
    await expect(transport()({ method: 'GET', path: '/' }, aborted.signal)).rejects.toThrow('already')
  })
})
