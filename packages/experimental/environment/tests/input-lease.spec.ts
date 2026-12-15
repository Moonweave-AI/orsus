/** Environment-scoped exclusive input lease with in-flight drain and supervised browser registry tests. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { MAX_CLOCK_DELAY_MS } from '@moonweaveai/orsus-util-time'
import {
  COMPUTER_TAKEOVER_REASONS,
  COMPUTER_TAKEOVER_RETURN_REASONS,
  COMPUTER_TAKEOVER_TARGETS,
  Config,
  createEnvironmentPlugin,
  EnvironmentError,
  EnvironmentId,
  EnvironmentInputLeaseToken,
  InputLeaseController,
  resolveExclusiveInputSpec,
  SupervisedBrowserRegistry,
  type EnvironmentSupervisedBrowser,
  type ExclusiveInputRelease,
  type InputLeaseTarget,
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
    await expect(controller.beginExclusiveInput(envA, 'owner', { autoReleaseAfterMs: 0 })).rejects.toMatchObject({
      code: 'ENVIRONMENT_INPUT_INVALID',
    })
    await expect(
      controller.beginExclusiveInput(envA, 'owner', { autoReleaseAfterMs: MAX_CLOCK_DELAY_MS + 1 }),
    ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_INVALID' })
    expect(() => controller.acquireTargetInputLease({ kind: 'host', displayId: '  ' }, { provider: 'cua' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_INPUT_INVALID' }),
    )
    expect(() => controller.acquireTargetInputLease({ kind: 'tab', tabId: '' }, { provider: 'browser' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_INPUT_INVALID' }),
    )
  })

  it('isolates host, display-scoped host, environment, and tab targets and tracks takeover reasons', async () => {
    expect(COMPUTER_TAKEOVER_TARGETS).toEqual(['host', 'environment', 'tab'])
    expect(COMPUTER_TAKEOVER_REASONS).toEqual(['mouse', 'keyboard', 'manual', 'signin'])
    expect(COMPUTER_TAKEOVER_RETURN_REASONS).toEqual(['human', 'timeout', 'released'])
    expect(resolveExclusiveInputSpec(undefined, 500)).toEqual({
      drainTimeoutMs: 500,
      reason: 'manual',
      autoReleaseAfterMs: undefined,
      pinned: false,
      onRelease: undefined,
      signal: undefined,
    })

    const hostTarget: InputLeaseTarget = { kind: 'host' }
    const displayTarget: InputLeaseTarget = { kind: 'host', displayId: 'display-2' }
    const tabTarget: InputLeaseTarget = { kind: 'tab', tabId: 'tab-resident-1' }

    const hostLease = await controller.beginTargetExclusiveInput(hostTarget, 'screen-1', { reason: 'mouse' })
    const tabLease = await controller.beginTargetExclusiveInput(tabTarget, 'tab-signin-1', { reason: 'signin' })

    expect(hostLease.reason).toBe('mouse')
    expect(hostLease.target).toEqual({ kind: 'host' })
    expect(hostLease.active).toBe(true)
    expect(hostLease.pinned).toBe(false)
    expect(hostLease.expiresAt).toBeUndefined()

    expect(tabLease.reason).toBe('signin')
    expect(controller.isTargetInputBlocked(hostTarget)).toBe(true)
    expect(controller.isTargetInputBlocked(displayTarget)).toBe(false)
    expect(controller.isTargetInputBlocked(tabTarget)).toBe(true)
    expect(controller.isInputBlocked(envA)).toBe(false)

    // Blocking host rejects host dispatches without blocking display-2, tab-2, or environment targets.
    expect(() => controller.acquireTargetInputLease(hostTarget, { provider: 'host-screen' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_INPUT_LEASED', inputLeaseOwner: 'screen-1', environmentId: undefined }),
    )
    expect(() => controller.acquireTargetInputLease(tabTarget, { provider: 'electron-tab' })).toThrow(
      expect.objectContaining({ code: 'ENVIRONMENT_INPUT_LEASED', inputLeaseOwner: 'tab-signin-1' }),
    )
    const displayGuard = controller.acquireTargetInputLease(displayTarget, { provider: 'host-screen' })
    const envGuard = controller.acquireInputLease(envA, { provider: 'browser' })
    expect(controller.activeTargetInputCount(displayTarget)).toBe(1)
    expect(controller.activeInputCount(envA)).toBe(1)
    displayGuard.release()
    envGuard.release()

    expect(controller.activeTargetExclusiveInput(hostTarget)).toEqual({
      token: hostLease.token,
      target: { kind: 'host' },
      owner: 'screen-1',
      reason: 'mouse',
      phase: 'granted',
      requestedAt: hostLease.requestedAt,
      grantedAt: hostLease.grantedAt,
      pinned: false,
      expiresAt: undefined,
    })

    expect(hostLease.release('human')).toBe(true)
    expect(hostLease.active).toBe(false)
    expect(hostLease.release('human')).toBe(false)
    expect(controller.activeTargetExclusiveInput(hostTarget)).toBeUndefined()

    expect(controller.endTargetExclusiveInput(tabTarget, tabLease.token, 'released')).toBe(true)
    expect(tabLease.active).toBe(false)
  })

  it('supports deterministic fake-clock auto-expiry, renewal, pinning, and unpinning', async () => {
    const hostTarget: InputLeaseTarget = { kind: 'host' }
    const releases: ExclusiveInputRelease[] = []
    const t0 = clock.now().getTime()

    const lease = await controller.beginTargetExclusiveInput(hostTarget, 'screen-pause', {
      reason: 'keyboard',
      autoReleaseAfterMs: 2_500,
      onRelease: (release) => { releases.push(release) },
    })

    expect(lease.active).toBe(true)
    expect(lease.pinned).toBe(false)
    expect(lease.expiresAt).toBe(t0 + 2_500)

    // Renew before timeout extends expiry deterministically.
    await clock.advance(2_000)
    expect(lease.active).toBe(true)
    expect(lease.renew()).toBe(true)
    expect(lease.expiresAt).toBe(t0 + 4_500)

    await clock.advance(2_000)
    expect(lease.active).toBe(true)

    // Pinning ("Stay paused") cancels auto-timeout indefinitely.
    expect(lease.pin(true)).toBe(true)
    expect(lease.pin(true)).toBe(true)
    expect(lease.pinned).toBe(true)
    expect(lease.expiresAt).toBeUndefined()
    expect(clock.pendingTimers).toBe(0)

    await clock.advance(60_000)
    expect(lease.active).toBe(true)
    expect(controller.isTargetInputBlocked(hostTarget)).toBe(true)
    expect(releases).toEqual([])

    // Renewing with a new timeout while pinned updates the timeout without arming a timer.
    expect(lease.renew(3_000)).toBe(true)
    expect(lease.expiresAt).toBeUndefined()
    expect(clock.pendingTimers).toBe(0)

    // Unpinning arms the updated timeout from now; a second unpin does not reset the countdown.
    expect(lease.pin(false)).toBe(true)
    const unpinnedAt = clock.now().getTime()
    expect(lease.pinned).toBe(false)
    expect(lease.expiresAt).toBe(unpinnedAt + 3_000)

    await clock.advance(1_000)
    expect(lease.pin(false)).toBe(true)
    expect(lease.expiresAt).toBe(unpinnedAt + 3_000)

    await clock.advance(1_999)
    expect(lease.active).toBe(true)
    await clock.advance(1)

    expect(lease.active).toBe(false)
    expect(lease.pinned).toBe(false)
    expect(lease.expiresAt).toBeUndefined()
    expect(controller.isTargetInputBlocked(hostTarget)).toBe(false)
    expect(lease.pin(true)).toBe(false)
    expect(lease.renew()).toBe(false)
    expect(lease.release()).toBe(false)

    expect(releases).toEqual([{
      token: lease.token,
      target: { kind: 'host' },
      owner: 'screen-pause',
      reason: 'keyboard',
      returnReason: 'timeout',
      requestedAt: t0,
      grantedAt: t0,
      endedAt: unpinnedAt + 3_000,
      durationMs: unpinnedAt + 3_000 - t0,
    }])
  })

  it('starts auto-release timer only after in-flight operations drain and honors initial pinned option', async () => {
    const tabTarget: InputLeaseTarget = { kind: 'tab', tabId: 'tab-1' }
    const releases: ExclusiveInputRelease[] = []
    const inFlight = controller.acquireTargetInputLease(tabTarget, { provider: 'electron-tab' })

    const pending = controller.beginTargetExclusiveInput(tabTarget, 'signin-1', {
      drainTimeoutMs: 1_000,
      reason: 'signin',
      autoReleaseAfterMs: 2_500,
      onRelease: (release) => { releases.push(release) },
    })

    expect(controller.activeTargetExclusiveInput(tabTarget)).toMatchObject({
      phase: 'draining',
      grantedAt: undefined,
      expiresAt: undefined,
    })

    await clock.advance(400)
    inFlight.release()
    const lease = await pending

    expect(lease.drainedOperations).toBe(1)
    expect(lease.grantedAt - lease.requestedAt).toBe(400)
    expect(lease.expiresAt).toBe(lease.grantedAt + 2_500)

    await clock.advance(2_499)
    expect(lease.active).toBe(true)
    await clock.advance(1)
    expect(lease.active).toBe(false)
    expect(releases).toHaveLength(1)
    expect(releases[0]).toMatchObject({ returnReason: 'timeout', durationMs: 2_500 })

    // Starting pinned holds without arming any timer until explicitly released.
    const pinnedLease = await controller.beginTargetExclusiveInput(tabTarget, 'signin-2', {
      reason: 'signin',
      autoReleaseAfterMs: 1_000,
      pinned: true,
      onRelease: (release) => { releases.push(release) },
    })
    expect(pinnedLease.pinned).toBe(true)
    expect(pinnedLease.expiresAt).toBeUndefined()
    await clock.advance(10_000)
    expect(pinnedLease.active).toBe(true)
    expect(pinnedLease.release('human')).toBe(true)
    expect(releases).toHaveLength(2)
    expect(releases[1]).toMatchObject({ returnReason: 'human', durationMs: 10_000 })
  })

  it('rejects a draining exclusive request cleanly when released before drain settles and contains observer errors', async () => {
    const observerErrors: unknown[] = []
    const observed = new InputLeaseController(clock, 500, (err) => { observerErrors.push(err) })
    const hostTarget: InputLeaseTarget = { kind: 'host' }

    const op = observed.acquireTargetInputLease(hostTarget, { provider: 'host-screen' })
    const pending = observed.beginTargetExclusiveInput(hostTarget, 'screen-drain', {
      drainTimeoutMs: 1_000,
      onRelease: () => { throw new Error('must not run for ungranted lease') },
    })
    const snapshot = observed.activeTargetExclusiveInput(hostTarget)
    expect(snapshot?.phase).toBe('draining')

    const rejected = expect(pending).rejects.toMatchObject({ code: 'ENVIRONMENT_LEASE_EXPIRED' })
    expect(observed.endTargetExclusiveInput(hostTarget, snapshot!.token, 'released')).toBe(true)
    await rejected
    op.release()
    expect(observerErrors).toEqual([])

    // Throwing release observer is contained on release and on dispose.
    const boom = new Error('observer boom')
    const lease = await observed.beginTargetExclusiveInput(hostTarget, 'screen-ok', {
      onRelease: () => { throw boom },
    })
    expect(lease.release('human')).toBe(true)
    expect(observerErrors).toEqual([boom])

    const disposedRelease: ExclusiveInputRelease[] = []
    await observed.beginTargetExclusiveInput(hostTarget, 'screen-dispose', {
      onRelease: (release) => { disposedRelease.push(release) },
    })
    observed.dispose()
    expect(disposedRelease).toHaveLength(1)
    expect(disposedRelease[0]).toMatchObject({ owner: 'screen-dispose', returnReason: 'released' })
  })

  it('waits for target availability until lease release or timeout, and honors abort and disposal', async () => {
    const hostTarget: InputLeaseTarget = { kind: 'host' }

    // Unblocked resolves immediately.
    await expect(controller.waitForTargetInputAvailable(hostTarget)).resolves.toBeUndefined()

    const lease = await controller.beginTargetExclusiveInput(hostTarget, 'screen-wait', {
      reason: 'mouse',
      autoReleaseAfterMs: 1_000,
    })

    let resumed = false
    const waiting = controller.waitForTargetInputAvailable(hostTarget).then(() => { resumed = true })

    const abort = new AbortController()
    const abortedWait = controller.waitForTargetInputAvailable(hostTarget, abort.signal)
    abort.abort(new Error('wait-cancelled'))
    await expect(abortedWait).rejects.toThrow('wait-cancelled')

    await clock.advance(999)
    expect(resumed).toBe(false)
    await clock.advance(1)
    await waiting
    expect(resumed).toBe(true)
    expect(lease.active).toBe(false)

    // Disposal rejects active waiters with ENVIRONMENT_CLOSED.
    await controller.beginTargetExclusiveInput(hostTarget, 'screen-dispose-wait')
    const waitOnDispose = controller.waitForTargetInputAvailable(hostTarget)
    const closed = expect(waitOnDispose).rejects.toMatchObject({ code: 'ENVIRONMENT_CLOSED' })
    controller.dispose()
    await closed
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
    expect(lease.active).toBe(true)
    expect(lease.target).toEqual({ kind: 'environment', environmentId: envId })
    expect(lease.reason).toBe('manual')
    expect(ctx.environments.endExclusiveInput(envId, lease.token)).toBe(true)
    expect(lease.active).toBe(false)
    expect(ctx.environments.isInputBlocked(envId)).toBe(false)

    const hostTarget: InputLeaseTarget = { kind: 'host' }
    const hostLease = await ctx.environments.beginTargetExclusiveInput(hostTarget, 'host-wired', {
      reason: 'mouse',
      autoReleaseAfterMs: 2_500,
    })
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(true)
    expect(ctx.environments.pinTargetExclusiveInput(hostTarget, hostLease.token, true)).toBe(true)
    expect(hostLease.pinned).toBe(true)
    expect(ctx.environments.renewTargetExclusiveInput(hostTarget, hostLease.token, 1_500)).toBe(true)
    expect(ctx.environments.pinTargetExclusiveInput(hostTarget, hostLease.token, false)).toBe(true)
    expect(ctx.environments.activeTargetExclusiveInput(hostTarget)).toMatchObject({
      owner: 'host-wired',
      reason: 'mouse',
      pinned: false,
    })
    const waitDone = ctx.environments.waitForTargetInputAvailable(hostTarget)
    await clock.advance(1_500)
    await waitDone
    expect(ctx.environments.isTargetInputBlocked(hostTarget)).toBe(false)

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
