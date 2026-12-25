/** Failure and edge behavior of the placement transports, driven through controllable fake processes. */
import { createServer } from 'node:http'
import { PassThrough } from 'node:stream'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import * as McpClient from '../src/index.ts'
import { resolvePlacement } from '../src/placement.ts'
import { createForwardedFetch, ForwardedHttpTransport, RelayTunnel } from '../src/relay.ts'
import { SubprocessTransport } from '../src/subprocess-transport.ts'

interface FakeProcess {
  readonly handle: SubprocessHandle
  readonly stdin: PassThrough
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  readonly exit: (code: number | null) => void
  readonly crash: (error: unknown) => void
  readonly terminated: () => number
  readonly spec: SubprocessSpawnSpec
}

/** A runtime whose processes the test steers; `ignoreEof` keeps a process alive until terminated. */
function fakeRuntime(options: { ignoreEof?: boolean; failWait?: boolean } = {}): { runtime: SubprocessRuntime; spawned: FakeProcess[] } {
  const spawned: FakeProcess[] = []
  const runtime: Pick<SubprocessRuntime, 'spawn'> = {
    spawn(spec) {
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      const stderr = new PassThrough()
      const done = Promise.withResolvers<{ exitCode: number | null; signal: null }>()
      void done.promise.catch(() => {})
      let terminations = 0
      const exit = (code: number | null): void => { stdout.end(); done.resolve({ exitCode: code, signal: null }) }
      if (options.ignoreEof !== true) stdin.on('finish', () => { exit(0) })
      const handle: SubprocessHandle = {
        stdin, stdout, stderr, control: undefined, collected: {}, done: done.promise,
        terminate: () => { terminations++; exit(null) },
        waitForExit: async (signal) => {
          if (options.failWait === true) throw new Error('range unobservable')
          if (signal === undefined) { await done.promise; return true }
          return await Promise.race([done.promise.then(() => true), new Promise<boolean>((resolve) => {
            signal.addEventListener('abort', () => { resolve(false) }, { once: true })
          })])
        },
      }
      spawned.push({ handle, stdin, stdout, stderr, exit, crash: (error) => { done.reject(error) }, terminated: () => terminations, spec })
      return handle
    },
  }
  return { runtime: runtime as SubprocessRuntime, spawned }
}

function transport(
  runtime: SubprocessRuntime, release = () => Promise.resolve(), lost: Promise<void> = new Promise(() => {}), graceMs = 20,
): SubprocessTransport {
  return new SubprocessTransport({ runtime, argv: ['server'], cwd: '/workspace', env: { A: '1' }, graceMs, release, lost })
}

describe('SubprocessTransport', () => {
  it('initializes a server that never answers the discovery probe', async () => {
    const { runtime, spawned } = fakeRuntime()
    const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode: 'auto', probe: { timeoutMs: 20 } } })
    const connecting = client.connect(transport(runtime))
    await expect.poll(() => spawned.length).toBe(1)
    let buffered = ''
    spawned[0]?.stdin.on('data', (chunk: Buffer) => {
      buffered += chunk.toString()
      const lines = buffered.split('\n')
      buffered = lines.pop() ?? ''
      for (const line of lines) {
        const request = JSON.parse(line) as { id?: unknown; method: string }
        if (request.method !== 'initialize') continue
        spawned[0]?.stdout.write(`${JSON.stringify({
          jsonrpc: '2.0', id: request.id,
          result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'silent', version: '1' } },
        })}\n`)
      }
    })
    await connecting
    expect(client.getProtocolEra()).toBe('legacy')
    await client.close()
  })

  it('frames messages, rejects a second start, and ends the process on close', async () => {
    const { runtime, spawned } = fakeRuntime()
    let released = 0
    const t = transport(runtime, () => { released++; return Promise.resolve() })
    const seen: unknown[] = []
    const errors: Error[] = []
    let closed = 0
    t.onmessage = (message) => { seen.push(message) }
    t.onerror = (error) => { errors.push(error) }
    t.onclose = () => { closed++ }
    await expect(t.send({ jsonrpc: '2.0', method: 'x' })).rejects.toThrow('not connected')
    await t.start()
    await expect(t.start()).rejects.toThrow('already started')
    expect(spawned[0]?.spec).toMatchObject({ argv: ['server'], cwd: '/workspace', env: { A: '1' } })
    spawned[0]?.stdout.write('{"foo":1}\n{"jsonrpc":"2.0","method":"ping"}\n')
    await expect.poll(() => seen.length).toBe(1)
    expect(errors).toHaveLength(1)
    const written: string[] = []
    spawned[0]?.stdin.on('data', (chunk: Buffer) => { written.push(chunk.toString()) })
    await t.send({ jsonrpc: '2.0', method: 'x' })
    expect(written.join('')).toContain('"method":"x"')
    spawned[0]?.stdout.emit('error', new Error('pipe'))
    spawned[0]?.stdin.emit('error', new Error('pipe'))
    expect(errors).toHaveLength(3)
    await t.close()
    await t.close()
    expect(released).toBe(1)
    expect(closed).toBe(1)
    await expect(t.send({ jsonrpc: '2.0', method: 'x' })).rejects.toThrow('not connected')
    await expect(t.start()).rejects.toThrow('already started')
  })

  it('terminates a process that ignores end of input after the grace period', async () => {
    const { runtime, spawned } = fakeRuntime({ ignoreEof: true })
    const t = transport(runtime)
    await t.start()
    await t.close()
    expect(spawned[0]?.terminated()).toBe(1)
  })

  it('releases the placement and reports close when the process exits or crashes', async () => {
    for (const how of ['exit', 'crash'] as const) {
      const { runtime, spawned } = fakeRuntime()
      let released = 0
      const t = transport(runtime, () => { released++; return Promise.resolve() })
      const errors: string[] = []
      t.onerror = (error) => { errors.push(error.message) }
      const closed = new Promise<void>((resolve) => { t.onclose = resolve })
      await t.start()
      if (how === 'exit') spawned[0]?.exit(1)
      else spawned[0]?.crash(new Error('connection lost'))
      await closed
      expect(released).toBe(1)
      expect(errors).toEqual(how === 'crash' ? ['connection lost'] : [])
    }
  })

  it('reports an unobservable process range and a failed release together', async () => {
    const { runtime } = fakeRuntime({ failWait: true })
    const t = transport(runtime, () => Promise.reject(new Error('release failed')))
    await t.start()
    const failure = await t.close().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AggregateError)
    expect((failure as AggregateError).errors).toHaveLength(2)
  })

  it('closes when the placement is lost, including a lost signal that rejects', async () => {
    for (const reject of [false, true]) {
      const { runtime } = fakeRuntime()
      const lost = reject ? Promise.reject(new Error('lost')) : Promise.resolve()
      const t = transport(runtime, () => Promise.resolve(), lost)
      const closed = new Promise<void>((resolve) => { t.onclose = resolve })
      await closed
    }
  })

  it('writes without a stdin pipe failing and ignores a failed write callback', async () => {
    const { runtime, spawned } = fakeRuntime()
    const t = transport(runtime)
    await t.start()
    spawned[0]?.stdin.destroy()
    await expect(t.send({ jsonrpc: '2.0', method: 'x' })).rejects.toThrow()
    await t.close()
  })
})

const tunnelOptions = (runtime: SubprocessRuntime, maxConnections = 2) => ({
  runtime, relayCommand: 'node', cwd: '/workspace', endpoint: { host: '127.0.0.1', port: 9 }, graceMs: 20, maxConnections,
})

describe('resolvePlacement', () => {
  const http = (extra: Partial<McpClient.StreamableHttpConfig> = {}): McpClient.StreamableHttpConfig => ({
    transport: 'streamable-http', serverName: 's', url: 'http://[::1]:8080/mcp', placement: 'environment',
    headers: {}, toolCallTimeoutMs: 60_000, failOnStartupError: false, ...extra,
  })
  const omitPlacement = ({ placement: _placement, ...rest }: McpClient.StreamableHttpConfig): McpClient.StreamableHttpConfig => rest
  it('fills defaults itself and rejects programmatic values the schema would have caught', () => {
    expect(resolvePlacement(http(), 's', true, true)).toEqual({ kind: 'environment', graceMs: 2000 })
    expect(resolvePlacement(omitPlacement(http()), 's', false, false)).toEqual({ kind: 'host', graceMs: 2000 })
    expect(() => resolvePlacement(http({ terminateGraceMs: 0 }), 's', true, true)).toThrow('terminateGraceMs')
    expect(() => resolvePlacement(http({ maxForwardedConnections: 0 }), 's', true, true)).toThrow('maxForwardedConnections')
    expect(() => resolvePlacement(http({ relayCommand: ' ' }), 's', true, true)).toThrow('relayCommand')
  })
})

describe('RelayTunnel', () => {
  it('reports a relay whose exit cannot be observed when it is destroyed', async () => {
    const { runtime } = fakeRuntime({ failWait: true })
    const tunnel = new RelayTunnel(tunnelOptions(runtime))
    const socket = tunnel.open(new AbortController().signal)
    const failure = new Promise<Error>((resolve) => { socket.once('error', resolve) })
    socket.destroy()
    expect((await failure).message).toBe('range unobservable')
  })

  it('caps connections, refuses cancelled or closed use, and ends every relay on close', async () => {
    const { runtime, spawned } = fakeRuntime({ ignoreEof: true })
    const tunnel = new RelayTunnel(tunnelOptions(runtime))
    const controller = new AbortController()
    tunnel.open(controller.signal)
    tunnel.open(controller.signal)
    expect(() => tunnel.open(controller.signal)).toThrow('limit of 2')
    expect(spawned[0]?.spec.argv.slice(0, 2)).toEqual(['node', '-e'])
    controller.abort(new Error('cancelled'))
    expect(() => tunnel.open(controller.signal)).toThrow('cancelled')
    await tunnel.close()
    expect(spawned.map(process => process.terminated())).toEqual([1, 1])
    expect(() => tunnel.open(new AbortController().signal)).toThrow('closed')
  })

  it('turns a failing relay into an error naming the diagnostic and the endpoint', async () => {
    const { runtime, spawned } = fakeRuntime()
    const tunnel = new RelayTunnel(tunnelOptions(runtime))
    const socket = tunnel.open(new AbortController().signal)
    const failure = new Promise<Error>((resolve) => { socket.once('error', resolve) })
    socket.resume()
    spawned[0]?.stderr.write('relay: ECONNREFUSED')
    await new Promise(resolve => setTimeout(resolve, 5))
    spawned[0]?.exit(1)
    expect((await failure).message).toBe('port forward to 127.0.0.1:9 failed: relay: ECONNREFUSED')
    const second = tunnel.open(new AbortController().signal)
    const secondFailure = new Promise<Error>((resolve) => { second.once('error', resolve) })
    second.resume()
    spawned[1]?.exit(2)
    expect((await secondFailure).message).toBe('port forward to 127.0.0.1:9 failed')
  })

  it('surfaces a crashed relay, backpressure, half close and a process that cannot be observed on destroy', async () => {
    const { runtime, spawned } = fakeRuntime({ failWait: true })
    const tunnel = new RelayTunnel(tunnelOptions(runtime, 4))
    const crashed = tunnel.open(new AbortController().signal)
    const crashError = new Promise<Error>((resolve) => { crashed.once('error', resolve) })
    spawned[0]?.crash('helper lost')
    expect((await crashError).message).toBe('helper lost')
    const socket = tunnel.open(new AbortController().signal)
    socket.on('error', () => {})
    const chunks: Buffer[] = []
    socket.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    spawned[1]?.stdout.write('x'.repeat(200_000))
    await expect.poll(() => chunks.length).toBeGreaterThan(0)
    socket.end('request')
    expect(socket.setNoDelay()).toBe(socket)
    expect(socket.setKeepAlive()).toBe(socket)
    expect(socket.setTimeout()).toBe(socket)
    expect(socket.ref()).toBe(socket)
    expect(socket.unref()).toBe(socket)
    spawned[1]?.stdout.emit('error', new Error('pipe'))
    spawned[1]?.stdin.emit('error', new Error('pipe'))
    await tunnel.close().catch(() => {})
  })
})

async function httpFixture(handler: Parameters<typeof createServer>[1]): Promise<URL> {
  const server = createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => { server.close() })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return new URL(`http://127.0.0.1:${address.port}/mcp`)
}

/** A runtime whose relay processes connect straight to a Host server through a real relay program. */
async function localTunnel(url: URL, maxConnections = 4): Promise<RelayTunnel> {
  const { default: Local } = await import('@moonweaveai/orsus-subprocess-local')
  const { Context } = await import('@moonweaveai/cordis')
  const ctx = new Context()
  await ctx.plugin(Local)
  onTestFinished(() => ctx.fiber.dispose())
  const tunnel = new RelayTunnel({
    runtime: ctx.subprocess, relayCommand: process.execPath, cwd: process.cwd(), graceMs: 1000, maxConnections,
    endpoint: { host: url.hostname, port: Number(url.port) },
  })
  onTestFinished(() => tunnel.close())
  return tunnel
}

describe('createForwardedFetch', () => {
  it('relays request bodies, repeated headers, bodiless statuses and unreachable origins', async () => {
    const url = await httpFixture((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      request.on('end', () => {
        if (request.url === '/mcp/empty') { response.writeHead(204).end(); return }
        response.setHeader('set-cookie', ['a=1', 'b=2'])
        response.writeHead(201, 'Made', { 'content-type': 'text/plain', 'x-echo-header': String(request.headers['x-probe']) })
        response.end(`${request.method}:${Buffer.concat(chunks).toString()}:${request.headers.host}`)
      })
    })
    const forwarded = createForwardedFetch(await localTunnel(url), url)
    const created = await forwarded(url, { method: 'POST', body: 'payload', headers: { 'x-probe': 'yes' } })
    expect(created.status).toBe(201)
    expect(created.statusText).toBe('Made')
    expect(created.headers.get('x-echo-header')).toBe('yes')
    expect(created.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    expect(await created.text()).toBe(`POST:payload:127.0.0.1:${url.port}`)
    const empty = await forwarded(new URL('/mcp/empty', url))
    expect(empty.status).toBe(204)
    expect(await empty.text()).toBe('')
    await expect(forwarded('http://example.com/mcp')).rejects.toThrow('reaches only')
  })

  it('stops a request when its signal aborts', async () => {
    const url = await httpFixture(() => {})
    const forwarded = createForwardedFetch(await localTunnel(url), url)
    const controller = new AbortController()
    const pending = forwarded(url, { signal: controller.signal })
    setTimeout(() => { controller.abort(new Error('stop')) }, 100)
    await expect(pending).rejects.toThrow('stop')
  })
})

describe('ForwardedHttpTransport', () => {
  it('closes the tunnel and releases the placement once, reporting every failure', async () => {
    const url = await httpFixture((_request, response) => { response.writeHead(204).end() })
    const tunnel = await localTunnel(url)
    const failing = vi.spyOn(tunnel, 'close').mockRejectedValue(new Error('relays stuck'))
    let released = 0
    const lost: PromiseWithResolvers<void> = Promise.withResolvers()
    const t = new ForwardedHttpTransport({
      tunnel, url, headers: { 'x-a': '1' }, lost: lost.promise,
      release: () => { released++; return Promise.reject(new Error('release stuck')) },
    })
    lost.resolve()
    const failure = await t.close().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AggregateError)
    expect((failure as AggregateError).errors.map((error: Error) => error.message)).toEqual(['relays stuck', 'release stuck'])
    await t.close().catch(() => {})
    expect(released).toBe(1)
    failing.mockRestore()
    const sdkClose = vi.spyOn(StreamableHTTPClientTransport.prototype, 'close').mockRejectedValue(new Error('session close failed'))
    const third = new ForwardedHttpTransport({ tunnel, url, headers: {}, lost: new Promise(() => {}), release: () => Promise.resolve() })
    expect(((await third.close().catch((error: unknown) => error)) as AggregateError).errors).toHaveLength(1)
    sdkClose.mockRestore()
    const rejecting = new ForwardedHttpTransport({ tunnel, url, headers: {}, lost: Promise.reject(new Error('gone')), release: () => Promise.resolve() })
    await rejecting.close()
  })
})
