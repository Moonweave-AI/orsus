import { describe, expect, it, vi } from 'vitest'
import { SessionSeq } from '@moonweaveai/dsh-session'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { WatchdogRunner, type WatchdogRunnerOptions } from '../src/runner.ts'
import { WatchdogIncidentId, WatchdogTurnId, type ActiveTurnInfo, type NotifyParams, type ObservedToolCall, type ResidentSpendRate, type WatchdogHostClient } from '../src/types.ts'

const START = 1_700_000_000_000
const MIN = 60_000

function call(name = 'read', argumentsDigest = 'd'): ObservedToolCall {
  return { name, argumentsDigest, timestamp: START }
}

function setup(overrides: Partial<WatchdogRunnerOptions> = {}) {
  const clock = createFakeClock(new Date(START))
  const state = {
    turns: [] as ActiveTurnInfo[],
    rates: [] as ResidentSpendRate[],
    alive: true,
  }
  const client = {
    heartbeat: vi.fn(async () => {
      if (!state.alive) throw new Error('down')
      return { alive: true, timestamp: clock.now().getTime() }
    }),
    queryActiveTurns: vi.fn(async () => state.turns),
    queryDutyLedger: vi.fn(async () => null),
    queryBudgetRates: vi.fn(async () => state.rates),
    cancelTurn: vi.fn(async () => ({ accepted: true })),
    freezeThread: vi.fn(async () => ({ recorded: true as const, enforced: false as const })),
    pauseAdmissions: vi.fn(async () => ({ accepted: true })),
    lowerAutonomy: vi.fn(async () => ({ recorded: true as const, enforced: false as const })),
    notify: vi.fn(async (_params: NotifyParams) => ({ recorded: true as const, enforced: false as const, incidentId: WatchdogIncidentId('i') })),
  } satisfies WatchdogHostClient
  const onIncident = vi.fn()
  const onError = vi.fn()
  const onRestartRequested = vi.fn()
  const runner = new WatchdogRunner(client, {
    hostHeartbeatTimeoutSeconds: 60,
    stuckTurnMinutes: 30,
    loopRepeatThreshold: 4,
    breakerWindowMinutes: 15,
    externalSendRateLimit: 5,
    checkIntervalMs: 1000,
    restartOnHeartbeatTimeout: false,
    clock,
    onIncident,
    onError,
    onRestartRequested,
    ...overrides,
  })
  return { clock, state, client, runner, onIncident, onError, onRestartRequested }
}

describe('WatchdogRunner liveness', () => {
  it('stays quiet while the Host answers', async () => {
    const { runner, client, onIncident } = setup()
    expect(await runner.tick()).toEqual([])
    expect(client.notify).not.toHaveBeenCalled()
    expect(onIncident).not.toHaveBeenCalled()
  })

  it('notifies once per outage after the timeout and recovers when the Host returns', async () => {
    const { runner, clock, state, client, onIncident, onError } = setup()
    state.alive = false
    await clock.advance(30_000)
    expect(await runner.tick()).toEqual([])
    await clock.advance(31_000)
    const tripped = await runner.tick()
    expect(tripped.map(result => result.rule)).toEqual(['host-heartbeat-missing'])
    expect(client.notify).toHaveBeenCalledTimes(1)
    expect(client.queryActiveTurns).not.toHaveBeenCalled()
    expect(onIncident).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalled()
    expect(await runner.tick()).toEqual([])
    expect(client.notify).toHaveBeenCalledTimes(1)

    state.alive = true
    expect(await runner.tick()).toEqual([])
    expect(client.queryActiveTurns).toHaveBeenCalled()
    state.alive = false
    await clock.advance(61_000)
    expect((await runner.tick()).map(result => result.rule)).toEqual(['host-heartbeat-missing'])
  })

  it('treats a heartbeat answer with alive false as an outage', async () => {
    const { runner, clock, client } = setup()
    client.heartbeat.mockResolvedValue({ alive: false, timestamp: 0 })
    await clock.advance(61_000)
    expect(await runner.tick()).toHaveLength(1)
  })

  it('requests a restart once per outage when configured, even if notify fails', async () => {
    const { runner, clock, state, client, onRestartRequested, onError } = setup({ restartOnHeartbeatTimeout: true })
    client.notify.mockRejectedValue(new Error('no inbox'))
    state.alive = false
    await clock.advance(61_000)
    await runner.tick()
    await runner.tick()
    expect(onRestartRequested).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'no inbox' }))
  })
})

describe('WatchdogRunner turns', () => {
  it('cancels a turn without events beyond the limit and records an incident once', async () => {
    const { runner, state, client, onIncident } = setup()
    state.turns = [
      { sessionId: 'stuck', turnId: WatchdogTurnId('stuck-2'), lastEventSeq: SessionSeq(1), turn: 2, lastEventTime: START - 31 * MIN },
      { sessionId: 'fresh', turnId: WatchdogTurnId('fresh-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START - MIN },
    ]
    const tripped = await runner.tick()
    expect(tripped.map(result => `${result.rule}:${result.target}`)).toEqual(['turn-stuck:stuck'])
    expect(client.cancelTurn).toHaveBeenCalledWith({ sessionId: 'stuck', turnId: WatchdogTurnId('stuck-2'), lastEventSeq: SessionSeq(1), reason: 'Watchdog: turn-stuck' })
    expect(client.notify.mock.calls[0]?.[0].item).toMatchObject({ rule: 'turn-stuck', action: 'cancel-turn', target: 'stuck', kind: 'alert' })
    expect(onIncident).toHaveBeenCalledTimes(1)

    expect(await runner.tick()).toEqual([])
    expect(client.cancelTurn).toHaveBeenCalledTimes(1)
    state.turns = []
    await runner.tick()
    state.turns = [{ sessionId: 'stuck', turnId: WatchdogTurnId('stuck-2'), lastEventSeq: SessionSeq(1), turn: 2, lastEventTime: START - 31 * MIN }]
    expect(await runner.tick()).toHaveLength(1)
  })

  it('cancels a turn that repeats one tool call with identical input', async () => {
    const { runner, state, client } = setup()
    state.turns = [{ sessionId: 'loop', turnId: WatchdogTurnId('loop-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START, recentToolCalls: [call(), call('other'), call(), call(), call()] }]
    const tripped = await runner.tick()
    expect(tripped.map(result => result.rule)).toEqual(['loop-repeat-threshold'])
    expect(client.cancelTurn).toHaveBeenCalledWith({ sessionId: 'loop', turnId: WatchdogTurnId('loop-1'), lastEventSeq: SessionSeq(1), reason: 'Watchdog: loop-repeat-threshold' })
    state.turns = [{ sessionId: 'varied', turnId: WatchdogTurnId('varied-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START, recentToolCalls: [call('a', '1'), call('a', '2'), call('a', '3'), call('a', '4')] }]
    expect(await runner.tick()).toEqual([])
  })

  it('retries a cancellation after a failed request', async () => {
    const { runner, state, client, onError, onIncident } = setup()
    state.turns = [{ sessionId: 'stuck', turnId: WatchdogTurnId('stuck-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START - 40 * MIN }]
    client.cancelTurn.mockRejectedValueOnce(new Error('timeout'))
    expect(await runner.tick()).toEqual([])
    expect(onIncident).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(await runner.tick()).toHaveLength(1)
  })

  it('retries a declined cancellation without recording it as an intervention', async () => {
    const { runner, state, client, onIncident } = setup()
    state.turns = [{ sessionId: 'stuck', turnId: WatchdogTurnId('stuck-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START - 40 * MIN }]
    client.cancelTurn.mockResolvedValueOnce({ accepted: false })
    expect(await runner.tick()).toEqual([])
    expect(onIncident).not.toHaveBeenCalled()
    expect(client.notify).not.toHaveBeenCalled()
    expect(await runner.tick()).toHaveLength(1)
    expect(client.cancelTurn).toHaveBeenCalledTimes(2)
  })

  it('lowers a resident to level 1 for too many external sends, and cancels when no resident is known', async () => {
    const { runner, state, client } = setup()
    const resident = ResidentId('r1')
    state.turns = [
      { sessionId: 'a', turnId: WatchdogTurnId('a-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START, residentId: resident, externalSendCount: 6 },
      { sessionId: 'b', turnId: WatchdogTurnId('b-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START, externalSendCount: 6 },
      { sessionId: 'c', turnId: WatchdogTurnId('c-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START, residentId: resident, externalSendCount: 5 },
    ]
    const tripped = await runner.tick()
    expect(tripped).toMatchObject([
      { rule: 'external-send-rate', action: 'notify', target: resident },
      { rule: 'external-send-rate', action: 'cancel-turn', target: 'b' },
    ])
    expect(client.notify.mock.calls[0]?.[0].item).toMatchObject({ action: 'notify', target: resident })
    expect(client.notify.mock.calls[1]?.[0].item).toMatchObject({ action: 'cancel-turn', target: 'b' })
    expect(client.lowerAutonomy).toHaveBeenCalledWith({ residentId: resident, toLevel: 1, reason: 'Watchdog: external-send-rate' })
    expect(client.cancelTurn).toHaveBeenCalledWith({ sessionId: 'b', turnId: WatchdogTurnId('b-1'), lastEventSeq: SessionSeq(1), reason: 'Watchdog: external-send-rate' })
  })

  it('reports a failed turn query and still checks spend', async () => {
    const { runner, client, onError } = setup()
    client.queryActiveTurns.mockRejectedValue(new Error('query'))
    await runner.tick()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(client.queryBudgetRates).toHaveBeenCalledWith({ windowMinutes: 15 })
  })
})

describe('WatchdogRunner spend', () => {
  const r1 = ResidentId('r1')

  it('pauses a resident whose window spend exceeds its budget fraction, once until it recovers', async () => {
    const { runner, state, client } = setup()
    state.rates = [
      { residentId: r1, spendInWindow: 2, unmeasuredRecords: 0, truncated: false, dailyBudget: 96 },
      { residentId: ResidentId('r2'), spendInWindow: 0.5, unmeasuredRecords: 0, truncated: false, dailyBudget: 96 },
    ]
    const tripped = await runner.tick()
    expect(tripped.map(result => result.target)).toEqual([r1])
    expect(client.pauseAdmissions).toHaveBeenCalledWith({ target: r1, reason: 'Watchdog: spending-rate-breaker' })
    expect(await runner.tick()).toEqual([])
    state.rates = [{ residentId: r1, spendInWindow: 0, unmeasuredRecords: 0, truncated: false, dailyBudget: 96 }]
    await runner.tick()
    state.rates = [{ residentId: r1, spendInWindow: 2, unmeasuredRecords: 0, truncated: false, dailyBudget: 96 }]
    expect(await runner.tick()).toHaveLength(1)
  })

  it('preserves a tripped breaker through unmeasured and truncated observations', async () => {
    const { runner, state, client } = setup()
    const high = { residentId: r1, spendInWindow: 2, unmeasuredRecords: 0, truncated: false, dailyBudget: 96 }
    state.rates = [high]
    expect(await runner.tick()).toHaveLength(1)
    state.rates = [{ ...high, spendInWindow: null, unmeasuredRecords: 1 }]
    expect(await runner.tick()).toEqual([])
    state.rates = [{ ...high, spendInWindow: 0, truncated: true }]
    expect(await runner.tick()).toEqual([])
    state.rates = [high]
    expect(await runner.tick()).toEqual([])
    expect(client.pauseAdmissions).toHaveBeenCalledOnce()
  })

  it('retries a declined pause without recording it as an intervention', async () => {
    const { runner, state, client, onIncident } = setup()
    state.rates = [{ residentId: r1, spendInWindow: 2, unmeasuredRecords: 0, truncated: false, dailyBudget: 96 }]
    client.pauseAdmissions.mockResolvedValueOnce({ accepted: false })
    expect(await runner.tick()).toEqual([])
    expect(onIncident).not.toHaveBeenCalled()
    expect(client.notify).not.toHaveBeenCalled()
    expect(await runner.tick()).toHaveLength(1)
    expect(client.pauseAdmissions).toHaveBeenCalledTimes(2)
  })

  it('keeps an unpaused resident eligible when the pause fails and survives a failed rate query', async () => {
    const { runner, state, client, onError } = setup()
    state.rates = [{ residentId: r1, spendInWindow: 2, unmeasuredRecords: 0, truncated: false, dailyBudget: 96 }]
    client.pauseAdmissions.mockRejectedValueOnce(new Error('pause'))
    expect(await runner.tick()).toEqual([])
    expect(await runner.tick()).toHaveLength(1)
    client.queryBudgetRates.mockRejectedValueOnce(new Error('rates'))
    expect(await runner.tick()).toEqual([])
    expect(onError).toHaveBeenCalledTimes(2)
  })
})

describe('WatchdogRunner timer', () => {
  it('runs passes on the interval, skips overlap, reports loop errors, and waits for the last pass on dispose', async () => {
    const { runner, clock, client, onError } = setup()
    runner.start()
    runner.start()
    await clock.advance(1000)
    await clock.advance(1000)
    await runner.dispose()
    expect(client.heartbeat.mock.calls.length).toBeGreaterThanOrEqual(1)

    const failing = setup()
    failing.client.notify.mockRejectedValue(new Error('never reached'))
    failing.state.alive = false
    failing.client.heartbeat.mockImplementation(() => { throw new Error('sync boom') })
    failing.runner.start()
    await failing.clock.advance(61_000)
    await failing.runner.dispose()
    expect(failing.onError).toHaveBeenCalled()
    void onError
  })

  it('reports a pass that fails outside any Host request', async () => {
    const { runner, clock, client, onError, onIncident } = setup()
    onIncident.mockImplementation(() => { throw new Error('logger down') })
    client.queryActiveTurns.mockResolvedValue([{ sessionId: 's', turnId: WatchdogTurnId('s-1'), lastEventSeq: SessionSeq(1), turn: 1, lastEventTime: START - 40 * MIN }])
    runner.start()
    await clock.advance(1000)
    await runner.dispose()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'logger down' }))
  })

  it('dispose before start is harmless', async () => {
    await expect(setup().runner.dispose()).resolves.toBeUndefined()
  })
})
