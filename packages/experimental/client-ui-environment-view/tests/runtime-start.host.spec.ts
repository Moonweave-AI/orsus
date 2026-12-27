/** Local runtime startup uses only detected installations on the packaged Desktop Host. */
import { Context } from '@moonweaveai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Config } from '../src/config.ts'
import { installedRuntimes, startRuntime } from '../src/runtime-start.ts'
import type { ContainerRuntimeReadiness } from '../src/types.ts'

const launch = vi.hoisted(() => vi.fn((_file: string, _args: string[], _options: { env: object }, done: () => void) => { done() }))
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: launch,
}))
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  existsSync: (path: string) => path !== '/Applications/OrbStack.app',
}))

describe('installed container runtimes', () => {
  let ctx: Context
  const status = (available: boolean): ContainerRuntimeReadiness => ({
    available, platform: 'macos', message: '', canProvisionLocalContainer: available,
    installOptions: [{ id: 'darwin-colima', label: 'Colima', canStart: true }],
    hasAlternativeIsolatedProvider: false, otherProviders: [], defaultSizePreset: 'medium',
  })
  const signal = new AbortController().signal
  beforeEach(() => {
    ctx = new Context()
    launch.mockClear()
    vi.stubGlobal('process', Object.create(process, {
      platform: { value: 'darwin' },
      send: { value: vi.fn() },
    }))
  })
  afterEach(async () => {
    vi.unstubAllGlobals()
    await ctx.fiber.dispose()
  })

  it('offers no launchers to web hosts or for absent apps and refuses arbitrary commands', async () => {
    expect(installedRuntimes(ctx)).toEqual([])
    ctx.provide('profileContext' as never, { name: 'desktop' } as never)
    expect(installedRuntimes(ctx).map(item => item.id)).toEqual(['darwin-docker-desktop', 'darwin-colima'])
    await expect(startRuntime(ctx, '/bin/sh', Config({}), async () => status(false), signal))
      .rejects.toMatchObject({ code: 'VIEW_INVALID_INPUT' })
    expect(launch).not.toHaveBeenCalled()
  })

  it('starts the existing default Colima profile once, checks readiness and skips an already live daemon', async () => {
    ctx.provide('profileContext' as never, { name: 'desktop' } as never)
    const probe = vi.fn(async () => status(true)).mockResolvedValueOnce(status(false)).mockResolvedValueOnce(status(false))
    await startRuntime(ctx, 'darwin-colima', Config({ runtimePollMs: 1 }), probe, signal)
    expect(probe).toHaveBeenCalledTimes(3)
    await startRuntime(ctx, 'darwin-colima', Config({}), probe, signal)
    expect(launch).toHaveBeenCalledOnce()
    const [file, args, options] = launch.mock.calls[0]!
    expect([file, args]).toEqual(['/opt/homebrew/bin/colima', ['start']])
    expect(Object.keys(options.env)).toEqual(['HOME', 'PATH'])
  })

  it('stops polling when the runtime never answers', async () => {
    ctx.provide('profileContext' as never, { name: 'desktop' } as never)
    await expect(startRuntime(ctx, 'darwin-colima', Config({ runtimeStartTimeoutMs: 20 }), async () => status(false), signal))
      .rejects.toMatchObject({ code: 'ENVIRONMENT_PROVIDER_UNAVAILABLE' })
  })

  it.each([['win32', 'win32-orsus'], ['linux', 'linux-orsus']])('offers Orsus’s own engine on %s and sets it up without the short start deadline', async (platform, id) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform }, send: { value: vi.fn() } }))
    ctx.provide('profileContext' as never, { name: 'desktop' } as never)
    expect(installedRuntimes(ctx).map(item => item.id)).toEqual([id])
    await expect(startRuntime(ctx, id, Config({}), async () => status(false), signal))
      .rejects.toMatchObject({ code: 'VIEW_UNSUPPORTED' })
    const bootstrap = vi.fn(async () => {})
    ctx.provide('containerRuntime' as never, { bootstrap } as never)
    await startRuntime(ctx, id, Config({ runtimeStartTimeoutMs: 1 }), async () => status(false), signal)
    expect(bootstrap).toHaveBeenCalledExactlyOnceWith(signal)
    bootstrap.mockRejectedValueOnce(new Error('Restart Windows to finish installing WSL2.'))
    await expect(startRuntime(ctx, id, Config({}), async () => status(false), signal))
      .rejects.toThrow('Restart Windows')
    expect(launch).not.toHaveBeenCalled()
  })
})
