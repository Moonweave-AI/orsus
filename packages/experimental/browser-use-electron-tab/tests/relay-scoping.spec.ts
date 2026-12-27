import { request as httpRequest } from 'node:http'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { brandString } from '@moonweaveai/orsus-brand'
import BrowserUseRegistry from '@moonweaveai/orsus-browser-use'
import { BrowserUseProviderName } from '@moonweaveai/orsus-browser-use/brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, type RawData } from 'ws'
import {
  AGENT_TAB_PARTITION_PREFIX,
  BROWSER_USE_PROVIDER_NAME,
  FakeElectronTabBridge,
  ScreencastController,
  agentTabPartitionName,
  checkSiteNavigationPolicy,
  createAgentBrowserTabsPlugin,
  resolveConfig,
  type AgentBrowserTabHandle,
  type ScreencastFrame,
} from '../src/index.ts'

interface HttpReply {
  readonly status: number
  readonly body: string
}

function httpGet(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<HttpReply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

function wsUpgradeStatus(port: number, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1',
      port,
      path,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...headers,
      },
    })
    req.on('response', (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('upgrade', (_res, socket) => {
      socket.destroy()
      resolve(101)
    })
    req.on('error', reject)
    req.end()
  })
}

function rawDataText(data: RawData): string {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

class MiniCdpClient {
  private nextId = 1
  private readonly pending = new Map<number, (msg: Record<string, unknown>) => void>()
  readonly events: Array<Record<string, unknown>> = []

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const parsed = JSON.parse(rawDataText(data)) as Record<string, unknown>
      if (typeof parsed.id === 'number') {
        const resolver = this.pending.get(parsed.id)
        if (resolver !== undefined) {
          this.pending.delete(parsed.id)
          resolver(parsed)
        }
      } else {
        this.events.push(parsed)
      }
    })
  }

  static connect(url: string, headers?: Record<string, string>): Promise<MiniCdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, headers === undefined ? undefined : { headers })
      ws.once('open', () => { resolve(new MiniCdpClient(ws)) })
      ws.once('error', reject)
    })
  }

  call(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP call timed out: ${method}`))
      }, 5000)
      timer.unref()
      this.pending.set(id, (msg) => {
        clearTimeout(timer)
        resolve(msg)
      })
      this.ws.send(JSON.stringify({
        id,
        method,
        ...(params === undefined ? {} : { params }),
        ...(sessionId === undefined ? {} : { sessionId }),
      }))
    })
  }

  close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return Promise.resolve()
    return new Promise((resolve) => {
      this.ws.once('close', () => { resolve() })
      this.ws.close()
    })
  }
}

function fakeOf<T>(members: { [K in keyof T]?: unknown }): T {
  return members as T
}

function makeFakeAgent(id: string, append = vi.fn()): Agent {
  const agentCtx = new Context()
  return fakeOf<Agent>({
    id: brandString<SessionId>(id),
    ctx: agentCtx,
    session: { header: { cwd: '/tmp/tab-workspace' }, append },
  })
}

function mountAgentRegistry(ctx: Context, agents: Map<SessionId, Agent>): void {
  ctx.provide('agents', {
    get: (id: SessionId) => agents.get(id),
  } as never)
}

function portOf(url: string): number {
  return Number(new URL(url).port)
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const stop of cleanups.splice(0).reverse()) await stop()
})

describe('browser-use-electron-tab config & policy', () => {
  it('resolves strict defaults and validates sitePolicy entries', () => {
    const cfg = resolveConfig({})
    expect(cfg.requireBearerAuth).toBe(true)
    expect(cfg.screencastMaxFps).toBe(8)
    expect(cfg.screencastQuality).toBe(70)
    expect(cfg.screencastMaxWidth).toBe(1280)
    expect(cfg.screencastMaxHeight).toBe(800)
    expect(cfg.sitePolicy).toEqual({ mode: 'all', allow: [], deny: [] })

    expect(() => resolveConfig({ screencastMaxFps: 0 })).toThrow('invalid configuration')
    expect(() => resolveConfig({ sitePolicy: { mode: 'denylist', deny: ['has space.com'] } })).toThrow('without whitespace')

    const p = agentTabPartitionName('resident-42')
    expect(p.startsWith(AGENT_TAB_PARTITION_PREFIX)).toBe(true)
    expect(p).toMatch(/^persist:agent-[0-9a-f]{24}$/u)

    const hostUrl = 'http://127.0.0.1:45555/?token=abc'
    const allowlist = { mode: 'allowlist' as const, allow: ['*.docs.example'], deny: ['admin.docs.example'] }
    // Every name of this computer reaches the Host port, not only the three common ones.
    for (const name of ['0.0.0.0', '127.0.0.2', 'app.localhost', 'localhost.', '[::ffff:127.0.0.1]']) {
      expect(checkSiteNavigationPolicy(`http://${name}:45555/api`, allowlist, 'http://127.0.0.1:45555/'))
        .toMatchObject({ allowed: false, code: 'host-loopback' })
    }
    expect(checkSiteNavigationPolicy('https://guide.docs.example/intro', allowlist, hostUrl)).toMatchObject({ allowed: true })
    expect(checkSiteNavigationPolicy('https://admin.docs.example/', allowlist, hostUrl)).toMatchObject({ allowed: false, code: 'denied-by-policy' })
    expect(checkSiteNavigationPolicy('https://other.example/', allowlist, hostUrl)).toMatchObject({ allowed: false, code: 'not-in-allowlist' })
    expect(checkSiteNavigationPolicy('chrome://settings', allowlist, hostUrl)).toMatchObject({ allowed: false, code: 'forbidden-scheme' })
    expect(checkSiteNavigationPolicy('file:///etc/passwd', allowlist, hostUrl)).toMatchObject({ allowed: false, code: 'forbidden-scheme' })
    expect(checkSiteNavigationPolicy('javascript:alert(1)', allowlist, hostUrl)).toMatchObject({ allowed: false, code: 'forbidden-scheme' })
    expect(checkSiteNavigationPolicy('http://127.0.0.1:45555/api', allowlist, hostUrl)).toMatchObject({ allowed: false, code: 'host-loopback' })
  })
})

describe('browser-use-electron-tab relay security, target isolation, and screencast gating', () => {
  async function setupPlugin(options: {
    sitePolicy?: { mode: 'all' | 'allowlist' | 'denylist'; allow?: string[]; deny?: string[] }
    hostLoopbackUrl?: string
    screencastMaxFps?: number
    now?: () => number
    history?: () => Record<string, unknown>
    defaultPlacement?: boolean
  } = {}) {
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    await ctx.plugin(BrowserUseRegistry)
    const agents = new Map<SessionId, Agent>()
    mountAgentRegistry(ctx, agents)
    const bridge = new FakeElectronTabBridge({
      onCommand: (_tab, method) => method === 'Page.getNavigationHistory' ? options.history?.() : undefined,
      ...(options.hostLoopbackUrl === undefined ? {} : { hostLoopbackUrl: options.hostLoopbackUrl }),
    })
    const pluginFiber = await ctx.plugin(createAgentBrowserTabsPlugin({
      bridge,
      ...(options.defaultPlacement ? {} : {
        resolvePlacement: (agent: Agent) => ({
          partitionKey: `resident-${agent.id}`,
          workspaceDir: `/tmp/ws-${agent.id}`,
        }),
      }),
      hostLoopbackUrl: () => options.hostLoopbackUrl,
      now: options.now,
    }), {
      requireBearerAuth: true,
      ...(options.screencastMaxFps === undefined ? {} : { screencastMaxFps: options.screencastMaxFps }),
      ...(options.sitePolicy === undefined ? {} : { sitePolicy: options.sitePolicy }),
    })
    return { ctx, agents, bridge, pluginFiber }
  }

  it('rejects unauthenticated and wrong-token HTTP and WebSocket requests with 401 and blocks bad Host/Origin with 403', async () => {
    const { ctx, agents } = await setupPlugin()
    const agent = makeFakeAgent('auth-agent')
    agents.set(agent.id, agent)

    const tab = await ctx.agentBrowserTabs.open(agent)
    expect(tab.bearerSecret).toBeDefined()
    expect(tab.bearerSecret!.length).toBeGreaterThanOrEqual(32)
    const port = portOf(tab.endpoint)
    const wsPath = `/devtools/page/${tab.targetId}`

    // Missing token -> 401 on HTTP and WS.
    expect((await httpGet(port, '/json/version')).status).toBe(401)
    expect((await httpGet(port, '/json/list')).status).toBe(401)
    expect(await wsUpgradeStatus(port, wsPath)).toBe(401)

    // Wrong bearer header -> 401 on HTTP and WS.
    const wrongHeader = { authorization: 'Bearer deadbeef' }
    expect((await httpGet(port, '/json/version', wrongHeader)).status).toBe(401)
    expect((await httpGet(port, '/json/list', wrongHeader)).status).toBe(401)
    expect(await wsUpgradeStatus(port, wsPath, wrongHeader)).toBe(401)

    // Wrong /cdp/<token> path -> 401 on HTTP and WS.
    expect((await httpGet(port, '/cdp/wrong-secret/json/version')).status).toBe(401)
    expect(await wsUpgradeStatus(port, `/cdp/wrong-secret${wsPath}`)).toBe(401)

    // Foreign Host or any Origin header -> 403.
    const goodHeader = { authorization: `Bearer ${tab.bearerSecret!}` }
    expect((await httpGet(port, '/json/version', { ...goodHeader, host: 'evil.example:80' })).status).toBe(403)
    expect((await httpGet(port, '/json/version', { ...goodHeader, origin: 'https://evil.example' })).status).toBe(403)
    expect(await wsUpgradeStatus(port, wsPath, { ...goodHeader, origin: 'https://evil.example' })).toBe(403)

    // Valid Bearer header AND valid /cdp/<secret> path both succeed.
    const versionRes = await httpGet(port, '/json/version', goodHeader)
    expect(versionRes.status).toBe(200)
    expect(JSON.parse(versionRes.body)).toMatchObject({
      'Protocol-Version': '1.3',
      webSocketDebuggerUrl: tab.wsEndpoint,
    })

    const pathVersionRes = await httpGet(port, `/cdp/${tab.bearerSecret!}/json/version`)
    expect(pathVersionRes.status).toBe(200)
    expect(JSON.parse(pathVersionRes.body)).toMatchObject({
      webSocketDebuggerUrl: tab.tokenizedWsEndpoint,
    })

    expect(await wsUpgradeStatus(port, wsPath, goodHeader)).toBe(101)
    expect(await wsUpgradeStatus(port, `/cdp/${tab.bearerSecret!}${wsPath}`)).toBe(101)
  })

  it('isolates Tab A from Tab B and blocks forbidden CDP commands, foreign cookies, and disallowed navigation', async () => {
    const hostLoopbackUrl = 'http://127.0.0.1:48888/?token=host'
    const { ctx, agents, bridge } = await setupPlugin({
      sitePolicy: { mode: 'allowlist', allow: ['*.allowed.example'], deny: ['blocked.allowed.example'] },
      hostLoopbackUrl,
    })
    const agentA = makeFakeAgent('agent-a')
    const agentB = makeFakeAgent('agent-b')
    agents.set(agentA.id, agentA)
    agents.set(agentB.id, agentB)

    const tabA: AgentBrowserTabHandle = await ctx.agentBrowserTabs.open(agentA)
    const tabB: AgentBrowserTabHandle = await ctx.agentBrowserTabs.open(agentB)
    expect(tabA.partition).not.toBe(tabB.partition)
    expect(tabA.targetId).not.toBe(tabB.targetId)
    expect(tabA.bearerSecret).not.toBe(tabB.bearerSecret)

    const portA = portOf(tabA.endpoint)
    const authA = { authorization: `Bearer ${tabA.bearerSecret!}` }

    // Tab A /json/list reveals ONLY Tab A's targetId.
    const listRes = await httpGet(portA, '/json/list', authA)
    expect(listRes.status).toBe(200)
    const targets = JSON.parse(listRes.body) as Array<{ id: string }>
    expect(targets).toHaveLength(1)
    expect(targets[0]!.id).toBe(tabA.targetId)

    // Tab A cannot upgrade to Tab B's targetId path (404) or use Tab B's secret (401).
    expect(await wsUpgradeStatus(portA, `/devtools/page/${tabB.targetId}`, authA)).toBe(404)
    expect(await wsUpgradeStatus(portA, `/devtools/page/${tabA.targetId}`, { authorization: `Bearer ${tabB.bearerSecret!}` })).toBe(401)

    const client = await MiniCdpClient.connect(tabA.wsEndpoint, authA)
    cleanups.push(() => client.close())

    // Target.getTargets shows exclusively Tab A.
    const getTargetsReply = await client.call('Target.getTargets')
    expect(getTargetsReply.result).toMatchObject({
      targetInfos: [{ targetId: tabA.targetId, browserContextId: tabA.partition }],
    })

    // Cross-target attach / close / activate against Tab B are refused.
    expect((await client.call('Target.attachToTarget', { targetId: tabB.targetId })).error).toMatchObject({ code: -32000 })
    expect((await client.call('Target.closeTarget', { targetId: tabB.targetId })).error).toMatchObject({ code: -32000 })
    expect((await client.call('Target.activateTarget', { targetId: tabB.targetId })).error).toMatchObject({ code: -32000 })

    // Forbidden browser-global / context-escape commands are blocked and NEVER reach the bridge.
    const commandsBefore = bridge.commands.length
    for (const forbidden of [
      { method: 'Browser.close' },
      { method: 'Browser.crash' },
      { method: 'Browser.setDownloadBehavior', params: { behavior: 'allow', downloadPath: '/tmp' } },
      { method: 'Browser.grantPermissions', params: { permissions: ['geolocation'] } },
      { method: 'Target.createBrowserContext' },
      { method: 'Target.disposeBrowserContext', params: { browserContextId: tabA.partition } },
      { method: 'Target.createTarget', params: { url: 'https://app.allowed.example/' } },
      { method: 'Target.attachToBrowserTarget' },
      { method: 'Target.closeTarget', params: { targetId: tabA.targetId } },
      { method: 'Autofill.enable' },
      { method: 'SystemInfo.getInfo' },
    ]) {
      const reply = await client.call(forbidden.method, forbidden.params)
      expect(reply.error, `${forbidden.method} must be refused`).toMatchObject({ code: -32000 })
    }
    expect(bridge.commands.length).toBe(commandsBefore)

    // Site navigation policy blocks forbidden schemes, Host loopback, denied sites, and non-allowlisted sites.
    for (const blockedUrl of [
      'chrome://settings',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'http://127.0.0.1:48888/api/sessions',
      'https://blocked.allowed.example/',
      'https://other.example/',
    ]) {
      const navReply = await client.call('Page.navigate', { url: blockedUrl })
      expect(navReply.error, `navigation to ${blockedUrl} must be blocked`).toMatchObject({ code: -32000 })
    }
    expect(bridge.commands.length).toBe(commandsBefore)

    // Allowed navigation succeeds and scopes Storage.getCookies strictly to the active tab origin.
    const okNav = await client.call('Page.navigate', { url: 'https://app.allowed.example/dashboard' })
    expect(okNav.error).toBeUndefined()

    const tabAState = bridge.tabs.get(tabA.tabId)!
    tabAState.cookies.push(
      { name: 'session', value: 'mine', domain: 'app.allowed.example' },
      { name: 'shared', value: 'parent', domain: '.allowed.example' },
      { name: 'secret_bank', value: 'foreign', domain: 'bank.foreign.example' },
    )

    // Explicit foreign origin/urls/context cookie lookups are refused.
    expect((await client.call('Storage.getCookies', { origin: 'https://bank.foreign.example' })).error).toMatchObject({ code: -32000 })
    expect((await client.call('Network.getCookies', { urls: ['https://bank.foreign.example/'] })).error).toMatchObject({ code: -32000 })
    expect((await client.call('Storage.getCookies', { browserContextId: tabB.partition })).error).toMatchObject({ code: -32000 })

    // Same-origin Storage.getCookies filters out foreign-domain cookies from the result.
    const cookiesReply = await client.call('Storage.getCookies', {})
    const cookies = (cookiesReply.result as { cookies: Array<{ name: string; domain: string }> }).cookies
    expect(cookies.map(c => c.name)).toEqual(['session', 'shared'])
  })

  it('cancels one waiting viewer without interrupting another viewer opening the same tab', async () => {
    const { ctx, agents, bridge } = await setupPlugin()
    const agent = makeFakeAgent('opening-agent')
    agents.set(agent.id, agent)
    const started = Promise.withResolvers<undefined>()
    const resume = Promise.withResolvers<undefined>()
    const openTab = bridge.openTab.bind(bridge)
    const opening = vi.spyOn(bridge, 'openTab').mockImplementationOnce(async (request) => {
      started.resolve(undefined)
      await resume.promise
      return openTab(request)
    })
    const first = new AbortController()
    const wait = ctx.agentBrowserTabs.open(agent, first.signal)
    await started.promise
    const other = ctx.agentBrowserTabs.open(agent)
    first.abort()
    await expect(wait).rejects.toMatchObject({ name: 'AbortError' })
    resume.resolve(undefined)
    const handle = await other
    expect(opening).toHaveBeenCalledTimes(1)
    expect(ctx.agentBrowserTabs.inspect(agent)).toBe(handle)
  })

  it('passes on the page events of this tab, without those of its workers', async () => {
    const { ctx, agents, bridge } = await setupPlugin()
    const agent = makeFakeAgent('events-agent')
    agents.set(agent.id, agent)
    const tab = await ctx.agentBrowserTabs.open(agent)
    const listener = vi.fn()
    const stop = tab.subscribePageEvents(listener)
    bridge.emitCdpEvent(tab.tabId, 'Page.frameNavigated', { frame: { id: 'main' } })
    bridge.emitCdpEvent(tab.tabId, 'Page.frameNavigated', { frame: { id: 'worker' } }, 'worker-session')
    bridge.emitCdpEvent(tab.tabId, 'Page.loadEventFired')
    expect(listener.mock.calls).toEqual([['Page.frameNavigated', { frame: { id: 'main' } }], ['Page.loadEventFired', {}]])
    stop()
    bridge.emitCdpEvent(tab.tabId, 'Page.loadEventFired')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('routes human input only to this live tab and checks history, direct URLs, and cancellation', async () => {
    const { ctx, agents, bridge } = await setupPlugin({
      history: () => ({
        currentIndex: 1,
        entries: [
          { id: 10, url: 'https://denied.test/' },
          { id: 11, url: 'https://allowed.test/', title: 'Current' },
          { id: 12, url: 'https://allowed.test/next' },
        ],
      }),
      sitePolicy: { mode: 'denylist', deny: ['denied.test'] },
    })
    const agent = makeFakeAgent('dock-agent')
    agents.set(agent.id, agent)
    const tab = await ctx.agentBrowserTabs.open(agent)
    const signal = new AbortController().signal
    expect(tab.canGoBack).toBe(true)
    expect(tab.canGoForward).toBe(true)
    expect(tab.title).toBe('Current')
    const onPage = vi.fn()
    const onClosed = vi.fn()
    tab.subscribePage(onPage)
    tab.onClosed(onClosed)
    await expect(tab.sendDockInput({ type: 'browser-nav', action: 'back' }, signal)).rejects.toMatchObject({ code: 'AGENT_TAB_NAVIGATION_BLOCKED' })
    await expect(tab.sendDockInput({ type: 'navigate', url: 'file:///tmp' }, signal)).rejects.toMatchObject({ code: 'AGENT_TAB_NAVIGATION_BLOCKED' })
    await expect(tab.sendDockInput({ type: 'select-tab', targetId: 'foreign' }, signal)).rejects.toMatchObject({ code: 'AGENT_TAB_CDP_REFUSED' })
    await expect(tab.sendDockInput({ type: 'text', text: 'discard' }, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    await tab.sendDockInput({ type: 'browser-nav', action: 'forward' }, signal)
    expect(bridge.commands.at(-1)).toMatchObject({ method: 'Page.navigateToHistoryEntry', params: { entryId: 12 } })
    await tab.sendDockInput({ type: 'navigate', url: 'https://allowed.test/home' }, signal)
    expect(tab.url).toBe('https://allowed.test/home')
    expect(onPage).toHaveBeenCalled()
    await tab.sendDockInput({ type: 'key', action: 'down', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0 }, signal)
    await tab.sendDockInput({ type: 'pointer', action: 'down', x: 5, y: 10, button: 'left', modifiers: 0, clicks: 1 }, signal)
    await tab.sendDockInput({ type: 'wheel', x: 5, y: 10, deltaX: 0, deltaY: 12, modifiers: 0 }, signal)
    await tab.sendDockInput({ type: 'text', text: '你好' }, signal)
    expect(bridge.commands.slice(-4)).toMatchObject([
      { method: 'Input.dispatchKeyEvent', params: { type: 'rawKeyDown', windowsVirtualKeyCode: 13 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 5, clickCount: 1 } },
      { method: 'Input.dispatchMouseEvent', params: { type: 'mouseWheel', deltaY: 12 } },
      { method: 'Input.insertText', params: { text: '你好' } },
    ])
    await ctx.agentBrowserTabs.close(agent)
    expect(onClosed).toHaveBeenCalledTimes(1)
    const replacement = await ctx.agentBrowserTabs.open(agent)
    await tab.setVisibility(true)
    expect(replacement.screencastRunning).toBe(false)
    await expect(tab.sendDockInput({ type: 'text', text: 'discard' }, signal)).rejects.toMatchObject({ code: 'AGENT_TAB_CLOSED' })
  })

  it('uses the bound resident partition and workspace and keeps native sign-in hidden across session switches', async () => {
    const { ctx, agents, bridge } = await setupPlugin({ defaultPlacement: true })
    ctx.provide('residentBindings', { boundResidentId: () => 'resident-one' } as never)
    const append = vi.fn()
    const agent = makeFakeAgent('session-id', append)
    agents.set(agent.id, agent)
    const tab = await ctx.agentBrowserTabs.open(agent)
    expect(tab.partitionKey).toBe('resident-one')
    expect(bridge.tabs.get(tab.tabId)?.workspaceDir).toBe('/tmp/tab-workspace')
    const bounds = { x: 12, y: 20, width: 400, height: 500 }
    await tab.setVisibility(true)
    const [a, b] = await Promise.all([tab.beginSignInHandoff({ bounds }), tab.beginSignInHandoff()])
    expect(a.takeoverId).toBe(b.takeoverId)
    expect(append).toHaveBeenCalledTimes(1)
    await tab.setVisibility(false)
    expect(bridge.tabs.get(tab.tabId)?.parentMode).toBe('hidden')
    expect(tab.inputLocked).toBe(true)
    await expect(tab.sendDockInput({ type: 'text', text: 'discard' }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'AGENT_TAB_TAKEOVER_ACTIVE' })
    await tab.setVisibility(true)
    expect(tab.screencastRunning).toBe(false)
    expect(bridge.tabs.get(tab.tabId)?.parentMode).toBe('hidden')
    await tab.updateDockBounds(bounds)
    expect(bridge.tabs.get(tab.tabId)?.parentMode).toBe('dock')
    vi.spyOn(bridge, 'reparentTab').mockRejectedValueOnce(new Error('native view busy'))
    await expect(tab.completeSignInHandoff()).rejects.toThrow('native view busy')
    expect(tab.signInState.active).toBe(true)
    expect(tab.inputLocked).toBe(true)
    await tab.setVisibility(false)
    await tab.completeSignInHandoff()
    expect(tab.screencastRunning).toBe(false)
    expect(tab.inputLocked).toBe(false)
  })

  it('wakes a stalled macOS view only while observed and never publishes the compositor probe', async () => {
    const { ctx, agents, bridge } = await setupPlugin()
    const agent = makeFakeAgent('suspended-page')
    agents.set(agent.id, agent)
    const { tabId } = await ctx.agentBrowserTabs.open(agent)
    const preview = new ScreencastController({
      tabId, bridge, wakeHiddenView: true,
      settings: { maxFps: 5, quality: 70, maxWidth: 1280, maxHeight: 800, format: 'jpeg', commandTimeoutMs: 5000 },
    })
    const frames: string[] = []
    const probes = () => bridge.commands.filter(c => c.method === 'Page.captureScreenshot')
    vi.useFakeTimers()
    try {
      const unsubscribe = preview.subscribe(frame => frames.push(frame.data))
      await preview.setVisibility(true)
      await vi.advanceTimersByTimeAsync(150)
      bridge.emitCdpEvent(tabId, 'Page.screencastFrame', { sessionId: 1, data: 'normal' })
      await vi.advanceTimersByTimeAsync(199)
      expect(probes()).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(probes()).toMatchObject([{ params: { captureBeyondViewport: false } }])
      expect(probes()[0]?.params).not.toHaveProperty('clip')
      expect(frames).toEqual(['normal'])
      await preview.setVisibility(false)
      await vi.advanceTimersByTimeAsync(500)
      expect(probes()).toHaveLength(1)
      await preview.setVisibility(true)
      await vi.advanceTimersByTimeAsync(201)
      expect(probes()).toHaveLength(2)
      unsubscribe()
      await vi.advanceTimersByTimeAsync(500)
      expect(probes()).toHaveLength(2)
    } finally {
      await preview.dispose()
      vi.useRealTimers()
    }
  })

  it('retains only the last frame of a burst and drops pending frames on collapse', async () => {
    const { ctx, agents, bridge } = await setupPlugin({ screencastMaxFps: 5 })
    const agent = makeFakeAgent('frame-agent')
    agents.set(agent.id, agent)
    const tab = await ctx.agentBrowserTabs.open(agent)
    const frames: string[] = []
    tab.subscribeScreencast(frame => frames.push(frame.data))
    const emit = (sessionId: number): void => {
      bridge.emitCdpEvent(tab.tabId, 'Page.screencastFrame', { sessionId, data: String(sessionId) })
    }
    await tab.setVisibility(true)
    vi.useFakeTimers()
    try {
      emit(1)
      emit(2)
      emit(3)
      expect(frames).toEqual(['1'])
      vi.advanceTimersByTime(200)
      expect(frames).toEqual(['1', '3'])
      emit(4)
      await tab.setVisibility(false)
      await tab.setVisibility(true)
      emit(5)
      vi.advanceTimersByTime(200)
      await Promise.resolve()
      expect(frames).toEqual(['1', '3', '5'])
      expect(bridge.tabs.get(tab.tabId)?.ackedFrameSessions).toEqual([1, 2, 3, 4, 5])
    } finally {
      vi.useRealTimers()
    }
  })

  it('guarantees 0 fps while collapsed and resumes/paces screencast only while visible', async () => {
    let clockMs = 1000
    const { ctx, agents, bridge } = await setupPlugin({
      screencastMaxFps: 5, // 200ms minimum interval between frames
      now: () => clockMs,
    })
    const agent = makeFakeAgent('screencast-agent')
    agents.set(agent.id, agent)

    const tab = await ctx.agentBrowserTabs.open(agent)
    const frames: ScreencastFrame[] = []
    const unsub = tab.subscribeScreencast((frame) => { frames.push(frame) })
    cleanups.push(async () => { unsub() })

    // Collapsed by default: 0 fps, Page.startScreencast NOT called.
    expect(tab.screencastRunning).toBe(false)
    expect(bridge.commands.filter(c => c.method === 'Page.startScreencast')).toHaveLength(0)

    // Any frame arriving while collapsed is acked and dropped (0 emitted).
    bridge.emitCdpEvent(tab.tabId, 'Page.screencastFrame', {
      data: 'frame-0',
      sessionId: 1,
      metadata: { deviceWidth: 1280, deviceHeight: 800, timestamp: 1000 },
    })
    await Promise.resolve()
    expect(frames).toHaveLength(0)
    expect(bridge.tabs.get(tab.tabId)!.ackedFrameSessions).toContain(1)

    // Expanding starts screencast and emits frames paced to maxFps.
    await ctx.agentBrowserTabs.setScreencastVisibility(agent, true, { x: 0, y: 0, width: 1280, height: 800 })
    expect(tab.screencastRunning).toBe(true)
    expect(bridge.commands.filter(c => c.method === 'Page.startScreencast')).toHaveLength(1)

    bridge.emitCdpEvent(tab.tabId, 'Page.screencastFrame', {
      data: 'frame-1',
      sessionId: 2,
      metadata: { deviceWidth: 1280, deviceHeight: 800, timestamp: 1000 },
    })
    // 50ms later (< 200ms interval for 5fps): acked but throttled.
    clockMs += 50
    bridge.emitCdpEvent(tab.tabId, 'Page.screencastFrame', {
      data: 'frame-2-dropped',
      sessionId: 3,
      metadata: { deviceWidth: 1280, deviceHeight: 800, timestamp: 1050 },
    })
    // 200ms after frame-1: delivered.
    clockMs += 150
    bridge.emitCdpEvent(tab.tabId, 'Page.screencastFrame', {
      data: 'frame-3',
      sessionId: 4,
      metadata: { deviceWidth: 1280, deviceHeight: 800, timestamp: 1200 },
    })
    expect(frames.map(f => f.data)).toEqual(['frame-1', 'frame-3'])

    // Collapsing immediately invokes Page.stopScreencast and drops all further frames (0 fps).
    await ctx.agentBrowserTabs.setScreencastVisibility(agent, false)
    expect(tab.screencastRunning).toBe(false)
    expect(bridge.commands.filter(c => c.method === 'Page.stopScreencast')).toHaveLength(1)

    clockMs += 1000
    bridge.emitCdpEvent(tab.tabId, 'Page.screencastFrame', {
      data: 'frame-4-after-collapse',
      sessionId: 5,
      metadata: { deviceWidth: 1280, deviceHeight: 800, timestamp: 2200 },
    })
    expect(frames.map(f => f.data)).toEqual(['frame-1', 'frame-3'])
  })

  it('claims exclusive ctx.browserUse registration and cleans up gateways and tabs on agent exit or plugin disposal', async () => {
    const { ctx, agents, bridge, pluginFiber } = await setupPlugin()
    expect(ctx.browserUse.providerName).toBe(BROWSER_USE_PROVIDER_NAME)
    expect(() => ctx.browserUse.register(BrowserUseProviderName('other-provider'))).toThrow('already registered')

    const agent = makeFakeAgent('lifecycle-agent')
    agents.set(agent.id, agent)

    const order: string[] = []
    const ac = new AbortController()
    const op1 = ctx.agentBrowserTabs.run(agent, ac.signal, async (tab) => {
      order.push(`start-1:${tab.tabId}`)
      await new Promise(resolve => setTimeout(resolve, 20))
      order.push('end-1')
      return tab
    })
    const op2 = ctx.agentBrowserTabs.run(agent, ac.signal, async (tab) => {
      order.push(`start-2:${tab.tabId}`)
      return tab
    })
    const [t1, t2] = await Promise.all([op1, op2])
    expect(t1.tabId).toBe(t2.tabId)
    expect(order).toEqual([`start-1:${t1.tabId}`, 'end-1', `start-2:${t1.tabId}`])
    expect(bridge.tabs.has(t1.tabId)).toBe(true)

    // Agent exit disposes its tab & gateway automatically.
    await agent.ctx.fiber.dispose()
    expect(bridge.tabs.has(t1.tabId)).toBe(false)

    // Plugin disposal releases ctx.browserUse cleanly so another provider can register.
    await pluginFiber.dispose()
    expect(ctx.browserUse.providerName).toBeUndefined()
  })
})
