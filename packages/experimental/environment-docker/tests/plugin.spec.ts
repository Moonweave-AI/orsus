import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  Config as EnvironmentConfig,
  createEnvironmentPlugin,
  type EnvironmentActor,
  type EnvironmentLeaseHolder,
  type EnvironmentOwner,
  type RemoteHelperConnection,
} from '@moonweaveai/cantilune-experimental-environment'
import { apply, Config, createEnvironmentDockerPlugin, inject, name, type EgressRequest, type EgressSeam } from '../src/index.ts'
import { FakeEngine } from './support/fake-engine.ts'
import { HOST, IMAGE, expectCode, privateRoot, removeRoot } from './support/fixtures.ts'
import { createFakeHelpers, type FakeHelpers } from './support/helpers.ts'

const OWNER: EnvironmentOwner = { kind: 'resident', id: 'res-1' }
const ACTOR: EnvironmentActor = { kind: 'human', id: 'alice' }
const HOLDER: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }
const IDLE_MINUTES = 5

function remoteHelper(connection: RemoteHelperConnection): Extract<RemoteHelperConnection, { kind: 'remote-helper' }> {
  if (connection.kind !== 'remote-helper') throw new Error(`expected a remote-helper connection, got ${connection.kind}`)
  return connection
}

describe('docker provider through ctx.environments', () => {
  let ctx: Context
  let clock: FakeClock
  let media: MemoryStorageMedia
  let engine: FakeEngine
  let root: string
  let helpers: FakeHelpers

  async function mountEnvironments(target: Context): Promise<void> {
    await target.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({
      providers: ['docker'],
      idleSuspendMinutes: IDLE_MINUTES,
      defaultImage: IMAGE,
    }))
  }

  async function mountDocker(target: Context): Promise<void> {
    await target.plugin(
      createEnvironmentDockerPlugin({ helpers: helpers.factory, host: HOST }),
      Config({ socketPath: engine.socketPath, socketRoot: root, requestTimeoutMs: 2000 }),
    )
  }

  beforeEach(async () => {
    engine = await FakeEngine.start()
    engine.images.add(IMAGE)
    root = await privateRoot()
    helpers = createFakeHelpers()
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    media = new MemoryStorageMedia()
    await mountMemoryStorageDomain(ctx, { media })
    await mountEnvironments(ctx)
    await mountDocker(ctx)
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    expect(clock.pendingTimers).toBe(0)
    await engine.close()
    await removeRoot(root)
  })

  function recordingEgress(): { seam: EgressSeam; attaches: EgressRequest[] } {
    const attaches: EgressRequest[] = []
    const seam: EgressSeam = {
      attach: (request) => {
        attaches.push(request)
        return Promise.resolve({ env: { HTTPS_PROXY: 'http://127.0.0.1:3128' }, extraHosts: [], mounts: [], relays: [], connect: () => { throw new Error('unused') }, release: () => Promise.resolve() })
      },
    }
    return { seam, attaches }
  }

  async function provision() {
    const spec = await ctx.environments.resolve({ provider: 'docker', network: { posture: 'disabled' } })
    return ctx.environments.provision(spec, OWNER, ACTOR)
  }

  it('exposes plugin identity', () => {
    expect(name).toBe('environment-docker')
    expect(inject).toEqual(['environments'])
    expect(createEnvironmentDockerPlugin({})).toMatchObject({ name, inject })
  })

  it('registers the docker provider and resolves it as container isolation', async () => {
    expect(ctx.environments.listProviders()).toEqual(['host', 'docker'])
    await expect(ctx.environments.resolve({ provider: 'docker' })).resolves.toMatchObject({ provider: 'docker', isolation: 'container', image: IMAGE })
  })

  it('selects the provider by probe and reports an unreachable Engine without falling back to the host', async () => {
    await expect(ctx.environments.resolve({})).resolves.toMatchObject({ provider: 'docker' })
    engine.rules.push({ match: () => true, status: 0, destroy: true })
    const error = await expectCode(ctx.environments.resolve({}), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.probeResults?.[0]).toMatchObject({ kind: 'docker', available: false })
    expect(JSON.stringify(error.probeResults)).not.toContain('/tmp')
  })

  it('provisions a stopped container, runs it on the first lease, and suspends it when idle', async () => {
    const record = await provision()
    expect(record).toMatchObject({ provider: 'docker', isolation: 'container', state: 'stopped', providerInstanceId: `cantilune-${record.id}` })
    expect(engine.containers.get(`cantilune-${record.id}`)?.running).toBe(false)

    const lease = await ctx.environments.lease(record.id, HOLDER)
    expect(remoteHelper(lease.connection).transport).toBe('exec-stdio')
    expect(engine.containers.get(`cantilune-${record.id}`)?.running).toBe(true)
    await expect(ctx.environments.stats(record.id)).resolves.toMatchObject({ running: true, memoryMiB: 200 })

    await lease.release()
    await clock.advance(IDLE_MINUTES * 60_000)
    await vi.waitFor(() => { expect(ctx.environments.get(record.id)?.state).toBe('suspended') })
    expect(engine.containers.get(`cantilune-${record.id}`)?.running).toBe(false)
    expect(helpers.clients[0]!.disposals).toBe(1)
  })

  it('adopts a replaced resource allocation of a stopped environment through reconfigure', async () => {
    const record = await provision()
    await ctx.environments.updateRecord(record.id, record.revision, { resources: { cpus: 4, memoryMiB: 2048, gpus: 0 } })
    expect(engine.containers.get(`cantilune-${record.id}`)?.body.HostConfig).toMatchObject({ Memory: 2048 * 1024 * 1024 })
  })

  it('destroys by removing the container, network, volumes, and socket directory', async () => {
    const record = await provision()
    const lease = await ctx.environments.lease(record.id, HOLDER)
    await ctx.environments.destroy(record.id, ACTOR, { keepVolumes: false })
    expect(lease.active).toBe(false)
    expect(engine.containers.size + engine.networks.size + engine.volumes.size).toBe(0)
    expect(ctx.environments.get(record.id)?.state).toBe('destroyed')
  })

  it('records a failed provision when the engine refuses and leaves no object behind', async () => {
    engine.rules.push({ match: request => request.path === '/containers/create', status: 500 })
    const spec = await ctx.environments.resolve({ provider: 'docker' })
    await expectCode(ctx.environments.provision(spec, OWNER, ACTOR), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(engine.networks.size + engine.volumes.size + engine.containers.size).toBe(0)
  })

  it('stops containers when the plugin is disposed and restarts a running record after a process restart', async () => {
    const record = await provision()
    const lease = await ctx.environments.lease(record.id, HOLDER)
    expect(lease.active).toBe(true)
    await ctx.fiber.dispose()
    expect(engine.containers.get(`cantilune-${record.id}`)?.running).toBe(false)

    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media })
    await mountEnvironments(ctx)
    await mountDocker(ctx)
    expect(ctx.environments.get(record.id)?.state).toBe('running')
    const again = await ctx.environments.lease(record.id, HOLDER)
    expect(engine.containers.get(`cantilune-${record.id}`)?.running).toBe(true)
    await again.release()
    await clock.advance(IDLE_MINUTES * 60_000)
  })

  it('attaches to the egress service mounted from the same configuration', async () => {
    const egress = recordingEgress()
    ctx.provide('egress' as string, egress.seam)
    const spec = await ctx.environments.resolve({ provider: 'docker', network: { posture: 'strict' } })
    const record = await ctx.environments.provision(spec, OWNER, ACTOR)
    expect(egress.attaches).toEqual([{ environmentId: record.id, networkName: `cantilune-net-${record.id}`, policy: { posture: 'strict' } }])
    expect(engine.containers.get(`cantilune-${record.id}`)?.body).toMatchObject({ Env: ['HTTPS_PROXY=http://127.0.0.1:3128'] })
  })

  it('keeps hydrated running containers alive when egress mounts asynchronously after environment-docker and re-attaches once ctx.egress arrives', async () => {
    const firstEgress = recordingEgress()
    ctx.provide('egress' as string, firstEgress.seam)
    const spec = await ctx.environments.resolve({ provider: 'docker', network: { posture: 'strict' } })
    const record = await ctx.environments.provision(spec, OWNER, ACTOR)
    const firstLease = await ctx.environments.lease(record.id, HOLDER)
    expect(firstLease.active).toBe(true)
    await ctx.fiber.dispose()

    // Simulate a Host restart where environment-docker loads before async environment-egress finishes apply().
    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media })
    await mountEnvironments(ctx)
    await mountDocker(ctx)
    // Container was not erroneously stopped or bricked while waiting for ctx.egress.
    const secondEgress = recordingEgress()
    ctx.provide('egress' as string, secondEgress.seam)
    await vi.waitFor(() => { expect(secondEgress.attaches).toHaveLength(1) })
    const lease = await ctx.environments.lease(record.id, HOLDER)
    expect(lease.active).toBe(true)
    expect(engine.containers.get(`cantilune-${record.id}`)?.running).toBe(true)
    await lease.release()
    await clock.advance(IDLE_MINUTES * 60_000)
  })

  it('re-attaches an already attached container when the egress service reloads in process', async () => {
    const first = recordingEgress()
    const second = recordingEgress()
    let released = 0
    const mountEgress = async (recording: ReturnType<typeof recordingEgress>) => ctx.plugin({
      name: 'fake-egress',
      apply: (egressCtx) => { egressCtx.provide('egress' as string, recording.seam) },
    })
    const fiber = await mountEgress(first)
    const attach = first.seam.attach.bind(first.seam)
    first.seam.attach = async (request, signal) => {
      const attachment = await attach(request, signal)
      return { ...attachment, release: () => { released += 1; return Promise.resolve() } }
    }
    const spec = await ctx.environments.resolve({ provider: 'docker', network: { posture: 'strict' } })
    await ctx.environments.provision(spec, OWNER, ACTOR)
    expect(first.attaches).toHaveLength(1)

    await fiber.dispose()
    await vi.waitFor(() => { expect(released).toBe(1) })
    await mountEgress(second)
    await vi.waitFor(() => { expect(second.attaches).toHaveLength(1) })
  })

  it('prefers the egress option over the mounted service', async () => {
    const mounted = recordingEgress()
    const optioned = recordingEgress()
    const other = new Context()
    await mountMemoryStorageDomain(other, { media: new MemoryStorageMedia() })
    await other.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ providers: ['docker'], defaultImage: IMAGE }))
    other.provide('egress' as string, mounted.seam)
    await other.plugin(
      createEnvironmentDockerPlugin({ helpers: helpers.factory, host: HOST, egress: optioned.seam }),
      Config({ socketPath: engine.socketPath, socketRoot: root, requestTimeoutMs: 2000 }),
    )
    try {
      await other.environments.provision(await other.environments.resolve({ provider: 'docker', network: { posture: 'strict' } }), OWNER, ACTOR)
      expect(optioned.attaches).toHaveLength(1)
      expect(mounted.attaches).toHaveLength(0)
    } finally {
      await other.fiber.dispose()
    }
  })

  it('refuses a posture that needs egress when no egress service is mounted and leaves nothing behind', async () => {
    const spec = await ctx.environments.resolve({ provider: 'docker', network: { posture: 'balanced' } })
    const error = await expectCode(ctx.environments.provision(spec, OWNER, ACTOR), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
    expect(error.message).toContain('no egress service is available')
    expect(engine.networks.size + engine.volumes.size + engine.containers.size).toBe(0)
  })

  it('fails at load, before registering, when the configuration is invalid', () => {
    const plugin = createEnvironmentDockerPlugin({ host: HOST })
    expect(() => { plugin.apply(ctx, Object.assign(Config({}), { socketPath: '' })) }).toThrow('set `socketPath` or `DOCKER_HOST`')
    expect(() => { plugin.apply(ctx, Object.assign(Config({ socketPath: engine.socketPath }), { user: 'root' })) }).toThrow('`user` must not be root')
    expect(ctx.environments.listProviders()).toEqual(['host', 'docker'])
  })

  it('reads DOCKER_HOST and the runtime directory from the process through the default module entry', async () => {
    const original = { host: process.env.DOCKER_HOST, runtime: process.env.XDG_RUNTIME_DIR }
    process.env.DOCKER_HOST = `unix://${engine.socketPath}`
    process.env.XDG_RUNTIME_DIR = root
    const other = new Context()
    try {
      await mountMemoryStorageDomain(other, { media: new MemoryStorageMedia() })
      await other.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ providers: ['docker'] }))
      apply(other, Config({}))
      expect(other.environments.listProviders()).toEqual(['host', 'docker'])
      await expect(other.environments.resolve({ provider: 'docker', image: IMAGE })).resolves.toMatchObject({ provider: 'docker' })
    } finally {
      await other.fiber.dispose()
      if (original.host === undefined) delete process.env.DOCKER_HOST
      else process.env.DOCKER_HOST = original.host
      if (original.runtime === undefined) delete process.env.XDG_RUNTIME_DIR
      else process.env.XDG_RUNTIME_DIR = original.runtime
    }
  })
})

describe.skipIf(process.platform === 'win32')('docker provider default socket root', () => {
  it('creates the default root and its missing parents as owner-only directories at load', async () => {
    const engine = await FakeEngine.start()
    const home = await privateRoot()
    const ctx = new Context()
    const clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({ clock }), EnvironmentConfig({ providers: ['docker'], idleSuspendMinutes: IDLE_MINUTES, defaultImage: IMAGE }))
    try {
      await ctx.plugin(
        createEnvironmentDockerPlugin({ helpers: createFakeHelpers().factory, host: { ...HOST, homeDir: join(home, 'h'), platform: 'linux' } }),
        Config({ socketPath: engine.socketPath, requestTimeoutMs: 2000 }),
      )
      const root = join(home, 'h', '.cantilune', 'environment-sockets')
      expect((await stat(root)).mode & 0o777).toBe(0o700)
      expect((await stat(join(home, 'h', '.cantilune'))).mode & 0o777).toBe(0o700)
    } finally {
      await ctx.fiber.dispose()
      await engine.close()
      await removeRoot(home)
    }
  })
})
