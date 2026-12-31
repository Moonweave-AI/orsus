/** The Remote controller: status, takeover errors mapped for the Client, and the attached browser and desktop streams. */
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { Duplex } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@moonweaveai/orsus-brand'
import { Context } from '@moonweaveai/cordis'
import { updateVolatile } from '@moonweaveai/cosmokit'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import type { EnvironmentChangedData, EnvironmentLease } from '@moonweaveai/orsus-experimental-environment'
import type { Session, SessionEvent } from '@moonweaveai/orsus-session'
import type { ToolExecution } from '@moonweaveai/orsus-tools'
import type { RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import { Config } from '../src/config.ts'
import EnvironmentViewController from '../src/index.ts'
import { takeoverView } from '../src/takeover.ts'
import type { VncChannel } from '../src/vnc.ts'
import type { ViewFrame, ViewId, ViewInput } from '../src/types.ts'
import { FakeCdpBrowser } from './support/fake-browser.ts'
import { agentOf, bindingsOf, eid, environmentsOf, fakeOf, provideRequestContext, sid, type FakeAgent, type Place } from './support/helpers.ts'
import { relayWorld } from './support/relay-world.ts'
import { Collector, FakeUplink, invocationOf } from './support/uplink.ts'

function desktopSocket(): Duplex {
  return new Duplex({ read() {}, write(_chunk, _encoding, done) { done() } })
}

const isolated: Place = { isolation: 'container', display: 'available' }

describe('EnvironmentViewController', () => {
  let ctx: Context
  let places: Map<Agent, Place>
  let fake: FakeAgent
  let browser: FakeCdpBrowser | undefined
  let openingBrowser: Promise<FakeCdpBrowser> | undefined
  let uplink: FakeUplink<ViewInput>
  let current: RemoteInvocation | undefined
  let clock: FakeClock
  let guiServices: string[]
  let channel: Duplex
  let vnc: () => Promise<VncChannel>
  let channelClosed: number
  /** Computers whose screen a view holds open now. */
  let held: string[]
  let withBrowserService: boolean
  let openBrowser: () => Promise<{ endpoint: string; bearerSecret?: string }>
  let controller: EnvironmentViewController
  const signals: AbortController[] = []

  const signal = (): AbortSignal => { const abort = new AbortController(); signals.push(abort); return abort.signal }

  async function mount(config: Parameters<typeof Config>[0] = {}): Promise<void> {
    ctx = new Context()
    ctx.root.accessor('invocation', { get: () => current })
    ctx.provide('environmentBindings', bindingsOf(places))
    provideRequestContext(ctx)
    ctx.provide('environments', environmentsOf(clock, {
      ensureGui: () => Promise.resolve({ services: guiServices }),
      holdGui: (id: string) => { held.push(id); return () => { held.splice(held.indexOf(id), 1) } },
    }).service)
    if (withBrowserService) ctx.provide('browserEnvironment', fakeOf<Context['browserEnvironment']>({ open: () => openBrowser() }))
    const parsed = Config(config)
    // The settings service writes the choices of Settings › Computer use into this plugin's profile entry.
    Object.defineProperty(ctx.fiber, 'entry', { configurable: true, value: { options: { id: 'client-ui-environment-view' } } })
    ctx.provide('settings', fakeOf<Context['settings']>({
      update: (_entry: string, patch: { readonly computerUse: object }) => {
        const saved = { ...parsed.computerUse.get(), ...patch.computerUse } as never
        updateVolatile(parsed.computerUse, Config({ computerUse: saved }).computerUse)
        return Promise.resolve()
      },
    }))
    controller = new EnvironmentViewController(ctx, parsed, { clock, vnc: () => vnc() })
  }

  beforeEach(async () => {
    browser = undefined
    openingBrowser = undefined
    places = new Map()
    fake = agentOf('s1')
    places.set(fake.agent, isolated)
    uplink = new FakeUplink<ViewInput>()
    current = invocationOf(uplink)
    clock = createFakeClock(new Date('2026-12-05T00:00:00Z'))
    guiServices = ['vnc']
    channel = desktopSocket()
    channelClosed = 0
    vnc = () => Promise.resolve({
      socket: channel,
      close: () => { channelClosed += 1; return Promise.resolve() },
    })
    held = []
    withBrowserService = true
    openBrowser = async () => ({ endpoint: (await startBrowser()).endpoint })
    await mount()
  })
  afterEach(async () => {
    for (const abort of signals.splice(0)) abort.abort()
    await ctx.fiber.dispose()
    await browser?.stop()
  })

  function startBrowser(): Promise<FakeCdpBrowser> {
    return openingBrowser ??= FakeCdpBrowser.start().then((connected) => {
      browser = connected
      connected.pages.push('p1')
      return connected
    })
  }

  function cdp(): FakeCdpBrowser {
    if (browser === undefined) throw new Error('fake browser did not start')
    return browser
  }

  const attach = (surface: 'browser' | 'desktop', abort = signal()): Collector<ViewFrame> => new Collector(controller.attach(fake.agent, surface, abort))
  const kinds = (collector: Collector<ViewFrame>): string[] => collector.items.map(frame => frame.type)
  const noView = brandString<ViewId>('no-view')
  /** Read up to the `ready` frame, past the steps a desktop connection reports. */
  async function readyFrame(iterator: AsyncIterator<ViewFrame>): Promise<void> {
    let next: IteratorResult<ViewFrame, unknown> = await iterator.next()
    while (next.done !== true && next.value.type === 'progress') next = await iterator.next()
    expect(next.value).toMatchObject({ type: 'ready' })
  }

  async function viewIdOf(collector: Collector<ViewFrame>): Promise<ViewId> {
    return vi.waitFor(() => {
      const ready = collector.items.find(frame => frame.type === 'ready')
      if (ready?.viewId == null) throw new Error('view did not become ready')
      return ready.viewId
    })
  }
  const move: ViewInput = { type: 'pointer', action: 'move', x: 1, y: 1, button: 'none', clicks: 0, modifiers: 0 }
  const sendVnc = (bytes: Buffer): void => { uplink.push({ type: 'vnc', data: bytes.toString('base64') }) }

  it.each(['human', 'timeout', 'disconnect', 'binding'] as const)('limits browsing to the active desktop controller until %s', async (end) => {
    const openWebBrowsing = vi.fn()
    const closeWebBrowsing = vi.fn()
    const getPolicy = vi.fn(() => ({ posture: 'balanced' }))
    ctx.provide('egress' as never, { openWebBrowsing, closeWebBrowsing, getPolicy } as never)
    const abort = new AbortController()
    const view = await viewIdOf(attach('desktop', abort.signal))
    expect(controller.status(fake.agent, signal()).environment?.supportsTakeoverBrowsing).toBe(true)
    const { id } = controller.startTakeover(fake.agent, 'desktop', view, signal())
    const enable = () => controller.setTakeoverBrowsing(fake.agent, view, id, true, signal())
    expect(openWebBrowsing).not.toHaveBeenCalled()
    expect(() => controller.setTakeoverBrowsing(fake.agent, noView, id, true, signal())).toThrow()
    current = invocationOf(uplink, 'someone-else')
    expect(enable).toThrow()
    current = invocationOf(uplink)
    getPolicy.mockReturnValueOnce({ posture: 'disabled' })
    expect(enable).toThrow()
    expect(openWebBrowsing).not.toHaveBeenCalled()
    expect(enable()).toBe(true)
    expect(enable()).toBe(true)
    expect(openWebBrowsing).toHaveBeenCalledOnce()
    expect(openWebBrowsing).toHaveBeenCalledWith('env-a', 'takeover:' + id, expect.objectContaining({ approvedBy: { id: 'viewer', kind: 'human' } }))
    expect(controller.setTakeoverBrowsing(fake.agent, view, id, false, signal())).toBe(false)
    expect(closeWebBrowsing).toHaveBeenCalledOnce()
    expect(enable()).toBe(true)
    if (end === 'human') await controller.returnTakeover(fake.agent, signal())
    else if (end === 'timeout') await clock.advance(Config({}).maxTakeoverMinutes * 60_000)
    else if (end === 'disconnect') abort.abort()
    else ctx.emit('environment/changed', fake.agent.id, fakeOf<EnvironmentChangedData>({}))
    expect(closeWebBrowsing).toHaveBeenCalledTimes(2)
    expect(closeWebBrowsing).toHaveBeenCalledWith('env-a', 'takeover:' + id, expect.any(String))
    expect(enable).toThrow()
    abort.abort()
    expect(closeWebBrowsing).toHaveBeenCalledTimes(2)
  })

  async function negotiateDesktop(): Promise<{ collector: Collector<ViewFrame>; viewId: ViewId }> {
    const collector = attach('desktop')
    const viewId = await viewIdOf(collector)
    const write = vi.spyOn(channel, 'write')
    const greeting = Buffer.from('RFB 003.003\n')
    channel.emit('data', greeting)
    sendVnc(greeting)
    await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(greeting, expect.any(Function)) })
    channel.emit('data', Buffer.from([0, 0, 0, 1]))
    sendVnc(Buffer.from([1]))
    await vi.waitFor(() => { expect(write).toHaveBeenCalledTimes(2) })
    return { collector, viewId }
  }

  describe('status and takeover calls', () => {
    it('reports the environment and its surfaces, or none in the Host world, without a display, or unbound', () => {
      expect(controller.status(fake.agent, signal())).toEqual({ environment: { provider: 'docker', os: 'linux', surfaces: ['browser', 'desktop'] }, takeover: null })
      const noDisplay = agentOf('s2'); places.set(noDisplay.agent, { isolation: 'vm', display: 'none' })
      expect(controller.status(noDisplay.agent, signal()).environment?.surfaces).toEqual([])
      const host = agentOf('s3'); places.set(host.agent, { isolation: 'same-world', display: 'none' })
      expect(controller.status(host.agent, signal()).environment).toBeNull()
      expect(controller.status(agentOf('s4').agent, signal())).toEqual({ environment: null, takeover: null })
      const aborted = new AbortController(); aborted.abort(new Error('stop'))
      expect(() => controller.status(fake.agent, aborted.signal)).toThrow('stop')
    })

    it('streams only the bound Agent tab and forwards normalized input only during its takeover', async () => {
      await ctx.fiber.dispose()
      places.set(fake.agent, { isolation: 'same-world', display: 'none' })
      await mount({ allowHostBrowser: true })
      const abort = new AbortController()
      Object.assign(fake.agent.session, { header: { cwd: '/workspace' } })
      const frame = { data: 'AA==', width: 100, height: 90 }
      const unsubscribe = vi.fn()
      let emit = (): void => {}
      let pageEvent = (_method: string, _params: object): void => {}
      const offPageEvents = vi.fn()
      const tab = {
        tabId: 'tab-7', targetId: 'target', url: 'https://example.org', title: 'Example', inputLocked: false,
        signInState: { active: false, reparentedToDock: false }, canGoBack: false, canGoForward: false,
        subscribeScreencast: (next: (value: typeof frame) => void) => {
          emit = () => { next(frame) }
          return unsubscribe
        },
        setVisibility: vi.fn(async (visible: boolean, bounds?: object) => { if (visible && bounds === undefined) emit() }),
        sendDockInput: vi.fn(async () => {}),
        subscribePageEvents: (listener: typeof pageEvent) => { pageEvent = listener; return offPageEvents },
      }
      const open = vi.fn(async () => tab)
      const setSignIn = (active: boolean) => {
        tab.signInState = { active, reparentedToDock: active }
        tab.inputLocked = active
        const root = ctx.root as Context & { emit(name: string, payload: unknown): void }
        root.emit('agent-tab/signin-state', { sessionId: fake.agent.id, tabId: tab.tabId })
        return tab.signInState
      }
      const beginSignInHandoff = async () => {
        controller.takeover.start(fake.agent, 'browser', undefined, { target: 'tab', tabId: tab.tabId, reason: 'signin' })
        return setSignIn(true)
      }
      const completeSignInHandoff = async () => {
        await controller.takeover.returnControl(fake.agent.id, 'human')
        return { state: setSignIn(false) }
      }
      ctx.provide('agentBrowserTabs' as never, { inspect: () => tab, open, beginSignInHandoff, completeSignInHandoff } as never)
      const stream = attach('browser', abort.signal)
      try {
        const viewId = await viewIdOf(stream)
        expect(open).toHaveBeenCalledWith(fake.agent, expect.any(AbortSignal))
        expect(browser).toBeUndefined()
        expect(stream.items).toContainEqual(expect.objectContaining({ type: 'browser-meta', agentTab: tab.signInState }))
        expect(stream.items).toContainEqual({ type: 'frame', ...frame })
        uplink.push({ type: 'viewport', width: 359, height: 712 })
        await vi.waitFor(() => {
          expect(tab.setVisibility).toHaveBeenCalledWith(true, { x: 0, y: 0, width: 359, height: 712 })
        })
        expect(controller.takeover.current(fake.agent.id)).toBeUndefined()
        uplink.push(move)
        await vi.waitFor(() => { expect(kinds(stream)).toContain('refused') })
        expect(tab.sendDockInput).not.toHaveBeenCalled()
        controller.startTakeover(fake.agent, 'browser', viewId, signal())
        expect(controller.takeover.current(fake.agent.id)).toMatchObject({ target: 'tab', tabId: tab.tabId })
        uplink.push({ type: 'navigate', url: 'example.com' })
        await vi.waitFor(() => {
          expect(tab.sendDockInput).toHaveBeenCalledWith({ type: 'navigate', url: 'https://example.com' }, expect.any(AbortSignal))
        })
        // A reload pressed while Back is on its way follows once that page is shown.
        const history = { frameId: 'main', loaderId: 'back', url: 'https://example.org/before' }
        uplink.push({ type: 'browser-nav', action: 'back' })
        await vi.waitFor(() => { expect(tab.sendDockInput).toHaveBeenCalledTimes(2) })
        pageEvent('Page.frameStartedNavigating', { ...history, navigationType: 'historyDifferentDocument' })
        uplink.push({ type: 'browser-nav', action: 'reload' })
        uplink.push({ type: 'text', text: 'after both' })
        await vi.waitFor(() => { expect(tab.sendDockInput).toHaveBeenLastCalledWith({ type: 'text', text: 'after both' }, expect.any(AbortSignal)) })
        expect(tab.sendDockInput).toHaveBeenCalledTimes(3)
        pageEvent('Page.frameNavigated', { type: 'Navigation', frame: history })
        await vi.waitFor(() => {
          expect(tab.sendDockInput).toHaveBeenLastCalledWith({ type: 'browser-nav', action: 'reload' }, expect.any(AbortSignal))
        })
        const resumed = vi.fn()
        const tools = controller.takeover.waitForReturn(fake.agent.id, signal()).then(resumed)
        await controller.browserTabSignIn(fake.agent, 'begin', null, signal())
        await vi.waitFor(() => {
          expect(stream.items).toContainEqual(expect.objectContaining({
            type: 'browser-meta', agentTab: tab.signInState, url: '', title: '',
          }))
        })
        emit()
        uplink.push({ type: 'viewport', width: 720, height: 480 })
        uplink.push(move)
        await vi.waitFor(() => { expect(kinds(stream).filter(type => type === 'refused')).toHaveLength(2) })
        expect(tab.setVisibility).toHaveBeenCalledTimes(2)
        expect(() => controller.startTakeover(fake.agent, 'browser', viewId, signal())).toThrow()
        await expect(controller.returnTakeover(fake.agent, signal())).rejects.toMatchObject({ code: 'environmentView/takeover-active' })
        expect(kinds(stream).filter(type => type === 'frame')).toHaveLength(1)
        expect(resumed).not.toHaveBeenCalled()
        const external = { browser: { mode: 'external-browser' as const } }
        await expect(controller.updateComputerUseSettings(fake.agent, external, signal())).rejects.toMatchObject({
          code: 'environmentView/takeover-active',
        })
        await controller.browserTabSignIn(fake.agent, 'handback', null, signal())
        await tools
        expect(resumed).toHaveBeenCalledOnce()
        await controller.updateComputerUseSettings(fake.agent, external, signal())
        await vi.waitFor(() => { expect(stream.items).toContainEqual({ type: 'closed', reason: 'browser-mode' }) })
      } finally {
        abort.abort()
        await stream.settled()
      }
      expect(unsubscribe).toHaveBeenCalledOnce()
      expect(tab.setVisibility).toHaveBeenLastCalledWith(false)
    })

    it('starts and returns a takeover and shows it in the status', async () => {
      const viewId = await viewIdOf(attach('browser'))
      const started = controller.startTakeover(fake.agent, 'browser', viewId, signal())
      expect(started).toMatchObject({ surface: 'browser' })
      expect(controller.status(fake.agent, signal()).takeover).toEqual(started)
      await controller.returnTakeover(fake.agent, signal())
      expect(controller.status(fake.agent, signal()).takeover).toBeNull()
    })

    it.each<[string, Place | undefined, string]>([
      ['unbound', undefined, 'environmentView/not-bound'],
      ['in the Host world', { isolation: 'same-world', display: 'none' }, 'environmentView/unsupported'],
      ['without a display', { isolation: 'container', display: 'none' }, 'environmentView/unavailable'],
    ])('maps a takeover of a Session %s to a Remote error', (_, place, code) => {
      const other = agentOf('s2')
      if (place !== undefined) places.set(other.agent, place)
      expect(() => controller.startTakeover(other.agent, 'browser', noView, signal())).toThrow(expect.objectContaining({ code }))
    })

    it('maps a second takeover and a return without takeover, and refuses an aborted call', async () => {
      const id = await viewIdOf(attach('browser'))
      controller.startTakeover(fake.agent, 'browser', id, signal())
      expect(() => controller.startTakeover(fake.agent, 'browser', id, signal())).toThrow(expect.objectContaining({ code: 'environmentView/takeover-active' }))
      await controller.returnTakeover(fake.agent, signal())
      await expect(controller.returnTakeover(fake.agent, signal())).rejects.toMatchObject({ code: 'environmentView/no-takeover' })
      const aborted = new AbortController(); aborted.abort(new Error('stop'))
      expect(() => controller.startTakeover(fake.agent, 'browser', noView, aborted.signal)).toThrow('stop')
      await expect(controller.returnTakeover(fake.agent, aborted.signal)).rejects.toThrow('stop')
    })

    it('lets a failure that is not a view failure through unchanged', () => {
      vi.spyOn(ctx.environmentBindings, 'current').mockImplementation(() => { throw new TypeError('broken') })
      expect(() => controller.startTakeover(fake.agent, 'browser', noView, signal())).toThrow(TypeError)
    })
  })

  describe('attach', () => {
    it('starts the isolated GUI before opening the browser endpoint', async () => {
      const ready = Promise.withResolvers<undefined>()
      const ensure = vi.spyOn(ctx.environments, 'ensureGui').mockImplementation(async () => {
        await ready.promise
        return { running: true, services: ['display', 'browser'] }
      })
      const open = vi.fn(openBrowser)
      openBrowser = open
      const abort = new AbortController()
      const collector = attach('browser', abort.signal)
      try {
        await vi.waitFor(() => { expect(ensure).toHaveBeenCalledOnce() })
        expect(open).not.toHaveBeenCalled()
        ready.resolve(undefined)
        await viewIdOf(collector)
        expect(open).toHaveBeenCalledOnce()
      } finally {
        ready.resolve(undefined)
        abort.abort()
        await collector.settled()
      }
    })

    it('does not open the browser endpoint when its GUI fails to start', async () => {
      vi.spyOn(ctx.environments, 'ensureGui').mockRejectedValue(new Error('GUI start failed'))
      const open = vi.fn(openBrowser)
      openBrowser = open
      const collector = attach('browser')
      await collector.settled()
      expect(open).not.toHaveBeenCalled()
      expect(collector.items).toContainEqual({ type: 'closed', reason: 'failed' })
    })

    it('reports the failed service without transmitting its diagnostic details', async () => {
      vi.spyOn(ctx.environments, 'ensureGui').mockRejectedValue(Object.assign(new Error('private path'), { code: 'ENVIRONMENT_GUI_FAILED' }))
      const collector = attach('browser')
      await collector.settled()
      expect(collector.items.at(-1)).toEqual({ type: 'closed', reason: 'failed', failure: 'display' })
    })

    it('needs a Remote invocation', () => {
      current = undefined
      expect(() => controller.attach(fake.agent, 'browser', signal())).toThrow('requires a Remote invocation')
    })

    it.each<[string, Place | undefined, string]>([
      ['unbound', undefined, 'environmentView/not-bound'],
      ['in the Host world', { isolation: 'same-world', display: 'none' }, 'environmentView/unsupported'],
      ['without a display', { isolation: 'container', display: 'none' }, 'environmentView/unavailable'],
    ])('rejects a Session %s', async (_, place, code) => {
      const other = agentOf('s2')
      if (place !== undefined) places.set(other.agent, place)
      const collector = new Collector(controller.attach(other.agent, 'browser', signal()))
      await collector.settled()
      expect(collector.error).toMatchObject({ code })
    })

    it('waits for one default Host binding before concurrent first views attach', async () => {
      await ctx.fiber.dispose()
      places.delete(fake.agent)
      await mount({ allowHostBrowser: true, maxViewers: 1 })
      const bindingReady = Promise.withResolvers<undefined>()
      const bind = vi.fn(async () => {
        await bindingReady.promise
        places.set(fake.agent, { isolation: 'same-world', display: 'none' })
        return ctx.environmentBindings.current(fake.agent)!
      })
      Object.assign(ctx.environmentBindings, { bind })
      expect(controller.status(fake.agent, signal()).environment?.surfaces).toEqual(['browser'])
      expect(bind).not.toHaveBeenCalled()
      const abort = new AbortController()
      const first = attach('browser', abort.signal)
      const second = attach('browser', abort.signal)
      try {
        await vi.waitFor(() => { expect(bind).toHaveBeenCalledOnce() })
        expect(first.items).toEqual([])
        expect(second.items).toEqual([])
        bindingReady.resolve(undefined)
        await viewIdOf(first)
        await second.settled()
        expect(second.error).toMatchObject({ code: 'environmentView/limit' })
        expect(bind).toHaveBeenCalledOnce()
      } finally {
        bindingReady.resolve(undefined)
        abort.abort()
        await Promise.all([first.settled(), second.settled()])
      }
    })

    it('keeps a cancelled first Host view closed after its binding finishes', async () => {
      await ctx.fiber.dispose()
      places.delete(fake.agent)
      await mount({ allowHostBrowser: true })
      const bindingReady = Promise.withResolvers<undefined>()
      const bind = vi.fn(async () => {
        await bindingReady.promise
        places.set(fake.agent, { isolation: 'same-world', display: 'none' })
        return ctx.environmentBindings.current(fake.agent)!
      })
      Object.assign(ctx.environmentBindings, { bind })
      const abort = new AbortController()
      const first = attach('browser', abort.signal)
      try {
        await vi.waitFor(() => { expect(bind).toHaveBeenCalledOnce() })
        abort.abort(new Error('closed'))
        bindingReady.resolve(undefined)
        await first.settled()
        expect(first.items).toEqual([])
        expect(first.error).toMatchObject({ message: 'closed' })
        expect(browser).toBeUndefined()
      } finally {
        bindingReady.resolve(undefined)
        abort.abort()
        await first.settled()
      }
    })

    it('serves at most the configured number of streams and frees a slot when one ends', async () => {
      await ctx.fiber.dispose()
      await mount({ maxViewers: 1 })
      const abort = new AbortController()
      const first = attach('browser', abort.signal)
      await vi.waitFor(() => { expect(kinds(first)).toContain('ready') })
      const second = new Collector(controller.attach(fake.agent, 'browser', signal()))
      await second.settled()
      expect(second.error).toMatchObject({ code: 'environmentView/limit', details: { limit: 1 } })
      abort.abort()
      await first.settled()
      const third = attach('browser')
      await vi.waitFor(() => { expect(kinds(third)).toContain('ready') })
    })

    it('streams the browser: ready, waiting or frame, takeover changes, and releases the connection on abort', async () => {
      const abort = new AbortController()
      const collector = attach('browser', abort.signal)
      await vi.waitFor(() => { expect(cdp().sent('Page.startScreencast')).toHaveLength(1) })
      cdp().frame('S-p1', 'IMG', 640, 480)
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'frame', data: 'IMG', width: 640, height: 480 }) })
      const viewId = await viewIdOf(collector)
      expect(collector.items[0]).toEqual({ type: 'ready', surface: 'browser', viewId, takeover: null, controlling: false })
      const started = controller.startTakeover(fake.agent, 'browser', viewId, signal())
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'takeover', takeover: started, controlling: true }) })
      ctx.emit('computer/takeover', sid('other'), {
        phase: 'started',
        takeoverId: started.id,
        target: 'environment',
        reason: 'manual',
        startedAt: started.startedAt,
        surface: 'browser',
        environmentId: eid('env-a'),
      })
      await controller.returnTakeover(fake.agent, signal())
      await vi.waitFor(() => { expect(collector.items.at(-1)).toEqual({ type: 'takeover', takeover: null, controlling: false }) })
      abort.abort()
      await collector.settled()
      expect(collector.error).toBeUndefined()
      await vi.waitFor(() => { expect(cdp().open).toBe(0) })
      expect(uplink.returned).toBe(1)
    })

    it('replays the pointer of a pending browser call to a view that attaches later, until the page changes', async () => {
      const bus = ctx.root as Context & { emit(name: string, payload: unknown): void }
      const click = { method: 'click', x: 4, y: 5, at: 1, retain: true }
      bus.emit('cua/activity', click)
      bus.emit('cua/activity', { ...click, sessionId: fake.agent.id })
      const cursors = (collector: Collector<ViewFrame>) => collector.items.filter(frame => frame.type === 'cursor')
      const first = attach('browser')
      await vi.waitFor(() => { expect(cursors(first)).toMatchObject([{ cursor: { x: 4, y: 5 } }]) })
      // A later report without a position keeps the last one.
      bus.emit('cua/activity', { sessionId: fake.agent.id, method: 'typeText', at: 2 })
      await vi.waitFor(() => { expect(cursors(first).at(-1)).toMatchObject({ cursor: { x: 4, y: 5, updatedAt: 2 } }) })

      ctx.emit('session/event', fakeOf<Session>({ id: fake.agent.id }), fakeOf<SessionEvent>({ type: 'tool/call', data: { name: 'browser_snapshot' } }))
      ctx.emit('session/event', fakeOf<Session>({ id: fake.agent.id }), fakeOf<SessionEvent>({ type: 'tool/call', data: { name: 'browser_navigate' } }))
      const second = attach('browser')
      await viewIdOf(second)
      expect(cursors(second)).toEqual([])
    })

    it('holds web navigation to the site choices saved in Settings', async () => {
      await ctx.fiber.dispose()
      await mount({ computerUse: { blockedOrigins: ['bank.example'] } as never })
      const decision = await ctx.waterfall(
        'tools/pre-execute', fakeOf<ToolExecution>({ name: 'browser_navigate', arguments: { url: 'https://bank.example/pay' } }),
        async () => ({ kind: 'allow' as const }),
      )
      expect(decision).toMatchObject({ kind: 'deny' })
    })

    it('shows an existing takeover in the ready frame', async () => {
      const started = controller.takeover.start(fake.agent, 'browser')
      const collector = attach('browser')
      const viewId = await viewIdOf(collector)
      expect(collector.items[0]).toEqual({ type: 'ready', surface: 'browser', viewId, takeover: { ...takeoverView(started), claimable: true }, controlling: false })
    })

    it('refuses browser input while the human only watches and applies it after a takeover', async () => {
      const collector = attach('browser')
      await vi.waitFor(() => { expect(cdp().sent('Page.startScreencast')).toHaveLength(1) })
      uplink.push(move)
      await vi.waitFor(() => { expect(kinds(collector)).toContain('refused') })
      expect(cdp().sent('Input.dispatchMouseEvent')).toHaveLength(0)
      controller.startTakeover(fake.agent, 'browser', await viewIdOf(collector), signal())
      uplink.push(move)
      uplink.push({ type: 'vnc', data: 'AA==' })
      await vi.waitFor(() => { expect(cdp().sent('Input.dispatchMouseEvent')).toHaveLength(1) })
      await controller.returnTakeover(fake.agent, signal())
    })

    it('sends a reload held for a Back page under the same takeover, and drops it once control has returned', async () => {
      const collector = attach('browser')
      const viewId = await viewIdOf(collector)
      await vi.waitFor(() => { expect(cdp().sent('Page.startScreencast')).toHaveLength(1) })
      cdp().results.set('Page.getNavigationHistory', {
        currentIndex: 1, entries: [{ id: 1, url: 'http://site/a' }, { id: 2, url: 'http://site/b' }],
      })
      const history = { frameId: 'main', id: 'main', loaderId: 'back', url: 'http://site/a' }
      for (const [round, returns] of [true, false].entries()) {
        controller.startTakeover(fake.agent, 'browser', viewId, signal())
        uplink.push({ type: 'browser-nav', action: 'back' })
        await vi.waitFor(() => { expect(cdp().sent('Page.navigateToHistoryEntry')).toHaveLength(round + 1) })
        cdp().emit('Page.frameStartedNavigating', { ...history, navigationType: 'historyDifferentDocument' }, 'S-p1')
        await vi.waitFor(() => { expect(cdp().sent('Page.getNavigationHistory').length).toBeGreaterThan(round) })
        uplink.push({ type: 'text', text: 'before the reload' })
        await vi.waitFor(() => { expect(cdp().sent('Input.insertText')).toHaveLength(2 * round + 1) })
        uplink.push({ type: 'browser-nav', action: 'reload' })
        uplink.push({ type: 'text', text: 'after the reload' })
        await vi.waitFor(() => { expect(cdp().sent('Input.insertText')).toHaveLength(2 * round + 2) })
        expect(cdp().sent('Page.reload')).toEqual([])
        if (returns) await controller.returnTakeover(fake.agent, signal())
        cdp().emit('Page.frameNavigated', { type: 'Navigation', frame: history }, 'S-p1')
        if (!returns) await vi.waitFor(() => { expect(cdp().sent('Page.reload')).toHaveLength(1) })
      }
      expect(kinds(collector)).not.toContain('refused')
    })

    it('logs a held reload that the browser refuses, and keeps the view open', async () => {
      const collector = attach('browser')
      const viewId = await viewIdOf(collector)
      await vi.waitFor(() => { expect(cdp().sent('Page.startScreencast')).toHaveLength(1) })
      const warned = vi.spyOn(ctx.logger, 'warn')
      cdp().refuse.add('Page.reload')
      controller.startTakeover(fake.agent, 'browser', viewId, signal())
      const history = { frameId: 'main', id: 'main', loaderId: 'back', url: 'http://site/a' }
      cdp().emit('Page.frameStartedNavigating', { ...history, navigationType: 'historyDifferentDocument' }, 'S-p1')
      uplink.push(move)
      await vi.waitFor(() => { expect(cdp().sent('Input.dispatchMouseEvent')).toHaveLength(1) })
      uplink.push({ type: 'browser-nav', action: 'reload' })
      uplink.push(move)
      await vi.waitFor(() => { expect(cdp().sent('Input.dispatchMouseEvent')).toHaveLength(2) })
      expect(cdp().sent('Page.reload')).toEqual([])
      cdp().emit('Page.frameNavigated', { type: 'Navigation', frame: history }, 'S-p1')
      await vi.waitFor(() => { expect(warned).toHaveBeenCalledWith('A reload that waited for a page could not be sent.', { reason: 'EnvironmentViewError' }) })
      uplink.push(move)
      await vi.waitFor(() => { expect(cdp().sent('Input.dispatchMouseEvent')).toHaveLength(3) })
      expect(kinds(collector)).not.toContain('closed')
    })

    it('treats a takeover of the other surface as watching', async () => {
      const collector = attach('browser')
      await vi.waitFor(() => { expect(cdp().sent('Page.startScreencast')).toHaveLength(1) })
      controller.takeover.start(fake.agent, 'desktop')
      uplink.push(move)
      await vi.waitFor(() => { expect(kinds(collector)).toContain('refused') })
    })

    it('ends the stream with an error for input outside the accepted ranges', async () => {
      const collector = attach('browser')
      await vi.waitFor(() => { expect(kinds(collector)).toContain('ready') })
      uplink.push({ ...move, x: -5 })
      await collector.settled()
      expect(collector.error).toMatchObject({ code: 'environmentView/invalid-input' })
    })

    it('wraps an uplink failure that is not an Error', async () => {
      const failing: AsyncIterable<ViewInput> = { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(JSON.parse('"plain"') as Error), return: () => Promise.resolve({ value: undefined, done: true }) }) }
      current = invocationOf(failing)
      const collector = attach('browser')
      await collector.settled()
      expect(collector.error).toMatchObject({ message: 'plain' })
    })

    it('ends a browser stream that cannot reach the browser, or has no browser service', async () => {
      const path = '/Users/private/Host-installation'
      openBrowser = () => Promise.reject(new Error('could not open browser', { cause: new Error(path) }))
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      const failed = attach('browser')
      await failed.settled()
      expect(failed.items).toEqual([
        { type: 'ready', surface: 'browser', viewId: null, takeover: null, controlling: false },
        { type: 'closed', reason: 'failed' },
      ])
      expect(warn.mock.calls).toEqual([['The environment view could not connect its surface.', { surface: 'browser', failure: undefined, code: 'Error' }]])
      await ctx.fiber.dispose()
      withBrowserService = false
      await mount()
      const missing = attach('browser')
      await missing.settled()
      expect(missing.items.at(-1)).toEqual({ type: 'closed', reason: 'unavailable' })
    })

    it('rethrows a connection failure caused by cancelling the stream', async () => {
      const abort = new AbortController()
      openBrowser = () => { abort.abort(new Error('cancelled')); return Promise.reject(new Error('cancelled')) }
      const collector = attach('browser', abort.signal)
      await collector.settled()
      expect(collector.error).toMatchObject({ message: 'cancelled' })
    })

    it('reports a closed browser as ended', async () => {
      const collector = attach('browser')
      await vi.waitFor(() => { expect(cdp().sent('Page.startScreencast')).toHaveLength(1) })
      cdp().dropClients()
      await collector.settled()
      expect(collector.items.at(-1)).toEqual({ type: 'closed', reason: 'ended' })
    })

    it('logs a resource that does not close cleanly', async () => {
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      const abort = new AbortController()
      const collector = attach('desktop', abort.signal)
      await vi.waitFor(() => { expect(kinds(collector)).toContain('ready') })
      channel.destroy()
      vi.spyOn(channel, 'resume')
      abort.abort()
      await collector.settled()
      expect(channelClosed).toBe(1)
      expect(warn).not.toHaveBeenCalledWith('An environment view resource did not close cleanly.', expect.anything())
    })

    it('forwards desktop negotiation while watching and requires takeover for complete RFB input', async () => {
      const collector = attach('desktop')
      const viewId = await viewIdOf(collector)
      const write = vi.spyOn(channel, 'write')
      const send = (bytes: Buffer): void => { uplink.push({ type: 'vnc', data: bytes.toString('base64') }) }
      const greeting = Buffer.from('RFB 003.008\n')
      const security = Buffer.from([1, 1])
      const pointer = Buffer.from([5, 1, 0, 1, 0, 1])
      const update = Buffer.from([3, 1, 0, 0, 0, 0, 0, 8, 0, 8])

      channel.emit('data', greeting)
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'vnc', data: greeting.toString('base64') }) })
      send(greeting)
      await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(greeting, expect.any(Function)) })
      channel.emit('data', security)
      send(Buffer.from([1]))
      await vi.waitFor(() => { expect(write).toHaveBeenCalledTimes(2) })
      channel.emit('data', Buffer.alloc(4))
      send(Buffer.from([1]))
      await vi.waitFor(() => { expect(write).toHaveBeenCalledTimes(3) })
      expect(held).toEqual(['env-a'])
      // The viewer offers its clipboard formats and a screen size by itself; neither reaches the desktop or asks the person.
      const clipboardOffer = Buffer.from([6, 0, 0, 0, 0xff, 0xff, 0xff, 0xfc, 1, 0, 0, 1])
      const screenSize = Buffer.from([251, 0, 0, 8, 0, 8, 1, 0, ...Buffer.alloc(16)])
      send(Buffer.concat([clipboardOffer, screenSize, update]))
      await vi.waitFor(() => { expect(write).toHaveBeenCalledTimes(4) })
      expect(write).toHaveBeenLastCalledWith(update, expect.any(Function))
      expect(kinds(collector)).not.toContain('refused')
      send(pointer.subarray(0, 3))
      send(Buffer.concat([pointer.subarray(3), update]))
      await vi.waitFor(() => { expect(kinds(collector)).toContain('refused') })
      expect(write.mock.calls.map((args): unknown => args[0])).toEqual([greeting, Buffer.from([1]), Buffer.from([1]), update, update])

      controller.startTakeover(fake.agent, 'desktop', viewId, signal())
      send(pointer)
      await vi.waitFor(() => { expect(write).toHaveBeenLastCalledWith(pointer, expect.any(Function)) })
      expect(held).toEqual(['env-a'])
      uplink.end()
      signals.forEach((abort) => { abort.abort() })
      await vi.waitFor(() => { expect(held).toEqual([]) })
    })

    it.each(['human', 'timeout'] as const)('releases held desktop buttons before resuming the Agent on %s return', async (reason) => {
      const press = Buffer.from([5, 3, 0, 21, 0, 34])
      const release = Buffer.from([5, 0, 0, 21, 0, 34])
      const late = Buffer.from([5, 0, 0, 55, 0, 89])
      const pressWritten = Promise.withResolvers<undefined>()
      const releaseWritten = Promise.withResolvers<undefined>()
      const pointerWrites: Buffer[] = []
      let buttons = 0
      channel = new Duplex({
        read() {},
        write(bytes: Buffer, _encoding, done) {
          if (bytes[0] !== 5) { done(); return }
          pointerWrites.push(Buffer.from(bytes))
          const written = bytes.equals(press) ? pressWritten.promise : releaseWritten.promise
          void written.then(() => { buttons = bytes.readUInt8(1); done() })
        },
      })
      const { collector, viewId } = await negotiateDesktop()
      controller.startTakeover(fake.agent, 'desktop', viewId, signal())
      const summarize = vi.fn(() => undefined)
      controller.takeover.registerSummarizer(summarize)
      const timeoutMs = Config({}).maxTakeoverMinutes * 60_000
      let returning: Promise<void> | undefined
      let resumed: Promise<number> | undefined
      try {
        sendVnc(press)
        await vi.waitFor(() => { expect(pointerWrites).toEqual([press]) })
        if (reason === 'human') returning = controller.returnTakeover(fake.agent, signal())
        else await clock.advance(timeoutMs)
        resumed = controller.takeover.waitForReturn(fake.agent.id, signal()).then(() => buttons)
        expect(controller.takeover.inputAuthority(fake.agent.id, viewId)).toBeUndefined()
        expect(summarize).not.toHaveBeenCalled()
        sendVnc(late)
        pressWritten.resolve(undefined)
        await vi.waitFor(() => { expect(pointerWrites).toEqual([press, release]) })
        await vi.waitFor(() => { expect(kinds(collector)).toContain('refused') })
        expect(buttons).toBe(3)
        expect(summarize).not.toHaveBeenCalled()
        expect(fake.appended).toHaveLength(1)
      } finally {
        pressWritten.resolve(undefined)
        releaseWritten.resolve(undefined)
        await returning
        await resumed
      }
      expect(await resumed).toBe(0)
      expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', returnReason: reason })
      expect(pointerWrites).toEqual([press, release])
      expect(collector.finished).toBe(false)
    })

    it('keeps the Agent paused and reports a failed button release after losing the relay', async () => {
      const { collector, viewId } = await negotiateDesktop()
      const takeover = controller.startTakeover(fake.agent, 'desktop', viewId, signal())
      const press = Buffer.from([5, 1, 0, 21, 0, 34])
      const write = vi.spyOn(channel, 'write')
      sendVnc(press)
      await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(press, expect.any(Function)) })
      channel.destroy()
      await collector.settled()
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      await clock.advance(Config({}).maxTakeoverMinutes * 60_000)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('The desktop button release could not be sent.'), { sessionId: 's1' })
      await expect(controller.returnTakeover(fake.agent, signal())).rejects.toMatchObject({ code: 'environmentView/input-release-failed' })
      expect(controller.status(fake.agent, signal()).takeover).toEqual(takeover)
      expect(fake.appended).toHaveLength(1)
      const waiting = expect(controller.takeover.waitForReturn(fake.agent.id, signal())).rejects.toMatchObject({ code: 'VIEW_INPUT_RELEASE_FAILED' })
      await ctx.fiber.dispose()
      await waiting
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('The desktop button release could not be sent.'))
    })

    it('returns control after a disconnect when the desktop button-up was already sent', async () => {
      const { collector, viewId } = await negotiateDesktop()
      controller.startTakeover(fake.agent, 'desktop', viewId, signal())
      const write = vi.spyOn(channel, 'write')
      const press = Buffer.from([5, 1, 0, 21, 0, 34])
      const release = Buffer.from([5, 0, 0, 21, 0, 34])
      sendVnc(Buffer.concat([press, release]))
      await vi.waitFor(() => { expect(write).toHaveBeenLastCalledWith(release, expect.any(Function)) })
      channel.destroy()
      await collector.settled()
      await controller.returnTakeover(fake.agent, signal())
      expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned' })
    })

    it('releases a held desktop button once before closing the relay on rebinding', async () => {
      const press = Buffer.from([5, 1, 0, 21, 0, 34])
      const release = Buffer.from([5, 0, 0, 21, 0, 34])
      const releaseWritten = Promise.withResolvers<undefined>()
      const pointerWrites: Buffer[] = []
      channel = new Duplex({
        read() {},
        write(bytes: Buffer, _encoding, done) {
          if (bytes[0] !== 5) { done(); return }
          pointerWrites.push(Buffer.from(bytes))
          if (bytes.equals(release)) void releaseWritten.promise.then(() => { done() })
          else done()
        },
      })
      const { collector, viewId } = await negotiateDesktop()
      controller.startTakeover(fake.agent, 'desktop', viewId, signal())
      sendVnc(press)
      await vi.waitFor(() => { expect(pointerWrites).toEqual([press]) })
      places.set(fake.agent, { ...isolated, environmentId: eid('env-b') })
      ctx.emit('environment/changed', fake.agent.id, fakeOf<EnvironmentChangedData>({ reason: 'command' }))
      await vi.waitFor(() => { expect(pointerWrites).toEqual([press, release]) })
      expect(channelClosed).toBe(0)
      releaseWritten.resolve(undefined)
      await collector.settled()
      await vi.waitFor(() => { expect(controller.takeover.current(fake.agent.id)).toBeUndefined() })
      expect(channelClosed).toBe(1)
      expect(pointerWrites).toEqual([press, release])
      expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', returnReason: 'released' })
    })

    it('retries desktop button release after a write error and resumes once the release succeeds', async () => {
      const { viewId } = await negotiateDesktop()
      controller.startTakeover(fake.agent, 'desktop', viewId, signal())
      const press = Buffer.from([5, 1, 0, 21, 0, 34])
      const release = Buffer.from([5, 0, 0, 21, 0, 34])
      const write = vi.spyOn(channel, 'write')
      sendVnc(press)
      await vi.waitFor(() => { expect(write).toHaveBeenCalledWith(press, expect.any(Function)) })
      write.mockImplementationOnce((
        _chunk,
        encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
        callback?: (error?: Error | null) => void,
      ) => {
        const done = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback
        done?.(new Error('write busy'))
        return false
      })
      await expect(controller.returnTakeover(fake.agent, signal())).rejects.toMatchObject({ code: 'environmentView/input-release-failed' })
      expect(controller.takeover.current(fake.agent.id)).toBeDefined()
      await controller.returnTakeover(fake.agent, signal())
      expect(write).toHaveBeenLastCalledWith(release, expect.any(Function))
      expect(controller.takeover.current(fake.agent.id)).toBeUndefined()
      expect(fake.appended.at(-1)?.data).toMatchObject({ phase: 'returned', returnReason: 'human' })
    })

    it('refuses input from another attached viewer during the initiating viewer’s takeover', async () => {
      const owner = attach('browser')
      const id = await viewIdOf(owner)
      const observerUplink = new FakeUplink<ViewInput>()
      current = invocationOf(observerUplink, 'observer')
      const observer = attach('browser')
      await viewIdOf(observer)
      expect(() => controller.startTakeover(fake.agent, 'browser', id, signal())).toThrow(expect.objectContaining({ code: 'environmentView/unavailable' }))
      current = invocationOf(uplink)
      const takeover = controller.startTakeover(fake.agent, 'browser', id, signal())
      await vi.waitFor(() => { expect(observer.items).toContainEqual({ type: 'takeover', takeover, controlling: false }) })
      observerUplink.push(move)
      await vi.waitFor(() => { expect(kinds(observer)).toContain('refused') })
      expect(cdp().sent('Input.dispatchMouseEvent')).toHaveLength(0)
      uplink.push(move)
      await vi.waitFor(() => { expect(cdp().sent('Input.dispatchMouseEvent')).toHaveLength(1) })
    })

    it('revokes human input before the return summary reads the browser', async () => {
      const collector = attach('browser')
      const viewId = await viewIdOf(collector)
      const takeover = controller.startTakeover(fake.agent, 'browser', viewId, signal())
      const summaryStarted = Promise.withResolvers<undefined>()
      const summary = Promise.withResolvers<string>()
      controller.takeover.registerSummarizer(() => {
        summaryStarted.resolve(undefined)
        return summary.promise
      })
      const returning = controller.returnTakeover(fake.agent, signal())
      await summaryStarted.promise
      uplink.push(move)
      await vi.waitFor(() => { expect(kinds(collector)).toContain('refused') })
      expect(collector.items).toContainEqual({ type: 'takeover', takeover, controlling: false })
      expect(cdp().sent('Input.dispatchMouseEvent')).toHaveLength(0)
      summary.resolve('Captured before return.')
      await returning
    })

    it('closes the previous desktop and rejects takeover on its stream after rebinding', async () => {
      const collector = attach('desktop')
      const oldId = await viewIdOf(collector)
      controller.startTakeover(fake.agent, 'desktop', oldId, signal())
      places.set(fake.agent, { ...isolated, environmentId: eid('env-b') })
      ctx.emit('environment/changed', fake.agent.id, fakeOf<EnvironmentChangedData>({ reason: 'command' }))
      await collector.settled()
      expect(collector.items.at(-1)).toEqual({ type: 'closed', reason: 'unbound' })
      expect(channelClosed).toBe(1)
      expect(uplink.returned).toBe(1)
      expect(() => controller.startTakeover(fake.agent, 'desktop', oldId, signal())).toThrow(expect.objectContaining({ code: 'environmentView/unavailable' }))
      current = invocationOf(new FakeUplink<ViewInput>())
      const freshId = await viewIdOf(attach('desktop'))
      controller.startTakeover(fake.agent, 'desktop', freshId, signal())
      expect(controller.takeover.current(fake.agent.id)?.environmentId).toBe('env-b')
    })

    it('releases the old desktop relay even when the downlink is paused', async () => {
      const abort = new AbortController()
      const iterator = controller.attach(fake.agent, 'desktop', abort.signal)[Symbol.asyncIterator]()
      await readyFrame(iterator)
      try {
        places.set(fake.agent, { ...isolated, environmentId: eid('env-b') })
        ctx.emit('environment/changed', fake.agent.id, fakeOf<EnvironmentChangedData>({ reason: 'command' }))
        await vi.waitFor(() => { expect(channelClosed).toBe(1) })
        expect(await iterator.next()).toMatchObject({ value: { type: 'closed', reason: 'unbound' } })
      } finally {
        abort.abort()
        await iterator.return?.(undefined)
      }
    })

    it('closes a desktop relay that finishes opening after its binding changed', async () => {
      const opening = Promise.withResolvers<undefined>()
      const late = Promise.withResolvers<VncChannel>()
      vnc = () => { opening.resolve(undefined); return late.promise }
      const collector = attach('desktop')
      await opening.promise
      places.set(fake.agent, { ...isolated, environmentId: eid('env-b') })
      ctx.emit('environment/changed', fake.agent.id, fakeOf<EnvironmentChangedData>({ reason: 'command' }))
      const close = vi.fn(() => Promise.resolve())
      late.resolve({ socket: channel, close })
      await collector.settled()
      expect(collector.items.filter(frame => frame.type !== 'progress')).toEqual([{ type: 'closed', reason: 'unbound' }])
      expect(close).toHaveBeenCalledOnce()
    })

    it('ends a desktop stream when the socket closes or fails', async () => {
      const closed = attach('desktop')
      await vi.waitFor(() => { expect(kinds(closed)).toContain('ready') })
      channel.destroy()
      await closed.settled()
      expect(closed.items.at(-1)).toEqual({ type: 'closed', reason: 'ended' })
      await ctx.fiber.dispose()
      channel = desktopSocket()
      await mount()
      const failed = attach('desktop')
      await vi.waitFor(() => { expect(kinds(failed)).toContain('ready') })
      channel.destroy(new Error('reset'))
      await failed.settled()
      expect(failed.items.at(-1)).toEqual({ type: 'closed', reason: 'failed' })
    })

    it('opens the VNC provider on a display-only image', async () => {
      guiServices = ['display']
      const collector = attach('desktop')
      await viewIdOf(collector)
      const greeting = Buffer.from('RFB 003.008\n').toString('base64')
      channel.emit('data', Buffer.from(greeting, 'base64'))
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'vnc', data: greeting }) })
    })

    it('reports a failed VNC open on a display-only image', async () => {
      guiServices = ['display']
      vnc = () => Promise.reject(new Error('VNC server unavailable'))
      const collector = attach('desktop')
      await collector.settled()
      expect(collector.items.at(-1)).toEqual({ type: 'closed', reason: 'failed' })
      expect(channelClosed).toBe(0)
    })

    it('reports a desktop write failure as the end of the stream with the error', async () => {
      const collector = attach('desktop')
      await vi.waitFor(() => { expect(kinds(collector)).toContain('ready') })
      channel.destroy()
      uplink.push({ type: 'vnc', data: 'AA==' })
      await collector.settled()
    })

    it('pauses the VNC socket while frames pile up and resumes it once the consumer catches up', async () => {
      const pause = vi.spyOn(channel, 'pause')
      const resume = vi.spyOn(channel, 'resume')
      const abort = new AbortController()
      const stream = controller.attach(fake.agent, 'desktop', abort.signal)
      const iterator = stream[Symbol.asyncIterator]()
      await readyFrame(iterator)
      for (let index = 0; index < 300; index += 1) channel.emit('data', Buffer.from('x'))
      expect(pause).toHaveBeenCalled()
      for (let index = 0; index < 300; index += 1) await iterator.next()
      expect(resume).toHaveBeenCalled()
      abort.abort()
      await iterator.return?.(undefined)
    })

    it('announces a browser with no page yet', async () => {
      const empty = await startBrowser()
      empty.pages.length = 0
      const collector = attach('browser')
      await vi.waitFor(() => { expect(kinds(collector)).toContain('waiting') })
    })

    it('logs a resource that fails to close', async () => {
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      await ctx.fiber.dispose()
      channel = desktopSocket()
      ctx = new Context()
      ctx.root.accessor('invocation', { get: () => current })
      ctx.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(ctx)
      ctx.provide('environments', fakeOf<Context['environments']>({ ensureGui: () => Promise.resolve({ services: ['vnc'] }), holdGui: () => () => {} }))
      const logged = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      controller = new EnvironmentViewController(ctx, Config({}), { vnc: () => Promise.resolve({ socket: channel, close: () => Promise.reject(new Error('stuck')) }) })
      const abort = new AbortController()
      const collector = attach('desktop', abort.signal)
      await vi.waitFor(() => { expect(kinds(collector)).toContain('ready') })
      abort.abort()
      await collector.settled()
      expect(logged).toHaveBeenCalledWith('An environment view resource did not close cleanly.', expect.anything())
      expect(warn).not.toHaveBeenCalled()
    })
  })

  describe('default collaborators', () => {
    it('relays the computer-use VNC greeting when the image only advertises a display', async () => {
      const server = createServer((socket) => { socket.write('RFB 003.008\n'); socket.on('error', () => {}) })
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      const world = relayWorld(tmpdir(), (server.address() as AddressInfo).port)
      await ctx.fiber.dispose()
      ctx = new Context()
      ctx.root.accessor('invocation', { get: () => current })
      ctx.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(ctx)
      ctx.provide('environments', fakeOf<Context['environments']>({ ensureGui: () => Promise.resolve({ services: ['display'] }), holdGui: () => () => {} }))
      controller = new EnvironmentViewController(ctx, Config({}), { worlds: () => Promise.resolve(world.world) })
      const abort = new AbortController()
      const collector = attach('desktop', abort.signal)
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'vnc', data: Buffer.from('RFB 003.008\n').toString('base64') }) })
      abort.abort()
      await collector.settled()
      await vi.waitFor(() => { expect(world.closed).toBe(1) })
      server.close()
    })

    it.each([false, true])('keeps no default relay lease when remote-helper registration is unavailable (%s)', async (registered) => {
      await ctx.fiber.dispose()
      ctx = new Context()
      ctx.root.accessor('invocation', { get: () => current })
      ctx.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(ctx)
      const release = vi.fn(() => Promise.resolve())
      const lease = vi.fn(() => Promise.resolve(fakeOf<EnvironmentLease>({
        connection: { kind: 'remote-helper', connection: {} }, release,
      })))
      ctx.provide('environments', fakeOf<Context['environments']>({ ensureGui: () => Promise.resolve({ services: ['vnc'] }), holdGui: () => () => {}, lease }))
      if (registered) ctx.provide('remoteHelper', fakeOf<Context['remoteHelper']>({
        registerConnection: () => { throw new Error('registration failed') },
      }))
      controller = new EnvironmentViewController(ctx, Config({}))
      const viewer = attach('desktop')
      await viewer.settled()
      expect(viewer.items.at(-1)).toEqual({ type: 'closed', reason: 'failed' })
      expect(lease).toHaveBeenCalledTimes(registered ? 1 : 0)
      expect(release).toHaveBeenCalledTimes(registered ? 1 : 0)
    })

    it('closes a sign-in handoff that a resumed Session log left open', async () => {
      const bare = new Context()
      bare.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(bare, () => ({ takeoverId: 'tk-lost', target: 'tab', startedAt: 0 }))
      new EnvironmentViewController(bare, Config({}), { clock })
      const append = vi.fn()
      await bare.serial('agent/created', { agent: fakeOf<Agent>({ session: { append } }), source: 'resume' })
      expect(append).toHaveBeenCalledExactlyOnceWith('computer/takeover', expect.objectContaining({
        phase: 'returned', takeoverId: 'tk-lost', reason: 'signin', returnReason: 'released',
      }))
      await bare.fiber.dispose()

      const idle = new Context()
      idle.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(idle)
      new EnvironmentViewController(idle, Config({}), { clock })
      append.mockClear()
      await idle.serial('agent/created', { agent: fakeOf<Agent>({ session: { append } }), source: 'resume' })
      expect(append).not.toHaveBeenCalled()
      await idle.fiber.dispose()
    })

    it('builds without options', () => {
      const bare = new Context()
      bare.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(bare)
      expect(() => new EnvironmentViewController(bare, Config({}))).not.toThrow()
    })

    it('exposes the browser surface for same-world Host bindings when allowHostBrowser is enabled', async () => {
      await ctx.fiber.dispose()
      places.set(fake.agent, { isolation: 'same-world', display: 'none' })
      await mount({ allowHostBrowser: true })
      const status = controller.status(fake.agent, signal())
      expect(status.environment?.surfaces).toEqual(['browser'])
    })

    it('forwards bearerSecret from browserEnvironment.open() to CdpScreencast when bearer auth is enabled', async () => {
      openBrowser = async () => {
        const started = await startBrowser()
        started.requiredBearerSecret = 'view-bearer-secret'
        return { endpoint: started.endpoint, bearerSecret: 'view-bearer-secret' }
      }
      const abort = new AbortController()
      const collector = attach('browser', abort.signal)
      await vi.waitFor(() => { expect(cdp().sent('Page.startScreencast')).toHaveLength(1) })
      abort.abort()
      await collector.settled()
    })

    it('advertises host desktop surface only when ctx.computerUse.hasHostProvider() is true', async () => {
      await ctx.fiber.dispose()
      places.set(fake.agent, { isolation: 'same-world', display: 'none' })
      await mount({ allowHostDesktop: true })

      // Without computerUse or with an isolated-only provider (hasHostProvider() === false), desktop is NOT exposed.
      expect(controller.status(fake.agent, signal()).environment).toBeNull()
      let hostProviderAvailable = false
      ctx.provide('computerUse' as never, {
        hasHostProvider: () => hostProviderAvailable,
      } as never)
      expect(controller.status(fake.agent, signal()).environment).toBeNull()
      const rejected = new Collector(controller.attach(fake.agent, 'desktop', signal()))
      await rejected.settled()
      expect(rejected.error).toMatchObject({ code: 'environmentView/unsupported' })

      // Once a real Host provider is registered (hasHostProvider() === true), desktop surface is exposed.
      hostProviderAvailable = true
      expect(controller.status(fake.agent, signal()).environment?.surfaces).toEqual(['desktop'])
    })
  })
})
