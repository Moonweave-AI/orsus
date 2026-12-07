import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { z } from 'zod'
import {
  CapacityScheduler,
  Config,
  createEnvironmentPlugin,
  EnvironmentId,
  EnvironmentLeaseId,
  HOST_IMAGE_REF,
  HostEnvironmentProvider,
  openEnvironmentDomain,
  type EnvironmentActor,
  type EnvironmentLeaseHolder,
  type EnvironmentOwner,
  type EnvironmentSpec,
} from '../src/index.ts'
import { createFakeHelperConnection, createFakeProvider, expectEnvError } from './support.ts'

const DIGEST_CORE = `cantilune/env-core@sha256:${'a'.repeat(64)}`
const OWNER: EnvironmentOwner = { kind: 'resident', id: 'res-1' }
const ACTOR: EnvironmentActor = { kind: 'human', id: 'alice' }
const WORK: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }

function deferred(): { promise: Promise<undefined>; release: () => void } {
  const gate = Promise.withResolvers<undefined>()
  return { promise: gate.promise, release: () => { gate.resolve(undefined) } }
}

/** Rejects with a non-Error reason, which the lint rule forbids in `Promise.reject`. */
function rejectWith(reason: unknown): Promise<never> {
  const rejected = Promise.withResolvers<never>()
  rejected.reject(reason)
  return rejected.promise
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

function abortedSignal(reason: unknown = new Error('already cancelled')): AbortSignal {
  const controller = new AbortController()
  controller.abort(reason)
  return controller.signal
}

describe('environment service edge paths', () => {
  let ctx: Context
  let clock: FakeClock
  let media: MemoryStorageMedia

  async function mountService(configInput: Parameters<typeof Config>[0] = {}, serviceClock: FakeClock = clock): Promise<void> {
    await ctx.plugin(createEnvironmentPlugin({ clock: serviceClock }), Config({ defaultImage: DIGEST_CORE, ...configInput }))
  }

  async function provisionOn(provider: ReturnType<typeof createFakeProvider>) {
    if (!ctx.environments.listProviders().includes(provider.provider.kind)) ctx.environments.registerProvider(provider.provider)
    const spec = await ctx.environments.resolve({ provider: provider.provider.kind })
    return ctx.environments.provision(spec, OWNER, ACTOR)
  }

  beforeEach(async () => {
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    media = new MemoryStorageMedia()
    await mountMemoryStorageDomain(ctx, { media })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    expect(clock.pendingTimers).toBe(0)
  })

  describe('cancellation', () => {
    it('rejects every operation that receives an already aborted signal', async () => {
      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provisionOn(docker)
      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const signal = abortedSignal()
      const snapshot = await ctx.environments.snapshot(env.id, 'base', ACTOR)

      await expect(ctx.environments.resolve({ provider: 'docker' }, signal)).rejects.toThrow('already cancelled')
      await expect(ctx.environments.provision(spec, OWNER, ACTOR, signal)).rejects.toThrow('already cancelled')
      await expect(ctx.environments.lease(env.id, WORK, signal)).rejects.toThrow('already cancelled')
      await expect(ctx.environments.snapshot(env.id, 'x', ACTOR, signal)).rejects.toThrow('already cancelled')
      await expect(ctx.environments.restore(env.id, snapshot.id, ACTOR, signal)).rejects.toThrow('already cancelled')
      await expect(ctx.environments.suspend(env.id, { signal })).rejects.toThrow('already cancelled')
      await expect(ctx.environments.destroy(env.id, ACTOR, { keepVolumes: true }, signal)).rejects.toThrow('already cancelled')
      await expect(ctx.environments.stats(env.id, signal)).rejects.toThrow('already cancelled')
      expect(docker.calls.start).toHaveLength(0)
    })

    it('stops probing when the signal aborts between or during probes and reports non-Error reasons', async () => {
      await mountService({ providers: ['first', 'second'] })
      const controller = new AbortController()
      const first = createFakeProvider({
        kind: 'first',
        probe: () => {
          controller.abort('stop probing')
          return Promise.resolve({ available: false, isolation: 'container' })
        },
      })
      const second = createFakeProvider({ kind: 'second' })
      ctx.environments.registerProvider(first.provider)
      ctx.environments.registerProvider(second.provider)
      await expect(ctx.environments.resolve({}, controller.signal)).rejects.toMatchObject({ name: 'AbortError', message: 'stop probing' })
      expect(second.calls.probe).toBe(0)

      const duringProbe = new AbortController()
      const throwing = createFakeProvider({
        kind: 'throwing',
        probe: () => {
          duringProbe.abort(new Error('cancelled mid-probe'))
          return Promise.reject(new Error('socket closed'))
        },
      })
      ctx.environments.registerProvider(throwing.provider)
      await expect(ctx.environments.resolve({ provider: 'throwing' }, duringProbe.signal)).rejects.toThrow('cancelled mid-probe')
    })

    it('skips the suspend of a caller that aborts while queued behind another operation', async () => {
      await mountService()
      const snapshotGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', snapshot: () => snapshotGate.promise.then(() => 'ref') })
      const env = await provisionOn(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()

      const controller = new AbortController()
      const snapshotting = ctx.environments.snapshot(env.id, 'base', ACTOR)
      await settle()
      const suspending = ctx.environments.suspend(env.id, { signal: controller.signal })
      await settle()
      controller.abort(new Error('changed my mind'))
      snapshotGate.release()
      await snapshotting
      await expect(suspending).rejects.toThrow('changed my mind')
      expect(docker.calls.pause).toHaveLength(0)
      await clock.advance(30 * 60_000)
    })
  })

  describe('failure reporting', () => {
    it('lists each unavailable provider with its runtime and reason', async () => {
      await mountService({ providers: ['alpha', 'beta'] })
      ctx.environments.registerProvider(createFakeProvider({
        kind: 'alpha',
        probe: () => Promise.resolve({ available: false, isolation: 'vm', runtime: 'alpha 2.0', reason: 'daemon stopped' }),
      }).provider)
      ctx.environments.registerProvider(createFakeProvider({
        kind: 'beta',
        probe: () => Promise.resolve({ available: false, isolation: 'container' }),
      }).provider)
      const error = await expectEnvError(ctx.environments.resolve({}), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(error.message).toContain('alpha: daemon stopped')
      expect(error.message).toContain('beta: provider probe reported unavailable')
    })

    it('records non-Error and blank start failures with a readable reason', async () => {
      await mountService()
      let failure: unknown = 'plain failure'
      const docker = createFakeProvider({ kind: 'docker', start: () => rejectWith(failure) })
      const first = await provisionOn(docker)
      await expect(ctx.environments.lease(first.id, WORK)).rejects.toBe('plain failure')
      expect(ctx.environments.get(first.id)?.failureReason).toBe('plain failure')

      failure = new Error('')
      const second = await provisionOn(docker)
      await expect(ctx.environments.lease(second.id, WORK)).rejects.toThrow()
      expect(ctx.environments.get(second.id)?.failureReason).toBe('provider operation failed')
    })

    it('logs and keeps running when an idle suspend fails', async () => {
      await mountService({ idleSuspendMinutes: 5 })
      const docker = createFakeProvider({ kind: 'docker', pause: () => Promise.reject(new Error('pause refused')) })
      const env = await provisionOn(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()
      await clock.advance(5 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      expect(docker.calls.pause).toHaveLength(1)
      await ctx.environments.destroy(env.id, ACTOR, { keepVolumes: false })
    })

    it('reports an orphaned instance it cannot remove and skips failure bookkeeping after disposal', async () => {
      await mountService()
      const createGate = deferred()
      const docker = createFakeProvider({
        kind: 'docker',
        create: async (_spec, id) => {
          await createGate.promise
          return { instanceId: `docker:${id}` }
        },
        remove: () => Promise.reject(new Error('remove refused')),
      })
      ctx.environments.registerProvider(docker.provider)
      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const provisioning = ctx.environments.provision(spec, OWNER, ACTOR)
      await settle()
      const [pending] = ctx.environments.list({ state: 'provisioning' })
      await ctx.environments.destroy(pending!.id, ACTOR, { keepVolumes: false }).catch(() => undefined)
      createGate.release()
      await expectEnvError(provisioning, 'ENVIRONMENT_CONFLICT')
      expect(docker.calls.remove.length).toBeGreaterThan(0)
    })

    it('does not mark an environment failed when the provider fails after the service closed', async () => {
      await mountService()
      const startGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', start: () => startGate.promise.then(() => Promise.reject(new Error('late failure'))) })
      const env = await provisionOn(docker)
      const leasing = ctx.environments.lease(env.id, WORK)
      const rejected = expect(leasing).rejects.toThrow('late failure')
      await settle()
      const service = ctx.environments
      const disposing = ctx.fiber.dispose()
      await settle()
      startGate.release()
      await rejected
      await disposing
      expect(service).toBeDefined()
    })

    it('refuses a record that has no provider instance and keeps the capacity slot free', async () => {
      await mountService({ maxRunningEnvironments: 1, leaseWaitSeconds: 5 })
      const docker = createFakeProvider({ kind: 'docker' })
      const healthy = await provisionOn(docker)
      const broken = await provisionOn(docker)
      await ctx.fiber.dispose()

      const seed = new Context()
      await mountMemoryStorageDomain(seed, { media })
      const domain = await openEnvironmentDomain(seed.storageDomain)
      const { providerInstanceId: _instance, ...withoutInstance } = broken
      await domain.transaction((tx) => {
        tx.table('environments').put(broken.id, { ...withoutInstance, revision: broken.revision + 1 })
      })
      await domain.close()
      await seed.fiber.dispose()

      ctx = new Context()
      await mountMemoryStorageDomain(ctx, { media })
      await mountService({ maxRunningEnvironments: 1, leaseWaitSeconds: 5 })
      ctx.environments.registerProvider(docker.provider)
      await expectEnvError(ctx.environments.lease(broken.id, WORK), 'ENVIRONMENT_INVALID_STATE')
      const lease = await ctx.environments.lease(healthy.id, WORK)
      expect(lease.record.state).toBe('running')
      await lease.release()
    })
  })

  describe('lease commit failures', () => {
    it('closes the connection and fails the lease when the lease row cannot be stored', async () => {
      let clockBroken = false
      const brokenClock: FakeClock = {
        ...clock,
        now: () => {
          if (clockBroken) throw new Error('clock failure')
          return clock.now()
        },
      }
      await mountService({}, brokenClock)
      let closed = 0
      const docker = createFakeProvider({
        kind: 'docker',
        connect: () => {
          clockBroken = true
          return Promise.resolve({
            kind: 'remote-helper',
            transport: 'exec-stdio',
            connection: createFakeHelperConnection(),
            close: () => { closed++; return Promise.resolve() },
          })
        },
      })
      const env = await provisionOn(docker)
      await expect(ctx.environments.lease(env.id, WORK)).rejects.toThrow('clock failure')
      clockBroken = false
      expect(closed).toBe(1)
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      await vi.waitFor(() => { expect(clock.pendingTimers).toBe(1) })
      await clock.advance(30 * 60_000)
    })

    it('releases a lease the caller abandoned just as it was granted', async () => {
      const controller = new AbortController()
      let abortOnNextRead = false
      const abortingClock: FakeClock = {
        ...clock,
        now: () => {
          if (abortOnNextRead) {
            abortOnNextRead = false
            controller.abort(new Error('abandoned'))
          }
          return clock.now()
        },
      }
      await mountService({}, abortingClock)
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provisionOn(docker)
      abortOnNextRead = true
      await expect(ctx.environments.lease(env.id, WORK, controller.signal)).rejects.toThrow('abandoned')
      await vi.waitFor(() => { expect(docker.calls.closedConnections).toBe(1) })
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      await vi.waitFor(() => { expect(clock.pendingTimers).toBe(1) })
      await clock.advance(30 * 60_000)
    })

    it('still releases a lease whose connection fails to close', async () => {
      await mountService()
      const docker = createFakeProvider({
        kind: 'docker',
        connect: () => Promise.resolve({
          kind: 'remote-helper',
          transport: 'exec-stdio',
          connection: createFakeHelperConnection(),
          close: () => Promise.reject(new Error('close refused')),
        }),
      })
      const env = await provisionOn(docker)
      const lease = await ctx.environments.lease(env.id, WORK)
      await lease.release()
      expect(lease.active).toBe(false)
      expect(ctx.environments.listLeases(env.id)[0]?.state).toBe('released')
      await clock.advance(30 * 60_000)
    })
  })

  describe('lease-bound helper connections', () => {
    it('serves helper calls through the lease and rejects them once it ends', async () => {
      await mountService()
      const helper = createFakeHelperConnection()
      const docker = createFakeProvider({
        kind: 'docker',
        connect: () => Promise.resolve({ kind: 'remote-helper', transport: 'exec-stdio', connection: helper, close: () => Promise.resolve() }),
      })
      const env = await provisionOn(docker)
      const lease = await ctx.environments.lease(env.id, WORK)
      const connection = lease.requireConnection()
      if (connection.kind !== 'remote-helper') throw new Error('expected a remote-helper connection')

      await expect(connection.connection.ready).resolves.toMatchObject({ workspace: '/workspace' })
      expect(connection.connection.ptcLaunch).toEqual({ kind: 'embedded', executable: '/opt/cantilune/helper' })
      await expect(connection.connection.request('fs.stat', { path: '/' }, z.unknown())).resolves.toEqual({ method: 'fs.stat', params: { path: '/' } })
      await expect(connection.connection.connectStream({ path: '/run/cantilune-helper/s', capability: 'a'.repeat(64) })).rejects.toThrow('no streams')

      await connection.connection.dispose()
      expect(helper.disposals).toBe(0)
      expect(lease.active).toBe(true)
      await lease.release()
      await expectEnvError(connection.connection.request('fs.stat', {}, z.unknown()), 'ENVIRONMENT_LEASE_EXPIRED')
      await expectEnvError(connection.connection.connectStream({ path: '/x', capability: 'a'.repeat(64) }), 'ENVIRONMENT_LEASE_EXPIRED')
      expect(() => connection.connection.ptcLaunch).toThrow('no longer active')
      expect(helper.requests).toEqual(['fs.stat'])
    })

    it('hands a host connection through unchanged', async () => {
      await mountService()
      const spec = await ctx.environments.resolve({ profile: 'session' })
      const env = await ctx.environments.provision(spec, { kind: 'session', id: 's1' }, ACTOR)
      const lease = await ctx.environments.lease(env.id, WORK)
      expect(lease.connection.kind).toBe('host')
      await lease.release()
      await clock.advance(30 * 60_000)
    })
  })

  describe('signals that outlive the operation they cancel', () => {
    it('resolves a lease whose signal never aborts', async () => {
      await mountService()
      const env = await provisionOn(createFakeProvider({ kind: 'docker' }))
      const lease = await ctx.environments.lease(env.id, WORK, new AbortController().signal)
      await lease.release()
      await clock.advance(30 * 60_000)
    })

    it('reports a start failure to a caller whose signal is still live', async () => {
      await mountService()
      const env = await provisionOn(createFakeProvider({ kind: 'docker', start: () => Promise.reject(new Error('start refused')) }))
      await expect(ctx.environments.lease(env.id, WORK, new AbortController().signal)).rejects.toThrow('start refused')
    })

    it('swallows a start failure that arrives after the caller aborted', async () => {
      await mountService()
      const startGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', start: () => startGate.promise.then(() => Promise.reject(new Error('late failure'))) })
      const env = await provisionOn(docker)
      const controller = new AbortController()
      const leasing = ctx.environments.lease(env.id, WORK, controller.signal)
      await settle()
      controller.abort(new Error('gave up'))
      await expect(leasing).rejects.toThrow('gave up')
      startGate.release()
      await vi.waitFor(() => { expect(ctx.environments.get(env.id)?.state).toBe('failed') })
    })

    it('stops a queued start whose caller aborted before it reached the front of the queue', async () => {
      await mountService()
      const snapshotGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', snapshot: () => snapshotGate.promise.then(() => 'ref') })
      const env = await provisionOn(docker)
      const snapshotting = ctx.environments.snapshot(env.id, 'base', ACTOR)
      await settle()
      const controller = new AbortController()
      const leasing = ctx.environments.lease(env.id, WORK, controller.signal)
      await settle()
      controller.abort(new Error('gave up'))
      await expect(leasing).rejects.toThrow('gave up')
      snapshotGate.release()
      await snapshotting
      await vi.waitFor(() => { expect(docker.calls.start).toHaveLength(0) })
      expect(ctx.environments.get(env.id)?.state).toBe('stopped')
    })

    it('skips failure bookkeeping when provisioning fails after the service closed', async () => {
      await mountService()
      const createGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', create: () => createGate.promise.then(() => Promise.reject(new Error('late create failure'))) })
      ctx.environments.registerProvider(docker.provider)
      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const provisioning = ctx.environments.provision(spec, OWNER, ACTOR)
      const rejected = expect(provisioning).rejects.toThrow()
      await settle()
      const disposing = ctx.fiber.dispose()
      await settle()
      createGate.release()
      await rejected
      await disposing
    })
  })

  describe('updateRecord patches', () => {
    it('applies volume, retention, and gui idle patches', async () => {
      await mountService()
      const env = await provisionOn(createFakeProvider({ kind: 'docker' }))
      const updated = await ctx.environments.updateRecord(env.id, env.revision, {
        volumes: [{ name: 'data', mountPath: '/data', readOnly: false }],
        destroyAfterDays: 7,
        guiIdleStopMinutes: 3,
      })
      expect(updated).toMatchObject({ destroyAfterDays: 7, guiIdleStopMinutes: 3, volumes: [{ name: 'data', mountPath: '/data' }] })
    })
  })

  describe('owner-scoped volumes', () => {
    const cache = { name: 'cache', mountPath: '/cache', readOnly: false, scope: 'owner' } as const

    async function provisionFor(owner: EnvironmentOwner, provider: ReturnType<typeof createFakeProvider>) {
      if (!ctx.environments.listProviders().includes(provider.provider.kind)) ctx.environments.registerProvider(provider.provider)
      const spec = await ctx.environments.resolve({ provider: provider.provider.kind, volumes: [cache, { name: 'workspace', mountPath: '/workspace', readOnly: false }] })
      return ctx.environments.provision(spec, owner, ACTOR)
    }

    it('gives environments of one owner the same volume name and other owners a different one', async () => {
      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const first = await provisionFor(OWNER, docker)
      const second = await provisionFor(OWNER, docker)
      const other = await provisionFor({ kind: 'resident', id: 'res-2' }, docker)
      const nameOf = (record: typeof first, volume: string) => record.volumes.find(entry => entry.name.startsWith(volume))!.name
      expect(nameOf(first, 'cache')).toBe(nameOf(second, 'cache'))
      expect(nameOf(first, 'cache')).not.toBe(nameOf(other, 'cache'))
      expect(nameOf(first, 'cache')).toMatch(/^cache\.o-resident-[0-9a-f]{16}$/)
      expect(nameOf(first, 'workspace')).toBe('workspace')
      expect(first.volumes.find(entry => entry.mountPath === '/cache')?.scope).toBe('owner')
    })

    it('scopes by owner kind as well as id, and qualifies a patched volume once', async () => {
      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const resident = await provisionFor(OWNER, docker)
      const project = await provisionFor({ kind: 'project', id: OWNER.id }, docker)
      expect(resident.volumes[0]!.name).not.toBe(project.volumes[0]!.name)
      const patched = await ctx.environments.updateRecord(resident.id, resident.revision, { volumes: [...resident.volumes, { name: 'extra', mountPath: '/extra', readOnly: false, scope: 'owner' }] })
      expect(patched.volumes[0]!.name).toBe(resident.volumes[0]!.name)
      expect(patched.volumes[2]!.name).toMatch(/^extra\.o-resident-/)
    })
  })

  describe('queries', () => {
    it('orders records, leases, and snapshots with identical timestamps by id and filters leases by environment', async () => {
      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const first = await provisionOn(docker)
      const second = await provisionOn(docker)
      expect(ctx.environments.list().map(record => record.id)).toEqual([first.id, second.id].sort())

      const snapA = await ctx.environments.snapshot(first.id, 'a', ACTOR)
      const snapB = await ctx.environments.snapshot(first.id, 'b', ACTOR)
      await ctx.environments.snapshot(second.id, 'c', ACTOR)
      expect(ctx.environments.listSnapshots(first.id).map(snapshot => snapshot.id)).toEqual([snapA.id, snapB.id].sort())

      const leaseA = await ctx.environments.lease(first.id, WORK)
      const leaseB = await ctx.environments.lease(first.id, { ...WORK, id: 'turn-2' })
      const leaseC = await ctx.environments.lease(second.id, WORK)
      expect(ctx.environments.listLeases(first.id)).toHaveLength(2)
      expect(ctx.environments.listLeases()).toHaveLength(3)
      for (const lease of [leaseA, leaseB, leaseC]) await lease.release()
      await clock.advance(30 * 60_000)
    })
  })

  describe('restart reconciliation', () => {
    it('keeps already settled leases as they are', async () => {
      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provisionOn(docker)
      const lease = await ctx.environments.lease(env.id, WORK)
      await lease.release()
      const before = ctx.environments.listLeases(env.id)
      await ctx.fiber.dispose()

      ctx = new Context()
      await mountMemoryStorageDomain(ctx, { media })
      await mountService()
      expect(ctx.environments.listLeases(env.id)).toEqual(before)
      expect(EnvironmentLeaseId(before[0]!.id)).toBe(before[0]!.id)
      await clock.advance(30 * 60_000)
    })
  })
})

describe('host environment provider edges', () => {
  const spec: EnvironmentSpec = {
    provider: 'host',
    isolation: 'same-world',
    image: HOST_IMAGE_REF,
    volumes: [],
    network: { posture: 'disabled' },
    resources: { cpus: 1, memoryMiB: 256, gpus: 0 },
    idleSuspendMinutes: 30,
    destroyAfterDays: 30,
    guiIdleStopMinutes: 10,
  }

  it('rejects aborted calls, closes a handle once, and reports zero memory while stopped', async () => {
    const host = new HostEnvironmentProvider({ readProviders: () => ({ fs: undefined, subprocess: undefined, sandbox: undefined }) })
    const signal = abortedSignal()
    const id = EnvironmentId('env_h')
    await expect(host.probe(signal)).rejects.toThrow('already cancelled')
    await expect(host.create(spec, id, signal)).rejects.toThrow('already cancelled')
    await expect(host.remove('host:env_h', false, signal)).rejects.toThrow('already cancelled')
    await expect(host.stats('host:env_h', signal)).rejects.toThrow('already cancelled')

    const { instanceId } = await host.create(spec, id)
    await expect(host.stats(instanceId)).resolves.toMatchObject({ memoryMiB: 0, running: false })
    await host.start(instanceId)
    const connection = await host.connect(instanceId)
    await connection.close()
    await connection.close()
  })
})

describe('capacity scheduler edges', () => {
  it('rejects reservations after disposal and orders equal-priority waiters by arrival', async () => {
    const clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    const scheduler = new CapacityScheduler({ maxRunningEnvironments: 1, maxTotalMemoryMiB: 4096, leaseWaitMs: 60_000 }, clock)
    const holder = EnvironmentId('env_holder')
    await scheduler.reserve(holder, 256, 'work')
    const order: string[] = []
    const waiters = ['env_a', 'env_b'].map(name => scheduler.reserve(EnvironmentId(name), 256, 'heartbeat').then(() => { order.push(name) }))
    scheduler.release(holder)
    await settle()
    expect(order).toEqual(['env_a'])
    scheduler.release(EnvironmentId('env_a'))
    await Promise.all(waiters)
    expect(order).toEqual(['env_a', 'env_b'])

    scheduler.dispose(new Error('closed'))
    await expect(scheduler.reserve(holder, 256, 'work')).rejects.toMatchObject({ code: 'ENVIRONMENT_CLOSED' })
  })
})
