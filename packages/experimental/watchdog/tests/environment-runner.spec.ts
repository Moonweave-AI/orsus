import { describe, expect, it, vi } from 'vitest'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { WatchdogRunner, type WatchdogEnvironmentOptions, type WatchdogRunnerOptions } from '../src/runner.ts'
import { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import {
  WatchdogIncidentId,
  type EnforcementAck, type NotifyParams, type SuspendEnvironmentParams, type WatchdogEnforcementMethod,
  type WatchdogEnvironmentSample, type WatchdogHostClient,
} from '../src/types.ts'

const START = 1_700_000_000_000
const STEP = 60_000

const environmentOptions: WatchdogEnvironmentOptions = {
  suspend: true,
  cooldownSeconds: 600,
  thresholds: {
    cpuCores: 2, cpuSustainedSeconds: 120, diskMiB: 1000, crashLoopRestarts: 3, egressRequests: 50, egressDenied: 10, windowMinutes: 10,
  },
}
const sampleOf = (overrides: Partial<WatchdogEnvironmentSample> = {}): WatchdogEnvironmentSample => ({
  environmentId: EnvironmentId('env-1'), ownerKind: 'resident', cpuSeconds: 0, diskMiB: 10, restarts: 0, egressRequests: 0, egressDenied: 0, ...overrides,
})

function setup(overrides: Partial<WatchdogRunnerOptions> = {}, methods: WatchdogEnforcementMethod[] = ['queryEnvironments', 'suspendEnvironment']) {
  const clock = createFakeClock(new Date(START))
  const state = { samples: [] as WatchdogEnvironmentSample[], ack: { recorded: true, enforced: true } as EnforcementAck }
  const client = {
    heartbeat: vi.fn(async () => ({ alive: true, timestamp: clock.now().getTime() })),
    queryCapabilities: vi.fn(async () => methods),
    queryActiveTurns: vi.fn(async () => []),
    queryDutyLedger: vi.fn(async () => null),
    queryBudgetRates: vi.fn(async () => []),
    cancelTurn: vi.fn(async () => ({ accepted: true })),
    freezeThread: vi.fn(async () => ({ recorded: true as const, enforced: false as const })),
    pauseAdmissions: vi.fn(async () => ({ accepted: true })),
    lowerAutonomy: vi.fn(async () => ({ recorded: true as const, enforced: false as const })),
    notify: vi.fn(async (_params: NotifyParams) => ({ recorded: true as const, enforced: false as const, incidentId: WatchdogIncidentId('i') })),
    queryEnvironments: vi.fn(async () => state.samples),
    suspendEnvironment: vi.fn(async (_params: SuspendEnvironmentParams) => state.ack),
  } satisfies WatchdogHostClient
  const onError = vi.fn()
  const runner = new WatchdogRunner(client, {
    hostHeartbeatTimeoutSeconds: 60, stuckTurnMinutes: 30, loopRepeatThreshold: 4, breakerWindowMinutes: 15, externalSendRateLimit: 5,
    checkIntervalMs: 1000, restartOnHeartbeatTimeout: false, environments: environmentOptions, clock,
    onIncident: vi.fn(), onError, onRestartRequested: vi.fn(), ...overrides,
  })
  return { clock, state, client, runner, onError }
}

describe('environment checks', () => {
  it('suspends an environment whose CPU stays above the limit and reports the rule', async () => {
    const { clock, state, client, runner } = setup()
    state.samples = [sampleOf({ cpuSeconds: 0 })]
    expect(await runner.tick()).toEqual([])
    for (const [index, cpuSeconds] of [240, 480, 720].entries()) {
      await clock.advance(STEP)
      state.samples = [sampleOf({ cpuSeconds })]
      const tripped = await runner.tick()
      if (index < 1) expect(tripped).toEqual([])
      else if (index === 1) {
        expect(tripped.map(result => result.rule)).toEqual(['environment-cpu-runaway'])
        expect(client.suspendEnvironment).toHaveBeenCalledOnce()
        const [asked] = client.suspendEnvironment.mock.calls[0] ?? []
        expect(asked).toMatchObject({ environmentId: 'env-1', rule: 'environment-cpu-runaway' })
        expect(asked?.reason).toContain('environment-cpu-runaway: ownerKind=resident, cores=4')
      } else expect(tripped).toEqual([])
    }
    expect(client.suspendEnvironment).toHaveBeenCalledOnce()
    expect(client.notify).toHaveBeenCalledOnce()
    expect(client.notify.mock.calls[0]?.[0].item).toMatchObject({
      title: 'Environment suspended', action: 'suspend-environment', target: 'env-1',
    })
  })

  it('does not trip on a CPU spike shorter than the sustained time or after the counter resets', async () => {
    const { clock, state, client, runner } = setup()
    state.samples = [sampleOf({ cpuSeconds: 0 })]
    await runner.tick()
    await clock.advance(STEP)
    state.samples = [sampleOf({ cpuSeconds: 300 })]
    await runner.tick()
    await clock.advance(STEP)
    state.samples = [sampleOf({ cpuSeconds: 10 })]
    await runner.tick()
    await clock.advance(STEP)
    state.samples = [sampleOf({ cpuSeconds: 20 })]
    await runner.tick()
    expect(client.suspendEnvironment).not.toHaveBeenCalled()
  })

  it.each<[string, Partial<WatchdogEnvironmentSample>, string]>([
    ['disk', { diskMiB: 5000 }, 'environment-disk-runaway'],
    ['crash loop', { restarts: 4 }, 'environment-crash-loop'],
    ['egress flood', { egressRequests: 80 }, 'environment-egress-flood'],
  ])('suspends on a %s and leaves the environment alone during the cooldown', async (_label, overrides, rule) => {
    const { clock, state, client, runner } = setup()
    state.samples = [sampleOf(overrides)]
    expect((await runner.tick()).map(result => result.rule)).toEqual([rule])
    expect(client.suspendEnvironment).toHaveBeenCalledWith(expect.objectContaining({ rule }))
    await clock.advance(STEP)
    expect(await runner.tick()).toEqual([])
    expect(client.suspendEnvironment).toHaveBeenCalledOnce()
    await clock.advance(600_000)
    await runner.tick()
    expect(client.suspendEnvironment).toHaveBeenCalledTimes(2)
  })

  it('suspends once per environment and pass even when several rules trip', async () => {
    const { state, client, runner } = setup()
    state.samples = [sampleOf({ diskMiB: 5000, restarts: 9, egressDenied: 99 })]
    expect((await runner.tick()).map(result => result.rule)).toEqual(['environment-disk-runaway'])
    expect(client.suspendEnvironment).toHaveBeenCalledOnce()
  })

  it('records a failed suspension as a notice and keeps a request the Host did not store out of the cooldown', async () => {
    const { clock, state, client, runner } = setup()
    state.samples = [sampleOf({ diskMiB: 5000 })]
    state.ack = { recorded: true, enforced: false }
    const [failed] = await runner.tick()
    expect(failed).toMatchObject({ rule: 'environment-disk-runaway', action: 'notify' })
    expect(client.notify.mock.calls[0]?.[0].item.title).toBe('Environment above limit; suspension failed')
    await clock.advance(STEP)
    state.ack = { recorded: false, enforced: false }
    expect(await runner.tick()).toEqual([])
    await clock.advance(600_000)
    expect(await runner.tick()).toEqual([])
    expect(client.suspendEnvironment).toHaveBeenCalledTimes(2)
  })

  it('reports a Host failure and retries on the next pass', async () => {
    const { clock, state, client, runner, onError } = setup()
    state.samples = [sampleOf({ diskMiB: 5000 })]
    client.suspendEnvironment.mockRejectedValueOnce(new Error('audit unavailable'))
    expect(await runner.tick()).toEqual([])
    expect(onError).toHaveBeenCalledOnce()
    await clock.advance(STEP)
    expect(await runner.tick()).toHaveLength(1)
  })

  it('only notifies, once per rule, when suspension is off or the Host cannot suspend', async () => {
    const runs = [
      setup({ environments: { ...environmentOptions, suspend: false } }),
      setup({}, ['queryEnvironments']),
      setup(),
    ]
    const suspendCalls = runs.map(run => run.client.suspendEnvironment)
    Reflect.deleteProperty(runs[2]!.client, 'suspendEnvironment')
    for (const [index, run] of runs.entries()) {
      const { clock, state, client, runner } = run
      state.samples = [sampleOf({ diskMiB: 5000 })]
      expect((await runner.tick())[0]).toMatchObject({ action: 'notify', rule: 'environment-disk-runaway' })
      await clock.advance(STEP)
      expect(await runner.tick()).toEqual([])
      expect(client.notify).toHaveBeenCalledOnce()
      expect(suspendCalls[index]).not.toHaveBeenCalled()
      state.samples = []
      await runner.tick()
      state.samples = [sampleOf({ diskMiB: 5000 })]
      expect(await runner.tick()).toHaveLength(1)
    }
  })

  it('does nothing without environment options, support, or a reading', async () => {
    const withoutOptions = setup({ environments: undefined })
    await withoutOptions.runner.tick()
    expect(withoutOptions.client.queryEnvironments).not.toHaveBeenCalled()
    const unsupported = setup({}, [])
    await unsupported.runner.tick()
    expect(unsupported.client.queryEnvironments).not.toHaveBeenCalled()
    const failing = setup()
    failing.client.queryEnvironments.mockRejectedValueOnce(new Error('down'))
    expect(await failing.runner.tick()).toEqual([])
    expect(failing.onError).toHaveBeenCalledOnce()
  })
})
