import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import type CredentialProvider from '@moonweaveai/cantilune-credentials'
import { createCloudEventParser, TriggerEventId, type AdmissionDecision, type DutyService, type TriggerEvent } from '@moonweaveai/cantilune-experimental-duty'
import { Session, SessionId } from '@moonweaveai/cantilune-session'
import type ApprovalService from '@moonweaveai/cantilune-user-approval'
import type { ApprovalOutcome } from '@moonweaveai/cantilune-user-approval/types'
import {
  ChannelServiceImpl,
  openChannelIdentityDomain,
  openChannelThreadDomain,
  type ChannelIdentityDomain,
  type ChannelThreadDomain,
  type ChannelAdapter,
  type ChannelDelivery,
  type ChannelLogger,
  type ChannelReceipt,
} from '../src/index.ts'

/** A credential source backed by a mutable map keyed by reference name. */
export function fakeCredentials(values: Record<string, string>): Pick<CredentialProvider, 'resolve'> & { values: Map<string, string> } {
  const map = new Map(Object.entries(values))
  return {
    values: map,
    resolve: async (ref) => {
      const value = map.get(ref)
      return value === undefined ? undefined : { value, source: 'test' }
    },
  }
}

let fakeSessionCounter = 0

/** An Agent stand-in backed by a real Session inside an open turn, as the approval service requires. */
export function fakeAgent(): Agent {
  const real = Session.create(SessionId(`channels-test-${++fakeSessionCounter}`))
  real.append('turn/start', { turn: 1 })
  const session: Partial<Session> = {
    id: real.id,
    header: real.header,
    get seq() { return real.seq },
    eventAt: seq => real.eventAt(seq),
    snapshotEvents: (fromSeq, toSeqExclusive) => real.snapshotEvents(fromSeq, toSeqExclusive),
    append: real.append.bind(real),
  }
  return { id: real.id, session: session as Session } as Partial<Agent> as Agent
}

/** A logger that records warnings. */
export function recordingLogger(): ChannelLogger & { warnings: string[] } {
  const warnings: string[] = []
  return { warnings, warn: (message) => { warnings.push(message) } }
}

/** An adapter that records every approved send. */
export function recordingAdapter(id = 'telegram', maxTextLength = 100): ChannelAdapter & { sent: ChannelDelivery[]; fail: boolean } {
  const adapter: ChannelAdapter & { sent: ChannelDelivery[]; fail: boolean } = {
    id,
    kind: id,
    maxTextLength,
    sent: [],
    fail: false,
    describe: () => `${id} test adapter`,
    send: async (delivery): Promise<ChannelReceipt> => {
      if (adapter.fail) throw new Error('platform down')
      adapter.sent.push(delivery)
      return { messageId: `sent-${adapter.sent.length}` }
    },
  }
  return adapter
}

export interface Pending<T> {
  promise: Promise<T>
  resolve(value: T): void
}

export function deferred<T>(): Pending<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

export interface ServiceHarness {
  ctx: Context
  clock: FakeClock
  service: ChannelServiceImpl
  delivered: TriggerEvent[]
  approvals: Array<{ toolName: string; reason: string | undefined; capability: string | undefined; signal: AbortSignal | undefined }>
  identityDomain: ChannelIdentityDomain
  threadDomain: ChannelThreadDomain
  /** Outcome the fake approval answers with; a promise holds the answer back. */
  approve: { outcome: ApprovalOutcome | Promise<ApprovalOutcome> | Error }
}

/** Build the service over in-memory domains with a recording duty sink and a scripted approval answer. */
export async function harness(maxDataBytes = 4096): Promise<ServiceHarness> {
  const ctx = new Context()
  const media = new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  const clock = createFakeClock(new Date('2026-12-03T10:00:00Z'))
  const delivered: TriggerEvent[] = []
  const approvals: ServiceHarness['approvals'] = []
  const approve: ServiceHarness['approve'] = { outcome: 'allowed-once' }
  const duties: Pick<DutyService, 'deliver'> = {
    deliver: async (event): Promise<AdmissionDecision> => {
      delivered.push(event)
      return { decision: 'dropped', eventId: TriggerEventId(event.id), reason: 'no-route' }
    },
  }
  const approval: Pick<ApprovalService, 'request'> = {
    request: async (request): Promise<ApprovalOutcome> => {
      approvals.push({ toolName: request.toolName, reason: request.reason, capability: request.capability, signal: request.signal })
      if (approve.outcome instanceof Error) throw approve.outcome
      return approve.outcome
    },
  }
  const identityDomain = await openChannelIdentityDomain(ctx.storageDomain)
  const threadDomain = await openChannelThreadDomain(ctx.storageDomain)
  const service = new ChannelServiceImpl({
    identityDomain,
    threadDomain,
    duties,
    approval,
    parser: createCloudEventParser({ maxDataBytes }),
    clock,
  })
  return { ctx, clock, service, delivered, approvals, approve, identityDomain, threadDomain }
}

export interface FakeTelegramApi {
  server: Server
  baseUrl: string
  requests: Array<{ url: string; body: string; contentType: string | undefined }>
  respond: { status: number; body: string; hang: boolean }
  close(): Promise<void>
}

/** A Bot API stand-in on a loopback port the test owns. */
export async function fakeTelegramApi(): Promise<FakeTelegramApi> {
  const requests: FakeTelegramApi['requests'] = []
  const respondWith: FakeTelegramApi['respond'] = { status: 200, body: JSON.stringify({ ok: true, result: { message_id: 77 } }), hang: false }
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      requests.push({ url: request.url ?? '', body: Buffer.concat(chunks).toString('utf8'), contentType: request.headers['content-type'] })
      if (respondWith.hang) return
      response.writeHead(respondWith.status, { 'content-type': 'application/json' })
      response.end(respondWith.body)
    })
  })
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    respond: respondWith,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy()
      server.close(() => { resolve() })
    }),
  }
}

export interface FakePlatformApi {
  baseUrl: string
  requests: Array<{ method: string; url: string; body: string; headers: IncomingMessage['headers'] }>
  /** Scripted answers by request path; a missing path answers 404. */
  replies: Map<string, { status: number; body: string }>
  /** Holds every response back until the client gives up. */
  hang: boolean
  close(): Promise<void>
}

/** A platform HTTP API stand-in on a loopback port the test owns. */
export async function fakePlatformApi(): Promise<FakePlatformApi> {
  const requests: FakePlatformApi['requests'] = []
  const replies: FakePlatformApi['replies'] = new Map()
  const state = { hang: false }
  const sockets = new Set<import('node:net').Socket>()
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      requests.push({ method: request.method ?? '', url: request.url ?? '', body: Buffer.concat(chunks).toString('utf8'), headers: request.headers })
      if (state.hang) return
      const path = (request.url ?? '').split('?')[0] ?? ''
      const reply = replies.get(path) ?? { status: 404, body: '{}' }
      response.writeHead(reply.status, { 'content-type': 'application/json' })
      response.end(reply.body)
    })
  })
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    replies,
    get hang() { return state.hang },
    set hang(value: boolean) { state.hang = value },
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy()
      server.close(() => { resolve() })
    }),
  }
}

export interface Listening {
  url: string
  server: Server
  handled: Array<Promise<void>>
}

/** Serve one webhook handler on a loopback port; the returned `close` ends the server and every connection. */
export async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>,
  path: string,
): Promise<Listening & { close(): Promise<void> }> {
  const handled: Array<Promise<void>> = []
  const server = createServer((request, response) => { handled.push(handler(request, response)) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}${path}`,
    server,
    handled,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => { resolve() }) }),
  }
}

/** Reads the one JSON text block of a delivered trigger. */
export function envelopeOf(event: TriggerEvent): Envelope {
  const [block] = event.payload
  return JSON.parse(block?.type === 'text' ? block.text : '{}') as Envelope
}

export interface Envelope {
  data: { principal: string; text: string; sender: { id: string; name?: string }; thread: string }
}
