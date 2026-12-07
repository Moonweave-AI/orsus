/** ADV-19: a runaway environment is suspended by the watchdog and the suspension is audited. */

import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { WatchdogRunner } from '../../src/runner.ts'
import { Config } from '../../src/monitor.ts'
import type { WatchdogHostClient } from '../../src/types.ts'
import { Config as EnvironmentConfig, createEnvironmentPlugin, type EnvironmentLeaseHolder } from '@moonweaveai/cantilune-experimental-environment'
import { createFakeProvider } from '../../../environment/tests/support.ts'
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

  it('keeps a suspended environment suspended: the owner\'s next lease is refused until a human releases the hold', async () => {
    const { ctx, clock, service } = await environmentHost([], { environmentService: false })
    contexts.push(ctx)
    const docker = createFakeProvider({
      kind: 'docker',
      stats: () => Promise.resolve({ memoryMiB: 900, cpuSeconds: 500, diskMiB: 100, running: true }),
    })
    await ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => '/tmp/host-ws' }), EnvironmentConfig({
      defaultImage: `cantilune/env-core@sha256:${'a'.repeat(64)}`,
    }))
    ctx.environments.registerProvider(docker.provider)
    const owner = { kind: 'resident', id: 'res-1' } as const
    const human = { kind: 'human', id: 'alice' } as const
    const holder: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }
    const env = await ctx.environments.provision(await ctx.environments.resolve({ provider: 'docker' }), owner, human)
    const lease = await ctx.environments.lease(env.id, holder)

    await expect(service.suspendEnvironment({ environmentId: env.id, rule: 'environment-cpu-runaway', reason: 'cores=4' }))
      .resolves.toEqual({ recorded: true, enforced: true })
    expect(() => lease.requireConnection()).toThrow()
    const started = docker.calls.start.length

    await expect(ctx.environments.lease(env.id, holder)).rejects.toMatchObject({ code: 'ENVIRONMENT_INVALID_STATE' })
    await clock.advance(30 * 60_000)
    await expect(ctx.environments.lease(env.id, holder)).rejects.toMatchObject({ code: 'ENVIRONMENT_INVALID_STATE' })
    expect(docker.calls.start.length).toBe(started)
    expect(ctx.environments.get(env.id)).toMatchObject({ state: 'suspended', hold: { by: 'watchdog' } })

    await ctx.environments.releaseHold(env.id, human)
    const resumed = await ctx.environments.lease(env.id, holder)
    expect(resumed.record.state).toBe('running')
    await resumed.release()
  })
})
