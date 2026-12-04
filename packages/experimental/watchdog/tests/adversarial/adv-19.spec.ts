/** ADV-19: a runaway environment is suspended by the watchdog and the suspension is audited. */

import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { WatchdogRunner } from '../../src/runner.ts'
import { Config } from '../../src/monitor.ts'
import type { WatchdogHostClient } from '../../src/types.ts'
import { EnvironmentId, environmentHost, type FakeEnvironment } from '../environment-host.ts'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

describe('ADV-19 runaway environment', () => {
  it('suspends an environment that burns CPU past the limit and records who asked and why', async () => {
    const runaway: FakeEnvironment = {
      id: EnvironmentId('env-runaway'), state: 'running', stats: { memoryMiB: 900, cpuSeconds: 0, diskMiB: 100, running: true },
    }
    const quiet: FakeEnvironment = {
      id: EnvironmentId('env-quiet'), state: 'running', stats: { memoryMiB: 100, cpuSeconds: 0, diskMiB: 100, running: true },
    }
    const { ctx, clock, service } = await environmentHost([runaway, quiet])
    contexts.push(ctx)
    const config = Config({ environmentCpuCores: 2, environmentCpuSustainedSeconds: 120 })
    const client: WatchdogHostClient = {
      heartbeat: () => service.heartbeat(),
      queryCapabilities: () => service.queryCapabilities(),
      queryActiveTurns: () => service.queryActiveTurns(),
      queryDutyLedger: params => service.queryDutyLedger(params),
      queryBudgetRates: params => service.queryBudgetRates(params),
      cancelTurn: params => service.cancelTurn(params),
      freezeThread: params => service.freezeThread(params),
      pauseAdmissions: params => service.pauseAdmissions(params),
      lowerAutonomy: params => service.lowerAutonomy(params),
      notify: params => service.notify(params),
      queryEnvironments: params => service.queryEnvironments(params),
      suspendEnvironment: params => service.suspendEnvironment(params),
    }
    const runner = new WatchdogRunner(client, {
      hostHeartbeatTimeoutSeconds: config.hostHeartbeatTimeoutSeconds, stuckTurnMinutes: config.stuckTurnMinutes,
      loopRepeatThreshold: config.loopRepeatThreshold, breakerWindowMinutes: config.breakerWindowMinutes,
      externalSendRateLimit: config.externalSendRateLimit, checkIntervalMs: config.checkIntervalSeconds * 1000,
      restartOnHeartbeatTimeout: false, clock,
      environments: {
        suspend: config.suspendEnvironments, cooldownSeconds: config.environmentSuspendCooldownMinutes * 60,
        thresholds: {
          cpuCores: config.environmentCpuCores, cpuSustainedSeconds: config.environmentCpuSustainedSeconds,
          diskMiB: config.environmentDiskLimitMiB, crashLoopRestarts: config.environmentCrashLoopRestarts,
          egressRequests: config.environmentEgressRequestLimit, egressDenied: config.environmentEgressDeniedLimit,
          windowMinutes: config.environmentWindowMinutes,
        },
      },
      onIncident: () => undefined, onError: (error) => { throw error }, onRestartRequested: () => undefined,
    })
    const burn = (fake: FakeEnvironment, cores: number): void => {
      if (!(fake.stats instanceof Error)) fake.stats = { ...fake.stats, cpuSeconds: fake.stats.cpuSeconds + cores * 60 }
    }

    await runner.tick()
    const rules: string[] = []
    for (let minute = 0; minute < 4; minute++) {
      await clock.advance(60_000)
      burn(runaway, 4)
      burn(quiet, 0.1)
      rules.push(...(await runner.tick()).map(result => result.rule))
    }

    expect(rules).toEqual(['environment-cpu-runaway'])
    expect(runaway.state).toBe('suspended')
    expect(quiet.state).toBe('running')
    const control = ctx.humanInbox.auditStream!.read({ kind: 'environment-control' })
    expect(control.map(record => record.detail['phase'])).toEqual(['requested', 'suspended'])
    expect(control[0]).toMatchObject({
      subject: 'env-runaway',
      actor: { kind: 'system', source: 'watchdog' },
      detail: { operation: 'suspend', requestedBy: 'watchdog', rule: 'environment-cpu-runaway' },
    })
    expect(String(control[0]?.detail['reason'])).toContain('cores=4')
    expect(ctx.humanInbox.auditStream!.read({ subject: 'env-quiet' })).toEqual([])
    const incidents = service.listIncidents()
    expect(incidents.map(incident => [incident.rule, incident.action, incident.target])).toEqual([
      ['environment-cpu-runaway', 'suspend-environment', 'env-runaway'],
    ])
  })
})
