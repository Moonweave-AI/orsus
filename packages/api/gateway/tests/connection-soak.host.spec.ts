/**
 * The real Host and the real Client with the event and stream socket behind a proxy that cuts, delays, and refuses it,
 * while requests go to the Host directly, as a desktop window's do. Every message arrives once, every approval is
 * answered once, a cursor stream has no gap and no repeat, and a short loss is never announced.
 * `ORSUS_SOAK_ROUNDS` sets a longer run.
 */
import { once } from 'node:events'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { apply as applyConnection, inject as connectionInject } from '@moonweaveai/orsus-client-connection'
import RemoteAccessService from '@moonweaveai/orsus-api-remote-access'
import WebServer from '@moonweaveai/orsus-host-webserver'
import TypertRegistry from '@moonweaveai/orsus-typert-registry'
import { Remote, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import TypertGatewayService, {
  type TypertRemoteEventDispatch,
  type TypertRemoteEventOutcome,
} from '@moonweaveai/orsus-api-gateway'
import { browserCookie, provideBrowserCredentials } from './browser-credentials.ts'

const ROUNDS = Number(process.env['ORSUS_SOAK_ROUNDS'] ?? 6)
const MESSAGES_PER_ROUND = 8

const cleanups: Array<() => unknown> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

/** An append-only log that a follower reads from its cursor. */
class SoakLog extends TypertRemoteService {
  readonly entries: string[] = []
  private readonly wakes = new Set<() => void>()

  constructor(ctx: Context) {
    super(ctx, 'soak')
  }

  append(entry: string): void {
    this.entries.push(entry)
    for (const wake of [...this.wakes]) wake()
  }

  @Remote({ mode: 'stream' })
  async *follow(after: number, signal: AbortSignal): AsyncIterable<{ seq: number; entry: string }> {
    let next = after
    while (!signal.aborted) {
      while (next < this.entries.length) {
        yield { seq: next + 1, entry: this.entries[next] as string }
        next += 1
      }
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          this.wakes.delete(wake)
          signal.removeEventListener('abort', wake)
          resolve()
        }
        this.wakes.add(wake)
        signal.addEventListener('abort', wake, { once: true })
        if (signal.aborted || next < this.entries.length) wake()
      })
    }
  }
}

/** A TCP proxy for the socket whose links can be cut, slowed, or refused. */
async function faultProxy(target: number) {
  const links = new Set<Socket>()
  let refusing = false
  let delayMs = 0
  const server = createServer((inbound) => {
    if (refusing) {
      inbound.destroy()
      return
    }
    const outbound = connect(target, '127.0.0.1')
    for (const [from, to] of [[inbound, outbound], [outbound, inbound]] as const) {
      links.add(from)
      // Chunks keep their order: each waits behind the one before it.
      let queue = Promise.resolve()
      from.on('data', (chunk) => {
        const due = Date.now() + delayMs
        queue = queue.then(async () => {
          const wait = due - Date.now()
          if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait))
          if (!to.destroyed) to.write(chunk)
        })
      })
      from.on('close', () => { links.delete(from); to.destroy() })
      from.on('error', () => undefined)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const cut = (): void => { for (const link of links) link.destroy() }
  cleanups.push(() => { cut(); server.close() })
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`,
    cut,
    refuse(value: boolean): void { refusing = value; if (value) cut() },
    delay(ms: number): void { delayMs = ms },
  }
}

async function startHost() {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  provideBrowserCredentials(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService, {})
  await ctx.plugin({ inject: [...connectionInject], apply: applyConnection })
  await ctx.plugin(SoakLog)
  const receiver: unknown = ctx.get('soak')
  if (!(receiver instanceof SoakLog)) throw new Error('the log is not mounted')
  const received = new Map<string, number>()
  ctx.connection.rpc.handle('/fixture', async (_endpoint, payload) => {
    const { id } = payload as { id: string }
    received.set(id, (received.get(id) ?? 0) + 1)
    receiver.append(id)
    return { ok: true, value: null }
  })
  const dispatches: TypertRemoteEventDispatch[] = []
  let wake: (() => void) | undefined
  const unregister = ctx.effect(() => ctx.typertGateway.registerRemoteEvents(async function* (signal) {
    signal.addEventListener('abort', () => { wake?.() }, { once: true })
    while (!signal.aborted) {
      while (dispatches.length > 0) yield dispatches.shift() as TypertRemoteEventDispatch
      await new Promise<void>((resolve) => { wake = resolve })
    }
  }, { home: '/home/soak' }))
  cleanups.push(unregister)
  const agent = ctx.plugin(() => {})
  await agent
  /** Ask the window to approve `prompt`; records every outcome the Host gets. */
  const ask = (prompt: string, outcomes: Array<{ prompt: string; outcome: TypertRemoteEventOutcome }>): void => {
    const subject = { ctx: agent.ctx }
    dispatches.push({
      event: 'fixture/approval',
      request: { prompt, agent: subject },
      context: { value: agent.ctx, subject, agentId: 'agent-1' },
      resolve: (outcome) => { outcomes.push({ prompt, outcome }) },
      reject: (reason) => { outcomes.push({ prompt, outcome: { kind: 'result', value: `rejected ${String(reason)}` } }) },
    })
    wake?.()
  }
  return { ctx, log: receiver, received, ask }
}

/** What the Client half offers; its own types belong to the Client program. */
interface SoakWindow {
  readonly states: ReadonlyArray<string | undefined>
  generation(): number | undefined
  call(path: string, endpoint: string, payload: unknown): Promise<unknown>
  answer(event: string, listener: (request: { prompt: string }) => Promise<string>): void
  follow(endpoint: string, onItem: (item: { seq: number; entry: string }, cursor: number) => void): () => Promise<void>
  dispose(): Promise<void>
}

/** A variable path keeps the Client half out of the Host type program. */
const CLIENT_HALF: string = './connection-soak-window.client.ts'

async function startWindow(host: Awaited<ReturnType<typeof startHost>>) {
  const { port } = host.ctx.webServer
  if (port === undefined) throw new Error('the Host does not listen')
  const proxy = await faultProxy(port)
  const { openSoakWindow } = await import(CLIENT_HALF) as {
    readonly openSoakWindow: (options: { origin: string; socketUrl: string; cookie: string }) => Promise<SoakWindow>
  }
  const client = await openSoakWindow({
    origin: `http://127.0.0.1:${String(port)}`, socketUrl: proxy.url, cookie: browserCookie(host.ctx),
  })
  cleanups.push(() => client.dispose())
  return { proxy, client }
}

describe('a window whose Host connection is cut, slowed, and refused', () => {
  it('loses and doubles nothing and announces nothing', { timeout: 20_000 + ROUNDS * 5_000 }, async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const host = await startHost()
    const { proxy, client } = await startWindow(host)
    client.answer('fixture/approval', async (request) => {
      await new Promise(resolve => setTimeout(resolve, 40))
      return `allow ${request.prompt}`
    })
    const seen: string[] = []
    cleanups.push(client.follow('soak/follow', (item, cursor) => {
      expect(item.seq).toBe(cursor + 1)
      seen.push(item.entry)
    }))

    const sent: string[] = []
    const approvals: string[] = []
    const outcomes: Array<{ prompt: string; outcome: TypertRemoteEventOutcome }> = []
    const faults = [
      () => { proxy.cut() },
      () => { proxy.delay(30); setTimeout(() => { proxy.cut() }, 20) },
      () => { proxy.refuse(true); setTimeout(() => { proxy.refuse(false) }, 150) },
    ]
    for (let round = 0; round < ROUNDS; round++) {
      const calls: Array<Promise<unknown>> = []
      const approval = `approval-${String(round)}`
      approvals.push(approval)
      host.ask(approval, outcomes)
      for (let index = 0; index < MESSAGES_PER_ROUND; index++) {
        const id = `message-${String(round)}-${String(index)}`
        sent.push(id)
        calls.push(client.call('/fixture', 'message/send', { id }))
        if (index === 2) faults[round % faults.length]?.()
        await new Promise(resolve => setTimeout(resolve, 15))
      }
      await Promise.all(calls)
      await vi.waitFor(() => { expect(outcomes.map(entry => entry.prompt)).toContain(approval) }, { timeout: 4_000 })
      await vi.waitFor(() => { expect(client.generation()).toBeDefined() }, { timeout: 4_000 })
      proxy.delay(0)
    }

    await vi.waitFor(() => { expect(seen).toHaveLength(sent.length) }, { timeout: 4_000 })
    expect([...seen].sort()).toEqual([...sent].sort())
    expect([...host.received.values()].every(count => count === 1)).toBe(true)
    expect(host.received.size).toBe(sent.length)
    expect(outcomes).toEqual(approvals.map(prompt => ({ prompt, outcome: { kind: 'result', value: `allow ${prompt}` } })))
    expect(client.generation()).toBeGreaterThan(1)
    expect(client.states).toEqual(['connected'])
  })
})
