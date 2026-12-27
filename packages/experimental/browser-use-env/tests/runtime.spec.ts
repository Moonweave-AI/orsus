/** `ctx.browserEnvironment` over fake environments: one browser per environment, one context per Agent. */
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createAgentBrowserTabsPlugin, FakeElectronTabBridge } from '@moonweaveai/orsus-experimental-browser-use-electron-tab'
import { ToolRuntime, type ToolRunContext } from '@moonweaveai/orsus-tools'
import { brandString } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import {
  InputLeaseController,
  SupervisedBrowserRegistry,
  type EnvironmentBinding,
  type EnvironmentId,
  type EnvironmentOwner,
} from '@moonweaveai/orsus-experimental-environment'
import type { SubprocessHandle, SubprocessOutcome } from '@moonweaveai/orsus-subprocess'
import { systemClock } from '@moonweaveai/orsus-util-time'
import BrowserUseRegistry from '@moonweaveai/orsus-browser-use'
import { BrowserUseProviderName } from '@moonweaveai/orsus-browser-use/brand'
import { BrowserMcpConfig, validateBrowserMcpConfig } from '@moonweaveai/orsus-experimental-browser-use-runtime/mcp'
import * as BrowserEnvironment from '../src/index.ts'
import { Config, createBrowserEnvironmentPlugin, type BrowserEndpoint } from '../src/index.ts'
import { BrowserPool, type BrowserHandle } from '../src/browsers.ts'
import type { CdpMessage } from '@moonweaveai/orsus-experimental-browser-use-runtime'
import { CdpGateway } from '../src/gateway.ts'
import { PROFILE_POLICY } from '../src/policy.ts'
import { Relays } from '../src/relay.ts'
import { AgentBrowserSession } from '../src/session.ts'
import { CdpClient } from './support/cdp-client.ts'
import { FakeBrowser } from './support/fake-browser.ts'
import { fakeWorld, type FakeWorld } from './support/fake-world.ts'
import { createRig, type Rig } from './support/harness.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

const sid = (value: string): SessionId => brandString<SessionId>(value)
const env = (value: string): EnvironmentId => brandString<EnvironmentId>(value)

interface Place { environmentId: EnvironmentId; isolation: 'container' | 'same-world' }

describe('browser environment runtime', () => {
  let rig: Rig
  let second: FakeBrowser
  let ctx: Context
  let worlds: Map<string, FakeWorld>
  let places: Map<Agent, Place>
  const agents = new Map<string, Agent>()

  function agentOf(id: string, place: Place | null = { environmentId: env('env-a'), isolation: 'container' }): Agent {
    const agent = fakeOf<Agent>({ id: sid(id), ctx: new Context(), session: { header: { cwd: rig.dir }, append: vi.fn() } })
    agents.set(id, agent)
    if (place !== null) places.set(agent, place)
    return agent
  }

  async function mount(desktop = false): Promise<void> {
    const inputLeases = new InputLeaseController(systemClock)
    const supervisedBrowsers = new SupervisedBrowserRegistry()
    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => agents.get(id) }))
    ctx.provide('environments', fakeOf<Context['environments']>({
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
      isTargetInputBlocked: inputLeases.isTargetInputBlocked.bind(inputLeases),
      activeInputCount: (id: EnvironmentId) => inputLeases.activeInputCount(id),
      registerSupervisedBrowser: (browser: Parameters<SupervisedBrowserRegistry['register']>[0]) => supervisedBrowsers.register(browser),
      getSupervisedBrowser: (id: EnvironmentId, owner?: EnvironmentOwner) => supervisedBrowsers.get(id, owner),
      listSupervisedBrowsers: (id: EnvironmentId) => supervisedBrowsers.list(id),
    }))
    ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    ctx.provide('environmentBindings', fakeOf<Context['environmentBindings']>({
      current: (agent: Agent) => {
        const place = places.get(agent)
        return place === undefined ? undefined : fakeOf<EnvironmentBinding>({ data: { ...place, workspacePath: rig.dir } })
      },
    }))
    await ctx.plugin(createBrowserEnvironmentPlugin({
      clock: systemClock,
      worlds: ({ environmentId }) => {
        const existing = worlds.get(environmentId)
        if (existing !== undefined) return Promise.resolve(existing.world)
        const world = environmentId === 'env-b' ? fakeWorld(rig.dir, 'fake-chromium', second.port) : fakeWorld(rig.dir, 'fake-chromium')
        worlds.set(environmentId, world)
        return Promise.resolve(world.world)
      },
    }), Config({
      allowHostWorld: desktop, useAgentTabForHost: desktop, requireBearerAuth: desktop, registerTools: desktop,
      chromiumCommand: 'fake-chromium', cdpPort: rig.config.cdpPort, pollIntervalMs: 5, startTimeoutMs: 2000, stopGraceMs: 500,
      policyDir: rig.config.policyDir, profileDir: rig.config.profileDir,
    }))
  }

  const signal = (): AbortSignal => new AbortController().signal

  async function connect(endpoint: BrowserEndpoint): Promise<CdpClient> {
    const version = await (await fetch(`${endpoint.endpoint}/json/version`)).json() as { webSocketDebuggerUrl: string }
    return await CdpClient.connect(version.webSocketDebuggerUrl)
  }

  beforeEach(async () => {
    rig = await createRig()
    second = new FakeBrowser()
    await second.listen()
    ctx = new Context()
    worlds = new Map()
    places = new Map()
    agents.clear()
    await mount()
  })
  afterEach(async () => {
    await ctx.fiber.dispose()
    await second.close()
    await rig.dispose()
  })

  it('starts nothing until the first use, then serves two Agents of one environment with separate cookies', async () => {
    const alice = agentOf('alice')
    const bob = agentOf('bob')
    const [a, b] = await Promise.all([ctx.browserEnvironment.open(alice, signal()), ctx.browserEnvironment.open(bob, signal())])
    expect(a.endpoint).not.toBe(b.endpoint)
    expect(worlds.size).toBe(0)
    expect(await ctx.browserEnvironment.open(alice, signal())).toBe(a)
    const [readyA, readyB] = await Promise.all([a.ready(), b.ready()])
    expect(readyA.environmentId).toBe('env-a')
    expect(readyA.contextId).not.toBe(readyB.contextId)
    expect(worlds.get('env-a')?.launches).toHaveLength(1)
    const [clientA, clientB] = await Promise.all([connect(a), connect(b)])
    await Promise.all([
      clientA.send('Storage.setCookies', { cookies: [{ name: 'session', value: 'alice-secret', domain: '127.0.0.1' }] }),
      clientB.send('Storage.setCookies', { cookies: [{ name: 'session', value: 'bob-secret', domain: '127.0.0.1' }] }),
    ])
    expect((await clientA.send('Storage.getCookies')).cookies).toEqual([{ name: 'session', value: 'alice-secret', domain: '127.0.0.1' }])
    expect((await clientB.send('Storage.getCookies')).cookies).toEqual([{ name: 'session', value: 'bob-secret', domain: '127.0.0.1' }])
    await clientA.send('Target.createTarget', { url: 'http://127.0.0.1/' })
    expect((await clientB.send('Target.getTargets')).targetInfos).toEqual([])
    await Promise.all([clientA.close(), clientB.close()])
  })

  it('uses the authorized Desktop tab, blocks sign-in input and cancels pending commands on mode changes', async () => {
    await ctx.fiber.dispose()
    ctx = new Context()
    await mount(true)
    const host = agentOf('host-agent', { environmentId: env('host'), isolation: 'same-world' })
    const browser = ctx.browserEnvironment
    expect(browser.hostBrowserMode?.()).toBe('builtin-tab')
    expect(browser.hostBrowserModes?.()).toEqual(['external-browser'])
    await expect(browser.run(host, signal(), async () => false)).rejects.toMatchObject({ code: 'BROWSER_ENV_UNSUPPORTED' })
    expect(worlds.size).toBe(0)
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 50, section: () => () => {}, tools: () => () => {},
    }))
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(BrowserUseRegistry)
    const bridge = new FakeElectronTabBridge({
      onCommand(tab, method, params) {
        if (method === 'Input.insertText') return {}
        if (method !== 'Runtime.evaluate') return undefined
        const expression = String(params?.expression)
        if (expression.includes('document.querySelector(')) {
          return { result: { value: expression.includes('#secret') ? 'sensitive' : true } }
        }
        if (expression.includes('document.readyState')) {
          return { result: { value: JSON.stringify({ url: tab.url, title: tab.title, text: 'Shared tab' }) } }
        }
        return undefined
      },
    })
    await ctx.plugin(createAgentBrowserTabsPlugin({ bridge }), { requireBearerAuth: true })
    const tab = await ctx.agentBrowserTabs.open(host)
    expect(browser.hostBrowserModes?.()).toEqual(['builtin-tab', 'external-browser'])
    const endpoint = await browser.open(host)
    expect(endpoint.wsEndpoint).toBe(tab.wsEndpoint)
    // Sharing the person's tab is offered only where a live Agent would drive it.
    expect(browser.hostTabReady?.('host-agent')).toBe(true)
    expect(browser.hostTabReady?.('nobody')).toBe(false)
    expect(await browser.run(host, signal(), handle => handle.ready())).toEqual({ contextId: tab.partition, environmentId: 'host' })
    const execute = async (name: string, args: Record<string, string>) => {
      const tool = ctx.tools.get(name)
      if (!tool) throw new Error('Browser tool missing')
      return await tool.execute(args, fakeOf<ToolRunContext>({ callId: name, agent: host, signal: signal() }))
    }
    await execute('browser_navigate', { url: 'https://example.org/' })
    await execute('browser_click', { selector: '#go' })
    await execute('browser_type', { selector: '#entry', text: 'hello' })
    expect(bridge.commands.some(command => command.method === 'Input.insertText' && command.params?.text === 'hello')).toBe(true)
    expect(bridge.commands.every(command => command.tabId === tab.tabId && command.sessionId === undefined)).toBe(true)
    await expect(execute('browser_type', { selector: '#secret', text: 'should-never-reach-tab' })).rejects.toThrow('sensitive field')
    expect(JSON.stringify(bridge.commands)).not.toContain('should-never-reach-tab')
    expect(tab.inputLocked).toBe(true)
    await expect(execute('browser_snapshot', {})).rejects.toMatchObject({ code: 'BROWSER_ENV_POLICY' })
    expect(ctx.environments.activeInputCount(env('host'))).toBe(0)
    await tab.completeSignInHandoff()
    await expect(execute('browser_snapshot', {})).resolves.toHaveProperty('summary', expect.stringContaining('Shared tab'))
    const isolated = await browser.open(agentOf('isolated'))
    expect(isolated.wsEndpoint).toBeUndefined()
    await expect(browser.run(host, signal(), async (_handle, active) => {
      browser.setHostBrowserMode?.('external-browser')
      expect(active.aborted).toBe(true)
    })).rejects.toMatchObject({ code: 'BROWSER_ENV_REBOUND' })
    await expect(endpoint.ready()).rejects.toMatchObject({ code: 'BROWSER_ENV_REBOUND' })
    expect(browser.hostTabReady?.('host-agent')).toBe(false)
    expect((await browser.open(host)).wsEndpoint).toBeUndefined()
    browser.setHostBrowserMode?.('builtin-tab')
    expect((await browser.open(host)).wsEndpoint).toBe(tab.wsEndpoint)
    expect(worlds.size).toBe(0)
  })

  it('runs separate browsers for Agents bound to separate environments', async () => {
    const alice = agentOf('alice')
    const carol = agentOf('carol', { environmentId: env('env-b'), isolation: 'container' })
    const [a, c] = await Promise.all([ctx.browserEnvironment.open(alice, signal()), ctx.browserEnvironment.open(carol, signal())])
    expect((await c.ready()).environmentId).toBe('env-b')
    await a.ready()
    expect([...worlds.keys()].sort()).toEqual(['env-a', 'env-b'])
    expect(second.contexts.size).toBe(1)
    expect(rig.browser.contexts.size).toBe(1)
  })

  it('disposes an Agent context when it leaves and stops the browser with the last Agent', async () => {
    const alice = agentOf('alice')
    const bob = agentOf('bob')
    const a = await ctx.browserEnvironment.open(alice, signal())
    const b = await ctx.browserEnvironment.open(bob, signal())
    await Promise.all([a.ready(), b.ready()])
    expect(rig.browser.contexts.size).toBe(2)
    await alice.ctx.fiber.dispose()
    await expect.poll(() => rig.browser.contexts.size).toBe(1)
    expect(worlds.get('env-a')?.launches[0]?.terminated).toBe(false)
    await expect(fetch(`${a.endpoint}/json/version`)).rejects.toThrow()
    await bob.ctx.fiber.dispose()
    await expect.poll(() => worlds.get('env-a')?.closed).toBe(1)
    expect(worlds.get('env-a')?.launches[0]?.terminated).toBe(true)
  })

  it('rejects an Agent without an isolated environment', async () => {
    const loose = agentOf('loose', null)
    await expect(ctx.browserEnvironment.open(loose, signal())).rejects.toMatchObject({ code: 'BROWSER_ENV_NOT_BOUND' })
    const host = agentOf('host', { environmentId: env('host'), isolation: 'same-world' })
    await expect(ctx.browserEnvironment.open(host, signal())).rejects.toMatchObject({ code: 'BROWSER_ENV_UNSUPPORTED' })
    expect(worlds.size).toBe(0)
    await expect(ctx.browserEnvironment.open(fakeOf<Agent>({ id: sid('ghost'), ctx: new Context() }), signal())).rejects.toThrow('not a live browser owner')
  })

  it('follows an Agent whose binding changes to another environment', async () => {
    const alice = agentOf('alice')
    const endpoint = await ctx.browserEnvironment.open(alice, signal())
    await endpoint.ready()
    const client = await connect(endpoint)
    places.set(alice, { environmentId: env('env-b'), isolation: 'container' })
    ctx.emit('environment/changed', sid('nobody'), { reason: 'command', previous: undefined as never })
    expect(client.closed).toBe(false)
    ctx.emit('environment/changed', alice.id, { reason: 'command', previous: undefined as never })
    await expect.poll(() => client.closed).toBe(true)
    await expect.poll(() => rig.browser.contexts.size).toBe(0)
    expect((await endpoint.ready()).environmentId).toBe('env-b')
    expect(second.contexts.size).toBe(1)
    await expect.poll(() => worlds.get('env-a')?.closed).toBe(1)
  })

  it('reports a context that cannot be disposed and carries on', async () => {
    const warn = vi.spyOn(ctx.logger, 'warn')
    const alice = agentOf('alice')
    const endpoint = await ctx.browserEnvironment.open(alice, signal())
    await endpoint.ready()
    rig.browser.failMethods.add('Target.disposeBrowserContext')
    places.set(alice, { environmentId: env('env-b'), isolation: 'container' })
    ctx.emit('environment/changed', alice.id, { reason: 'command', previous: undefined as never })
    await expect.poll(() => warn.mock.calls.length).toBe(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('could not be disposed')
    expect((await endpoint.ready()).environmentId).toBe('env-b')
  })

  it('starts a new browser and context after the browser crashes', async () => {
    const alice = agentOf('alice')
    const endpoint = await ctx.browserEnvironment.open(alice, signal())
    const first = await endpoint.ready()
    worlds.get('env-a')?.launches[0]?.exit(139)
    await expect.poll(() => worlds.get('env-a')?.closed).toBe(1)
    worlds.delete('env-a')
    const next = await endpoint.ready()
    expect(next.contextId).toBeDefined()
    expect(worlds.get('env-a')?.launches).toHaveLength(1)
    expect(first.environmentId).toBe(next.environmentId)
    expect((await endpoint.ready()).contextId).toBe(next.contextId)
  })

  it('reports a failed start to the client and retries on the next use', async () => {
    const alice = agentOf('alice')
    const endpoint = await ctx.browserEnvironment.open(alice, signal())
    rig.browser.refuse = 1000
    const failing = endpoint.ready().catch((error: unknown) => error)
    await expect.poll(() => worlds.get('env-a')?.launches.length).toBe(1)
    worlds.get('env-a')?.launches[0]?.exit(1, 'crashed on start')
    await expect(failing).resolves.toMatchObject({ code: 'BROWSER_ENV_START', cause: { message: 'crashed on start' } })
    rig.browser.refuse = 0
    worlds.delete('env-a')
    expect((await endpoint.ready()).environmentId).toBe('env-a')
  })

  it('serializes operations of one Agent and lets other Agents run alongside', async () => {
    const alice = agentOf('alice')
    const bob = agentOf('bob')
    await ctx.browserEnvironment.open(alice, signal())
    await ctx.browserEnvironment.open(bob, signal())
    const order: string[] = []
    const gate = Promise.withResolvers<undefined>()
    const first = ctx.browserEnvironment.run(alice, signal(), async (endpoint) => {
      order.push('a1 start')
      await gate.promise
      order.push('a1 end')
      return endpoint.endpoint
    })
    const second = ctx.browserEnvironment.run(alice, signal(), () => { order.push('a2'); return Promise.resolve('done') })
    await ctx.browserEnvironment.run(bob, signal(), () => { order.push('b1'); return Promise.resolve() })
    await expect.poll(() => order).toEqual(['a1 start', 'b1'])
    gate.resolve(undefined)
    expect(await first).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\da-f]{64}$/u)
    expect(await second).toBe('done')
    expect(order).toEqual(['a1 start', 'b1', 'a1 end', 'a2'])
  })

  it('releases the browser reference when the context cannot be created', async () => {
    const alice = agentOf('alice')
    const endpoint = await ctx.browserEnvironment.open(alice, signal())
    rig.browser.contextless = true
    await expect(endpoint.ready()).rejects.toMatchObject({ code: 'BROWSER_ENV_CONTEXT' })
    await expect.poll(() => worlds.get('env-a')?.closed).toBe(1)
    rig.browser.contextless = false
    worlds.delete('env-a')
    expect((await endpoint.ready()).environmentId).toBe('env-a')
  })

  it('ends a pending start when the Agent leaves or its environment changes', async () => {
    const alice = agentOf('alice')
    const endpoint = await ctx.browserEnvironment.open(alice, signal())
    rig.browser.refuse = 1000
    const pending = endpoint.ready()
    const outcome = pending.catch((error: unknown) => error)
    await expect.poll(() => worlds.get('env-a')?.launches.length).toBe(1)
    ctx.emit('environment/changed', alice.id, { reason: 'command', previous: undefined as never })
    worlds.get('env-a')?.launches[0]?.exit(1, 'start failed')
    expect(await outcome).toBeInstanceOf(Error)
    const bob = agentOf('bob')
    const other = await ctx.browserEnvironment.open(bob, signal())
    rig.browser.refuse = 1000
    worlds.delete('env-a')
    const starting = other.ready().catch((error: unknown) => error)
    await expect.poll(() => worlds.get('env-a')?.launches.length).toBe(1)
    await bob.ctx.fiber.dispose()
    expect(await starting).toBeInstanceOf(Error)
    await expect.poll(() => worlds.get('env-a')?.closed).toBe(1)
  })

  it('rejects late readiness for the previous binding even when Chromium creates the context', async () => {
    const alice = agentOf('alice')
    const bob = agentOf('bob')
    const [endpoint, other] = await Promise.all([ctx.browserEnvironment.open(alice), ctx.browserEnvironment.open(bob)])
    const retained = await other.ready()
    const created = Promise.withResolvers<string>()
    const reply = Promise.withResolvers<undefined>()
    rig.browser.contextCreated = (id) => { created.resolve(id); return reply.promise }
    const oldReady = endpoint.ready().catch((error: unknown) => error)
    try {
      const staleContext = await created.promise
      expect(rig.browser.contexts).toContain(staleContext)
      places.set(alice, { environmentId: env('env-b'), isolation: 'container' })
      ctx.emit('environment/changed', alice.id, { reason: 'command', previous: undefined as never })
      const newReady = endpoint.ready()
      reply.resolve(undefined)
      await expect(oldReady).resolves.toMatchObject({ code: 'BROWSER_ENV_REBOUND' })
      await expect(newReady).resolves.toMatchObject({ environmentId: 'env-b' })
      expect(rig.browser.contexts).toEqual(new Set([retained.contextId]))
      expect(second.contexts.size).toBe(1)
    } finally {
      reply.resolve(undefined)
    }
  })

  it('disposes a context created during Agent teardown while another Agent holds the browser', async () => {
    const alice = agentOf('alice')
    const bob = agentOf('bob')
    const [endpoint, other] = await Promise.all([ctx.browserEnvironment.open(alice), ctx.browserEnvironment.open(bob)])
    const retained = await other.ready()
    const closing = vi.spyOn(AgentBrowserSession.prototype, 'close')
    const created = Promise.withResolvers<string>()
    const reply = Promise.withResolvers<undefined>()
    rig.browser.contextCreated = (id) => { created.resolve(id); return reply.promise }
    const pending = endpoint.ready().catch((error: unknown) => error)
    try {
      const lateContext = await created.promise
      expect(rig.browser.contexts).toContain(lateContext)
      const dispose = alice.ctx.fiber.dispose()
      await expect.poll(() => closing.mock.calls.length).toBe(1)
      reply.resolve(undefined)
      await expect(pending).resolves.toMatchObject({ code: 'BROWSER_ENV_CLOSED' })
      await dispose
      expect(rig.browser.contexts).toEqual(new Set([retained.contextId]))
      expect(worlds.get('env-a')?.launches[0]?.terminated).toBe(false)
    } finally {
      reply.resolve(undefined)
      closing.mockRestore()
    }
  })

  it('loads as a module plugin over the system clock and the leased world opener', async () => {
    const own = new Context()
    own.provide('agents', fakeOf<Context['agents']>({ get: () => undefined }))
    own.provide('environments', fakeOf<Context['environments']>({}))
    own.provide('remoteHelper', fakeOf<Context['remoteHelper']>({}))
    own.provide('environmentBindings', fakeOf<Context['environmentBindings']>({ current: () => undefined }))
    await own.plugin(BrowserEnvironment, Config({}))
    expect(own.browserEnvironment).toBeDefined()
    await own.fiber.dispose()
  })

  it('releases every endpoint, process, and lease when the plugin unloads', async () => {
    const alice = agentOf('alice')
    const endpoint = await ctx.browserEnvironment.open(alice, signal())
    await endpoint.ready()
    await ctx.fiber.dispose()
    expect(worlds.get('env-a')?.launches[0]?.terminated).toBe(true)
    expect(worlds.get('env-a')?.closed).toBe(1)
    await expect(fetch(`${endpoint.endpoint}/json/version`)).rejects.toThrow()
  })

  it('leaves the one-provider rule of browser use untouched and offers an endpoint providers can attach to', async () => {
    const registry = await (async () => {
      const own = new Context()
      await own.plugin(BrowserUseRegistry)
      return own
    })()
    const alice = agentOf('alice')
    const endpoint = await ctx.browserEnvironment.open(alice, signal())
    registry.browserUse.register(BrowserUseProviderName('playwright-mcp'))
    expect(() => registry.browserUse.register(BrowserUseProviderName('browser-use-env'))).toThrow('already registered')
    expect(ctx.get('browserUse')).toBeUndefined()
    const attach = BrowserMcpConfig({ mode: 'attach', endpoint: endpoint.endpoint })
    expect(() => { validateBrowserMcpConfig(attach) }).not.toThrow()
    await registry.fiber.dispose()
  })
})

it('disposes a late context when its creation relay takes the last slot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'browser-env-'))
  const config = Config({ chromiumCommand: 'fake-chromium', maxRelays: 1 })
  const world = fakeWorld(dir)
  const pool = new BrowserPool(() => Promise.resolve(world.world), config, systemClock, vi.fn())
  const created = Promise.withResolvers<undefined>()
  const reply = Promise.withResolvers<undefined>()
  const relayExited = Promise.withResolvers<SubprocessOutcome>()
  const contexts = new Set<string>()
  let other: BrowserHandle | undefined
  let session: AgentBrowserSession | undefined

  try {
    const policies = join(dir, 'policies')
    await mkdir(policies)
    await writeFile(join(policies, config.policyFileName), JSON.stringify(PROFILE_POLICY))
    const relayProcess: SubprocessHandle = {
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined, collected: {},
      done: relayExited.promise,
      terminate: vi.fn(),
      waitForExit: async () => { await relayExited.promise; return true },
    }
    const runtime = world.world.subprocess
    const spawn = runtime.spawn.bind(runtime)
    vi.spyOn(runtime, 'spawn').mockImplementation(spec => spec.argv[0] === config.relayCommand ? relayProcess : spawn(spec))
    vi.spyOn(CdpGateway, 'listen').mockResolvedValue(fakeOf<CdpGateway>({
      invalidateConnections: vi.fn(), terminateConnections: vi.fn(), close: vi.fn().mockResolvedValue(undefined),
    }))
    vi.spyOn(Relays.prototype, 'getJson').mockResolvedValue({ webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/browser/fake' })
    const connect = vi.spyOn(Relays.prototype, 'connect').mockImplementation(function (this: Relays) {
      const relay = this.open()
      const socketStub: {
        CONNECTING: typeof WebSocket.CONNECTING
        OPEN: typeof WebSocket.OPEN
        readyState: WebSocket['readyState']
        terminate(): void
        send(data: string): void
      } = {
        CONNECTING: WebSocket.CONNECTING,
        OPEN: WebSocket.OPEN,
        readyState: WebSocket.CONNECTING,
        terminate() { this.readyState = WebSocket.CLOSED; relay.destroy() },
        send(data: string) {
          const { id, method, params } = JSON.parse(data) as CdpMessage
          const respond = (result: object): void => { ws.emit('message', Buffer.from(JSON.stringify({ id, result })), false) }
          switch (method) {
            case 'Target.createBrowserContext':
              contexts.add('late')
              created.resolve(undefined)
              void reply.promise.then(() => { respond({ browserContextId: 'late' }) })
              return
            case 'Target.disposeBrowserContext':
              contexts.delete(String(params?.browserContextId))
              respond({})
              return
            default:
              throw new Error(`Unexpected CDP request ${String(method)}`)
          }
        },
      }
      const ws = Object.assign(new EventEmitter(), socketStub)
      queueMicrotask(() => { ws.readyState = WebSocket.OPEN; ws.emit('open') })
      return fakeOf<WebSocket>(ws)
    })

    const environmentId = env('env-a')
    other = await pool.acquire(environmentId, dir, new AbortController().signal)
    session = await AgentBrowserSession.open({ place: () => ({ environmentId, workspace: dir }), pool, config, warn: vi.fn() })
    const pending = session.ready()
    const outcome = pending.catch((error: unknown) => error)
    await Promise.race([created.promise, pending])
    expect(contexts).toEqual(new Set(['late']))
    const closing = session.close()
    reply.resolve(undefined)
    await expect(outcome).resolves.toMatchObject({ code: 'BROWSER_ENV_CLOSED' })
    await closing
    expect(contexts.size).toBe(0)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(other.browser.alive).toBe(true)
  } finally {
    reply.resolve(undefined)
    relayExited.resolve({ exitCode: 0, signal: null })
    await session?.close()
    other?.release()
    await pool.dispose()
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  }
})
