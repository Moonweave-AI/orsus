import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { Config, apply, createWatchdogMonitorPlugin, inject, name } from '../src/monitor.ts'

const TOKEN = 'a'.repeat(64)
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

function mount(): Context {
  const ctx = new Context()
  contexts.push(ctx)
  return ctx
}

const unreachable = Config({
  hostUrl: 'http://127.0.0.1:1',
  hostHeartbeatTimeoutSeconds: 1,
  restartOnHeartbeatTimeout: true,
  requestTimeoutSeconds: 1,
})

describe('watchdog monitor plugin', () => {
  it('needs no Host services and defaults to the declared thresholds', () => {
    expect(name).toBe('watchdog-monitor')
    expect(inject).toEqual([])
    expect(Config({})).toEqual({
      hostHeartbeatTimeoutSeconds: 60,
      stuckTurnMinutes: 30,
      loopRepeatThreshold: 4,
      breakerWindowMinutes: 15,
      externalSendRateLimit: 5,
      checkIntervalSeconds: 5,
      restartOnHeartbeatTimeout: false,
      environmentChecks: true,
      suspendEnvironments: true,
      environmentWindowMinutes: 10,
      environmentCpuCores: 2,
      environmentCpuSustainedSeconds: 120,
      environmentDiskLimitMiB: 20_480,
      environmentCrashLoopRestarts: 5,
      environmentEgressRequestLimit: 1000,
      environmentEgressDeniedLimit: 100,
      environmentSuspendCooldownMinutes: 15,
      hostUrl: 'http://127.0.0.1:3080',
      requestTimeoutSeconds: 10,
      tokenEnv: 'ORSUS_WATCHDOG_TOKEN',
    })
    expect(() => Config({ loopRepeatThreshold: 1 })).toThrow()
  })

  it.each<[string, Parameters<typeof Config>[0]]>([
    ['a zero window', { environmentWindowMinutes: 0 }],
    ['a window above a day', { environmentWindowMinutes: 1441 }],
    ['a fractional window', { environmentWindowMinutes: 1.5 }],
    ['zero cores', { environmentCpuCores: 0 }],
    ['negative cores', { environmentCpuCores: -1 }],
    ['a zero sustained time', { environmentCpuSustainedSeconds: 0 }],
    ['a zero disk limit', { environmentDiskLimitMiB: 0 }],
    ['one restart', { environmentCrashLoopRestarts: 1 }],
    ['a zero request limit', { environmentEgressRequestLimit: 0 }],
    ['a zero denied limit', { environmentEgressDeniedLimit: 0 }],
    ['a zero cooldown', { environmentSuspendCooldownMinutes: 0 }],
    ['a cooldown above a day', { environmentSuspendCooldownMinutes: 1441 }],
  ])('rejects %s at config load', (_label, input) => {
    expect(() => Config(input)).toThrow()
  })

  it('refuses a denied-request limit above the request limit when the monitor starts', () => {
    const config = Config({ environmentEgressRequestLimit: 10, environmentEgressDeniedLimit: 11 })
    expect(() => { createWatchdogMonitorPlugin({ env: { ORSUS_WATCHDOG_TOKEN: TOKEN } }).apply(mount(), config) })
      .toThrow(/environmentEgressDeniedLimit cannot exceed/)
  })

  it('starts without environment checks when they are switched off', () => {
    const ctx = mount()
    const clock = createFakeClock(new Date(1_700_000_000_000))
    const config = Config({
      hostUrl: 'http://127.0.0.1:1', requestTimeoutSeconds: 1,
      environmentChecks: false, environmentEgressRequestLimit: 1, environmentEgressDeniedLimit: 5,
    })
    const plugin = createWatchdogMonitorPlugin({ clock, env: { ORSUS_WATCHDOG_TOKEN: TOKEN }, report: () => undefined })
    expect(() => { plugin.apply(ctx, config) }).not.toThrow()
  })

  it('logs the outage, terminates once when configured, and stops its timer on unload', async () => {
    const ctx = mount()
    const clock = createFakeClock(new Date(1_700_000_000_000))
    const terminate = vi.fn()
    const lines: string[] = []
    const report = (line: string): void => { lines.push(line) }
    createWatchdogMonitorPlugin({ clock, env: { ORSUS_WATCHDOG_TOKEN: TOKEN }, terminate, report }).apply(ctx, unreachable)
    await clock.advance(5000)
    await clock.advance(5000)
    await vi.waitFor(() => { expect(terminate).toHaveBeenCalledTimes(1) })
    expect(lines.some(line => line.startsWith('watchdog request failed'))).toBe(true)
    expect(lines.some(line => line.startsWith('watchdog incident') && line.includes('host-heartbeat-missing'))).toBe(true)
    await ctx.fiber.dispose()
  })

  it('terminates the process by SIGTERM by default', async () => {
    const ctx = mount()
    const clock = createFakeClock(new Date(1_700_000_000_000))
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    createWatchdogMonitorPlugin({ clock, env: { ORSUS_WATCHDOG_TOKEN: TOKEN } }).apply(ctx, unreachable)
    await clock.advance(5000)
    await clock.advance(5000)
    await vi.waitFor(() => { expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM') })
    expect(write).toHaveBeenCalledWith(expect.stringContaining('host-heartbeat-missing'))
    kill.mockRestore()
    write.mockRestore()
  })

  it('rejects a credential name that ordinary subprocesses could inherit', () => {
    const tokenEnv = 'WATCHDOG_FIXTURE_CREDENTIAL'
    expect(() => Config({ tokenEnv })).toThrow(/ORSUS_WATCHDOG_/)
    const plugin = createWatchdogMonitorPlugin({ env: { [tokenEnv]: TOKEN } })
    expect(() => { plugin.apply(mount(), Object.assign(Config({}), { tokenEnv })) }).toThrow(/ORSUS_WATCHDOG_/)
  })

  it('refuses to start without a long enough token', () => {
    const ctx = mount()
    expect(() => { createWatchdogMonitorPlugin({ env: {} }).apply(ctx, Config({})) }).toThrow(/32 random bytes/)
    vi.stubEnv('ORSUS_WATCHDOG_TOKEN', 'short')
    expect(() => { apply(ctx, Config({})) }).toThrow(/32 random bytes/)
    vi.unstubAllEnvs()
  })
})
