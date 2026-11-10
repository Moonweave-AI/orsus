import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@moonweaveai/dsh-session'
import { ToolCallId } from '@moonweaveai/dsh-llm'
import { ResidentId, type ResidentView } from '@moonweaveai/dsh-experimental-resident/types'
import { WatchdogIncidentId, WatchdogTurnId } from '../src/types.ts'
import { START, hostHarness } from './harness.ts'

function resident(id: string, dailyCostLimitUsd?: number): ResidentView {
  return { id: ResidentId(id), charter: { budget: { dailyCostLimitUsd } } } as ResidentView
}

describe('WatchdogHostServiceImpl', () => {
  it('answers heartbeat with the Host clock', async () => {
    const { service } = await hostHarness()
    expect(await service.heartbeat()).toEqual({ alive: true, timestamp: START })
  })

  it('reports turns from Session events and drops them at turn end or disposal', async () => {
    const { ctx, service } = await hostHarness()
    const session = ctx.sessions.create()
    session.append('turn/start', { turn: 1 })
    session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('c'), name: 'send_email', arguments: '{}' })
    const [turn] = await service.queryActiveTurns()
    expect(turn).toMatchObject({ sessionId: session.id, turn: 1, externalSendCount: 1 })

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

  it('sums ledger cost in the window for residents with a daily cost budget', async () => {
    const { ctx, service } = await hostHarness()
    expect(await service.queryBudgetRates({ windowMinutes: 15 })).toEqual([])
    const ledger = vi.fn(async () => [{ cost: 0.5 }, { cost: undefined }, { cost: 1.5 }])
    ctx.provide('residents', { list: () => [resident('r1', 96), resident('r2')] } as never)
    expect(await service.queryBudgetRates({ windowMinutes: 15 })).toEqual([])
    ctx.provide('duties', { ledger } as never)
    expect(await service.queryBudgetRates({ windowMinutes: 15 })).toEqual([
      { residentId: ResidentId('r1'), spendInWindow: 2, dailyBudget: 96 },
    ])
    expect(ledger).toHaveBeenCalledWith(ResidentId('r1'), { since: new Date(START - 15 * 60_000) })
  })

  it('only cancels the exact observed turn and preserves its inbox', async () => {
    const { ctx, service } = await hostHarness()
    const unknown = WatchdogTurnId('unknown')
    expect(await service.cancelTurn({ sessionId: 'missing', turnId: unknown })).toEqual({ accepted: false })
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

    expect(await service.cancelTurn({ sessionId: session.id, turnId: first.turnId })).toEqual({ accepted: false })
    expect(cancel).not.toHaveBeenCalled()
    expect(await service.cancelTurn({ sessionId: session.id, turnId: replacement.turnId, reason: 'stuck' })).toEqual({ accepted: true })
    expect(cancel).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
  })

  it('records frozen threads durably and announces them', async () => {
    const { ctx, service } = await hostHarness()
    const heard = vi.fn()
    ctx.on('watchdog/thread-frozen', heard)
    expect(service.isThreadFrozen('t')).toBe(false)
    expect(await service.freezeThread({ threadId: 't' })).toEqual({ accepted: true })
    expect(service.isThreadFrozen('t')).toBe(true)
    expect(heard).toHaveBeenCalledWith('t', 'frozen by watchdog')
    await service.freezeThread({ threadId: 'u', reason: 'loop' })
    expect(heard).toHaveBeenLastCalledWith('u', 'loop')
  })

  it('pauses admissions through the duty service as the watchdog actor', async () => {
    const { ctx, service } = await hostHarness()
    expect(await service.pauseAdmissions({ target: 'all' })).toEqual({ accepted: false })
    const pause = vi.fn(async () => {})
    ctx.provide('duties', { pause } as never)
    expect(await service.pauseAdmissions({ target: 'all' })).toEqual({ accepted: true })
    expect(pause).toHaveBeenCalledWith('all', 'paused by watchdog', { kind: 'agent', resident: ResidentId('watchdog') })
    await service.pauseAdmissions({ target: ResidentId('r'), reason: 'spend' })
    expect(pause).toHaveBeenLastCalledWith('r', 'spend', { kind: 'agent', resident: ResidentId('watchdog') })
  })

  it('clamps autonomy to level 1, durably and with an announcement', async () => {
    const { ctx, service } = await hostHarness()
    const heard = vi.fn()
    ctx.on('watchdog/autonomy-lowered', heard)
    const id = ResidentId('r')
    expect(service.loweredAutonomy(id)).toBeUndefined()
    expect(await service.lowerAutonomy({ residentId: id })).toEqual({ accepted: true, level: 1 })
    expect(service.loweredAutonomy(id)).toBe(1)
    expect(heard).toHaveBeenCalledWith(id, 'autonomy lowered by watchdog')
    await service.lowerAutonomy({ residentId: id, toLevel: 1, reason: 'sends' })
    expect(heard).toHaveBeenLastCalledWith(id, 'sends')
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
