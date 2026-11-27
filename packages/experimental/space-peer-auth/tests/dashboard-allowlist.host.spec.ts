/** Exact dashboard routes are the only ones that receive a verified Space proof. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import Gateway from '@moonweaveai/dsh-api-gateway'
import RemoteAccess from '@moonweaveai/dsh-api-remote-access'
import * as Connection from '@moonweaveai/dsh-client-connection'
import { WorkerTunnel } from '@moonweaveai/dsh-experimental-webworker-runtime/src/client/client.ts'
import { TunnelServer } from '@moonweaveai/dsh-experimental-webworker-runtime/src/transport/tunnel.ts'
import type { WebRoute } from '@moonweaveai/dsh-host-webserver'
import Space from '@moonweaveai/dsh-space'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { Remote, TypertRemoteService } from '@moonweaveai/dsh-typert-protocol'
import TypertRegistry from '@moonweaveai/dsh-typert-registry'
import { provideBrowserCredentials } from '../../../client/connection/tests/browser-credentials.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import * as SpacePeerAuth from '../src/index.ts'
import { dashboardPageEndpoints } from '../src/dashboard-endpoints.ts'
import { spacePeerBindRoute, spacePeerProofHeader, spacePeerUnaryEndpoints } from '../src/protocol.ts'

vi.mock('node:crypto', async (importOriginal) => {
  const native = await importOriginal<typeof import('node:crypto')>()
  const worker = await import('@moonweaveai/dsh-experimental-webworker-runtime/src/node/builtin_modules/implemented/crypto.ts')
  return { ...native, randomBytes: worker.randomBytes, createHash: worker.createHash }
})

type RpcFetch = (input: string | URL, init: RequestInit) => Promise<Response>

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

class DashboardFixture extends TypertRemoteService {
  constructor(owner: Context) { super(owner, 'dashboardPage') }

  @Remote
  list() {
    const invocation = this.ctx.invocation
    return invocation === undefined ? null : SpacePeerAuth.verifiedSpaceMember(invocation.peer) ?? null
  }

  @Remote
  drop() {
    const invocation = this.ctx.invocation
    return invocation === undefined ? null : SpacePeerAuth.verifiedSpaceMember(invocation.peer) ?? null
  }
}

async function boot() {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(Space)
  provideBrowserCredentials(ctx)
  await ctx.plugin(Connection)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(Gateway)
  await ctx.plugin(DashboardFixture)
  await ctx.plugin(SpacePeerAuth).await()
  const { id } = await ctx.spaceRegistry.createSpace('Peer test')
  const member = await ctx.spaceRegistry.inviteMember(id, null, 'Member', 'member', 'fixture-password')
  const login = await ctx.spaceRegistry.login(id, member.name, 'fixture-password')
  return { ctx, member, login }
}

function workerFetch(ctx: Context, route?: WebRoute): RpcFetch {
  vi.stubGlobal('location', new URL('http://worker.test'))
  const events = new EventTarget()
  const worker: Worker = {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    onmessage: null,
    onmessageerror: null,
    onerror: null,
    terminate() {},
    postMessage(frame: unknown) { server.handleMessage(frame) },
  }
  const server = new TunnelServer({
    port: { postMessage: (data) => { worker.dispatchEvent(new MessageEvent('message', { data })) } },
    requestListener: async () => {
      if (route === undefined) throw new Error('fixture uses Worker direct Fetch')
      return (req, res) => { void route.handler(req as IncomingMessage, res as ServerResponse) }
    },
    ...route === undefined ? { unaryApiLane: 'direct' } : {},
  })
  const shared = ctx.connection.createSharedFetchHandler('/api')
  server.serve({
    directFetch: request => shared.fetch(request, ctx.connection.browserPeer),
    bootPayload: () => ({}),
    openStream: async () => (async function* () {})(),
    streamFailure: () => ({ code: 'fixture', message: 'unreachable', details: {} }),
  })
  return new WorkerTunnel(worker).fetch
}

async function exchange(fetch: RpcFetch, token: string): Promise<string> {
  const response = await fetch(spacePeerBindRoute, {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
  })
  expect(response.status).toBe(200)
  const value = await response.json() as { proof: string }
  return value.proof
}

function rawCall(fetch: RpcFetch, endpoint: string, proof?: string): Promise<Response> {
  return fetch(`/api/${endpoint}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...proof === undefined ? {} : { [spacePeerProofHeader]: proof },
    },
    body: JSON.stringify({ type: 'client-request', rpcId: 'fixture', method: endpoint, payload: { args: {} } }),
  })
}

describe('dashboard peer allowlist', () => {
  it('lists each dashboard method and leaves a sibling method off the proof', () => {
    expect(dashboardPageEndpoints).toEqual([
      'dashboardPage/list', 'dashboardPage/pulse', 'dashboardPage/get', 'dashboardPage/create', 'dashboardPage/save', 'dashboardPage/edit', 'dashboardPage/setTrashed', 'dashboardPage/rewriteSummary',
    ])
    for (const endpoint of dashboardPageEndpoints) expect(spacePeerUnaryEndpoints).toContain(endpoint)
    expect(spacePeerUnaryEndpoints).not.toContain('dashboardPage/drop')
  })

  it('allows only the exact dashboard read route and revokes its proof on membership removal', async () => {
    const { ctx, login, member } = await boot()
    const fetch = workerFetch(ctx)
    const proof = await exchange(fetch, login.token)
    const allowed = await rawCall(fetch, 'dashboardPage/list', proof)
    expect(allowed.status).toBe(200)
    expect(await allowed.json()).toMatchObject({ result: { ok: true, value: { principalId: member.principalId } } })
    expect(await (await rawCall(fetch, 'dashboardPage/drop', proof)).json()).toMatchObject({ result: { ok: true, value: null } })
    expect((await rawCall(fetch, 'dashboardPage/list')).status).toBe(401)
    await ctx.spaceRegistry.removeMember(member.spaceId, 'owner', member.principalId)
    expect((await rawCall(fetch, 'dashboardPage/list', proof)).status).toBe(401)
  })
})
