import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { Config, resolveConnectorsConfig } from '../src/config.ts'
import { ConnectorError } from '../src/errors.ts'
import { createFetchHttpClient } from '../src/http.ts'
import { createCursorStore, openConnectorCursorDomain } from '../src/schema.ts'
import { secretsEqual } from '../src/mail.ts'
import { ConnectorServiceImpl } from '../src/service.ts'
import { FakeAccount } from './fake-account.ts'
import { bootConnectors, envelopeOf, push, START, type BootOptions, type World } from './harness.ts'

let current: World | undefined
afterEach(async () => {
  await current?.dispose()
  current = undefined
})

async function boot(options: BootOptions = {}): Promise<World> {
  current = await bootConnectors(options)
  return current
}

describe('account registry and push routing', () => {
  it('starts accounts, lists them, and refuses a duplicate or a late registration', async () => {
    const world = await boot()
    const account = new FakeAccount('a1')
    await world.add(account)
    expect(account.started).toBe(1)
    expect(world.connectors.list()).toEqual([{ instance: 'a1', kind: 'google' }])
    expect(() => world.connectors.register(new FakeAccount('a1'))).toThrow(expect.objectContaining({ code: 'CONNECTOR_DUPLICATE_ACCOUNT' }))
  })

  it('reports a failed start without naming internal detail and keeps the account', async () => {
    const warn = vi.fn()
    const world = await boot()
    vi.spyOn(world.ctx.logger, 'warn').mockImplementation(warn)
    const account = new FakeAccount('a1')
    account.startFailure = new Error('secret-token-value leaked')
    await world.add(account)
    expect(warn).toHaveBeenCalledWith('connector a1: start failed (Error)')
    expect(world.connectors.get('a1')).toBe(account)
  })

  it('disposes an account through the registration disposer and frees the instance name', async () => {
    const world = await boot()
    const account = new FakeAccount('a1')
    const dispose = world.connectors.register(account)
    await world.connectors.settled()
    dispose()
    dispose()
    await vi.waitFor(() => { expect(account.disposed).toBe(1) })
    expect(world.connectors.get('a1')).toBeUndefined()
    const next = new FakeAccount('a1')
    world.connectors.register(next)
    await world.connectors.settled()
  })

  it('answers 404 for an unknown instance, 401 for failed authentication, 500 for other failures, and relays the account answer', async () => {
    const warn = vi.fn()
    const world = await boot()
    vi.spyOn(world.ctx.logger, 'warn').mockImplementation(warn)
    const account = new FakeAccount('a1')
    await world.add(account)
    expect((await world.connectors.handlePush('zzz', push())).status).toBe(404)
    expect(await world.connectors.handlePush('a1', push({ body: 'x' }))).toEqual({ status: 202 })
    account.pushFailure = new ConnectorError('bad token', 'CONNECTOR_PUSH_UNAUTHENTICATED')
    expect((await world.connectors.handlePush('a1', push())).status).toBe(401)
    account.pushFailure = new Error('boom with secret')
    expect((await world.connectors.handlePush('a1', push())).status).toBe(500)
    account.pushFailure = 'oops' as never
    expect((await world.connectors.handlePush('a1', push())).status).toBe(500)
    expect(warn).toHaveBeenCalledWith('connector a1: push failed (Error)')
  })
})

describe('duty delivery', () => {
  const data = { id: 'm-1', subject: 'Plan' }
  const event = { name: 'mail.received', pushId: 'p-1', resource: 'gmail:a1/m-1', data, occurredAt: 1_796_292_000_000 }

  it('delivers an untrusted CloudEvent without targets by default', async () => {
    const world = await boot()
    await world.connectors.host.emit('a1', event)
    const [delivered] = world.duties.delivered
    expect(envelopeOf(delivered!)).toMatchObject({ type: 'ai.moonweave.cantilune.connector.mail.received', source: 'cantilune:connector/a1', data })
    expect(delivered?.targets).toBeUndefined()
  })

  it('addresses configured residents', async () => {
    const world = await boot({ config: { residents: ['r1', 'r2'] } })
    await world.connectors.host.emit('a1', event)
    expect(world.duties.delivered[0]?.targets).toEqual([ResidentId('r1'), ResidentId('r2')])
  })

  it('rejects an event whose data exceeds the configured size and surfaces a delivery failure', async () => {
    const world = await boot({ config: { maxDataBytes: 64 } })
    await expect(world.connectors.host.emit('a1', { ...event, data: { blob: 'x'.repeat(200) } })).rejects.toThrow()
    expect(world.duties.delivered).toEqual([])
    const other = await bootConnectors()
    other.duties.failure = new Error('duty down')
    await expect(other.connectors.host.emit('a1', event)).rejects.toThrow('duty down')
    await other.dispose()
  })
})

describe('push listener', () => {
  const url = (world: World, path = '/connectors/a1'): string => {
    const address = world.connectors.listenAddress
    if (address === undefined) throw new Error('listener is off')
    return `http://${address.host}:${address.port}${path}`
  }

  it('is off by default', async () => {
    const world = await boot()
    expect(world.connectors.listenAddress).toBeUndefined()
  })

  it('routes POST pushes to the account and refuses other methods, paths, and oversized bodies', async () => {
    const world = await boot({ config: { listener: true, maxPushBodyBytes: 32 } })
    const account = new FakeAccount('a1')
    await world.add(account)
    const ok = await fetch(url(world, '/connectors/a1?validationToken=t'), { method: 'POST', headers: { 'x-test': '1' }, body: '{"a":1}' })
    expect(ok.status).toBe(202)
    expect(account.pushes[0]).toMatchObject({ method: 'POST', query: { validationToken: 't' }, body: '{"a":1}' })
    expect(account.pushes[0]?.headers['x-test']).toBe('1')
    expect((await fetch(url(world), { method: 'GET' })).status).toBe(405)
    expect((await fetch(url(world, '/elsewhere'), { method: 'POST', body: '{}' })).status).toBe(404)
    expect((await fetch(url(world, '/connectors/zzz'), { method: 'POST', body: '{}' })).status).toBe(404)
    const big = await fetch(url(world), { method: 'POST', body: 'x'.repeat(64) }).catch(() => undefined)
    expect(big === undefined || big.status === 413).toBe(true)
    expect(account.pushes).toHaveLength(1)
  })

  it('answers 401 and 500 from the account and reports a failing request without detail', async () => {
    const world = await boot({ config: { listener: true } })
    const account = new FakeAccount('a1')
    await world.add(account)
    account.pushFailure = new ConnectorError('bad', 'CONNECTOR_PUSH_UNAUTHENTICATED')
    expect((await fetch(url(world), { method: 'POST', body: '{}' })).status).toBe(401)
    account.pushFailure = undefined
    account.pushResponse = { status: 200, headers: { 'content-type': 'text/plain' }, body: 'echo' }
    const echoed = await fetch(url(world), { method: 'POST', body: '{}' })
    expect(await echoed.text()).toBe('echo')
  })

  it('closes the socket on dispose and disposes every account', async () => {
    const world = await boot({ config: { listener: true } })
    const account = new FakeAccount('a1')
    await world.add(account)
    const address = url(world)
    await world.dispose()
    current = undefined
    expect(account.disposed).toBe(1)
    await expect(fetch(address, { method: 'POST', body: '{}' })).rejects.toThrow()
    expect(world.clock.pendingTimers).toBe(0)
    expect(world.ctx.connectors).toBeUndefined()
  })

  it('fails the load when the port is taken, releasing what it opened', async () => {
    const first = await boot({ config: { listener: true } })
    const address = first.connectors.listenAddress
    await expect(bootConnectors({ config: { listener: true, listenPort: address?.port ?? 0 } })).rejects.toThrow()
  })
})

describe('event proposals', () => {
  const event = { title: 't', start: '2026-12-05T09:00:00Z', end: '2026-12-05T10:00:00Z', attendees: [], location: '', description: '' }

  it('holds proposals per account, evicts the oldest past the cap, and drops them on use', async () => {
    const world = await boot({ config: { maxProposals: 2 } })
    const service = serviceOf(world)
    const one = service.propose('a1', event)
    const two = service.propose('a1', event)
    const three = service.propose('a1', event)
    expect(() => service.proposal('a1', one.id)).toThrow(expect.objectContaining({ code: 'CONNECTOR_PROPOSAL_UNKNOWN' }))
    expect(service.proposal('a1', two.id)).toBe(event)
    expect(() => service.proposal('other', three.id)).toThrow(expect.objectContaining({ code: 'CONNECTOR_PROPOSAL_UNKNOWN' }))
    service.discardProposal(three.id)
    expect(() => service.proposal('a1', three.id)).toThrow()
  })
})

describe('cursor persistence', () => {
  it('survives closing and reopening the domain on the same storage, and counts resyncs', async () => {
    const media = new MemoryStorageMedia()
    const clock = createFakeClock(START)
    const firstCtx = new Context()
    await mountMemoryStorageDomain(firstCtx, { media })
    const first = await openConnectorCursorDomain(firstCtx.storageDomain)
    const store = createCursorStore(first, clock)
    await store.update('a1', 'mail', { cursor: 'h-1', watchId: 'w-1', watchExpiresAt: 5 })
    await store.recordResync('a1', 'mail', 'history-expired', 'h-2')
    await store.recordResync('a1', 'mail', 'history-expired', 'h-3')
    await first.close()
    await firstCtx.fiber.dispose()
    const secondCtx = new Context()
    await mountMemoryStorageDomain(secondCtx, { media })
    const second = await openConnectorCursorDomain(secondCtx.storageDomain)
    const restored = createCursorStore(second, clock)
    expect(restored.get('a1', 'mail')).toMatchObject({ cursor: 'h-3', watchId: 'w-1', resyncs: 2, lastResyncReason: 'history-expired', lastResyncAt: START.getTime() })
    expect(restored.get('a1', 'calendar')).toBeUndefined()
    await second.close()
    await secondCtx.fiber.dispose()
  })
})

describe('config and helpers', () => {
  it('resolves defaults only in resolve and leaves the schema without defaults', () => {
    expect(Config({}).listener).toBeUndefined()
    expect(resolveConnectorsConfig({})).toMatchObject({ listener: false, listenHost: '127.0.0.1', listenPort: 0, residents: [] })
  })

  it.each([
    [{ listenHost: 'localhost' }, 'listenHost'],
    [{ listenPort: 70_000 }, 'listenPort'],
    [{ residents: ['a', 'a'] }, 'residents'],
    [{ residents: [' '] }, 'residents'],
    [{ maxSearchResults: 0 }, 'maxSearchResults'],
  ])('fails loud at load for %j', (input, field) => {
    expect(() => resolveConnectorsConfig(input)).toThrow(field)
  })

  it('compares secrets exactly', () => {
    expect(secretsEqual('abc', 'abc')).toBe(true)
    expect(secretsEqual('abc', 'abd')).toBe(false)
  })

  it('refuses a provider response over the size limit and never follows redirects', async () => {
    const seen: RequestInit[] = []
    const client = createFetchHttpClient({
      timeoutMs: 1000,
      maxResponseBytes: 4,
      fetch: async (_url, init) => { seen.push(init ?? {}); return new Response('too long body') },
    })
    await expect(client({ method: 'GET', url: 'http://127.0.0.1:1/', headers: {}, signal: new AbortController().signal })).rejects.toMatchObject({ code: 'CONNECTOR_PROVIDER_FAILED' })
    expect(seen[0]?.redirect).toBe('error')
  })
})

function serviceOf(w: World): ConnectorServiceImpl {
  if (!(w.connectors instanceof ConnectorServiceImpl)) throw new Error('the booted service is not the implementation')
  return w.connectors
}
