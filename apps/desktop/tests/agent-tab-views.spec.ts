import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { BrowserWindowConstructorOptions, WebContentsViewConstructorOptions } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_TAB_PARTITION_PREFIX,
  DesktopAgentTabViews,
  agentTabPartitionName,
  isAgentTabNavigationAllowed,
  isOrsusHostLoopbackUrl,
  matchesAgentTabSitePattern,
  resolveAgentTabDownloadPath,
  type AgentTabBrowserWindowLike,
  type AgentTabDebuggerLike,
  type AgentTabDownloadItemLike,
  type AgentTabElectronFactory,
  type AgentTabSessionLike,
  type AgentTabViewLike,
  type AgentTabWebContentsLike,
} from '../src/agent-tab-views.ts'
import { DesktopHostProcess } from '../src/host-process.ts'
import {
  parseDesktopToHostAgentTabMessage,
  parseHostToDesktopAgentTabMessage,
  type AgentTabBounds,
  type DesktopToHostAgentTabMessage,
  type HostToDesktopAgentTabMessage,
} from '../src/host-protocol.ts'

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(),
  WebContentsView: vi.fn(),
  session: { fromPartition: vi.fn() },
}))

class FakeDebugger extends EventEmitter implements AgentTabDebuggerLike {
  attached = false
  attachVersion: string | undefined
  readonly commands: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = []
  sendHandler: ((method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>) | undefined

  attach(protocolVersion?: string): void {
    this.attached = true
    this.attachVersion = protocolVersion
  }

  detach(): void {
    this.attached = false
  }

  isAttached(): boolean {
    return this.attached
  }

  async sendCommand(method: string, commandParams?: Record<string, unknown>, sessionId?: string): Promise<unknown> {
    this.commands.push({
      method,
      ...(commandParams === undefined ? {} : { params: commandParams }),
      ...(sessionId === undefined ? {} : { sessionId }),
    })
    if (this.sendHandler !== undefined) {
      return await this.sendHandler(method, commandParams, sessionId)
    }
    if (method === 'Target.getTargetInfo') {
      return { targetInfo: { targetId: `cdp-target-${this.commands.length}` } }
    }
    return { ok: true }
  }

  emitCdpMessage(method: string, params: unknown, sessionId = ''): void {
    this.emit('message', {}, method, params, sessionId)
  }

  emitDetach(reason: string): void {
    this.attached = false
    this.emit('detach', {}, reason)
  }
}

class FakeWebContents extends EventEmitter implements AgentTabWebContentsLike {
  readonly debugger = new FakeDebugger()
  destroyed = false
  backgroundThrottling = true
  currentUrl = 'about:blank'
  currentTitle = ''
  windowOpenHandler: ((details: { readonly url: string }) => { readonly action: 'deny' }) | undefined
  loadError: Error | undefined
  focusCalls = 0

  constructor(readonly id: number) {
    super()
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  getURL(): string {
    return this.currentUrl
  }

  getTitle(): string {
    return this.currentTitle
  }

  loadURL(url: string): Promise<void> {
    if (this.loadError !== undefined) return Promise.reject(this.loadError)
    this.currentUrl = url
    this.currentTitle = url === 'about:blank' ? '' : `Loaded ${url}`
    return Promise.resolve()
  }

  close(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.emit('destroyed')
  }

  focus(): void {
    this.focusCalls += 1
  }

  setBackgroundThrottling(allowed: boolean): void {
    this.backgroundThrottling = allowed
  }

  setWindowOpenHandler(handler: (details: { readonly url: string }) => { readonly action: 'deny' }): void {
    this.windowOpenHandler = handler
  }
}

class FakeView implements AgentTabViewLike {
  readonly webContents: FakeWebContents
  bounds: AgentTabBounds | undefined
  visible = false

  constructor(id: number, readonly options: WebContentsViewConstructorOptions) {
    this.webContents = new FakeWebContents(id)
  }

  setBounds(bounds: AgentTabBounds): void {
    this.bounds = { ...bounds }
  }

  setVisible(visible: boolean): void {
    this.visible = visible
  }
}

class FakeWindow implements AgentTabBrowserWindowLike {
  destroyed = false
  readonly children: AgentTabViewLike[] = []
  readonly contentView = {
    addChildView: (view: AgentTabViewLike) => {
      if (!this.children.includes(view)) this.children.push(view)
    },
    removeChildView: (view: AgentTabViewLike) => {
      const idx = this.children.indexOf(view)
      if (idx >= 0) this.children.splice(idx, 1)
    },
  }

  constructor(readonly options?: BrowserWindowConstructorOptions) {}

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    this.destroyed = true
  }
}

type FakeBeforeRequestDetails = {
  readonly url: string
  readonly webContentsId?: number
  readonly resourceType?: string
}
type FakeBeforeRequestListener = (
  details: FakeBeforeRequestDetails,
  cb: (res: { readonly cancel: boolean }) => void,
) => void

class FakeSession extends EventEmitter implements AgentTabSessionLike {
  permissionRequestHandler: ((wc: unknown, perm: string, cb: (granted: boolean) => void) => void) | undefined
  permissionCheckHandler: (() => boolean) | undefined
  devicePermissionHandler: (() => boolean) | undefined
  displayMediaHandler: ((req: unknown, cb: (streams: Record<string, never>) => void) => void) | undefined
  beforeRequestHandler: FakeBeforeRequestListener | undefined
  spellCheckerEnabled: boolean | undefined
  ntlmDomains: string | undefined
  configureCount = 0
  clearStorageCalls = 0

  readonly webRequest = {
    onBeforeRequest: (listener: FakeBeforeRequestListener) => {
      this.beforeRequestHandler = listener
    },
  }

  setPermissionRequestHandler(handler: (wc: unknown, perm: string, cb: (granted: boolean) => void) => void): void {
    this.configureCount += 1
    this.permissionRequestHandler = handler
  }

  setPermissionCheckHandler(handler: () => boolean): void {
    this.permissionCheckHandler = handler
  }

  setDevicePermissionHandler(handler: () => boolean): void {
    this.devicePermissionHandler = handler
  }

  setDisplayMediaRequestHandler(handler: (req: unknown, cb: (streams: Record<string, never>) => void) => void): void {
    this.displayMediaHandler = handler
  }

  setSpellCheckerEnabled(enable: boolean): void {
    this.spellCheckerEnabled = enable
  }

  clearStorageData(): Promise<void> {
    this.clearStorageCalls += 1
    return Promise.resolve()
  }

  allowNTLMCredentialsForDomains(domains: string): void {
    this.ntlmDomains = domains
  }
}

interface TestHarness {
  readonly factory: AgentTabElectronFactory
  readonly hostWindows: FakeWindow[]
  readonly views: FakeView[]
  readonly sessions: Map<string, FakeSession>
  readonly createdDirs: string[]
  readonly sent: DesktopToHostAgentTabMessage[]
  readonly dockWindow: FakeWindow
  hostUrl: string | undefined
  dockAvailable: boolean
  readonly manager: DesktopAgentTabViews
}

function createHarness(): TestHarness {
  const hostWindows: FakeWindow[] = []
  const views: FakeView[] = []
  const sessions = new Map<string, FakeSession>()
  const createdDirs: string[] = []
  const sent: DesktopToHostAgentTabMessage[] = []
  const dockWindow = new FakeWindow()
  let nextWcId = 100

  let hostUrl: string | undefined = 'http://127.0.0.1:43210/?token=secret'
  let dockAvailable = true
  const factory: AgentTabElectronFactory = {
    createHostWindow: (options) => {
      const win = new FakeWindow(options)
      hostWindows.push(win)
      return win
    },
    createWebContentsView: (options) => {
      const view = new FakeView(nextWcId++, options)
      views.push(view)
      return view
    },
    sessionFromPartition: (partition) => {
      let sess = sessions.get(partition)
      if (sess === undefined) {
        sess = new FakeSession()
        sessions.set(partition, sess)
      }
      return sess
    },
  }

  const manager = new DesktopAgentTabViews({
    hostUrl: () => hostUrl,
    getDockWindow: () => dockAvailable ? dockWindow : undefined,
    sendToHost: (msg) => { sent.push(msg) },
    electron: factory,
    ensureDirectory: (dirPath) => { createdDirs.push(dirPath) },
  })
  return {
    factory,
    hostWindows,
    views,
    sessions,
    createdDirs,
    sent,
    dockWindow,
    get hostUrl() { return hostUrl },
    set hostUrl(value) { hostUrl = value },
    get dockAvailable() { return dockAvailable },
    set dockAvailable(value) { dockAvailable = value },
    manager,
  }
}

const tempRoots: string[] = []
const runningHosts: DesktopHostProcess[] = []

afterEach(async () => {
  await Promise.all(runningHosts.splice(0).map(host => host.stop()))
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe('DesktopAgentTabViews', () => {
  it('derives deterministic persist:agent-<24 hex> partitions disjoint from sidebar guests and configures sessions once', async () => {
    const p1 = agentTabPartitionName('resident-alpha')
    const p2 = agentTabPartitionName('resident-beta')
    expect(p1).toMatch(/^persist:agent-[0-9a-f]{24}$/u)
    expect(p1).toBe(agentTabPartitionName('resident-alpha'))
    expect(p1).not.toBe(p2)
    expect(p1.startsWith(AGENT_TAB_PARTITION_PREFIX)).toBe(true)
    expect(p1.startsWith('orsus-sidebar-browser-')).toBe(false)
    expect(() => agentTabPartitionName('   ')).toThrow('partitionKey must be non-empty')

    const h = createHarness()
    expect(h.hostWindows).toHaveLength(0)

    await h.manager.handleHostMessage({
      type: 'agentTab.open',
      requestId: 1,
      tabId: 'tab-1',
      partitionKey: 'resident-alpha',
      workspaceDir: '/tmp/ws-alpha',
    })
    await h.manager.handleHostMessage({
      type: 'agentTab.open',
      requestId: 2,
      tabId: 'tab-2',
      partitionKey: 'resident-alpha',
      workspaceDir: '/tmp/ws-alpha',
    })

    // Lazy hidden host window created once with non-throttled sandboxed preferences.
    expect(h.hostWindows).toHaveLength(1)
    expect(h.hostWindows[0]!.options).toMatchObject({
      show: false,
      focusable: false,
      skipTaskbar: process.platform !== 'darwin',
      webPreferences: {
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    })

    // Session configured strictly once for the shared partition.
    const sess = h.sessions.get(p1)!
    expect(sess.configureCount).toBe(1)
    expect(sess.spellCheckerEnabled).toBe(false)
    expect(sess.ntlmDomains).toBe('')

    // WebContentsView carries hardened webPreferences + isolated partition.
    expect(h.views[0]!.options.webPreferences).toMatchObject({
      partition: p1,
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      disableDialogs: true,
      disableBlinkFeatures: 'PaymentRequest,CredentialManagement',
    })
    expect(h.views[0]!.webContents.backgroundThrottling).toBe(false)
    expect(h.hostWindows[0]!.children).toEqual([h.views[0], h.views[1]])
    expect(h.sent[0]).toMatchObject({
      type: 'agentTab.opened',
      requestId: 1,
      tabId: 'tab-1',
      partition: p1,
      url: 'about:blank',
    })
  })

  it('enforces default-deny permissions, login suppression, and certificate suppression', async () => {
    const h = createHarness()
    await h.manager.handleHostMessage({
      type: 'agentTab.open',
      requestId: 1,
      tabId: 'tab-perm',
      partitionKey: 'agent-perm',
      workspaceDir: '/tmp/ws-perm',
    })
    const sess = h.sessions.get(agentTabPartitionName('agent-perm'))!
    for (const permission of ['media', 'geolocation', 'notifications', 'midi', 'pointerLock', 'openExternal', 'payment-handler']) {
      let granted: boolean | undefined
      sess.permissionRequestHandler!(h.views[0]!.webContents, permission, (ok) => { granted = ok })
      expect(granted).toBe(false)
    }
    expect(sess.permissionCheckHandler!()).toBe(false)
    expect(sess.devicePermissionHandler!()).toBe(false)
    let streams: Record<string, never> | undefined
    sess.displayMediaHandler!({}, (result) => { streams = result })
    expect(streams).toEqual({})

    const loginEvent = { preventDefault: vi.fn() }
    const loginCb = vi.fn()
    h.views[0]!.webContents.emit('login', loginEvent, {}, {}, loginCb)
    expect(loginEvent.preventDefault).toHaveBeenCalledOnce()
    expect(loginCb).toHaveBeenCalledOnce()

    const certEvent = { preventDefault: vi.fn() }
    const certCb = vi.fn()
    h.views[0]!.webContents.emit('select-client-certificate', certEvent, 'https://example.com', [], certCb)
    expect(certEvent.preventDefault).toHaveBeenCalledOnce()
    expect(certCb).toHaveBeenCalledOnce()

    const webviewEvent = { preventDefault: vi.fn() }
    h.views[0]!.webContents.emit('will-attach-webview', webviewEvent)
    expect(webviewEvent.preventDefault).toHaveBeenCalledOnce()
  })

  it('routes will-download exclusively into workspaceDir/downloads and rejects path traversal', async () => {
    const workspaceDir = resolve('/tmp/orsus-agent-workspace')
    expect(resolveAgentTabDownloadPath(workspaceDir, 'report.pdf')).toBe(resolve(workspaceDir, 'downloads', 'report.pdf'))
    expect(resolveAgentTabDownloadPath(workspaceDir, 'a:b?c.txt')).toBe(resolve(workspaceDir, 'downloads', 'a_b_c.txt'))
    for (const unsafe of ['', '..', '.', '../secret.txt', '../../etc/passwd', '..\\evil.exe', 'sub/file.txt', 'a\u0000b.txt']) {
      expect(resolveAgentTabDownloadPath(workspaceDir, unsafe)).toBeUndefined()
    }

    const h = createHarness()
    await h.manager.handleHostMessage({
      type: 'agentTab.open',
      requestId: 1,
      tabId: 'tab-dl',
      partitionKey: 'agent-dl',
      workspaceDir,
    })
    const sess = h.sessions.get(agentTabPartitionName('agent-dl'))!
    const wc = h.views[0]!.webContents

    const goodSavePath = vi.fn()
    const goodCancel = vi.fn()
    const goodItem: AgentTabDownloadItemLike = {
      getFilename: () => 'invoice.pdf',
      setSavePath: goodSavePath,
      cancel: goodCancel,
    }
    sess.emit('will-download', {}, goodItem, wc)
    expect(h.createdDirs).toContain(resolve(workspaceDir, 'downloads'))
    expect(goodSavePath).toHaveBeenCalledWith(resolve(workspaceDir, 'downloads', 'invoice.pdf'))
    expect(goodCancel).not.toHaveBeenCalled()

    const traversalSavePath = vi.fn()
    const traversalCancel = vi.fn()
    const traversalItem: AgentTabDownloadItemLike = {
      getFilename: () => '../../etc/passwd',
      setSavePath: traversalSavePath,
      cancel: traversalCancel,
    }
    sess.emit('will-download', {}, traversalItem, wc)
    expect(traversalSavePath).not.toHaveBeenCalled()
    expect(traversalCancel).toHaveBeenCalledOnce()

    // Unowned WebContents download is canceled.
    const orphanCancel = vi.fn()
    const orphanItem: AgentTabDownloadItemLike = {
      getFilename: () => 'ok.txt',
      setSavePath: vi.fn(),
      cancel: orphanCancel,
    }
    sess.emit('will-download', {}, orphanItem, {})
    expect(orphanCancel).toHaveBeenCalledOnce()
  })

  it('blocks Host loopback, forbidden schemes, credentials, and disallowed sites across navigation and requests', async () => {
    const hostUrl = 'http://127.0.0.1:43210/?token=secret'
    expect(matchesAgentTabSitePattern(new URL('https://sub.docs.example/a'), '*.docs.example')).toBe(true)
    expect(matchesAgentTabSitePattern(new URL('https://notdocs.example/a'), '*.docs.example')).toBe(false)
    expect(matchesAgentTabSitePattern(new URL('https://api.example:8443/v1'), 'https://api.example:8443')).toBe(true)
    expect(isOrsusHostLoopbackUrl(new URL('http://localhost:43210/api/sessions'), hostUrl)).toBe(true)
    expect(isOrsusHostLoopbackUrl(new URL('http://127.0.0.1:9999/ok'), hostUrl)).toBe(false)

    const policy = { allowedSites: ['*.allowed.example'], blockedSites: ['secret.allowed.example'] }
    expect(isAgentTabNavigationAllowed('https://app.allowed.example/home', policy, hostUrl)).toBe(true)
    expect(isAgentTabNavigationAllowed('https://secret.allowed.example/home', policy, hostUrl)).toBe(false)
    expect(isAgentTabNavigationAllowed('https://other.example/', policy, hostUrl)).toBe(false)
    expect(isAgentTabNavigationAllowed('chrome://settings', policy, hostUrl)).toBe(false)
    expect(isAgentTabNavigationAllowed('devtools://devtools/bundled/inspector.html', policy, hostUrl)).toBe(false)
    expect(isAgentTabNavigationAllowed('file:///etc/passwd', policy, hostUrl)).toBe(false)
    expect(isAgentTabNavigationAllowed('javascript:alert(1)', policy, hostUrl)).toBe(false)
    expect(isAgentTabNavigationAllowed('http://127.0.0.1:43210/api', policy, hostUrl)).toBe(false)
    expect(isAgentTabNavigationAllowed('https://user:pass@app.allowed.example/', policy, hostUrl)).toBe(false)

    const h = createHarness()
    // Disallowed initialUrl fails fast without opening a view.
    await h.manager.handleHostMessage({
      type: 'agentTab.open',
      requestId: 1,
      tabId: 'tab-blocked-init',
      partitionKey: 'agent-nav',
      workspaceDir: '/tmp/ws-nav',
      initialUrl: 'file:///etc/passwd',
    })
    expect(h.sent.at(-1)).toMatchObject({
      type: 'agentTab.error',
      requestId: 1,
      tabId: 'tab-blocked-init',
      code: 'NAVIGATION_BLOCKED',
    })
    expect(h.views).toHaveLength(0)

    await h.manager.handleHostMessage({
      type: 'agentTab.open',
      requestId: 2,
      tabId: 'tab-nav',
      partitionKey: 'agent-nav',
      workspaceDir: '/tmp/ws-nav',
      initialUrl: 'https://app.allowed.example/',
      allowedSites: ['*.allowed.example'],
      blockedSites: ['secret.allowed.example'],
    })
    const wc = h.views[0]!.webContents
    const sess = h.sessions.get(agentTabPartitionName('agent-nav'))!

    // will-navigate blocks forbidden and out-of-policy URLs, allows in-policy URLs.
    const blockedNav = { preventDefault: vi.fn() }
    wc.emit('will-navigate', blockedNav, 'chrome://settings')
    expect(blockedNav.preventDefault).toHaveBeenCalledOnce()

    const blockedSiteNav = { preventDefault: vi.fn() }
    wc.emit('will-navigate', blockedSiteNav, 'https://secret.allowed.example/')
    expect(blockedSiteNav.preventDefault).toHaveBeenCalledOnce()

    const allowedNav = { preventDefault: vi.fn() }
    wc.emit('will-navigate', allowedNav, 'https://app.allowed.example/next')
    expect(allowedNav.preventDefault).not.toHaveBeenCalled()

    // will-frame-navigate & will-redirect enforce policy on mainFrame only.
    const mainFrameNav = { preventDefault: vi.fn(), isMainFrame: true, url: 'http://localhost:43210/api' }
    wc.emit('will-frame-navigate', mainFrameNav)
    expect(mainFrameNav.preventDefault).toHaveBeenCalledOnce()

    const redirectEvent = { preventDefault: vi.fn() }
    wc.emit('will-redirect', redirectEvent, 'https://other.example/', false, true)
    expect(redirectEvent.preventDefault).toHaveBeenCalledOnce()

    // setWindowOpenHandler always denies popups.
    expect(wc.windowOpenHandler!({ url: 'https://app.allowed.example/popup' })).toEqual({ action: 'deny' })

    // webRequest.onBeforeRequest blocks Host loopback, credentials, file://, chrome://, and blocked mainFrame.
    const checkRequest = (url: string, resourceType?: string): boolean => {
      let canceled = false
      sess.beforeRequestHandler!({ url, webContentsId: wc.id, ...(resourceType === undefined ? {} : { resourceType }) }, (res) => {
        canceled = res.cancel
      })
      return canceled
    }
    expect(checkRequest('http://127.0.0.1:43210/api')).toBe(true)
    expect(checkRequest('http://localhost:43210/api')).toBe(true)
    expect(checkRequest('file:///etc/passwd')).toBe(true)
    expect(checkRequest('chrome://version')).toBe(true)
    expect(checkRequest('devtools://devtools')).toBe(true)
    expect(checkRequest('https://user:pass@app.allowed.example/')).toBe(true)
    expect(checkRequest('https://secret.allowed.example/', 'mainFrame')).toBe(true)
    expect(checkRequest('https://app.allowed.example/', 'mainFrame')).toBe(false)
    expect(checkRequest('data:text/plain;base64,QQ==')).toBe(false)

    // CDP Page.navigate also rejects disallowed URLs before reaching debugger.sendCommand.
    await h.manager.handleHostMessage({
      type: 'agentTab.cdpCommand',
      requestId: 3,
      tabId: 'tab-nav',
      method: 'Page.navigate',
      params: { url: 'http://127.0.0.1:43210/admin' },
    })
    expect(h.sent.at(-1)).toMatchObject({
      type: 'agentTab.cdpResponse',
      requestId: 3,
      tabId: 'tab-nav',
      error: { code: -32000 },
    })
  })

  it('relays CDP commands and debugger events, supports dock reparenting, and disposes cleanly', async () => {
    const h = createHarness()
    await h.manager.handleHostMessage({
      type: 'agentTab.open',
      requestId: 10,
      tabId: 'tab-cdp',
      partitionKey: 'agent-cdp',
      workspaceDir: '/tmp/ws-cdp',
    })
    const view = h.views[0]!
    const wc = view.webContents
    expect(wc.debugger.attached).toBe(true)
    expect(wc.debugger.attachVersion).toBe('1.3')

    // Forward CDP command + sessionId and receive cdpResponse.
    wc.debugger.sendHandler = async (method, params, sessionId) => ({ echoMethod: method, params, sessionId })
    await h.manager.handleHostMessage({
      type: 'agentTab.cdpCommand',
      requestId: 11,
      tabId: 'tab-cdp',
      method: 'Runtime.evaluate',
      params: { expression: '1+1' },
      sessionId: 'child-1',
    })
    expect(h.sent.at(-1)).toEqual({
      type: 'agentTab.cdpResponse',
      requestId: 11,
      tabId: 'tab-cdp',
      result: { echoMethod: 'Runtime.evaluate', params: { expression: '1+1' }, sessionId: 'child-1' },
    })

    // Debugger message events forward as agentTab.cdpEvent.
    wc.debugger.emitCdpMessage('Page.frameNavigated', { frame: { url: 'https://example.com/' } }, 'child-1')
    expect(h.sent.at(-1)).toEqual({
      type: 'agentTab.cdpEvent',
      tabId: 'tab-cdp',
      method: 'Page.frameNavigated',
      params: { frame: { url: 'https://example.com/' } },
      sessionId: 'child-1',
    })

    // Reparent to dock and back to hidden.
    const dockBounds: AgentTabBounds = { x: 40, y: 80, width: 640, height: 480 }
    await h.manager.handleHostMessage({
      type: 'agentTab.reparent',
      requestId: 12,
      tabId: 'tab-cdp',
      mode: 'dock',
      bounds: dockBounds,
    })
    expect(h.sent.at(-1)).toEqual({
      type: 'agentTab.reparented',
      requestId: 12,
      tabId: 'tab-cdp',
      mode: 'dock',
    })
    expect(h.hostWindows[0]!.children).toHaveLength(0)
    expect(h.dockWindow.children).toEqual([view])
    expect(view.bounds).toEqual(dockBounds)
    expect(view.visible).toBe(true)

    await h.manager.handleHostMessage({
      type: 'agentTab.setVisibility',
      tabId: 'tab-cdp',
      visible: false,
    })
    expect(view.visible).toBe(false)

    await h.manager.handleHostMessage({
      type: 'agentTab.reparent',
      requestId: 13,
      tabId: 'tab-cdp',
      mode: 'hidden',
    })
    expect(h.dockWindow.children).toHaveLength(0)
    expect(h.hostWindows[0]!.children).toEqual([view])
    expect(h.manager.inspect()[0]).toMatchObject({ tabId: 'tab-cdp', parentMode: 'hidden', visible: false })

    // Dock unavailable reports DOCK_UNAVAILABLE.
    h.dockAvailable = false
    await h.manager.handleHostMessage({
      type: 'agentTab.reparent',
      requestId: 14,
      tabId: 'tab-cdp',
      mode: 'dock',
    })
    expect(h.sent.at(-1)).toMatchObject({
      type: 'agentTab.error',
      requestId: 14,
      tabId: 'tab-cdp',
      code: 'DOCK_UNAVAILABLE',
    })

    // Dispose detaches debuggers, closes views, destroys hidden host window, and is idempotent.
    h.manager.dispose()
    h.manager.dispose()
    expect(wc.debugger.attached).toBe(false)
    expect(wc.destroyed).toBe(true)
    expect(h.hostWindows[0]!.destroyed).toBe(true)
    expect(h.manager.inspect()).toEqual([])

    await h.manager.handleHostMessage({
      type: 'agentTab.close',
      requestId: 15,
      tabId: 'tab-cdp',
    })
    expect(h.sent.at(-1)).toMatchObject({
      type: 'agentTab.error',
      requestId: 15,
      tabId: 'tab-cdp',
      code: 'DISPOSED',
    })
  })
})

describe('agentTab host protocol validators and DesktopHostProcess IPC', () => {
  it('validates all Host-to-Main and Main-to-Host agentTab messages and rejects malformed payloads', () => {
    const validHostMessages: HostToDesktopAgentTabMessage[] = [
      {
        type: 'agentTab.open',
        requestId: 1,
        tabId: 't1',
        partitionKey: 'res-1',
        workspaceDir: '/ws',
        initialUrl: 'https://example.com',
        allowedSites: ['example.com'],
        blockedSites: ['bad.example.com'],
      },
      { type: 'agentTab.clearPartition', requestId: 7, partitionKey: 'agent-2' },
      { type: 'agentTab.close', requestId: 2, tabId: 't1' },
      { type: 'agentTab.cdpCommand', requestId: 3, tabId: 't1', method: 'Page.navigate', params: { url: 'https://example.com' }, sessionId: 's1' },
      { type: 'agentTab.setVisibility', tabId: 't1', visible: true, bounds: { x: 0, y: 0, width: 800, height: 600 } },
      { type: 'agentTab.reparent', requestId: 4, tabId: 't1', mode: 'dock', bounds: { x: 10, y: 20, width: 500, height: 400 } },
    ]
    for (const msg of validHostMessages) {
      expect(parseHostToDesktopAgentTabMessage(msg)).toEqual(msg)
    }

    const invalidHostPayloads: unknown[] = [
      { type: 'agentTab.clearPartition', requestId: 8, partitionKey: '  ' },
      { type: 'agentTab.clearPartition', requestId: -1, partitionKey: 'agent-2' },
      null,
      { type: 'agentTab.open', requestId: -1, tabId: 't1', partitionKey: 'p', workspaceDir: '/ws' },
      { type: 'agentTab.open', requestId: 1, tabId: '', partitionKey: 'p', workspaceDir: '/ws' },
      { type: 'agentTab.open', requestId: 1, tabId: 't1', partitionKey: 'p', workspaceDir: '/ws', allowedSites: [''] },
      { type: 'agentTab.cdpCommand', requestId: 1, tabId: 't1', method: 'Page.enable', params: ['not-record'] },
      { type: 'agentTab.setVisibility', tabId: 't1', visible: true, bounds: { x: 0, y: 0, width: -1, height: 10 } },
      { type: 'agentTab.reparent', requestId: 1, tabId: 't1', mode: 'popup' },
      { type: 'screen.state', state: { kind: 'idle' } },
    ]
    for (const bad of invalidHostPayloads) {
      expect(parseHostToDesktopAgentTabMessage(bad)).toBeUndefined()
    }

    const validDesktopMessages: DesktopToHostAgentTabMessage[] = [
      { type: 'agentTab.partitionCleared', requestId: 7, partitionKey: 'agent-2' },
      { type: 'agentTab.error', requestId: 8, tabId: '', code: 'PARTITION_CLEAR_FAILED', message: 'Failed' },
      { type: 'agentTab.opened', requestId: 1, tabId: 't1', targetId: 'tgt-1', partition: 'persist:agent-0123456789abcdef01234567', url: 'about:blank', title: '' },
      { type: 'agentTab.closed', requestId: 2, tabId: 't1', reason: 'closed' },
      { type: 'agentTab.cdpResponse', requestId: 3, tabId: 't1', result: { value: 42 } },
      { type: 'agentTab.cdpResponse', requestId: 4, tabId: 't1', error: { code: -32000, message: 'blocked' } },
      { type: 'agentTab.cdpEvent', tabId: 't1', method: 'Page.frameNavigated', params: { frame: { url: 'https://example.com' } } },
      { type: 'agentTab.reparented', requestId: 5, tabId: 't1', mode: 'hidden' },
      { type: 'agentTab.error', requestId: 6, tabId: 't1', code: 'NAVIGATION_BLOCKED', message: 'denied' },
    ]
    for (const msg of validDesktopMessages) {
      expect(parseDesktopToHostAgentTabMessage(msg)).toEqual(msg)
    }

    const invalidDesktopPayloads: unknown[] = [
      undefined,
      { type: 'agentTab.opened', requestId: 1, tabId: 't1', targetId: '', partition: 'p', url: '', title: '' },
      { type: 'agentTab.cdpResponse', requestId: 1, tabId: 't1', result: {}, error: { code: -1, message: 'both' } },
      { type: 'agentTab.cdpEvent', tabId: 't1', method: '', params: {} },
      { type: 'agentTab.reparented', requestId: 1, tabId: 't1', mode: 'floating' },
      { type: 'agentTab.error', tabId: 't1', code: '', message: 'x' },
    ]
    for (const bad of invalidDesktopPayloads) {
      expect(parseDesktopToHostAgentTabMessage(bad)).toBeUndefined()
    }
  })

  it('forwards agentTab.* IPC messages bidirectionally through DesktopHostProcess', async () => {
    const project = mkdtempSync(join(tmpdir(), 'orsus-desktop-agent-tab-ipc-'))
    tempRoots.push(project)
    const packageRoot = join(project, 'node_modules', '@moonweaveai', 'orsus-desktop-host')
    mkdirSync(join(packageRoot, 'lib'), { recursive: true })
    writeFileSync(join(packageRoot, 'package.json'), '{"name":"@moonweaveai/orsus-desktop-host","type":"module"}\n')
    writeFileSync(join(packageRoot, 'lib', 'index.js'), `
      process.on('message', (msg) => {
        if (msg.type === 'agentTab.opened' && msg.requestId === 1) {
          process.send({ type: 'agentTab.close', requestId: 2, tabId: msg.tabId })
        } else if (msg.type === 'agentTab.closed' && msg.requestId === 2) {
          process.send({ type: 'ready', url: 'http://127.0.0.1:44444/' })
        } else if (msg.type === 'shutdown') {
          process.send({ type: 'shutdown-complete' }, () => process.disconnect())
        }
      })
      process.send({
        type: 'agentTab.open',
        requestId: 1,
        tabId: 'ipc-tab-1',
        partitionKey: 'resident-ipc',
        workspaceDir: '/tmp/ws-ipc',
      })
    `)

    const received: HostToDesktopAgentTabMessage[] = []
    const host = new DesktopHostProcess(
      process.execPath,
      project,
      project,
      undefined,
      process.env,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (message) => {
        received.push(message)
        if (message.type === 'agentTab.open') {
          host.sendAgentTabMessage({
            type: 'agentTab.opened',
            requestId: message.requestId,
            tabId: message.tabId,
            targetId: 'ipc-target-1',
            partition: agentTabPartitionName(message.partitionKey),
            url: 'about:blank',
            title: '',
          })
        } else if (message.type === 'agentTab.close') {
          host.sendAgentTabMessage({
            type: 'agentTab.closed',
            requestId: message.requestId,
            tabId: message.tabId,
            reason: 'closed',
          })
        }
      },
    )
    runningHosts.push(host)

    const ready = await host.start()
    expect(ready.url).toBe('http://127.0.0.1:44444/')
    expect(received.map(m => m.type)).toEqual(['agentTab.open', 'agentTab.close'])
  })

  it('locks agent CDP input and focuses webContents while reparented in dock, then restores offscreen bounds on handback', async () => {
    const h = createHarness()
    await h.manager.handleHostMessage({
      type: 'agentTab.open',
      requestId: 20,
      tabId: 'tab-signin',
      partitionKey: 'agent-signin',
      workspaceDir: '/tmp/ws-signin',
    })
    const view = h.views[0]!
    expect(view.bounds).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
    expect(view.webContents.focusCalls).toBe(0)

    const dockRect: AgentTabBounds = { x: 420, y: 64, width: 520, height: 640 }
    await h.manager.handleHostMessage({
      type: 'agentTab.reparent',
      requestId: 21,
      tabId: 'tab-signin',
      mode: 'dock',
      bounds: dockRect,
    })
    expect(view.webContents.focusCalls).toBe(1)
    expect(view.bounds).toEqual(dockRect)
    expect(h.manager.inspect()[0]).toMatchObject({ parentMode: 'dock', visible: true, inputLocked: true })

    // Agent CDP input and script evaluation are blocked while human sign-in is active.
    await h.manager.handleHostMessage({
      type: 'agentTab.cdpCommand',
      requestId: 22,
      tabId: 'tab-signin',
      method: 'Input.insertText',
      params: { text: 'should-not-run' },
    })
    const insertReply = h.sent.at(-1) as {
      readonly type?: string
      readonly requestId?: number
      readonly tabId?: string
      readonly error?: { readonly code?: number; readonly message?: string }
    }
    expect(insertReply.type).toBe('agentTab.cdpResponse')
    expect(insertReply.requestId).toBe(22)
    expect(insertReply.tabId).toBe('tab-signin')
    expect(insertReply.error?.code).toBe(-32000)
    expect(insertReply.error?.message).toContain('AGENT_TAB_TAKEOVER_ACTIVE')
    await h.manager.handleHostMessage({
      type: 'agentTab.cdpCommand',
      requestId: 23,
      tabId: 'tab-signin',
      method: 'Runtime.evaluate',
      params: { expression: 'document.querySelector("input[type=password]").value' },
    })
    const evalReply = h.sent.at(-1) as {
      readonly type?: string
      readonly requestId?: number
      readonly tabId?: string
      readonly error?: { readonly code?: number; readonly message?: string }
    }
    expect(evalReply.type).toBe('agentTab.cdpResponse')
    expect(evalReply.requestId).toBe(23)
    expect(evalReply.tabId).toBe('tab-signin')
    expect(evalReply.error?.code).toBe(-32000)
    expect(evalReply.error?.message).toContain('AGENT_TAB_TAKEOVER_ACTIVE')
    // Non-input metadata command remains permitted.
    await h.manager.handleHostMessage({
      type: 'agentTab.cdpCommand',
      requestId: 24,
      tabId: 'tab-signin',
      method: 'Page.stopScreencast',
    })
    expect(h.sent.at(-1)).toMatchObject({
      type: 'agentTab.cdpResponse',
      requestId: 24,
      tabId: 'tab-signin',
      result: {},
    })

    // Hand back to offscreen restores original offscreen viewport bounds and unlocks CDP input.
    await h.manager.handleHostMessage({
      type: 'agentTab.reparent',
      requestId: 25,
      tabId: 'tab-signin',
      mode: 'hidden',
    })
    expect(view.bounds).toEqual({ x: 0, y: 0, width: 1280, height: 800 })
    expect(h.manager.inspect()[0]).toMatchObject({ parentMode: 'hidden', visible: false, inputLocked: false })
    expect(view.visible).toBe(false)
    await h.manager.handleHostMessage({ type: 'agentTab.setVisibility', tabId: 'tab-signin', visible: true })
    expect(view.visible).toBe(true)
    expect(h.manager.inspect()[0]).toMatchObject({ parentMode: 'hidden', visible: true, inputLocked: false })

    await h.manager.handleHostMessage({
      type: 'agentTab.cdpCommand',
      requestId: 26,
      tabId: 'tab-signin',
      method: 'Input.insertText',
      params: { text: 'hello' },
    })
    expect(h.sent.at(-1)).toMatchObject({
      type: 'agentTab.cdpResponse',
      requestId: 26,
      tabId: 'tab-signin',
      result: {},
    })

    const clear = { type: 'agentTab.clearPartition', requestId: 27, partitionKey: 'agent-signin' } as const
    await h.manager.handleHostMessage(clear)
    expect(h.sent.at(-1)).toMatchObject({ type: 'agentTab.error', code: 'PARTITION_CLEAR_FAILED' })
    const partition = agentTabPartitionName('agent-signin')
    expect(h.sessions.get(partition)?.clearStorageCalls).toBe(0)
    await h.manager.handleHostMessage({ type: 'agentTab.close', requestId: 28, tabId: 'tab-signin' })
    await h.manager.handleHostMessage({ ...clear, requestId: 29 })
    expect(h.sent.at(-1)).toEqual({ type: 'agentTab.partitionCleared', requestId: 29, partitionKey: 'agent-signin' })
    expect(h.sessions.get(partition)?.clearStorageCalls).toBe(1)
  })

  it('keeps a close during target discovery from reopening the tab or navigating a destroyed view', async () => {
    const h = createHarness()
    const open = h.manager.handleHostMessage({
      type: 'agentTab.open', requestId: 1, tabId: 'pending', partitionKey: 'a', workspaceDir: '/workspace',
      initialUrl: 'https://example.com',
    })
    await h.manager.handleHostMessage({ type: 'agentTab.close', requestId: 2, tabId: 'pending' })
    await open
    expect(h.manager.inspect()).toEqual([])
    expect(h.views[0]?.webContents.destroyed).toBe(true)
    expect(h.views[0]?.webContents.currentUrl).toBe('about:blank')
    expect(h.sent).toEqual([{ type: 'agentTab.closed', requestId: 2, tabId: 'pending', reason: 'closed' }])
  })

  it('isolates clearing from concurrent opens and drops stale completion after a host restart', async () => {
    const h = createHarness()
    const clear = { type: 'agentTab.clearPartition', requestId: 1, partitionKey: 'a' } as const
    const open = { type: 'agentTab.open', requestId: 2, tabId: 'first', partitionKey: 'a', workspaceDir: '/workspace' } as const
    const pending = h.manager.handleHostMessage(clear)
    await h.manager.handleHostMessage(open)
    expect(h.sent[0]).toMatchObject({ type: 'agentTab.error', code: 'PARTITION_BUSY' })
    h.manager.closeAll()
    await pending
    expect(h.sent).toHaveLength(1)
    await h.manager.handleHostMessage({ ...open, tabId: 'second', partitionKey: 'b' })
    expect(h.sent.at(-1)).toMatchObject({ type: 'agentTab.opened', tabId: 'second' })
    const session = h.sessions.get(agentTabPartitionName('a'))!
    vi.spyOn(session, 'clearStorageData').mockRejectedValueOnce(new Error('personal path'))
    await h.manager.handleHostMessage(clear)
    expect(h.sent.at(-1)).toMatchObject({ type: 'agentTab.error', requestId: 1, code: 'PARTITION_CLEAR_FAILED' })
    expect(JSON.stringify(h.sent)).not.toContain('personal path')
    await h.manager.handleHostMessage(clear)
    expect(h.sent.at(-1)).toMatchObject({ type: 'agentTab.partitionCleared', requestId: 1 })
    expect(h.sessions.get(agentTabPartitionName('b'))?.clearStorageCalls).toBe(0)
  })
})

describe('the person’s shared browser tab', () => {
  const tabId = 'agent-tab-session-a-0123456789ab'

  async function adopt() {
    const contents = new FakeWebContents(7)
    contents.currentUrl = 'https://example.com/'
    const shared = { takenOver: false, active: true }
    const agentActivity = vi.fn()
    const sent: DesktopToHostAgentTabMessage[] = []
    const manager = new DesktopAgentTabViews({
      hostUrl: () => 'http://127.0.0.1:43210/', getDockWindow: () => undefined,
      sendToHost: (message) => { sent.push(message) },
      shared: {
        sharedTabs: () => shared.active ? [{ contents, takenOver: shared.takenOver }] : [],
        agentActivity,
      },
    })
    await manager.handleHostMessage({ type: 'agentTab.open', requestId: 1, tabId, partitionKey: 'a', workspaceDir: '/tmp/ws' })
    const run = async (method: string) => {
      await manager.handleHostMessage({ type: 'agentTab.cdpCommand', requestId: 2, tabId, method })
      return sent.at(-1)
    }
    return { contents, shared, agentActivity, sent, manager, run }
  }

  it('lets an agent drive it, marks the agent, and keeps sign-in data and the tab itself out of reach', async () => {
    const h = await adopt()
    expect(h.sent[0]).toMatchObject({ type: 'agentTab.opened', url: 'https://example.com/' })
    expect(await h.run('Input.dispatchMouseEvent')).toMatchObject({ result: { ok: true } })
    expect(h.agentActivity).toHaveBeenCalledWith('session-a', 7)
    expect(await h.run('Network.getAllCookies')).toHaveProperty('error')
    expect(await h.run('Page.close')).toHaveProperty('error')
  })

  it('holds input while taken over and leaves the page open when sharing stops', async () => {
    const h = await adopt()
    h.shared.takenOver = true
    expect(await h.run('Input.dispatchMouseEvent')).toHaveProperty('error')
    h.shared.active = false
    h.manager.sharingChanged({ added: false, busy: [] })
    expect(h.sent.at(-1)).toMatchObject({ type: 'agentTab.closed', reason: 'sharing-changed' })
    expect(h.contents.destroyed).toBe(false)
    expect(h.contents.debugger.attached).toBe(false)
  })
})

describe('shared tab edges', () => {
  it('treats every loopback spelling as the Host', () => {
    for (const address of ['http://0.0.0.0:43210/', 'http://x.localhost:43210/', 'http://127.0.0.2:43210/', 'http://[::ffff:127.0.0.1]:43210/']) {
      expect(isOrsusHostLoopbackUrl(new URL(address), 'http://127.0.0.1:43210/')).toBe(true)
    }
  })

  it('does not adopt a tab whose sharing stops while the debugger answers, and relays no cookie headers', async () => {
    const contents = new FakeWebContents(8)
    let active = true
    const sent: DesktopToHostAgentTabMessage[] = []
    const manager = new DesktopAgentTabViews({
      hostUrl: () => undefined, sendToHost: (message) => { sent.push(message) },
      shared: { sharedTabs: () => active ? [{ contents, takenOver: false }] : [], agentActivity: () => {} },
    })
    const open = (requestId: number, tabId: string) =>
      manager.handleHostMessage({ type: 'agentTab.open', requestId, tabId, partitionKey: 'a', workspaceDir: '/tmp/ws' })
    const pending = open(1, 'agent-tab-a-0123456789ab')
    active = false
    manager.sharingChanged({ added: false, busy: [] })
    await pending
    expect(sent.at(-1)).toMatchObject({ type: 'agentTab.error', code: 'TAB_NOT_FOUND' })
    expect(contents.debugger.attached).toBe(false)

    active = true
    await open(2, 'agent-tab-a-ba9876543210')
    sent.length = 0
    contents.debugger.emitCdpMessage('Network.requestWillBeSentExtraInfo', { headers: { Cookie: 'x' } })
    expect(sent).toEqual([])
    manager.dispose()

    const failing = new FakeWebContents(9)
    failing.debugger.sendHandler = async () => { throw new Error('target discovery failed') }
    const failSent: DesktopToHostAgentTabMessage[] = []
    const failManager = new DesktopAgentTabViews({
      hostUrl: () => undefined, sendToHost: (message) => { failSent.push(message) },
      shared: { sharedTabs: () => [{ contents: failing, takenOver: false }], agentActivity: () => {} },
    })
    await failManager.handleHostMessage({
      type: 'agentTab.open', requestId: 3, tabId: 'agent-tab-fail-0123456789ab', partitionKey: 'a', workspaceDir: '/tmp/ws',
    })
    expect(failSent.at(-1)).toMatchObject({ type: 'agentTab.error', code: 'DEBUGGER_ATTACH_FAILED' })
    expect(failing.debugger.attached).toBe(false)
    failManager.dispose()
  })
})

describe('sharing while agents have their own tabs', () => {
  it('keeps the tab of an agent at work until its turn ends and closes an idle one at once', async () => {
    vi.useFakeTimers()
    try {
      const h = createHarness()
      const shared: FakeWebContents[] = []
      const manager = new DesktopAgentTabViews({
        hostUrl: () => undefined, sendToHost: (message) => { h.sent.push(message) }, electron: h.factory,
        shared: { sharedTabs: () => shared.map(contents => ({ contents, takenOver: false })), agentActivity: () => {} },
      })
      const open = (requestId: number, tabId: string) =>
        manager.handleHostMessage({ type: 'agentTab.open', requestId, tabId, partitionKey: tabId, workspaceDir: '/tmp/ws' })
      await open(1, 'agent-tab-busy-0123456789ab')
      await open(2, 'agent-tab-quiet-0123456789ab')
      await vi.advanceTimersByTimeAsync(60_000)
      shared.push(new FakeWebContents(7), new FakeWebContents(8))
      manager.sharingChanged({ added: true, busy: ['busy'] })
      expect(manager.inspect().map(tab => tab.tabId)).toEqual(['agent-tab-busy-0123456789ab'])
      // Two agents opening now drive two different shared tabs.
      await open(3, 'agent-tab-x-0123456789ab')
      await open(4, 'agent-tab-y-0123456789ab')
      expect(shared.map(contents => contents.debugger.attached)).toEqual([true, true])
      manager.agentIdle('busy')
      expect(manager.inspect()).toEqual([])
      manager.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
