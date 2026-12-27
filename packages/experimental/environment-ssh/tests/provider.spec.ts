import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { z } from 'zod'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  EnvironmentError,
  EnvironmentId,
  HOST_IMAGE_REF,
  type EnvironmentActor,
  type EnvironmentLeaseHolder,
  type EnvironmentOwner,
  type EnvironmentSpec,
  type RemoteHelperConnection,
} from '@moonweaveai/orsus-experimental-environment'
import {
  apply,
  Config,
  createEnvironmentSshPlugin,
  inject,
  name,
  SshEnvironmentProvider,
  sshAliasOfImage,
  sshImageRef,
  type SshAliasConfig,
} from '../src/index.ts'
import { createFakeLinks, GPU_ALIAS, GPU_CONFIG, isolateSshHome, type FakeLinks } from './support.ts'

isolateSshHome()

const OWNER: EnvironmentOwner = { kind: 'resident', id: 'res-1' }
const ACTOR: EnvironmentActor = { kind: 'human', id: 'alice' }
const HOLDER: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }
const IDLE_MINUTES = 5

function sshConnection(connection: RemoteHelperConnection): Extract<RemoteHelperConnection, { kind: 'remote-helper' }> {
  if (connection.kind !== 'remote-helper') throw new Error(`expected a remote-helper connection, got ${connection.kind}`)
  return connection
}

async function expectCode(promise: PromiseLike<unknown>, code: string): Promise<EnvironmentError> {
  try {
    await promise
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    expect((error as EnvironmentError).code).toBe(code)
    return error as EnvironmentError
  }
  throw new Error(`expected ${code}, but the promise resolved`)
}

function specFor(alias: string, overrides: Partial<EnvironmentSpec> = {}): EnvironmentSpec {
  return {
    provider: 'ssh',
    isolation: 'remote',
    image: sshImageRef(alias),
    volumes: [],
    network: { posture: 'balanced' },
    resources: { cpus: 2, memoryMiB: 1024, gpus: 0 },
    idleSuspendMinutes: IDLE_MINUTES,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 10,
    ...overrides,
  }
}

describe('ssh environment provider through ctx.environments', () => {
  let ctx: Context
  let clock: FakeClock
  let media: MemoryStorageMedia
  let links: FakeLinks

  async function mountEnvironments(target: Context): Promise<void> {
    await target.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({
      providers: ['ssh'],
      idleSuspendMinutes: IDLE_MINUTES,
    }))
  }

  async function mountSsh(target: Context, aliases: Record<string, SshAliasConfig> = { [GPU_ALIAS]: GPU_CONFIG }): Promise<void> {
    await target.plugin(createEnvironmentSshPlugin({ links: links.factory }), Config({ aliases }))
  }

  beforeEach(async () => {
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    media = new MemoryStorageMedia()
    links = createFakeLinks()
    await mountMemoryStorageDomain(ctx, { media })
    await mountEnvironments(ctx)
    await mountSsh(ctx)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    expect(clock.pendingTimers).toBe(0)
  })

  async function provision(alias: string = GPU_ALIAS) {
    const spec = await ctx.environments.resolve({ provider: 'ssh', image: sshImageRef(alias) })
    return ctx.environments.provision(spec, OWNER, ACTOR)
  }

  it('registers the ssh provider and resolves it as a remote isolation level', async () => {
    expect(ctx.environments.listProviders()).toEqual(['host', 'ssh'])
    const spec = await ctx.environments.resolve({ provider: 'ssh', image: sshImageRef(GPU_ALIAS) })
    expect(spec).toMatchObject({ provider: 'ssh', isolation: 'remote', image: sshImageRef(GPU_ALIAS) })
  })

  it('binds an alias without contacting the host until the first lease', async () => {
    const record = await provision()
    expect(record).toMatchObject({ provider: 'ssh', isolation: 'remote', state: 'stopped' })
    expect(record.providerInstanceId).toBe(`ssh:${GPU_ALIAS}:${record.id}`)
    expect(links.opened).toHaveLength(0)
  })

  it('opens one helper link for concurrent leases and forwards requests over transport ssh', async () => {
    const record = await provision()
    const first = await ctx.environments.lease(record.id, HOLDER)
    const second = await ctx.environments.lease(record.id, { ...HOLDER, id: 'turn-2' })
    expect(links.opened).toHaveLength(1)
    expect(links.opened[0]!.alias).toBe(GPU_ALIAS)

    const connection = sshConnection(first.connection)
    expect(connection.transport).toBe('ssh')
    await expect(connection.connection.request('fs.resolve', { path: '/srv/work' }, z.unknown())).resolves.toEqual({
      method: 'fs.resolve',
      params: { path: '/srv/work' },
    })
    expect(links.opened[0]!.requests).toEqual([{ method: 'fs.resolve', params: { path: '/srv/work' } }])
    expect(ctx.environments.get(record.id)?.state).toBe('running')

    await first.release()
    await second.release()
  })

  it('suspends idle environments by releasing the link and relinks on the next lease', async () => {
    const record = await provision()
    const lease = await ctx.environments.lease(record.id, HOLDER)
    const connection = sshConnection(lease.connection)
    await lease.release()
    await clock.advance(IDLE_MINUTES * 60_000)

    expect(ctx.environments.get(record.id)?.state).toBe('suspended')
    expect(links.opened[0]!.disposals).toBe(1)
    await expectCode(connection.connection.request('fs.stat', {}, z.unknown()), 'ENVIRONMENT_LEASE_EXPIRED')

    const resumed = await ctx.environments.lease(record.id, HOLDER)
    expect(links.opened).toHaveLength(2)
    await expect(sshConnection(resumed.connection).connection.request('hello', {}, z.unknown())).resolves.toBeDefined()
    await resumed.release()
  })

  it('destroys by releasing the link and forgetting the instance without remote deletion', async () => {
    const record = await provision()
    const lease = await ctx.environments.lease(record.id, HOLDER)
    await ctx.environments.destroy(record.id, ACTOR, { keepVolumes: false })

    expect(lease.active).toBe(false)
    expect(links.opened[0]!.disposals).toBe(1)
    expect(links.opened[0]!.requests).toEqual([])
    expect(ctx.environments.get(record.id)?.state).toBe('destroyed')
    await expectCode(ctx.environments.lease(record.id, HOLDER), 'ENVIRONMENT_INVALID_STATE')
  })

  it('reports snapshot and restore as unsupported', async () => {
    const record = await provision()
    await expectCode(ctx.environments.snapshot(record.id, 'before', ACTOR), 'ENVIRONMENT_UNSUPPORTED_OPERATION')
    await expectCode(ctx.environments.restore(record.id, 'snap' as never, ACTOR), 'ENVIRONMENT_SNAPSHOT_NOT_FOUND')
  })

  it('fails a lease with ENVIRONMENT_PROVIDER_UNAVAILABLE when the helper does not verify', async () => {
    links.failWith = new Error('SSH helper digest differs from the configured artifact')
    const record = await provision()
    const error = await expectCode(ctx.environments.lease(record.id, HOLDER), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('digest differs')
    expect(error.cause).toBe(links.failWith)
    expect(ctx.environments.activeLeaseCount(record.id)).toBe(0)
    expect(ctx.environments.get(record.id)?.state).toBe('failed')
  })

  it('rejects an image that names no configured alias', async () => {
    const spec = await ctx.environments.resolve({ provider: 'ssh', image: sshImageRef('other-box') })
    const error = await expectCode(ctx.environments.provision(spec, OWNER, ACTOR), 'ENVIRONMENT_INPUT_INVALID')
    expect(error.message).not.toContain(GPU_ALIAS)
    await expectCode(ctx.environments.resolve({ provider: 'ssh', image: HOST_IMAGE_REF }), 'ENVIRONMENT_INPUT_INVALID')
    await expectCode(ctx.environments.resolve({ provider: 'ssh', desktopProfile: 'gui' }), 'ENVIRONMENT_INPUT_INVALID')
  })

  it('releases links and unregisters the provider when the plugin is disposed', async () => {
    const record = await provision()
    const lease = await ctx.environments.lease(record.id, HOLDER)
    expect(lease.active).toBe(true)
    await ctx.fiber.dispose()
    expect(links.opened[0]!.disposals).toBe(1)
  })

  it('reconnects an environment persisted as running after a process restart', async () => {
    const record = await provision()
    const lease = await ctx.environments.lease(record.id, HOLDER)
    expect(lease.active).toBe(true)
    await ctx.fiber.dispose()
    expect(links.opened).toHaveLength(1)

    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media })
    await mountEnvironments(ctx)
    await mountSsh(ctx)
    expect(ctx.environments.get(record.id)?.state).toBe('running')
    const again = await ctx.environments.lease(record.id, HOLDER)
    expect(links.opened).toHaveLength(2)
    await expect(sshConnection(again.connection).connection.request('hello', {}, z.unknown())).resolves.toBeDefined()
    await again.release()
  })

  it('skips destroyed and instance-less records when rehydrating', async () => {
    const gone = await provision()
    await ctx.environments.destroy(gone.id, ACTOR, { keepVolumes: false })
    const kept = await provision()
    await ctx.fiber.dispose()

    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media })
    await mountEnvironments(ctx)
    await mountSsh(ctx)
    const lease = await ctx.environments.lease(kept.id, HOLDER)
    expect(links.opened).toHaveLength(1)
    await lease.release()
    await clock.advance(IDLE_MINUTES * 60_000)
  })
})

describe('ssh environment provider options and configuration', () => {
  let ctx: Context
  let links: FakeLinks

  beforeEach(async () => {
    ctx = new Context()
    links = createFakeLinks()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({ clock: createFakeClock(new Date('2026-12-03T08:00:00.000Z')) }), EnvironmentConfig({}))
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  function load(aliases: Record<string, SshAliasConfig>): void {
    createEnvironmentSshPlugin({ links: links.factory }).apply(ctx, { aliases })
  }

  it('exposes plugin identity and schema defaults', () => {
    const plugin = createEnvironmentSshPlugin({ links: links.factory })
    expect(plugin).toMatchObject({ name, inject })
    expect(name).toBe('environment-ssh')
    expect(Config({ aliases: { a: GPU_CONFIG } }).aliases).toMatchObject({ a: { helper: '/opt/orsus/helper' } })
    expect(Config({}).aliases).toEqual({})
    expect(Config({ aliases: [] }).aliases).toEqual([])
  })

  it('loads cleanly with empty aliases ({} or []) so dynamic SSH profiles can be added at runtime', () => {
    createEnvironmentSshPlugin({ links: links.factory }).apply(ctx, { aliases: [] })
    expect(ctx.environments.listProviders()).toEqual(['host', 'ssh'])
    expect(ctx.sshProfiles).toBeDefined()
  })

  it('validates Windows knownHostsFile paths against the configured platform', () => {
    createEnvironmentSshPlugin({
      links: links.factory,
      profiles: { platform: 'win32' },
    }).apply(ctx, { aliases: [], knownHostsFile: 'C:\\ProgramData\\ssh\\ssh_known_hosts' })
    expect(ctx.environments.listProviders()).toEqual(['host', 'ssh'])
  })

  it('refuses a saved profile shadowing a static alias', async () => {
    load({ server: GPU_CONFIG })
    await expect(ctx.sshProfiles.upsertProfile({ alias: 'server', host: 'new.example' })).rejects.toThrow('already in use')
  })

  it('registers through the default module entry over the SSH connection links', () => {
    apply(ctx, { aliases: { a: GPU_CONFIG } })
    expect(ctx.environments.listProviders()).toEqual(['host', 'ssh'])
  })

  it('fails at load for misconfiguration', () => {
    expect(() => { apply(ctx, { knownHostsFile: 'relative' }) }).toThrow('knownHostsFile')
    const repeated = { alias: 'server', ...GPU_CONFIG }
    expect(() => { apply(ctx, { aliases: [repeated, repeated] }) }).toThrow('duplicate static alias')
    const cases: [Record<string, SshAliasConfig>, string][] = [
      [{ 'bad@alias': GPU_CONFIG }, 'must start with a letter or digit'],
      [{ a: { ...GPU_CONFIG, helper: 'relative/helper' } }, '`helper` must be an absolute'],
      [{ a: { ...GPU_CONFIG, workspace: 'work' } }, '`workspace` must be an absolute'],
      [{ a: { ...GPU_CONFIG, helperHash: 'XYZ' } }, '`helperHash` must be a lowercase SHA-256'],
      [{ a: Object.assign({}, GPU_CONFIG, { extra: 1 }) }, 'unknown key "extra"'],
      [{ a: { ...GPU_CONFIG, launch: Object.assign({}, GPU_CONFIG.launch, { extra: 1 }) } }, 'unknown key "launch.extra"'],
      [{ a: { ...GPU_CONFIG, launch: { kind: 'node-script', node: 'node' } } }, '`launch.node` must be an absolute'],
      [{ a: { ...GPU_CONFIG, launch: { kind: 'node-script', node: '/usr/bin/node', bootstrapPath: '/b.js' } } }, 'must be set together'],
      [{ a: { ...GPU_CONFIG, launch: { kind: 'node-script', node: '/usr/bin/node', bootstrapPath: 'b.js', bootstrapHash: 'b'.repeat(64) } } }, '`launch.bootstrapPath` must be an absolute'],
      [{ a: { ...GPU_CONFIG, launch: { kind: 'node-script', node: '/usr/bin/node', bootstrapPath: '/b.js', bootstrapHash: 'nope' } } }, '`launch.bootstrapHash` must be a lowercase'],
    ]
    for (const [aliases, message] of cases) expect(() => { load(aliases) }).toThrow(message)
    expect(() => { createEnvironmentSshPlugin({ links: links.factory }).apply(ctx, { aliases: { a: GPU_CONFIG }, extra: 1 } as never) })
      .toThrow('unknown config key "extra"')
    expect(ctx.environments.listProviders()).toEqual(['host'])
  })

  it('accepts a GPU offer and rejects a negative, fractional, or oversized one at load', () => {
    load({ a: { ...GPU_CONFIG, gpus: 4 } })
    expect(ctx.environments.listProviders()).toEqual(['host', 'ssh'])
    for (const gpus of [-1, 1.5, 1025]) {
      expect(() => { createEnvironmentSshPlugin({ links: links.factory }).apply(ctx, { aliases: { b: { ...GPU_CONFIG, gpus } } }) }).toThrow('alias "b": `gpus`')
    }
  })

  it('accepts a node-script launch with a paired bootstrap', () => {
    load({
      a: {
        ...GPU_CONFIG,
        launch: { kind: 'node-script', node: '/usr/bin/node', bootstrapPath: '/b.js', bootstrapHash: 'b'.repeat(64) },
      },
    })
    expect(ctx.environments.listProviders()).toEqual(['host', 'ssh'])
  })
})

describe('SshEnvironmentProvider', () => {
  const id = EnvironmentId('env_1')
  let links: FakeLinks
  let provider: SshEnvironmentProvider

  function makeProvider(platform: NodeJS.Platform = 'linux', aliases: Record<string, SshAliasConfig> = { [GPU_ALIAS]: GPU_CONFIG }): SshEnvironmentProvider {
    return new SshEnvironmentProvider({ aliases: new Map(Object.entries(aliases)), links: links.factory, platform })
  }

  beforeEach(() => {
    links = createFakeLinks()
    provider = makeProvider()
  })

  async function created(): Promise<string> {
    return (await provider.create(specFor(GPU_ALIAS), id)).instanceId
  }

  it('probes by client platform and alias count without contacting a host', async () => {
    await expect(provider.probe()).resolves.toMatchObject({ available: true, isolation: 'remote', runtime: 'ssh (1 bound alias)' })
    await expect(makeProvider('darwin', { a: GPU_CONFIG, b: GPU_CONFIG }).probe()).resolves.toMatchObject({ runtime: 'ssh (2 bound aliases)' })
    await expect(makeProvider('win32').probe()).resolves.toMatchObject({ available: true, isolation: 'remote', runtime: 'ssh (1 bound alias)' })
    expect(new SshEnvironmentProvider({ aliases: new Map(), links: links.factory }).kind).toBe('ssh')
    expect(links.opened).toHaveLength(0)
  })

  it('rejects every operation on an already aborted signal', async () => {
    const instanceId = await created()
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    const { signal } = controller
    const calls = [
      provider.probe(signal),
      provider.create(specFor(GPU_ALIAS), id, signal),
      provider.start(instanceId, signal),
      provider.stop(instanceId, signal),
      provider.pause(instanceId, signal),
      provider.remove(instanceId, false, signal),
      provider.connect(instanceId, signal),
      provider.stats(instanceId, signal),
    ]
    for (const call of calls) await expect(call).rejects.toThrow('cancelled')
    expect(links.opened).toHaveLength(0)
  })

  it('reports unknown instances', async () => {
    await expectCode(provider.start('nope'), 'ENVIRONMENT_NOT_FOUND')
    await expectCode(provider.stop('nope'), 'ENVIRONMENT_NOT_FOUND')
    await expectCode(provider.connect('nope'), 'ENVIRONMENT_NOT_FOUND')
    await expectCode(provider.stats('nope'), 'ENVIRONMENT_NOT_FOUND')
    await expect(provider.remove('nope', false)).resolves.toBeUndefined()
  })

  it('creates with the alias workspace and refuses foreign images', async () => {
    await expect(provider.create(specFor(GPU_ALIAS), id)).resolves.toEqual({
      instanceId: `ssh:${GPU_ALIAS}:env_1`,
      workspacePath: '/srv/work',
    })
    await expectCode(provider.create(specFor('absent'), id), 'ENVIRONMENT_INPUT_INVALID')
    await expectCode(provider.create(specFor(GPU_ALIAS, { image: HOST_IMAGE_REF }), id), 'ENVIRONMENT_INPUT_INVALID')
  })

  it('starts idempotently, shares the link across connections, and reports stats', async () => {
    const instanceId = await created()
    await expect(provider.stats(instanceId)).resolves.toEqual({ memoryMiB: 0, cpuSeconds: 0, running: false })
    await provider.start(instanceId)
    await provider.start(instanceId)
    const a = await provider.connect(instanceId)
    const b = await provider.connect(instanceId)
    expect(links.opened).toHaveLength(1)
    expect(a).not.toBe(b)
    await expect(provider.stats(instanceId)).resolves.toEqual({ memoryMiB: 1024, cpuSeconds: 0, running: true })
  })

  it('refuses connections while stopped and closes handles on stop', async () => {
    const instanceId = await created()
    await expectCode(provider.connect(instanceId), 'ENVIRONMENT_INVALID_STATE')
    await provider.start(instanceId)
    const connection = sshConnection(await provider.connect(instanceId))
    await connection.close()
    await connection.close()
    await expectCode(connection.connection.request('x', {}, z.unknown()), 'ENVIRONMENT_INVALID_STATE')

    const live = sshConnection(await provider.connect(instanceId))
    await provider.stop(instanceId)
    await expectCode(live.connection.request('x', {}, z.unknown()), 'ENVIRONMENT_INVALID_STATE')
    expect(() => live.connection.ptcLaunch).toThrow('not running')
    await expectCode(live.connection.connectStream({ path: '/run/orsus-helper/s', capability: 'c'.repeat(64) }), 'ENVIRONMENT_INVALID_STATE')
    expect(links.opened[0]!.disposals).toBe(1)
    await provider.stop(instanceId)
    expect(links.opened[0]!.disposals).toBe(1)
  })

  it('pause releases the link like stop', async () => {
    const instanceId = await created()
    await provider.start(instanceId)
    await provider.pause(instanceId)
    expect(links.opened[0]!.disposals).toBe(1)
  })

  it('coalesces concurrent opens and gives a stop that races an open a released link', async () => {
    const instanceId = await created()
    const release = links.hold()
    const starting = provider.start(instanceId)
    const connecting = provider.start(instanceId)
    const stopping = provider.stop(instanceId)
    release()
    await expectCode(starting, 'ENVIRONMENT_INVALID_STATE')
    await expectCode(connecting, 'ENVIRONMENT_INVALID_STATE')
    await expect(stopping).resolves.toBeUndefined()
    expect(links.opened).toHaveLength(0)
    await expectCode(provider.connect(instanceId), 'ENVIRONMENT_INVALID_STATE')
  })

  it('lets a stop that races a failing open settle without reporting the open error twice', async () => {
    const instanceId = await created()
    const release = links.hold()
    links.failWith = new Error('connection refused')
    const starting = provider.start(instanceId)
    const stopping = provider.stop(instanceId)
    release()
    await expectCode(starting, 'ENVIRONMENT_INVALID_STATE')
    await expect(stopping).resolves.toBeUndefined()
  })

  it('wraps an open failure and leaves the instance stopped', async () => {
    const instanceId = await created()
    links.failWith = new Error('connection refused')
    await expectCode(provider.start(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    await expect(provider.stats(instanceId)).resolves.toMatchObject({ running: false })
    links.failWith = 'not an error' as never
    const error = await expectCode(provider.start(instanceId), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('not an error')
  })

  it('reports the abort reason when cancelled while opening', async () => {
    const instanceId = await created()
    const controller = new AbortController()
    const release = links.hold()
    const starting = provider.start(instanceId, controller.signal)
    controller.abort(new Error('cancelled'))
    await expect(starting).rejects.toThrow('cancelled')
    release()
    await provider.stop(instanceId)
  })

  it('refuses new work once disposed', async () => {
    const instanceId = await created()
    await provider.dispose()
    await expectCode(provider.create(specFor(GPU_ALIAS), id), 'ENVIRONMENT_CLOSED')
    await expectCode(provider.remove(instanceId, false), 'ENVIRONMENT_CLOSED')
    await expectCode(provider.stats(instanceId), 'ENVIRONMENT_CLOSED')
    await expectCode(provider.start(instanceId), 'ENVIRONMENT_CLOSED')
  })

  describe('GPU offer', () => {
    const OFFER: SshAliasConfig = { ...GPU_CONFIG, gpus: 2 }
    const GPU_SPEC = specFor(GPU_ALIAS, { resources: { cpus: 2, memoryMiB: 1024, gpus: 2 } })
    let now: number

    function gpuProvider(aliases: Record<string, SshAliasConfig> = { [GPU_ALIAS]: OFFER }): SshEnvironmentProvider {
      return new SshEnvironmentProvider({ aliases: new Map(Object.entries(aliases)), links: links.factory, platform: 'linux', now: () => now })
    }

    beforeEach(() => {
      now = Date.parse('2026-12-03T10:00:00Z')
    })

    it('refuses an environment that asks for more GPUs than the alias offers, naming the setting to change', async () => {
      const none = await expectCode(provider.create(GPU_SPEC, id), 'ENVIRONMENT_INPUT_INVALID')
      expect(none.message).toContain('offers 0 GPU(s) to environments but the environment asks for 2')
      expect(none.message).toContain(`aliases.${GPU_ALIAS}.gpus`)
      const some = gpuProvider()
      await expectCode(some.create(specFor(GPU_ALIAS, { resources: { cpus: 1, memoryMiB: 512, gpus: 3 } }), id), 'ENVIRONMENT_INPUT_INVALID')
      await expect(some.create(GPU_SPEC, id)).resolves.toMatchObject({ workspacePath: GPU_CONFIG.workspace })
    })

    it('refuses a reconfiguration beyond the offer and keeps the old resources', async () => {
      const some = gpuProvider()
      const instanceId = (await some.create(specFor(GPU_ALIAS), id)).instanceId
      await expectCode(some.reconfigure(instanceId, specFor(GPU_ALIAS, { resources: { cpus: 1, memoryMiB: 512, gpus: 3 } })), 'ENVIRONMENT_INPUT_INVALID')
      await some.reconfigure(instanceId, GPU_SPEC)
      await some.start(instanceId)
      now += 10_000
      await expect(some.stats(instanceId)).resolves.toMatchObject({ gpuSeconds: 20 })
    })

    it('refuses GPUs after the alias was dropped from the configuration', async () => {
      const dropped = gpuProvider({ other: OFFER })
      dropped.hydrate('ssh:gpu-box:env_9', EnvironmentId('env_9'), GPU_SPEC, false)
      await expectCode(dropped.reconfigure('ssh:gpu-box:env_9', GPU_SPEC), 'ENVIRONMENT_INPUT_INVALID')
    })

    it('keeps the GPU offer out of the settings of the helper link', async () => {
      const some = gpuProvider()
      await some.start((await some.create(GPU_SPEC, id)).instanceId)
      expect(links.configs).toEqual([GPU_CONFIG])
      expect(links.configs[0]).not.toHaveProperty('gpus')
    })

    it('reports GPU seconds from the start of the running environment and stops counting at stop', async () => {
      const some = gpuProvider()
      const instanceId = (await some.create(GPU_SPEC, id)).instanceId
      await expect(some.stats(instanceId)).resolves.toEqual({ memoryMiB: 0, cpuSeconds: 0, running: false })
      await some.start(instanceId)
      now += 30_000
      await some.start(instanceId)
      await expect(some.stats(instanceId)).resolves.toEqual({ memoryMiB: 1024, cpuSeconds: 0, gpuSeconds: 60, running: true })
      now -= 60_000
      await expect(some.stats(instanceId)).resolves.toMatchObject({ gpuSeconds: 0 })
      now += 90_000
      await some.stop(instanceId)
      await expect(some.stats(instanceId)).resolves.toEqual({ memoryMiB: 0, cpuSeconds: 0, running: false })
      await some.start(instanceId)
      await expect(some.stats(instanceId)).resolves.toMatchObject({ gpuSeconds: 0 })
    })

    it('counts a hydrated running environment from its hydration and reports nothing for environments without GPUs', async () => {
      const some = gpuProvider()
      some.hydrate('ssh:gpu-box:env_9', EnvironmentId('env_9'), GPU_SPEC, true)
      now += 5000
      await expect(some.stats('ssh:gpu-box:env_9')).resolves.toMatchObject({ gpuSeconds: 10, running: true })
      const plain = (await some.create(specFor(GPU_ALIAS), id)).instanceId
      await some.start(plain)
      expect(await some.stats(plain)).not.toHaveProperty('gpuSeconds')
    })
  })

  it('adopts a replaced spec for stats while stopped', async () => {
    const instanceId = await created()
    await provider.reconfigure(instanceId, { ...specFor(GPU_ALIAS), resources: { cpus: 1, memoryMiB: 4096, gpus: 0 } })
    await provider.start(instanceId)
    await expect(provider.stats(instanceId)).resolves.toMatchObject({ memoryMiB: 4096 })
    await expectCode(provider.reconfigure('nope', specFor(GPU_ALIAS)), 'ENVIRONMENT_NOT_FOUND')
  })

  it('waits for an open with a live signal and lets the connection handle dispose itself', async () => {
    const instanceId = await created()
    const controller = new AbortController()
    await provider.start(instanceId, controller.signal)
    const connection = sshConnection(await provider.connect(instanceId, controller.signal))
    await connection.connection.dispose()
    await expectCode(connection.connection.request('x', {}, z.unknown()), 'ENVIRONMENT_INVALID_STATE')
    expect(links.opened[0]!.requests).toHaveLength(0)
  })

  it('surfaces a link open failure to a caller waiting with a live signal', async () => {
    const instanceId = await created()
    links.failWith = new Error('connection refused')
    await expectCode(provider.start(instanceId, new AbortController().signal), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
  })

  it('disposes a link that finished opening after the instance was released', async () => {
    const instanceId = await created()
    const gate = Promise.withResolvers<undefined>()
    let disposals = 0
    const slow = new SshEnvironmentProvider({
      aliases: new Map([[GPU_ALIAS, GPU_CONFIG]]),
      platform: 'linux',
      links: {
        open: async (alias, config) => {
          await gate.promise
          const link = await links.factory.open(alias, config)
          return { connection: link.connection, dispose: () => { disposals++; return link.dispose() } }
        },
      },
    })
    const slowId = (await slow.create(specFor(GPU_ALIAS), id)).instanceId
    expect(instanceId).toBe(slowId)
    const starting = slow.start(slowId)
    const stopping = slow.stop(slowId)
    gate.resolve(undefined)
    await expectCode(starting, 'ENVIRONMENT_INVALID_STATE')
    await stopping
    expect(disposals).toBe(1)
  })

  it.each([0, 1, 2, 3, 4, 5, 6, 8, 10, 12])('settles a start or connect that races a stop after %i ticks', async (ticks) => {
    const instanceId = await created()
    const release = links.hold()
    const starting = provider.start(instanceId)
    const connecting = provider.connect(instanceId).catch((error: unknown) => error)
    release()
    for (let tick = 0; tick < ticks; tick++) await Promise.resolve()
    const stopping = provider.stop(instanceId)
    await Promise.allSettled([starting, connecting, stopping])
    expect(links.opened.every(link => link.disposals === 1)).toBe(true)
  })

  it('removes instances, releasing the link even when remote cleanup fails', async () => {
    const instanceId = await created()
    await provider.start(instanceId)
    links.disposeFails = true
    await provider.stop(instanceId)
    await provider.start(instanceId)
    await expect(provider.remove(instanceId, true)).rejects.toThrow('remote cleanup failed')
    await expectCode(provider.stats(instanceId), 'ENVIRONMENT_NOT_FOUND')
  })

  it('hydrates running records lazily and ignores duplicates and foreign images', async () => {
    const spec = specFor(GPU_ALIAS)
    provider.hydrate('ssh:gpu-box:env_9', EnvironmentId('env_9'), spec, true)
    provider.hydrate('ssh:gpu-box:env_9', EnvironmentId('env_9'), spec, false)
    provider.hydrate('other', EnvironmentId('env_8'), specFor(GPU_ALIAS, { image: HOST_IMAGE_REF }), true)
    await expectCode(provider.stats('other'), 'ENVIRONMENT_NOT_FOUND')
    expect(links.opened).toHaveLength(0)
    const connection = await provider.connect('ssh:gpu-box:env_9')
    expect(connection.kind).toBe('remote-helper')
    expect(links.opened).toHaveLength(1)

    provider.hydrate('ssh:gpu-box:env_7', EnvironmentId('env_7'), spec, false)
    await expectCode(provider.connect('ssh:gpu-box:env_7'), 'ENVIRONMENT_INVALID_STATE')
  })

  it('fails honestly when a hydrated alias is no longer configured', async () => {
    const dropped = makeProvider('linux', { other: GPU_CONFIG })
    dropped.hydrate('ssh:gpu-box:env_9', EnvironmentId('env_9'), specFor(GPU_ALIAS), true)
    const error = await expectCode(dropped.connect('ssh:gpu-box:env_9'), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('no longer configured')
    await expectCode(dropped.start('ssh:gpu-box:env_9'), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
  })

  it('disposes every link and reports a release failure after releasing the rest', async () => {
    const first = (await provider.create(specFor(GPU_ALIAS), EnvironmentId('env_a'))).instanceId
    const second = (await provider.create(specFor(GPU_ALIAS), EnvironmentId('env_b'))).instanceId
    await provider.start(first)
    links.disposeFails = true
    await provider.start(second)
    await expect(provider.dispose()).rejects.toThrow('remote cleanup failed')
    expect(links.opened.map(link => link.disposals)).toEqual([1, 1])
    await expect(provider.dispose()).resolves.toBeUndefined()
  })
})

describe('SSH alias image references', () => {
  it('round-trips an alias through a digest-pinned image reference', () => {
    expect(sshImageRef('gpu-box')).toBe(`ssh/gpu-box@sha256:${'0'.repeat(64)}`)
    expect(sshAliasOfImage(sshImageRef('gpu.box_1'))).toBe('gpu.box_1')
    expect(sshAliasOfImage(HOST_IMAGE_REF)).toBeUndefined()
    expect(sshAliasOfImage(`ssh/gpu-box@sha256:${'1'.repeat(64)}`)).toBeUndefined()
  })
})
