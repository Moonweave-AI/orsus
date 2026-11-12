import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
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
      hostUrl: 'http://127.0.0.1:3080',
      requestTimeoutSeconds: 10,
      tokenEnv: 'DSH_WATCHDOG_TOKEN',
    })
    expect(() => Config({ loopRepeatThreshold: 1 })).toThrow()
  })

  it('logs the outage, terminates once when configured, and stops its timer on unload', async () => {
    const ctx = mount()
    const clock = createFakeClock(new Date(1_700_000_000_000))
    const terminate = vi.fn()
    const lines: string[] = []
    const report = (line: string): void => { lines.push(line) }
    createWatchdogMonitorPlugin({ clock, env: { DSH_WATCHDOG_TOKEN: TOKEN }, terminate, report }).apply(ctx, unreachable)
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
    createWatchdogMonitorPlugin({ clock, env: { DSH_WATCHDOG_TOKEN: TOKEN } }).apply(ctx, unreachable)
    await clock.advance(5000)
    await clock.advance(5000)
    await vi.waitFor(() => { expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM') })
    expect(write).toHaveBeenCalledWith(expect.stringContaining('host-heartbeat-missing'))
    kill.mockRestore()
    write.mockRestore()
  })

  it('rejects a credential name that ordinary subprocesses could inherit', () => {
    const tokenEnv = 'WATCHDOG_FIXTURE_CREDENTIAL'
    expect(() => Config({ tokenEnv })).toThrow(/DSH_WATCHDOG_/)
    const plugin = createWatchdogMonitorPlugin({ env: { [tokenEnv]: TOKEN } })
    expect(() => { plugin.apply(mount(), Object.assign(Config({}), { tokenEnv })) }).toThrow(/DSH_WATCHDOG_/)
  })

  it('refuses to start without a long enough token', () => {
    const ctx = mount()
    expect(() => { createWatchdogMonitorPlugin({ env: {} }).apply(ctx, Config({})) }).toThrow(/32 random bytes/)
    vi.stubEnv('DSH_WATCHDOG_TOKEN', 'short')
    expect(() => { apply(ctx, Config({})) }).toThrow(/32 random bytes/)
    vi.unstubAllEnvs()
  })
})
