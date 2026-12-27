/**
 * The Client against a real HTTP and WebSocket Host behind a TCP proxy that can leave old connections open and silent
 * for good while new ones work again. HTTP goes through a six-connection keep-alive pool, as a browser's does.
 */
import { createServer, request as httpRequest, Agent } from 'node:http'
import { connect, createServer as createTcpServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, WebSocket } from 'ws'
import { Context } from '@moonweaveai/cordis'
import {
  installConnection, type ConnectionHandle, type ConnectionRecoveryConfig, type RpcFetch,
} from '../../../client/connection/src/client/index.ts'
import { apply as applyGateway } from '../src/client/index.ts'

interface Carrier {
  readonly url: string
  /** Every connection open now stops carrying bytes, and so does each new one until {@link Carrier.restore}. */
  cut(): void
  /** Connections made from now on work; the cut ones stay open and silent. */
  restore(): void
}

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  // In registration order: the proxy ends the silent sockets before the Client waits for them to close.
  for (const cleanup of cleanups.splice(0)) await cleanup()
  vi.restoreAllMocks()
})

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}

interface Host {
  readonly port: number
  /** Send one item on every open forwarded-event stream. */
  emit(value: object): void
  /** Close every stream socket, as a Host that gives up on a peer does. */
  hangUp(): void
}

/** A Host answering unary calls and the forwarded-event stream. `never` endpoints get no answer at all. */
async function startHost(): Promise<Host> {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += String(chunk) })
    req.on('end', () => {
      if (req.method !== 'POST') {
        res.writeHead(404).end()
        return
      }
      const message = JSON.parse(body) as { rpcId: string; method: string }
      const answer = (): void => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'server-response', rpcId: message.rpcId, result: { ok: true, value: message.method } }))
      }
      if (message.method === 'fixture/slow') setTimeout(answer, 1200)
      else if (message.method !== 'fixture/never') answer()
    })
  })
  // Idle connections stay, so a cut leaves dead ones in the Client's pool.
  server.keepAliveTimeout = 60_000
  const sockets = new WebSocketServer({ server })
  const streams = new Map<WebSocket, string>()
  const emit = (socket: WebSocket, streamId: string, value: object): void => {
    socket.send(JSON.stringify({ type: 'item', streamId, value }))
  }
  sockets.on('connection', (socket) => {
    socket.on('message', (data) => {
      const message = JSON.parse((data as Buffer).toString()) as { type: string; streamId: string }
      if (message.type !== 'open') return
      streams.set(socket, message.streamId)
      emit(socket, message.streamId, { type: 'ready', clientId: 'client-1', host: { home: '/h' } })
    })
  })
  const port = await listen(server)
  cleanups.push(() => {
    for (const socket of sockets.clients) socket.terminate()
    server.closeAllConnections()
    server.close()
  })
  return {
    port,
    emit: (value) => { for (const socket of sockets.clients) emit(socket, streams.get(socket) as string, value) },
    hangUp: () => { for (const socket of sockets.clients) socket.close() },
  }
}

async function startProxy(target: number): Promise<Carrier> {
  let open = true
  const links = new Set<{ silent: boolean; readonly ends: readonly Socket[] }>()
  const server = createTcpServer((inbound) => {
    const outbound = connect(target, '127.0.0.1')
    const link = { silent: !open, ends: [inbound, outbound] }
    links.add(link)
    for (const [from, to] of [[inbound, outbound], [outbound, inbound]] as const) {
      from.on('data', (chunk) => { if (!link.silent) to.write(chunk) })
      // A silent link passes on neither bytes nor closing.
      from.on('close', () => { if (!link.silent) to.destroy() })
      from.on('error', () => undefined)
    }
  })
  const port = await listen(server)
  cleanups.push(() => {
    for (const link of links) for (const end of link.ends) end.destroy()
    server.close()
  })
  return {
    url: `http://127.0.0.1:${String(port)}/`,
    cut: () => {
      open = false
      for (const link of links) link.silent = true
    },
    restore: () => { open = true },
  }
}

/** Fetch over a keep-alive pool of six connections; further requests wait for a free one. */
function pooledFetch(base: string): RpcFetch {
  const agent = new Agent({ keepAlive: true, maxSockets: 6 })
  cleanups.push(() => { agent.destroy() })
  return (input, init) => new Promise((resolve, reject) => {
    const signal = init.signal ?? undefined
    const fail = (error: unknown): void => { reject(signal?.aborted === true ? signal.reason as Error : error as Error) }
    const req = httpRequest(new URL(input, base), {
      agent, method: init.method ?? 'GET', headers: init.headers as Record<string, string> | undefined,
      ...signal === undefined ? {} : { signal },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('error', fail)
      res.on('end', () => {
        resolve(new Response(init.method === 'HEAD' ? null : Buffer.concat(chunks), {
          status: res.statusCode as number, headers: { 'content-type': res.headers['content-type'] ?? 'text/plain' },
        }))
      })
    })
    req.on('error', fail)
    req.end(init.body as string | undefined)
  })
}

async function startClient(recovery: ConnectionRecoveryConfig = {}) {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const host = await startHost()
  const carrier = await startProxy(host.port)
  const ctx = new Context()
  await ctx.plugin({
    apply: (scope: Context) => {
      installConnection(scope, {
        interactions: 'answer',
        transport: {
          fetch: pooledFetch(carrier.url), streamBaseUrl: carrier.url,
          createWebSocket: url => new WebSocket(url),
        },
        recovery: {
          backoffBaseMs: 50, backoffMaxMs: 100, generationReadyTimeoutMs: 500, lossNoticeMs: 0,
          requestStallMs: 60_000, requestCheckTimeoutMs: 400, ...recovery,
        },
      })
    },
  })
  ctx.provide('typert', { contexts: { getClient: () => ({ resolve: () => ctx }) } } as never)
  await ctx.plugin({ inject: ['typert', 'connection'], apply: applyGateway })
  const connection = ctx.get('connection') as ConnectionHandle
  cleanups.push(() => { void ctx.fiber.dispose() })
  await vi.waitFor(() => { expect(connection.generation.getSnapshot()).toBeDefined() })
  /** Call one endpoint and report how it ended, so a call that never ends shows as such. */
  const call = (endpoint: string) => connection.rpc.call('/api', endpoint, { args: {} }).then(
    result => result.ok ? 'answered' : 'refused',
    (error: unknown) => (error as Error).message,
  )
  /** Leave six idle connections in the pool. */
  const warm = () => Promise.all(Array.from({ length: 6 }, () => call('fixture/quick')))
  const within = <T>(work: Promise<T>, ms = 2500): Promise<T | 'still waiting'> =>
    Promise.race([work, new Promise<'still waiting'>((resolve) => { setTimeout(resolve, ms, 'still waiting').unref() })])
  const generationAfter = (id: number) => vi.waitFor(() => {
    expect(connection.generation.getSnapshot()?.id ?? 0).toBeGreaterThan(id)
  }, { timeout: 3000 })
  return { ctx, host, carrier, connection, call, warm, within, generationAfter }
}

describe('connections that go silent and never close', () => {
  it('ends the requests of a dropped connection so that new ones get out', async () => {
    const { carrier, connection, call, warm, within, generationAfter } = await startClient()
    await warm()
    carrier.cut()
    const stuck = Array.from({ length: 6 }, () => call('fixture/quick'))
    carrier.restore()
    connection.reconnect()

    await expect(within(Promise.all(stuck))).resolves.toEqual(Array(6).fill('connection lost, result unknown'))
    await generationAfter(1)
    await expect(within(call('fixture/quick'))).resolves.toBe('answered')
  }, 15_000)

  it('discards idle connections that no request has found dead yet', async () => {
    const { carrier, connection, call, warm, within, generationAfter } = await startClient()
    await warm()
    carrier.cut()
    carrier.restore()
    connection.reconnect()
    await generationAfter(1)

    await expect(within(call('fixture/quick'))).resolves.toBe('answered')
  }, 15_000)

  it('notices by itself that the Host stopped answering, and recovers when the network does', async () => {
    const { carrier, connection, call, warm, within, generationAfter } = await startClient({ requestStallMs: 200 })
    await warm()
    carrier.cut()
    const stuck = call('fixture/quick')

    await expect(within(stuck)).resolves.toBe('connection lost, result unknown')
    expect(connection.generation.getSnapshot()).toBeUndefined()
    // Sent during the outage, on a connection that stays silent: ended when the replacement is established.
    const during = call('fixture/never')
    carrier.restore()
    await generationAfter(1)
    await expect(within(during)).resolves.toBe('connection lost, result unknown')
    await expect(within(call('fixture/quick'))).resolves.toBe('answered')
  }, 15_000)

  it('replaces a lost event stream while a listener of it never settles', async () => {
    const { ctx, host, generationAfter } = await startClient()
    const delivered = Promise.withResolvers<undefined>()
    const remote = ctx.get('remote') as { $on(event: string, listener: () => Promise<never>): () => void }
    remote.$on('fixture/ask', () => {
      delivered.resolve(undefined)
      return new Promise<never>(() => undefined)
    })
    host.emit({ type: 'waterfall', event: 'fixture/ask', eventId: 'event-1', agentId: 'agent-1', request: {} })
    await delivered.promise
    host.hangUp()

    await generationAfter(1)
  }, 15_000)

  it('keeps a request whose answer is slow while the Host answers checks', async () => {
    const { connection, call, within } = await startClient({ requestStallMs: 200 })

    await expect(within(call('fixture/slow'))).resolves.toBe('answered')
    expect(connection.generation.getSnapshot()?.id).toBe(1)
  }, 15_000)
})
