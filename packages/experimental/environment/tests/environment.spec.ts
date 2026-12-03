import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import FileSystem, { FsTargetKey } from '@moonweaveai/dsh-fs'
import type { FsTarget } from '@moonweaveai/dsh-fs'
import SandboxProvider from '@moonweaveai/dsh-sandbox'
import SubprocessRuntime from '@moonweaveai/dsh-subprocess'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/dsh-agent-loop-testkit'
import {
  apply,
  Config,
  createEnvironmentPlugin,
  EnvironmentError,
  EnvironmentId,
  EnvironmentSnapshotId,
  HOST_IMAGE_REF,
  HostEnvironmentProvider,
  ImageRef,
  isDigestPinnedImageRef,
  parseImageRef,
  type EnvironmentActor,
  type EnvironmentErrorCode,
  type EnvironmentLeaseHolder,
  type EnvironmentOwner,
  type EnvironmentProvider,
  type EnvironmentSpec,
  type EnvironmentStats,
  type ProbeResult,
  type ProviderCreateResult,
  type RemoteHelperConnection,
} from '../src/index.ts'

const DIGEST_CORE = `cantilune/env-core@sha256:${'a'.repeat(64)}`
const DIGEST_GUI = `cantilune/env-gui@sha256:${'b'.repeat(64)}`
const DIGEST_SHA512 = `cantilune/env-gpu@sha512:${'c'.repeat(128)}`

const OWNER_RESIDENT: EnvironmentOwner = { kind: 'resident', id: 'res-1' }
const OWNER_SESSION: EnvironmentOwner = { kind: 'session', id: 'sess-1' }
const OWNER_PROJECT: EnvironmentOwner = { kind: 'project', id: 'proj-1' }
const OWNER_HUMAN: EnvironmentOwner = { kind: 'human', id: 'user-1' }

const ACTOR_HUMAN: EnvironmentActor = { kind: 'human', id: 'alice' }
const ACTOR_RESIDENT: EnvironmentActor = { kind: 'resident', id: 'res-1' }
const ACTOR_SYSTEM: EnvironmentActor = { kind: 'system', id: 'scheduler' }

const WORK_HOLDER: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }
const HEARTBEAT_HOLDER: EnvironmentLeaseHolder = { id: 'hb-1', kind: 'resident', priority: 'heartbeat' }

class StubFileSystem extends FileSystem {
  override resolve(): never { throw new Error('unused') }
  override processPath(): string { return '/tmp' }
  override fileUrl(): string { return 'file:///tmp' }
  override contains(): boolean { return false }
  override stat(): never { throw new Error('unused') }
  override lstat(): never { throw new Error('unused') }
  override readText(): never { throw new Error('unused') }
  override streamText(): never { throw new Error('unused') }
  override readBytes(): never { throw new Error('unused') }
  override readByteRange(): never { throw new Error('unused') }
  override listDir(): never { throw new Error('unused') }
  override writeText(): never { throw new Error('unused') }
  override editText(): never { throw new Error('unused') }
}

class StubSubprocessRuntime extends SubprocessRuntime {
  override resolveExecutable(): never { throw new Error('unused') }
  override terminalEnvironment(): never { throw new Error('unused') }
  override spawn(): never { throw new Error('unused') }
  override spawnTerminal(): never { throw new Error('unused') }
}

class StubSandboxProvider extends SandboxProvider {
  override confine(): never { throw new Error('unused') }
}

interface FakeProviderOptions {
  kind: string
  isolation?: EnvironmentProvider['isolation']
  probe?: (signal?: AbortSignal) => Promise<ProbeResult>
  create?: (spec: EnvironmentSpec, id: EnvironmentId, signal?: AbortSignal) => Promise<ProviderCreateResult>
  start?: (id: string, signal?: AbortSignal) => Promise<void>
  stop?: (id: string, signal?: AbortSignal) => Promise<void>
  pause?: ((id: string, signal?: AbortSignal) => Promise<void>) | null
  remove?: (id: string, keepVolumes: boolean, signal?: AbortSignal) => Promise<void>
  connect?: (id: string, signal?: AbortSignal) => Promise<RemoteHelperConnection>
  snapshot?: ((id: string, label: string, signal?: AbortSignal) => Promise<string>) | null
  restore?: ((id: string, snapshotRef: string, signal?: AbortSignal) => Promise<void>) | null
  stats?: (id: string, signal?: AbortSignal) => Promise<EnvironmentStats>
}

interface FakeProviderHarness {
  provider: EnvironmentProvider
  calls: {
    probe: number
    create: number
    start: string[]
    stop: string[]
    pause: string[]
    remove: { id: string; keepVolumes: boolean }[]
    connect: string[]
    snapshot: { id: string; label: string }[]
    restore: { id: string; ref: string }[]
    closedConnections: number
  }
}

function createFakeProvider(options: FakeProviderOptions): FakeProviderHarness {
  const isolation = options.isolation ?? 'container'
  const running = new Set<string>()
  const calls: FakeProviderHarness['calls'] = {
    probe: 0,
    create: 0,
    start: [],
    stop: [],
    pause: [],
    remove: [],
    connect: [],
    snapshot: [],
    restore: [],
    closedConnections: 0,
  }

  const provider: EnvironmentProvider = {
    kind: options.kind,
    isolation,
    probe: async (signal) => {
      calls.probe++
      if (options.probe !== undefined) return options.probe(signal)
      return { available: true, isolation, runtime: `${options.kind} 1.0` }
    },
    create: async (spec, id, signal) => {
      calls.create++
      if (options.create !== undefined) return options.create(spec, id, signal)
      return { instanceId: `${options.kind}:${id}`, workspacePath: '/workspace' }
    },
    start: async (id, signal) => {
      calls.start.push(id)
      if (options.start !== undefined) {
        await options.start(id, signal)
      }
      running.add(id)
    },
    stop: async (id, signal) => {
      calls.stop.push(id)
      if (options.stop !== undefined) {
        await options.stop(id, signal)
      }
      running.delete(id)
    },
    ...(options.pause === null
      ? {}
      : {
        pause: async (id: string, signal?: AbortSignal) => {
          calls.pause.push(id)
          if (options.pause !== undefined && options.pause !== null) {
            await options.pause(id, signal)
          }
          running.delete(id)
        },
      }),
    remove: async (id, keepVolumes, signal) => {
      calls.remove.push({ id, keepVolumes })
      if (options.remove !== undefined) {
        await options.remove(id, keepVolumes, signal)
      }
      running.delete(id)
    },
    connect: async (id, signal) => {
      calls.connect.push(id)
      if (options.connect !== undefined) return options.connect(id, signal)
      let closed = false
      return {
        kind: 'remote-helper',
        transport: 'exec-stdio',
        request: async (method, params) => ({ method, params }),
        close: async () => {
          if (!closed) {
            closed = true
            calls.closedConnections++
          }
        },
      }
    },
    ...(options.snapshot === null
      ? {}
      : {
        snapshot: async (id: string, label: string, signal?: AbortSignal) => {
          calls.snapshot.push({ id, label })
          if (options.snapshot !== undefined && options.snapshot !== null) return options.snapshot(id, label, signal)
          return `${options.kind}-snap-${calls.snapshot.length}`
        },
      }),
    ...(options.restore === null
      ? {}
      : {
        restore: async (id: string, ref: string, signal?: AbortSignal) => {
          calls.restore.push({ id, ref })
          if (options.restore !== undefined && options.restore !== null) await options.restore(id, ref, signal)
        },
      }),
    stats: async (id, signal) => {
      if (options.stats !== undefined) return options.stats(id, signal)
      return { memoryMiB: running.has(id) ? 512 : 0, cpuSeconds: 1.5, diskMiB: 128, gpuSeconds: 0, running: running.has(id) }
    },
  }

  return { provider, calls }
}

const TARGET_A: FsTarget = { targetKey: FsTargetKey('/a'), displayPath: '/a' }

async function expectEnvError(promise: PromiseLike<unknown>, code: EnvironmentErrorCode): Promise<EnvironmentError> {
  try {
    await promise
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    const envError = error as EnvironmentError
    expect(envError.code).toBe(code)
    return envError
  }
  throw new Error(`Expected EnvironmentError with code ${code}, but promise resolved`)
}

function expectSyncEnvError(fn: () => unknown, code: EnvironmentErrorCode): EnvironmentError {
  try {
    fn()
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(EnvironmentError)
    const envError = error as EnvironmentError
    expect(envError.code).toBe(code)
    return envError
  }
  throw new Error(`Expected EnvironmentError with code ${code}, but call succeeded`)
}

describe('Environment Service (ctx.environments)', () => {
  let ctx: Context
  let clock: FakeClock
  let media: MemoryStorageMedia

  async function mountService(configInput: Parameters<typeof Config>[0] = {}): Promise<void> {
    const validated = Config(configInput)
    await ctx.plugin(createEnvironmentPlugin({ clock, hostWorkspacePath: () => '/tmp/host-ws' }), validated)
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

  describe('configuration and load validation', () => {
    it('applies settled Config defaults and exposes them through resolve()', async () => {
      const defaults = Config({})
      expect(defaults.providers).toEqual(['apple-container', 'docker'])
      expect(defaults.sessionProviders).toEqual(['host'])
      expect(defaults.idleSuspendMinutes).toBe(30)
      expect(defaults.destroyAfterDays).toBe(30)
      expect(defaults.maxRunningEnvironments).toBe(8)
      expect(defaults.maxTotalMemoryMiB).toBe(12288)
      expect(defaults.leaseWaitSeconds).toBe(120)
      expect(defaults.guiIdleStopMinutes).toBe(10)

      await mountService({ defaultImage: DIGEST_CORE })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      const spec = await ctx.environments.resolve({})
      expect(spec.provider).toBe('docker')
      expect(spec.image).toBe(ImageRef(DIGEST_CORE))
      expect(spec.idleSuspendMinutes).toBe(30)
      expect(spec.destroyAfterDays).toBe(30)
      expect(spec.guiIdleStopMinutes).toBe(10)
      expect(spec.network.posture).toBe('balanced')
      expect(spec.resources).toEqual({ cpus: 2, memoryMiB: 1024, gpus: 0 })
      expect(Object.isFrozen(spec)).toBe(true)
    })

    it('fails at load on unknown keys, duplicate providers, null or unpinned defaultImage', async () => {
      const badUnknown: Config = Object.assign({}, Config({}))
      Reflect.set(badUnknown, 'extraKey', true)
      await expect(ctx.plugin(createEnvironmentPlugin({ clock }), badUnknown)).rejects.toThrow(/unknown config key/)

      const badDup: Config = Object.assign({}, Config({}), { providers: ['docker', 'docker'] })
      await expect(ctx.plugin(createEnvironmentPlugin({ clock }), badDup)).rejects.toThrow(/duplicate provider/)

      const badBlank: Config = Object.assign({}, Config({}), { sessionProviders: ['   '] })
      await expect(ctx.plugin(createEnvironmentPlugin({ clock }), badBlank)).rejects.toThrow(/blank provider/)

      const badNull: Config = Object.assign({}, Config({}))
      Reflect.set(badNull, 'defaultImage', null)
      await expect(ctx.plugin(createEnvironmentPlugin({ clock }), badNull)).rejects.toThrow(/cannot be null/)

      const badUnpinned: Config = Object.assign({}, Config({}), { defaultImage: 'cantilune/env-core:latest' })
      await expectEnvError(
        ctx.plugin(createEnvironmentPlugin({ clock }), badUnpinned),
        'IMAGE_NOT_PINNED',
      )
    })

    it('supports the default module apply() entrypoint over systemClock', async () => {
      const systemCtx = new Context()
      await mountMemoryStorageDomain(systemCtx, { media: new MemoryStorageMedia() })
      await systemCtx.plugin({ name: 'environment', inject: ['storageDomain'], Config, apply }, Config({}))
      expect(systemCtx.environments.listProviders()).toEqual(['host'])
      await systemCtx.fiber.dispose()
    })
  })

  describe('provider registration and resolution order', () => {
    it('probes providers in configured preference order and selects the first available', async () => {
      await mountService({ defaultImage: DIGEST_CORE })
      const apple = createFakeProvider({
        kind: 'apple-container',
        isolation: 'vm',
        probe: async () => ({ available: true, isolation: 'vm', runtime: 'apple-container 0.1' }),
      })
      const docker = createFakeProvider({ kind: 'docker', isolation: 'container' })

      const disposeApple = ctx.environments.registerProvider(apple.provider)
      ctx.environments.registerProvider(docker.provider)

      const first = await ctx.environments.resolve({})
      expect(first.provider).toBe('apple-container')
      expect(first.isolation).toBe('vm')
      expect(apple.calls.probe).toBe(1)
      expect(docker.calls.probe).toBe(0)

      // Unregistering apple-container falls through to docker.
      disposeApple()
      disposeApple() // idempotent
      const second = await ctx.environments.resolve({})
      expect(second.provider).toBe('docker')
      expect(second.isolation).toBe('container')
      expect(docker.calls.probe).toBe(1)
    })

    it('falls through when an earlier provider probes unavailable or throws, and never falls back to host', async () => {
      await mountService({ defaultImage: DIGEST_CORE })
      const apple = createFakeProvider({
        kind: 'apple-container',
        isolation: 'vm',
        probe: async () => ({ available: false, isolation: 'vm', reason: 'macOS 26 required' }),
      })
      const docker = createFakeProvider({
        kind: 'docker',
        isolation: 'container',
        probe: async () => {
          throw new Error('ECONNREFUSED /var/run/docker.sock')
        },
      })
      ctx.environments.registerProvider(apple.provider)
      ctx.environments.registerProvider(docker.provider)

      // Host IS registered, yet isolated resolution MUST fail with ENVIRONMENT_PROVIDER_UNAVAILABLE.
      expect(ctx.environments.listProviders()).toContain('host')
      const err = await expectEnvError(ctx.environments.resolve({}), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(err.probeResults).toEqual([
        { kind: 'apple-container', available: false, isolation: 'vm', reason: 'macOS 26 required' },
        { kind: 'docker', available: false, isolation: 'container', reason: 'ECONNREFUSED /var/run/docker.sock' },
      ])
      expect(err.message).toContain('apple-container')
      expect(err.message).toContain('docker')

      // Empty candidate list also fails with ENVIRONMENT_PROVIDER_UNAVAILABLE.
      const emptyErr = await expectEnvError(ctx.environments.resolve({ providers: [] }), 'ENVIRONMENT_PROVIDER_UNAVAILABLE')
      expect(emptyErr.probeResults).toEqual([])
    })

    it('defaults work sessions (profile: session) to host without probing isolated providers', async () => {
      await mountService({})
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      const spec = await ctx.environments.resolve({ profile: 'session' })
      expect(spec.provider).toBe('host')
      expect(spec.isolation).toBe('same-world')
      expect(spec.image).toBe(HOST_IMAGE_REF)
      expect(spec.network.posture).toBe('disabled')
      expect(docker.calls.probe).toBe(0)
    })

    it('rejects duplicate provider registration with ENVIRONMENT_PROVIDER_EXISTS and allows re-register after dispose', async () => {
      await mountService({})
      const docker1 = createFakeProvider({ kind: 'docker' })
      const docker2 = createFakeProvider({ kind: 'docker' })

      const dispose1 = ctx.environments.registerProvider(docker1.provider)
      expectSyncEnvError(() => ctx.environments.registerProvider(docker2.provider), 'ENVIRONMENT_PROVIDER_EXISTS')
      expectSyncEnvError(
        () => ctx.environments.registerProvider(createFakeProvider({ kind: 'host' }).provider),
        'ENVIRONMENT_PROVIDER_EXISTS',
      )

      dispose1()
      const dispose2 = ctx.environments.registerProvider(docker2.provider)
      expect(ctx.environments.listProviders()).toContain('docker')
      dispose2()
    })

    it('enforces IMAGE_NOT_PINNED for unpinned tags, missing images, and sha512 acceptance', async () => {
      await mountService({})
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      expect(isDigestPinnedImageRef(DIGEST_CORE)).toBe(true)
      expect(isDigestPinnedImageRef(DIGEST_SHA512)).toBe(true)
      expect(isDigestPinnedImageRef('cantilune/env-core:latest')).toBe(false)
      expect(isDigestPinnedImageRef('cantilune/env-core')).toBe(false)
      expect(isDigestPinnedImageRef('cantilune/env-core@sha256:1234')).toBe(false)
      expectSyncEnvError(() => parseImageRef('ubuntu:24.04'), 'IMAGE_NOT_PINNED')

      // Missing defaultImage and missing request.image fails with IMAGE_NOT_PINNED.
      await expectEnvError(ctx.environments.resolve({ provider: 'docker' }), 'IMAGE_NOT_PINNED')
      await expectEnvError(ctx.environments.resolve({ provider: 'docker', image: 'cantilune/env-core:latest' }), 'IMAGE_NOT_PINNED')

      const sha512Spec = await ctx.environments.resolve({ provider: 'docker', image: DIGEST_SHA512 })
      expect(sha512Spec.image).toBe(ImageRef(DIGEST_SHA512))
    })

    it('validates ENVIRONMENT_INPUT_INVALID on resolve, provision, lease, snapshot, and registerProvider', async () => {
      await mountService({ defaultImage: DIGEST_CORE })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', providers: ['docker'] }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ providers: [''] }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', resources: { cpus: 0 } }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', resources: { memoryMiB: 0 } }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', resources: { gpus: -1 } }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', volumes: [{ name: 'ws', mountPath: 'relative', readOnly: false }] }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({
          provider: 'docker',
          volumes: [
            { name: 'a', mountPath: '/workspace', readOnly: false },
            { name: 'b', mountPath: '/workspace', readOnly: true },
          ],
        }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', idleSuspendMinutes: 0 }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', idleSuspendMinutes: 100_000 }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', destroyAfterDays: 0 }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', guiIdleStopMinutes: 0 }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.resolve({ provider: 'docker', network: { posture: 'strict', allow: [''] } }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      expectSyncEnvError(
        () => ctx.environments.registerProvider(createFakeProvider({ kind: '  ' }).provider),
        'ENVIRONMENT_INPUT_INVALID',
      )

      const spec = await ctx.environments.resolve({ provider: 'docker' })
      await expectEnvError(
        ctx.environments.provision(spec, { kind: 'resident', id: '' }, ACTOR_HUMAN),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.provision(spec, OWNER_RESIDENT, { kind: 'human', id: '  ' }),
        'ENVIRONMENT_INPUT_INVALID',
      )

      const record = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      await expectEnvError(
        ctx.environments.lease(record.id, { id: '', kind: 'session', priority: 'work' }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.lease(record.id, { id: 'h1', kind: 'session', priority: 'work', ttlMs: 0 }),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.snapshot(record.id, '   ', ACTOR_HUMAN),
        'ENVIRONMENT_INPUT_INVALID',
      )
      await expectEnvError(
        ctx.environments.updateRecord(record.id, 0, { idleSuspendMinutes: 15 }),
        'ENVIRONMENT_INPUT_INVALID',
      )
    })
  })

  describe('all lifecycle states and compare-and-swap updates', () => {
    it('covers provisioning, stopped, running, suspended, destroyed, and failed states', async () => {
      await mountService({ defaultImage: DIGEST_CORE })

      // 1. Observe 'provisioning' mid-flight using a deterministic deferred barrier.
      const createGate = Promise.withResolvers<ProviderCreateResult>()
      const docker = createFakeProvider({
        kind: 'docker',
        create: async (_spec, id) => {
          const result = await createGate.promise
          return { ...result, instanceId: `docker:${id}` }
        },
      })
      ctx.environments.registerProvider(docker.provider)

      const spec = await ctx.environments.resolve({
        provider: 'docker',
        volumes: [{ name: 'workspace', mountPath: '/workspace', readOnly: false }],
        network: { posture: 'balanced', policyId: 'pol-1', allow: ['pypi.org'], deny: ['evil.example'] },
      })

      const provisionPromise = ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      // Wait for initial 'provisioning' row to commit before releasing barrier.
      await Promise.resolve()
      await Promise.resolve()
      const provisioningList = ctx.environments.list({ state: 'provisioning' })
      expect(provisioningList).toHaveLength(1)
      const envId = provisioningList[0]!.id
      expect(provisioningList[0]!.revision).toBe(1)

      // Operations refused while 'provisioning'.
      await expectEnvError(ctx.environments.lease(envId, WORK_HOLDER), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.suspend(envId), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.snapshot(envId, 'pre', ACTOR_HUMAN), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.stats(envId), 'ENVIRONMENT_INVALID_STATE')

      // 2. Release barrier -> 'stopped' (revision 2).
      createGate.resolve({ instanceId: 'placeholder', workspacePath: '/workspace' })
      const stopped = await provisionPromise
      expect(stopped.state).toBe('stopped')
      expect(stopped.revision).toBe(2)
      expect((await ctx.environments.stats(envId)).running).toBe(false)
      // Suspending an already stopped environment is idempotent.
      expect((await ctx.environments.suspend(envId)).state).toBe('stopped')

      // 3. Lease -> 'running'.
      const lease = await ctx.environments.lease(envId, WORK_HOLDER)
      expect(ctx.environments.get(envId)?.state).toBe('running')
      expect((await ctx.environments.stats(envId)).running).toBe(true)

      // Suspending while actively leased refuses without force.
      await expectEnvError(ctx.environments.suspend(envId), 'ENVIRONMENT_INVALID_STATE')

      // 4. Release + suspend -> 'suspended'.
      await lease.release()
      const suspended = await ctx.environments.suspend(envId)
      expect(suspended.state).toBe('suspended')
      expect(docker.calls.pause).toHaveLength(1)
      // Repeated suspend is idempotent.
      expect((await ctx.environments.suspend(envId)).state).toBe('suspended')

      // 5. Destroy -> 'destroyed' (idempotent, blocks subsequent mutations).
      const destroyed = await ctx.environments.destroy(envId, ACTOR_SYSTEM, { keepVolumes: true })
      expect(destroyed.state).toBe('destroyed')
      expect(destroyed.destroyedBy).toEqual(ACTOR_SYSTEM)
      expect(docker.calls.remove).toEqual([{ id: `docker:${envId}`, keepVolumes: true }])
      expect((await ctx.environments.destroy(envId, ACTOR_SYSTEM, { keepVolumes: false })).state).toBe('destroyed')

      await expectEnvError(ctx.environments.lease(envId, WORK_HOLDER), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.suspend(envId), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.snapshot(envId, 's', ACTOR_HUMAN), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(
        ctx.environments.updateRecord(envId, destroyed.revision, { idleSuspendMinutes: 10 }),
        'ENVIRONMENT_INVALID_STATE',
      )
      await expectEnvError(ctx.environments.stats(envId), 'ENVIRONMENT_INVALID_STATE')
    })

    it('transitions to failed when provider.create() or provider.start() fails and allows cleanup via destroy()', async () => {
      await mountService({ defaultImage: DIGEST_CORE })

      // Creation failure -> 'failed'.
      const failingCreate = createFakeProvider({
        kind: 'broken-create',
        create: async () => {
          throw new Error('disk full')
        },
      })
      ctx.environments.registerProvider(failingCreate.provider)
      const createSpec = await ctx.environments.resolve({ provider: 'broken-create' })
      await expect(ctx.environments.provision(createSpec, OWNER_PROJECT, ACTOR_RESIDENT)).rejects.toThrow('disk full')

      const [failedCreate] = ctx.environments.list({ provider: 'broken-create', state: 'failed' })
      expect(failedCreate).toBeDefined()
      expect(failedCreate!.failureReason).toBe('disk full')
      await expectEnvError(ctx.environments.lease(failedCreate!.id, WORK_HOLDER), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.suspend(failedCreate!.id), 'ENVIRONMENT_INVALID_STATE')
      await expectEnvError(ctx.environments.snapshot(failedCreate!.id, 's', ACTOR_HUMAN), 'ENVIRONMENT_INVALID_STATE')
      const cleanedCreate = await ctx.environments.destroy(failedCreate!.id, ACTOR_HUMAN, { keepVolumes: false })
      expect(cleanedCreate.state).toBe('destroyed')

      // Start failure -> 'failed' and releases capacity slot.
      const failingStart = createFakeProvider({
        kind: 'broken-start',
        start: async () => {
          throw new Error('cgroup mount failed')
        },
      })
      ctx.environments.registerProvider(failingStart.provider)
      const startSpec = await ctx.environments.resolve({ provider: 'broken-start' })
      const created = await ctx.environments.provision(startSpec, OWNER_HUMAN, ACTOR_HUMAN)
      await expect(ctx.environments.lease(created.id, WORK_HOLDER)).rejects.toThrow('cgroup mount failed')
      expect(ctx.environments.get(created.id)?.state).toBe('failed')
      expect(ctx.environments.get(created.id)?.failureReason).toBe('cgroup mount failed')

      const cleanedStart = await ctx.environments.destroy(created.id, ACTOR_HUMAN, { keepVolumes: false })
      expect(cleanedStart.state).toBe('destroyed')
      expect(failingStart.calls.remove).toHaveLength(1)
    })

    it('enforces compare-and-swap on revision and reports ENVIRONMENT_CONFLICT on stale writes', async () => {
      await mountService({ defaultImage: DIGEST_CORE })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const created = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      expect(created.revision).toBe(2)

      // Two concurrent callers read revision 2 and attempt updates; only the first succeeds.
      const [firstResult, secondResult] = await Promise.allSettled([
        ctx.environments.updateRecord(created.id, 2, {
          image: ImageRef(DIGEST_GUI),
          idleSuspendMinutes: 45,
          network: { posture: 'strict', allow: ['github.com'] },
        }),
        ctx.environments.updateRecord(created.id, 2, {
          resources: { cpus: 4, memoryMiB: 2048, gpus: 1 },
          destroyAfterDays: 60,
          guiIdleStopMinutes: 20,
        }),
      ])

      expect(firstResult.status).toBe('fulfilled')
      if (firstResult.status === 'fulfilled') {
        expect(firstResult.value.revision).toBe(3)
        expect(firstResult.value.image).toBe(ImageRef(DIGEST_GUI))
        expect(firstResult.value.idleSuspendMinutes).toBe(45)
      }

      expect(secondResult.status).toBe('rejected')
      if (secondResult.status === 'rejected') {
        expect(secondResult.reason).toBeInstanceOf(EnvironmentError)
        const conflict = secondResult.reason as EnvironmentError
        expect(conflict.code).toBe('ENVIRONMENT_CONFLICT')
        expect(conflict.expectedRevision).toBe(2)
        expect(conflict.actualRevision).toBe(3)
      }

      // Retrying with the latest revision succeeds.
      const retried = await ctx.environments.updateRecord(created.id, 3, {
        resources: { cpus: 4, memoryMiB: 2048, gpus: 1 },
      })
      expect(retried.revision).toBe(4)
      expect(retried.resources).toEqual({ cpus: 4, memoryMiB: 2048, gpus: 1 })
    })

    it('cleans up an orphaned provider instance if destroyed mid-provision', async () => {
      await mountService({ defaultImage: DIGEST_CORE })
      const gate = Promise.withResolvers<undefined>()
      const docker = createFakeProvider({
        kind: 'docker',
        create: async (_spec, id) => {
          await gate.promise
          return { instanceId: `docker:${id}` }
        },
      })
      ctx.environments.registerProvider(docker.provider)
      const spec = await ctx.environments.resolve({ provider: 'docker' })

      const provisionOp = ctx.environments.provision(spec, OWNER_SESSION, ACTOR_HUMAN)
      await Promise.resolve()
      await Promise.resolve()
      const [env] = ctx.environments.list({ state: 'provisioning' })
      expect(env).toBeDefined()

      await ctx.environments.destroy(env!.id, ACTOR_HUMAN, { keepVolumes: false })
      gate.resolve(undefined)

      await expectEnvError(provisionOp, 'ENVIRONMENT_CONFLICT')
      expect(ctx.environments.get(env!.id)?.state).toBe('destroyed')
      expect(docker.calls.remove).toEqual([{ id: `docker:${env!.id}`, keepVolumes: false }])
    })
  })

  describe('host provider', () => {
    it('wraps local ctx.fs, ctx.subprocess, and ctx.sandbox with isolation same-world', async () => {
      await ctx.plugin(StubFileSystem)
      await ctx.plugin(StubSubprocessRuntime)
      await ctx.plugin(StubSandboxProvider)

      await mountService({})
      const spec = await ctx.environments.resolve({ profile: 'session' })
      const record = await ctx.environments.provision(spec, OWNER_SESSION, ACTOR_HUMAN)
      expect(record.provider).toBe('host')
      expect(record.isolation).toBe('same-world')
      expect(record.image).toBe(HOST_IMAGE_REF)

      const lease = await ctx.environments.lease(record.id, WORK_HOLDER)
      expect(lease.connection.kind).toBe('host')
      if (lease.connection.kind === 'host') {
        expect(lease.connection.isolation).toBe('same-world')
        expect(lease.connection.providers.fs?.processPath(TARGET_A)).toBe('/tmp')
        expect(lease.connection.providers.fs?.fileUrl(TARGET_A)).toBe('file:///tmp')
        expect(lease.connection.providers.subprocess).toBeDefined()
        expect(lease.connection.providers.sandbox).toBeDefined()
      }

      // Host provider does not support snapshots.
      await expectEnvError(ctx.environments.snapshot(record.id, 'v1', ACTOR_HUMAN), 'ENVIRONMENT_UNSUPPORTED_OPERATION')

      await lease.release()
      await ctx.environments.suspend(record.id)
      await ctx.environments.destroy(record.id, ACTOR_HUMAN, { keepVolumes: true })
    })

    it('rejects unknown instances, stopped connects, and pre-aborted signals directly', async () => {
      const host = new HostEnvironmentProvider({
        readProviders: () => ({ fs: undefined, subprocess: undefined, sandbox: undefined }),
      })
      const ac = new AbortController()
      ac.abort(new Error('cancelled'))

      await expect(host.probe(ac.signal)).rejects.toThrow('cancelled')
      await expectEnvError(host.start('missing'), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(host.stop('missing'), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(host.connect('missing'), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(host.stats('missing'), 'ENVIRONMENT_NOT_FOUND')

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
      const created = await host.create(spec, EnvironmentId('env_host_1'))
      await expectEnvError(host.connect(created.instanceId), 'ENVIRONMENT_INVALID_STATE')
      await host.remove(created.instanceId, true)
    })
  })

  describe('lease refcounting, expiry, and idle suspend', () => {
    it('reference-counts leases, cancels idle timer on re-lease, and suspends after idleSuspendMinutes', async () => {
      await mountService({ defaultImage: DIGEST_CORE, idleSuspendMinutes: 30 })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const env = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)

      // First lease starts the environment; second lease shares the running instance.
      const lease1 = await ctx.environments.lease(env.id, WORK_HOLDER)
      const lease2 = await ctx.environments.lease(env.id, { ...WORK_HOLDER, id: 'turn-2' })
      expect(docker.calls.start).toHaveLength(1)
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(2)

      // Releasing first lease leaves refcount at 1 and arms no idle timer.
      await lease1.release()
      await lease1.release() // idempotent
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(1)
      expect(clock.pendingTimers).toBe(0)
      expect(lease1.active).toBe(false)
      expectSyncEnvError(() => { lease1.assertActive() }, 'ENVIRONMENT_LEASE_EXPIRED')
      expectSyncEnvError(() => lease1.requireConnection(), 'ENVIRONMENT_LEASE_EXPIRED')
      expect(lease2.requireConnection()).toBe(lease2.connection)

      // Advancing 40 minutes while lease2 is still held does NOT suspend.
      await clock.advance(40 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('running')

      // Releasing last lease arms the 30-minute idle suspend timer.
      await lease2.release()
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      expect(clock.pendingTimers).toBe(1)

      // Acquiring a new lease at 29 minutes cancels the idle timer.
      await clock.advance(29 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      const lease3 = await ctx.environments.lease(env.id, WORK_HOLDER)
      expect(clock.pendingTimers).toBe(0)
      expect(docker.calls.start).toHaveLength(1)

      // Advancing another 10 minutes with lease3 active keeps it running.
      await clock.advance(10 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('running')

      // Releasing lease3 starts a fresh 30-minute idle timer -> suspends at 30 minutes.
      await lease3.release()
      await clock.advance(29 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      await clock.advance(60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
      expect(docker.calls.pause).toHaveLength(1)

      // Next lease resumes the suspended environment.
      const lease4 = await ctx.environments.lease(env.id, WORK_HOLDER)
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      expect(docker.calls.start).toHaveLength(2)
      await lease4.release()
    })

    it('falls back to provider.stop() during suspend when provider omits pause()', async () => {
      await mountService({ defaultImage: DIGEST_CORE, idleSuspendMinutes: 5 })
      const noPause = createFakeProvider({ kind: 'no-pause', pause: null })
      ctx.environments.registerProvider(noPause.provider)

      const spec = await ctx.environments.resolve({ provider: 'no-pause' })
      const env = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      const lease = await ctx.environments.lease(env.id, WORK_HOLDER)
      await lease.release()

      await clock.advance(5 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
      expect(noPause.calls.stop).toHaveLength(1)
    })

    it('coalesces concurrent first leases onto a single provider.start() call', async () => {
      await mountService({ defaultImage: DIGEST_CORE })
      const startGate = Promise.withResolvers<undefined>()
      const docker = createFakeProvider({
        kind: 'docker',
        start: async () => {
          await startGate.promise
        },
      })
      ctx.environments.registerProvider(docker.provider)

      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const env = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)

      const leasePromiseA = ctx.environments.lease(env.id, { id: 'a', kind: 'session', priority: 'work' })
      const leasePromiseB = ctx.environments.lease(env.id, { id: 'b', kind: 'session', priority: 'work' })

      startGate.resolve(undefined)
      const [leaseA, leaseB] = await Promise.all([leasePromiseA, leasePromiseB])
      expect(docker.calls.start).toHaveLength(1)
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(2)

      await leaseA.release()
      await leaseB.release()
    })

    it('expires leases via ttlMs, force-suspend, and destroy, raising ENVIRONMENT_LEASE_EXPIRED', async () => {
      await mountService({ defaultImage: DIGEST_CORE, idleSuspendMinutes: 10 })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)
      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const env = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)

      // TTL expiry.
      const shortLease = await ctx.environments.lease(env.id, { ...WORK_HOLDER, ttlMs: 5_000 })
      expect(shortLease.active).toBe(true)
      await clock.advance(5_000)
      expect(shortLease.active).toBe(false)
      expectSyncEnvError(() => { shortLease.assertActive() }, 'ENVIRONMENT_LEASE_EXPIRED')
      expect(ctx.environments.listLeases(env.id).some(row => row.id === shortLease.id && row.state === 'expired')).toBe(true)

      // Force suspend expires active lease.
      const leaseForForce = await ctx.environments.lease(env.id, WORK_HOLDER)
      await ctx.environments.suspend(env.id, { force: true })
      expect(leaseForForce.active).toBe(false)
      expectSyncEnvError(() => leaseForForce.requireConnection(), 'ENVIRONMENT_LEASE_EXPIRED')

      // Destroy expires active lease.
      const leaseForDestroy = await ctx.environments.lease(env.id, WORK_HOLDER)
      await ctx.environments.destroy(env.id, ACTOR_HUMAN, { keepVolumes: false })
      expect(leaseForDestroy.active).toBe(false)
      expectSyncEnvError(() => { leaseForDestroy.assertActive() }, 'ENVIRONMENT_LEASE_EXPIRED')
    })

    it('arms idle suspend when connect() fails after start() succeeds', async () => {
      await mountService({ defaultImage: DIGEST_CORE, idleSuspendMinutes: 2 })
      let failOnce = true
      const docker = createFakeProvider({
        kind: 'docker',
        connect: async () => {
          if (failOnce) {
            failOnce = false
            throw new Error('helper handshake timeout')
          }
          return { kind: 'remote-helper', transport: 'exec-stdio', request: async () => null, close: async () => {} }
        },
      })
      ctx.environments.registerProvider(docker.provider)

      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const env = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)

      await expect(ctx.environments.lease(env.id, WORK_HOLDER)).rejects.toThrow('helper handshake timeout')
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)

      await clock.advance(2 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
    })
  })

  describe('host limits and capacity queue', () => {
    it('prioritizes work over heartbeat under maxRunningEnvironments and times out waiters after leaseWaitSeconds', async () => {
      await mountService({
        defaultImage: DIGEST_CORE,
        maxRunningEnvironments: 1,
        maxTotalMemoryMiB: 12288,
        leaseWaitSeconds: 60,
        idleSuspendMinutes: 30,
      })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      const spec = await ctx.environments.resolve({ provider: 'docker', resources: { memoryMiB: 1024 } })
      const envA = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      const envB = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      const envC = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)

      const leaseA = await ctx.environments.lease(envA.id, WORK_HOLDER)
      const order: string[] = []

      // Heartbeat queues first, then work queues second.
      const heartbeatPromise = ctx.environments.lease(envB.id, HEARTBEAT_HOLDER).then((lease) => {
        order.push('heartbeat')
        return lease
      })
      const workPromise = ctx.environments.lease(envC.id, WORK_HOLDER).then((lease) => {
        order.push('work')
        return lease
      })

      // Release and suspend envA -> work MUST wake before heartbeat!
      await leaseA.release()
      await ctx.environments.suspend(envA.id)

      const leaseC = await workPromise
      expect(order).toEqual(['work'])
      expect(ctx.environments.get(envC.id)?.state).toBe('running')
      expect(ctx.environments.get(envB.id)?.state).toBe('stopped')

      // Advance fake clock 60s -> heartbeat times out with ENVIRONMENT_CAPACITY.
      const hbErrorPromise = expectEnvError(heartbeatPromise, 'ENVIRONMENT_CAPACITY')
      await clock.advance(60_000)
      await hbErrorPromise

      await leaseC.release()
    })

    it('enforces maxTotalMemoryMiB, rejects impossible requests immediately, and wakes waiters on abort of blocker', async () => {
      await mountService({
        defaultImage: DIGEST_CORE,
        maxRunningEnvironments: 8,
        maxTotalMemoryMiB: 4096,
        leaseWaitSeconds: 120,
      })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      const hugeSpec = await ctx.environments.resolve({ provider: 'docker', resources: { memoryMiB: 8192 } })
      const hugeEnv = await ctx.environments.provision(hugeSpec, OWNER_RESIDENT, ACTOR_HUMAN)
      // Impossible memory request fails immediately without waiting 120s.
      await expectEnvError(ctx.environments.lease(hugeEnv.id, WORK_HOLDER), 'ENVIRONMENT_CAPACITY')

      const spec2G = await ctx.environments.resolve({ provider: 'docker', resources: { memoryMiB: 2048 } })
      const spec3G = await ctx.environments.resolve({ provider: 'docker', resources: { memoryMiB: 3072 } })
      const spec1G = await ctx.environments.resolve({ provider: 'docker', resources: { memoryMiB: 1024 } })

      const env1 = await ctx.environments.provision(spec2G, OWNER_RESIDENT, ACTOR_HUMAN)
      const env2 = await ctx.environments.provision(spec3G, OWNER_RESIDENT, ACTOR_HUMAN)
      const env3 = await ctx.environments.provision(spec1G, OWNER_RESIDENT, ACTOR_HUMAN)

      const lease1 = await ctx.environments.lease(env1.id, WORK_HOLDER)
      // 2048 MiB free: 3072 MiB work queues; 1024 MiB heartbeat waits behind queued work.
      const ac = new AbortController()
      const workWait = ctx.environments.lease(env2.id, WORK_HOLDER, ac.signal)
      const hbWait = ctx.environments.lease(env3.id, HEARTBEAT_HOLDER)

      // Aborting the blocking work waiter pumps the queue and immediately admits the 1024 MiB heartbeat.
      ac.abort(new Error('work cancelled'))
      await expect(workWait).rejects.toThrow('work cancelled')

      const lease3 = await hbWait
      expect(ctx.environments.get(env3.id)?.state).toBe('running')

      await lease1.release()
      await lease3.release()
    })

    it('rejects queued waiters with ENVIRONMENT_INVALID_STATE when their target environment is destroyed', async () => {
      await mountService({
        defaultImage: DIGEST_CORE,
        maxRunningEnvironments: 1,
        leaseWaitSeconds: 120,
      })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)
      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const env1 = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      const env2 = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)

      const lease1 = await ctx.environments.lease(env1.id, WORK_HOLDER)
      const queued = ctx.environments.lease(env2.id, WORK_HOLDER)

      const waitErr = expectEnvError(queued, 'ENVIRONMENT_INVALID_STATE')
      await ctx.environments.destroy(env2.id, ACTOR_HUMAN, { keepVolumes: false })
      await waitErr
      await lease1.release()
    })
  })

  describe('snapshots, restore, filtering, and missing entities', () => {
    it('creates and restores snapshots, and raises ENVIRONMENT_SNAPSHOT_NOT_FOUND and ENVIRONMENT_UNSUPPORTED_OPERATION', async () => {
      await mountService({ defaultImage: DIGEST_CORE })
      const docker = createFakeProvider({ kind: 'docker' })
      const snapOnly = createFakeProvider({ kind: 'snap-only', restore: null })
      ctx.environments.registerProvider(docker.provider)
      ctx.environments.registerProvider(snapOnly.provider)

      const spec = await ctx.environments.resolve({ provider: 'docker' })
      const env1 = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      const env2 = await ctx.environments.provision(spec, OWNER_SESSION, ACTOR_HUMAN)

      const snap = await ctx.environments.snapshot(env1.id, 'before-upgrade', ACTOR_HUMAN)
      expect(ctx.environments.getSnapshot(snap.id)).toEqual(snap)
      expect(ctx.environments.listSnapshots(env1.id)).toEqual([snap])
      expect(ctx.environments.listSnapshots(env2.id)).toEqual([])

      // Restoring with unknown snapshot or another environment's snapshot fails with ENVIRONMENT_SNAPSHOT_NOT_FOUND.
      await expectEnvError(
        ctx.environments.restore(env1.id, EnvironmentSnapshotId('snap_unknown'), ACTOR_HUMAN),
        'ENVIRONMENT_SNAPSHOT_NOT_FOUND',
      )
      await expectEnvError(
        ctx.environments.restore(env2.id, snap.id, ACTOR_HUMAN),
        'ENVIRONMENT_SNAPSHOT_NOT_FOUND',
      )

      const restored = await ctx.environments.restore(env1.id, snap.id, ACTOR_HUMAN)
      expect(restored.revision).toBe(env1.revision + 1)
      expect(docker.calls.restore).toEqual([{ id: `docker:${env1.id}`, ref: snap.providerSnapshotRef }])

      // Provider with snapshot but without restore fails with ENVIRONMENT_UNSUPPORTED_OPERATION.
      const snapOnlySpec = await ctx.environments.resolve({ provider: 'snap-only' })
      const env3 = await ctx.environments.provision(snapOnlySpec, OWNER_PROJECT, ACTOR_HUMAN)
      const snap3 = await ctx.environments.snapshot(env3.id, 's1', ACTOR_HUMAN)
      await expectEnvError(ctx.environments.restore(env3.id, snap3.id, ACTOR_HUMAN), 'ENVIRONMENT_UNSUPPORTED_OPERATION')

      // Missing environment id raises ENVIRONMENT_NOT_FOUND across lifecycle methods.
      const missing = EnvironmentId('env_missing')
      expect(ctx.environments.get(missing)).toBeUndefined()
      await expectEnvError(ctx.environments.lease(missing, WORK_HOLDER), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(ctx.environments.suspend(missing), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(ctx.environments.destroy(missing, ACTOR_HUMAN, { keepVolumes: true }), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(ctx.environments.snapshot(missing, 'x', ACTOR_HUMAN), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(ctx.environments.restore(missing, snap.id, ACTOR_HUMAN), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(ctx.environments.updateRecord(missing, 1, { idleSuspendMinutes: 5 }), 'ENVIRONMENT_NOT_FOUND')
      await expectEnvError(ctx.environments.stats(missing), 'ENVIRONMENT_NOT_FOUND')
    })

    it('filters list() by owner, ownerKind, provider, and single or multiple states', async () => {
      await mountService({ defaultImage: DIGEST_CORE })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)

      const dockerSpec = await ctx.environments.resolve({ provider: 'docker' })
      const hostSpec = await ctx.environments.resolve({ profile: 'session' })

      const e1 = await ctx.environments.provision(dockerSpec, OWNER_RESIDENT, ACTOR_HUMAN)
      await clock.advance(1)
      const e2 = await ctx.environments.provision(hostSpec, OWNER_SESSION, ACTOR_HUMAN)
      const lease2 = await ctx.environments.lease(e2.id, WORK_HOLDER)

      expect(ctx.environments.list({ owner: OWNER_RESIDENT }).map(r => r.id)).toEqual([e1.id])
      expect(ctx.environments.list({ ownerKind: 'session' }).map(r => r.id)).toEqual([e2.id])
      expect(ctx.environments.list({ provider: 'docker' }).map(r => r.id)).toEqual([e1.id])
      expect(ctx.environments.list({ state: 'running' }).map(r => r.id)).toEqual([e2.id])
      expect(ctx.environments.list({ state: ['stopped', 'running'] }).map(r => r.id)).toEqual([e1.id, e2.id])

      await lease2.release()
    })
  })

  describe('disposal and restart recovery', () => {
    it('disposal releases active leases, closes connections, rejects queued waiters, and closes the service', async () => {
      await mountService({ defaultImage: DIGEST_CORE, maxRunningEnvironments: 1, leaseWaitSeconds: 120 })
      const docker = createFakeProvider({ kind: 'docker' })
      ctx.environments.registerProvider(docker.provider)
      const spec = await ctx.environments.resolve({ provider: 'docker' })

      const env1 = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)
      const env2 = await ctx.environments.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN)

      const service = ctx.environments
      const lease1 = await service.lease(env1.id, WORK_HOLDER)
      const queuedWaiter = service.lease(env2.id, HEARTBEAT_HOLDER)
      const closedWaiterExpectation = expectEnvError(queuedWaiter, 'ENVIRONMENT_CLOSED')

      await ctx.fiber.dispose()

      await closedWaiterExpectation
      expect(lease1.active).toBe(false)
      expect(docker.calls.closedConnections).toBe(1)
      expectSyncEnvError(() => { lease1.assertActive() }, 'ENVIRONMENT_LEASE_EXPIRED')
      expect(clock.pendingTimers).toBe(0)

      // Every service call after disposal rejects/throws with ENVIRONMENT_CLOSED.
      await expectEnvError(service.resolve({ profile: 'session' }), 'ENVIRONMENT_CLOSED')
      await expectEnvError(service.provision(spec, OWNER_RESIDENT, ACTOR_HUMAN), 'ENVIRONMENT_CLOSED')
      await expectEnvError(service.lease(env1.id, WORK_HOLDER), 'ENVIRONMENT_CLOSED')
      await expectEnvError(service.suspend(env1.id), 'ENVIRONMENT_CLOSED')
      await expectEnvError(service.destroy(env1.id, ACTOR_HUMAN, { keepVolumes: true }), 'ENVIRONMENT_CLOSED')
      await expectEnvError(service.snapshot(env1.id, 's', ACTOR_HUMAN), 'ENVIRONMENT_CLOSED')
      await expectEnvError(service.restore(env1.id, EnvironmentSnapshotId('snap_1'), ACTOR_HUMAN), 'ENVIRONMENT_CLOSED')
      await expectEnvError(service.updateRecord(env1.id, 1, { idleSuspendMinutes: 5 }), 'ENVIRONMENT_CLOSED')
      await expectEnvError(service.stats(env1.id), 'ENVIRONMENT_CLOSED')
      expectSyncEnvError(() => service.get(env1.id), 'ENVIRONMENT_CLOSED')
      expectSyncEnvError(() => service.list(), 'ENVIRONMENT_CLOSED')
      expectSyncEnvError(() => service.listLeases(), 'ENVIRONMENT_CLOSED')
      expectSyncEnvError(() => service.listSnapshots(env1.id), 'ENVIRONMENT_CLOSED')
      expectSyncEnvError(() => service.listProviders(), 'ENVIRONMENT_CLOSED')
      expectSyncEnvError(() => service.registerProvider(docker.provider), 'ENVIRONMENT_CLOSED')
    })

    it('reconciles persisted running environments and stale active leases on restart', async () => {
      await mountService({ idleSuspendMinutes: 10, maxRunningEnvironments: 1 })
      const spec = await ctx.environments.resolve({ profile: 'session' })
      const env = await ctx.environments.provision(spec, OWNER_SESSION, ACTOR_HUMAN)
      const lease = await ctx.environments.lease(env.id, WORK_HOLDER)
      expect(ctx.environments.get(env.id)?.state).toBe('running')

      // Simulate restart over the same MemoryStorageMedia.
      await ctx.fiber.dispose()
      expect(lease.active).toBe(false)

      ctx = new Context()
      await mountMemoryStorageDomain(ctx, { media })
      await mountService({ idleSuspendMinutes: 10, maxRunningEnvironments: 1 })

      // Persisted lease is marked expired; running host env was hydrated and its idle timer armed.
      const storedLeases = ctx.environments.listLeases(env.id)
      expect(storedLeases).toHaveLength(1)
      expect(storedLeases[0]!.state).toBe('expired')
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      expect(clock.pendingTimers).toBe(1)

      // Advancing 10 minutes suspends the hydrated host environment automatically.
      await clock.advance(10 * 60_000)
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
    })
  })
})
