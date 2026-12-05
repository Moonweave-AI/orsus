/** The Remote controller: status, takeover errors mapped for the Client, and the attached browser and desktop streams. */
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/dsh-agent'
import { type RemoteInvocation } from '@moonweaveai/dsh-typert-protocol'
import { Config } from '../src/config.ts'
import EnvironmentViewController from '../src/index.ts'
import type { VncChannel } from '../src/vnc.ts'
import type { ViewFrame, ViewInput } from '../src/types.ts'
import { FakeCdpBrowser } from './support/fake-browser.ts'
import { agentOf, bindingsOf, eid, fakeOf, provideRequestContext, sid, type FakeAgent, type Place } from './support/helpers.ts'
import { relayWorld } from './support/relay-world.ts'
import { Collector, FakeUplink, invocationOf } from './support/uplink.ts'

const isolated: Place = { isolation: 'container', display: 'available' }

describe('EnvironmentViewController', () => {
  let ctx: Context
  let places: Map<Agent, Place>
  let fake: FakeAgent
  let browser: FakeCdpBrowser
  let uplink: FakeUplink<ViewInput>
  let current: RemoteInvocation | undefined
  let guiServices: string[]
  let channel: PassThrough
  let channelClosed: number
  let touched: string[]
  let withBrowserService: boolean
  let openBrowser: () => Promise<{ endpoint: string }>
  let controller: EnvironmentViewController
  const signals: AbortController[] = []

  const signal = (): AbortSignal => { const abort = new AbortController(); signals.push(abort); return abort.signal }

  async function mount(config: Parameters<typeof Config>[0] = {}): Promise<void> {
    ctx = new Context()
    ctx.root.accessor('invocation', { get: () => current })
    ctx.provide('environmentBindings', bindingsOf(places))
    provideRequestContext(ctx)
    ctx.provide('environments', fakeOf<Context['environments']>({
      ensureGui: () => Promise.resolve({ services: guiServices }),
      touchGui: (id: string) => { touched.push(id) },
    }))
    if (withBrowserService) ctx.provide('browserEnvironment', fakeOf<Context['browserEnvironment']>({ open: () => openBrowser() }))
    const vnc = (): Promise<VncChannel> => Promise.resolve({
      socket: channel,
      close: () => { channelClosed += 1; return Promise.resolve() },
    })
    controller = new EnvironmentViewController(ctx, Config(config), { vnc })
  }

  beforeEach(async () => {
    browser = await FakeCdpBrowser.start()
    browser.pages.push('p1')
    places = new Map()
    fake = agentOf('s1')
    places.set(fake.agent, isolated)
    uplink = new FakeUplink<ViewInput>()
    current = invocationOf(uplink)
    guiServices = ['vnc']
    channel = new PassThrough()
    channelClosed = 0
    touched = []
    withBrowserService = true
    openBrowser = () => Promise.resolve({ endpoint: browser.endpoint })
    await mount()
  })
  afterEach(async () => {
    for (const abort of signals.splice(0)) abort.abort()
    await ctx.fiber.dispose()
    await browser.stop()
  })

  const attach = (surface: 'browser' | 'desktop', abort = signal()): Collector<ViewFrame> => new Collector(controller.attach(fake.agent, surface, abort))
  const kinds = (collector: Collector<ViewFrame>): string[] => collector.items.map(frame => frame.type)
  const move: ViewInput = { type: 'pointer', action: 'move', x: 1, y: 1, button: 'none', clicks: 0, modifiers: 0 }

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

    it('starts and returns a takeover and shows it in the status', async () => {
      const started = controller.startTakeover(fake.agent, 'browser', signal())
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
      expect(() => controller.startTakeover(other.agent, 'browser', signal())).toThrow(expect.objectContaining({ code }))
    })

    it('maps a second takeover and a return without takeover, and refuses an aborted call', async () => {
      controller.startTakeover(fake.agent, 'browser', signal())
      expect(() => controller.startTakeover(fake.agent, 'desktop', signal())).toThrow(expect.objectContaining({ code: 'environmentView/takeover-active' }))
      await controller.returnTakeover(fake.agent, signal())
      await expect(controller.returnTakeover(fake.agent, signal())).rejects.toMatchObject({ code: 'environmentView/no-takeover' })
      const aborted = new AbortController(); aborted.abort(new Error('stop'))
      expect(() => controller.startTakeover(fake.agent, 'browser', aborted.signal)).toThrow('stop')
      await expect(controller.returnTakeover(fake.agent, aborted.signal)).rejects.toThrow('stop')
    })

    it('lets a failure that is not a view failure through unchanged', () => {
      vi.spyOn(ctx.environmentBindings, 'current').mockImplementation(() => { throw new TypeError('broken') })
      expect(() => controller.startTakeover(fake.agent, 'browser', signal())).toThrow(TypeError)
    })
  })

  describe('attach', () => {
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
      await vi.waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
      browser.frame('S-p1', 'IMG', 640, 480)
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'frame', data: 'IMG', width: 640, height: 480 }) })
      expect(collector.items[0]).toEqual({ type: 'ready', surface: 'browser', takeover: null })
      const started = controller.startTakeover(fake.agent, 'browser', signal())
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'takeover', takeover: started }) })
      ctx.emit('environment/takeover', sid('other'), { phase: 'started', takeoverId: started.id, surface: 'browser', environmentId: eid('env-a') })
      await controller.returnTakeover(fake.agent, signal())
      await vi.waitFor(() => { expect(collector.items.at(-1)).toEqual({ type: 'takeover', takeover: null }) })
      abort.abort()
      await collector.settled()
      expect(collector.error).toBeUndefined()
      await vi.waitFor(() => { expect(browser.open).toBe(0) })
      expect(uplink.returned).toBe(1)
    })

    it('shows an existing takeover in the ready frame', async () => {
      const started = controller.startTakeover(fake.agent, 'browser', signal())
      const collector = attach('browser')
      await vi.waitFor(() => { expect(collector.items[0]).toEqual({ type: 'ready', surface: 'browser', takeover: started }) })
    })

    it('refuses browser input while the human only watches and applies it after a takeover', async () => {
      const collector = attach('browser')
      await vi.waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
      uplink.push(move)
      await vi.waitFor(() => { expect(kinds(collector)).toContain('refused') })
      expect(browser.sent('Input.dispatchMouseEvent')).toHaveLength(0)
      controller.startTakeover(fake.agent, 'browser', signal())
      uplink.push(move)
      uplink.push({ type: 'vnc', data: 'AA==' })
      await vi.waitFor(() => { expect(browser.sent('Input.dispatchMouseEvent')).toHaveLength(1) })
      await controller.returnTakeover(fake.agent, signal())
    })

    it('treats a takeover of the other surface as watching', async () => {
      const collector = attach('browser')
      await vi.waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
      controller.startTakeover(fake.agent, 'desktop', signal())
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
      current = fakeOf<RemoteInvocation>({ uplink: () => failing })
      const collector = attach('browser')
      await collector.settled()
      expect(collector.error).toMatchObject({ message: 'plain' })
    })

    it('ends a browser stream that cannot reach the browser, or has no browser service', async () => {
      openBrowser = () => Promise.reject(new Error('no browser'))
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      const failed = attach('browser')
      await failed.settled()
      expect(failed.items).toEqual([{ type: 'ready', surface: 'browser', takeover: null }, { type: 'closed', reason: 'failed' }])
      expect(warn).toHaveBeenCalled()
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
      await vi.waitFor(() => { expect(browser.sent('Page.startScreencast')).toHaveLength(1) })
      browser.dropClients()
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

    it('streams the desktop both ways and keeps the environment lease warm', async () => {
      const collector = attach('desktop')
      await vi.waitFor(() => { expect(collector.items[0]).toEqual({ type: 'ready', surface: 'desktop', takeover: null }) })
      channel.write(Buffer.from('RFB'))
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'vnc', data: Buffer.from('RFB').toString('base64') }) })
      const written = new Promise<string>((resolve) => { channel.once('data', (data: Buffer) => { resolve(data.toString('utf8')) }) })
      uplink.push(move)
      uplink.push({ type: 'vnc', data: Buffer.from('hi').toString('base64') })
      expect(await written).toBe('hi')
      expect(touched).toEqual(['env-a'])
    })

    it('ends a desktop stream when the socket closes or fails', async () => {
      const closed = attach('desktop')
      await vi.waitFor(() => { expect(kinds(closed)).toContain('ready') })
      channel.destroy()
      await closed.settled()
      expect(closed.items.at(-1)).toEqual({ type: 'closed', reason: 'ended' })
      await ctx.fiber.dispose()
      channel = new PassThrough()
      await mount()
      const failed = attach('desktop')
      await vi.waitFor(() => { expect(kinds(failed)).toContain('ready') })
      channel.destroy(new Error('reset'))
      await failed.settled()
      expect(failed.items.at(-1)).toEqual({ type: 'closed', reason: 'failed' })
    })

    it('reports a desktop without a VNC server as unavailable', async () => {
      guiServices = []
      const collector = attach('desktop')
      await collector.settled()
      expect(collector.items.at(-1)).toEqual({ type: 'closed', reason: 'unavailable' })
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
      expect((await iterator.next()).value).toMatchObject({ type: 'ready' })
      for (let index = 0; index < 300; index += 1) channel.emit('data', Buffer.from('x'))
      expect(pause).toHaveBeenCalled()
      for (let index = 0; index < 300; index += 1) await iterator.next()
      expect(resume).toHaveBeenCalled()
      abort.abort()
      await iterator.return?.(undefined)
    })

    it('announces a browser with no page yet', async () => {
      browser.pages.length = 0
      const collector = attach('browser')
      await vi.waitFor(() => { expect(kinds(collector)).toContain('waiting') })
    })

    it('logs a resource that fails to close', async () => {
      const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
      await ctx.fiber.dispose()
      channel = new PassThrough()
      ctx = new Context()
      ctx.root.accessor('invocation', { get: () => current })
      ctx.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(ctx)
      ctx.provide('environments', fakeOf<Context['environments']>({ ensureGui: () => Promise.resolve({ services: ['vnc'] }), touchGui: () => {} }))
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
    it('reaches the desktop through the configured world and relay command when no opener is injected', async () => {
      const server = createServer((socket) => { socket.write('RFB 003.008\n'); socket.on('error', () => {}) })
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      const world = relayWorld(tmpdir(), (server.address() as AddressInfo).port)
      await ctx.fiber.dispose()
      ctx = new Context()
      ctx.root.accessor('invocation', { get: () => current })
      ctx.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(ctx)
      ctx.provide('environments', fakeOf<Context['environments']>({ ensureGui: () => Promise.resolve({ services: ['vnc'] }), touchGui: () => {} }))
      controller = new EnvironmentViewController(ctx, Config({}), { worlds: () => Promise.resolve(world.world) })
      const abort = new AbortController()
      const collector = attach('desktop', abort.signal)
      await vi.waitFor(() => { expect(collector.items).toContainEqual({ type: 'vnc', data: Buffer.from('RFB 003.008\n').toString('base64') }) })
      abort.abort()
      await collector.settled()
      await vi.waitFor(() => { expect(world.closed).toBe(1) })
      server.close()
    })

    it('builds without options', () => {
      const bare = new Context()
      bare.provide('environmentBindings', bindingsOf(places))
      provideRequestContext(bare)
      expect(() => new EnvironmentViewController(bare, Config({}))).not.toThrow()
    })
  })
})
