/** The default world opener over real environments with a fake provider and a fake helper. */
import { Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/cantilune-agent-loop-testkit'
import { SSH_PROTOCOL_VERSION, RemoteHelperService, type RemoteHelperConnection as HelperConnection } from '@moonweaveai/cantilune-remote-helper'
import { Config, createEnvironmentPlugin, type EnvironmentId, type EnvironmentProvider, type RemoteHelperConnection } from '@moonweaveai/cantilune-experimental-environment'
import type { z } from 'zod'
import { leasedWorldOpener } from '../src/world.ts'

const IMAGE = `cantilune/env-core@sha256:${'a'.repeat(64)}`
const PROCESS_ID = 'a7b17d9c-5ebf-40d8-9e82-3d1ddae8517b'

interface Helper extends HelperConnection {
  readonly calls: string[]
}

function fakeHelper(options: { failAfterReads?: number } = {}): Helper {
  const calls: string[] = []
  const finished = Promise.withResolvers<{ outcome: { exitCode: number; signal: null }; spills: object; collected: object }>()
  void finished.promise.catch(() => {})
  const hello: Helper['ready'] = Promise.resolve({
    protocol: SSH_PROTOCOL_VERSION, hash: 'a'.repeat(64), kind: 'executable', platform: 'linux', nodeVersion: 'v22.0.0',
    executable: '/opt/cantilune/helper', root: '/run/cantilune-helper', workspace: '/workspace',
  })
  let reads = 0
  return {
    calls,
    get ready() { return options.failAfterReads !== undefined && reads++ >= options.failAfterReads ? Promise.reject(new Error('helper refused')) : hello },
    ptcLaunch: { kind: 'embedded', executable: '/opt/cantilune/helper' },
    request: <T>(method: string, _params: unknown, schema: z.ZodType<T>): Promise<T> => {
      calls.push(method)
      const endpoint = { path: '/run/cantilune-helper/s', capability: '0'.repeat(64) }
      switch (method) {
        case 'process.prepare': return Promise.resolve(schema.parse({ id: PROCESS_ID, streams: { stdin: endpoint, stdout: endpoint, stderr: endpoint } }))
        case 'process.start': return Promise.resolve(schema.parse({}))
        case 'process.done': return finished.promise.then(value => schema.parse(value))
        case 'process.wait': return Promise.resolve(schema.parse(true))
        case 'process.terminate':
          finished.resolve({ outcome: { exitCode: 0, signal: null }, spills: {}, collected: {} })
          return Promise.resolve(schema.parse(null))
        default: return Promise.reject(new Error(`unexpected ${method}`))
      }
    },
    connectStream: () => Promise.resolve(new Socket()),
    dispose: () => Promise.resolve(),
  }
}

describe('leasedWorldOpener', () => {
  let ctx: Context
  let helper: Helper
  let kind: 'remote-helper' | 'host'

  async function mount(options: { helper?: Helper } = {}): Promise<EnvironmentId> {
    helper = options.helper ?? fakeHelper()
    await ctx.plugin(RemoteHelperService)
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-04T08:00:00.000Z')), hostWorkspacePath: () => '/work' }), Config({ defaultImage: IMAGE, providers: ['docker'] }))
    const connection = (): RemoteHelperConnection => kind === 'host'
      ? {
        kind: 'host',
        isolation: 'same-world',
        providers: {
          fs: undefined,
          subprocess: { spawn: () => { throw new Error('not invoked in world test') } } as never,
          sandbox: undefined,
        },
        close: () => Promise.resolve(),
      }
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
    const spec = await ctx.environments.resolve({ provider: 'docker' })
    const record = await ctx.environments.provision(spec, { kind: 'session', id: 's1' }, { kind: 'system', id: 'test' })
    return record.id
  }

  beforeEach(async () => {
    ctx = new Context()
    kind = 'remote-helper'
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  })
  afterEach(async () => { await ctx.fiber.dispose() })

  it('leases the environment, runs processes through its helper, and releases everything on close', async () => {
    const id = await mount()
    const world = await leasedWorldOpener(ctx)({ environmentId: id, workspace: '/workspace', signal: new AbortController().signal })
    expect(world.workspace).toBe('/workspace')
    expect(ctx.remoteHelper.listConnections()).toHaveLength(1)
    expect(ctx.environments.activeLeaseCount(id)).toBe(1)
    const process = world.subprocess.spawn({
      argv: ['chromium'], cwd: '/workspace', graceMs: 20, env: {}, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
    })
    await expect.poll(() => helper.calls).toContain('process.start')
    const closing = world.close()
    expect(world.close()).toBe(world.close())
    await closing
    expect(helper.calls).toContain('process.terminate')
    await process.done
    expect(ctx.remoteHelper.listConnections()).toEqual([])
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('opens the world from the context of a plugin that does not inject the subprocess service', async () => {
    const id = await mount()
    let scoped: Context | undefined
    await ctx.plugin({ name: 'scoped-consumer', inject: ['environments', 'remoteHelper'], apply: (scope: Context) => { scoped = scope } })
    const world = await leasedWorldOpener(scoped as Context)({ environmentId: id, workspace: '/workspace', signal: new AbortController().signal })
    expect(typeof world.subprocess.spawn).toBe('function')
    await world.close()
  })

  it('names each consumer\'s connection by its label so two consumers can share one environment', async () => {
    const id = await mount()
    const request = { environmentId: id, workspace: '/workspace', signal: new AbortController().signal }
    const [browser, computer] = await Promise.all([leasedWorldOpener(ctx)(request), leasedWorldOpener(ctx, 'computer')(request)])
    expect(ctx.remoteHelper.listConnections().sort())
      .toEqual([`browser-use-env:${id}:1`, `computer-use-env:${id}:1`])
    await Promise.all([browser.close(), computer.close()])
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('refuses the Host environment and releases the lease', async () => {
    kind = 'host'
    const id = await mount()
    await expect(leasedWorldOpener(ctx)({ environmentId: id, workspace: '/work', signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'BROWSER_ENV_UNSUPPORTED' })
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
    expect(ctx.remoteHelper.listConnections()).toEqual([])
  })

  it('opens a host world with local subprocess when allowHostWorld is enabled', async () => {
    kind = 'host'
    const id = await mount()
    const world = await leasedWorldOpener(ctx, 'browser', { allowHostWorld: true })({
      environmentId: id,
      workspace: '/work',
      signal: new AbortController().signal,
    })
    expect(world.hostWorld).toBe(true)
    expect(world.workspace).toBe('/work')
    expect(typeof world.subprocess.spawn).toBe('function')
    expect(ctx.environments.activeLeaseCount(id)).toBe(1)
    await world.close()
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })

  it('releases the lease and the connection name when the runtime cannot start', async () => {
    const id = await mount({ helper: fakeHelper({ failAfterReads: 0 }) })
    await expect(leasedWorldOpener(ctx)({ environmentId: id, workspace: '/workspace', signal: new AbortController().signal })).rejects.toThrow('helper refused')
    expect(ctx.remoteHelper.listConnections()).toEqual([])
    expect(ctx.environments.activeLeaseCount(id)).toBe(0)
  })
})
