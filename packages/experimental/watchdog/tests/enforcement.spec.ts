/** Owner confirmation, additive compatibility, and durable alert retries without a network listener. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { ResidentControlService } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import { ThreadFreezeStale } from '@moonweaveai/orsus-experimental-resident/src/controls-errors.ts'
import type { AutonomyCapService } from '@moonweaveai/orsus-experimental-autonomy'
import { AutonomyCapStale } from '@moonweaveai/orsus-experimental-autonomy'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { ResidentMemoryProvider } from '@moonweaveai/orsus-experimental-resident/src/memory-link.ts'
import { residentDomainSpec } from '@moonweaveai/orsus-experimental-resident/src/schema.ts'
import { WatchdogRunner } from '../src/runner.ts'
import { SessionId } from '@moonweaveai/orsus-session'
import { HumanInboxProvider } from '@moonweaveai/orsus-experimental-human-inbox'
import type { NewSystemAlert } from '@moonweaveai/orsus-experimental-human-inbox'
import { inboxItemDomainSpec } from '@moonweaveai/orsus-experimental-human-inbox'
import { WatchdogIncidentId, WATCHDOG_METHODS, type RecordedAck } from '../src/types.ts'
import { WatchdogClosed } from '../src/errors.ts'
import { enforceFreezeThreadRequest, enforceLowerAutonomyRequest, lowerAutonomyRequest, responseSchemas } from '../src/wire.ts'
import { hostHarness } from './harness.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function host() {
  const harness = await hostHarness()
  contexts.push(harness.ctx)
  const warn = vi.spyOn(harness.ctx.logger, 'warn').mockImplementation(() => {})
  return { ...harness, warn }
}

const residentId = ResidentId('ada')
const sessionId = SessionId('thread-ada')
const incidentId = WatchdogIncidentId('incident-1')
const notification = { item: { title: 'Loop stopped', body: 'A repeated call', kind: 'alert' as const, incidentId, residentId } }

function controls(overrides: Partial<ResidentControlService> = {}): ResidentControlService {
  return {
    freezeResident: async () => { throw new Error('resident freeze not configured') },
    releaseResident: async () => { throw new Error('resident release not configured') },
    fenceOffboarding: async () => { throw new Error('offboarding fence not configured') },
    releaseOffboardingFence: async () => { throw new Error('offboarding fence release not configured') },
    isResidentFrozen: () => false,
    freezeThread: async () => { throw new Error('freeze not configured') },
    releaseThread: async () => { throw new Error('release not configured') },
    frozenThreads: () => [], isFrozen: () => false, verifyEditor: async () => {},
    authorizedHumans: async () => [], escalationRecipients: async () => [], ...overrides,
  }
}

function caps(overrides: Partial<AutonomyCapService> = {}): AutonomyCapService {
  return {
    lower: async () => { throw new Error('lower not configured') },
    release: async () => { throw new Error('release not configured') },
    capOf: () => undefined, ...overrides,
  }
}

function recipients(ctx: Context) {
  const escalationRecipients = vi.fn(async () => ['current-editor'])
  const authorizedHumans = vi.fn(async (ids: readonly string[]) => ids.filter(id => id === 'operator'))
  ctx.provide('residentControls', controls({ escalationRecipients, authorizedHumans }))
  return { escalationRecipients, authorizedHumans }
}

async function inbox(ctx: Context, clock: Awaited<ReturnType<typeof host>>['clock']) {
  const domain = await ctx.storageDomain.open(inboxItemDomainSpec)
  const service = new HumanInboxProvider(ctx, domain, {
    clock, urgencyPhrases: [], expirySweepSeconds: 30, auditPageSize: 500, environmentPathRoots: ['/workspace'], continuationGrantMs: 3_600_000,
    riskOf: () => undefined, deliverNote: () => Promise.resolve(),
  })
  ctx.effect(function* () { yield () => domain.close(); yield () => service.close() })
  ctx.provide('humanInbox', service)
  return service
}

describe('additive enforcement', () => {
  it('records a notify decision for an exact resident binding when Autonomy is absent', async () => {
    const { ctx, service, clock } = await host()
    const domain = await ctx.storageDomain.open(residentDomainSpec)
    ctx.effect(() => () => domain.close())
    await ctx.plugin({ apply(owner: Context) { new ResidentMemoryProvider(owner, domain, () => undefined, () => false) } })
    const session = ctx.sessions.create()
    const ordinary = ctx.sessions.create()
    const fork = ctx.sessions.fork(session)
    await domain.table('residents').put(residentId, {
      id: residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 0,
    })
    await domain.table('resident_thread').put(session.id, {
      residentId, sessionId: session.id, topicKey: TopicKey('main'), kind: 'main', state: 'open', lastActivityAt: 0,
    })
    for (const candidate of [session, ordinary, fork]) candidate.append('turn/start', { turn: 1 })
    for (const id of ['a', 'b']) session.append('tool/call', {
      turn: 1, step: 1, callId: ToolCallId(id), name: 'send_email', arguments: '{}',
    })
    expect((await service.queryActiveTurns()).map(turn => [turn.sessionId, turn.residentId])).toEqual([
      [session.id, residentId], [ordinary.id, undefined], [fork.id, residentId],
    ])
    const lower = vi.spyOn(service, 'lowerAutonomy')
    const runner = new WatchdogRunner(service, {
      clock, checkIntervalMs: 1000, hostHeartbeatTimeoutSeconds: 60, stuckTurnMinutes: 30,
      loopRepeatThreshold: 10, breakerWindowMinutes: 15, externalSendRateLimit: 1,
      restartOnHeartbeatTimeout: false, onIncident: vi.fn(), onError: vi.fn(), onRestartRequested: vi.fn(),
    })
    expect(await runner.tick()).toMatchObject([{ rule: 'external-send-rate', action: 'notify', target: residentId }])
    expect(lower).toHaveBeenCalledWith({ residentId, toLevel: 1, reason: 'Watchdog: external-send-rate' })
    expect(ctx.get('autonomyCaps')).toBeUndefined()
    expect(service.listIncidents()).toMatchObject([{ action: 'notify' }])
    const lowerOwner = vi.fn(async () => ({
      alreadyCapped: false,
      cap: { residentId, level: 1 as const, reason: 'sends', cappedAt: 0, observedSession: session.id },
    }))
    ctx.provide('autonomyCaps', caps({ lower: lowerOwner }))
    expect(await runner.tick()).toEqual([])
    expect(lowerOwner).toHaveBeenCalledWith({ residentId, sessionId: session.id, reason: 'Watchdog: external-send-rate' })
    expect(service.listIncidents()).toHaveLength(1)
  })

  it('withholds resident attribution after directory changes or binding-provider replacement', async () => {
    const { ctx, service } = await host()
    const domain = await ctx.storageDomain.open(residentDomainSpec)
    ctx.effect(() => () => domain.close())
    const scope = ctx.plugin({ apply(owner: Context) { new ResidentMemoryProvider(owner, domain, () => undefined, () => false) } })
    await scope
    const provider = ctx.residentMemory
    const session = ctx.sessions.create()
    await domain.table('residents').put(residentId, {
      id: residentId, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 0,
    })
    await domain.table('resident_thread').put(session.id, {
      residentId, sessionId: session.id, topicKey: TopicKey('main'), kind: 'main', state: 'open', lastActivityAt: 0,
    })
    session.append('turn/start', { turn: 1 })
    let state: 'active' | 'archived' | undefined = 'active'
    ctx.provide('residents', { get: () => state === undefined ? undefined : { state } } as never)
    expect(await service.queryActiveTurns()).toMatchObject([{ residentId }])
    state = 'archived'
    expect((await service.queryActiveTurns())[0]?.residentId).toBeUndefined()
    state = undefined
    expect((await service.queryActiveTurns())[0]?.residentId).toBeUndefined()
    state = 'active'
    const resolve = provider.residentOf.bind(provider)
    vi.spyOn(provider, 'residentOf').mockImplementationOnce(async (id) => {
      const owner = await resolve(id)
      session.append('step/end', { turn: 1, step: 1 })
      return owner
    })
    expect(await service.queryActiveTurns()).toEqual([])
    vi.spyOn(provider, 'residentOf').mockImplementationOnce(async (id) => {
      const owner = await resolve(id)
      await scope.dispose()
      return owner
    })
    expect((await service.queryActiveTurns())[0]?.residentId).toBeUndefined()
    const replacement = ctx.plugin({ apply(owner: Context) { new ResidentMemoryProvider(owner, domain, () => undefined, () => false) } })
    await replacement
    const second = ctx.residentMemory
    vi.spyOn(second, 'residentOf').mockImplementationOnce(async () => {
      await replacement.dispose()
      await ctx.plugin({ apply(owner: Context) { new ResidentMemoryProvider(owner, domain, () => undefined, () => false) } })
      return residentId
    })
    expect((await service.queryActiveTurns())[0]?.residentId).toBeUndefined()
  })

  it('advertises owner enforcement only while the owner service is mounted', async () => {
    const { ctx, service } = await host()
    expect(await service.queryCapabilities()).toEqual(['deliverNotification'])
    const capScope = ctx.plugin({ apply(owner: Context) { owner.provide('autonomyCaps', caps()) } })
    await capScope
    expect(await service.queryCapabilities()).toEqual(['enforceLowerAutonomy', 'deliverNotification'])
    const controlScope = ctx.plugin({ apply(owner: Context) { owner.provide('residentControls', controls()) } })
    await controlScope
    expect(await service.queryCapabilities()).toEqual(['enforceFreezeThread', 'enforceLowerAutonomy', 'deliverNotification'])
    await capScope.dispose()
    expect(await service.queryCapabilities()).toEqual(['enforceFreezeThread', 'deliverNotification'])
    await controlScope.dispose()
    expect(await service.queryCapabilities()).toEqual(['deliverNotification'])
  })

  it('preserves the old request and literal acknowledgement schemas', async () => {
    const { ctx, service, clock } = await host()
    recipients(ctx)
    await inbox(ctx, clock)
    const request = lowerAutonomyRequest.parse({ residentId })
    const ack: RecordedAck = await service.lowerAutonomy(request)
    expect(ack).toEqual({ recorded: true, enforced: false })
    expect(responseSchemas.lowerAutonomy.safeParse(ack).success).toBe(true)
    expect(responseSchemas.lowerAutonomy.safeParse({ recorded: true, enforced: true }).success).toBe(false)
    expect(await service.notify(notification)).toMatchObject({ recorded: true, enforced: false })
    expect(await service.heartbeat()).toEqual({ alive: true, timestamp: 1_700_000_000_000 })
    expect(await service.queryCapabilities()).toEqual(['enforceFreezeThread', 'deliverNotification'])
    expect(WATCHDOG_METHODS).toContain('queryCapabilities')
    expect(WATCHDOG_METHODS).toContain('enforceFreezeThread')
    expect(WATCHDOG_METHODS).toContain('enforceLowerAutonomy')
    expect(WATCHDOG_METHODS).toContain('deliverNotification')
    expect(enforceLowerAutonomyRequest.safeParse({ residentId }).success).toBe(false)
    expect(enforceFreezeThreadRequest.safeParse({ threadId: sessionId }).success).toBe(false)
  })

  it('refuses unavailable owners and stale bindings without acknowledging enforcement', async () => {
    const { ctx, service } = await host()
    const freeze = { threadId: sessionId, residentId }
    const cap = { residentId, sessionId }
    expect(await service.enforceFreezeThread(freeze)).toEqual({ recorded: false, enforced: false })
    expect(await service.enforceLowerAutonomy(cap)).toEqual({ recorded: false, enforced: false })
    ctx.provide('residentControls', controls({
      freezeThread: () => Promise.reject(new ThreadFreezeStale(sessionId, residentId)),
    }))
    ctx.provide('autonomyCaps', caps({
      lower: () => Promise.reject(new AutonomyCapStale(residentId, sessionId)),
    }))
    expect(await service.enforceFreezeThread(freeze)).toEqual({ recorded: false, enforced: false })
    expect(await service.enforceLowerAutonomy(cap)).toEqual({ recorded: false, enforced: false })
  })

  it('waits for owner confirmation and propagates owner failures', async () => {
    const { ctx, service } = await host()
    let confirm!: () => void
    const gate = new Promise<void>((resolve) => { confirm = resolve })
    const freezeThread = vi.fn(async () => { await gate; return { freeze: { sessionId, residentId, topicKey: TopicKey('topic'), reason: 'loop', frozenAt: 0 },
      alreadyFrozen: false, turnCancelled: true } })
    const lower = vi.fn(async () => { await gate; return { cap: { residentId, level: 1 as const, reason: 'sends', cappedAt: 0, observedSession: sessionId },
      alreadyCapped: false } })
    ctx.provide('residentControls', controls({ freezeThread }))
    ctx.provide('autonomyCaps', caps({ lower }))
    let settled = false
    const freeze = service.enforceFreezeThread({ threadId: sessionId, residentId, reason: 'loop' })
      .then((ack) => { settled = true; return ack })
    const cap = service.enforceLowerAutonomy({ sessionId, residentId, reason: 'sends' })
    expect(settled).toBe(false)
    confirm()
    expect(await freeze).toEqual({ recorded: true, enforced: true })
    expect(await cap).toEqual({ recorded: true, enforced: true })
    expect(freezeThread).toHaveBeenCalledWith({ sessionId, residentId, reason: 'loop' })
    expect(lower).toHaveBeenCalledWith({ sessionId, residentId, reason: 'sends' })
    freezeThread.mockRejectedValueOnce(new Error('owner storage failed'))
    lower.mockRejectedValueOnce(new Error('owner storage failed'))
    await expect(service.enforceFreezeThread({ threadId: sessionId, residentId })).rejects.toThrow('owner storage failed')
    await expect(service.enforceLowerAutonomy({ sessionId, residentId })).rejects.toThrow('owner storage failed')
  })
})

describe('incident delivery', () => {
  it('keeps failures pending and retries to the current authorized escalation with one attributed inbox alert', async () => {
    const { ctx, clock, service, warn } = await host()
    const directory = recipients(ctx)
    expect(await service.deliverNotification(notification)).toMatchObject({ recorded: true, enforced: false })
    expect(service.listIncidents()[0]?.delivery).toMatchObject({ state: 'pending', attempts: 1 })
    expect(warn).toHaveBeenCalledOnce()
    const humanInbox = await inbox(ctx, clock)
    await clock.advance(60_000)
    expect(await service.retryPendingAlerts()).toEqual({ delivered: 1, pending: 0 })
    expect(await service.deliverNotification(notification)).toMatchObject({ enforced: true })
    expect(directory.escalationRecipients).toHaveBeenCalledWith(residentId)
    const items = humanInbox.list('current-editor', undefined, { limit: 10 }).items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ from: { kind: 'agent', resident: 'watchdog' }, kind: 'alert' })
    expect(humanInbox.audit(items[0]!.id)).toMatchObject([{ actor: { kind: 'system', source: 'watchdog' } }])
    expect(service.listIncidents()[0]?.delivery).toMatchObject({ state: 'delivered', attempts: 2 })
  })

  it('retains the first payload and emits once under concurrent retries', async () => {
    const { ctx, clock, service } = await host()
    recipients(ctx)
    const humanInbox = await inbox(ctx, clock)
    const emit = vi.fn()
    ctx.on('watchdog/alert', emit)
    const results = await Promise.all([
      service.deliverNotification(notification),
      service.deliverNotification({ item: { ...notification.item, title: 'Replacement rejected' } }),
      service.notify(notification),
    ])
    expect(results.map(ack => ack.incidentId)).toEqual([incidentId, incidentId, incidentId])
    expect(emit).toHaveBeenCalledOnce()
    expect(service.listIncidents()).toHaveLength(1)
    expect(service.listIncidents()[0]?.evidence['title']).toBe('Loop stopped')
    expect(humanInbox.list('current-editor', undefined, { limit: 10 }).items.map(item => item.title)).toEqual(['Loop stopped'])
  })

  it('keeps Host-wide alerts pending when there is no explicitly configured authorized operator', async () => {
    const { ctx, clock, service } = await host()
    const directory = recipients(ctx)
    await inbox(ctx, clock)
    expect(await service.deliverNotification({ item: { title: 'Host', body: 'missing heartbeat', kind: 'alert' } }))
      .toMatchObject({ enforced: false })
    expect(directory.authorizedHumans).toHaveBeenCalledWith([])
    expect(await service.retryPendingAlerts()).toEqual({ delivered: 0, pending: 1 })
    expect(service.listIncidents()[0]?.delivery).toMatchObject({ attempts: 2, state: 'pending' })
  })

  it('drains direct notifications before allowing storage teardown and refuses new requests', async () => {
    const { ctx, service, domain, clock } = await host()
    recipients(ctx)
    const humanInbox = await inbox(ctx, clock)
    const post = humanInbox.postSystemAlert.bind(humanInbox)
    let entered!: () => void
    const started = new Promise<void>((resolve) => { entered = resolve })
    let resume!: () => void
    const held = new Promise<void>((resolve) => { resume = resolve })
    vi.spyOn(humanInbox, 'postSystemAlert').mockImplementation(async (input: NewSystemAlert) => {
      entered()
      await held
      return post(input)
    })
    const pending = service.deliverNotification(notification)
    await started
    let drained = false
    const closing = service.dispose().then(() => { drained = true })
    await expect(service.deliverNotification(notification)).rejects.toBeInstanceOf(WatchdogClosed)
    expect(drained).toBe(false)
    resume()
    expect(await pending).toMatchObject({ enforced: true })
    await closing
    expect(drained).toBe(true)
    expect(service.listIncidents()[0]?.delivery?.state).toBe('delivered')
    await domain.close()
  })
})

it('stops pending-alert retries at shutdown after draining the current delivery', async () => {
  const { ctx, service, domain, clock } = await host()
  await service.deliverNotification(notification)
  await service.deliverNotification({ item: { ...notification.item, incidentId: WatchdogIncidentId('second') } })
  recipients(ctx)
  const humanInbox = await inbox(ctx, clock)
  const post = humanInbox.postSystemAlert.bind(humanInbox)
  const entered = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  vi.spyOn(humanInbox, 'postSystemAlert').mockImplementation(async (input) => {
    entered.resolve(undefined)
    await release.promise
    return post(input)
  })
  const retrying = service.retryPendingAlerts()
  await entered.promise
  const closing = service.dispose()
  release.resolve(undefined)
  expect(await retrying).toEqual({ delivered: 1, pending: 0 })
  await closing
  expect(service.listIncidents().filter(item => item.delivery?.state === 'pending')).toHaveLength(1)
  await domain.close()
})

it('skips delivered and historical incidents during retry and reports a withdrawn pending incident', async () => {
  const { ctx, service, domain, clock } = await host()
  recipients(ctx)
  const humanInbox = await inbox(ctx, clock)
  await service.deliverNotification(notification)
  const historicalId = WatchdogIncidentId('historical')
  const first = service.listIncidents()[0]!
  const { delivery: _delivery, ...historical } = first
  await domain.table('watchdog_incidents').put(historicalId, { ...historical, id: historicalId })
  expect(await service.retryPendingAlerts()).toEqual({ delivered: 0, pending: 0 })
  const target = WatchdogIncidentId('target')
  await service.deliverNotification({ item: { ...notification.item, incidentId: target, target: 'observed-session' } })
  const item = humanInbox.list('current-editor', undefined, { limit: 10 }).items.find(entry => entry.body.includes('Target:'))
  expect(item?.body).toContain('Target: observed-session')
  const pendingId = WatchdogIncidentId('withdrawn')
  await domain.table('watchdog_incidents').put(pendingId, { ...first, id: pendingId, delivery: { state: 'pending', attempts: 0 } })
  const list = service.listIncidents.bind(service)
  vi.spyOn(service, 'listIncidents').mockImplementationOnce(() => {
    const snapshot = list()
    vi.spyOn(domain.table('watchdog_incidents'), 'get').mockImplementationOnce(() => undefined)
    return snapshot
  })
  await expect(service.retryPendingAlerts()).rejects.toMatchObject({ code: 'WATCHDOG_ALERT_UNAVAILABLE' })
})

it('does not attribute a child whose parent is no longer live', async () => {
  const { ctx, service } = await host()
  const parent = ctx.sessions.create()
  const child = ctx.sessions.fork(parent)
  ctx.provide('residentMemory', { residentOf: async () => undefined } as never)
  const get = ctx.sessions.get.bind(ctx.sessions)
  vi.spyOn(ctx.sessions, 'get').mockImplementation(id => id === parent.id ? undefined : get(id))
  child.append('turn/start', { turn: 1 })
  expect(await service.queryActiveTurns()).toMatchObject([{ sessionId: child.id }])
  expect((await service.queryActiveTurns())[0]?.residentId).toBeUndefined()
})
