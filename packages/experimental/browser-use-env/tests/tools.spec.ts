import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import type { Session, SessionEvent } from '@moonweaveai/orsus-session'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { ToolRuntime, type ToolRunContext } from '@moonweaveai/orsus-tools'
import { WebSocketServer } from 'ws'
import type { BrowserEnvironmentService } from '../src/index.ts'
import { pageSignIn } from '../src/signin.ts'
import { BROWSER_ENV_PLUGIN, markBrowserTargets, registerBrowserTools } from '../src/tools.ts'

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

async function startFakeGateway(): Promise<{
  readonly endpoint: string
  readonly bearerSecret: string
  readonly methods: string[]
  readonly close: () => Promise<void>
}> {
  const bearerSecret = 'test-secret-token'
  const methods: string[] = []
  const server: Server = createServer()
  const wss = new WebSocketServer({ noServer: true })

  let port = 0
  server.on('request', (req, res) => {
    if (req.headers.authorization !== `Bearer ${bearerSecret}`) {
      res.writeHead(401).end()
      return
    }
    if (req.url === '/tok/json/version') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/tok` }))
      return
    }
    res.writeHead(404).end()
  })

  server.on('upgrade', (req, socket, head) => {
    if (req.headers.authorization !== `Bearer ${bearerSecret}`) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let currentUrl = 'about:blank'
      ws.on('message', (raw) => {
        const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : Buffer.concat(Array.isArray(raw) ? raw : [Buffer.from(raw)]).toString('utf8')
        const msg = JSON.parse(text) as {
          readonly id: number
          readonly method: string
          readonly params?: Record<string, unknown>
          readonly sessionId?: string
        }
        methods.push(msg.method)
        if (msg.method === 'Target.getTargets') {
          ws.send(JSON.stringify({ id: msg.id, result: { targetInfos: [] } }))
        } else if (msg.method === 'Target.createTarget') {
          ws.send(JSON.stringify({ id: msg.id, result: { targetId: 'page-1' } }))
        } else if (msg.method === 'Target.attachToTarget') {
          ws.send(JSON.stringify({ id: msg.id, result: { sessionId: 'sess-1' } }))
        } else if (msg.method === 'Page.navigate') {
          const nextUrl = msg.params?.['url']
          if (typeof nextUrl === 'string') currentUrl = nextUrl
          ws.send(JSON.stringify({ id: msg.id, result: { frameId: 'f1' } }))
        } else if (msg.method === 'Runtime.evaluate') {
          const expression = String(msg.params?.['expression'])
          ws.send(JSON.stringify({
            id: msg.id,
            result: {
              result: {
                value: expression.includes('#missing') ? null : expression.includes('#forged') ? ['10', 20, 40, 8, 1280, 900]
                  : expression.includes('getBoundingClientRect') ? [10, 20, 40, 8, 1280, 900]
                    : expression.includes('window.innerWidth') ? { x: 640, y: 450 }
                      : expression.includes('window.scrollX') ? { scrollX: 0, scrollY: 400, clientHeight: 900, scrollHeight: 2400 }
                        : expression.includes('input[type=password]') ? currentUrl.endsWith('/login')
                          : JSON.stringify({ url: currentUrl, title: 'Example Page', text: 'Hello live browser' }),
              },
            },
          }))
        } else {
          ws.send(JSON.stringify({ id: msg.id, result: {} }))
        }
      })
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
  return {
    endpoint: `http://127.0.0.1:${port}/tok`,
    bearerSecret,
    methods,
    close: async () => {
      wss.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    },
  }
}

describe('registerBrowserTools', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const stop of cleanups.splice(0).reverse()) await stop()
  })

  it('registers attested browser tools after ctx.tools mounts and executes CDP navigation via /json/version', async () => {
    const gateway = await startFakeGateway()
    cleanups.push(gateway.close)

    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })

    const envId = brandString<EnvironmentId>('env-1')
    const service: BrowserEnvironmentService = {
      open: async () => ({ endpoint: gateway.endpoint, bearerSecret: gateway.bearerSecret, ready: async () => ({ environmentId: envId, contextId: 'ctx-1' }) }),
      run: async (_agent, signal, operation) => operation(
        { endpoint: gateway.endpoint, bearerSecret: gateway.bearerSecret, ready: async () => ({ environmentId: envId, contextId: 'ctx-1' }) },
        signal,
      ),
    }

    // Call registerBrowserTools BEFORE mounting ToolRuntime to verify deferred ctx.inject(['tools']).
    registerBrowserTools(ctx, service)
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 50,
      section: () => () => {},
      tools: () => () => {},
    }))
    await ctx.plugin(ToolRuntime)

    const navDef = ctx.tools.get('browser_navigate')
    const snapDef = ctx.tools.get('browser_snapshot')
    expect(navDef).toBeDefined()
    expect(snapDef).toBeDefined()
    if (navDef === undefined || snapDef === undefined) throw new Error('expected browser tools to be registered')
    expect(ctx.tools.attestedEffect(navDef)).toEqual({ plugin: BROWSER_ENV_PLUGIN, effect: 'write', intrinsic: false })
    expect(ctx.tools.attestedEffect(snapDef)).toEqual({ plugin: BROWSER_ENV_PLUGIN, effect: 'read', intrinsic: false })

    const fakeAgent = { id: brandString<SessionId>('s-browser-1') } as Agent
    const result = await navDef.execute({ url: 'https://example.com' }, {
      callId: 'c1',
      signal: new AbortController().signal,
      agent: fakeAgent,
    } as Parameters<typeof navDef.execute>[1])

    expect(result).toEqual({
      summary: 'URL: https://example.com\nTitle: Example Page\n\nHello live browser',
    })
    expect(gateway.methods).toEqual([
      'Target.getTargets',
      'Target.createTarget',
      'Target.attachToTarget',
      'Page.enable',
      'Runtime.enable',
      'Page.navigate',
      'Runtime.evaluate',
    ])
  })

  it('stays on the Agent’s tab when another one opens beside it, follows a link into a new tab, and leaves a closed tab', async () => {
    const attached: unknown[] = []
    let tabs: Record<string, unknown>[] = [{ targetId: 'work', type: 'page', url: 'https://work.test' }]
    const server: Server = createServer()
    const wss = new WebSocketServer({ server })
    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(Buffer.from(raw as Buffer).toString('utf8')) as { id: number; method: string; params: Record<string, unknown> }
        if (msg.method === 'Target.attachToTarget') attached.push(msg.params['targetId'])
        const result = msg.method === 'Target.getTargets' ? { targetInfos: tabs }
          : msg.method === 'Target.attachToTarget' ? { sessionId: 's1' }
            : msg.method === 'Runtime.evaluate' ? { result: { value: JSON.stringify({ url: 'u', title: 't', text: 'x' }) } } : {}
        ws.send(JSON.stringify({ id: msg.id, result }))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    server.on('request', (_req, res) => { res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/tok` })) })
    cleanups.push(async () => {
      wss.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    })
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    const endpoint = {
      endpoint: `http://127.0.0.1:${port}`,
      ready: async () => ({ environmentId: brandString<EnvironmentId>('env-tabs'), contextId: 'ctx-t' }),
    }
    registerBrowserTools(ctx, { open: async () => endpoint, run: async (_agent, signal, operation) => operation(endpoint, signal) })
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 50, section: () => () => {}, tools: () => () => {},
    }))
    await ctx.plugin(ToolRuntime)
    const snapshot = ctx.tools.get('browser_snapshot')
    if (snapshot === undefined) throw new Error('expected browser_snapshot to be registered')
    const agent = { id: brandString<SessionId>('s-browser-tabs') } as Agent
    const read = async (next: Record<string, unknown>[]): Promise<unknown> => {
      tabs = next
      await snapshot.execute({}, { callId: 'c', signal: new AbortController().signal, agent } as Parameters<typeof snapshot.execute>[1])
      return attached.at(-1)
    }
    const work = { targetId: 'work', type: 'page', url: 'https://work.test' }
    const blank = { targetId: 'blank', type: 'page', url: 'about:blank' }
    const opened = { targetId: 'opened', type: 'page', url: 'https://more.test', openerId: 'work' }
    expect(await read([{ targetId: 'sw', type: 'service_worker' }, blank, work])).toBe('work')
    expect(await read([{ targetId: 'other', type: 'page', url: 'https://other.test' }, blank, work])).toBe('work')
    expect(await read([blank, opened, work])).toBe('opened')
    expect(await read([blank, work])).toBe('work')
    expect(await read([blank])).toBe('blank')
  })

  it('surfaces JSON error payload details from non-2xx /json/version responses and retries once on crashed browser recovery', async () => {
    let versionCalls = 0
    let failMode: 'recoverable-once' | 'permanent-502' | 'auth-401' = 'recoverable-once'
    const server: Server = createServer()
    const wss = new WebSocketServer({ noServer: true })
    let port = 0
    server.on('request', (_req, res) => {
      versionCalls += 1
      if (failMode === 'auth-401') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      if (failMode === 'permanent-502' || (failMode === 'recoverable-once' && versionCalls === 1)) {
        res.writeHead(502, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          error: 'BROWSER_ENV_START: Chromium exited (exit code 21)',
          code: 'BROWSER_ENV_START',
          detail: 'Chromium exited (exit code 21)',
        }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/tok` }))
    })
    server.on('upgrade', (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on('message', (raw) => {
          const msg = JSON.parse(Buffer.from(raw as Buffer).toString('utf8')) as { id: number; method: string }
          if (msg.method === 'Target.getTargets') ws.send(JSON.stringify({ id: msg.id, result: { targetInfos: [{ targetId: 'p1', type: 'page' }] } }))
          else if (msg.method === 'Target.attachToTarget') ws.send(JSON.stringify({ id: msg.id, result: { sessionId: 's1' } }))
          else if (msg.method === 'Runtime.evaluate') {
            ws.send(JSON.stringify({
              id: msg.id,
              result: { result: { value: JSON.stringify({ url: 'https://recovered.test', title: 'Recovered', text: 'Back online' }) } },
            }))
          } else {
            ws.send(JSON.stringify({ id: msg.id, result: {} }))
          }
        })
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
    cleanups.push(async () => {
      wss.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    })

    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    let recoveries = 0
    const envId = brandString<EnvironmentId>('env-recover')
    const endpoint = {
      endpoint: `http://127.0.0.1:${port}/tok`,
      ready: async () => ({ environmentId: envId, contextId: 'ctx-r' }),
      recover: async () => { recoveries += 1 },
    }
    const service: BrowserEnvironmentService = {
      open: async () => endpoint,
      run: async (_agent, signal, operation) => operation(endpoint, signal),
    }
    registerBrowserTools(ctx, service)
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 50, section: () => () => {}, tools: () => () => {},
    }))
    await ctx.plugin(ToolRuntime)
    const snapDef = ctx.tools.get('browser_snapshot')
    if (snapDef === undefined) throw new Error('expected browser_snapshot to be registered')
    const fakeAgent = { id: brandString<SessionId>('s-browser-recover') } as Agent
    const execCtx = { callId: 'c-rec', signal: new AbortController().signal, agent: fakeAgent } as Parameters<typeof snapDef.execute>[1]

    // Recoverable 502 triggers one recover() + retry and succeeds transparently.
    const recovered = await snapDef.execute({}, execCtx)
    expect(recovered).toEqual({ summary: 'URL: https://recovered.test\nTitle: Recovered\n\nBack online' })
    expect(recoveries).toBe(1)
    expect(versionCalls).toBe(2)

    // Permanent 502 surfaces the real JSON diagnostic body after exhausting its single retry.
    failMode = 'permanent-502'
    await expect(snapDef.execute({}, execCtx)).rejects.toThrow(/CDP HTTP 502.*BROWSER_ENV_START: Chromium exited \(exit code 21\)/u)
    expect(recoveries).toBe(2)

    // Non-recoverable 401 does NOT retry and surfaces the response error.
    failMode = 'auth-401'
    const before401 = recoveries
    await expect(snapDef.execute({}, execCtx)).rejects.toThrow(/CDP HTTP 401.*unauthorized/u)
    expect(recoveries).toBe(before401)
  })

  it('hands a password page to the person, marks its field, and reads the page after control returns', async () => {
    const gateway = await startFakeGateway()
    cleanups.push(gateway.close)
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    const agent = { id: brandString<SessionId>('s-browser-signin') } as Agent
    const marks: unknown[] = []
    const bus = ctx as Context & { on(name: string, listener: (payload: unknown) => void): () => void }
    bus.on('cua/activity', payload => marks.push(payload))
    const returned = Promise.withResolvers<undefined>()
    const start = vi.fn()
    const services = ctx as Context & { provide(name: string, value: object): void }
    services.provide('environmentTakeover', { start, waitForReturn: () => returned.promise })
    const endpoint = {
      endpoint: gateway.endpoint, bearerSecret: gateway.bearerSecret,
      ready: async () => ({ environmentId: brandString<EnvironmentId>('env-1'), contextId: 'ctx-1' }),
    }
    registerBrowserTools(ctx, { open: async () => endpoint, run: async (_agent, signal, operation) => operation(endpoint, signal) })
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 50, section: () => () => {}, tools: () => () => {},
    }))
    await ctx.plugin(ToolRuntime)
    const navigate = ctx.tools.get('browser_navigate')
    if (navigate === undefined) throw new Error('expected browser_navigate')
    let settled = false
    const result = navigate.execute({ url: 'https://example.com/login' }, fakeOf<ToolRunContext>({
      agent, signal: new AbortController().signal,
    })).finally(() => { settled = true })
    await vi.waitFor(() => { expect(start).toHaveBeenCalledWith(agent, 'browser', undefined, { reason: 'signin' }) })
    expect(settled).toBe(false)
    expect(marks).toMatchObject([{ sessionId: agent.id, x: 30, y: 24, viewportWidth: 1280, retain: true }])
    returned.resolve(undefined)
    expect(JSON.stringify(await result)).toContain('has returned control')
  })

  it('triggers signin takeover only for non-native password pages and supports browser_scroll and browser_press_key', async () => {
    const gateway = await startFakeGateway()
    cleanups.push(gateway.close)
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    const agent = { id: brandString<SessionId>('s-browser-signin-modes') } as Agent
    const start = vi.fn()
    const waitForReturn = vi.fn(async () => undefined)
    const services = ctx as Context & { provide(name: string, value: object): void }
    services.provide('environmentTakeover', { start, waitForReturn })
    let nativeSignIn = false
    const nativeRequest = vi.fn(async () => undefined)
    const makeEndpoint = () => ({
      endpoint: gateway.endpoint,
      bearerSecret: gateway.bearerSecret,
      ready: async () => ({ environmentId: brandString<EnvironmentId>('env-1'), contextId: 'ctx-1' }),
      ...(nativeSignIn ? { requestSignIn: nativeRequest } : {}),
    })
    registerBrowserTools(ctx, {
      open: async () => makeEndpoint(),
      run: async (_agent, signal, operation) => operation(makeEndpoint(), signal),
    })
    ctx.provide('systemPrompt', fakeOf<Context['systemPrompt']>({
      getSectionOrder: () => 50, section: () => () => {}, tools: () => () => {},
    }))
    await ctx.plugin(ToolRuntime)
    const navigate = ctx.tools.get('browser_navigate')!
    const scroll = ctx.tools.get('browser_scroll')!
    const pressKey = ctx.tools.get('browser_press_key')!
    const runCtx = fakeOf<ToolRunContext>({ agent, signal: new AbortController().signal })

    // Non-password page returns directly without starting takeover.
    const publicRes = await navigate.execute({ url: 'https://example.com/public' }, runCtx)
    expect(start).not.toHaveBeenCalled()
    expect(JSON.stringify(publicRes)).not.toContain('has returned control')

    // Native tab with endpoint.requestSignIn skips environmentTakeover on password pages.
    nativeSignIn = true
    await navigate.execute({ url: 'https://example.com/login' }, runCtx)
    expect(start).not.toHaveBeenCalled()

    // Environment browser without nativeSignIn hands password pages to environmentTakeover and awaits return.
    nativeSignIn = false
    const loginRes = await navigate.execute({ url: 'https://example.com/login' }, runCtx)
    expect(start).toHaveBeenCalledTimes(1)
    expect(waitForReturn).toHaveBeenCalledWith(agent.id, expect.any(AbortSignal))
    expect(JSON.stringify(loginRes)).toContain('The page asked for a sign-in.')

    // Scroll and key press tools dispatch CDP input commands and return page summaries.
    gateway.methods.length = 0
    const scrolled = await scroll.execute({ direction: 'down', amount: 400 }, runCtx)
    expect(gateway.methods).toContain('Input.dispatchMouseEvent')
    expect(JSON.stringify(scrolled)).toContain('Scroll position:')

    gateway.methods.length = 0
    const pressed = await pressKey.execute({ key: 'PageDown' }, runCtx)
    expect(gateway.methods.filter(m => m === 'Input.dispatchKeyEvent')).toHaveLength(2)
    expect(JSON.stringify(pressed)).toContain('Example Page')
  })

  it('refuses a takeover service that cannot start and await a takeover', async () => {
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    const agent = { id: brandString<SessionId>('s-browser-seam') } as Agent
    expect(pageSignIn(ctx, agent)).toBeUndefined()
    ctx.provide('environmentTakeover', fakeOf<Context['environmentTakeover']>({}))
    expect(() => pageSignIn(ctx, agent)).toThrow(expect.objectContaining({ code: 'BROWSER_ENV_UNSUPPORTED' }) as Error)
  })

  it('marks the element of a recorded click or typing, and nothing it cannot place', async () => {
    const gateway = await startFakeGateway()
    cleanups.push(gateway.close)
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    const agent = { id: brandString<SessionId>('s-browser-marks') } as Agent
    ctx.provide('agents', fakeOf<Context['agents']>({ get: (id: SessionId) => id === agent.id ? agent : undefined }))
    const debug = vi.spyOn(ctx.logger, 'debug').mockImplementation(() => {})
    const marks: unknown[] = []
    const bus = ctx as Context & { on(name: string, listener: (payload: unknown) => void): () => void }
    bus.on('cua/activity', payload => marks.push(payload))
    const endpoint = {
      endpoint: gateway.endpoint, bearerSecret: gateway.bearerSecret,
      ready: async () => ({ environmentId: brandString<EnvironmentId>('env-1'), contextId: 'ctx-1' }),
    }
    let reachable = true
    const runs: Promise<unknown>[] = []
    markBrowserTargets(ctx, {
      open: async () => endpoint,
      run: (_agent, signal, operation) => {
        const run = reachable ? operation(endpoint, signal) : Promise.reject(new Error('browser closed'))
        runs.push(run)
        return run
      },
    })
    const record = (name: string, args: string, id = agent.id): void => {
      ctx.emit('session/event', fakeOf<Session>({ id }), fakeOf<SessionEvent>({ type: 'tool/call', data: { name, arguments: args } }))
    }
    record('browser_navigate', '{"selector":"#save"}')
    record('browser_click', '{"selector":"#sa')
    record('browser_click', '{"selector":" "}')
    record('browser_click', '{"selector":"#save"}', brandString<SessionId>('s-closed'))
    expect(runs).toEqual([])

    record('browser_click', '{"selector":"#missing"}')
    record('browser_click', '{"selector":"#forged"}')
    await Promise.all(runs)
    record('browser_click', '{"selector":"#save"}')
    record('browser_type', '{"selector":"#name","text":"Ada"}')
    await vi.waitFor(() => { expect(marks).toHaveLength(2) })
    expect(marks[0]).toMatchObject({ sessionId: agent.id, x: 30, y: 24, targetBounds: { x: 10, y: 20, width: 40, height: 8 } })

    reachable = false
    record('browser_click', '{"selector":"#save"}')
    await vi.waitFor(() => { expect(debug).toHaveBeenCalledWith('The browser target could not be located.', expect.anything()) })
    expect(marks).toHaveLength(2)
  })
})
