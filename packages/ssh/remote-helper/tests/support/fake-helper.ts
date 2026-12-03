/** In-process or child-process fake helper speaking the real framing and TLS-PSK stream authentication. */
import { randomBytes } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import type { Socket } from 'node:net'
import type { Readable, Writable } from 'node:stream'
import { createServer, type Server } from 'node:tls'
import { SshRpcPeer, SSH_PROTOCOL_VERSION } from '../../src/protocol.ts'
import { SSH_STREAM_TLS_OPTIONS } from '../../src/stream-security.ts'

/** Digest every fake helper reports; the client config in the suite expects the same value. */
export const FAKE_HELPER_HASH = 'a'.repeat(64)

/** Where one data stream is published to the client and where the fake actually listens. */
export interface FakeStreamLocation {
  /** Path in the helper's namespace, returned to the client. */
  readonly published: string
  /** Path the fake listens on in the test process or child. */
  readonly host: string
}

/** Environment of one fake helper. */
export interface FakeHelperOptions {
  /** Helper root reported in `hello`; published stream paths live below it. */
  readonly root: string
  /** Allocates the location of the next data stream. */
  allocate(): FakeStreamLocation
  /** Appends an observation (`hang:started`, `hang:cancelled`, `flood:closed`, ...) to the test log. */
  record(event: string): void
  /** Ends the helper abruptly, as a crash would. */
  crash(): void
}

/** Append-only observation log shared between a test and a helper in another process. */
export function fileRecorder(path: string): (event: string) => void {
  return (event) => { appendFileSync(path, `${event}\n`) }
}

/**
 * Serve fake-helper RPC on a pair of streams.
 * @param input - stream carrying framed requests from the client.
 * @param output - stream carrying framed responses to the client.
 * @param options - namespace, observation and crash hooks.
 * @returns an async stop function destroying active sockets and awaiting server close.
 */
export function serveFakeHelper(input: Readable, output: Writable, options: FakeHelperOptions): () => Promise<void> {
  const servers = new Map<Server, Promise<void>>()
  const sockets = new Set<Socket>()
  const peer = new SshRpcPeer(input, output, 64 * 1024, 16, async (method, params, signal) => {
    switch (method) {
      case 'hello':
        return {
          protocol: SSH_PROTOCOL_VERSION, hash: FAKE_HELPER_HASH, kind: 'executable', platform: 'linux',
          nodeVersion: 'v24.0.0', executable: '/opt/cantilune/helper', root: options.root, workspace: '/workspace',
        }
      case 'heartbeat': case 'close': return null
      case 'echo': return params
      case 'hang':
        options.record('hang:started')
        await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
        options.record('hang:cancelled')
        throw new Error('hang cancelled')
      case 'crash':
        options.crash()
        return await new Promise<never>(() => {})
      case 'stream.open': return await openStream(params === 'flood' ? 'flood' : 'echo')
      default: throw new Error(`unexpected method ${method}`)
    }
  })
  async function openStream(mode: 'echo' | 'flood'): Promise<{ path: string; capability: string }> {
    const location = options.allocate()
    const capability = randomBytes(32)
    const server = createServer({
      ...SSH_STREAM_TLS_OPTIONS, allowHalfOpen: true,
      pskCallback: (_socket, identity) => identity === 'dsh-stream' ? capability : null,
    })
    const serverClosed = new Promise<void>((resolve) => { server.once('close', () => { resolve() }) })
    servers.set(server, serverClosed)
    server.on('connection', (rawSocket: Socket) => {
      sockets.add(rawSocket)
      rawSocket.once('close', () => { sockets.delete(rawSocket) })
    })
    server.on('tlsClientError', (_error, socket) => {
      options.record(`${mode}:rejected`)
      socket.destroy()
    })
    server.on('secureConnection', (socket) => {
      sockets.add(socket)
      options.record(`${mode}:secure`)
      server.close()
      socket.on('error', () => {})
      socket.once('close', () => {
        sockets.delete(socket)
        options.record(`${mode}:closed`)
      })
      if (mode === 'echo') { socket.pipe(socket); return }
      const chunk = Buffer.alloc(1024, 0x61)
      const pump = (): void => { while (!socket.destroyed && socket.write(chunk)) { /* fill the send buffer */ } }
      socket.on('drain', pump)
      pump()
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(location.host, () => { server.off('error', reject); resolve() })
    })
    return { path: location.published, capability: capability.toString('hex') }
  }
  let stopping: Promise<void> | undefined
  return () => {
    stopping ??= (async () => {
      peer.close()
      const socketCloses = [...sockets].map(socket => new Promise<void>((resolve) => {
        if (socket.closed) resolve()
        else { socket.once('close', () => { resolve() }); socket.destroy() }
      }))
      for (const server of servers.keys()) {
        if (server.listening) server.close()
      }
      await Promise.all([...socketCloses, ...servers.values()])
    })()
    return stopping
  }
}
