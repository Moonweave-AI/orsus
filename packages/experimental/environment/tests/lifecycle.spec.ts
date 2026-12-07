import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context, type Fiber } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  CapacityScheduler,
  Config,
  createEnvironmentPlugin,
  EnvironmentId,
  EnvironmentSnapshotId,
  environmentRecordSchema,
  HOST_IMAGE_REF,
  HostEnvironmentProvider,
  hydrateProviderRecords,
  isValidVolumeName,
  LifecycleGate,
  openEnvironmentDomain,
  volumeMountPathProblem,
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

/** Lets queued microtasks and storage writes settle without advancing the fake clock. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

describe('environment lifecycle serialization', () => {
  let ctx: Context
  let clock: FakeClock
  let media: MemoryStorageMedia

  async function mountService(configInput: Parameters<typeof Config>[0] = {}): Promise<Fiber> {
    const fiber = ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => '/tmp/host-ws' }), Config({
      defaultImage: DIGEST_CORE,
      ...configInput,
    }))
    await fiber
    return fiber
  }

  async function provisionOn(
    provider: ReturnType<typeof createFakeProvider>,
    overrides: Partial<EnvironmentSpec> = {},
  ) {
    const registered = ctx.environments.listProviders().includes(provider.provider.kind)
    if (!registered) ctx.environments.registerProvider(provider.provider)
    const spec = await ctx.environments.resolve({ provider: provider.provider.kind })
    return ctx.environments.provision({ ...spec, ...overrides }, OWNER, ACTOR)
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

  describe('LifecycleGate', () => {
    it('runs one key strictly in call order, keeps other keys concurrent, and survives rejections', async () => {
      const gate = new LifecycleGate<string>()
      const order: string[] = []
      const hold = deferred()
      const first = gate.run('a', async () => {
        order.push('first:start')
        await hold.promise
        order.push('first:end')
      })
      const failing = gate.run('a', () => {
        order.push('second')
        return Promise.reject(new Error('boom'))
      })
      const third = gate.run('a', () => {
        order.push('third')
        return Promise.resolve('done')
      })
      const other = gate.run('b', () => {
        order.push('other')
        return Promise.resolve('b-done')
      })
      await expect(other).resolves.toBe('b-done')
      expect(order).toEqual(['first:start', 'other'])
      hold.release()
      await first
      await expect(failing).rejects.toThrow('boom')
      await expect(third).resolves.toBe('done')
      expect(order).toEqual(['first:start', 'other', 'first:end', 'second', 'third'])
    })
  })

  describe('volume and image validation', () => {
    it('rejects host paths, unnormalized and reserved mount paths, and option-like image references', async () => {
      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)
      const volume = (name: string, mountPath: string) => ({ name, mountPath, readOnly: false })

      for (const name of ['/Users/owner/.ssh', '../../etc', '.hidden', '-v', 'a:b', '']) {
        await expectEnvError(ctx.environments.resolve({ provider: 'docker', volumes: [volume(name, '/data')] }), 'ENVIRONMENT_INPUT_INVALID')
      }
      for (const mountPath of ['data', '/', '/a/../b', '/a/./b', '/a//b', '/workspace/', '/a\0b', '/opt/cantilune', '/opt/cantilune/helper', '/run/cantilune-helper/x']) {
        await expectEnvError(ctx.environments.resolve({ provider: 'docker', volumes: [volume('v', mountPath)] }), 'ENVIRONMENT_INPUT_INVALID')
      }
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', volumes: [volume('a', '/data'), volume('b', '/data')] }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      for (const image of [`--privileged@sha256:${'a'.repeat(64)}`, `a b@sha256:${'a'.repeat(64)}`, `a;rm@sha256:${'a'.repeat(64)}`, `@sha256:${'a'.repeat(64)}`]) {
        await expectEnvError(ctx.environments.resolve({ provider: 'docker', image }), 'IMAGE_NOT_PINNED')
      }

      const spec = await ctx.environments.resolve({
        provider: 'docker',
        image: `registry.example:5000/team/env-core@sha256:${'b'.repeat(64)}`,
        volumes: [volume('cache.v1', '/cache'), volume('work_2', '/workspace')],
      })
      expect(spec.volumes).toHaveLength(2)
      const env = await ctx.environments.provision(spec, OWNER, ACTOR)
      await expectEnvError(
        ctx.environments.updateRecord(env.id, env.revision, { volumes: [volume('/etc', '/data')] }),
        'ENVIRONMENT_INPUT_INVALID',
      )
    })

    it('exposes the same checks as pure helpers and applies them to stored records', async () => {
      expect(isValidVolumeName('work_1.v-2')).toBe(true)
      expect(isValidVolumeName('/work')).toBe(false)
      expect(volumeMountPathProblem('/workspace')).toBeUndefined()
      expect(volumeMountPathProblem('/workspace/')).toContain('normalized')
      expect(volumeMountPathProblem('/run/cantilune-egress')).toContain('/run/cantilune-egress')
      expect(volumeMountPathProblem('/run/cantilune-egress/g.sock')).toContain('/run/cantilune-egress')
      expect(volumeMountPathProblem('/run')).toContain('ancestor')
      expect(volumeMountPathProblem('/opt')).toContain('ancestor')

      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const record = await provisionOn(docker)
      const stored = environmentRecordSchema.safeParse({ ...record, volumes: [{ name: 'v', mountPath: '/opt/cantilune', readOnly: false }] })
      expect(stored.success).toBe(false)
      expect(environmentRecordSchema.safeParse({ ...record, volumes: [{ name: '/x', mountPath: '/data', readOnly: false }] }).success).toBe(false)
      expect(environmentRecordSchema.safeParse({ ...record, volumes: [{ name: 'ok', mountPath: '/data', readOnly: true }] }).success).toBe(true)
    })
  })

  describe('capacity reservations', () => {
    it('releases the reservation when the provider is unregistered before a lease starts the environment', async () => {
      await mountService({ maxRunningEnvironments: 1, leaseWaitSeconds: 5 })
      const docker = createFakeProvider({ kind: 'docker' })
      const unregister = ctx.environments.registerProvider(docker.provider)
      const env = await provisionOn(docker)
      const other = await provisionOn(createFakeProvider({ kind: 'other' }))
      unregister()

      await expectEnvError(ctx.environments.lease(env.id, WORK), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(ctx.environments.get(env.id)?.state).toBe('stopped')

      // The single slot stays free: another environment starts immediately instead of queueing.
      const lease = await ctx.environments.lease(other.id, WORK)
      expect(lease.record.state).toBe('running')
      await lease.release()
    })

    it('releases the reservation when the provider fails to start the environment', async () => {
      await mountService({ maxRunningEnvironments: 1, leaseWaitSeconds: 5 })
      const flaky = createFakeProvider({ kind: 'flaky', start: () => Promise.reject(new Error('engine unreachable')) })
      const flakyEnv = await provisionOn(flaky)
      const healthy = await provisionOn(createFakeProvider({ kind: 'healthy' }))

      await expect(ctx.environments.lease(flakyEnv.id, WORK)).rejects.toThrow('engine unreachable')
      expect(ctx.environments.get(flakyEnv.id)).toMatchObject({ state: 'failed', failureReason: 'engine unreachable' })

      const lease = await ctx.environments.lease(healthy.id, WORK)
      expect(lease.record.state).toBe('running')
      await lease.release()
    })

    it('reserves again when the memory of a queued lease changes before it is admitted', async () => {
      await mountService({ maxRunningEnvironments: 1, maxTotalMemoryMiB: 2048, leaseWaitSeconds: 600 })
      const docker = createFakeProvider({ kind: 'docker' })
      const first = await provisionOn(docker)
      const second = await provisionOn(docker)
      const third = await provisionOn(docker, { resources: { cpus: 1, memoryMiB: 512, gpus: 0 } })
      const leaseOne = await ctx.environments.lease(first.id, WORK)
      const queued = ctx.environments.lease(second.id, WORK)
      await settle()

      await ctx.environments.updateRecord(second.id, second.revision, { resources: { cpus: 1, memoryMiB: 2048, gpus: 0 } })
      await leaseOne.release()
      await ctx.environments.suspend(first.id)
      const leaseTwo = await queued
      expect(leaseTwo.record.state).toBe('running')

      // The new 2048 MiB allocation is what the scheduler accounts: a third environment must wait for it.
      const waiting = expectEnvError(ctx.environments.lease(third.id, WORK), 'ENVIRONMENT_CAPACITY')
      await clock.advance(600_000)
      await waiting
      await leaseTwo.release()
    })
  })

  describe('lifecycle races', () => {
    it('lets a lease that arrives during an idle suspend resume the environment afterwards', async () => {
      await mountService({ idleSuspendMinutes: 5 })
      const pauseGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', pause: () => pauseGate.promise })
      const env = await provisionOn(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()

      await clock.advance(5 * 60_000)
      await settle()
      expect(docker.calls.pause).toHaveLength(1)
      const leasing = ctx.environments.lease(env.id, WORK)
      await settle()
      expect(docker.calls.start).toHaveLength(1)

      pauseGate.release()
      const lease = await leasing
      expect(docker.calls.start).toHaveLength(2)
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      expect(lease.active).toBe(true)
      await lease.release()
    })

    it('skips an idle suspend while a lease is being acquired', async () => {
      await mountService({ idleSuspendMinutes: 5 })
      const snapshotGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', snapshot: () => snapshotGate.promise.then(() => 'snap-ref') })
      const env = await provisionOn(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()

      const snapshotting = ctx.environments.snapshot(env.id, 'before', ACTOR)
      await settle()
      await clock.advance(5 * 60_000)
      const leasing = ctx.environments.lease(env.id, WORK)
      await settle()
      snapshotGate.release()
      await snapshotting
      const lease = await leasing
      expect(docker.calls.pause).toHaveLength(0)
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      await lease.release()
    })

    it('makes concurrent suspend calls and concurrent destroy calls idempotent', async () => {
      await mountService()
      const pauseGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', pause: () => pauseGate.promise })
      const env = await provisionOn(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()

      const suspends = Promise.all([ctx.environments.suspend(env.id), ctx.environments.suspend(env.id)])
      await settle()
      pauseGate.release()
      const [one, two] = await suspends
      expect(one.state).toBe('suspended')
      expect(two).toEqual(one)
      expect(docker.calls.pause).toHaveLength(1)

      const destroys = await Promise.all([
        ctx.environments.destroy(env.id, ACTOR, { keepVolumes: true }),
        ctx.environments.destroy(env.id, ACTOR, { keepVolumes: true }),
      ])
      expect(destroys[0]).toEqual(destroys[1])
      expect(docker.calls.remove).toHaveLength(1)
    })

    it('destroys an environment whose start is still in flight after that start finishes', async () => {
      await mountService()
      const startGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', start: () => startGate.promise })
      const env = await provisionOn(docker)

      const leasing = ctx.environments.lease(env.id, WORK)
      await settle()
      const destroying = ctx.environments.destroy(env.id, ACTOR, { keepVolumes: false })
      await settle()
      expect(docker.calls.remove).toHaveLength(0)

      startGate.release()
      const lease = await leasing
      await destroying
      expect(lease.active).toBe(false)
      expect(docker.calls.stop).toHaveLength(1)
      expect(docker.calls.remove).toEqual([{ id: env.providerInstanceId, keepVolumes: false }])
      expect(ctx.environments.get(env.id)?.state).toBe('destroyed')
    })

    it('refuses to restore a snapshot under an active lease and restores once it is released', async () => {
      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provisionOn(docker)
      const snapshot = await ctx.environments.snapshot(env.id, 'base', ACTOR)
      const lease = await ctx.environments.lease(env.id, WORK)

      ctx.on('environment/restore-approval', () => Promise.resolve('allowed-once'))
      await expectEnvError(ctx.environments.restore(env.id, snapshot.id, ACTOR), 'ENVIRONMENT_INVALID_STATE')
      expect(docker.calls.restore).toHaveLength(0)
      await lease.release()
      const restored = await ctx.environments.restore(env.id, snapshot.id, ACTOR)
      expect(restored.state).toBe('running')
      expect(docker.calls.restore).toHaveLength(1)
    })

    it('holds a lease that arrives during a restore until the restore finishes', async () => {
      await mountService()
      const restoreGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', restore: () => restoreGate.promise })
      const env = await provisionOn(docker)
      const snapshot = await ctx.environments.snapshot(env.id, 'base', ACTOR)

      await expectEnvError(ctx.environments.restore(env.id, EnvironmentSnapshotId('snap_missing'), ACTOR), 'ENVIRONMENT_SNAPSHOT_NOT_FOUND')
      ctx.on('environment/restore-approval', () => Promise.resolve('allowed-once'))
      const restoring = ctx.environments.restore(env.id, snapshot.id, ACTOR)
      await settle()
      const leasing = ctx.environments.lease(env.id, WORK)
      await settle()
      expect(docker.calls.start).toHaveLength(0)
      restoreGate.release()
      await restoring
      const lease = await leasing
      expect(lease.active).toBe(true)
      expect(ctx.environments.get(env.id)?.revision).toBeGreaterThan(env.revision)
      await lease.release()
    })

    it('rejects a caller promptly when its signal aborts during a start and releases the late lease', async () => {
      await mountService()
      const startGate = deferred()
      const docker = createFakeProvider({ kind: 'docker', start: () => startGate.promise })
      const env = await provisionOn(docker)
      const controller = new AbortController()

      const leasing = ctx.environments.lease(env.id, WORK, controller.signal)
      await settle()
      controller.abort(new Error('caller gave up'))
      await expect(leasing).rejects.toThrow('caller gave up')

      startGate.release()
      await settle()
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      expect(docker.calls.closedConnections).toBe(1)
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      await vi.waitFor(() => { expect(clock.pendingTimers).toBe(1) })
      await clock.advance(30 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
    })

    it('discards a lease whose caller aborted while the connection was opening', async () => {
      await mountService()
      const connectGate = deferred()
      const docker = createFakeProvider({
        kind: 'docker',
        connect: async () => {
          await connectGate.promise
          return { kind: 'remote-helper', transport: 'exec-stdio', connection: createFakeHelperConnection(), close: () => Promise.resolve() }
        },
      })
      const env = await provisionOn(docker)
      const controller = new AbortController()
      const leasing = ctx.environments.lease(env.id, WORK, controller.signal)
      await settle()
      controller.abort(new Error('stop waiting'))
      await expect(leasing).rejects.toThrow('stop waiting')
      connectGate.release()
      await settle()
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      await vi.waitFor(() => { expect(clock.pendingTimers).toBe(1) })
      await clock.advance(30 * 60_000)
    })
  })

  describe('updateRecord keeps scheduling state consistent', () => {
    it('refuses image, volume, and resource changes while running and oversized memory at any time', async () => {
      await mountService({ maxTotalMemoryMiB: 4096 })
      const docker = createFakeProvider({ kind: 'docker', reconfigure: true })
      const env = await provisionOn(docker)
      const lease = await ctx.environments.lease(env.id, WORK)
      const running = ctx.environments.get(env.id)!

      await expectEnvError(
        ctx.environments.updateRecord(env.id, running.revision, { resources: { cpus: 2, memoryMiB: 2048, gpus: 0 } }),
        'ENVIRONMENT_INVALID_STATE',
      )
      await expectEnvError(ctx.environments.updateRecord(env.id, running.revision, { image: `cantilune/other@sha256:${'c'.repeat(64)}` as never }), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.updateRecord(env.id, running.revision, { volumes: [] }), 'ENVIRONMENT_INVALID_STATE')
      await lease.release()
      await ctx.environments.suspend(env.id)

      const stopped = ctx.environments.get(env.id)!
      await expectEnvError(
        ctx.environments.updateRecord(env.id, stopped.revision, { resources: { cpus: 2, memoryMiB: 8192, gpus: 0 } }),
        'ENVIRONMENT_CAPACITY',
      )
      await expectEnvError(
        ctx.environments.updateRecord(env.id, stopped.revision + 5, { guiIdleStopMinutes: 3 }),
        'ENVIRONMENT_CONFLICT',
      )
      const updated = await ctx.environments.updateRecord(env.id, stopped.revision, { resources: { cpus: 2, memoryMiB: 2048, gpus: 0 } })
      expect(updated.resources.memoryMiB).toBe(2048)
      expect(docker.calls.reconfigure).toEqual([expect.objectContaining({ id: env.providerInstanceId })])
      expect(docker.calls.reconfigure[0]!.spec.resources.memoryMiB).toBe(2048)
    })

    it('re-arms the idle timer of an unleased running environment when idleSuspendMinutes changes', async () => {
      await mountService({ idleSuspendMinutes: 30 })
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provisionOn(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()
      const running = ctx.environments.get(env.id)!
      expect(clock.pendingTimers).toBe(1)

      await ctx.environments.updateRecord(env.id, running.revision, { idleSuspendMinutes: 5 })
      await clock.advance(5 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
    })

    it('rejects a destroyed environment and a record without a provider instance', async () => {
      await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provisionOn(docker)
      await ctx.environments.destroy(env.id, ACTOR, { keepVolumes: true })
      await expectEnvError(ctx.environments.updateRecord(env.id, env.revision, { guiIdleStopMinutes: 3 }), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.updateRecord(EnvironmentId('env_missing'), 1, {}), 'ENVIRONMENT_NOT_FOUND')
    })
  })

  describe('plugin startup and teardown', () => {
    it('closes the storage domain and clears timers when startup reconciliation fails', async () => {
      const failing = { ...clock, now: () => { throw new Error('clock unavailable') } }
      await expect(ctx.plugin(createEnvironmentPlugin({ clock: failing }), Config({}))).rejects.toThrow('clock unavailable')
      const reopened = await openEnvironmentDomain(ctx.storageDomain)
      await reopened.close()
    })

    it('closes the storage domain when the fiber is disposed while the domain is opening', async () => {
      const opening = deferred()
      const facility = ctx.storageDomain
      const realOpen = facility.open.bind(facility)
      facility.open = async (spec) => {
        await opening.promise
        return realOpen(spec)
      }
      const loading = ctx.plugin(createEnvironmentPlugin({ clock }), Config({}))
      await settle()
      const disposing = loading.dispose()
      opening.release()
      await disposing
      await Promise.resolve(loading).catch(() => undefined)
      facility.open = realOpen
      const reopened = await openEnvironmentDomain(facility)
      await reopened.close()
      expect(clock.pendingTimers).toBe(0)
    })

    it('keeps the service usable for dependents that release leases while the plugin unloads', async () => {
      const environmentFiber = await mountService()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provisionOn(docker)
      const observed: string[] = []
      await ctx.plugin({
        name: 'lease-consumer',
        inject: ['environments'],
        apply: async (inner: Context) => {
          const service = inner.environments
          const lease = await service.lease(env.id, WORK)
          inner.effect(() => async () => {
            await lease.release()
            observed.push(`${service.get(env.id)?.state ?? 'missing'}:${service.listProviders().join(',')}`)
          })
        },
      })

      await environmentFiber.dispose()
      expect(observed).toEqual(['running:host,docker'])
    })
  })

  describe('host provider', () => {
    it('adopts reconfigured resources, tolerates unknown removals, and skips destroyed records when hydrating', async () => {
      const host = new HostEnvironmentProvider({
        readProviders: () => ({ fs: undefined, subprocess: undefined, sandbox: undefined }),
      })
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
      const id = EnvironmentId('env_host')
      const { instanceId } = await host.create(spec, id)
      await host.start(instanceId)
      await host.reconfigure(instanceId, { ...spec, resources: { cpus: 1, memoryMiB: 512, gpus: 0 } })
      await expect(host.stats(instanceId)).resolves.toMatchObject({ memoryMiB: 512 })
      await expect(host.remove('host:unknown', false)).resolves.toBeUndefined()
      await expect(host.reconfigure('host:unknown', spec)).rejects.toMatchObject({ code: 'ENVIRONMENT_NOT_FOUND' })

      host.hydrate(instanceId, id, spec, false)
      await expect(host.stats(instanceId)).resolves.toMatchObject({ running: true })
      await host.remove(instanceId, false)

      hydrateProviderRecords([], host)
      await expect(host.stats(instanceId)).rejects.toMatchObject({ code: 'ENVIRONMENT_NOT_FOUND' })
    })
  })
})

describe('CapacityScheduler', () => {
  it('reports non-Error abort reasons as AbortError and admits queued waiters of one environment together', async () => {
    const clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    const scheduler = new CapacityScheduler({ maxRunningEnvironments: 1, maxTotalMemoryMiB: 4096, leaseWaitMs: 60_000 }, clock)
    const holder = EnvironmentId('env_holder')
    const target = EnvironmentId('env_target')
    await scheduler.reserve(holder, 512, 'work')

    const controller = new AbortController()
    const aborted = scheduler.reserve(EnvironmentId('env_other'), 512, 'work', controller.signal)
    controller.abort('plain string reason')
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError', message: 'plain string reason' })
    const preAborted = new AbortController()
    preAborted.abort('already aborted')
    await expect(scheduler.reserve(target, 512, 'work', preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' })

    const heartbeat = scheduler.reserve(target, 512, 'heartbeat')
    const work = scheduler.reserve(target, 512, 'work')
    scheduler.release(holder)
    await expect(Promise.all([heartbeat, work])).resolves.toEqual([undefined, undefined])
    expect(scheduler.runningMemoryMiB()).toBe(512)
    scheduler.dispose(new Error('closed'))
    expect(clock.pendingTimers).toBe(0)
  })
})
