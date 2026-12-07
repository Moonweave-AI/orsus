/** The browser relay set over fake process handles: its cap, teardown, and WebSocket lifetime. */
import { createServer as createHttpServer, globalAgent } from 'node:http'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime, SubprocessSpawnSpec } from '@moonweaveai/orsus-subprocess'
import { Relays } from '../src/relay.ts'

interface Fake {
  readonly handle: SubprocessHandle
  readonly stdin: PassThrough
  readonly stdout: PassThrough
  readonly stderr: PassThrough
  readonly finish: (outcome: SubprocessOutcome) => void
  readonly fail: (error: unknown) => void
  terminated: number
}

function fakeHandle(options: { waitRejects?: boolean; waitForever?: boolean; noStdin?: boolean } = {}): Fake {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const done = Promise.withResolvers<SubprocessOutcome>()
  void done.promise.catch(() => {})
  const fake: Fake = {
    stdin, stdout, stderr, terminated: 0,
    finish: (outcome) => { done.resolve(outcome) },
    fail: (error) => { done.reject(error) },
    handle: {
      stdin: options.noStdin === true ? undefined : stdin, stdout, stderr, control: undefined, collected: {}, done: done.promise,
      terminate: () => { fake.terminated += 1 },
      waitForExit: () => options.waitRejects === true ? Promise.reject(new Error('wait failed')) : options.waitForever === true ? new Promise<boolean>(() => {}) : Promise.resolve(true),
    },
  }
  return fake
}

describe('Relays', () => {
  let server: Server | undefined
  afterEach(() => { server?.close() })

  function runtimeOf(handles: Fake[]): SubprocessRuntime {
    const spawn = (_spec: SubprocessSpawnSpec): SubprocessHandle => {
      const fake = fakeHandle()
      handles.push(fake)
      return fake.handle
    }
    return { spawn } as SubprocessRuntime
  }

  const options = (runtime: SubprocessRuntime, maxRelays: number): ConstructorParameters<typeof Relays>[0] => ({
    runtime, relayCommand: 'node', cwd: '/', port: 9222, graceMs: 20, maxRelays,
  })

  it('refuses beyond its cap and after it is closed, and frees a slot when a relay ends', async () => {
    const handles: Fake[] = []
    const relays = new Relays(options(runtimeOf(handles), 1))
    const first = relays.open()
    expect(() => relays.open()).toThrow('limit of 1 connections')
    handles[0]?.finish({ exitCode: 0, signal: null })
    await first.gone
    await expect.poll(() => { try { relays.open().destroy(); return true } catch { return false } }).toBe(true)
    const closing = relays.close()
    for (const handle of handles) handle.finish({ exitCode: 0, signal: null })
    await closing
    expect(() => relays.open()).toThrow('is closed')
  })

  it('opens a WebSocket whose relay ends with it', async () => {
    server = createServer((socket) => { socket.on('data', () => {}); socket.on('error', () => {}) })
    await new Promise<void>(resolve => server?.listen({ host: '127.0.0.1', port: 0 }, resolve))
    const handles: Fake[] = []
    const relays = new Relays(options(runtimeOf(handles), 2))
    const ws = relays.connect('/devtools/browser/x', 1024)
    ws.on('error', () => {})
    ws.terminate()
    await expect.poll(() => handles[0]?.terminated).toBe(1)
    handles[0]?.finish({ exitCode: 0, signal: null })
    await relays.close()
  })

  it('fetches JSON over directLoopback with Connection: close and without http.globalAgent keep-alive pooling', async () => {
    const connectionHeaders: Array<string | undefined> = []
    const httpServer = createHttpServer((req, res) => {
      connectionHeaders.push(req.headers.connection)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ Browser: 'TestChrome/1.0', webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/browser/1' }))
    })
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve))
    const port = (httpServer.address() as AddressInfo).port
    const relays = new Relays({
      runtime: runtimeOf([]),
      relayCommand: 'node',
      cwd: '/',
      port,
      graceMs: 20,
      maxRelays: 2,
      directLoopback: true,
    })
    try {
      // Repeat beyond maxRelays to prove each request closes its direct socket cleanly and never leaks into globalAgent.
      for (let i = 0; i < 4; i += 1) {
        const doc = await relays.getJson('/json/version')
        expect(doc).toMatchObject({ Browser: 'TestChrome/1.0' })
      }
      expect(connectionHeaders).toEqual(['close', 'close', 'close', 'close'])
      expect(Object.keys(globalAgent.freeSockets)).not.toContain(`127.0.0.1:${port}:`)
    } finally {
      await relays.close()
      httpServer.closeAllConnections()
      await new Promise<void>((resolve) => { httpServer.close(() => { resolve() }) })
    }
  })
})
