import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { leasedWorldOpener } from '../src/world.ts'
import { fakeHelper, mountEnvironment, newContext } from './support/environment.ts'

const signal = (): AbortSignal => new AbortController().signal

describe('leasedWorldOpener', () => {
  let ctx: Context
  beforeEach(async () => { ctx = await newContext() })
  afterEach(async () => { await ctx.fiber.dispose() })

  it('leases the environment, runs processes through its helper, and releases everything once', async () => {
    const helper = fakeHelper()
    const id = await mountEnvironment(ctx, { connection: { kind: 'remote-helper', helper } })
    const world = await leasedWorldOpener(ctx, id)(signal())
    expect(world.workspace).toBe('/workspace')
    expect(ctx.remoteHelper.listConnections()).toHaveLength(1)
    expect(ctx.environments.activeLeaseCount(id)).toBe(1)
    const process = world.subprocess.spawn({ argv: ['node'], cwd: '/workspace', graceMs: 20, env: {}, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } })
    await expect.poll(() => helper.calls).toContain('process.start')
    const closing = world.close()
    expect(world.close()).toBe(closing)
    await closing
    expect(helper.calls).toContain('process.terminate')
    await process.done
    expect(ctx.remoteHelper.listConnections()).toEqual([])
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('opens the world from the context of a plugin that does not inject the subprocess service', async () => {
    const id = await mountEnvironment(ctx, { connection: { kind: 'remote-helper', helper: fakeHelper() } })
    let scoped: Context | undefined
    await ctx.plugin({ name: 'scoped-consumer', inject: ['environments', 'remoteHelper'], apply: (scope: Context) => { scoped = scope } })
    const world = await leasedWorldOpener(scoped as Context, id)(signal())
    expect(typeof world.subprocess.spawn).toBe('function')
    await world.close()
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('names each lease and connection distinctly for concurrent jobs', async () => {
    const id = await mountEnvironment(ctx, { connection: { kind: 'remote-helper', helper: fakeHelper() } })
    const open = leasedWorldOpener(ctx, id)
    const [first, second] = await Promise.all([open(signal()), open(signal())])
    expect(ctx.remoteHelper.listConnections()).toHaveLength(2)
    expect(ctx.environments.activeLeaseCount(id)).toBe(2)
    await Promise.all([first.close(), second.close()])
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('uses the mounted subprocess runtime of the Host environment', async () => {
    const subprocess: Partial<SubprocessRuntime> = {}
    const id = await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: subprocess as SubprocessRuntime } })
    const world = await leasedWorldOpener(ctx, id)(signal())
    expect(world.subprocess).toBe(subprocess)
    expect(world.workspace).toBe(process.cwd())
    expect(ctx.remoteHelper.listConnections()).toEqual([])
    await world.close()
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('refuses a Host environment without a subprocess runtime and releases the lease', async () => {
    const id = await mountEnvironment(ctx, { connection: { kind: 'host', subprocess: undefined } })
    await expect(leasedWorldOpener(ctx, id)(signal())).rejects.toMatchObject({ code: 'MEDIA_PROVIDER_NOT_CONFIGURED', message: expect.stringContaining('no subprocess runtime') as string })
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('releases the lease and the connection name when the runtime cannot start', async () => {
    const id = await mountEnvironment(ctx, { connection: { kind: 'remote-helper', helper: fakeHelper({ failReady: true }) } })
    await expect(leasedWorldOpener(ctx, id)(signal())).rejects.toThrow('helper refused')
    expect(ctx.remoteHelper.listConnections()).toEqual([])
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })
})
