/** In-process Gateway dispatch exercises watchdog authorization and validation without owning a socket. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import * as watchdogPlugin from '../src/index.ts'
import { createWatchdogPlugin, Config } from '../src/index.ts'
import { WatchdogHostController } from '../src/controller.ts'
import { createWatchdogHostClient } from '../src/host-client.ts'
import { SessionSeq } from '@moonweaveai/cantilune-session'
import { WatchdogTurnId } from '../src/types.ts'
import { type WatchdogMethod } from '../src/types.ts'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { WatchdogHostServiceImpl } from '../src/service.ts'
import { watchdogDomainSpec } from '../src/schema.ts'
import { responseSchemas } from '../src/wire.ts'
import { mountWatchdogTransportHost, WATCHDOG_FIXTURE_TOKEN } from './transport-host.ts'
import { START } from './harness.ts'

const contexts: Context[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function host() {
  const { ctx } = await mountWatchdogTransportHost(false)
  contexts.push(ctx)
  const clock = createFakeClock(new Date(START))
  const plugin = await ctx.plugin(createWatchdogPlugin({
    clock, env: { DSH_WATCHDOG_TOKEN: WATCHDOG_FIXTURE_TOKEN, DSH_WATCHDOG_TOKEN_EXPIRES_AT: String(START + 5000) },
  }), Config({ operators: ['operator'], alertRetrySeconds: 1 }))
  return { ctx, clock, plugin }
}

describe('additive Gateway methods', () => {
  it('keeps legacy requests valid and validates observed bindings on the new endpoints', async () => {
    const { ctx } = await mountWatchdogTransportHost(false)
    contexts.push(ctx)
    const domain = await ctx.storageDomain.open(watchdogDomainSpec)
    const service = new WatchdogHostServiceImpl(ctx, domain, { clock: createFakeClock(new Date(START)), externalSendTools: [] })
    ctx.effect(function* () { yield () => domain.close(); yield () => service.dispose() })
    // A separate controller accepts only the fixture Peer; production keeps the credential's private Peer check.
    const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const controller = new WatchdogHostController(ctx, service, caller => caller === peer)
    const invoke = (method: WatchdogMethod, request: Record<string, unknown> = {}) =>
      ctx.typertGateway.invoke({
        namespace: 'watchdog', method, peer,
        args: ['heartbeat', 'queryCapabilities', 'queryActiveTurns'].includes(method) ? {} : { request },
      })
    expect(controller).toBeDefined()
    await expect(invoke('heartbeat')).resolves.toEqual({ alive: true, timestamp: START })
    await expect(invoke('queryActiveTurns')).resolves.toEqual([])
    await expect(invoke('queryDutyLedger', { residentId: 'ada', windowMinutes: 1, limit: 1 })).resolves.toBeNull()
    await expect(invoke('queryBudgetRates', { windowMinutes: 1 })).resolves.toEqual([])
    await expect(invoke('cancelTurn', {
      sessionId: 's', turnId: '00000000-0000-4000-8000-000000000001', lastEventSeq: 0,
    })).resolves.toEqual({ accepted: false })
    await expect(invoke('freezeThread', { threadId: 's' })).resolves.toEqual({ recorded: true, enforced: false })
    await expect(invoke('pauseAdmissions', { target: 'ada' })).resolves.toEqual({ accepted: false })
    await expect(invoke('notify', { item: { title: 'Test', body: '', kind: 'alert', incidentId: 'explicit' } }))
      .resolves.toMatchObject({ recorded: true, enforced: false })

    await expect(invoke('lowerAutonomy', { residentId: 'ada' })).resolves.toMatchObject({ recorded: true, enforced: false })
    await expect(invoke('enforceLowerAutonomy', { residentId: 'ada' })).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(invoke('enforceFreezeThread', { threadId: 's' })).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(invoke('enforceLowerAutonomy', { residentId: 'ada', sessionId: 's' }))
      .resolves.toEqual({ recorded: false, enforced: false })
    await expect(invoke('enforceFreezeThread', { residentId: 'ada', threadId: 's' }))
      .resolves.toEqual({ recorded: false, enforced: false })
    await expect(invoke('deliverNotification', { item: { title: 'Test', body: '', kind: 'alert' } }))
      .resolves.toMatchObject({ recorded: true, enforced: false })
    await expect(invoke('queryCapabilities')).resolves.toEqual(['deliverNotification'])
    await expect(invoke('queryEnvironments', { windowMinutes: 0 })).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(invoke('queryEnvironments', { windowMinutes: 5 })).resolves.toEqual([])
    await expect(invoke('suspendEnvironment', { environmentId: 'e' })).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(invoke('suspendEnvironment', { environmentId: 'e', rule: 'r', reason: 'x', extra: true }))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
  })

  it('refuses ordinary peers for every additive endpoint and stops retry timers on unload', async () => {
    const { ctx, clock, plugin } = await host()
    for (const method of ['queryCapabilities', 'enforceFreezeThread', 'enforceLowerAutonomy', 'deliverNotification', 'queryEnvironments', 'suspendEnvironment']) {
      await expect(ctx.typertGateway.invoke({ namespace: 'watchdog', method, args: {}, peer: ctx.connection.browserPeer }))
        .rejects.toMatchObject({ code: 'remote-access/denied' })
    }
    const service = ctx.watchdog
    const retry = vi.spyOn(service, 'retryPendingAlerts')
    await clock.advance(1000)
    expect(retry).toHaveBeenCalledOnce()
    await plugin.dispose()
    await clock.advance(1000)
    expect(retry).toHaveBeenCalledOnce()
    await expect(service.retryPendingAlerts()).rejects.toMatchObject({ code: 'WATCHDOG_CLOSED' })
  })
})

it('the standalone client validates additive responses while retaining literal legacy response schemas', async () => {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(init?.body as string) as { rpcId: string }
    return Response.json({ type: 'server-response', rpcId: request.rpcId,
      result: { ok: true, value: { recorded: true, enforced: true } },
    })
  })
  vi.stubGlobal('fetch', fetcher)
  const client = createWatchdogHostClient({ url: 'http://127.0.0.1:1', token: WATCHDOG_FIXTURE_TOKEN, timeoutMs: 1000 })
  await expect(client.enforceFreezeThread!({ residentId: ResidentId('ada'), threadId: 's' }))
    .resolves.toEqual({ recorded: true, enforced: true })
  await expect(client.enforceLowerAutonomy!({ residentId: ResidentId('ada'), sessionId: 's' }))
    .resolves.toEqual({ recorded: true, enforced: true })
  await expect(client.lowerAutonomy({ residentId: ResidentId('ada') })).rejects.toMatchObject({ code: 'WATCHDOG_TRANSPORT_FAILED' })
  fetcher.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(init?.body as string) as { rpcId: string }
    const value = JSON.stringify(init?.body).includes('watchdog/queryEnvironments')
      ? [{ environmentId: 'e', ownerKind: 'session', cpuSeconds: 1, diskMiB: null, restarts: 0, egressRequests: 2, egressDenied: 1 }]
      : { recorded: true, enforced: false }
    return Response.json({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value } })
  })
  await expect(client.queryEnvironments!({ windowMinutes: 5 })).resolves.toHaveLength(1)
  await expect(client.suspendEnvironment!({ environmentId: EnvironmentId('e'), rule: 'r', reason: 'x' }))
    .resolves.toEqual({ recorded: true, enforced: false })
  expect(responseSchemas.notify.safeParse({ recorded: true, enforced: true, incidentId: 'i' }).success).toBe(false)
})


it('loads the normal Host entry with the system clock and retries failures visibly', async () => {
  const { ctx } = await mountWatchdogTransportHost(false)
  contexts.push(ctx)
  vi.stubEnv('DSH_WATCHDOG_TOKEN', WATCHDOG_FIXTURE_TOKEN)
  vi.stubEnv('DSH_WATCHDOG_TOKEN_EXPIRES_AT', String(Date.now() + 60_000))
  expect(createWatchdogPlugin().name).toBe(watchdogPlugin.name)
  await ctx.plugin(watchdogPlugin, Config({}))
  expect(await ctx.watchdog.queryCapabilities()).toEqual(['deliverNotification'])
  const second = await host()
  const failure = new Error('storage unavailable')
  const warn = vi.spyOn(second.ctx.logger, 'warn').mockImplementation(() => {})
  vi.spyOn(second.ctx.watchdog, 'retryPendingAlerts').mockRejectedValueOnce(failure)
  await second.clock.advance(1000)
  expect(warn).toHaveBeenCalledWith(expect.any(String), { error: failure })
})


it('validates every standalone client method over the SDK transport', async () => {
  let value: unknown
  let refused = false
  vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const request = JSON.parse(init?.body as string) as { rpcId: string }
    return Response.json({ type: 'server-response', rpcId: request.rpcId,
      result: refused ? { ok: false, error: { code: 'gateway/bad-request', message: 'refused', details: {} } } : { ok: true, value },
    })
  }))
  const client = createWatchdogHostClient({ url: 'http://127.0.0.1:1', token: WATCHDOG_FIXTURE_TOKEN, timeoutMs: 1000 })
  value = { alive: true, timestamp: START }
  expect(await client.heartbeat()).toEqual(value)
  value = ['deliverNotification']
  expect(await client.queryCapabilities!()).toEqual(value)
  value = []
  expect(await client.queryActiveTurns()).toEqual([])
  expect(await client.queryBudgetRates({ windowMinutes: 1 })).toEqual([])
  value = null
  expect(await client.queryDutyLedger({ residentId: ResidentId('ada'), windowMinutes: 1, limit: 1 })).toBeNull()
  value = { accepted: false }
  expect(await client.cancelTurn({ sessionId: 's', turnId: WatchdogTurnId('t'), lastEventSeq: SessionSeq(0) })).toEqual(value)
  expect(await client.pauseAdmissions({ target: ResidentId('ada') })).toEqual(value)
  value = { recorded: true, enforced: false }
  expect(await client.freezeThread({ threadId: 's' })).toEqual(value)
  expect(await client.lowerAutonomy({ residentId: ResidentId('ada') })).toEqual(value)
  value = { recorded: true, enforced: false, incidentId: 'i' }
  const item = { title: 'Test', body: '', kind: 'alert' as const }
  expect(await client.notify({ item })).toEqual(value)
  expect(await client.deliverNotification!({ item })).toEqual(value)
  refused = true
  await expect(client.heartbeat()).rejects.toMatchObject({ code: 'WATCHDOG_TRANSPORT_FAILED' })
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('connection lost') }))
  await expect(client.heartbeat()).rejects.toMatchObject({ code: 'WATCHDOG_TRANSPORT_FAILED' })
})
