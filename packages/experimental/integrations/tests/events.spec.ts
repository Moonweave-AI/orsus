import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import type { TriggerEvent } from '@moonweaveai/orsus-experimental-duty'
import { DutyId, ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session'
import { basicAuth, defineApp, hmacMatches, noAuth } from '../src/define.ts'
import { IntegrationError } from '../src/errors.ts'
import { createEventHub, deliveryFetch, type EventHubControl, type EventHubDeps } from '../src/events.ts'
import { createAppHttp } from '../src/http.ts'
import type { AppEvent, AuthMethod, ConnectionId, EventSource, IntegrationEvent } from '../src/types.ts'
import { connection, memoryStore, memoryVault } from './events-doubles.ts'

const START = new Date('2026-12-24T10:00:00.000Z')
const ID = 'c1' as ConnectionId
const hubs: EventHubControl[] = []
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(hubs.splice(0).map(hub => hub.close()))
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

const change = (id: string, extra: Partial<AppEvent> = {}): AppEvent => ({
  id, trigger: 'issue.opened', title: `Issue ${id}`, subject: `web#${id}`, at: START.getTime(), actor: 'bea', data: { number: 1 }, ...extra,
})

const queryTokenAuth: AuthMethod = {
  id: 'token',
  label: { en: 'Token', zh: '令牌' },
  kind: 'fields',
  fields: [{ key: 'token', label: { en: 'Token', zh: '令牌' }, kind: 'secret' }],
  authorize(request, values) {
    const url = new URL(request.url)
    url.searchParams.set('token', values['token'] ?? '')
    return { ...request, url: url.toString() }
  },
}

function provideSpaceResidents(
  ctx: Context,
  spaces: Readonly<Record<string, readonly [string, 'owner' | 'admin' | 'member' | 'guest'][]>>,
  residents: readonly { readonly id: string; readonly spaceId: string; readonly state?: 'active' | 'archived' }[],
): void {
  ctx.provide('spaceRegistry', {
    listMembers: (spaceId: string) => (spaces[spaceId] ?? []).map(([principalId, role]) => ({ principalId, role, status: 'active' })),
    getPrincipal: () => ({ kind: 'local-user' }),
    getSessionWorkSet: () => undefined,
  } as never)
  const records = residents.map(item => ({
    id: ResidentId(item.id),
    state: item.state ?? 'active',
    charter: { personaPage: { spaceId: item.spaceId } },
  }))
  ctx.provide('residents', {
    list: () => records,
    get: (id: string) => records.find(item => item.id === id),
  } as never)
}

function boot(shared: { store?: ReturnType<typeof memoryStore>; observe?: EventSource['observe'] } = {}, limits: Partial<EventHubDeps> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  vi.spyOn(ctx.logger, 'error').mockImplementation(() => undefined)
  vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  provideSpaceResidents(ctx, { s1: [['ada', 'owner'], ['bob', 'member']] }, [{ id: 'r1', spaceId: 's1' }])
  const delivered: string[] = []
  ctx.provide('duties', { deliver: async (event: { id: string }) => { delivered.push(event.id) } } as never)
  const clock = createFakeClock(START)
  const store = shared.store ?? memoryStore()
  if (store.connections.get('c1') === undefined) void store.connections.put(connection())
  const feed: { next: () => { events: AppEvent[]; cursor: string } } = { next: () => ({ events: [], cursor: 'a' }) }
  const asked: (string | undefined)[] = []
  const settled: (string | undefined)[] = []
  const app = defineApp({
    id: 'demo', name: 'Demo', summary: { en: 'd', zh: 'd' }, family: 'code', cost: 'free', server: { kind: 'self-hosted', placeholder: '' },
    auth: [noAuth()], operations: [], examples: [], tested: '1', check: async () => ({ account: 'orsus-bot' }),
    events: {
      triggers: [{ id: 'issue.opened', title: { en: 'i', zh: 'i' }, fields: {} }],
      ...(shared.observe ? { observe: shared.observe } : {}),
      poll: async (_context, cursor) => { asked.push(cursor); return feed.next() },
      webhook: {
        setup: { en: 's', zh: 's' },
        verify: (delivery, secret) => hmacMatches(delivery.body, secret, delivery.headers['x-signature']),
        read: delivery => JSON.parse(Buffer.from(delivery.body).toString()) as AppEvent[],
      },
    },
  })
  const hub = createEventHub({
    ctx, clock, store, vault: memoryVault({ c1: { values: {}, webhookSecret: 'secret' } }),
    app: id => id === 'demo' ? app : undefined,
    context: async () => ({}) as never,
    settle: async (_id, problem) => { settled.push(problem) },
    pollSeconds: () => 60, maxBackoffSeconds: 600, maxDeliveryBytes: 10_000, maxAttempts: 3, retrySeconds: 10,
    deliveryDays: 7, maxDeliveries: 1000, startDelayMs: 0, ...limits,
  })
  hubs.push(hub)
  const flush = async (): Promise<void> => {
    await clock.advance(1)
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
  }
  return { ctx, clock, store, hub, feed, asked, settled, delivered, flush }
}

const signed = (events: AppEvent[], secret = 'secret') => {
  const body = Buffer.from(JSON.stringify(events))
  return { headers: { 'x-signature': createHmac('sha256', secret).update(body).digest('hex') }, body }
}

function listen(t: ReturnType<typeof boot>) {
  const seen: IntegrationEvent[] = []
  t.hub.onEvent(async (event) => { seen.push(event) })
  return seen
}

describe('asking a watched server', () => {
  it('uses one local change observer and coalesces hints arriving during a poll', async () => {
    let notify: (() => void) | undefined
    const stop = vi.fn()
    const observe = vi.fn((_connection: { account: string }, changed: () => void) => {
      notify = changed
      return stop
    })
    const t = boot({ observe })
    const release = t.hub.watch(ID)
    const second = t.hub.watch(ID)
    t.hub.refresh()
    expect(observe).toHaveBeenCalledTimes(1)
    notify?.()
    notify?.()
    await t.flush()
    expect(t.asked).toEqual([undefined, 'a'])
    release()
    expect(stop).not.toHaveBeenCalled()
    second()
    expect(stop).toHaveBeenCalledTimes(1)
    notify?.()
    await t.flush()
    expect(t.asked).toHaveLength(2)
    t.hub.watch(ID)
    await t.hub.forget(ID)
    expect(stop).toHaveBeenCalledTimes(2)
    t.hub.watch(ID)
    await t.hub.close()
    expect(stop).toHaveBeenCalledTimes(3)
  })

  it('keeps scheduled reads when local observation is unavailable and does not watch other accounts', async () => {
    const observe = vi.fn(() => { throw new Error('unavailable') })
    const t = boot({ observe })
    const row = connection()
    await t.store.connections.put({ ...row, principalScope: 'another' })
    t.hub.watch(ID)
    await t.flush()
    expect(observe).not.toHaveBeenCalled()
    await t.store.connections.put(row)
    t.hub.refresh()
    await t.flush()
    expect(observe).toHaveBeenCalledTimes(1)
    expect(t.asked).toEqual([undefined])
  })

  it('marks the position first, then hands each new change on once', async () => {
    const t = boot()
    const seen = listen(t)
    await t.flush()
    t.feed.next = () => ({ events: [change('old')], cursor: 'a' })
    t.hub.watch(ID)
    await t.flush()
    expect(seen).toEqual([])
    expect(t.store.cursors.get('c1')?.cursor).toBe('a')
    await t.hub.close()
    const again = boot({ store: t.store })
    const later = listen(again)
    again.feed.next = () => ({ events: [change('1'), change('1')], cursor: 'b' })
    again.hub.watch(ID)
    await again.flush()
    expect(again.asked).toEqual(['a'])
    expect(later.map(event => [event.id, event.app, event.connection, event.spaceId])).toEqual([['1', 'demo', 'c1', 's1']])
    expect(again.delivered).toEqual(['integration:c1:1'])
    expect(again.store.cursors.get('c1')?.cursor).toBe('b')
  })

  it('takes every change of one answer, beyond the batch limit of a delivery', async () => {
    const t = boot()
    const seen = listen(t)
    await t.store.cursors.put({ connection: ID, cursor: 'a', at: 1 })
    await t.flush()
    t.feed.next = () => ({ events: Array.from({ length: 250 }, (_, index) => change(String(index))), cursor: 'b' })
    t.hub.watch(ID)
    for (let i = 0; i < 40; i++) await t.flush()
    expect(seen).toHaveLength(250)
    expect(t.store.cursors.get('c1')?.cursor).toBe('b')
  })

  it('keeps the position while there is no room, so that the changes are asked for again', async () => {
    const t = boot({}, { maxDeliveries: 2 })
    await t.store.cursors.put({ connection: ID, cursor: 'a', at: 1 })
    await t.flush()
    t.feed.next = () => ({ events: [change('1'), change('2'), change('3')], cursor: 'b' })
    t.hub.watch(ID)
    await t.flush()
    expect(t.asked).toEqual(['a'])
    expect(t.store.cursors.get('c1')?.cursor).toBe('a')
    expect(t.store.deliveries.all()).toHaveLength(2)
  })

  it('pauses longer after each failure and obeys the pause a server names', async () => {
    const schedule: { dispatch?: (o: { ruleId: string }) => Promise<void> } = {}
    const t = boot()
    t.ctx.provide('scheduleDispatch' as never, {
      register: (source: { dispatch: (o: { ruleId: string }) => Promise<void> }) => {
        schedule.dispatch = source.dispatch
        return { refresh: async () => {}, dispose: async () => {} }
      },
    } as never)
    await t.flush()
    t.feed.next = () => { throw new IntegrationError('slow down', 'INTEGRATION_FAILED', { problem: 'rate-limited', retryAfterMs: 900_000 }) }
    t.hub.watch(ID)
    await t.flush()
    expect(t.settled).toEqual(['rate-limited'])
    await t.clock.advance(600_000)
    await schedule.dispatch?.({ ruleId: 'c1' })
    await t.flush()
    expect(t.asked).toHaveLength(1)
    await t.clock.advance(300_000)
    t.feed.next = () => ({ events: [], cursor: 'z' })
    await schedule.dispatch?.({ ruleId: 'c1' })
    await t.flush()
    expect(t.asked).toHaveLength(2)
    expect(t.settled).toEqual(['rate-limited', undefined])
  })

  it('scrubs connection secrets and derived encodings from stored deliveries, cursors, listeners, and duty payloads', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    provideSpaceResidents(ctx, { s1: [['ada', 'owner']] }, [{ id: 'r1', spaceId: 's1' }])
    const dutyPayloads: string[] = []
    ctx.provide('duties', {
      deliver: async (event: unknown) => { dutyPayloads.push(JSON.stringify(event)) },
    } as never)

    const clock = createFakeClock(START)
    const store = memoryStore()
    await store.connections.put({ ...connection(), app: 'notes', baseUrl: 'http://127.0.0.1:14118', method: 'password' })
    await store.cursors.put({ connection: ID, cursor: '1', at: 1 })
    const NOTE_SECRET = 'notes-secret-clipper-token-554433'
    const encodedBasic = Buffer.from(`ada:${NOTE_SECRET}`).toString('base64')
    const vault = memoryVault({ c1: { values: { user: 'ada', password: NOTE_SECRET } } })

    const notesApp = defineApp({
      id: 'notes',
      name: 'Notes',
      summary: { en: 'n', zh: 'n' },
      family: 'pages',
      cost: 'free',
      server: { kind: 'self-hosted', placeholder: 'http://127.0.0.1:14118' },
      auth: [basicAuth({ help: { en: 'h', zh: 'h' } })],
      operations: [],
      examples: [],
      tested: '1',
      check: async () => ({ account: 'ada' }),
      events: {
        triggers: [{ id: 'note.changed', title: { en: 'n', zh: 'n' }, fields: {} }],
        poll: async () => ({
          cursor: `cursor-${NOTE_SECRET}`,
          events: [{
            id: 'ev-1',
            trigger: 'note.changed',
            title: `Note url http://127.0.0.1:14118/notes/1?token=${NOTE_SECRET}`,
            subject: `note-${encodedBasic}`,
            url: `http://127.0.0.1:14118/notes/1?token=${NOTE_SECRET}`,
            at: clock.now().getTime(),
            data: { itemId: '1', action: NOTE_SECRET, header: `Basic ${encodedBasic}` },
          }],
        }),
      },
    })

    const hub = createEventHub({
      ctx, clock, store, vault,
      app: id => (id === 'notes' ? notesApp : undefined),
      context: async () => ({}) as never,
      settle: async () => {},
      pollSeconds: () => 60, maxBackoffSeconds: 600, maxDeliveryBytes: 10_000, maxAttempts: 3,
      retrySeconds: 10, deliveryDays: 7, maxDeliveries: 1_000, startDelayMs: 0,
    })
    hubs.push(hub)

    const emitted: IntegrationEvent[] = []
    let releaseListener!: () => void
    hub.onEvent((ev) => {
      emitted.push(ev)
      return new Promise<void>((resolve) => { releaseListener = resolve })
    })
    await clock.advance(1)
    hub.watch(ID)
    for (let i = 0; i < 15; i++) await new Promise(resolve => setImmediate(resolve))

    const storedRows = JSON.stringify(store.deliveries.all())
    const storedCursor = store.cursors.get('c1')?.cursor ?? ''
    releaseListener()
    for (let i = 0; i < 15; i++) await new Promise(resolve => setImmediate(resolve))

    for (const leaked of [NOTE_SECRET, encodedBasic]) {
      expect(storedRows).not.toContain(leaked)
      expect(storedCursor).not.toContain(leaked)
      expect(JSON.stringify(emitted)).not.toContain(leaked)
      expect(dutyPayloads.join('\n')).not.toContain(leaked)
    }
  })

  it('does not log query-token secrets or raw error causes when polling fails', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const logged: unknown[][] = []
    vi.spyOn(ctx.logger, 'warn').mockImplementation((...args: unknown[]) => { logged.push(args) })
    vi.spyOn(ctx.logger, 'error').mockImplementation((...args: unknown[]) => { logged.push(args) })

    const clock = createFakeClock(START)
    const store = memoryStore()
    await store.connections.put({ ...connection(), app: 'clipper', baseUrl: 'http://127.0.0.1:14118', method: 'token' })
    const QUERY_SECRET = 'clipper-secret-query-token-554433'
    const vault = memoryVault({ c1: { values: { token: QUERY_SECRET } } })

    const clipperApp = defineApp({
      id: 'clipper',
      name: 'Clipper',
      summary: { en: 'c', zh: 'c' },
      family: 'pages',
      cost: 'free',
      server: { kind: 'self-hosted', placeholder: 'http://127.0.0.1:14118' },
      auth: [queryTokenAuth],
      operations: [],
      examples: [],
      tested: '1',
      check: async () => ({ account: 'clipper' }),
      events: {
        triggers: [{ id: 'note.changed', title: { en: 'n', zh: 'n' }, fields: {} }],
        poll: async ({ http }) => {
          await http.send({ path: '/events' })
          return { events: [], cursor: '0' }
        },
      },
    })

    const hub = createEventHub({
      ctx, clock, store, vault,
      app: id => (id === 'clipper' ? clipperApp : undefined),
      context: async (row, sig) => ({
        connection: { id: row.id, baseUrl: row.baseUrl, account: row.account },
        signal: sig,
        maxItems: 50,
        secret: key => (key === 'token' ? QUERY_SECRET : undefined),
        http: createAppHttp({
          baseUrl: row.baseUrl,
          method: queryTokenAuth,
          values: async () => ({ token: QUERY_SECRET }),
          signal: sig, timeoutMs: 1_000, maxBytes: 10_000, maxRetries: 0, maxWaitMs: 1_000, sleep: async () => {},
          fetch: async (url) => {
            const target = url instanceof Request ? url.url : url.toString()
            throw new TypeError(`connect ECONNREFUSED ${target}`)
          },
        }),
      }),
      settle: async () => {},
      pollSeconds: () => 60, maxBackoffSeconds: 600, maxDeliveryBytes: 10_000, maxAttempts: 3,
      retrySeconds: 10, deliveryDays: 7, maxDeliveries: 1_000, startDelayMs: 0,
    })
    hubs.push(hub)

    hub.watch(ID)
    for (let i = 0; i < 15; i++) await new Promise(resolve => setImmediate(resolve))

    const logText = logged
      .map(entry => entry.map(item => (item instanceof Error ? `${item.message} ${String(item.cause)}` : String(item))).join(' '))
      .join('\n')
    expect(logged.length).toBeGreaterThan(0)
    expect(logText).not.toContain(QUERY_SECRET)
  })
})

describe('deliveries', () => {
  it('refuses a forged or unknown delivery and accepts a signed one once, also after a restart', async () => {
    const t = boot()
    const seen = listen(t)
    await t.flush()
    expect(await t.hub.deliver('c1', signed([change('1')], 'wrong'))).toBe(401)
    expect(await t.hub.deliver('nobody', signed([change('1')]))).toBe(404)
    expect(t.store.deliveries.all()).toEqual([])
    expect(await t.hub.deliver('c1', signed([change('1')]))).toBe(202)
    expect(await t.hub.deliver('c1', signed([change('1')]))).toBe(202)
    await t.flush()
    expect(seen).toHaveLength(1)
    await t.hub.close()
    const again = boot({ store: t.store })
    const later = listen(again)
    await again.flush()
    expect(await again.hub.deliver('c1', signed([change('1')]))).toBe(202)
    await again.flush()
    expect(later).toEqual([])
  })

  it('answers before listeners finish and ignores a change older than the memory of changes', async () => {
    const t = boot()
    let release = (): void => {}
    let done = false
    t.hub.onEvent(() => new Promise<void>((resolve) => { release = () => { done = true; resolve() } }))
    await t.flush()
    expect(await t.hub.deliver('c1', signed([change('1'), change('late', { at: START.getTime() - 8 * 86_400_000 })]))).toBe(202)
    expect(done).toBe(false)
    expect(t.store.deliveries.all().map(row => row.id)).toEqual(['c1/1'])
    await t.flush()
    release()
  })

  it('offers a change again to the listener that failed, then records it as failed', async () => {
    const t = boot()
    const good = listen(t)
    let tries = 0
    t.hub.onEvent(async () => { tries += 1; throw new Error('not now') })
    await t.flush()
    await t.hub.deliver('c1', signed([change('1')]))
    await t.flush()
    expect(tries).toBe(1)
    await t.clock.advance(10_000)
    await t.flush()
    await t.clock.advance(20_000)
    await t.flush()
    expect(tries).toBe(3)
    expect(good).toHaveLength(1)
    expect(t.store.deliveries.get('c1/1')).toMatchObject({ status: 'failed', attempts: 3 })
    expect(t.ctx.logger.error).toHaveBeenCalled()
  })

  it('offers a stored change after a restart in the middle of its delivery', async () => {
    const t = boot()
    t.hub.onEvent(() => new Promise<void>(() => {}))
    await t.flush()
    await t.hub.deliver('c1', signed([change('1')]))
    await t.flush()
    expect(t.store.deliveries.get('c1/1')?.status).toBe('pending')
    hubs.splice(hubs.indexOf(t.hub), 1)
    const again = boot({ store: t.store })
    const seen = listen(again)
    await again.flush()
    expect(seen.map(event => event.id)).toEqual(['1'])
    expect(again.store.deliveries.get('c1/1')).toMatchObject({ status: 'done' })
  })

  it('does not wake an agent for a change of the connected account and drops everything of a removed connection', async () => {
    const t = boot()
    listen(t)
    await t.flush()
    await t.hub.deliver('c1', signed([change('1', { actor: 'orsus-bot' })]))
    await t.flush()
    expect(t.delivered).toEqual([])
    await t.store.cursors.put({ connection: ID, cursor: 'x', at: 1 })
    await t.hub.forget(ID)
    expect(t.store.deliveries.all()).toEqual([])
    expect(t.store.cursors.all()).toEqual([])
  })

  it('limits the size and the method of a delivery request', async () => {
    const hub = { deliver: vi.fn(async () => 202 as const) }
    const url = 'http://host/api/integrations/events/c1'
    expect((await deliveryFetch(hub, new Request(url), 10)).status).toBe(405)
    expect((await deliveryFetch(hub, new Request(url, { method: 'POST', body: 'x'.repeat(11) }), 10)).status).toBe(413)
    expect((await deliveryFetch(hub, new Request(url, { method: 'POST', body: 'ok' }), 10)).status).toBe(202)
    expect(hub.deliver).toHaveBeenCalledTimes(1)
  })

  it('partitions maxDeliveries per connection, caps batch size, and preserves fresh dedup tombstones under flood', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    const clock = createFakeClock(START)
    const store = memoryStore()
    await store.connections.put(connection({ id: 'c-victim' as ConnectionId }))
    await store.connections.put(connection({ id: 'c-noisy' as ConnectionId }))
    const vault = memoryVault({
      'c-victim': { values: {}, webhookSecret: 'victim-secret' },
      'c-noisy': { values: {}, webhookSecret: 'noisy-secret' },
    })
    const app = defineApp({
      id: 'demo',
      name: 'Demo',
      summary: { en: 'd', zh: 'd' },
      family: 'code',
      cost: 'free',
      server: { kind: 'self-hosted', placeholder: '' },
      auth: [noAuth()],
      operations: [],
      examples: [],
      tested: '1',
      check: async () => ({ account: 'bot' }),
      events: {
        triggers: [{ id: 'issue.opened', title: { en: 'i', zh: 'i' }, fields: {} }],
        webhook: {
          setup: { en: 's', zh: 's' },
          verify: (delivery, secret) => hmacMatches(delivery.body, secret, delivery.headers['x-signature']),
          read: delivery => JSON.parse(Buffer.from(delivery.body).toString('utf8')) as AppEvent[],
        },
      },
    })

    const hub = createEventHub({
      ctx, clock, store, vault,
      app: () => app,
      context: async () => ({}) as never,
      settle: async () => {},
      pollSeconds: () => 60, maxBackoffSeconds: 600, maxDeliveryBytes: 50_000, maxEventsPerDelivery: 10, maxAttempts: 3,
      retrySeconds: 10, deliveryDays: 14, maxDeliveries: 5, startDelayMs: 0,
    })
    hubs.push(hub)

    const victimEvents: string[] = []
    hub.onEvent(async (ev) => {
      if (ev.connection === 'c-victim') victimEvents.push(ev.id)
    })
    await clock.advance(1)

    const victimDelivery = signed([change('deploy-1', { at: clock.now().getTime() })], 'victim-secret')
    expect(await hub.deliver('c-victim', victimDelivery)).toBe(202)
    for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve))
    expect(victimEvents).toEqual(['deploy-1'])

    const noisyBatch = Array.from({ length: 6 }, (_, i) => change(`noise-${i}`, { at: clock.now().getTime() }))
    expect(await hub.deliver('c-noisy', signed(noisyBatch, 'noisy-secret'))).toBe(202)
    for (let i = 0; i < 15; i++) await new Promise(resolve => setImmediate(resolve))

    // c-noisy is now at its per-connection cap within deliveryDays; an additional unseen flood is rejected with 503.
    expect(await hub.deliver('c-noisy', signed([change('noise-extra', { at: clock.now().getTime() })], 'noisy-secret'))).toBe(503)

    // Oversized event batch exceeding maxEventsPerDelivery (10) is rejected with 400.
    const hugeBatch = Array.from({ length: 11 }, (_, i) => change(`huge-${i}`, { at: clock.now().getTime() }))
    expect(await hub.deliver('c-victim', signed(hugeBatch, 'victim-secret'))).toBe(400)

    // Replaying deploy-1 on c-victim within deliveryDays remains deduplicated.
    expect(await hub.deliver('c-victim', victimDelivery)).toBe(202)
    for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve))
    expect(victimEvents).toEqual(['deploy-1'])
  })

  it('routes private account events only to residents its owner may use, shared events to Space residents, and ignores case on self-actor', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    provideSpaceResidents(
      ctx,
      { s1: [['ada', 'owner'], ['bob', 'member'], ['eve', 'guest']], s2: [['cara', 'owner']] },
      [
        { id: 'r-s1', spaceId: 's1' },
        { id: 'r-s1-opted-out', spaceId: 's1' },
        { id: 'r-s1-archived', spaceId: 's1', state: 'archived' },
        { id: 'r-s2', spaceId: 's2' },
      ],
    )
    const delivered: TriggerEvent[] = []
    ctx.provide('duties', {
      deliver: async (event: TriggerEvent) => {
        delivered.push(event)
        return {
          decision: 'activated',
          eventId: event.id,
          residentId: ResidentId('r-s1'),
          dutyId: DutyId('d-1'),
          topicKey: TopicKey('t-1'),
          sessionId: SessionId('s-1'),
        }
      },
    } as never)

    const clock = createFakeClock(START)
    const store = memoryStore()
    await store.connections.put(connection({
      id: 'c-bob-private' as ConnectionId,
      spaceId: 's1',
      ownerId: 'bob',
      access: 'member',
      account: 'ada-bot',
    }))
    await store.connections.put(connection({
      id: 'c-ada-private' as ConnectionId,
      spaceId: 's1',
      ownerId: 'ada',
      access: 'member',
      account: 'ada-bot',
    }))
    await store.connections.put(connection({
      id: 'c-bob-shared' as ConnectionId,
      spaceId: 's1',
      ownerId: 'bob',
      access: 'space',
      account: 'bob-team-bot',
    }))
    await store.selections.put({
      id: 'agent/r-s1-opted-out',
      connections: [],
      by: 'ada',
      at: START.getTime(),
    })

    const app = defineApp({
      id: 'demo',
      name: 'Demo',
      summary: { en: 'd', zh: 'd' },
      family: 'code',
      cost: 'free',
      server: { kind: 'self-hosted', placeholder: '' },
      auth: [noAuth()],
      operations: [],
      examples: [],
      tested: '1',
      check: async () => ({ account: 'ada-bot' }),
      events: {
        triggers: [{ id: 'issue.opened', title: { en: 'Issue opened', zh: '议题已开启' }, fields: {} }],
        webhook: {
          setup: { en: 's', zh: 's' },
          verify: (delivery, secret) => hmacMatches(delivery.body, secret, delivery.headers['x-signature']),
          read: delivery => JSON.parse(Buffer.from(delivery.body).toString('utf8')) as AppEvent[],
        },
      },
    })

    const hub = createEventHub({
      ctx,
      clock,
      store,
      vault: memoryVault({
        'c-bob-private': { values: {}, webhookSecret: 'secret' },
        'c-ada-private': { values: {}, webhookSecret: 'secret' },
        'c-bob-shared': { values: {}, webhookSecret: 'secret' },
      }),
      app: id => (id === 'demo' ? app : undefined),
      context: async () => ({}) as never,
      settle: async () => undefined,
      pollSeconds: () => 60,
      maxBackoffSeconds: 600,
      maxDeliveryBytes: 10_000,
      maxAttempts: 3,
      retrySeconds: 10,
      deliveryDays: 7,
      maxDeliveries: 1000,
      startDelayMs: 0,
    })
    hubs.push(hub)
    await clock.advance(1)
    const settleEvents = async (): Promise<void> => {
      for (let i = 0; i < 15; i += 1) await new Promise(resolve => setImmediate(resolve))
    }

    // 1. Self-actor differing only in case (`Ada-Bot` vs `ada-bot`) is dropped.
    expect(await hub.deliver('c-ada-private', signed([change('ev-self', { actor: 'Ada-Bot' })]))).toBe(202)
    await settleEvents()
    expect(delivered).toHaveLength(0)

    // 2. Non-owner Bob's private connection is usable by no Space resident, so outside events wake no resident.
    expect(await hub.deliver('c-bob-private', signed([change('ev-bob-priv', { actor: 'mallory' })]))).toBe(202)
    await settleEvents()
    expect(delivered).toHaveLength(0)

    // 3. Space owner Ada's private connection targets only active `s1` residents permitted by selection (`r-s1`), never `s2`.
    expect(await hub.deliver('c-ada-private', signed([change('ev-ada-priv', { actor: 'mallory' })]))).toBe(202)
    await settleEvents()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.targets).toEqual([ResidentId('r-s1')])

    // 4. Shared Space connection reaches active `s1` residents permitted by selection (`r-s1`), never `s2`.
    expect(await hub.deliver('c-bob-shared', signed([change('ev-bob-shared', { actor: 'mallory' })]))).toBe(202)
    await settleEvents()
    expect(delivered).toHaveLength(2)
    expect(delivered[1]?.targets).toEqual([ResidentId('r-s1')])
  })
})
