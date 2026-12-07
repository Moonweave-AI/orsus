/**
 * `look` targets served by other services: a URL through the Agent's environment browser endpoint (a scripted DevTools server)
 * and a window through the `cua` tool of the mounted computer-use provider.
 */

import { createServer as createHttpServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { AttachmentError } from '@moonweaveai/cantilune-attachment'
import LocalAttachmentStore from '@moonweaveai/cantilune-attachment-local'
import ComputerUseRegistry from '@moonweaveai/cantilune-computer-use'
import { ComputerUseProviderName } from '@moonweaveai/cantilune-computer-use/brand'
import type { BrowserEnvironmentService, BrowserReady } from '@moonweaveai/cantilune-experimental-browser-use-env'
import LlmRuntime, { ToolCallId } from '@moonweaveai/cantilune-llm'
import SessionStore, { SessionId } from '@moonweaveai/cantilune-session'
import SessionProjectionRegistry from '@moonweaveai/cantilune-session-projection'
import SystemPrompt from '@moonweaveai/cantilune-system-prompt'
import ToolRuntime from '@moonweaveai/cantilune-tools'
import type { ToolExecutionToken } from '@moonweaveai/cantilune-tools'
import { RenderError, RenderServiceImpl, resolveSettings } from '../src/index.ts'
import type { Config, LookRequest, LookScope } from '../src/index.ts'
import { captureUrl } from '../src/look-url.ts'
import { fakeBrowser, solid } from './look-support.ts'
import type { BrowserScript, FakeBrowser } from './look-support.ts'
import { createEnvironment, mountEnvironmentBinding, WORKSPACE } from './support.ts'

let home: string
let cleanup: (() => Promise<void>)[] = []
const AGENT = { id: SessionId('agent-1') } satisfies Partial<Agent> as Agent
const READY = {} as BrowserReady

beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'dsh-look-remote-')) })
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanup.reverse()) await close()
  cleanup = []
  await rm(home, { recursive: true, force: true })
})

async function boot(config: Config = {}) {
  const environment = createEnvironment(() => ({}))
  const { ctx } = environment
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  void new LocalAttachmentStore(ctx, { dshHome: home })
  const service = new RenderServiceImpl(ctx, resolveSettings({ look: { settleMs: 1, ...config.look }, graceMs: config.graceMs }))
  service.registerWorld({ world: () => Promise.resolve({ fs: environment.fs, subprocess: environment.processes, workspace: WORKSPACE }) })
  cleanup.push(async () => { await service.dispose(); await ctx.fiber.dispose() })
  const failure = async (request: LookRequest, scope: Partial<Pick<LookScope, 'agent' | 'execution'>> = {}): Promise<RenderError> => {
    const error = await service.look(request, { agent: AGENT, signal: new AbortController().signal, execution: undefined, ...scope })
      .then(() => undefined, (cause: unknown) => cause)
    expect(error).toBeInstanceOf(RenderError)
    return error as RenderError
  }
  return { ...environment, service, failure }
}

/** Mount the browser service over a scripted endpoint. */
function mountBrowser(ctx: Awaited<ReturnType<typeof boot>>['ctx'], browser: FakeBrowser, seen: Agent[] = []): void {
  const service: BrowserEnvironmentService = {
    open: () => Promise.reject(new Error('look uses run()')),
    run: (agent, signal, operation) => {
      seen.push(agent)
      return operation({ endpoint: browser.endpoint, ready: () => Promise.resolve(READY) }, signal)
    },
  }
  ctx.provide('browserEnvironment', service)
}

async function withBrowser(script: BrowserScript, config: Config = {}) {
  const fixture = await boot(config)
  const browser = await fakeBrowser(script)
  cleanup.push(() => browser.close())
  const seen: Agent[] = []
  mountBrowser(fixture.ctx, browser, seen)
  return { ...fixture, browser, seen }
}

describe('URL targets', () => {
  it('opens the page in the Agent\'s browser at the configured viewport and returns its screenshot', async () => {
    const { service, browser, seen } = await withBrowser(
      { screenshot: await solid(64, 32) },
      { look: { viewport: { width: 640, height: 480 } } },
    )
    const result = await service.look({ target: 'https://example.test/report?token=secret#top' }, { agent: AGENT, signal: new AbortController().signal })
    expect(result).toMatchObject({ kind: 'url', target: 'https://example.test/report', fullWidth: 64, fullHeight: 32, image: { name: 'example.test.png' } })
    expect(seen).toEqual([AGENT])
    await vi.waitFor(() => { expect(browser.sockets.size).toBe(0) })
    expect(browser.commands.map(command => command.method)).toEqual([
      'Target.createTarget', 'Target.attachToTarget', 'Page.enable', 'Emulation.setDeviceMetricsOverride', 'Page.navigate',
      'Page.captureScreenshot', 'Target.closeTarget',
    ])
    expect(browser.commands.find(command => command.method === 'Emulation.setDeviceMetricsOverride')?.params).toMatchObject({ width: 640, height: 480 })
    expect(browser.commands.find(command => command.method === 'Page.navigate')).toMatchObject({
      params: { url: 'https://example.test/report?token=secret#top' }, sessionId: 'session-1',
    })
    expect(browser.commands.at(-1)).toMatchObject({ method: 'Target.closeTarget', params: { targetId: 'page-1' } })
  })

  it('crops and scales the screenshot like any other image', async () => {
    const { service } = await withBrowser({ screenshot: await solid(64, 32) })
    const result = await service.look({ target: 'http://localhost/x', crop: { x: 0, y: 0, width: 32, height: 32 }, size: 16 }, { agent: AGENT, signal: new AbortController().signal })
    expect(result).toMatchObject({ cropped: true, fullWidth: 64, image: { width: 16, height: 16, name: 'localhost.png' } })
  })

  it('is refused with a typed error when no browser runtime is mounted', async () => {
    const { failure } = await boot()
    const error = await failure({ target: 'https://example.test/' })
    expect(error.code).toBe('LOOK_SERVICE_UNAVAILABLE')
    expect(error.message).toContain('dsh-experimental-browser-use-env')
    expect(error.message).toContain('not mounted')
  })

  it('needs the calling Agent', async () => {
    const { failure } = await withBrowser({ screenshot: await solid(8, 8) })
    expect((await failure({ target: 'https://example.test/' }, { agent: undefined })).code).toBe('LOOK_SERVICE_UNAVAILABLE')
  })

  it('reports an Agent without an isolated environment and other browser failures without their detail', async () => {
    const { failure, ctx } = await boot()
    let current = 'BROWSER_ENV_NOT_BOUND'
    ctx.provide('browserEnvironment', {
      open: () => Promise.reject(new Error('unused')),
      run: () => Promise.reject(Object.assign(new Error('Agent a-1 failed at /host/path'), { name: 'BrowserEnvironmentError', code: current })),
    } satisfies BrowserEnvironmentService)
    const refuse = (code: string): void => { current = code }
    refuse('BROWSER_ENV_NOT_BOUND')
    expect((await failure({ target: 'https://example.test/' })).code).toBe('LOOK_SERVICE_UNAVAILABLE')
    refuse('BROWSER_ENV_UNSUPPORTED')
    const unsupported = await failure({ target: 'https://example.test/' })
    expect(unsupported.code).toBe('LOOK_SERVICE_UNAVAILABLE')
    expect(unsupported.message).not.toContain('/host/path')
    refuse('BROWSER_ENV_START')
    const started = await failure({ target: 'https://example.test/' })
    expect(started).toMatchObject({ code: 'LOOK_CAPTURE_FAILED', message: 'the environment browser is not available (BROWSER_ENV_START)' })
  })

  it('passes a failure that is not a browser failure through', async () => {
    const { ctx, service } = await boot()
    const run: BrowserEnvironmentService['run'] = () => Promise.reject(new TypeError('unexpected'))
    ctx.provide('browserEnvironment', { open: () => Promise.reject(new Error('unused')), run })
    await expect(service.look({ target: 'https://example.test/' }, { agent: AGENT, signal: new AbortController().signal })).rejects.toThrow(TypeError)
  })

  it('reports a page that cannot load', async () => {
    const { failure } = await withBrowser({ screenshot: await solid(8, 8), navigateError: 'net::ERR_NAME_NOT_RESOLVED' })
    const error = await failure({ target: 'https://nowhere.invalid/' })
    expect(error.code).toBe('LOOK_CAPTURE_FAILED')
    expect(error.message).toContain('net::ERR_NAME_NOT_RESOLVED')
  })

  it('reports browser commands that fail, with or without a message', async () => {
    const refused = await withBrowser({ screenshot: await solid(8, 8), metricsError: 'metrics refused' })
    expect((await refused.failure({ target: 'https://example.test/' })).message).toContain('metrics refused')
    const silent = await withBrowser({ screenshot: await solid(8, 8), silentError: true })
    expect((await silent.failure({ target: 'https://example.test/' })).message).toContain('refused the command')
  })

  it('reports a browser that answers without the fields it must send', async () => {
    const noAddress = await withBrowser({ screenshot: await solid(8, 8), noAddress: true })
    expect((await noAddress.failure({ target: 'https://example.test/' })).message).toContain('no debugging address')
    const noTarget = await withBrowser({ screenshot: await solid(8, 8), noTarget: true })
    expect((await noTarget.failure({ target: 'https://example.test/' })).message).toContain('no page id')
  })

  it('reports an endpoint that is not listening, without naming it', async () => {
    const { ctx, failure } = await boot()
    const browser = await fakeBrowser({ screenshot: await solid(8, 8) })
    const { endpoint } = browser
    await browser.close()
    mountBrowser(ctx, { ...browser, endpoint })
    const error = await failure({ target: 'https://example.test/' })
    expect(error.code).toBe('LOOK_CAPTURE_FAILED')
    expect(error.message).not.toContain(endpoint)
  })

  it('reports a connection the browser drops or fills with garbage', async () => {
    const dropped = await withBrowser({ screenshot: await solid(8, 8), dropOnScreenshot: true })
    expect((await dropped.failure({ target: 'https://example.test/' })).code).toBe('LOOK_CAPTURE_FAILED')
    const garbage = await withBrowser({ screenshot: await solid(8, 8), garbage: true, noLoad: true })
    expect((await garbage.failure({ target: 'https://example.test/' })).code).toBe('LOOK_CAPTURE_FAILED')
  })

  it('reports a debugging address the client cannot open', async () => {
    const fixture = await boot()
    const browser = await fakeBrowser({ screenshot: await solid(8, 8) })
    cleanup.push(() => browser.close())
    const bad = createHttpServer((_request, response) => { response.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:1/x' })) })
    await new Promise<void>((resolve) => { bad.listen(0, '127.0.0.1', resolve) })
    cleanup.push(() => new Promise<void>((resolve) => { bad.close(() => { resolve() }); bad.closeAllConnections() }))
    const address = bad.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    mountBrowser(fixture.ctx, { ...browser, endpoint: `http://127.0.0.1:${port}` })
    expect((await fixture.failure({ target: 'https://example.test/' })).message).toContain('could not open')
  })

  it('stops waiting for the page after the configured time and closes the page', async () => {
    const { failure, browser } = await withBrowser({ screenshot: await solid(8, 8), noLoad: true }, { look: { timeoutMs: 300 } })
    expect((await failure({ target: 'https://example.test/' })).code).toBe('RENDER_TIMEOUT')
    await vi.waitFor(() => { expect(browser.sockets.size).toBe(0) })
  })

  it('gives up on a page close the browser never answers, after the grace period', async () => {
    const { failure, browser } = await withBrowser({ screenshot: await solid(8, 8), ignoreClose: true, navigateError: 'net::ERR_FAILED' }, { graceMs: 50 })
    expect((await failure({ target: 'https://example.test/' })).code).toBe('LOOK_CAPTURE_FAILED')
    expect(browser.commands.at(-1)?.method).toBe('Target.closeTarget')
    await vi.waitFor(() => { expect(browser.sockets.size).toBe(0) })
  })

  it.each(['refused', 'unconfirmed', 'no reply'] as const)('rejects a screenshot when the tab close is %s', async (close) => {
    const commands: string[] = []
    const screenshot = Buffer.from(await solid(8, 8)).toString('base64')
    class ScriptedSocket extends EventTarget {
      static OPEN = 1
      readyState = ScriptedSocket.OPEN
      constructor() {
        super()
        queueMicrotask(() => { this.dispatchEvent(new Event('open')) })
      }
      send(frame: string): void {
        const { method, id } = JSON.parse(frame) as { method: string; id: number }
        commands.push(method)
        if (method === 'Target.closeTarget' && close === 'no reply') return
        const replies: Record<string, object> = {
          'Target.createTarget': { targetId: 'page' },
          'Target.attachToTarget': { sessionId: 'session' },
          'Page.captureScreenshot': { data: screenshot },
          'Target.closeTarget': { success: false },
        }
        const reply = method === 'Target.closeTarget' && close === 'refused'
          ? { id, error: { message: 'close was refused' } }
          : { id, result: replies[method] ?? {} }
        queueMicrotask(() => {
          this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(reply) }))
          if (method === 'Page.navigate') this.dispatchEvent(new MessageEvent('message', { data: '{"method":"Page.loadEventFired"}' }))
        })
      }
      close(): void {
        this.readyState = 3
        this.dispatchEvent(new Event('close'))
      }
    }
    vi.stubGlobal('WebSocket', ScriptedSocket)
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ webSocketDebuggerUrl: 'ws://browser.invalid' })))
    try {
      await expect(captureUrl({
        endpoint: 'http://browser.invalid', url: 'https://page.invalid', width: 8, height: 8, settleMs: 1, closeMs: 10,
        signal: new AbortController().signal,
      })).rejects.toMatchObject({ code: 'LOOK_CAPTURE_FAILED', message: expect.stringContaining('could not confirm the screenshot tab was closed') as string })
      expect(commands.slice(-2)).toEqual(['Page.captureScreenshot', 'Target.closeTarget'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rejects with the abort reason when the caller aborts while the page loads', async () => {
    const { service, browser } = await withBrowser({ screenshot: await solid(8, 8), noLoad: true })
    const control = new AbortController()
    const pending = service.look({ target: 'https://example.test/' }, { agent: AGENT, signal: control.signal })
    await vi.waitFor(() => { expect(browser.commands.some(command => command.method === 'Page.navigate')).toBe(true) })
    control.abort(new Error('stop'))
    await expect(pending).rejects.toThrow('stop')
  })

  it('stops before connecting when the caller already aborted', async () => {
    const { service } = await withBrowser({ screenshot: await solid(8, 8) })
    const control = new AbortController()
    control.abort(new Error('already'))
    await expect(service.look({ target: 'https://example.test/' }, { agent: AGENT, signal: control.signal })).rejects.toThrow('already')
  })

  it('stops while connecting when the caller aborts at once', async () => {
    const { service } = await withBrowser({ screenshot: await solid(8, 8) })
    const control = new AbortController()
    const pending = service.look({ target: 'https://example.test/' }, { agent: AGENT, signal: control.signal })
    queueMicrotask(() => { control.abort(new Error('early')) })
    await expect(pending).rejects.toThrow('early')
  })
})

const TOKEN = Symbol('token') as ToolExecutionToken
const EXECUTION = { callId: ToolCallId('look-1'), rootCallId: ToolCallId('look-1'), token: TOKEN } satisfies LookScope['execution']

describe('window targets', () => {
  type Reply = 'image' | 'text' | 'error'

  /** Mount a computer-use provider whose `cua` tool answers every call the way `reply` says. */
  async function withDesktop(reply: Reply = 'image', mounted = true, provider = 'dsh-computer-use-env', bound = true) {
    const fixture = await boot()
    const { ctx } = fixture
    const shot = await ctx.attachments.saveImage({ data: await solid(60, 30), mediaType: 'image/png', name: 'window.png' })
    const calls: { arguments: unknown; parent: unknown; callId: string; agent: unknown }[] = []
    if (mounted) {
      if (bound) mountEnvironmentBinding(ctx, AGENT, WORKSPACE)
      await ctx.plugin(ComputerUseRegistry)
      ctx.computerUse.register(ComputerUseProviderName(provider))
      ctx.tools.register({
        name: 'cua',
        description: 'Drive the desktop.',
        parameters: { type: 'object', properties: { method: { type: 'string' }, params: { type: 'object' } } },
        output: {
          schema: {},
          render: () => reply === 'image' ? [{ type: 'text', text: '{"windowId":3}' }, { type: 'image', attachment: shot }] : [{ type: 'text', text: '{"windowId":3}' }],
        },
        execute: (args, exec) => {
          calls.push({ arguments: args, parent: exec.parent, callId: exec.callId, agent: exec.agent })
          return reply === 'error' ? Promise.reject(new Error('STALE_APP')) : Promise.resolve({})
        },
      })
    }
    return { ...fixture, calls, shot }
  }

  it('captures the window through the cua tool as a nested call of the look call', async () => {
    const { service, calls, shot } = await withDesktop()
    const result = await service.look({ target: 'window:app-7#3' }, { agent: AGENT, signal: new AbortController().signal, execution: EXECUTION })
    expect(result).toMatchObject({ kind: 'window', target: 'window:app-7#3', fullWidth: 60, fullHeight: 30, image: { width: 60, height: 30, name: 'window-3.png' } })
    expect(result.image.attachmentId).not.toBe('')
    expect(calls).toEqual([{ arguments: { method: 'screenshot', params: { appHandle: 'app-7', windowId: 3 } }, parent: TOKEN, callId: 'look-1:look', agent: AGENT }])
    expect(shot.width).toBe(60)
  })

  it('crops and scales the capture', async () => {
    const { service } = await withDesktop()
    const result = await service.look({ target: 'window:app-7#3', crop: { x: 0, y: 0, width: 30, height: 30 }, size: 15 }, { agent: AGENT, signal: new AbortController().signal, execution: EXECUTION })
    expect(result).toMatchObject({ cropped: true, image: { width: 15, height: 15 } })
  })

  it('refuses the Host desktop provider for an isolated Agent without dispatching a capture', async () => {
    const { calls, failure } = await withDesktop('image', true, 'dsh-cua')
    expect((await failure({ target: 'window:app-7#3' }, { execution: EXECUTION })).code).toBe('LOOK_SERVICE_UNAVAILABLE')
    expect(calls).toEqual([])
  })

  it('refuses to dispatch an environment desktop capture with no live binding', async () => {
    const { calls, failure } = await withDesktop('image', true, 'dsh-computer-use-env', false)
    expect((await failure({ target: 'window:app-7#3' }, { execution: EXECUTION })).code).toBe('LOOK_SERVICE_UNAVAILABLE')
    expect(calls).toEqual([])
  })

  it('is refused with a typed error when no computer-use provider is mounted', async () => {
    const { failure } = await withDesktop('image', false)
    const error = await failure({ target: 'window:app-7#3' }, { execution: EXECUTION })
    expect(error.code).toBe('LOOK_SERVICE_UNAVAILABLE')
    expect(error.message).toContain('computer-use')
    expect(error.message).toContain('not mounted')
  })

  it('is refused when the provider is mounted but its cua tool is not', async () => {
    const { failure, ctx } = await withDesktop('image', false)
    await ctx.plugin(ComputerUseRegistry)
    expect((await failure({ target: 'window:app-7#3' }, { execution: EXECUTION })).code).toBe('LOOK_SERVICE_UNAVAILABLE')
    ctx.computerUse.register(ComputerUseProviderName('dsh-computer-use-env'))
    expect((await failure({ target: 'window:app-7#3' }, { execution: EXECUTION })).code).toBe('LOOK_SERVICE_UNAVAILABLE')
  })

  it('must run inside the tool call of an Agent', async () => {
    const { failure } = await withDesktop()
    expect((await failure({ target: 'window:app-7#3' }, { agent: undefined })).code).toBe('LOOK_SERVICE_UNAVAILABLE')
    expect((await failure({ target: 'window:app-7#3' })).code).toBe('LOOK_SERVICE_UNAVAILABLE')
  })

  it('reports a capture the desktop refuses or that carries no image, without the desktop\'s own message', async () => {
    const refused = await withDesktop('error')
    const error = await refused.failure({ target: 'window:app-7#3' }, { execution: EXECUTION })
    expect(error.code).toBe('LOOK_CAPTURE_FAILED')
    expect(error.message).not.toContain('STALE_APP')
    expect(error.message).toContain('list the windows again')
    const text = await withDesktop('text')
    expect((await text.failure({ target: 'window:app-7#3' }, { execution: EXECUTION })).code).toBe('LOOK_CAPTURE_FAILED')
  })

  it('reports a capture the attachment store cannot read back', async () => {
    const { failure, ctx } = await withDesktop()
    vi.spyOn(ctx.attachments, 'readImageRequest').mockRejectedValue(new AttachmentError('gone', 'ATTACHMENT_PROJECTION_UNSUPPORTED'))
    expect((await failure({ target: 'window:app-7#3' }, { execution: EXECUTION })).code).toBe('LOOK_CAPTURE_FAILED')
  })
})

describe('captureUrl', () => {
  async function stalledOpening(): Promise<Parameters<typeof captureUrl>[0]['endpoint']> {
    const held = new Set<Socket>()
    const silent = createNetServer((socket) => { held.add(socket) })
    await new Promise<void>((resolve) => { silent.listen(0, '127.0.0.1', resolve) })
    const silentPort = (silent.address() as AddressInfo).port
    const discovery = createHttpServer((_request, response) => {
      response.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${silentPort}/x` }))
    })
    await new Promise<void>((resolve) => { discovery.listen(0, '127.0.0.1', resolve) })
    cleanup.push(() => new Promise<void>((resolve) => {
      silent.close(() => { resolve() })
      for (const socket of held) socket.destroy()
    }))
    cleanup.push(() => new Promise<void>((resolve) => {
      discovery.close(() => { resolve() })
      discovery.closeAllConnections()
    }))
    return `http://127.0.0.1:${(discovery.address() as AddressInfo).port}`
  }

  const capture = (endpoint: string, signal: AbortSignal) => captureUrl({
    endpoint, url: 'https://example.test/', width: 10, height: 10, settleMs: 1, closeMs: 10, signal,
  })

  it('stops while the browser connection is still opening when the caller aborts', async () => {
    const control = new AbortController()
    const pending = capture(await stalledOpening(), control.signal)
    setTimeout(() => { control.abort(new Error('stop connecting')) }, 100)
    await expect(pending).rejects.toThrow('stop connecting')
  })

  it('rejects with a plain abort reason as given', async () => {
    const control = new AbortController()
    const pending = capture(await stalledOpening(), control.signal)
    setTimeout(() => { control.abort('plain reason') }, 100)
    await expect(pending).rejects.toBe('plain reason')
  })
})
