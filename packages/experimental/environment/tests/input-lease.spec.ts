/** Environment-scoped exclusive input lease with in-flight drain and supervised browser registry tests. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/cantilune-util-time'
import {
  Config,
  createEnvironmentPlugin,
  EnvironmentError,
  EnvironmentId,
  EnvironmentInputLeaseToken,
  InputLeaseController,
  SupervisedBrowserRegistry,
  type EnvironmentSupervisedBrowser,
} from '../src/index.ts'

describe('InputLeaseController', () => {
  let clock: FakeClock
  let controller: InputLeaseController
  const envA = EnvironmentId('env-a')
  const envB = EnvironmentId('env-b')

  beforeEach(() => {
    clock = createFakeClock(new Date('2026-12-05T00:00:00Z'))
    controller = new InputLeaseController(clock, 500)
  })

  afterEach(() => {
    controller.dispose()
  })

  it('tracks shared agent operations and releases them idempotently', () => {
    const first = controller.acquireInputLease(envA, { provider: 'browser', holderId: 's1' })
    const second = controller.acquireInputLease(envA, { provider: 'computer', holderId: 's1' })
    expect(first.environmentId).toBe(envA)
    expect(first.active).toBe(true)
    expect(controller.activeInputCount(envA)).toBe(2)
    expect(controller.isInputBlocked(envA)).toBe(false)

    first.release()
    first.release()
    expect(first.active).toBe(false)
    expect(controller.activeInputCount(envA)).toBe(1)

    second.release()
    expect(controller.activeInputCount(envA)).toBe(0)
  })

  it('grants exclusive input immediately when idle, blocks concurrent dispatches, and resumes after release', async () => {
    const lease = await controller.beginExclusiveInput(envA, 'takeover-1')
    expect(lease).toMatchObject({
      environmentId: envA,
      owner: 'takeover-1',
      drainedOperations: 0,
      requestedAt: clock.now().getTime(),
      grantedAt: clock.now().getTime(),
    })
    expect(controller.isInputBlocked(envA)).toBe(true)
    expect(controller.isInputBlocked(envB)).toBe(false)

    expect(() => controller.acquireInputLease(envA, { provider: 'browser' })).toThrow(EnvironmentError)
    expect(() => controller.acquireInputLease(envA, { provider: 'computer' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_INPUT_LEASED', environmentId: envA, inputLeaseOwner: 'takeover-1' }),
    )
    await expect(controller.beginExclusiveInput(envA, 'takeover-2')).rejects.toMatchObject({
      code: 'ENVIRONMENT_INPUT_LEASED',
      environmentId: envA,
      inputLeaseOwner: 'takeover-1',
    })

    // Unrelated environment stays unblocked.
    const other = controller.acquireInputLease(envB, { provider: 'browser' })
    other.release()

    // Wrong token does not release.
    expect(controller.endExclusiveInput(envA, EnvironmentInputLeaseToken('wrong-token'))).toBe(false)
    expect(controller.isInputBlocked(envA)).toBe(true)

    expect(controller.endExclusiveInput(envA, lease.token)).toBe(true)
    expect(controller.endExclusiveInput(envA, lease.token)).toBe(false)
    expect(controller.isInputBlocked(envA)).toBe(false)

    const resumed = controller.acquireInputLease(envA, { provider: 'browser' })
    expect(resumed.active).toBe(true)
    resumed.release()
  })

  it('blocks new dispatches immediately and drains all in-flight operations before granting exclusive input', async () => {
    const browserOp = controller.acquireInputLease(envA, { provider: 'browser', holderId: 'agent-1' })
    const desktopOp = controller.acquireInputLease(envA, { provider: 'computer', holderId: 'agent-1' })

    let granted = false
    const pending = controller.beginExclusiveInput(envA, 'human-1', { drainTimeoutMs: 1000 }).then((lease) => {
      granted = true
      return lease
    })

    // Synchronously blocked before drain settles.
    expect(controller.isInputBlocked(envA)).toBe(true)
    expect(() => controller.acquireInputLease(envA, { provider: 'browser' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_INPUT_LEASED' }),
    )
    expect(() => controller.acquireInputLease(envA, { provider: 'computer' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_INPUT_LEASED' }),
    )

    await clock.advance(100)
    expect(granted).toBe(false)

    browserOp.release()
    await Promise.resolve()
    expect(granted).toBe(false)

    await clock.advance(50)
    desktopOp.release()
    const lease = await pending
    expect(granted).toBe(true)
    expect(lease.drainedOperations).toBe(2)
    expect(lease.grantedAt - lease.requestedAt).toBe(150)
    expect(clock.pendingTimers).toBe(0)

    expect(controller.endExclusiveInput(envA, lease.token)).toBe(true)
  })

  it('rejects with ENVIRONMENT_INPUT_DRAIN_TIMEOUT when an in-flight operation exceeds the drain budget', async () => {
    const stuck = controller.acquireInputLease(envA, { provider: 'browser' })
    const pending = controller.beginExclusiveInput(envA, 'human-timeout', { drainTimeoutMs: 200 })
    const rejected = expect(pending).rejects.toMatchObject({
      code: 'ENVIRONMENT_INPUT_DRAIN_TIMEOUT',
      environmentId: envA,
      inputLeaseOwner: 'human-timeout',
    })
    await clock.advance(200)
    await rejected
    expect(controller.isInputBlocked(envA)).toBe(false)
    stuck.release()
    expect(controller.activeInputCount(envA)).toBe(0)
  })

  it('supports aborting a drain via AbortSignal before and during drain', async () => {
    await expect(
      controller.beginExclusiveInput(envA, 'human-1', { signal: AbortSignal.abort(new Error('pre-aborted')) }),
    ).rejects.toThrow('pre-aborted')
    expect(controller.isInputBlocked(envA)).toBe(false)

    const op = controller.acquireInputLease(envA, { provider: 'computer' })
    const abort = new AbortController()
    const pending = controller.beginExclusiveInput(envA, 'human-2', { drainTimeoutMs: 1000, signal: abort.signal })
    const rejected = expect(pending).rejects.toThrow('cancelled-drain')
    abort.abort(new Error('cancelled-drain'))
    await rejected
    expect(controller.isInputBlocked(envA)).toBe(false)
    expect(clock.pendingTimers).toBe(0)
    op.release()
  })

  it('cancels an active drain when endExclusiveInput is called before drain settles', async () => {
    // Verify disposal rejects an active drain and blocks subsequent calls.
    const op = controller.acquireInputLease(envA, { provider: 'browser' })
    const pending = controller.beginExclusiveInput(envA, 'human-dispose', { drainTimeoutMs: 1000 })
    const rejected = expect(pending).rejects.toMatchObject({ code: 'ENVIRONMENT_CLOSED' })
    controller.dispose()
    await rejected
    op.release()
    expect(() => controller.acquireInputLease(envA, { provider: 'browser' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_CLOSED' }),
    )
    await expect(controller.beginExclusiveInput(envA, 'human-after')).rejects.toMatchObject({
      code: 'ENVIRONMENT_CLOSED',
    })
  })

  it('validates provider, owner, and drainTimeoutMs inputs', async () => {
    expect(() => controller.acquireInputLease(envA, { provider: '   ' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_INPUT_INVALID' }),
    )
    await expect(controller.beginExclusiveInput(envA, '  ')).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_INVALID' })
    await expect(controller.beginExclusiveInput(envA, 'owner', { drainTimeoutMs: 0 })).rejects.toMatchObject({
      code: 'ENVIRONMENT_INPUT_INVALID',
    })
    await expect(controller.beginExclusiveInput(envA, 'owner', { drainTimeoutMs: MAX_CLOCK_DELAY_MS + 1 })).rejects.toMatchObject({
      code: 'ENVIRONMENT_INPUT_INVALID',
    })
  })
})

describe('SupervisedBrowserRegistry and EnvironmentService wiring', () => {
  let ctx: Context
  let clock: FakeClock

  beforeEach(async () => {
    clock = createFakeClock(new Date('2026-12-05T00:00:00Z'))
    ctx = new Context()
    await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
    await ctx.plugin(createEnvironmentPlugin({ clock }), Config({ inputDrainTimeoutMs: 400 }))
  })

  afterEach(async () => {
    await ctx.fiber.dispose()
  })

  it('exposes input lease and supervised browser registration on ctx.environments', async () => {
    const envId = EnvironmentId('env-wired')
    const guard = ctx.environments.acquireInputLease(envId, { provider: 'browser', holderId: 's1' })
    expect(ctx.environments.activeInputCount(envId)).toBe(1)

    const pending = ctx.environments.beginExclusiveInput(envId, 'takeover-wired')
    expect(ctx.environments.isInputBlocked(envId)).toBe(true)
    guard.release()
    const lease = await pending
    expect(lease.drainedOperations).toBe(1)
    expect(ctx.environments.endExclusiveInput(envId, lease.token)).toBe(true)
    expect(ctx.environments.isInputBlocked(envId)).toBe(false)

    const aliceOwner = { kind: 'resident', id: 'alice' } as const
    const bobOwner = { kind: 'resident', id: 'bob' } as const
    let aliceAlive = true
    const aliceBrowser: EnvironmentSupervisedBrowser = {
      environmentId: envId,
      owner: aliceOwner,
      profileDir: '/workspace/.chromium-profile/resident-alice',
      cdpPort: 9222,
      display: ':99',
      wsPath: '/devtools/browser/alice',
      get alive(): boolean { return aliceAlive },
    }
    const bobBrowser: EnvironmentSupervisedBrowser = {
      environmentId: envId,
      owner: bobOwner,
      profileDir: '/workspace/.chromium-profile/resident-bob',
      cdpPort: 9223,
      wsPath: '/devtools/browser/bob',
      alive: true,
    }
    const unregisterAlice = ctx.environments.registerSupervisedBrowser(aliceBrowser)
    const unregisterBob = ctx.environments.registerSupervisedBrowser(bobBrowser)

    expect(ctx.environments.getSupervisedBrowser(envId, aliceOwner)).toBe(aliceBrowser)
    expect(ctx.environments.getSupervisedBrowser(envId, bobOwner)).toBe(bobBrowser)
    expect(ctx.environments.getSupervisedBrowser(envId, { kind: 'resident', id: 'carol' })).toBeUndefined()
    expect(ctx.environments.getSupervisedBrowser(envId)).toBe(aliceBrowser)
    expect(ctx.environments.listSupervisedBrowsers(envId)).toEqual([aliceBrowser, bobBrowser])

    // Marking Alice's browser dead excludes it from live lookups and lists.
    aliceAlive = false
    expect(ctx.environments.getSupervisedBrowser(envId, aliceOwner)).toBeUndefined()
    expect(ctx.environments.getSupervisedBrowser(envId)).toBe(bobBrowser)
    expect(ctx.environments.listSupervisedBrowsers(envId)).toEqual([bobBrowser])

    // Replacing an entry keeps a stale disposer from deleting the newer registration.
    const aliceReplacement: EnvironmentSupervisedBrowser = { ...aliceBrowser, alive: true }
    const unregisterReplacement = ctx.environments.registerSupervisedBrowser(aliceReplacement)
    unregisterAlice()
    unregisterAlice()
    expect(ctx.environments.getSupervisedBrowser(envId, aliceOwner)).toBe(aliceReplacement)
    unregisterReplacement()
    unregisterBob()
    expect(ctx.environments.listSupervisedBrowsers(envId)).toEqual([])
    expect(ctx.environments.getSupervisedBrowser(envId)).toBeUndefined()

    const reg = new SupervisedBrowserRegistry()
    reg.register(bobBrowser)
    reg.dispose()
    expect(reg.list(envId)).toEqual([])

    const environments = ctx.environments
    await ctx.fiber.dispose()
    await expect(environments.beginExclusiveInput(envId, 'after-dispose')).rejects.toMatchObject({
      code: 'ENVIRONMENT_CLOSED',
    })
  })
})
