import { describe, expect, it, vi, onTestFinished } from 'vitest'
import { SessionId, SessionSeq } from '@moonweaveai/dsh-session'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import { ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { WatchdogIncidentId, WatchdogTurnId } from '../src/types.ts'
import { START, hostHarness } from './harness.ts'

function resident(id: string, dailyCostLimitUsd?: number): ResidentView {
  return { id: ResidentId(id), charter: { budget: { dailyCostLimitUsd } } } as ResidentView
}

describe('WatchdogHostServiceImpl', () => {
  it('returns a bounded redacted Duty ledger and distinguishes missing Duty from an empty ledger', async () => {
    const { ctx, service, domain } = await hostHarness()
    onTestFinished(async () => { await service.dispose(); await domain.close(); await ctx.fiber.dispose() })
    const request = { residentId: ResidentId('ada'), windowMinutes: 1, limit: 2 }
    expect(await service.queryDutyLedger(request)).toBeNull()
    const ledger = vi.fn(async () => [
      { occurredAt: START, cost: undefined, decision: { decision: 'dropped' } },
      { occurredAt: START - 1, cost: 0, decision: { decision: 'admitted' } },
      { occurredAt: START - 2, cost: 1, decision: { decision: 'admitted' } },
    ])
    ctx.provide('duties', { ledger } as never)
    expect(await service.queryDutyLedger(request)).toEqual({ records: [
      { occurredAt: START, costUsd: null, outcome: 'dropped' },
      { occurredAt: START - 1, costUsd: 0, outcome: 'admitted' },
    ], truncated: true })
    expect(ledger).toHaveBeenCalledWith(request.residentId, {
      since: new Date(START - 60_000), until: new Date(START), limit: 3, directMessages: true,
    })
    ledger.mockResolvedValueOnce([])
    expect(await service.queryDutyLedger(request)).toEqual({ records: [], truncated: false })
  })

  it('answers heartbeat with the Host clock', async () => {
    const { service } = await hostHarness()
    expect(await service.heartbeat()).toEqual({ alive: true, timestamp: START })
  })

  it('reports turns from Session events and drops them at turn end or disposal', async () => {
    const { ctx, service } = await hostHarness()
    const session = ctx.sessions.create()
    session.append('turn/start', { turn: 1 })
    session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('c'), name: 'send_email', arguments: '{}' })
    const tail = session.append('step/end', { turn: 1, step: 1 })
    const snapshotEvents = vi.spyOn(session, 'snapshotEvents')
    const read = vi.spyOn(ctx.sessionQuery, 'observeSession')
    const [turn] = await service.queryActiveTurns()
    expect(turn).toMatchObject({ sessionId: session.id, turn: 1, externalSendCount: 1, lastEventTime: tail.time })
    expect(read).toHaveBeenCalledWith(session.id, { projectionMode: 'none' })
    expect(snapshotEvents).not.toHaveBeenCalled()

    const prepared = ctx.sessions.prepare(SessionId('gone'))
    const detach = ctx.sessions.enter(prepared)
    ctx.sessions.announce(prepared)
    prepared.append('turn/start', { turn: 3 })
    expect(await service.queryActiveTurns()).toHaveLength(2)
    detach()
    expect((await service.queryActiveTurns()).map(item => item.sessionId)).toEqual([session.id])

    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(await service.queryActiveTurns()).toEqual([])
  })

  it('drops replaced and ended observations while the SessionQuery read is pending', async () => {
    const { ctx, service } = await hostHarness()
    const first = ctx.sessions.create()
    const second = ctx.sessions.create()
    first.append('turn/start', { turn: 1 })
    second.append('turn/start', { turn: 1 })
    const read = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementationOnce(async (sessionId, options) => {
      const snapshot = await read(sessionId, options)
      first.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      first.append('turn/start', { turn: 2 })
      second.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      return snapshot
    })
    expect(await service.queryActiveTurns()).toEqual([])
    expect(await service.queryActiveTurns()).toMatchObject([{ sessionId: first.id, turn: 2 }])
  })

  it('drops same-turn progress during observation and refuses cancellation after more progress', async () => {
    const { ctx, service } = await hostHarness()
    const session = ctx.sessions.create()
    const cancel = vi.fn()
    ctx.provide('agents', { get: () => ({ cancel, session, status: 'running' }) } as never)
    session.append('turn/start', { turn: 1 })
    const read = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementationOnce(async (sessionId, options) => {
      const cut = await read(sessionId, options)
      session.append('step/start', { turn: 1, step: 1 })
      return cut
    })
    await expect(service.queryActiveTurns()).resolves.toEqual([])
    const [observed] = await service.queryActiveTurns()
    if (observed === undefined) throw new Error('missing current observation')
    const progress = session.append('step/end', { turn: 1, step: 1 })
    const stale = { sessionId: session.id, turnId: observed.turnId, lastEventSeq: observed.lastEventSeq }
    await expect(service.cancelTurn(stale)).resolves.toEqual({ accepted: false })
    expect(cancel).not.toHaveBeenCalled()
    await expect(service.queryActiveTurns()).resolves.toMatchObject([{ turnId: observed.turnId, lastEventSeq: progress.seq }])
    await expect(service.cancelTurn({ ...stale, lastEventSeq: progress.seq })).resolves.toEqual({ accepted: true })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('rejects a query cut for a different event or a prepared Session', async () => {
    const { ctx, service } = await hostHarness()
    const session = ctx.sessions.create()
    session.append('turn/start', { turn: 1 })
    const read = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    vi.spyOn(ctx.sessionQuery, 'observeSession')
      .mockImplementationOnce(async (sessionId, options) => {
        session.append('step/start', { turn: 1, step: 1 })
        return read(sessionId, options)
      })
      .mockImplementationOnce(async (sessionId, options) => {
        const cut = await read(sessionId, options)
        return Object.create(cut, { source: { value: 'prepared' } }) as typeof cut
      })
    await expect(service.queryActiveTurns()).resolves.toEqual([])
    await expect(service.queryActiveTurns()).resolves.toEqual([])
    await expect(service.queryActiveTurns()).resolves.toHaveLength(1)
  })

  it('contains a lost Session read and isolates a failing read to its own Session', async () => {
    const { ctx, service } = await hostHarness()
    const healthy = ctx.sessions.create()
    healthy.append('turn/start', { turn: 1 })
    const session = ctx.sessions.prepare(SessionId('detaching'))
    const detach = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    session.append('turn/start', { turn: 1 })
    const read = ctx.sessionQuery.observeSession.bind(ctx.sessionQuery)
    const error = new Error('fixture read failure')
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    let lose = false
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockImplementation(async (sessionId, options) => {
      if (sessionId === healthy.id) return read(sessionId, options)
      if (lose) detach()
      throw error
    })
    await expect(service.queryActiveTurns()).resolves.toMatchObject([{ sessionId: healthy.id }])
    expect(warn).toHaveBeenCalledWith(expect.any(String), { session: 'detaching', error })
    lose = true
    warn.mockClear()
    await expect(service.queryActiveTurns()).resolves.toMatchObject([{ sessionId: healthy.id }])
    expect(warn).not.toHaveBeenCalled()
  })

  it('sums ledger cost in the window for residents with a daily cost budget', async () => {
    const { ctx, service } = await hostHarness()
    expect(await service.queryBudgetRates({ windowMinutes: 15 })).toEqual([])
    const ledger = vi.fn(async () => [{ cost: 0.5 }, { cost: undefined }, { cost: 1.5 }])
    ctx.provide('residents', { list: () => [resident('r1', 96), resident('r2')] } as never)
    expect(await service.queryBudgetRates({ windowMinutes: 15 })).toEqual([])
    ctx.provide('duties', { ledger } as never)
    expect(await service.queryBudgetRates({ windowMinutes: 15 })).toEqual([
      { residentId: ResidentId('r1'), spendInWindow: 2, unmeasuredRecords: 1, truncated: false, dailyBudget: 96 },
    ])
    expect(ledger).toHaveBeenCalledWith(ResidentId('r1'), { since: new Date(START - 15 * 60_000), until: new Date(START), limit: 101, directMessages: true })
  })

  it('distinguishes a fully unmeasured window, a complete empty window, and a truncated subtotal', async () => {
    const { ctx, service } = await hostHarness()
    ctx.provide('residents', { list: () => [resident('unknown', 96), resident('empty', 96), resident('busy', 96)] } as never)
    ctx.provide('duties', { ledger: async (id: ResidentId) => {
      if (id === 'unknown') return [{ cost: undefined }]
      if (id === 'empty') return []
      return Array.from({ length: 101 }, () => ({ cost: 1 }))
    } } as never)
    expect(await service.queryBudgetRates({ windowMinutes: 15 })).toEqual([
      { residentId: 'unknown', spendInWindow: null, unmeasuredRecords: 1, truncated: false, dailyBudget: 96 },
      { residentId: 'empty', spendInWindow: 0, unmeasuredRecords: 0, truncated: false, dailyBudget: 96 },
      { residentId: 'busy', spendInWindow: 100, unmeasuredRecords: 0, truncated: true, dailyBudget: 96 },
    ])
  })

  it('only cancels the exact observed turn and preserves its inbox', async () => {
    const { ctx, service } = await hostHarness()
    const unknown = WatchdogTurnId('unknown')
    expect(await service.cancelTurn({ sessionId: 'missing', turnId: unknown, lastEventSeq: SessionSeq(0) })).toEqual({ accepted: false })
    const session = ctx.sessions.create()
    const cancel = vi.fn()
    ctx.provide('agents', { get: () => ({ cancel, session, status: 'running' }) } as never)
    session.append('turn/start', { turn: 1 })
    const [first] = await service.queryActiveTurns()
    if (first === undefined) throw new Error('missing first observed turn')
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 2 })
    const [replacement] = await service.queryActiveTurns()
    if (replacement === undefined) throw new Error('missing replacement turn')

    await expect(service.cancelTurn({
      sessionId: session.id, turnId: first.turnId, lastEventSeq: first.lastEventSeq,
    })).resolves.toEqual({ accepted: false })
    expect(cancel).not.toHaveBeenCalled()
    await expect(service.cancelTurn({
      sessionId: session.id, turnId: replacement.turnId, lastEventSeq: replacement.lastEventSeq, reason: 'stuck',
    })).resolves.toEqual({ accepted: true })
    expect(cancel).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
  })

  it('records frozen threads durably and announces them', async () => {
    const { ctx, service } = await hostHarness()
    const heard = vi.fn()
    ctx.on('watchdog/thread-frozen', heard)
    expect(service.isThreadFrozen('t')).toBe(false)
    expect(await service.freezeThread({ threadId: 't' })).toEqual({ recorded: true, enforced: false })
    expect(service.isThreadFrozen('t')).toBe(true)
    expect(heard).toHaveBeenCalledWith('t', 'frozen by watchdog')
    await service.freezeThread({ threadId: 'u', reason: 'loop' })
    expect(heard).toHaveBeenLastCalledWith('u', 'loop')
  })

  it('pauses admissions through the duty service as the watchdog actor', async () => {
    const { ctx, service } = await hostHarness()
    expect(await service.pauseAdmissions({ target: ResidentId('r') })).toEqual({ accepted: false })
    const pause = vi.fn(async () => {})
    ctx.provide('duties', { pause } as never)
    expect(await service.pauseAdmissions({ target: ResidentId('r') })).toEqual({ accepted: true })
    expect(pause).toHaveBeenCalledWith('r', 'paused by watchdog', { kind: 'agent', resident: ResidentId('watchdog') })
    await service.pauseAdmissions({ target: ResidentId('r'), reason: 'spend' })
    expect(pause).toHaveBeenLastCalledWith('r', 'spend', { kind: 'agent', resident: ResidentId('watchdog') })
  })

  it('clamps autonomy to level 1, durably and with an announcement', async () => {
    const { ctx, service } = await hostHarness()
    const heard = vi.fn()
    ctx.on('watchdog/autonomy-lowered', heard)
    const id = ResidentId('r')
    expect(service.loweredAutonomy(id)).toBeUndefined()
    expect(await service.lowerAutonomy({ residentId: id })).toEqual({ recorded: true, enforced: false })
    expect(service.loweredAutonomy(id)).toBe(1)
    expect(heard).toHaveBeenCalledWith(id, 'autonomy lowered by watchdog')
    await service.lowerAutonomy({ residentId: id, toLevel: 1, reason: 'sends' })
    expect(heard).toHaveBeenLastCalledWith(id, 'sends')
  })

  it('acknowledges a stored incident as recorded, not delivered', async () => {
    const { service } = await hostHarness()
    await expect(service.notify({ item: { title: 'a', body: 'b', kind: 'alert' } }))
      .resolves.toMatchObject({ recorded: true, enforced: false })
  })

  it('persists incidents oldest first and emits the alert with the incident id', async () => {
    const { ctx, clock, service } = await hostHarness()
    const alerts = vi.fn()
    ctx.on('watchdog/alert', alerts)
    const first = await service.notify({ item: { title: 'a', body: 'b', kind: 'alert', rule: 'turn-stuck', action: 'cancel-turn', evidence: { n: 1 }, target: 's' } })
    await clock.advance(10)
    const explicit = WatchdogIncidentId('fixed')
    await service.notify({ item: { title: 'c', body: 'd', kind: 'info', incidentId: explicit, createdAt: START - 5 } })
    expect(service.listIncidents().map(incident => incident.id)).toEqual([explicit, first.incidentId])
    const incident = service.listIncidents()[1]
    expect(incident).toMatchObject({ rule: 'turn-stuck', action: 'cancel-turn', target: 's', createdAt: START })
    expect(incident?.evidence).toMatchObject({ title: 'a', n: 1 })
    expect(service.listIncidents()[0]).toMatchObject({ rule: 'manual-alert', action: 'notify' })
    expect(alerts).toHaveBeenCalledTimes(2)
    expect(alerts.mock.calls[0]?.[0]).toMatchObject({ incidentId: first.incidentId })
  })

  it('fails the notify call when the incident cannot be stored', async () => {
    const { domain, service } = await hostHarness()
    await domain.close()
    await expect(service.notify({ item: { title: 'a', body: 'b', kind: 'alert' } })).rejects.toThrow()
  })
})
