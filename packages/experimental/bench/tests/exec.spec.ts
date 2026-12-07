import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { Config, createEnvironmentPlugin, type EnvironmentLease, type EnvironmentProvider, type RemoteHelperConnection } from '@moonweaveai/cantilune-experimental-environment'
import { RemoteHelperService, RemoteHelperTransportError } from '@moonweaveai/cantilune-remote-helper'
import { BenchError, createEnvironmentExecPort, type EnvironmentExecPort } from '../src/index.ts'
import { fakeHelper, type Helper, type HelperScript } from './helper.ts'

const IMAGE = `cantilune/env-core@sha256:${'a'.repeat(64)}`

describe('the production exec port', () => {
  let ctx: Context
  let port: EnvironmentExecPort
  let kind: 'remote-helper' | 'host'
  let helper: Helper

  async function lease(
    script: HelperScript = { exit: { exitCode: 0 } }, mountHelperService = true, readyFailure?: Error,
  ): Promise<EnvironmentLease> {
    helper = fakeHelper(script)
    if (readyFailure !== undefined) {
      const ready = Promise.reject<Awaited<Helper['ready']>>(readyFailure)
      ready.catch(() => {})
      helper = { ...helper, ready }
    }
    if (mountHelperService) await ctx.plugin(RemoteHelperService)
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-04T08:00:00.000Z')), hostWorkspacePath: () => '/work' }), Config({ defaultImage: IMAGE, providers: ['docker'] }))
    const connection = (): RemoteHelperConnection => kind === 'host'
      ? { kind: 'host', isolation: 'same-world', providers: { fs: undefined, subprocess: undefined, sandbox: undefined }, close: () => Promise.resolve() }
      : { kind: 'remote-helper', transport: 'exec-stdio', connection: helper, close: () => Promise.resolve() }
    const docker: EnvironmentProvider = {
      kind: 'docker', isolation: 'container',
      probe: () => Promise.resolve({ available: true, isolation: 'container', runtime: 'docker 1' }),
      create: (_spec, id) => Promise.resolve({ instanceId: `docker:${id}`, workspacePath: '/workspace' }),
      start: () => Promise.resolve(), stop: () => Promise.resolve(), remove: () => Promise.resolve(),
      connect: () => Promise.resolve(connection()),
      stats: () => Promise.resolve({ memoryMiB: 1, cpuSeconds: 0, diskMiB: 0, gpuSeconds: 0, running: true }),
    }
    ctx.environments.registerProvider(docker)
    const record = await ctx.environments.provision(await ctx.environments.resolve({ provider: 'docker' }), { kind: 'session', id: 's1' }, { kind: 'system', id: 'test' })
    port = createEnvironmentExecPort(ctx, { outputMaxBytes: 16, graceMs: 50, workspacePath: '/workspace' })
    return ctx.environments.lease(record.id, { id: 'exec-test', kind: 'system', priority: 'work' })
  }

  const signal = (): AbortSignal => new AbortController().signal

  beforeEach(async () => {
    ctx = new Context()
    kind = 'remote-helper'
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  })
  afterEach(async () => {
    await port.dispose().catch(() => {})
    await ctx.fiber.dispose()
  })

  it('runs argv with cwd, environment, and bounded output through the helper', async () => {
    const leased = await lease({ exit: { exitCode: 3, stdout: 'out', stderr: 'err' } })
    const result = await port.exec(leased, { argv: ['tool', 'a b'], cwd: '/workspace/sub', env: { K: 'v' }, timeoutMs: 5_000 }, signal())
    expect(result).toEqual({ exitCode: 3, stdout: 'out', stderr: 'err', timedOut: false, truncated: false })
    expect(helper.prepared[0]).toMatchObject({
      argv: ['tool', 'a b'], cwd: '/workspace/sub', env: { K: 'v' }, graceMs: 50,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 16 }, stderr: { maxBytes: 16 } },
    })
  })

  it('uses the workspace as the default directory, pipes stdin, and flags truncated output', async () => {
    const leased = await lease({ exit: { exitCode: 0, stdout: 'tail', totalBytes: 100 } })
    const result = await port.exec(leased, { argv: ['cat'], stdin: 'input', timeoutMs: 5_000 }, signal())
    expect(result).toMatchObject({ stdout: 'tail', truncated: true })
    expect(helper.prepared[0]).toMatchObject({ cwd: '/workspace', stdio: { stdin: 'pipe' } })
  })

  it('reuses one runtime per lease and releases the connection name and the runtime on release', async () => {
    const leased = await lease()
    await port.exec(leased, { argv: ['a'], timeoutMs: 5_000 }, signal())
    await port.exec(leased, { argv: ['b'], timeoutMs: 5_000 }, signal())
    expect(ctx.remoteHelper.listConnections()).toHaveLength(1)
    await port.release(leased)
    await port.release(leased)
    expect(ctx.remoteHelper.listConnections()).toEqual([])
  })

  it('terminates a process at its timeout and reports it', async () => {
    const leased = await lease({})
    const result = await port.exec(leased, { argv: ['sleep', '60'], timeoutMs: 30 }, signal())
    expect(result).toMatchObject({ exitCode: null, timedOut: true })
    expect(helper.calls).toContain('process.terminate')
  })

  it('terminates a process when the task is cancelled and raises BENCH_ABORTED', async () => {
    const leased = await lease({})
    const controller = new AbortController()
    const running = port.exec(leased, { argv: ['sleep', '60'], timeoutMs: 60_000 }, controller.signal)
    await expect.poll(() => helper.calls).toContain('process.start')
    controller.abort(new Error('stop'))
    await expect(running).rejects.toMatchObject({ code: 'BENCH_ABORTED' })
    expect(helper.calls).toContain('process.terminate')
  })

  it.each([
    ['an empty-name environment entry', { argv: ['a'], env: { '': 'x' }, timeoutMs: 1 }],
    ['a NUL byte in an argument', { argv: ['a\0'], timeoutMs: 1 }],
    ['a relative working directory', { argv: ['a'], cwd: 'sub', timeoutMs: 1 }],
    ['a zero timeout', { argv: ['a'], timeoutMs: 0 }],
    ['a timeout beyond the timer maximum', { argv: ['a'], timeoutMs: 2 ** 31 }],
    ['oversized input', { argv: ['a'], stdin: 'x'.repeat(1_048_577), timeoutMs: 1 }],
  ] as const)('refuses %s before anything runs', async (_case, request) => {
    const leased = await lease()
    await expect(port.exec(leased, request, signal())).rejects.toMatchObject({ code: 'BENCH_EXEC_INVALID' })
    expect(helper.calls).toEqual([])
  })

  it('reports a helper that opens no process stream as BENCH_EXEC_UNAVAILABLE', async () => {
    const leased = await lease({ streamFailure: new RemoteHelperTransportError('no streams', 'TRANSPORT_STREAM_FAILED') })
    await expect(port.exec(leased, { argv: ['a'], timeoutMs: 5_000 }, signal())).rejects.toMatchObject({ code: 'BENCH_EXEC_UNAVAILABLE' })
  })

  it('reports another helper failure as BENCH_EXEC_FAILED without its message', async () => {
    const leased = await lease({ prepareFailure: new Error('/Users/me/secret') })
    const failure = await port.exec(leased, { argv: ['a'], timeoutMs: 5_000 }, signal()).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BenchError)
    expect(failure).toMatchObject({ code: 'BENCH_EXEC_FAILED' })
    expect((failure as BenchError).message).not.toContain('/Users')
  })

  it('refuses the Host world, an unmounted remote-helper service, and a disposed port', async () => {
    kind = 'host'
    const hostLease = await lease()
    await expect(port.exec(hostLease, { argv: ['a'], timeoutMs: 1_000 }, signal())).rejects.toMatchObject({ code: 'BENCH_EXEC_UNAVAILABLE' })
    await port.dispose()
    await expect(port.exec(hostLease, { argv: ['a'], timeoutMs: 1_000 }, signal())).rejects.toMatchObject({ code: 'BENCH_EXEC_UNAVAILABLE' })
  })

  it('refuses a lease when the remote-helper service is not mounted', async () => {
    const leased = await lease(undefined, false)
    await expect(port.exec(leased, { argv: ['a'], timeoutMs: 1_000 }, signal())).rejects.toMatchObject({ code: 'BENCH_EXEC_UNAVAILABLE' })
  })

  it('refuses a released lease with the environment failure', async () => {
    const leased = await lease()
    await leased.release()
    await expect(port.exec(leased, { argv: ['a'], timeoutMs: 1_000 }, signal())).rejects.toMatchObject({ code: 'ENVIRONMENT_LEASE_EXPIRED' })
  })

  it('lets a release that races a failed mount settle without a stale entry', async () => {
    const leased = await lease(undefined, false)
    const running = port.exec(leased, { argv: ['a'], timeoutMs: 1_000 }, signal())
    const released = port.release(leased)
    await expect(running).rejects.toMatchObject({ code: 'BENCH_EXEC_UNAVAILABLE' })
    await expect(released).resolves.toBeUndefined()
    await expect(port.dispose()).resolves.toBeUndefined()
  })

  it('reports a connection name that cannot be unregistered on release and on dispose', async () => {
    const leased = await lease()
    const register = ctx.remoteHelper.registerConnection.bind(ctx.remoteHelper)
    vi.spyOn(ctx.remoteHelper, 'registerConnection').mockImplementation((name, connection) => {
      const unregister = register(name, connection)
      return async () => { await unregister(); throw new Error('unregister failed') }
    })
    await port.exec(leased, { argv: ['a'], timeoutMs: 5_000 }, signal())
    await expect(port.release(leased)).rejects.toThrow('unregister failed')
    await port.exec(leased, { argv: ['b'], timeoutMs: 5_000 }, signal())
    await expect(port.dispose()).rejects.toBeInstanceOf(AggregateError)
  })

  it('releases the connection name when the helper subprocess provider fails to start', async () => {
    const leased = await lease(undefined, true, new Error('helper never ready'))
    await expect(port.exec(leased, { argv: ['a'], timeoutMs: 1_000 }, signal())).rejects.toMatchObject({ code: 'BENCH_EXEC_UNAVAILABLE' })
    expect(ctx.remoteHelper.listConnections()).toEqual([])
  })
})
