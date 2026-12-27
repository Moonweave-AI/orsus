import { createHash } from 'node:crypto'
import { request } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { createHostUnaryClient } from '@moonweaveai/orsus-client-connection'
import { ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import { ResidentMemoryProvider } from '@moonweaveai/orsus-experimental-resident/src/memory-link.ts'
import { residentDomainSpec } from '@moonweaveai/orsus-experimental-resident/src/schema.ts'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { DutyServiceImpl, TriggerEventId, dutyDomainSpec } from '@moonweaveai/orsus-experimental-duty'
import type { DutyLedgerRecord } from '@moonweaveai/orsus-experimental-duty'
import type { HumanInboxService } from '@moonweaveai/orsus-experimental-human-inbox'
import { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { Config, apply, createWatchdogPlugin, inject, name } from '../src/index.ts'
import { createWatchdogHostClient } from '../src/host-client.ts'
import { START, hostHarness } from './harness.ts'
import { WatchdogHostController } from '../src/controller.ts'
import { WatchdogIncidentId } from '../src/types.ts'
import { WatchdogRunner } from '../src/runner.ts'
import { mountWatchdogTransportHost, WATCHDOG_FIXTURE_TOKEN as TOKEN } from './transport-host.ts'

const EXPIRY = START + 5000
const contexts: Context[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

async function mount() {
  const host = await mountWatchdogTransportHost()
  contexts.push(host.ctx)
  return { ...host, clock: createFakeClock(new Date(START)) }
}

function watchdogPlugin(clock: ReturnType<typeof createFakeClock>, expiry = EXPIRY) {
  return createWatchdogPlugin({
    clock,
    env: { ORSUS_WATCHDOG_TOKEN: TOKEN, ORSUS_WATCHDOG_TOKEN_EXPIRES_AT: String(expiry) },
  })
}

describe('watchdog Host plugin', () => {
  it('writes environment lifecycle events to the inbox audit stream resolved when the event arrives', async () => {
    const { ctx, clock } = await mount()
    const appended: string[] = []
    const inbox: Partial<HumanInboxService> = {
      auditStream: {
        append: (record) => {
          appended.push(record.summary)
          return Promise.resolve({ ...record, seq: 1, at: 0, detail: record.detail ?? {} })
        },
        read: () => [],
      },
    }
    ctx.provide('humanInbox', inbox as HumanInboxService)
    await ctx.plugin(watchdogPlugin(clock), Config({}))
    ctx.emit('environment/lifecycle', { kind: 'suspended', reason: 'idle', environmentId: EnvironmentId('e'), owner: { kind: 'human', id: 'h' }, at: 1 })
    expect(appended).toEqual(['environment suspended'])
  })

  it('declares a private credential and expiry separate from ordinary Host authentication', () => {
    expect(name).toBe('watchdog')
    expect(inject).toEqual(['typert', 'storageDomain', 'connection', 'sessionQuery', 'sessions'])
    expect(Config({})).toEqual({
      externalSendTools: [],
      tokenEnv: 'ORSUS_WATCHDOG_TOKEN',
      tokenExpiresAtEnv: 'ORSUS_WATCHDOG_TOKEN_EXPIRES_AT',
      holdReasonMaxChars: 500,
      auditEgressAllows: true,
    })
  })

  it('uses SDK and Gateway with a dedicated credential and denies owner and unscoped calls', async () => {
    const { ctx, clock, url } = await mount()
    const watchdog = ctx.plugin(watchdogPlugin(clock), Config({}))
    await watchdog
    const client = createWatchdogHostClient({ url, token: TOKEN, timeoutMs: 2000 })
    const heartbeat = { alive: true, timestamp: START }
    await expect(client.heartbeat()).resolves.toEqual(heartbeat)
    await expect(client.queryActiveTurns()).resolves.toEqual([])
    await expect(client.queryBudgetRates({ windowMinutes: 15 })).resolves.toEqual([])
    await expect(client.queryDutyLedger({ residentId: ResidentId('absent'), windowMinutes: 15, limit: 10 })).resolves.toBeNull()
    const session = ctx.sessions.create()
    session.append('turn/start', { turn: 1 })
    const tool = session.append('tool/call', {
      turn: 1, step: 1, callId: ToolCallId('fixture'), name: 'read', arguments: '{"input":"private text"}',
    })
    const [turn] = await client.queryActiveTurns()
    if (turn === undefined) throw new Error('missing live turn')
    await expect(client.cancelTurn({
      sessionId: session.id, turnId: turn.turnId, lastEventSeq: turn.lastEventSeq,
    })).resolves.toEqual({ accepted: false })
    await expect(client.freezeThread({ threadId: 'fixture-thread' })).resolves.toEqual({ recorded: true, enforced: false })
    await expect(client.pauseAdmissions({ target: ResidentId('fixture-resident') })).resolves.toEqual({ accepted: false })
    await expect(client.lowerAutonomy({ residentId: ResidentId('fixture-resident'), toLevel: 1 }))
      .resolves.toEqual({ recorded: true, enforced: false })
    await expect(client.notify({ item: {
      title: 'fixture', body: 'keyless evidence', kind: 'alert', incidentId: WatchdogIncidentId('fixture-incident'),
    } }))
      .resolves.toMatchObject({ recorded: true, enforced: false })
    expect(ctx.watchdog.isThreadFrozen('fixture-thread')).toBe(true)
    expect(ctx.watchdog.listIncidents()).toMatchObject([{ action: 'notify' }])

    await expect(ctx.typertGateway.invoke({
      namespace: 'watchdog', method: 'heartbeat', args: {}, peer: ctx.connection.browserPeer,
    })).rejects.toMatchObject({ code: 'remote-access/denied' })

    expect(ctx.connection.admitConnection({ headers: { host: new URL(url).host, authorization: `Bearer ${TOKEN}` } }))
      .toEqual({ rejection: 401 })
    const denied = createWatchdogHostClient({ url, token: 'b'.repeat(64), timeoutMs: 2000 })
    await expect(denied.heartbeat()).rejects.toMatchObject({ code: 'WATCHDOG_TRANSPORT_FAILED' })

    const transport = createHostUnaryClient({ url, authorization: `Bearer ${TOKEN}`, timeoutMs: 2000 })
    for (const target of ['all', { kind: 'circle', id: 'team' }, { kind: 'resident', id: 'fixture-resident' }]) {
      await expect(transport.call('watchdog/pauseAdmissions', { request: { target } }))
        .resolves.toMatchObject({ ok: false })
    }
    await expect(transport.call('watchdog/queryActiveTurns', {})).resolves.toEqual({
      ok: true,
      value: [{
        sessionId: session.id,
        turnId: turn.turnId,
        lastEventSeq: tool.seq,
        turn: 1,
        lastEventTime: tool.time,
        recentToolCalls: [{ name: 'read', argumentsDigest: createHash('sha256').update('{"input":"private text"}').digest('hex'), timestamp: tool.time }],
        externalSendCount: 0,
      }],
    })
    const cancel = vi.fn()
    ctx.provide('agents', { get: () => ({ session, status: 'running', cancel }) } as never)
    session.append('step/end', { turn: 1, step: 1 })
    const previous = { sessionId: session.id, turnId: turn.turnId, lastEventSeq: turn.lastEventSeq }
    await expect(client.cancelTurn(previous)).resolves.toEqual({ accepted: false })
    expect(cancel).not.toHaveBeenCalled()
    const [latest] = await client.queryActiveTurns()
    if (latest === undefined) throw new Error('missing updated turn observation')
    await expect(client.cancelTurn({ ...previous, lastEventSeq: latest.lastEventSeq })).resolves.toEqual({ accepted: true })
    expect(cancel).toHaveBeenCalledOnce()
    await expect(transport.call('session/read', {})).rejects.toThrow('HTTP 401')
    await expect(transport.call('watchdog/notRegistered', {})).rejects.toThrow('HTTP 401')
    await expect(transport.call('watchdog/cancelTurn', {})).resolves.toMatchObject({ ok: false })
    await expect(transport.call('watchdog/queryBudgetRates', { request: { windowMinutes: 1500 } }))
      .resolves.toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
    await expect(client.cancelTurn({ sessionId: '', turnId: turn.turnId, lastEventSeq: turn.lastEventSeq }))
      .rejects.toMatchObject({ code: 'WATCHDOG_TRANSPORT_FAILED' })
    const ownerUrl = new URL(ctx.connection.authenticatedUrl(url))
    let ownerCookie: string | undefined
    ctx.connection.authorizeIndex({
      method: 'GET', url: `${ownerUrl.pathname}${ownerUrl.search}`, headers: { host: ownerUrl.host },
    }, {
      writeHead(_status, headers) { ownerCookie = headers?.['set-cookie']?.split(';', 1)[0] },
      end() {},
    })
    if (ownerCookie === undefined) throw new Error('missing owner fixture cookie')
    await expect(fetch(`${url}/api/watchdog/heartbeat`, { method: 'POST', headers: { cookie: ownerCookie } }))
      .resolves.toMatchObject({ status: 401 })
    await expect(fetch(`${url}/api/watchdog/heartbeat?unexpected=1`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
    })).resolves.toMatchObject({ status: 404 })
    await expect(fetch(`${url}/api/watchdog/heartbeat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, origin: 'https://untrusted.example' },
    })).resolves.toMatchObject({ status: 403 })
    await expect(fetch(`${url}/api/watchdog/heartbeat`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'test', method: 'session/read', payload: { args: {} } }),
    }).then(response => response.json())).resolves.toMatchObject({
      result: { ok: false, error: { code: 'gateway/bad-request' } },
    })

    await watchdog.dispose()
    await expect(client.heartbeat()).rejects.toMatchObject({ code: 'WATCHDOG_TRANSPORT_FAILED' })
  })

  it('rejects negative zero in an otherwise valid cancellation request', async () => {
    const { ctx, clock, url } = await mount()
    await ctx.plugin(watchdogPlugin(clock), Config({}))
    const session = ctx.sessions.create()
    session.append('turn/start', { turn: 1 })
    const [observed] = await ctx.watchdog.queryActiveTurns()
    if (observed === undefined) throw new Error('missing live turn')
    const cancel = vi.fn()
    ctx.provide('agents', { get: () => ({ session, status: 'running', cancel }) } as never)
    const body = JSON.stringify({
      type: 'client-request', rpcId: 'negative-zero', method: 'watchdog/cancelTurn',
      payload: { args: { request: { sessionId: session.id, turnId: observed.turnId, lastEventSeq: 0 } } },
    }).replace('"lastEventSeq":0', '"lastEventSeq":-0')
    const response = await fetch(`${url}/api/watchdog/cancelTurn`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body,
    })
    await expect(response.json()).resolves.toMatchObject({
      result: { ok: false, error: { code: 'gateway/bad-request' } },
    })
    expect(cancel).not.toHaveBeenCalled()
  })

  it('uses the exact resident binding to dispatch a cap, attributes forks to the bound resident, and excludes ordinary Sessions', async () => {
    const { ctx, clock, url } = await mount()
    const domain = await ctx.storageDomain.open(residentDomainSpec)
    ctx.effect(() => () => domain.close())
    const residentScope = ctx.plugin({
      apply(owner: Context) { new ResidentMemoryProvider(owner, domain, () => undefined, () => false) },
    })
    await residentScope
    const provider = ctx.residentMemory
    const session = ctx.sessions.create()
    const ordinary = ctx.sessions.create()
    const fork = ctx.sessions.fork(session)
    const residentId = ResidentId('watchdog-owner')
    await domain.table('residents').put(residentId, {
      id: residentId, name: 'Owner', state: 'active', charterRevision: 1, createdAt: START,
    })
    await domain.table('resident_thread').put(session.id, {
      residentId, sessionId: session.id, topicKey: TopicKey('main'), kind: 'main', state: 'open', lastActivityAt: START,
    })
    await ctx.plugin(watchdogPlugin(clock), Config({ externalSendTools: ['send'] }))
    for (const candidate of [session, ordinary, fork]) candidate.append('turn/start', { turn: 1 })
    for (const id of ['a', 'b']) {
      session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId(id), name: 'send', arguments: '{}' })
    }

    const client = createWatchdogHostClient({ url, token: TOKEN, timeoutMs: 2000 })
    const observations = await client.queryActiveTurns()
    expect(observations.map(turn => [turn.sessionId, turn.residentId])).toEqual([
      [session.id, residentId], [ordinary.id, undefined], [fork.id, residentId],
    ])
    expect(observations.map(turn => turn.residentSessionId)).toEqual([undefined, undefined, session.id])
    let residentState: 'active' | 'archived' | undefined = 'active'
    ctx.provide('residents', { get: () => residentState === undefined ? undefined : { state: residentState } } as never)
    const runner = new WatchdogRunner(client, {
      clock, checkIntervalMs: 1000, hostHeartbeatTimeoutSeconds: 60, stuckTurnMinutes: 30,
      loopRepeatThreshold: 10, breakerWindowMinutes: 15, externalSendRateLimit: 1,
      restartOnHeartbeatTimeout: false, onIncident: vi.fn(), onError: vi.fn(), onRestartRequested: vi.fn(),
    })
    const clamp = vi.spyOn(client, 'lowerAutonomy')
    const cancel = vi.spyOn(client, 'cancelTurn')
    await expect(runner.tick()).resolves.toMatchObject([{
      rule: 'external-send-rate', action: 'notify', target: residentId,
    }])
    expect(clamp).toHaveBeenCalledWith({ residentId, toLevel: 1, reason: 'Watchdog: external-send-rate' })
    expect(cancel).not.toHaveBeenCalled()
    expect(ctx.watchdog.loweredAutonomy(residentId)).toBe(1)

    const resolveOwner = provider.residentOf.bind(provider)
    vi.spyOn(provider, 'residentOf').mockImplementationOnce(async (id) => {
      const owner = await resolveOwner(id)
      session.append('step/end', { turn: 1, step: 1 })
      return owner
    })
    expect((await client.queryActiveTurns()).map(turn => turn.sessionId)).toEqual([ordinary.id, fork.id])

    vi.spyOn(provider, 'residentOf').mockImplementationOnce(async (id) => {
      const owner = await resolveOwner(id)
      residentState = 'archived'
      return owner
    })
    expect((await client.queryActiveTurns()).every(turn => turn.residentId === undefined)).toBe(true)
    residentState = undefined
    expect((await client.queryActiveTurns()).every(turn => turn.residentId === undefined)).toBe(true)
    residentState = 'active'
    vi.spyOn(provider, 'residentOf').mockImplementationOnce(async (id) => {
      const owner = await resolveOwner(id)
      await residentScope.dispose()
      return owner
    })
    expect((await client.queryActiveTurns()).every(turn => turn.residentId === undefined)).toBe(true)
  })

  it('reads only the requested resident’s bounded Duty ledger over the exact watchdog endpoint', async () => {
    const { ctx, clock, url } = await mount()
    const domain = await ctx.storageDomain.open(dutyDomainSpec)
    ctx.effect(() => () => domain.close())
    ctx.provide('duties', new DutyServiceImpl(ctx, domain, {} as never, {
      clock, globalDailyActivationCap: 10, directMessagesPerDay: 200, automationRunsPerDay: 100,
      maxConcurrentThreads: 1, memoryRecallLimit: 1, memoryRecallBudgetMs: 1_000, ledgerRetentionDays: 1,
      triggerLimits: () => false,
    }))
    const residentId = ResidentId('ledger-resident')
    const seed = async (id: string, owner: ResidentId, occurredAt: number, cost?: number, route?: 'direct-message'): Promise<void> => {
      const eventId = TriggerEventId(id)
      const record: DutyLedgerRecord = {
        id, eventId, residentId: owner, occurredAt, createdAt: occurredAt,
        stageOutcomes: { route: { status: 'drop', detail: 'private stage text' } },
        timings: { receivedAt: occurredAt, completedAt: occurredAt, durationMs: 0 },
        decision: { decision: 'dropped', eventId, reason: 'triage-noop', message: 'private decision text', ...route === undefined ? {} : { route } },
        triageRef: 'private-session-reference',
        cost,
      }
      await domain.table('ledger').put(id, record)
    }
    await seed('latest', residentId, START - 1)
    await seed('measured', residentId, START - 2, 0)
    await seed('direct', residentId, START - 3, undefined, 'direct-message')
    await seed('other-resident', ResidentId('other'), START - 1, 25)
    await seed('before-window', residentId, START - 60_001, 30)
    await seed('after-window', residentId, START + 1, 35)
    await ctx.plugin(watchdogPlugin(clock), Config({}))
    const client = createWatchdogHostClient({ url, token: TOKEN, timeoutMs: 2000 })
    const request = { residentId, windowMinutes: 1, limit: 3 }
    const expectedRecords = [
      { occurredAt: START - 1, outcome: 'dropped', costUsd: null },
      { occurredAt: START - 2, outcome: 'dropped', costUsd: 0 },
      { occurredAt: START - 3, outcome: 'dropped', costUsd: null },
    ]
    await expect(client.queryDutyLedger(request)).resolves.toEqual({ records: expectedRecords, truncated: false })
    await expect(client.queryDutyLedger({ ...request, limit: 1 }))
      .resolves.toEqual({ records: expectedRecords.slice(0, 1), truncated: true })

    const transport = createHostUnaryClient({ url, authorization: `Bearer ${TOKEN}`, timeoutMs: 2000 })
    await expect(transport.call('watchdog/queryDutyLedger', { request })).resolves.toEqual({
      ok: true, value: { records: expectedRecords, truncated: false },
    })
    for (const invalid of [
      { ...request, residentId: '' }, { ...request, windowMinutes: 0 }, { ...request, windowMinutes: 1441 },
      { ...request, limit: 0 }, { ...request, limit: 101 }, { ...request, limit: 1.5 },
      { ...request, query: 'arbitrary-filter' },
    ]) {
      await expect(transport.call('watchdog/queryDutyLedger', { request: invalid }))
        .resolves.toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
    }
    await expect(transport.call('duty/ledger', { request })).rejects.toThrow('HTTP 401')
    await expect(ctx.typertGateway.invoke({
      namespace: 'watchdog', method: 'queryDutyLedger', args: { request }, peer: ctx.connection.browserPeer,
    })).rejects.toMatchObject({ code: 'remote-access/denied' })
  })

  it('refuses expired credentials without withdrawing ordinary Host access', async () => {
    const { ctx, clock, url } = await mount()
    await ctx.plugin(watchdogPlugin(clock), Config({}))
    const transport = createHostUnaryClient({ url, authorization: `Bearer ${TOKEN}`, timeoutMs: 2000 })
    await expect(transport.call('watchdog/heartbeat', {})).resolves.toMatchObject({ ok: true })
    await clock.advance(EXPIRY - START)
    await expect(transport.call('watchdog/heartbeat', {})).rejects.toThrow('HTTP 401')
    expect(ctx.connection.browserPeer.signal.aborted).toBe(false)
  })

  it('withholds a SessionQuery observation if the credential expires during the read', async () => {
    const { ctx, clock, url } = await mount()
    await ctx.plugin(watchdogPlugin(clock), Config({}))
    const session = ctx.sessions.create()
    session.append('turn/start', { turn: 1 })
    const read = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementationOnce(async (sessionId, options) => {
      const observation = await read(sessionId, options)
      entered.resolve(undefined)
      await release.promise
      return observation
    })
    const transport = createHostUnaryClient({ url, authorization: `Bearer ${TOKEN}`, timeoutMs: 2000 })
    const result = transport.call('watchdog/queryActiveTurns', {})
    try {
      await entered.promise
      await clock.advance(EXPIRY - START)
    } finally {
      release.resolve(undefined)
    }
    await expect(result).resolves.toMatchObject({ ok: false, error: { code: 'gateway/cancelled' } })
  })

  it('rechecks expiry after HTTP admission even when the expiry timer has not run', async () => {
    const host = await mount()
    const { ctx, clock, url } = host
    let now = START
    await ctx.plugin(watchdogPlugin(Object.assign(Object.create(clock) as typeof clock, { now: () => new Date(now) })), Config({}))
    const body = JSON.stringify({
      type: 'client-request', rpcId: 'race', method: 'watchdog/freezeThread',
      payload: { args: { request: { threadId: 'must-not-freeze' } } },
    })
    const entered = host.nextRequest()
    const response = Promise.withResolvers<unknown>()
    const pending = request(`${url}/api/watchdog/freezeThread`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    }, (res) => {
      let buffer = ''
      res.on('data', (chunk: Buffer) => { buffer += chunk.toString() })
      res.on('end', () => { response.resolve(JSON.parse(buffer)) })
      res.on('error', response.reject)
    })
    pending.on('error', response.reject)
    pending.flushHeaders()
    try {
      await entered
      now = EXPIRY
      pending.end(body)
      await expect(response.promise).resolves.toMatchObject({
        result: { ok: false, error: { code: 'gateway/cancelled' } },
      })
      expect(ctx.watchdog.isThreadFrozen('must-not-freeze')).toBe(false)
    } finally {
      pending.destroy()
    }
  })

  it('rejects an unscoped controller invocation before consulting the Host service', async () => {
    const { ctx, service } = await hostHarness()
    contexts.push(ctx)
    ctx.provide('typert', { gateway: { register: vi.fn() } } as never)
    const isWatchdogPeer = vi.fn(() => true)
    const controller = new WatchdogHostController(ctx, service, isWatchdogPeer)
    await expect(controller.heartbeat()).rejects.toMatchObject({ code: 'remote-access/denied' })
    expect(isWatchdogPeer).not.toHaveBeenCalled()
  })

  it('declines a correlated but malformed Host result', async () => {
    const client = createWatchdogHostClient({ url: 'http://127.0.0.1:3080', token: TOKEN, timeoutMs: 2000 })
    vi.stubGlobal('fetch', vi.fn(async (_url: URL, init: RequestInit) => {
      const message = JSON.parse(typeof init.body === 'string' ? init.body : '') as { rpcId: string }
      return Response.json({
        type: 'server-response', rpcId: message.rpcId, result: { ok: true, value: { alive: 'yes' } },
      })
    }))
    try {
      await expect(client.heartbeat()).rejects.toThrow('Host answered with an unexpected result')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rejects a credential name that ordinary subprocesses could inherit', async () => {
    const tokenEnv = 'WATCHDOG_FIXTURE_CREDENTIAL'
    expect(() => Config({ tokenEnv })).toThrow(/ORSUS_WATCHDOG_/)
    const { ctx, clock } = await mount()
    const plugin = createWatchdogPlugin({ clock, env: { [tokenEnv]: TOKEN } })
    await expect(plugin.apply(ctx, Object.assign(Config({}), { tokenEnv }))).rejects.toThrow(/ORSUS_WATCHDOG_/)
  })

  it('loads through its normal Host entry using the configured environment', async () => {
    const { ctx, url } = await mount()
    vi.stubEnv('ORSUS_WATCHDOG_FIXTURE_CREDENTIAL', TOKEN)
    vi.stubEnv('WATCHDOG_FIXTURE_EXPIRY', String(Date.now() + 60_000))
    await ctx.plugin({ inject, apply }, Config({
      tokenEnv: 'ORSUS_WATCHDOG_FIXTURE_CREDENTIAL', tokenExpiresAtEnv: 'WATCHDOG_FIXTURE_EXPIRY',
    }))
    const client = createWatchdogHostClient({ url, token: TOKEN, timeoutMs: 2000 })
    await expect(client.heartbeat()).resolves.toMatchObject({ alive: true })
  })

  it('refuses missing tokens and nonfuture expiry at load', async () => {
    const { ctx, clock } = await mount()
    await expect(createWatchdogPlugin({ clock, env: {} }).apply(ctx, Config({}))).rejects.toThrow('32 random bytes')
    await expect(watchdogPlugin(clock, START).apply(ctx, Config({}))).rejects.toThrow('future Unix timestamp')
  })
})
