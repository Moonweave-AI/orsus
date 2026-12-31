/**
 * Shared supervised Chromium instance reuse between browser-use and computer-use desktop views,
 * plus Environment exclusive input lease drain and rejection for desktop (`cua`) operations.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import ComputerUseRegistry from '@moonweaveai/orsus-computer-use'
import {
  Config as BrowserConfig,
  createBrowserEnvironmentPlugin,
  residentProfileDir,
} from '@moonweaveai/orsus-experimental-browser-use-env'
import {
  InputLeaseController,
  SupervisedBrowserRegistry,
  type EnvironmentBinding,
  type EnvironmentId,
  type EnvironmentOwner,
} from '@moonweaveai/orsus-experimental-environment'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ToolDefinition, ToolRunContext } from '@moonweaveai/orsus-tools'
import { systemClock } from '@moonweaveai/orsus-util-time'
import { createRig as createBrowserRig, type Rig as BrowserRig } from '../../browser-use-env/tests/support/harness.ts'
import { fakeWorld as fakeBrowserWorld, type FakeWorld as FakeBrowserWorld } from '../../browser-use-env/tests/support/fake-world.ts'
import { Config, createComputerEnvironmentPlugin, isBrowserSelector } from '../src/index.ts'
import { fakeWorld as fakeDesktopWorld, type FakeWorld as FakeDesktopWorld } from './support/fake-world.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

const sid = (value: string): SessionId => brandString<SessionId>(value)
const env = (value: string): EnvironmentId => brandString<EnvironmentId>(value)

describe('shared supervised Chromium reuse and desktop input lease', () => {
  let browserRig: BrowserRig
  let ctx: Context
  let inputLeases: InputLeaseController
  let supervisedBrowsers: SupervisedBrowserRegistry
  let tool: ToolDefinition | undefined
  let browserWorlds: FakeBrowserWorld[]
  let desktopWorlds: FakeDesktopWorld[]
  let desktopApps: { pid: number; name: string }[]
  let desktopGate: PromiseWithResolvers<undefined> | undefined
  let desktopEntered: PromiseWithResolvers<undefined> | undefined
  let liveAgents: Map<SessionId, Agent>
  let bindings: Map<Agent, { readonly environmentId: EnvironmentId; readonly owner: EnvironmentOwner }>

  function agentOf(id: string, environmentId: EnvironmentId, owner: EnvironmentOwner): Agent {
    const agent = fakeOf<Agent>({ id: sid(id), ctx: new Context() })
    liveAgents.set(agent.id, agent)
    bindings.set(agent, { environmentId, owner })
    return agent
  }

  function runCua(agent: Agent, args: unknown): Promise<unknown> {
    if (tool === undefined) throw new Error('cua tool not mounted')
    return Promise.resolve(tool.execute(args, fakeOf<ToolRunContext>({ agent, signal: new AbortController().signal })))
  }

  beforeEach(async () => {
    browserRig = await createBrowserRig({ display: ':99' })
    ctx = new Context()
    inputLeases = new InputLeaseController(systemClock)
    supervisedBrowsers = new SupervisedBrowserRegistry()
    browserWorlds = []
    desktopWorlds = []
    desktopApps = [{ pid: 4, name: 'Files' }]
    desktopGate = undefined
    desktopEntered = undefined
    liveAgents = new Map()
    bindings = new Map()

    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => liveAgents.get(id) }))
    ctx.provide('environments', fakeOf<Context['environments']>({
      ensureGui: () => Promise.reject(Object.assign(new Error('no on-demand services'), { code: 'ENVIRONMENT_GUI_UNAVAILABLE' })),
      guiStatus: () => ({ running: false, services: [] }),
      touchGui: () => false,
      holdGui: () => () => {},
      acquireInputLease: (id: EnvironmentId, op: { provider: string; holderId?: string }) =>
        inputLeases.acquireInputLease(id, op),
      beginExclusiveInput: (
        id: EnvironmentId,
        owner: string,
        opts?: { drainTimeoutMs?: number; signal?: AbortSignal },
      ) => inputLeases.beginExclusiveInput(id, owner, opts),
      endExclusiveInput: (
        id: EnvironmentId,
        token: Parameters<InputLeaseController['endExclusiveInput']>[1],
      ) => inputLeases.endExclusiveInput(id, token),
      isInputBlocked: (id: EnvironmentId) => inputLeases.isInputBlocked(id),
      activeInputCount: (id: EnvironmentId) => inputLeases.activeInputCount(id),
      registerSupervisedBrowser: (browser: Parameters<SupervisedBrowserRegistry['register']>[0]) => supervisedBrowsers.register(browser),
      getSupervisedBrowser: (id: EnvironmentId, owner?: EnvironmentOwner) => supervisedBrowsers.get(id, owner),
      listSupervisedBrowsers: (id: EnvironmentId) => supervisedBrowsers.list(id),
    }))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: (agent: Agent) => {
        const place = bindings.get(agent)
        if (place === undefined) return undefined
        return fakeOf<EnvironmentBinding>({
          data: { environmentId: place.environmentId, isolation: 'container', workspacePath: browserRig.dir, owner: place.owner },
        })
      },
    }))
    ctx.provide('tools', fakeOf<Context['tools']>({
      register: (definition: ToolDefinition) => { tool = definition; return () => { tool = undefined } },
      attestEffect: () => () => {},
    }))
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 1,
      section: () => () => {},
    }))

    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(createBrowserEnvironmentPlugin({
      clock: systemClock,
      worlds: () => {
        const world = fakeBrowserWorld(browserRig.dir, 'fake-chromium')
        browserWorlds.push(world)
        return Promise.resolve(world.world)
      },
    }), BrowserConfig({
      chromiumCommand: 'fake-chromium',
      cdpPort: browserRig.config.cdpPort,
      display: ':99',
      pollIntervalMs: 5,
      startTimeoutMs: 5000,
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
              return desktopGate.promise.then(() => ({ stdout: JSON.stringify({ apps: desktopApps }) }))
            }
            return { stdout: JSON.stringify({ apps: desktopApps }) }
          }
          return {}
        }
        desktopWorlds.push(world)
        return Promise.resolve(world.world)
      },
    }), Config({ pollIntervalMs: 5, startTimeoutMs: 2000, stopGraceMs: 500 }))
  })

  afterEach(async () => {
    desktopGate?.resolve(undefined)
    await ctx.fiber.dispose()
    inputLeases.dispose()
    supervisedBrowsers.dispose()
    await browserRig.dispose()
  })

  it('recognizes canonical browser selectors without catching unrelated apps', () => {
    expect(isBrowserSelector('chromium')).toBe(true)
    expect(isBrowserSelector('Chromium-Browser')).toBe(true)
    expect(isBrowserSelector('google-chrome')).toBe(true)
    expect(isBrowserSelector('browser')).toBe(true)
    expect(isBrowserSelector('Files')).toBe(false)
    expect(isBrowserSelector('Writer')).toBe(false)
  })

  it('attaches desktop getApp to the already-running supervised Chromium instance instead of spawning a second browser', async () => {
    const owner = { kind: 'resident', id: 'res-shared' } as const
    const envId = env('env-shared')
    const agent = agentOf('s-shared', envId, owner)

    // 1. Browser runtime starts the ONE supervised Chromium instance for this resident.
    const endpoint = await ctx.browserEnvironment.open(agent)
    const ready = await endpoint.ready()
    expect(browserWorlds).toHaveLength(1)
    expect(browserWorlds[0]?.launches).toHaveLength(1)
    expect(ctx.environments.getSupervisedBrowser(envId, owner)?.alive).toBe(true)

    // 2. Desktop view requests Chromium (and alias 'browser') via cua getApp:
    //    must attach to the SAME supervised Chromium instance and NEVER invoke gtk-launch!
    const attached = await runCua(agent, { method: 'getApp', params: { selector: 'chromium' } }) as Record<string, unknown>
    expect(attached).toMatchObject({
      name: 'Chromium',
      supervisedBrowser: {
        profileDir: residentProfileDir(browserRig.config.profileDir, owner),
        cdpPort: browserRig.config.cdpPort,
        display: ':99',
        wsPath: '/devtools/browser/fake',
      },
    })
    expect(ready.profileDir).toBe(residentProfileDir(browserRig.config.profileDir, owner))
    expect(desktopWorlds.flatMap(world => world.commands()).filter(cmd => cmd.startsWith('gtk-launch'))).toEqual([])
    expect(browserWorlds).toHaveLength(1)
    expect(browserWorlds[0]?.launches).toHaveLength(1)

    // When AT-SPI also lists Chromium, getApp binds its real PID and still skips gtk-launch.
    desktopApps = [{ pid: 4, name: 'Files' }, { pid: 77, name: 'Chromium' }]
    const attachedWithPid = await runCua(agent, { method: 'getApp', params: { selector: 'browser' } }) as Record<string, unknown>
    expect(attachedWithPid).toMatchObject({
      pid: 77,
      name: 'Chromium',
      supervisedBrowser: { profileDir: ready.profileDir, cdpPort: browserRig.config.cdpPort },
    })
    expect(desktopWorlds.flatMap(world => world.commands()).filter(cmd => cmd.startsWith('gtk-launch'))).toEqual([])
  })

  it('starts the supervised Chromium via browserEnvironment when desktop requests Chromium first, then browser reuses it', async () => {
    const owner = { kind: 'resident', id: 'res-desktop-first' } as const
    const envId = env('env-desktop-first')
    const agent = agentOf('s-df', envId, owner)

    // Desktop asks for Chromium before browserEnvironment.open was ever called.
    const attached = await runCua(agent, { method: 'getApp', params: { selector: 'chromium' } }) as Record<string, unknown>
    expect(attached).toMatchObject({
      name: 'Chromium',
      supervisedBrowser: {
        profileDir: residentProfileDir(browserRig.config.profileDir, owner),
        cdpPort: browserRig.config.cdpPort,
      },
    })
    expect(desktopWorlds.flatMap(world => world.commands()).filter(cmd => cmd.startsWith('gtk-launch'))).toEqual([])
    expect(browserWorlds).toHaveLength(1)
    expect(browserWorlds[0]?.launches).toHaveLength(1)

    // Browser runtime attaches to the EXACT SAME supervised Chromium instance (still only 1 launch).
    const endpoint = await ctx.browserEnvironment.open(agent)
    const ready = await endpoint.ready()
    expect(ready.profileDir).toBe(residentProfileDir(browserRig.config.profileDir, owner))
    expect(browserWorlds).toHaveLength(1)
    expect(browserWorlds[0]?.launches).toHaveLength(1)
  })

  it('drains in-flight desktop operations before exclusive takeover and rejects concurrent dispatches until release', async () => {
    const owner = { kind: 'resident', id: 'res-lease' } as const
    const envId = env('env-desktop-lease')
    const agent = agentOf('s-lease', envId, owner)

    // Prime the desktop stack so the next listApps hits our gate cleanly.
    await runCua(agent, { method: 'listApps', params: {} })

    desktopGate = Promise.withResolvers<undefined>()
    desktopEntered = Promise.withResolvers<undefined>()
    const inFlight = runCua(agent, { method: 'listApps', params: {} })
    await desktopEntered.promise
    expect(ctx.environments.activeInputCount(envId)).toBe(1)

    let takeoverGranted = false
    const exclusivePending = ctx.environments.beginExclusiveInput(envId, 'human-desktop', { drainTimeoutMs: 5000 }).then((lease) => {
      takeoverGranted = true
      return lease
    })

    // While draining, concurrent desktop dispatch fails closed immediately.
    await expect(runCua(agent, { method: 'getCapabilities', params: {} })).rejects.toMatchObject({
      code: 'ENVIRONMENT_INPUT_LEASED',
      environmentId: envId,
    })
    expect(takeoverGranted).toBe(false)

    // Release in-flight desktop op -> takeover drains and grants exclusive control.
    desktopGate.resolve(undefined)
    desktopGate = undefined
    await inFlight
    const lease = await exclusivePending
    expect(takeoverGranted).toBe(true)
    expect(lease.drainedOperations).toBe(1)

    // While active, desktop dispatch stays rejected.
    await expect(runCua(agent, { method: 'getCapabilities', params: {} })).rejects.toMatchObject({
      code: 'ENVIRONMENT_INPUT_LEASED',
    })

    // End exclusive takeover -> desktop dispatches succeed again immediately.
    expect(ctx.environments.endExclusiveInput(envId, lease.token)).toBe(true)
    await expect(runCua(agent, { method: 'getCapabilities', params: {} })).resolves.toMatchObject({ platform: 'linux' })
  })

  it('exposes desktop.supervisedBrowser and falls back cleanly when browserEnvironment is absent', async () => {
    // 1. Direct EnvironmentDesktop.supervisedBrowser lookup via DesktopPool (with and without lookup wired).
    const owner = { kind: 'resident', id: 'res-direct' } as const
    const envId = env('env-direct')
    const regBrowser = {
      environmentId: envId,
      owner,
      profileDir: '/workspace/.chromium-profile/resident-direct',
      cdpPort: 9222,
      wsPath: '/devtools/browser/direct',
      alive: true,
    }
    const unregister = ctx.environments.registerSupervisedBrowser(regBrowser)
    const { DesktopPool } = await import('../src/desktop.ts')
    const { resolveConfig } = await import('../src/config.ts')
    const resolved = resolveConfig(Config({ pollIntervalMs: 5, startTimeoutMs: 2000, stopGraceMs: 500 }))
    const poolWithBrowser = new DesktopPool(
      () => Promise.resolve(fakeDesktopWorld(browserRig.dir).world),
      resolved,
      systemClock,
      () => {},
      undefined,
      { get: (id, who) => ctx.environments.getSupervisedBrowser(id, who) },
    )
    const poolWithoutBrowser = new DesktopPool(
      () => Promise.resolve(fakeDesktopWorld(browserRig.dir).world),
      resolved,
      systemClock,
      () => {},
    )
    try {
      const seen = await poolWithBrowser.use(envId, browserRig.dir, new AbortController().signal, desktop =>
        Promise.resolve(desktop.supervisedBrowser(owner)),
      )
      expect(seen).toBe(regBrowser)
      const absent = await poolWithoutBrowser.use(envId, browserRig.dir, new AbortController().signal, desktop =>
        Promise.resolve(desktop.supervisedBrowser(owner)),
      )
      expect(absent).toBeUndefined()
    } finally {
      unregister()
      await poolWithBrowser.dispose()
      await poolWithoutBrowser.dispose()
    }

    // 2. Without browserEnvironment mounted, getApp('chromium') falls back to gtk-launch cleanly.
    const bareCtx = new Context()
    const bareInputLeases = new InputLeaseController(systemClock)
    const bareBrowsers = new SupervisedBrowserRegistry()
    const bareAgent = fakeOf<Agent>({ id: sid('bare-a'), ctx: new Context() })
    let bareTool: ToolDefinition | undefined
    let launched = false
    bareCtx.provide('agents', fakeOf<Context['agents']>({ get: () => bareAgent }))
    bareCtx.provide('environments', fakeOf<Context['environments']>({
      ensureGui: () => Promise.reject(Object.assign(new Error('no gui'), { code: 'ENVIRONMENT_GUI_UNAVAILABLE' })),
      guiStatus: () => ({ running: false, services: [] }),
      touchGui: () => false,
      holdGui: () => () => {},
      acquireInputLease: (id: EnvironmentId, op: { provider: string; holderId?: string }) =>
        bareInputLeases.acquireInputLease(id, op),
      getSupervisedBrowser: (id: EnvironmentId, who?: EnvironmentOwner) => bareBrowsers.get(id, who),
    }))
    bareCtx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    bareCtx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: () => fakeOf<EnvironmentBinding>({
        data: { environmentId: env('env-bare'), isolation: 'container', workspacePath: browserRig.dir, owner },
      }),
    }))
    bareCtx.provide('tools', fakeOf<Context['tools']>({
      register: (definition: ToolDefinition) => { bareTool = definition; return () => { bareTool = undefined } },
      attestEffect: () => () => {},
    }))
    bareCtx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({ getSectionOrder: () => 1, section: () => () => {} }))
    await bareCtx.plugin(ComputerUseRegistry)
    await bareCtx.plugin(createComputerEnvironmentPlugin({
      clock: systemClock,
      worlds: () => {
        const world = fakeDesktopWorld(browserRig.dir)
        world.respond = (argv) => {
          if (argv[0] === 'gtk-launch') { launched = true; return {} }
          if (argv[0] === '/usr/bin/python3' && argv[3] === 'apps') {
            return { stdout: JSON.stringify({ apps: launched ? [{ pid: 9, name: 'Chromium' }] : [] }) }
          }
          return {}
        }
        return Promise.resolve(world.world)
      },
    }), Config({ pollIntervalMs: 5, startTimeoutMs: 2000, stopGraceMs: 500 }))
    try {
      const result = await bareTool?.execute(
        { method: 'getApp', params: { selector: 'chromium' } },
        fakeOf<ToolRunContext>({ agent: bareAgent, signal: new AbortController().signal }),
      )
      expect(launched).toBe(true)
      expect(result).toMatchObject({ pid: 9, name: 'Chromium' })
    } finally {
      await bareCtx.fiber.dispose()
      bareInputLeases.dispose()
      bareBrowsers.dispose()
    }
  })
})
