/**
 * Cross-provider G-S2-S2-9 evidence: EnvironmentTakeover, browser-use-env, and computer-use-env share
 * ctx.environments's exclusive input lease so in-flight browser and desktop operations drain completely
 * before human takeover input is granted, concurrent dispatches fail closed with ENVIRONMENT_INPUT_LEASED
 * during takeover, and dispatches resume cleanly once takeover ends.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { brandString } from '@moonweaveai/cantilune-brand'
import { createFakeClock, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import ComputerUseRegistry from '@moonweaveai/cantilune-computer-use'
import { Config as BrowserConfig, createBrowserEnvironmentPlugin } from '@moonweaveai/cantilune-experimental-browser-use-env'
import { Config as ComputerConfig, createComputerEnvironmentPlugin } from '@moonweaveai/cantilune-experimental-computer-use-env'
import type { EnvironmentBinding, EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/cantilune-tools'
import { systemClock } from '@moonweaveai/cantilune-util-time'
import { createRig as createBrowserRig, type Rig as BrowserRig } from '../../browser-use-env/tests/support/harness.ts'
import { fakeWorld as fakeBrowserWorld } from '../../browser-use-env/tests/support/fake-world.ts'
import { fakeWorld as fakeDesktopWorld } from '../../computer-use-env/tests/support/fake-world.ts'
import { Config } from '../src/config.ts'
import { EnvironmentTakeover } from '../src/takeover.ts'
import type { ViewId } from '../src/types.ts'
import { agentOf, eid, environmentsOf, fakeOf, type FakeAgent } from './support/helpers.ts'

describe('cross-provider takeover exclusive input lease', () => {
  let browserRig: BrowserRig
  let ctx: Context
  let clock: FakeClock
  let takeover: EnvironmentTakeover
  let cuaTool: ToolDefinition | undefined
  let alice: FakeAgent
  let bob: FakeAgent
  let envId: EnvironmentId
  let desktopGate: PromiseWithResolvers<undefined> | undefined
  let desktopEntered: PromiseWithResolvers<undefined> | undefined

  function runCua(agent: Agent, args: unknown): Promise<unknown> {
    if (cuaTool === undefined) throw new Error('cua tool not mounted')
    return Promise.resolve(cuaTool.execute(args, fakeOf<ToolRunContext>({ agent, signal: new AbortController().signal })))
  }

  beforeEach(async () => {
    browserRig = await createBrowserRig()
    clock = createFakeClock(new Date('2026-12-05T12:00:00Z'))
    ctx = new Context()
    envId = eid('env-shared')
    alice = agentOf('s-alice')
    bob = agentOf('s-bob')
    desktopGate = undefined
    desktopEntered = undefined

    const liveAgents = new Map<SessionId, Agent>([
      [alice.agent.id, alice.agent],
      [bob.agent.id, bob.agent],
    ])
    const envServices = environmentsOf(clock, {
      ensureGui: () => Promise.reject(Object.assign(new Error('no on-demand services'), { code: 'ENVIRONMENT_GUI_UNAVAILABLE' })),
      guiStatus: () => ({ running: false, services: [] }),
      touchGui: () => false,
    })

    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => liveAgents.get(id) }))
    ctx.provide('environments', envServices.service)
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: (agent: Agent) => {
        if (!liveAgents.has(agent.id)) return undefined
        return fakeOf<EnvironmentBinding>({
          data: {
            environmentId: envId,
            provider: 'docker',
            os: 'linux',
            isolation: 'container',
            display: 'available',
            workspacePath: browserRig.dir,
            owner: { kind: 'resident', id: 'res-shared' },
          },
        })
      },
    }))
    ctx.provide('tools', fakeOf<Context['tools']>({
      register: (definition: ToolDefinition) => { cuaTool = definition; return () => { cuaTool = undefined } },
      attestEffect: () => () => {},
    }))
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getContextOrder: () => 100,
      context: () => () => {},
      getSectionOrder: () => 1,
      section: () => () => {},
    }))
    ctx.provide('sessionProjections', fakeOf<Context['sessionProjections']>({
      register: () => () => {},
      stateOf: () => undefined,
    }))

    takeover = new EnvironmentTakeover(ctx, Config({ inputDrainTimeoutMs: 500 }), clock)
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(createBrowserEnvironmentPlugin({
      clock: systemClock,
      worlds: () => Promise.resolve(fakeBrowserWorld(browserRig.dir, 'fake-chromium').world),
    }), BrowserConfig({
      chromiumCommand: 'fake-chromium',
      cdpPort: browserRig.config.cdpPort,
      pollIntervalMs: 5,
      startTimeoutMs: 2000,
      stopGraceMs: 500,
      policyDir: browserRig.config.policyDir,
      profileDir: browserRig.config.profileDir,
    }))
    await ctx.plugin(createComputerEnvironmentPlugin({
      clock: systemClock,
      worlds: () => {
        const world = fakeDesktopWorld(browserRig.dir)
        world.respond = (argv) => {
          if (argv[0] === '/usr/bin/python3' && argv[3] === 'apps') {
            if (desktopGate !== undefined) {
              desktopEntered?.resolve(undefined)
              return desktopGate.promise.then(() => ({ stdout: JSON.stringify({ apps: [{ pid: 4, name: 'Files' }] }) }))
            }
            return { stdout: JSON.stringify({ apps: [{ pid: 4, name: 'Files' }] }) }
          }
          return {}
        }
        return Promise.resolve(world.world)
      },
    }), ComputerConfig({ pollIntervalMs: 5, startTimeoutMs: 2000, stopGraceMs: 500 }))
  })

  afterEach(async () => {
    desktopGate?.resolve(undefined)
    await ctx.fiber.dispose()
    await browserRig.dispose()
  })

  it('drains in-flight browser and desktop ops before granting human input, rejects concurrent dispatches during takeover, and resumes after return', async () => {
    // Prime desktop stack so listApps hits our controllable gate deterministically.
    await runCua(alice.agent, { method: 'listApps', params: {} })

    const browserGate = Promise.withResolvers<undefined>()
    const browserEntered = Promise.withResolvers<undefined>()
    try {
      const inFlightBrowser = ctx.browserEnvironment.run(alice.agent, new AbortController().signal, async () => {
        browserEntered.resolve(undefined)
        await browserGate.promise
        return 'browser-finished'
      })

      desktopGate = Promise.withResolvers<undefined>()
      desktopEntered = Promise.withResolvers<undefined>()
      const inFlightDesktop = runCua(alice.agent, { method: 'listApps', params: {} })

      await Promise.all([browserEntered.promise, desktopEntered.promise])
      expect(ctx.environments.activeInputCount(envId)).toBe(2)

      const viewer = brandString<ViewId>('viewer-1')
      const inputReady = Promise.withResolvers<undefined>()
      ctx.on('environment/takeover-input-ready', (sessionId) => {
        if (sessionId === alice.agent.id) inputReady.resolve(undefined)
      })

      // Human starts takeover while BOTH browser and desktop operations are in flight.
      const record = takeover.start(alice.agent, 'browser', viewer)
      expect(ctx.environments.isInputBlocked(envId)).toBe(true)

      // (a) Human input is withheld until BOTH in-flight operations drain.
      const applied = vi.fn(() => Promise.resolve())
      expect(takeover.inputAuthority(alice.agent.id, viewer)).toBeUndefined()
      expect(await takeover.applyInput(alice.agent.id, viewer, applied)).toBe(false)
      expect(applied).not.toHaveBeenCalled()

      // (b) Concurrent browser and desktop dispatches during drain fail closed immediately at dispatch.
      await expect(
        ctx.browserEnvironment.run(alice.agent, new AbortController().signal, () => Promise.resolve('nope')),
      ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_LEASED', environmentId: envId })
      await expect(
        runCua(alice.agent, { method: 'getCapabilities', params: {} }),
      ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_LEASED', environmentId: envId })
      // Another Session bound to the SAME environment cannot start a competing takeover.
      expect(() => takeover.start(bob.agent, 'desktop')).toThrow(expect.objectContaining({ code: 'VIEW_TAKEOVER_ACTIVE' }))

      // Finish the browser op first: desktop op is still in flight, so human input is still withheld!
      browserGate.resolve(undefined)
      expect(await inFlightBrowser).toBe('browser-finished')
      await Promise.resolve()
      expect(takeover.inputAuthority(alice.agent.id, viewer)).toBeUndefined()

      // Finish the desktop op: now all in-flight operations have drained -> human input is granted!
      desktopGate.resolve(undefined)
      desktopGate = undefined
      await inFlightDesktop
      await inputReady.promise
      expect(takeover.inputAuthority(alice.agent.id, viewer)).toBe(record.id)
      expect(await takeover.applyInput(alice.agent.id, viewer, applied)).toBe(true)
      expect(applied).toHaveBeenCalledOnce()

      // While takeover is granted, browser and desktop dispatches are still rejected immediately.
      await expect(
        ctx.browserEnvironment.run(alice.agent, new AbortController().signal, () => Promise.resolve('nope')),
      ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_LEASED' })
      await expect(
        runCua(alice.agent, { method: 'getCapabilities', params: {} }),
      ).rejects.toMatchObject({ code: 'ENVIRONMENT_INPUT_LEASED' })

      // (c) Ending takeover releases exclusive input and lets both browser and desktop dispatches succeed again.
      await takeover.returnControl(alice.agent.id, 'human')
      expect(ctx.environments.isInputBlocked(envId)).toBe(false)
      expect(
        await ctx.browserEnvironment.run(alice.agent, new AbortController().signal, () => Promise.resolve('browser-resumed')),
      ).toBe('browser-resumed')
      await expect(runCua(alice.agent, { method: 'getCapabilities', params: {} })).resolves.toMatchObject({ platform: 'linux' })
    } finally {
      browserGate.resolve(undefined)
    }
  })

  it('never grants human input and returns control cleanly when an in-flight operation exceeds the drain timeout', async () => {
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const stuck = ctx.environments.acquireInputLease(envId, { provider: 'browser', holderId: alice.agent.id })
    const viewer = brandString<ViewId>('viewer-timeout')

    takeover.start(alice.agent, 'desktop', viewer)
    expect(takeover.inputAuthority(alice.agent.id, viewer)).toBeUndefined()

    await clock.advance(500)
    await vi.waitFor(() => { expect(takeover.current(alice.agent.id)).toBeUndefined() })
    expect(takeover.inputAuthority(alice.agent.id, viewer)).toBeUndefined()
    expect(ctx.environments.isInputBlocked(envId)).toBe(false)
    expect(warn).toHaveBeenCalledWith('In-flight environment operations did not drain before the takeover timeout.')
    stuck.release()
  })

  it('cancels a pending drain cleanly when returnControl is called before drain completes', async () => {
    const inFlight = ctx.environments.acquireInputLease(envId, { provider: 'computer', holderId: alice.agent.id })
    const viewer = brandString<ViewId>('viewer-cancel')

    takeover.start(alice.agent, 'desktop', viewer)
    expect(takeover.inputAuthority(alice.agent.id, viewer)).toBeUndefined()

    await takeover.returnControl(alice.agent.id, 'human')
    expect(ctx.environments.isInputBlocked(envId)).toBe(false)
    inFlight.release()
    expect(ctx.environments.activeInputCount(envId)).toBe(0)
  })
})
