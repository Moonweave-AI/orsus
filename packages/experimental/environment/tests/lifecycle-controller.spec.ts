import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import {
  BudgetAccountId, BudgetServiceImpl, budgetAccountDomainSpec, budgetEntryDomainSpec,
} from '@moonweaveai/orsus-experimental-budget'
import {
  Config,
  createEnvironmentPlugin,
  destroyDueAt,
  EnvironmentError,
  ImageRef,
  usageOwnerOf,
  withClearServerNames,
  type EnvironmentActor,
  HostEnvironmentProvider,
  type EnvironmentApprovalOutcome,
  type EnvironmentLazyService,
  type EnvironmentLeaseHolder,
  type EnvironmentLifecycleEvent,
  type EnvironmentOwner,
  type EnvironmentProcessExit,
  type EnvironmentProcessHandle,
  type EnvironmentProcessLauncher,
  type EnvironmentRecord,
  type EnvironmentSpec,
  type EnvironmentStats,
} from '../src/index.ts'
import { environmentSnapshotRecordSchema } from '../src/schema.ts'
import { createFakeProvider, expectEnvError } from './support.ts'

const DIGEST_CORE = `orsus/env-core@sha256:${'a'.repeat(64)}`
const DIGEST_GUI = `orsus/env-gui@sha256:${'b'.repeat(64)}`
const OWNER: EnvironmentOwner = { kind: 'resident', id: 'res-1' }
const ACTOR: EnvironmentActor = { kind: 'human', id: 'alice' }
const WORK: EnvironmentLeaseHolder = { id: 'turn-1', kind: 'session', priority: 'work' }
const DAY = 86_400_000

async function settle(): Promise<void> {
  for (let turn = 0; turn < 30; turn++) await Promise.resolve()
}

interface FakeProcess {
  readonly name: string
  readonly handle: EnvironmentProcessHandle
  terminated: boolean
  exit(code: number): void
}

describe('environment lifecycle controller', () => {
  let ctx: Context
  let clock: FakeClock
  let events: EnvironmentLifecycleEvent[]

  async function mount(config: Parameters<typeof Config>[0] = {}): Promise<void> {
    await ctx.plugin(createEnvironmentPlugin({ clock }), Config({ defaultImage: DIGEST_CORE, ...config }))
  }

  async function provision(
    provider: ReturnType<typeof createFakeProvider>,
    overrides: Partial<EnvironmentSpec> = {},
    owner: EnvironmentOwner = OWNER,
  ): Promise<EnvironmentRecord> {
    if (!ctx.environments.listProviders().includes(provider.provider.kind)) ctx.environments.registerProvider(provider.provider)
    const spec = await ctx.environments.resolve({ provider: provider.provider.kind })
    return ctx.environments.provision({ ...spec, ...overrides }, owner, ACTOR)
  }

  function kinds(): string[] {
    return events.map(event => event.kind)
  }

  beforeEach(async () => {
    ctx = new Context()
    clock = createFakeClock(new Date('2026-12-03T08:00:00.000Z'))
    events = []
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    ctx.on('environment/lifecycle', (event) => { events.push(event) })
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
    expect(clock.pendingTimers).toBe(0)
  })

  describe('idle suspend and destroy after suspension', () => {
    it('suspends after the idle window and destroys after destroyAfterDays, keeping volumes', async () => {
      await mount({ idleSuspendMinutes: 30, destroyAfterDays: 2 })
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provision(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()

      await clock.advance(30 * 60_000)
      await settle()
      const suspended = ctx.environments.get(env.id)
      expect(suspended?.state).toBe('suspended')
      expect(suspended?.suspendedAt).toBe(clock.now().getTime())
      expect(kinds()).toEqual(['resumed', 'suspended'])
      expect(events[1]).toMatchObject({ kind: 'suspended', reason: 'idle', environmentId: env.id, owner: OWNER })

      await clock.advance(2 * DAY - 1_000)
      await settle()
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
      await clock.advance(1_000)
      await settle()
      expect(ctx.environments.get(env.id)).toMatchObject({ state: 'destroyed', destroyedBy: { kind: 'system' } })
      expect(docker.calls.remove).toEqual([{ id: env.providerInstanceId, keepVolumes: true }])
      expect(events.at(-1)).toMatchObject({ kind: 'destroyed', reason: 'expired', keepVolumes: true })
    })

    it('waits past the maximum timer delay in steps and cancels the wait when the environment resumes', async () => {
      await mount({ destroyAfterDays: 30 })
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provision(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()
      await ctx.environments.suspend(env.id)
      expect(clock.pendingTimers).toBe(1)

      await clock.advance(25 * DAY)
      await settle()
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
      const lease = await ctx.environments.lease(env.id, WORK)
      await lease.release()
      await ctx.environments.suspend(env.id)
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
      await clock.advance(30 * DAY)
      await settle()
      expect(ctx.environments.get(env.id)?.state).toBe('destroyed')
    })

    it('rearms when destroyAfterDays changes and leaves a never-suspended environment alone', async () => {
      await mount({ destroyAfterDays: 30 })
      const docker = createFakeProvider({ kind: 'docker' })
      const stopped = await provision(docker)
      const env = await provision(docker)
      await ctx.environments.suspend(env.id)
      await (await ctx.environments.lease(env.id, WORK)).release()
      await ctx.environments.suspend(env.id, {})
      const current = ctx.environments.get(env.id) as EnvironmentRecord
      expect(destroyDueAt(current)).toBe((current.suspendedAt as number) + 30 * DAY)
      await ctx.environments.updateRecord(env.id, current.revision, { destroyAfterDays: 1 })
      await clock.advance(DAY)
      await settle()
      expect(ctx.environments.get(env.id)?.state).toBe('destroyed')
      expect(ctx.environments.get(stopped.id)?.state).toBe('stopped')
    })

    it('defers a failed destroy by destroyRetryMinutes and retries', async () => {
      await mount({ destroyAfterDays: 1, destroyRetryMinutes: 10 })
      let failures = 1
      const docker = createFakeProvider({
        kind: 'docker',
        remove: () => (failures-- > 0 ? Promise.reject(new Error('busy')) : Promise.resolve()),
      })
      const env = await provision(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()
      await ctx.environments.suspend(env.id)

      await clock.advance(DAY)
      await settle()
      expect(docker.calls.remove).toHaveLength(1)
      expect(ctx.environments.get(env.id)?.state).not.toBe('destroyed')
      await clock.advance(10 * 60_000)
      await settle()
      expect(docker.calls.remove).toHaveLength(2)
      expect(ctx.environments.get(env.id)?.state).toBe('destroyed')
    })

    it('keeps an environment running when a lease resumes it during the pre-destroy snapshot', async () => {
      await mount({ destroyAfterDays: 1, snapshotBeforeActions: ['environment-destroy'] })
      const snapshotting = Promise.withResolvers<string>()
      const docker = createFakeProvider({ kind: 'docker', snapshot: () => snapshotting.promise })
      const env = await provision(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()
      await ctx.environments.suspend(env.id)

      await clock.advance(DAY)
      await settle()
      expect(docker.calls.snapshot).toHaveLength(1)
      const leasing = ctx.environments.lease(env.id, WORK)
      await settle()
      snapshotting.resolve('snap-late')
      const lease = await leasing
      await settle()

      expect(docker.calls.remove).toEqual([])
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(1)
      await lease.release()
      await ctx.environments.destroy(env.id, ACTOR, { keepVolumes: true })
    })

    it('snapshots before an expired destroy when environment-destroy is configured, and does not destroy when it cannot', async () => {
      await mount({ destroyAfterDays: 1, destroyRetryMinutes: 10, snapshotBeforeActions: ['environment-destroy'] })
      const docker = createFakeProvider({ kind: 'docker' })
      const bare = createFakeProvider({ kind: 'bare', snapshot: null })
      const withSnapshot = await provision(docker)
      const without = await provision(bare)
      for (const env of [withSnapshot, without]) {
        await (await ctx.environments.lease(env.id, WORK)).release()
        await ctx.environments.suspend(env.id)
      }
      await clock.advance(DAY)
      await settle()
      expect(docker.calls.snapshot).toEqual([{ id: withSnapshot.providerInstanceId, label: 'before:environment-destroy' }])
      expect(ctx.environments.get(withSnapshot.id)?.state).toBe('destroyed')
      expect(ctx.environments.get(without.id)?.state).toBe('suspended')
      expect(bare.calls.remove).toEqual([])
      expect(events.some(event => event.kind === 'snapshot-created' && event.beforeAction === 'environment-destroy')).toBe(true)
    })
  })

  describe('failed provider suspend', () => {
    it('keeps the environment running with its idle timer rearmed and its meter tracking', async () => {
      await mount({ idleSuspendMinutes: 30 })
      let failures = 1
      const docker = createFakeProvider({
        kind: 'docker',
        pause: () => (failures-- > 0 ? Promise.reject(new Error('docker busy')) : Promise.resolve()),
      })
      const env = await provision(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()

      await clock.advance(30 * 60_000)
      await settle()
      expect(ctx.environments.get(env.id)?.state).toBe('running')
      await clock.advance(30 * 60_000)
      await settle()
      expect(docker.calls.pause).toHaveLength(2)
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
    })
  })

  describe('snapshots and approval-gated restore', () => {
    it('snapshots only for configured action classes', async () => {
      await mount({ snapshotBeforeActions: ['environment-widen', 'egress-widen'] })
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provision(docker)
      await expect(ctx.environments.snapshotBeforeAction(env.id, 'capability-install', ACTOR)).resolves.toBeUndefined()
      const snapshot = await ctx.environments.snapshotBeforeAction(env.id, 'environment-widen', ACTOR)
      expect(snapshot?.label).toBe('before:environment-widen')
      expect(events).toEqual([expect.objectContaining({ kind: 'snapshot-created', beforeAction: 'environment-widen', label: 'before:environment-widen' })])
      await ctx.environments.snapshot(env.id, 'manual', ACTOR)
      expect(events.at(-1)).toMatchObject({ kind: 'snapshot-created', label: 'manual', beforeAction: undefined })
    })

    it('restores only after an answerer allows it once', async () => {
      await mount()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provision(docker)
      const snapshot = await ctx.environments.snapshot(env.id, 'base', ACTOR)
      const asked: string[] = []
      ctx.on('environment/restore-approval', (request) => {
        asked.push(`${request.environmentId}:${request.snapshotId}:${request.label}:${request.actor.id}`)
        return Promise.resolve('allowed-once')
      })

      await ctx.environments.restore(env.id, snapshot.id, ACTOR)
      expect(asked).toEqual([`${env.id}:${snapshot.id}:base:alice`])
      expect(docker.calls.restore).toHaveLength(1)
      expect(events.at(-1)).toMatchObject({ kind: 'restored', snapshotId: snapshot.id, label: 'base' })
    })

    it.each<EnvironmentApprovalOutcome>(['rejected', 'cancelled', 'unavailable'])('refuses a restore the answerer answers with %s', async (outcome) => {
      await mount()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provision(docker)
      const snapshot = await ctx.environments.snapshot(env.id, 'base', ACTOR)
      ctx.on('environment/restore-approval', () => Promise.resolve(outcome))

      const error = await expectEnvError(ctx.environments.restore(env.id, snapshot.id, ACTOR), 'ENVIRONMENT_RESTORE_NOT_APPROVED')
      expect(error.approvalOutcome).toBe(outcome)
      expect(docker.calls.restore).toEqual([])
      expect(events.at(-1)).toMatchObject({ kind: 'restore-refused', outcome })
    })

    it('fails closed with no answerer, with a throwing answerer, and with a rogue answer', async () => {
      await mount()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provision(docker)
      const snapshot = await ctx.environments.snapshot(env.id, 'base', ACTOR)

      const none = await expectEnvError(ctx.environments.restore(env.id, snapshot.id, ACTOR), 'ENVIRONMENT_RESTORE_NOT_APPROVED')
      expect(none.approvalOutcome).toBe('unavailable')
      const dispose = ctx.on('environment/restore-approval', () => Promise.reject(new Error('inbox down')))
      expect((await expectEnvError(ctx.environments.restore(env.id, snapshot.id, ACTOR), 'ENVIRONMENT_RESTORE_NOT_APPROVED')).approvalOutcome).toBe('unavailable')
      dispose()
      const rogue = ctx.on('environment/restore-approval', () => Promise.resolve('yes' as EnvironmentApprovalOutcome))
      expect((await expectEnvError(ctx.environments.restore(env.id, snapshot.id, ACTOR), 'ENVIRONMENT_RESTORE_NOT_APPROVED')).approvalOutcome).toBe('unavailable')
      rogue()
      expect(docker.calls.restore).toEqual([])
    })

    it('reports cancelled when the signal aborts while the question is open, and keeps the environment usable meanwhile', async () => {
      await mount()
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provision(docker)
      const snapshot = await ctx.environments.snapshot(env.id, 'base', ACTOR)
      ctx.on('environment/restore-approval', () => new Promise<EnvironmentApprovalOutcome>(() => {}))
      const abort = new AbortController()

      const restoring = ctx.environments.restore(env.id, snapshot.id, ACTOR, abort.signal)
      const failure = expectEnvError(restoring, 'ENVIRONMENT_RESTORE_NOT_APPROVED')
      await settle()
      const lease = await ctx.environments.lease(env.id, WORK)
      await lease.release()
      abort.abort()
      expect((await failure).approvalOutcome).toBe('cancelled')
    })

    it('contains a failing lifecycle listener', async () => {
      await mount()
      ctx.on('environment/lifecycle', () => { throw new Error('listener bug') })
      const docker = createFakeProvider({ kind: 'docker' })
      const env = await provision(docker)
      await expect(ctx.environments.snapshot(env.id, 'x', ACTOR)).resolves.toMatchObject({ label: 'x' })
    })
  })

  describe('on-demand GUI services', () => {
    const SERVICES: readonly EnvironmentLazyService[] = [
      { name: 'display', argv: ['Xvfb', ':99'], settleMs: 500 },
      { name: 'vnc', argv: ['x11vnc'], settleMs: 500 },
      { name: 'browser', argv: ['env', 'DISPLAY=:99', 'chromium', '--user-data-dir=/workspace/.chromium-profile'], settleMs: 1_000 },
    ]
    let processes: FakeProcess[]
    let spawned: string[]
    const commands = new Map<string, readonly string[]>()
    let failOn: string | undefined
    let unwaitable: string | undefined
    let order: string[]

    function launcher(): EnvironmentProcessLauncher {
      return {
        spawn: (spec) => {
          spawned.push(spec.name)
          commands.set(spec.name, spec.argv)
          const exited = Promise.withResolvers<EnvironmentProcessExit>()
          const fake: FakeProcess = {
            name: spec.name,
            terminated: false,
            exit: (code) => { exited.resolve({ exitCode: code, signal: null }) },
            handle: {
              done: exited.promise,
              terminate: () => { fake.terminated = true; order.push(`terminate:${spec.name}`); exited.resolve({ exitCode: null, signal: 'SIGTERM' }) },
              waitForExit: () => (spec.name === unwaitable ? Promise.reject(new Error('lost')) : Promise.resolve(true)),
            },
          }
          processes.push(fake)
          if (spec.name === failOn) fake.exit(1)
          return fake.handle
        },
      }
    }

    async function guiEnv(): Promise<EnvironmentRecord> {
      ctx.environments.registerLazyServiceSource({ lazyServicesOf: image => (image === ImageRef(DIGEST_GUI) ? SERVICES : []) })
      ctx.environments.registerProcessLauncher(connection => (connection.kind === 'remote-helper' ? launcher() : undefined))
      return provision(createFakeProvider({ kind: 'docker' }), { image: ImageRef(DIGEST_GUI) })
    }

    async function startGui(id: EnvironmentRecord['id']) {
      const starting = ctx.environments.ensureGui(id)
      for (let step = 0; step < SERVICES.length; step++) {
        await settle()
        await clock.advance(SERVICES[step]?.settleMs ?? 0)
      }
      return starting
    }

    beforeEach(() => {
      processes = []
      spawned = []
      order = []
      failOn = undefined
      unwaitable = undefined
    })

    it('starts the services in order on first use, holds a lease, and stops them after the idle window', async () => {
      await mount({ guiIdleStopMinutes: 10, idleSuspendMinutes: 5 })
      const env = await guiEnv()
      expect(ctx.environments.guiStatus(env.id)).toEqual({ running: false, services: [] })
      expect(spawned).toEqual([])

      const status = await startGui(env.id)
      expect(spawned).toEqual(['display', 'vnc', 'browser'])
      expect(commands.get('display')).toEqual(['Xvfb', ':99'])
      expect(commands.get('browser')).toEqual(withClearServerNames([
        'env', 'HTTP_PROXY=http://127.0.0.1:3128', 'HTTPS_PROXY=http://127.0.0.1:3128', 'NO_PROXY=localhost,127.0.0.1',
        'DISPLAY=:99', 'chromium', '--user-data-dir=/workspace/.chromium-profile',
      ]))
      expect(status.services).toEqual(['display', 'vnc', 'browser'])
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(1)
      expect(events.at(-1)).toMatchObject({ kind: 'gui-started', services: ['display', 'vnc', 'browser'] })

      await clock.advance(9 * 60_000)
      expect(ctx.environments.touchGui(env.id)).toBe(true)
      await clock.advance(9 * 60_000)
      expect(ctx.environments.guiStatus(env.id).running).toBe(true)
      await clock.advance(60_000)
      await settle()
      expect(order).toEqual(['terminate:browser', 'terminate:vnc', 'terminate:display'])
      expect(ctx.environments.guiStatus(env.id).running).toBe(false)
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      expect(events.at(-1)).toMatchObject({ kind: 'gui-stopped', reason: 'idle' })

      // The released lease starts the ordinary idle window, so the environment still suspends later.
      await clock.advance(5 * 60_000)
      await settle()
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')
      expect(ctx.environments.touchGui(env.id)).toBe(false)
    })

    it('keeps the services running while something holds them and starts the idle time after the last release', async () => {
      await mount({ guiIdleStopMinutes: 10, idleSuspendMinutes: 5 })
      const env = await guiEnv()
      // A hold taken before the start also counts.
      const view = ctx.environments.holdGui(env.id)
      await expect(startGui(env.id)).resolves.toMatchObject({ running: true, idleStopAt: undefined })
      const step = ctx.environments.holdGui(env.id)
      await clock.advance(60 * 60_000)
      step()
      step()
      await clock.advance(60 * 60_000)
      await settle()
      expect(ctx.environments.guiStatus(env.id).running).toBe(true)
      view()
      expect(ctx.environments.guiStatus(env.id).idleStopAt).toBeDefined()
      await clock.advance(10 * 60_000)
      await settle()
      expect(ctx.environments.guiStatus(env.id).running).toBe(false)
      expect(events.at(-1)).toMatchObject({ kind: 'gui-stopped', reason: 'idle' })
    })

    it('starts services together that do not need each other', async () => {
      await mount()
      const env = await guiEnv()
      const starting = ctx.environments.ensureGui(env.id)
      await settle()
      expect(spawned).toEqual(['display'])
      await clock.advance(SERVICES[0]?.settleMs ?? 0)
      await settle()
      expect(spawned).toEqual(['display', 'vnc', 'browser'])
      await clock.advance(Math.max(...SERVICES.map(service => service.settleMs)))
      await expect(starting).resolves.toMatchObject({ services: ['display', 'vnc', 'browser'] })
    })

    it('shares one start between callers and reports running services without restarting', async () => {
      await mount()
      const env = await guiEnv()
      const first = ctx.environments.ensureGui(env.id)
      const second = ctx.environments.ensureGui(env.id)
      await settle()
      for (const service of SERVICES) {
        await settle()
        await clock.advance(service.settleMs)
      }
      expect(await first).toEqual(await second)
      expect(spawned).toHaveLength(3)
      await expect(ctx.environments.ensureGui(env.id)).resolves.toMatchObject({ running: true })
      expect(spawned).toHaveLength(3)
      await ctx.environments.stopGui(env.id)
      await ctx.environments.stopGui(env.id)
      expect(events.filter(event => event.kind === 'gui-stopped')).toHaveLength(1)
      expect(events.at(-1)).toMatchObject({ reason: 'requested' })
    })

    it('fails the start and tears down when a service exits before it settles', async () => {
      await mount()
      const env = await guiEnv()
      failOn = 'vnc'
      const starting = ctx.environments.ensureGui(env.id)
      const failure = expectEnvError(starting, 'ENVIRONMENT_GUI_FAILED')
      await settle()
      await clock.advance(500)
      const error = await failure
      expect(error.message).toContain("'vnc'")
      expect(order.slice(0, 2).toSorted()).toEqual(['terminate:browser', 'terminate:vnc'])
      expect(order.slice(2)).toEqual(['terminate:display'])
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      expect(ctx.environments.guiStatus(env.id).running).toBe(false)
      expect(kinds()).not.toContain('gui-started')
    })

    it('starts a service again when it exits at first, and keeps the screen up without the browser', async () => {
      await mount({ guiStartAttempts: 2 })
      const env = await guiEnv()
      failOn = 'browser'
      const starting = ctx.environments.ensureGui(env.id)
      for (let step = 0; step < 5; step++) {
        await settle()
        await clock.advance(1_000)
      }
      await expect(starting).resolves.toMatchObject({ running: true, services: ['display', 'vnc'] })
      expect(spawned).toEqual(['display', 'vnc', 'browser', 'browser'])
    })

    it('refuses an image without lazy services and a connection no launcher serves', async () => {
      await mount()
      const plain = await provision(createFakeProvider({
        kind: 'docker',
        connect: () => Promise.resolve({
          kind: 'host',
          isolation: 'same-world',
          providers: { fs: undefined, subprocess: undefined, sandbox: undefined },
          close: () => Promise.resolve(),
        }),
      }))
      await expectEnvError(ctx.environments.ensureGui(plain.id), 'ENVIRONMENT_GUI_UNAVAILABLE')
      ctx.environments.registerLazyServiceSource({ lazyServicesOf: () => SERVICES })
      const stray = ctx.environments.registerProcessLauncher(() => undefined)
      await expectEnvError(ctx.environments.ensureGui(plain.id), 'ENVIRONMENT_GUI_UNAVAILABLE')
      expect(ctx.environments.activeLeaseCount(plain.id)).toBe(0)
      stray()
    })

    it('still releases the lease when a service exit cannot be confirmed', async () => {
      await mount()
      const env = await guiEnv()
      unwaitable = 'vnc'
      await startGui(env.id)
      await ctx.environments.stopGui(env.id)
      expect(order).toEqual(['terminate:browser', 'terminate:vnc', 'terminate:display'])
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
    })

    it('keeps the screen when a service the picture does not need exits', async () => {
      await mount()
      const env = await guiEnv()
      await startGui(env.id)
      processes.find(process => process.name === 'browser')?.exit(139)
      await settle()
      expect(order).toEqual([])
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(1)
    })

    it('stops every service when one the screen needs exits', async () => {
      await mount()
      const env = await guiEnv()
      await startGui(env.id)
      processes.find(process => process.name === 'vnc')?.exit(139)
      await settle()
      expect(order).toEqual(['terminate:browser', 'terminate:vnc', 'terminate:display'])
      expect(events.at(-1)).toMatchObject({ kind: 'gui-stopped', reason: 'service-exited' })
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
    })

    it('stops the services before a forced suspend and before destroy', async () => {
      await mount()
      const env = await guiEnv()
      await startGui(env.id)
      await ctx.environments.suspend(env.id, { force: true })
      expect(events.filter(event => event.kind === 'gui-stopped')).toEqual([expect.objectContaining({ reason: 'environment-stopped' })])
      expect(ctx.environments.get(env.id)?.state).toBe('suspended')

      await startGui(env.id)
      await ctx.environments.destroy(env.id, ACTOR, { keepVolumes: true })
      expect(events.filter(event => event.kind === 'gui-stopped')).toHaveLength(2)
    })

    it('ends a start that is cancelled by stop and lets a caller stop waiting', async () => {
      await mount()
      const env = await guiEnv()
      const abort = new AbortController()
      const waiting = ctx.environments.ensureGui(env.id, abort.signal)
      const cancelled = expect(waiting).rejects.toThrow()
      await settle()
      abort.abort()
      await cancelled
      await expect(ctx.environments.ensureGui(env.id, abort.signal)).rejects.toThrow()
      await ctx.environments.stopGui(env.id)
      await settle()
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      expect(processes.every(process => process.terminated)).toBe(true)
    })

    it('does not report a start that a stop aborted after the last service settled', async () => {
      await mount()
      const env = await guiEnv()
      const starting = ctx.environments.ensureGui(env.id)
      const failed = expect(starting).rejects.toThrow()
      for (const service of SERVICES.slice(0, -1)) {
        await settle()
        await clock.advance(service.settleMs)
      }
      await settle()
      const last = clock.advance(SERVICES.at(-1)?.settleMs ?? 0)
      const stopping = ctx.environments.stopGui(env.id)
      await last
      await failed
      await stopping
      await settle()
      expect(kinds()).not.toContain('gui-started')
      expect(ctx.environments.guiStatus(env.id).running).toBe(false)
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
      expect(processes.every(process => process.terminated)).toBe(true)
    })

    it('stops running services on service disposal', async () => {
      await mount()
      const service = ctx.environments
      const env = await guiEnv()
      await startGui(env.id)
      await ctx.fiber.dispose()
      expect(processes.every(process => process.terminated)).toBe(true)
      await expectEnvError(service.ensureGui(env.id), 'ENVIRONMENT_CLOSED')
    })

    it('waits for a stop in flight before starting again', async () => {
      await mount()
      const env = await guiEnv()
      await startGui(env.id)
      const stopping = ctx.environments.stopGui(env.id)
      const again = ctx.environments.ensureGui(env.id)
      await stopping
      for (const service of SERVICES) {
        await settle()
        await clock.advance(service.settleMs)
      }
      await expect(again).resolves.toMatchObject({ running: true })
      expect(spawned).toHaveLength(6)
    })
  })

  describe('quota admission', () => {
    it('admits four env-gui and six env-core environments inside maxTotalMemoryMiB and refuses the next', async () => {
      await mount({ defaultMemoryMiB: 768 })
      const docker = createFakeProvider({ kind: 'docker' })
      const guiSpec = { image: ImageRef(DIGEST_GUI), resources: { cpus: 2, memoryMiB: 1536, gpus: 0 } }
      // Equal requests of one resident at the same moment share one environment, so these follow each other.
      const gui: EnvironmentRecord[] = []
      for (let n = 0; n < 4; n += 1) gui.push(await provision(docker, guiSpec))
      const core: EnvironmentRecord[] = []
      for (let n = 0; n < 6; n += 1) core.push(await provision(docker))
      const extraGui = await provision(docker, { image: ImageRef(DIGEST_GUI), resources: { cpus: 2, memoryMiB: 1536, gpus: 0 } })
      const leases = []
      for (const env of [...gui, ...core]) leases.push(await ctx.environments.lease(env.id, WORK))

      expect(ctx.environments.capacityStatus()).toEqual({ running: 10, maxRunning: 10, reservedMemoryMiB: 10752, maxTotalMemoryMiB: 12288 })
      const refusal = await expectEnvError(
        ctx.environments.lease(extraGui.id, { ...WORK, admission: 'refuse' }),
        'ENVIRONMENT_CAPACITY',
      )
      expect(refusal.capacity).toEqual({ limit: 'running-count', max: 10, inUse: 10, requested: 1 })
      for (const lease of leases) await lease.release()
    })

    it('refuses on memory, on queue priority, and when one environment can never fit', async () => {
      await mount({ maxTotalMemoryMiB: 2048, maxRunningEnvironments: 4, leaseWaitSeconds: 60 })
      const docker = createFakeProvider({ kind: 'docker' })
      const big = await provision(docker, { resources: { cpus: 1, memoryMiB: 1536, gpus: 0 } })
      const medium = await provision(docker, { resources: { cpus: 1, memoryMiB: 1024, gpus: 0 } })
      const small = await provision(docker, { resources: { cpus: 1, memoryMiB: 256, gpus: 0 } })
      const huge = await provision(docker, { resources: { cpus: 1, memoryMiB: 4096, gpus: 0 } })
      const held = await ctx.environments.lease(big.id, WORK)

      const memory = await expectEnvError(ctx.environments.lease(medium.id, { ...WORK, admission: 'refuse' }), 'ENVIRONMENT_CAPACITY')
      expect(memory.capacity).toEqual({ limit: 'total-memory', max: 2048, inUse: 1536, requested: 1024 })
      const queued = expectEnvError(ctx.environments.lease(medium.id, WORK), 'ENVIRONMENT_CAPACITY')
      await settle()
      const behind = await expectEnvError(ctx.environments.lease(small.id, { ...WORK, admission: 'refuse' }), 'ENVIRONMENT_CAPACITY')
      expect(behind.capacity).toEqual({ limit: 'wait-queue', max: 1, inUse: 1, requested: 1 })
      const never = await expectEnvError(ctx.environments.lease(huge.id, WORK), 'ENVIRONMENT_CAPACITY')
      expect(never.capacity).toMatchObject({ limit: 'single-environment', max: 2048, requested: 4096 })
      await clock.advance(60_000)
      expect((await queued).capacity).toEqual({ limit: 'wait-timeout', max: 60_000, inUse: 0, requested: 1024 })
      await held.release()
    })
  })

  describe('metering into ctx.budget', () => {
    let budget: BudgetServiceImpl
    let counters: { cpu: number; gpu: number; disk: number | undefined }
    const stats = (): Promise<EnvironmentStats> => Promise.resolve({
      memoryMiB: 100, cpuSeconds: counters.cpu, gpuSeconds: counters.gpu, diskMiB: counters.disk, running: true,
    })

    async function mountBudget(): Promise<string[]> {
      const errors: string[] = []
      const accounts = await ctx.storageDomain.open(budgetAccountDomainSpec)
      const entries = await ctx.storageDomain.open(budgetEntryDomainSpec)
      budget = new BudgetServiceImpl(ctx, accounts, entries, { boundResidentId: () => undefined }, {
        clock,
        breakerWindowMinutes: 15,
        totalsOf: () => undefined,
        log: { error: (message) => { errors.push(message) } },
      })
      ctx.provide('budget', budget)
      return errors
    }

    beforeEach(() => {
      counters = { cpu: 100, gpu: 0, disk: 512 }
    })

    it('records CPU seconds, GPU seconds, and disk under the owner account, and a last sample at suspend', async () => {
      await mountBudget()
      await mount({ metering: { enabled: true, intervalSeconds: 60 } })
      await budget.createAccount({ id: BudgetAccountId('acct'), owner: { kind: 'resident', ref: 'res-1' }, daily: 1_000, monthly: 5_000, breakerRate: 100 })
      const docker = createFakeProvider({ kind: 'docker', stats })
      const env = await provision(docker)
      const lease = await ctx.environments.lease(env.id, WORK)
      await settle()
      expect(budget.entries(BudgetAccountId('acct'))).toEqual([])

      counters = { cpu: 160, gpu: 4, disk: 600 }
      await clock.advance(60_000)
      await settle()
      counters = { cpu: 170, gpu: 4.5, disk: undefined }
      await clock.advance(1_000)
      await lease.release()
      await ctx.environments.suspend(env.id)
      await settle()

      expect(budget.entries(BudgetAccountId('acct')).map(entry => entry.environment)).toEqual([
        { environmentId: env.id, cpuSeconds: 60, gpuSeconds: 4, diskMiB: 600 },
        { environmentId: env.id, cpuSeconds: 10, gpuSeconds: 0.5 },
      ])
      expect(clock.pendingTimers).toBe(1)
      await ctx.environments.destroy(env.id, ACTOR, { keepVolumes: true })
    })

    it('skips session and human owners without logging, and logs a missing account', async () => {
      const errors = await mountBudget()
      await mount({ metering: { enabled: true, intervalSeconds: 30 } })
      const docker = createFakeProvider({ kind: 'docker', stats })
      const owned = await provision(docker, {}, { kind: 'session', id: 'sess-1' })
      const orphan = await provision(docker, {}, { kind: 'project', id: 'no-account' })
      const second = await provision(docker, {}, { kind: 'project', id: 'no-account' })
      const leases = [
        await ctx.environments.lease(owned.id, WORK),
        await ctx.environments.lease(orphan.id, WORK),
        await ctx.environments.lease(second.id, WORK),
      ]
      await settle()
      counters = { cpu: 20, gpu: 0, disk: 1 }
      await clock.advance(30_000)
      await settle()

      expect(errors).toEqual(Array(2).fill(expect.stringContaining("no project account for 'no-account'")))
      for (const lease of leases) await lease.release()
      expect(usageOwnerOf({ kind: 'human', id: 'h' })).toBeUndefined()
      expect(usageOwnerOf({ kind: 'session', id: 's' })).toBeUndefined()
      expect(usageOwnerOf({ kind: 'project', id: 'p' })).toEqual({ kind: 'project', ref: 'p' })
    })

    it('keeps sampling running environments after a restart and survives provider stats failures', async () => {
      await mountBudget()
      await mount({ metering: { enabled: true, intervalSeconds: 30 } })
      const docker = createFakeProvider({ kind: 'docker', stats: () => Promise.reject(new Error('stats unavailable')) })
      const env = await provision(docker)
      const lease = await ctx.environments.lease(env.id, WORK)
      await clock.advance(30_000)
      await settle()
      await lease.release()
      await ctx.environments.destroy(env.id, ACTOR, { keepVolumes: false })
      expect(ctx.environments.get(env.id)?.state).toBe('destroyed')
    })

    it('fails at load when metering is enabled without ctx.budget and rejects unknown settings', async () => {
      await expect(mount({ metering: { enabled: true, intervalSeconds: 60 } })).rejects.toThrow('metering.enabled')
      expect(() => Config({ snapshotBeforeActions: ['unknown-class' as 'environment-widen'] })).toThrow()
      await expect(mount({ snapshotBeforeActions: ['egress-widen', 'egress-widen'] })).rejects.toThrow('duplicate class')
      await expect(mount({ metering: { enabled: false, intervalSeconds: 60, extra: 1 } as { enabled: boolean; intervalSeconds: number } })).rejects.toThrow('metering.extra')
    })

    it('does not meter without the setting', async () => {
      await mountBudget()
      await mount()
      const docker = createFakeProvider({ kind: 'docker', stats })
      const env = await provision(docker)
      await (await ctx.environments.lease(env.id, WORK)).release()
      await clock.advance(60_000)
      expect(budget.entries(BudgetAccountId('none'))).toEqual([])
      expect(new EnvironmentError('x', 'ENVIRONMENT_CLOSED').capacity).toBeUndefined()
    })
  })

  describe('edge paths', () => {
    it('stops serving a lazy service source once its disposer runs', async () => {
      await mount()
      const dispose = ctx.environments.registerLazyServiceSource({ lazyServicesOf: () => [{ name: 'x', argv: ['x'], settleMs: 1 }] })
      dispose()
      const env = await provision(createFakeProvider({ kind: 'docker' }))
      await expectEnvError(ctx.environments.ensureGui(env.id), 'ENVIRONMENT_GUI_UNAVAILABLE')
    })

    it('detaches the abort listener of a queued lease once it is admitted', async () => {
      await mount({ maxRunningEnvironments: 1 })
      const docker = createFakeProvider({ kind: 'docker' })
      const first = await provision(docker)
      const second = await provision(docker)
      const held = await ctx.environments.lease(first.id, WORK)
      const abort = new AbortController()
      const queued = ctx.environments.lease(second.id, WORK, abort.signal)
      await settle()
      await held.release()
      await ctx.environments.suspend(first.id)
      const lease = await queued
      expect(lease.active).toBe(true)
      await lease.release()
    })

    it('releases a lease that commits after its caller aborted', async () => {
      const abort = new AbortController()
      const docker = createFakeProvider({ kind: 'docker' })
      // The first clock read after the connection arrives is the lease commit; abort there.
      const abortingClock: FakeClock = {
        ...clock,
        now: () => {
          if (docker.calls.connect.length > 0 && !abort.signal.aborted) abort.abort(new Error('caller left'))
          return clock.now()
        },
      }
      await ctx.plugin(createEnvironmentPlugin({ clock: abortingClock }), Config({ defaultImage: DIGEST_CORE }))
      const env = await provision(docker)
      await expect(ctx.environments.lease(env.id, WORK, abort.signal)).rejects.toThrow('caller left')
      await expect.poll(() => docker.calls.closedConnections).toBe(1)
      expect(ctx.environments.activeLeaseCount(env.id)).toBe(0)
    })

    it('closes open Host connections when the Host instance stops', async () => {
      const host = new HostEnvironmentProvider({ readProviders: () => ({ fs: undefined, subprocess: undefined, sandbox: undefined }) })
      const spec = await (async () => {
        await mount()
        return ctx.environments.resolve({ profile: 'session' })
      })()
      const created = await host.create(spec, (await provision(createFakeProvider({ kind: 'docker' }))).id)
      await host.start(created.instanceId)
      const connection = await host.connect(created.instanceId)
      await host.stop(created.instanceId)
      await connection.close()
      await host.remove(created.instanceId, true)
    })

    it('persists snapshot ids through the durable schema', () => {
      const parsed = environmentSnapshotRecordSchema.parse({
        id: 'snap_1', environmentId: 'env_1', label: 'x', providerSnapshotRef: 'ref', createdAt: 1, createdBy: ACTOR,
      })
      expect(parsed.id).toBe('snap_1')
    })

    it('fails the start when a service process rejects before it settles', async () => {
      await mount()
      const lost: EnvironmentProcessLauncher = {
        spawn: () => ({
          done: Promise.reject(new Error('lost')),
          terminate: () => undefined,
          waitForExit: () => Promise.resolve(true),
        }),
      }
      ctx.environments.registerLazyServiceSource({ lazyServicesOf: () => [{ name: 'x', argv: ['x'], settleMs: 1000 }] })
      ctx.environments.registerProcessLauncher(() => lost)
      const env = await provision(createFakeProvider({ kind: 'docker' }))
      await expectEnvError(ctx.environments.ensureGui(env.id), 'ENVIRONMENT_GUI_FAILED')
    })
  })
})
