/** Host-side Control Plane RPCs: controlPlane(), setPaused(), containerAction(), and cua/activity cursor streaming. */
import { Duplex } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { sshImageRef } from '@moonweaveai/orsus-experimental-environment-ssh'
import type { RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import { Config } from '../src/config.ts'
import EnvironmentViewController from '../src/index.ts'
import type { ViewFrame, ViewInput } from '../src/types.ts'
import { agentOf, bindingsOf, eid, environmentsOf, provideRequestContext, type Place } from './support/helpers.ts'
import { Collector, FakeUplink, invocationOf } from './support/uplink.ts'

describe('EnvironmentViewController control plane & virtual cursor streaming', () => {
  let ctx: Context | undefined

  afterEach(async () => {
    if (ctx !== undefined) await ctx.fiber.dispose()
    ctx = undefined
  })

  it.each(['read', 'switch', 'snapshot'] as const)('settles a control-plane %s without waiting for another container statistics request', async (operation) => {
    const clock = createFakeClock(new Date('2026-12-09T00:00:00Z'))
    const fake = agentOf('s-responsive-control')
    const places = new Map<Agent, Place>([[fake.agent, { isolation: 'container', display: 'available' }]])
    const envCtx = new Context()
    ctx = envCtx
    envCtx.provide('environmentBindings', Object.assign(bindingsOf(places), { rebind: vi.fn(async () => 'applied' as const) }))
    provideRequestContext(envCtx)
    const waitingStats = Promise.withResolvers<{ cpuSeconds: number; memoryMiB: number }>()
    const stats = vi.fn(() => waitingStats.promise)
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [{ id: eid('other-agent-container'), provider: 'docker', isolation: 'container', state: 'running' }],
      stats,
      snapshot: async () => ({ id: 'saved', label: 'Saved', createdAt: 1 }),
    }).service)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const signal = new AbortController().signal
    let settled = false
    const result = (operation === 'read' ? controller.controlPlane(fake.agent, signal)
      : operation === 'switch' ? controller.switchTarget(fake.agent, 'host', signal)
        : controller.containerAction(fake.agent, 'snapshot', null, 'Saved', signal)).then((plane) => { settled = true; return plane })
    try {
      await vi.waitFor(() => { expect(settled).toBe(true) })
      expect(stats).not.toHaveBeenCalled()
      const target = (await result).targets.find(item => item.id === 'other-agent-container')
      expect(target).toMatchObject({ provider: 'docker', active: false, state: 'running' })
      expect(target?.cpuPercent).toBeUndefined()
      expect(target?.memoryMiB).toBeUndefined()
    } finally {
      waitingStats.resolve({ cpuSeconds: 0, memoryMiB: 0 })
      await result
    }
  })

  it('bridges cua/activity into virtual cursor frames, gates tools on standalone pause, and reports controlPlane telemetry', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const places = new Map<Agent, Place>()
    const fake = agentOf('s-cp')
    const place: Place = { isolation: 'container', display: 'available' }
    places.set(fake.agent, place)
    const uplink = new FakeUplink<ViewInput>()
    const invocation: RemoteInvocation = invocationOf(uplink)

    const envCtx = new Context()
    ctx = envCtx
    envCtx.root.accessor('invocation', { get: () => invocation })
    envCtx.provide('environmentBindings', bindingsOf(places))
    provideRequestContext(envCtx)

    const suspend = vi.fn(async () => ({}))
    const snapshot = vi.fn(async () => ({ id: 'snap-9', label: 'pre-op', createdAt: 100 }))
    const restore = vi.fn(async () => ({}))
    const envStub = environmentsOf(clock, {
      ensureGui: () => Promise.resolve({ services: ['vnc'] }),
      holdGui: () => () => {},
      list: () => [{ id: eid('env-a'), provider: 'docker', isolation: 'container', state: 'running', os: 'linux' }],
      listProviders: () => ['host', 'docker'],
      listSnapshots: () => [{ id: 'snap-1', label: 'boot', createdAt: 50 }],
      stats: async () => ({ cpuSeconds: 22, memoryMiB: 384 }),
      suspend,
      snapshot,
      restore,
    })
    envCtx.provide('environments', envStub.service)
    envCtx.provide('cuaRouter' as never, {
      telemetry: () => ({
        l0Hits: 9,
        l1Hits: 2,
        l2Fallbacks: 1,
        avgLatencyMs: 6.2,
        zeroTokenRatio: 0.75,
        compiledSkillsCount: 2,
      }),
    } as never)

    const channel = new Duplex({ read() {}, write(_c, _e, done) { done() } })
    const controller = new EnvironmentViewController(envCtx, Config({}), {
      clock,
      vnc: async () => ({ socket: channel, close: async () => {} }),
    })

    const abort = new AbortController()
    const collector = new Collector<ViewFrame>(controller.attach(fake.agent, 'desktop', abort.signal))
    await vi.waitFor(() => { expect(collector.items.some(f => f.type === 'ready')).toBe(true) })

    // Emit cua/activity and verify cursor frame forwarding.
    const rootBus = envCtx.root as Context & { emit(name: string, payload: unknown): void }
    // Typing before any pointer position is recorded places no cursor.
    rootBus.emit('cua/activity', { sessionId: fake.agent.id, agentName: 'Builder', method: 'typeText', at: 4000 })
    rootBus.emit('cua/activity', {
      sessionId: fake.agent.id,
      agentName: 'Builder',
      method: 'click',
      x: 320,
      y: 240,
      viewportWidth: 1280,
      viewportHeight: 800,
      tier: 'L1',
      at: 5000,
    })
    await vi.waitFor(() => {
      expect(collector.items).toContainEqual({
        type: 'cursor',
        cursor: {
          agentName: 'Builder',
          status: 'clicking',
          x: 320,
          y: 240,
          viewportWidth: 1280,
          viewportHeight: 800,
          clickSeq: 1,
          tier: 'L1',
          updatedAt: 5000,
        },
      })
    })

    expect(collector.items.filter(frame => frame.type === 'cursor')).toHaveLength(1)

    // Standalone pause gates tool waitForReturn and streams { type: 'pause' }.
    expect(controller.setPaused(fake.agent, true, abort.signal)).toBe(true)
    await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'pause', paused: true }) })
    let released = false
    const waiting = controller.takeover.waitForReturn(fake.agent.id, abort.signal).then(() => { released = true })
    await Promise.resolve()
    expect(released).toBe(false)
    expect(controller.setPaused(fake.agent, false, abort.signal)).toBe(false)
    await waiting
    expect(released).toBe(true)

    // Control plane snapshot includes targets, snapshots, Docker running flag, and CUA telemetry.
    const plane = await controller.controlPlane(fake.agent, abort.signal)
    expect(plane.dockerRunning).toBe(true)
    expect(plane.cuaTelemetry).toMatchObject({ l0Hits: 9, l1Hits: 2, l2Fallbacks: 1, compiledSkillsCount: 2 })
    expect(plane.snapshots).toEqual([{ id: 'snap-1', label: 'boot', createdAt: 50 }])

    // Container lifecycle actions delegate cleanly.
    await controller.containerAction(fake.agent, 'snapshot', null, 'checkpoint', abort.signal)
    expect(snapshot).toHaveBeenCalledOnce()
    await controller.containerAction(fake.agent, 'restore', 'snap-1', null, abort.signal)
    expect(restore).toHaveBeenCalledOnce()
    await controller.containerAction(fake.agent, 'stop', null, null, abort.signal)
    expect(suspend).toHaveBeenCalledOnce()

    abort.abort()
    await collector.settled()
  })

  it('lists saved SSH profiles in controlPlane(), asks for a folder when unknown, and switches device and folder together without blocking', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const places = new Map<Agent, Place>()
    const fake = agentOf('s-switch')
    places.set(fake.agent, { isolation: 'same-world', display: 'none' } satisfies Place)
    const envCtx = new Context()
    ctx = envCtx
    const rebind = vi.fn(async () => 'applied' as const)
    const bindings = Object.assign(bindingsOf(places), { rebind })
    envCtx.provide('environmentBindings', bindings)
    provideRequestContext(envCtx)
    const relocate = vi.fn(async () => undefined)
    envCtx.provide('workingDirectory' as never, {
      defaultDirectory: '/Users/local/work',
      relocate,
    } as never)
    const envStub = environmentsOf(clock, {
      list: () => [],
      listProviders: () => ['host', 'docker', 'ssh'],
      probeRuntimeAvailability: async () => ({
        isolatedAvailable: true,
        runtimeStatus: 'ready',
        providers: [],
      }),
    })
    envCtx.provide('environments', envStub.service)
    const importSshConfig = vi.fn()
    const bindSessionToSshAtPath = vi.fn(async () => ({ sessionId: fake.agent.id, profileId: 'p1', alias: 'gpu', status: 'applied' }))
    const bindSessionToSsh = vi.fn(async () => ({ sessionId: fake.agent.id, profileId: 'p1', alias: 'gpu', status: 'applied' }))
    envCtx.provide('sshProfiles' as never, {
      listProfiles: async () => [
        { id: 'p1', alias: 'gpu', host: '10.0.0.8', port: 22, username: 'ml', connectionState: 'disconnected', lastHealth: { ok: true, latencyMs: 14, remoteOs: 'linux' } },
      ],
      bindSessionToSshAtPath,
      bindSessionToSsh,
      importSshConfig,
    } as never)

    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const abort = new AbortController()
    await vi.waitFor(async () => {
      expect((await controller.controlPlane(fake.agent, abort.signal)).dockerRunning).toBe(true)
    })
    const plane = await controller.controlPlane(fake.agent, abort.signal)
    expect(plane.dockerRunning).toBe(true)
    expect(plane.targets.some(t => t.id === 'container:own')).toBe(false)
    expect(plane.targets.find(t => t.id === 'host')?.latencyMs).toBeUndefined()
    expect(plane.targets.some(t => t.id === 'ssh:gpu' && t.latencyMs === 14 && t.os === 'linux')).toBe(true)

    const withoutKnownFolder = await controller.switchTarget(fake.agent, 'ssh:gpu', abort.signal)
    expect(withoutKnownFolder.chooseFolder).toBe(true)
    expect(withoutKnownFolder.chooseFolderLocation).toEqual({
      kind: 'ssh',
      profileId: 'p1',
      hostLabel: 'gpu',
    })
    expect(relocate).not.toHaveBeenCalled()
    expect(bindSessionToSshAtPath).not.toHaveBeenCalled()

    await controller.selectTargetDirectory(fake.agent, 'ssh:gpu', '/home/ml/project', abort.signal)
    expect(relocate).toHaveBeenLastCalledWith(
      fake.agent,
      { location: { kind: 'ssh', profileId: 'p1', hostLabel: 'gpu' }, path: '/home/ml/project' },
      abort.signal,
    )
    await vi.waitFor(() => {
      expect(bindSessionToSshAtPath).toHaveBeenCalledWith(fake.agent, 'gpu', '/home/ml/project', expect.any(AbortSignal))
    })
    expect(importSshConfig).not.toHaveBeenCalled()

    bindSessionToSshAtPath.mockRejectedValueOnce(new Error('Connection refused'))
    await expect(
      controller.selectTargetDirectory(fake.agent, 'ssh:gpu', '/home/ml/project', abort.signal),
    ).resolves.toMatchObject({ dockerRunning: true })
    await vi.waitFor(() => {
      expect(bindSessionToSshAtPath).toHaveBeenCalledTimes(2)
    })

    await controller.switchTarget(fake.agent, 'container:own', abort.signal)
    await vi.waitFor(() => {
      expect(rebind).toHaveBeenCalledWith(
        fake.agent,
        { mode: 'own', request: { provider: 'docker', profile: 'isolated', desktopProfile: 'gui' } },
        expect.objectContaining({ source: 'command', workspacePath: '/workspace' }),
        'command',
      )
    })

    await controller.switchTarget(fake.agent, 'host', abort.signal)
    expect(relocate).toHaveBeenLastCalledWith(
      fake.agent,
      { location: { kind: 'host' }, path: '/Users/local/work' },
      abort.signal,
    )
    await vi.waitFor(() => {
      expect(rebind).toHaveBeenCalledWith(
        fake.agent,
        { mode: 'host' },
        expect.objectContaining({ source: 'command', workspacePath: '/Users/local/work' }),
        'command',
      )
    })
  })

  it('names a leased SSH environment by its alias and lists the host once', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const fake = agentOf('s-ssh-name')
    const envCtx = new Context()
    ctx = envCtx
    envCtx.provide('environmentBindings', bindingsOf(new Map<Agent, Place>()))
    provideRequestContext(envCtx)
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [{ id: eid('env_b825'), provider: 'ssh', isolation: 'remote', state: 'running', image: sshImageRef('devbox') }],
      listProviders: () => ['host', 'ssh'],
    }).service)
    const step = { setup: { stage: 'download', percent: 7 }, limit: { reason: 'noexec' } }
    envCtx.provide('sshProfiles' as never, { listProfiles: async () => [{ alias: 'devbox', ...step }] } as never)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const plane = await controller.controlPlane(fake.agent, new AbortController().signal)
    expect(plane.targets.filter(item => item.label === 'devbox').map(item => item.id)).toEqual(['ssh:devbox'])
    expect(plane.targets.find(item => item.label === 'devbox')).toMatchObject(step)
  })

  it('drops a removed host although its record still says running', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const fake = agentOf('s-ssh-removed')
    const envCtx = new Context()
    ctx = envCtx
    envCtx.provide('environmentBindings', bindingsOf(new Map<Agent, Place>()))
    provideRequestContext(envCtx)
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [{ id: eid('env_old'), provider: 'ssh', isolation: 'remote', state: 'running', image: sshImageRef('gone') }],
      listProviders: () => ['host', 'ssh'],
    }).service)
    envCtx.provide('sshProfiles' as never, {
      listProfiles: async () => [], isStaticHost: () => false, isRemovedHost: (alias: string) => alias === 'gone',
    } as never)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const plane = await controller.controlPlane(fake.agent, new AbortController().signal)
    expect(plane.targets.map(item => item.id)).toEqual(['host'])
  })

  it('connects a host again after a failed connection, also from a list that named its record', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const fake = agentOf('s-ssh-retry')
    const envCtx = new Context()
    ctx = envCtx
    const bindSsh = vi.fn(async () => 'applied' as const)
    envCtx.provide('environmentBindings', Object.assign(bindingsOf(new Map<Agent, Place>()), { bindSsh }))
    provideRequestContext(envCtx)
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [
        { id: eid('env_failed'), provider: 'ssh', isolation: 'remote', state: 'failed', image: sshImageRef('sys01'), workspacePath: '/srv/sys01' },
        { id: eid('env_gone'), provider: 'ssh', isolation: 'remote', state: 'destroyed', image: sshImageRef('retired') },
      ],
      listProviders: () => ['host', 'ssh'],
    }).service)
    const bindSessionToSsh = vi.fn(async () => ({}))
    envCtx.provide('sshProfiles' as never, {
      listProfiles: async () => { throw new Error('the profile store is locked') },
      listConfigHosts: async () => ['sys01', 'other'],
      bindSessionToSsh,
    } as never)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const signal = new AbortController().signal

    const { targets } = await controller.controlPlane(fake.agent, signal)
    expect(targets.filter(item => item.kind === 'ssh').map(item => [item.id, item.health]))
      .toEqual([['ssh:sys01', 'offline'], ['ssh:other', 'degraded']])

    await controller.switchTarget(fake.agent, 'ssh:sys01', signal)
    await controller.switchTarget(fake.agent, 'env_failed', signal)
    await vi.waitFor(() => {
      expect(bindSessionToSsh).toHaveBeenCalledTimes(2)
    })
    expect(bindSessionToSsh.mock.calls).toEqual([
      [fake.agent, 'sys01', expect.any(AbortSignal)],
      [fake.agent, 'sys01', expect.any(AbortSignal)],
    ])
    expect(bindSsh).not.toHaveBeenCalled()
  })

  it('passes the exact selected desktop id when two records share the same owner and image', async () => {
    const clock = createFakeClock(new Date())
    const fake = agentOf('s-exact-target')
    const envCtx = new Context()
    ctx = envCtx
    const rebind = vi.fn(async () => 'applied' as const)
    envCtx.provide('environmentBindings', Object.assign(bindingsOf(new Map<Agent, Place>()), { rebind }))
    provideRequestContext(envCtx)
    const owner = { kind: 'resident', id: 'olive' }
    const image = `orsus/env-gui@sha256:${'a'.repeat(64)}`
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [
        { id: eid('old'), provider: 'docker', isolation: 'container', state: 'stopped', owner, image },
        { id: eid('live'), provider: 'docker', isolation: 'container', state: 'running', owner, image },
      ],
    }).service)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    await controller.switchTarget(fake.agent, 'live', new AbortController().signal)
    expect(rebind).toHaveBeenCalledWith(fake.agent, { mode: 'own', request: { provider: 'docker', image } },
      expect.objectContaining({ owner, environmentId: eid('live') }), 'command')
  })

  it('rejects missing and destroyed device targets instead of reporting a successful switch', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const places = new Map<Agent, Place>()
    const fake = agentOf('s-missing-target')
    const envCtx = new Context()
    ctx = envCtx
    const rebind = vi.fn(async () => 'applied' as const)
    envCtx.provide('environmentBindings', Object.assign(bindingsOf(places), { rebind }))
    provideRequestContext(envCtx)
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [
        { id: eid('deleted'), provider: 'docker', state: 'destroyed' },
        { id: eid('this-machine'), provider: 'host', isolation: 'same-world', state: 'running' },
      ],
    }).service)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    for (const targetId of ['missing', 'deleted']) {
      await expect(controller.switchTarget(fake.agent, targetId, new AbortController().signal))
        .rejects.toMatchObject({ code: 'environmentView/invalid-input' })
    }
    expect(rebind).not.toHaveBeenCalled()
    const { targets } = await controller.controlPlane(fake.agent, new AbortController().signal)
    expect(targets.find(target => target.id === 'this-machine')).toMatchObject({ kind: 'host', label: 'Host' })
  })

  it('reports a reachable engine separately from its default image and reuses the service probe', async () => {
    const clock = createFakeClock(new Date())
    const fake = agentOf('s-runtime-cache')
    const envCtx = new Context()
    ctx = envCtx
    envCtx.provide('environmentBindings', bindingsOf(new Map<Agent, Place>()))
    provideRequestContext(envCtx)
    const probeRuntimeAvailability = vi.fn()
    const cachedRuntimeAvailability = vi.fn(async () => ({
      isolatedAvailable: true, runtimeStatus: 'image-missing', providers: [{ kind: 'docker', available: true }],
    }))
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [], listProviders: () => ['host', 'docker'], cachedRuntimeAvailability, probeRuntimeAvailability,
    }).service)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const plane = await controller.controlPlane(fake.agent, new AbortController().signal)
    expect(plane.dockerRunning).toBe(true)
    expect(cachedRuntimeAvailability).toHaveBeenCalledOnce()
    expect(probeRuntimeAvailability).not.toHaveBeenCalled()
  })

  it('refreshes the control plane once when a live desktop wakes the managed engine', async () => {
    const clock = createFakeClock(new Date())
    const fake = agentOf('s-wake')
    const envCtx = new Context()
    ctx = envCtx
    envCtx.provide('environmentBindings', bindingsOf(new Map<Agent, Place>()))
    provideRequestContext(envCtx)
    let running = false
    const report = () => ({ isolatedAvailable: running, providers: [{ kind: 'docker', available: running }] })
    const probeRuntimeAvailability = vi.fn(async () => {
      running = true
      return report()
    })
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [], listProviders: () => ['host', 'docker'], cachedRuntimeAvailability: async () => report(),
      peekRuntimeAvailability: report, probeRuntimeAvailability,
    }).service)
    envCtx.provide('containerRuntime' as never, {
      reprobe: async () => {},
      getStatus: async () => ({
        localContainer: { status: 'available', runtime: 'Managed engine' }, canProvisionLocalContainer: true,
        otherProviders: [], hasAlternativeIsolatedProvider: false, defaultSizePreset: 'medium',
      }),
    } as never)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const signal = new AbortController().signal
    expect((await controller.controlPlane(fake.agent, signal)).dockerRunning).toBe(false)
    await controller.reprobeContainerRuntime(fake.agent, signal)
    expect((await controller.controlPlane(fake.agent, signal)).dockerRunning).toBe(true)
    await controller.reprobeContainerRuntime(fake.agent, signal)
    expect(probeRuntimeAvailability).toHaveBeenCalledOnce()
  })

  it('marks dockerRunning false when runtime availability probing throws', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const fake = agentOf('s-probe-fail')
    const envCtx = new Context()
    ctx = envCtx
    envCtx.provide('environmentBindings', bindingsOf(new Map<Agent, Place>()))
    provideRequestContext(envCtx)
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [],
      listProviders: () => ['host', 'docker'],
      probeRuntimeAvailability: async () => { throw new Error('socket closed') },
    }).service)
    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const plane = await controller.controlPlane(fake.agent, new AbortController().signal)
    expect(plane.dockerRunning).toBe(false)
  })

  it('tracks cursor prevX/prevY, forwards cua/step-in frames, and compiles CUA traces via compileRoutine()', async () => {
    const clock = createFakeClock(new Date('2026-12-07T00:00:00Z'))
    const places = new Map<Agent, Place>()
    const fake = agentOf('s-flagship')
    places.set(fake.agent, { isolation: 'container', display: 'available' } satisfies Place)
    const uplink = new FakeUplink<ViewInput>()
    const invocation: RemoteInvocation = invocationOf(uplink)

    const envCtx = new Context()
    ctx = envCtx
    envCtx.root.accessor('invocation', { get: () => invocation })
    envCtx.provide('environmentBindings', bindingsOf(places))
    provideRequestContext(envCtx)
    envCtx.provide('environments', environmentsOf(clock, {
      ensureGui: () => Promise.resolve({ services: ['vnc'] }),
      holdGui: () => () => {},
    }).service)

    const channel = new Duplex({ read() {}, write(_c, _e, done) { done() } })
    const controller = new EnvironmentViewController(envCtx, Config({}), {
      clock,
      vnc: async () => ({ socket: channel, close: async () => {} }),
    })

    const abort = new AbortController()
    const collector = new Collector<ViewFrame>(controller.attach(fake.agent, 'desktop', abort.signal))
    await vi.waitFor(() => { expect(collector.items.some(f => f.type === 'ready')).toBe(true) })

    const rootBus = envCtx.root as Context & { emit(name: string, payload: unknown): void }
    rootBus.emit('cua/activity', { sessionId: fake.agent.id, method: 'hover', x: 100, y: 120, viewportWidth: 1000, viewportHeight: 800, at: 10 })
    rootBus.emit('cua/activity', {
      sessionId: fake.agent.id,
      method: 'click',
      x: 500,
      y: 420,
      viewportWidth: 1000,
      viewportHeight: 800,
      targetLabel: 'Submit',
      targetRole: 'button',
      tier: 'L1',
      at: 20,
    })
    rootBus.emit('cua/step-in', { sessionId: fake.agent.id, active: true, reason: 'Enter OTP' })

    await vi.waitFor(() => {
      const cursorFrame = collector.items.find(
        frame => frame.type === 'cursor' && frame.cursor.x === 500 && frame.cursor.y === 420,
      )
      expect(cursorFrame).toBeDefined()
      if (cursorFrame?.type === 'cursor') {
        expect(cursorFrame.cursor).toMatchObject({
          x: 500,
          y: 420,
          prevX: 100,
          prevY: 120,
          targetLabel: 'Submit',
          targetRole: 'button',
        })
      }
      expect(collector.items).toContainEqual({ type: 'step-in', active: true, reason: 'Enter OTP' })
    })

    await expect(controller.compileRoutine(fake.agent, 'my-routine', abort.signal)).rejects.toThrow('Enable CUA')
    const compileRoutine = vi.fn()
      .mockResolvedValueOnce({ skillName: 'my-routine', stepCount: 0 })
      .mockResolvedValueOnce({ skillName: 'login-flow', stepCount: 3, pendingReview: true })
    envCtx.provide('cuaSkillStore' as never, { compileRoutine } as never)
    const empty = await controller.compileRoutine(fake.agent, 'my-routine', abort.signal)
    expect(empty).toEqual({ skillName: 'my-routine', stepCount: 0 })
    const compiled = await controller.compileRoutine(fake.agent, ' Login Flow! ', abort.signal)
    expect(compiled).toEqual({ skillName: 'login-flow', stepCount: 3, pendingReview: true })
    expect(compileRoutine).toHaveBeenLastCalledWith(fake.agent, 'Login Flow!', abort.signal)

    abort.abort()
    await collector.settled()
  })

  it('answers controlPlane, switchTarget, and selectTargetDirectory from memory without waiting on hanging probes or connects, streams followState, and refuses started sessions', async () => {
    const clock = createFakeClock(new Date('2026-12-10T00:00:00Z'))
    const fake = agentOf('s-nonblocking-cp')
    let sessionBlank = true
    const envCtx = new Context()
    ctx = envCtx
    const hangingRebind = Promise.withResolvers<'applied'>()
    const rebind = vi.fn(() => hangingRebind.promise)
    envCtx.provide('environmentBindings', Object.assign(bindingsOf(new Map<Agent, Place>()), { rebind }))
    provideRequestContext(envCtx, (_session?: unknown, key?: unknown) => {
      if (key === 'sessionListMetadata') return { blank: sessionBlank }
      return undefined
    })

    const hangingProbe = Promise.withResolvers<{
      isolatedAvailable: boolean
      providers: Array<{ kind: string; available: boolean }>
    }>()
    const probeRuntimeAvailability = vi.fn(() => hangingProbe.promise)
    envCtx.provide('environments', environmentsOf(clock, {
      list: () => [],
      listProviders: () => ['host', 'docker', 'ssh'],
      probeRuntimeAvailability,
    }).service)

    const hangingBindSsh = Promise.withResolvers<unknown>()
    const bindSessionToSshAtPath = vi.fn(() => hangingBindSsh.promise)
    envCtx.provide('sshProfiles' as never, {
      listProfiles: async () => [
        { id: 'prof-lab', alias: 'lab', label: 'Lab Box', remoteWorkdir: '/home/lab/repo', connectionState: 'disconnected' },
      ],
      bindSessionToSshAtPath,
    } as never)

    const relocate = vi.fn(async () => undefined)
    envCtx.provide('workingDirectory' as never, {
      defaultDirectory: '/Users/me/projects',
      relocate,
    } as never)

    const controller = new EnvironmentViewController(envCtx, Config({}), { clock })
    const followAbort = new AbortController()
    const stateFrames = new Collector(controller.followState(fake.agent, followAbort.signal))
    await vi.waitFor(() => {
      expect(stateFrames.items).toContainEqual({ kind: 'ready' })
    })

    // Measure microtask resolution while runtime probe never settles.
    expect(probeRuntimeAvailability).toHaveBeenCalledOnce()
    let ticks = 0
    let planeSettled = false
    const ticker = (async () => {
      while (!planeSettled && ticks < 20) {
        ticks += 1
        await Promise.resolve()
      }
    })()
    const initialPlane = await controller.controlPlane(fake.agent, followAbort.signal)
    planeSettled = true
    await ticker
    expect(ticks).toBeLessThanOrEqual(6)
    expect(probeRuntimeAvailability).toHaveBeenCalledOnce()
    expect(initialPlane.dockerRunning).toBe(false)
    expect(initialPlane.targets.some(item => item.id === 'ssh:lab')).toBe(true)

    // switchTarget returns in the same macrotask turn (within microtasks) and relocates device + folder together
    // while bindSessionToSshAtPath hangs.
    let macrotaskTurnFired = false
    setImmediate(() => { macrotaskTurnFired = true })
    let switchTicks = 0
    let switchSettled = false
    const switchTicker = (async () => {
      while (!switchSettled && switchTicks < 32) {
        switchTicks += 1
        await Promise.resolve()
      }
    })()
    await controller.switchTarget(fake.agent, 'ssh:lab', followAbort.signal)
    switchSettled = true
    await switchTicker
    expect(macrotaskTurnFired).toBe(false)
    expect(switchTicks).toBeLessThanOrEqual(16)
    expect(relocate).toHaveBeenCalledWith(
      fake.agent,
      { location: { kind: 'ssh', profileId: 'prof-lab', hostLabel: 'Lab Box' }, path: '/home/lab/repo' },
      followAbort.signal,
    )
    expect(bindSessionToSshAtPath).toHaveBeenCalledWith(fake.agent, 'lab', '/home/lab/repo', expect.any(AbortSignal))

    // Resolving the background runtime probe notifies followState and flips dockerRunning on the next memory read.
    hangingProbe.resolve({
      isolatedAvailable: true,
      providers: [{ kind: 'docker', available: true }],
    })
    await vi.waitFor(() => {
      expect(stateFrames.items).toContainEqual({ kind: 'changed', scopes: ['controlPlane'] })
    })
    expect((await controller.controlPlane(fake.agent, followAbort.signal)).dockerRunning).toBe(true)

    // A started conversation keeps its device and refuses switchTarget / selectTargetDirectory.
    sessionBlank = false
    await expect(controller.switchTarget(fake.agent, 'host', followAbort.signal))
      .rejects.toMatchObject({ code: 'environmentView/in-use' })
    await expect(controller.selectTargetDirectory(fake.agent, 'ssh:lab', '/home/lab/other', followAbort.signal))
      .rejects.toMatchObject({ code: 'environmentView/in-use' })

    followAbort.abort()
    await stateFrames.settled()
  })
})
