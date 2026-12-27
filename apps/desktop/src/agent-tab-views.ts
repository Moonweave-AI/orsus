/**
 * Main-process lifecycle and isolation policy for agent-owned `WebContentsView` browser tabs.
 * Each tab runs in a deterministic `persist:agent-<hash>` partition disjoint from Sidebar guests
 * and the primary application session, renders inside a hidden offscreen host window while collapsed,
 * attaches `webContents.debugger` for scoped CDP relay, and supports reparenting into the dock window.
 * @module
 */

import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import * as electronModule from 'electron'
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Session,
  WebContentsView,
  WebContentsViewConstructorOptions,
} from 'electron'
import type {
  AgentTabBounds,
  AgentTabCdpCommandMessage,
  AgentTabCloseMessage,
  AgentTabOpenMessage,
  AgentTabReparentMessage,
  AgentTabReparentMode,
  AgentTabSetVisibilityMessage,
  DesktopToHostAgentTabMessage,
  HostToDesktopAgentTabMessage,
} from './host-protocol.ts'
import { isLoopbackHost } from '@moonweaveai/orsus-http-proxy'
import { AGENT_IDLE_MS } from './browser-guests.ts'

/** Partition prefix reserved exclusively for agent-owned browser tabs. */
export const AGENT_TAB_PARTITION_PREFIX = 'persist:agent-'

/** Default offscreen viewport width in logical DIPs when callers omit initial bounds. */
export const DEFAULT_AGENT_TAB_WIDTH = 1280

/** Default offscreen viewport height in logical DIPs when callers omit initial bounds. */
export const DEFAULT_AGENT_TAB_HEIGHT = 800

const CDP_PROTOCOL_VERSION = '1.3'
const CDP_REFUSED_ERROR_CODE = -32000
const FORBIDDEN_FILENAME_CHARS = /[<>:"|?*\u0000-\u001f]/gu

const LOCKED_DOCK_CDP_PREFIXES = ['Input.'] as const
const LOCKED_DOCK_CDP_METHODS = new Set([
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
  'DOM.setAttributeValue',
  'DOM.setAttributesAsText',
  'DOM.setNodeValue',
  'DOM.focus',
])

function isBlockedDuringDockTakeover(method: string): boolean {
  return LOCKED_DOCK_CDP_PREFIXES.some(prefix => method.startsWith(prefix))
    || LOCKED_DOCK_CDP_METHODS.has(method)
}

function assertNever(value: never): never {
  throw new Error(`desktop agent tabs: unexpected discriminant ${String(value)}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function defaultPortForProtocol(protocol: string): string {
  if (protocol === 'http:' || protocol === 'ws:') return '80'
  if (protocol === 'https:' || protocol === 'wss:') return '443'
  return ''
}

function effectivePort(url: URL): string {
  return url.port !== '' ? url.port : defaultPortForProtocol(url.protocol)
}

/**
 * Derive the isolated persistent Electron session partition name for one agent partition key.
 * Strictly disjoint from Sidebar guest partitions (`orsus-sidebar-browser-*`) and the default session.
 * @param partitionKey - Non-empty stable agent or resident isolation key.
 * @returns Partition string beginning with {@link AGENT_TAB_PARTITION_PREFIX}.
 */
export function agentTabPartitionName(partitionKey: string): string {
  const trimmed = partitionKey.trim()
  if (trimmed.length === 0) {
    throw new Error('desktop agent tabs: partitionKey must be non-empty')
  }
  const digest = createHash('sha256').update(trimmed).digest('hex').slice(0, 24)
  return `${AGENT_TAB_PARTITION_PREFIX}${digest}`
}

/** Per-tab site navigation allow/block lists enforced on main-frame navigation and popups. */
export interface AgentTabNavigationPolicy {
  /** When defined, only URLs matching at least one entry may navigate; an empty array denies all external sites. */
  readonly allowedSites?: readonly string[]
  /** URLs matching any entry are always denied, taking precedence over `allowedSites`. */
  readonly blockedSites?: readonly string[]
}

/**
 * Check whether an `http:`/`https:` URL matches a host, `host:port`, wildcard subdomain, or origin rule.
 * @param url - Parsed candidate URL.
 * @param pattern - Site rule such as `example.com`, `*.example.com`, `127.0.0.1:8080`, or `https://example.com`.
 * @returns `true` when the URL matches the pattern.
 */
export function matchesAgentTabSitePattern(url: URL, pattern: string): boolean {
  const rule = pattern.trim().toLowerCase()
  if (rule.length === 0) return false
  if (rule.includes('://')) {
    if (!URL.canParse(rule)) return false
    const parsedRule = new URL(rule)
    return parsedRule.protocol === url.protocol
      && parsedRule.hostname.toLowerCase() === url.hostname.toLowerCase()
      && effectivePort(parsedRule) === effectivePort(url)
  }
  if (rule.startsWith('*.')) {
    const suffix = rule.slice(2)
    if (suffix.length === 0) return false
    const host = url.hostname.toLowerCase()
    return host === suffix || host.endsWith(`.${suffix}`)
  }
  if (rule.includes(':') && !rule.startsWith('[')) {
    const idx = rule.lastIndexOf(':')
    const ruleHost = rule.slice(0, idx)
    const rulePort = rule.slice(idx + 1)
    return url.hostname.toLowerCase() === ruleHost && effectivePort(url) === rulePort
  }
  return url.hostname.toLowerCase() === rule
}

/**
 * Determine whether a candidate URL points to the authenticated Orsus Host loopback endpoint.
 * @param url - Candidate URL.
 * @param hostUrl - Current authenticated Host URL, if running.
 * @returns `true` when the URL targets the Host's loopback port.
 */
export function isOrsusHostLoopbackUrl(url: URL, hostUrl: string | undefined): boolean {
  if (hostUrl === undefined || !URL.canParse(hostUrl)) return false
  const host = new URL(hostUrl)
  if (effectivePort(url) !== effectivePort(host)) return false
  const hostname = url.hostname.toLowerCase()
  const hostHostname = host.hostname.toLowerCase()
  return hostname === hostHostname || isLoopbackHost(hostname)
}

/**
 * Check whether an agent browser tab may navigate to `rawUrl` under fixed security invariants and site rules.
 * Always blocks `chrome:`, `devtools:`, `file:`, `javascript:`, credentials-in-URL, and the Host loopback URL.
 * @param rawUrl - Candidate top-level URL.
 * @param policy - Per-tab allow/block site policy.
 * @param hostUrl - Current authenticated Orsus Host URL, if running.
 * @returns `true` when navigation is permitted.
 */
export function isAgentTabNavigationAllowed(
  rawUrl: string,
  policy: AgentTabNavigationPolicy,
  hostUrl?: string,
): boolean {
  if (rawUrl === 'about:blank') return true
  if (!URL.canParse(rawUrl)) return false
  const url = new URL(rawUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username !== '' || url.password !== '') return false
  if (isOrsusHostLoopbackUrl(url, hostUrl)) return false
  if (policy.blockedSites !== undefined) {
    for (const pattern of policy.blockedSites) {
      if (matchesAgentTabSitePattern(url, pattern)) return false
    }
  }
  if (policy.allowedSites !== undefined) {
    return policy.allowedSites.some(pattern => matchesAgentTabSitePattern(url, pattern))
  }
  return true
}

/**
 * Resolve a safe download destination exclusively inside `<workspaceDir>/downloads/`.
 * Rejects empty names, null bytes, path separators, and any `..` traversal sequence.
 * @param workspaceDir - Absolute workspace directory bound to the agent tab.
 * @param suggestedFilename - Untrusted filename reported by Chromium `DownloadItem.getFilename()`.
 * @returns Absolute target path strictly inside `<workspaceDir>/downloads/`, or `undefined` when rejected.
 */
export function resolveAgentTabDownloadPath(workspaceDir: string, suggestedFilename: string): string | undefined {
  if (workspaceDir.trim().length === 0) return undefined
  if (suggestedFilename.length === 0 || suggestedFilename.includes('\u0000')) return undefined
  if (suggestedFilename.includes('..') || suggestedFilename.includes('/') || suggestedFilename.includes('\\')) {
    return undefined
  }
  const cleaned = suggestedFilename.replace(FORBIDDEN_FILENAME_CHARS, '_').trim().replace(/^\.+/u, '')
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') return undefined
  const downloadsDir = resolve(workspaceDir, 'downloads')
  const candidate = resolve(downloadsDir, cleaned)
  const rel = relative(downloadsDir, candidate)
  if (rel.length === 0 || rel.startsWith('..') || isAbsolute(rel) || !candidate.startsWith(`${downloadsDir}${sep}`)) {
    return undefined
  }
  return candidate
}

/** Minimal debugger contract required by {@link DesktopAgentTabViews} for CDP relay. */
export interface AgentTabDebuggerLike {
  attach(protocolVersion?: string): void
  detach(): void
  isAttached(): boolean
  sendCommand(method: string, commandParams?: Record<string, unknown>, sessionId?: string): Promise<unknown>
  on(event: 'message', listener: (event: unknown, method: string, params: unknown, sessionId: string) => void): void
  on(event: 'detach', listener: (event: unknown, reason: string) => void): void
}

/** Minimal `WebContents` contract required by {@link DesktopAgentTabViews}. */
export interface AgentTabWebContentsLike {
  readonly id: number
  readonly debugger: AgentTabDebuggerLike
  isDestroyed(): boolean
  getURL(): string
  getTitle(): string
  loadURL(url: string): Promise<void>
  close(opts?: { waitForBeforeUnload?: boolean }): void
  focus?(): void
  setBackgroundThrottling?(allowed: boolean): void
  setWindowOpenHandler(handler: (details: { readonly url: string }) => { readonly action: 'deny' }): void
  on(event: 'will-navigate', listener: (event: { preventDefault(): void }, url: string) => void): void
  on(event: 'will-frame-navigate', listener: (event: { preventDefault(): void; readonly isMainFrame: boolean; readonly url: string }) => void): void
  on(event: 'will-redirect', listener: (event: { preventDefault(): void }, url: string, isInPlace: boolean, isMainFrame: boolean) => void): void
  on(event: 'will-attach-webview', listener: (event: { preventDefault(): void }) => void): void
  on(event: 'login', listener: (event: { preventDefault(): void }, details: unknown, authInfo: unknown, callback: () => void) => void): void
  on(event: 'select-client-certificate', listener: (event: { preventDefault(): void }, url: string, list: unknown, callback: () => void) => void): void
  once(event: 'destroyed', listener: () => void): void
}

/** Minimal `WebContentsView` contract required by {@link DesktopAgentTabViews}. */
export interface AgentTabViewLike {
  readonly webContents: AgentTabWebContentsLike
  setBounds(bounds: AgentTabBounds): void
  setVisible(visible: boolean): void
}

/** Minimal `View` container contract (`BrowserWindow.contentView`). */
export interface AgentTabContentViewLike {
  addChildView(view: AgentTabViewLike): void
  removeChildView(view: AgentTabViewLike): void
}

/** Minimal `BrowserWindow` contract for the hidden offscreen host and optional dock window. */
export interface AgentTabBrowserWindowLike {
  readonly contentView: AgentTabContentViewLike
  isDestroyed(): boolean
  destroy(): void
}

/** Minimal `DownloadItem` contract for workspace-confined download routing. */
export interface AgentTabDownloadItemLike {
  getFilename(): string
  setSavePath(path: string): void
  cancel(): void
}

/** Minimal `Session` contract configured once per isolated agent partition. */
export interface AgentTabSessionLike {
  setPermissionRequestHandler(
    handler: (webContents: unknown, permission: string, callback: (granted: boolean) => void) => void,
  ): void
  setPermissionCheckHandler(handler: () => boolean): void
  setDevicePermissionHandler?(handler: () => boolean): void
  setDisplayMediaRequestHandler?(handler: (request: unknown, callback: (streams: Record<string, never>) => void) => void): void
  setSpellCheckerEnabled?(enable: boolean): void
  allowNTLMCredentialsForDomains?(domains: string): void
  clearStorageData?(): Promise<void>
  on(event: 'will-download', listener: (event: unknown, item: AgentTabDownloadItemLike, webContents: unknown) => void): void
  readonly webRequest: {
    onBeforeRequest(
      listener: (
        details: { readonly url: string; readonly webContentsId?: number; readonly resourceType?: string },
        callback: (response: { readonly cancel: boolean }) => void,
      ) => void,
    ): void
  }
}

/** Injectable Electron factory seam for deterministic Node testing without launching Electron. */
export interface AgentTabElectronFactory {
  createHostWindow(options: BrowserWindowConstructorOptions): AgentTabBrowserWindowLike
  createWebContentsView(options: WebContentsViewConstructorOptions): AgentTabViewLike
  sessionFromPartition(partition: string): AgentTabSessionLike
}

const realWebContentsViews = new WeakMap<AgentTabViewLike, WebContentsView>()
const adaptedElectronWindows = new WeakMap<BrowserWindow, AgentTabBrowserWindowLike>()

/**
 * Wrap a live Electron `BrowserWindow` in the minimal {@link AgentTabBrowserWindowLike} adapter
 * so views created by the default Electron factory can be mounted and reparented safely.
 * @param window - Live Electron `BrowserWindow`.
 * @returns Cached minimal window adapter.
 */
export function adaptElectronWindowForAgentTab(window: BrowserWindow): AgentTabBrowserWindowLike {
  const existing = adaptedElectronWindows.get(window)
  if (existing !== undefined) return existing
  const adapted: AgentTabBrowserWindowLike = {
    contentView: {
      addChildView: (view) => {
        const real = realWebContentsViews.get(view)
        if (real !== undefined) window.contentView.addChildView(real)
      },
      removeChildView: (view) => {
        const real = realWebContentsViews.get(view)
        if (real !== undefined) window.contentView.removeChildView(real)
      },
    },
    isDestroyed: () => window.isDestroyed(),
    destroy: () => { window.destroy() },
  }
  adaptedElectronWindows.set(window, adapted)
  return adapted
}

function createRealElectronFactory(): AgentTabElectronFactory {
  const adaptSession = (browserSession: Session): AgentTabSessionLike => ({
    setPermissionRequestHandler: (handler) => {
      browserSession.setPermissionRequestHandler((webContents, permission, callback) => {
        handler(webContents, permission, callback)
      })
    },
    setPermissionCheckHandler: (handler) => {
      browserSession.setPermissionCheckHandler(() => handler())
    },
    setDevicePermissionHandler: (handler) => {
      browserSession.setDevicePermissionHandler(() => handler())
    },
    setDisplayMediaRequestHandler: (handler) => {
      browserSession.setDisplayMediaRequestHandler((request, callback) => {
        handler(request, callback)
      })
    },
    setSpellCheckerEnabled: (enable) => {
      browserSession.setSpellCheckerEnabled(enable)
    },
    allowNTLMCredentialsForDomains: (domains) => {
      browserSession.allowNTLMCredentialsForDomains(domains)
    },
    clearStorageData: () => browserSession.clearStorageData(),
    on: (_event, listener) => {
      browserSession.on('will-download', (downloadEvent, item, webContents) => {
        listener(downloadEvent, item, webContents)
      })
    },
    webRequest: {
      onBeforeRequest: (listener) => {
        browserSession.webRequest.onBeforeRequest((details, callback) => {
          listener(details, (response) => { callback(response) })
        })
      },
    },
  })

  const adaptView = (view: WebContentsView): AgentTabViewLike => {
    const wc = view.webContents
    const dbg = wc.debugger
    const adaptedWebContents: AgentTabWebContentsLike = {
      get id() { return wc.id },
      debugger: {
        attach: (protocolVersion) => { dbg.attach(protocolVersion) },
        detach: () => { dbg.detach() },
        isAttached: () => dbg.isAttached(),
        sendCommand: (method, commandParams, sessionId) => dbg.sendCommand(method, commandParams, sessionId),
        on: (event: 'message' | 'detach', listener: (...args: never[]) => void) => {
          if (event === 'message') {
            const cb = listener as (event: unknown, method: string, params: unknown, sessionId: string) => void
            dbg.on('message', (ev, method, params, sessionId) => { cb(ev, method, params, sessionId) })
          } else {
            const cb = listener as (event: unknown, reason: string) => void
            dbg.on('detach', (ev, reason) => { cb(ev, reason) })
          }
        },
      },
      isDestroyed: () => wc.isDestroyed(),
      getURL: () => wc.getURL(),
      getTitle: () => wc.getTitle(),
      loadURL: url => wc.loadURL(url),
      close: (opts) => {
        if (opts?.waitForBeforeUnload === undefined) wc.close()
        else wc.close({ waitForBeforeUnload: opts.waitForBeforeUnload })
      },
      focus: () => { wc.focus() },
      setBackgroundThrottling: (allowed) => { wc.setBackgroundThrottling(allowed) },
      setWindowOpenHandler: (handler) => { wc.setWindowOpenHandler(details => handler(details)) },
      on: (event: string, listener: (...args: never[]) => void) => {
        switch (event) {
          case 'will-navigate':
            wc.on('will-navigate', (ev, url) => { (listener as (e: { preventDefault(): void }, u: string) => void)(ev, url) })
            break
          case 'will-frame-navigate':
            wc.on('will-frame-navigate', (ev) => { (listener as (e: { preventDefault(): void; readonly isMainFrame: boolean; readonly url: string }) => void)(ev) })
            break
          case 'will-redirect':
            wc.on('will-redirect', (ev, url, isInPlace, isMainFrame) => { (listener as (e: { preventDefault(): void }, u: string, i: boolean, m: boolean) => void)(ev, url, isInPlace, isMainFrame) })
            break
          case 'will-attach-webview':
            wc.on('will-attach-webview', (ev) => { (listener as (e: { preventDefault(): void }) => void)(ev) })
            break
          case 'login':
            wc.on('login', (ev, details, authInfo, callback) => { (listener as (e: { preventDefault(): void }, d: unknown, a: unknown, c: () => void) => void)(ev, details, authInfo, () => { callback() }) })
            break
          case 'select-client-certificate':
            wc.on('select-client-certificate', (ev, url, list, callback) => { (listener as (e: { preventDefault(): void }, u: string, l: unknown, c: () => void) => void)(ev, url, list, () => { (callback as () => void)() }) })
            break
          default:
            break
        }
      },
      once: (_event, listener) => { wc.once('destroyed', () => { listener() }) },
    }
    const adapted: AgentTabViewLike = {
      webContents: adaptedWebContents,
      setBounds: (bounds) => { view.setBounds(bounds) },
      setVisible: (visible) => { view.setVisible(visible) },
    }
    realWebContentsViews.set(adapted, view)
    return adapted
  }

  return {
    createHostWindow: options => adaptElectronWindowForAgentTab(new electronModule.BrowserWindow(options)),
    createWebContentsView: options => adaptView(new electronModule.WebContentsView(options)),
    sessionFromPartition: partition => adaptSession(electronModule.session.fromPartition(partition)),
  }
}

/** Configuration and collaborators for {@link DesktopAgentTabViews}. */
export interface DesktopAgentTabViewsOptions {
  /** Returns the current authenticated Orsus Host URL, which agent tabs cannot request. */
  readonly hostUrl: () => string | undefined
  /** Returns the primary application window used as the dock parent when reparenting into `'dock'` mode. */
  readonly getDockWindow?: () => AgentTabBrowserWindowLike | undefined
  /** Forward one validated Main-to-Host agent-tab message to the Desktop Host child process. */
  readonly sendToHost: (message: DesktopToHostAgentTabMessage) => void
  /** Default viewport width in logical DIPs for newly created views; defaults to {@link DEFAULT_AGENT_TAB_WIDTH}. */
  readonly defaultWidth?: number
  /** Default viewport height in logical DIPs for newly created views; defaults to {@link DEFAULT_AGENT_TAB_HEIGHT}. */
  readonly defaultHeight?: number
  /** Optional injectable Electron factory for unit tests; defaults to Electron's live classes. */
  readonly electron?: AgentTabElectronFactory
  /** The person's shared browser tab, which new agent tabs use instead of a private view. */
  readonly shared?: SharedBrowserTabs
  /** Optional directory-creation hook for downloads; defaults to `mkdirSync(dir, { recursive: true })`. */
  readonly ensureDirectory?: (dirPath: string) => void
}

interface ManagedAgentTab {
  readonly tabId: string
  readonly partition: string
  readonly workspaceDir: string
  readonly policy: AgentTabNavigationPolicy
  readonly view: AgentTabViewLike
  targetId: string
  parentMode: AgentTabReparentMode
  parentWindow: AgentTabBrowserWindowLike
  visible: boolean
  bounds: AgentTabBounds
  offscreenBounds: AgentTabBounds
  inputLocked: boolean
  closed: boolean
  /** CDP commands not yet answered. */
  inFlight: number
  lastCommand: number
  /** Set when a tab was shared while this one was at work; it closes when its Session goes idle. */
  superseded: boolean
}

/** The parts of the person's own browser guest an agent drives once it is shared. */
export interface SharedTabContents {
  readonly id: number
  readonly debugger: {
    attach(protocolVersion?: string): void
    detach(): void
    isAttached(): boolean
    sendCommand(method: string, commandParams?: Record<string, unknown>, sessionId?: string): Promise<unknown>
    on(event: 'message', listener: (event: unknown, method: string, params: unknown, sessionId: string) => void): unknown
    removeListener(event: 'message', listener: (event: unknown, method: string, params: unknown, sessionId: string) => void): unknown
  }
  isDestroyed(): boolean
  getURL(): string
  getTitle(): string
}

/** One tab the person shares with agents. */
export interface SharedTab {
  readonly contents: SharedTabContents
  readonly takenOver: boolean
}

/** The browser tabs the person shares with agents. */
export interface SharedBrowserTabs {
  /** @returns the shared guests, newest first. */
  sharedTabs(): readonly SharedTab[]
  /** @param sessionId - agent acting on a shared guest. @param contentsId - that guest. */
  agentActivity(sessionId: string, contentsId: number): void
}

// Agent tab ids are `agent-tab-<session>-<random>`.
function sessionOfTab(tabId: string): string {
  return /^agent-tab-(.+)-[0-9a-f]{12}$/u.exec(tabId)?.[1] ?? tabId
}

interface AdoptedTab {
  readonly tabId: string
  readonly contents: SharedTabContents
  readonly policy: AgentTabNavigationPolicy
  readonly relay: (event: unknown, method: string, params: unknown, sessionId: string) => void
}

// The person's sign-in data and their tab itself stay out of an agent's reach.
const SHARED_REFUSED =
  /^(?:(?:Network|Storage)\.(?:get\w*Cookies|setCookies?|deleteCookies|clear\w*)|Page\.close|Network\.clearBrowser\w+)$/u
const SHARED_ACTING = /^(?:Input\.|Runtime\.|DOM\.|Accessibility\.|Page\.(?:navigate|reload|captureScreenshot|getFrameTree))/u
const SHARED_HELD = /^(?:Input\.|Runtime\.(?:evaluate|callFunctionOn)|DOM\.(?:set|focus|remove)|Page\.(?:navigate|reload))/u

/** Read-only diagnostic snapshot of one active agent tab managed by {@link DesktopAgentTabViews}. */
export interface AgentTabViewSnapshot {
  readonly tabId: string
  readonly targetId: string
  readonly partition: string
  readonly workspaceDir: string
  readonly parentMode: AgentTabReparentMode
  readonly visible: boolean
  readonly inputLocked: boolean
  readonly bounds: AgentTabBounds
}

/**
 * Owns isolated `WebContentsView` agent browser tabs, their hidden offscreen host window,
 * one-time per-partition security policies, workspace-confined downloads, and `webContents.debugger` CDP relay.
 */
export class DesktopAgentTabViews {
  private readonly shared: SharedBrowserTabs | undefined
  private readonly adopted = new Map<string, AdoptedTab>()
  private readonly hostUrl: () => string | undefined
  private readonly getDockWindow: (() => AgentTabBrowserWindowLike | undefined) | undefined
  private readonly sendToHost: (message: DesktopToHostAgentTabMessage) => void
  private readonly defaultWidth: number
  private readonly defaultHeight: number
  private readonly electron: AgentTabElectronFactory
  private readonly ensureDirectory: (dirPath: string) => void
  private readonly configuredPartitions = new Set<string>()
  private readonly clearingPartitions = new Set<string>()
  private readonly tabs = new Map<string, ManagedAgentTab>()
  private readonly tabsByWebContents = new Map<unknown, ManagedAgentTab>()
  private readonly tabsByWebContentsId = new Map<number, ManagedAgentTab>()
  private hiddenHostWindow: AgentTabBrowserWindowLike | undefined
  private hostGeneration = 0
  private disposed = false

  /** @param options - Host URL resolver, dock window provider, IPC sender, and optional Electron factory. */
  constructor(options: DesktopAgentTabViewsOptions) {
    this.hostUrl = options.hostUrl
    this.shared = options.shared
    this.getDockWindow = options.getDockWindow
    this.sendToHost = options.sendToHost
    this.defaultWidth = options.defaultWidth ?? DEFAULT_AGENT_TAB_WIDTH
    this.defaultHeight = options.defaultHeight ?? DEFAULT_AGENT_TAB_HEIGHT
    if (!Number.isSafeInteger(this.defaultWidth) || this.defaultWidth < 1
      || !Number.isSafeInteger(this.defaultHeight) || this.defaultHeight < 1) {
      throw new Error('desktop agent tabs: default viewport dimensions must be positive integers')
    }
    this.electron = options.electron ?? createRealElectronFactory()
    this.ensureDirectory = options.ensureDirectory ?? ((dirPath: string) => {
      mkdirSync(dirPath, { recursive: true })
    })
  }

  /**
   * Dispatch one validated Host-to-Main agent-tab protocol message.
   * @param message - Validated command from the Desktop Host.
   * @returns Completion once the message has been handled and any reply sent.
   */
  async handleHostMessage(message: HostToDesktopAgentTabMessage): Promise<void> {
    if (message.type === 'agentTab.clearPartition') {
      const { requestId, partitionKey } = message
      const generation = this.hostGeneration
      const cleared = await this.clearPartitionStorage(partitionKey).catch(() => false)
      if (generation !== this.hostGeneration || this.disposed) return
      this.sendToHost(cleared
        ? { type: 'agentTab.partitionCleared', requestId, partitionKey }
        : {
          type: 'agentTab.error', requestId, tabId: '', code: 'PARTITION_CLEAR_FAILED',
          message: 'Close the agent’s browser tabs and retry clearing its browsing data.',
        })
      return
    }
    if (this.disposed) {
      if ('requestId' in message) {
        this.sendToHost({
          type: 'agentTab.error',
          requestId: message.requestId,
          tabId: message.tabId,
          code: 'DISPOSED',
          message: 'Agent tab view manager is disposed.',
        })
      }
      return
    }
    if ('tabId' in message && this.adopted.has(message.tabId)) {
      await this.handleShared(message)
      return
    }
    switch (message.type) {
      case 'agentTab.open':
        if ((this.shared?.sharedTabs().length ?? 0) > 0 && !this.tabs.has(message.tabId)) {
          await this.openShared(message)
          return
        }
        await this.openTab(message)
        return
      case 'agentTab.close':
        this.closeTab(message)
        return
      case 'agentTab.cdpCommand':
        await this.runCdpCommand(message)
        return
      case 'agentTab.setVisibility':
        this.setVisibility(message)
        return
      case 'agentTab.reparent':
        this.reparentTab(message)
        return
      default:
        assertNever(message)
    }
  }

  /**
   * Apply a sharing change. Agents leave tabs that are no longer shared. A newly shared tab replaces private tabs
   * that are not at work, so those agents' next call opens on it; a working one closes when its Session goes idle.
   * @param change - whether a tab was added, and the Sessions running a turn.
   */
  sharingChanged(change: { readonly added: boolean; readonly busy: readonly string[] }): void {
    const current = new Set(this.shared?.sharedTabs().map(tab => tab.contents))
    for (const tab of [...this.adopted.values()]) {
      if (!current.has(tab.contents)) this.dropShared(tab, undefined, 'sharing-changed')
    }
    if (!change.added) return
    for (const tab of [...this.tabs.values()]) {
      if (tab.parentMode === 'dock' || tab.inFlight > 0 || Date.now() - tab.lastCommand < AGENT_IDLE_MS
        || change.busy.includes(sessionOfTab(tab.tabId))) tab.superseded = true
      else this.teardownTab(tab, undefined, 'sharing-changed')
    }
  }

  /**
   * Close the private tabs that were kept for a working agent after a tab was shared.
   * @param sessionId - Session that finished its turn.
   */
  agentIdle(sessionId: string): void {
    if (this.shared?.sharedTabs().length === 0) return
    for (const tab of [...this.tabs.values()]) {
      // A tab in the dock holds the person's unfinished sign-in.
      if (tab.superseded && tab.parentMode !== 'dock' && sessionOfTab(tab.tabId) === sessionId) {
        this.teardownTab(tab, undefined, 'sharing-changed')
      }
    }
  }

  private async openShared(message: AgentTabOpenMessage): Promise<void> {
    const shared = this.shared?.sharedTabs() ?? []
    // A shared tab no other agent drives comes first.
    const contents = (shared.find(tab => ![...this.adopted.values()].some(other => other.contents === tab.contents))
      ?? shared[0])?.contents
    const refuse = (code: string, text: string): void => {
      this.sendToHost({ type: 'agentTab.error', requestId: message.requestId, tabId: message.tabId, code, message: text })
    }
    if (contents === undefined) { refuse('TAB_NOT_FOUND', 'The shared browser tab closed. Retry.'); return }
    const policy: AgentTabNavigationPolicy = {
      ...(message.allowedSites === undefined ? {} : { allowedSites: message.allowedSites }),
      ...(message.blockedSites === undefined ? {} : { blockedSites: message.blockedSites }),
    }
    const relay: AdoptedTab['relay'] = (_event, method, params, sessionId) => {
      // These events carry the Cookie headers of the person's signed-in pages.
      if (method.endsWith('ExtraInfo')) return
      this.sendToHost({
        type: 'agentTab.cdpEvent', tabId: message.tabId, method,
        ...(isRecord(params) ? { params } : {}),
        ...(sessionId.length > 0 ? { sessionId } : {}),
      })
    }
    let targetId = `agent-tab-${message.tabId}`
    const generation = this.hostGeneration
    try {
      if (!contents.debugger.isAttached()) contents.debugger.attach(CDP_PROTOCOL_VERSION)
      const reply: unknown = await contents.debugger.sendCommand('Target.getTargetInfo')
      if (isRecord(reply) && isRecord(reply.targetInfo) && typeof reply.targetInfo.targetId === 'string') {
        targetId = reply.targetInfo.targetId
      }
    } catch (error) {
      if (![...this.adopted.values()].some(other => other.contents === contents)
        && !contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach()
      refuse('DEBUGGER_ATTACH_FAILED', error instanceof Error ? error.message : String(error))
      return
    }
    // The person may stop sharing, or the Host restart, while the debugger answers.
    if (generation !== this.hostGeneration || this.disposed
      || this.shared?.sharedTabs().some(tab => tab.contents === contents) !== true) {
      if (![...this.adopted.values()].some(other => other.contents === contents)
        && !contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach()
      refuse('TAB_NOT_FOUND', 'The shared browser tab closed. Retry.')
      return
    }
    contents.debugger.on('message', relay)
    this.adopted.set(message.tabId, { tabId: message.tabId, contents, policy, relay })
    this.sendToHost({
      type: 'agentTab.opened', requestId: message.requestId, tabId: message.tabId, targetId,
      partition: agentTabPartitionName(message.partitionKey), url: contents.getURL(), title: contents.getTitle(),
    })
  }

  private async handleShared(message: Exclude<HostToDesktopAgentTabMessage, { type: 'agentTab.clearPartition' }>): Promise<void> {
    const tab = this.adopted.get(message.tabId)
    if (tab === undefined) return
    switch (message.type) {
      case 'agentTab.open':
        this.sendToHost({ type: 'agentTab.error', requestId: message.requestId, tabId: message.tabId,
          code: 'TAB_ALREADY_EXISTS', message: `Agent tab "${message.tabId}" is already open.` })
        return
      case 'agentTab.close':
        this.dropShared(tab, message.requestId, 'closed')
        return
      // The page is already on the person's screen.
      case 'agentTab.setVisibility': return
      case 'agentTab.reparent':
        this.sendToHost({ type: 'agentTab.reparented', requestId: message.requestId, tabId: message.tabId, mode: message.mode })
        return
      case 'agentTab.cdpCommand':
        await this.runShared(tab, message)
        return
      default: assertNever(message)
    }
  }

  private async runShared(tab: AdoptedTab, message: AgentTabCdpCommandMessage): Promise<void> {
    const reply = (outcome: { result: Record<string, unknown> } | { error: { code: number; message: string } }): void => {
      this.sendToHost({ type: 'agentTab.cdpResponse', requestId: message.requestId, tabId: message.tabId, ...outcome })
    }
    const refuse = (text: string): void => { reply({ error: { code: CDP_REFUSED_ERROR_CODE, message: text } }) }
    const shared = this.shared?.sharedTabs().find(row => row.contents === tab.contents)
    if (shared === undefined) { refuse('The person stopped sharing this tab.'); return }
    if (shared.takenOver && SHARED_HELD.test(message.method)) {
      refuse('AGENT_TAB_TAKEOVER_ACTIVE: the person took over this tab. Wait until they give it back.')
      return
    }
    if (SHARED_REFUSED.test(message.method)) { refuse(`${message.method} is not available on a shared tab.`); return }
    const destination = message.method === 'Page.navigate' && typeof message.params?.url === 'string'
      ? message.params.url : tab.contents.getURL()
    if (SHARED_ACTING.test(message.method) && !isAgentTabNavigationAllowed(destination, tab.policy, this.hostUrl())) {
      refuse(`Navigation blocked by agent tab policy: ${destination}`)
      return
    }
    if (SHARED_ACTING.test(message.method)) {
      this.shared?.agentActivity(sessionOfTab(tab.tabId), tab.contents.id)
    }
    try {
      const raw: unknown = await tab.contents.debugger.sendCommand(message.method, message.params, message.sessionId)
      if (this.adopted.get(tab.tabId) === tab) reply({ result: isRecord(raw) ? raw : {} })
    } catch (error) {
      if (this.adopted.get(tab.tabId) === tab) refuse(error instanceof Error ? error.message : String(error))
    }
  }

  private dropShared(tab: AdoptedTab, requestId: number | undefined, reason: string, notifyHost = true): void {
    this.adopted.delete(tab.tabId)
    if (!tab.contents.isDestroyed()) {
      tab.contents.debugger.removeListener('message', tab.relay)
      // The person's page stays open; only the last agent detaches the debugger.
      if (![...this.adopted.values()].some(other => other.contents === tab.contents) && tab.contents.debugger.isAttached()) {
        tab.contents.debugger.detach()
      }
    }
    if (notifyHost && !this.disposed) {
      this.sendToHost({ type: 'agentTab.closed', ...(requestId === undefined ? {} : { requestId }), tabId: tab.tabId, reason })
    }
  }

  /**
   * Inspect currently open agent tabs without exposing internal Electron objects.
   * @returns Immutable snapshots of all active tabs.
   */
  inspect(): readonly AgentTabViewSnapshot[] {
    return [...this.tabs.values()].map(tab => ({
      tabId: tab.tabId,
      targetId: tab.targetId,
      partition: tab.partition,
      workspaceDir: tab.workspaceDir,
      parentMode: tab.parentMode,
      visible: tab.visible,
      inputLocked: tab.inputLocked,
      bounds: { ...tab.bounds },
    }))
  }

  /**
   * Clear persistent cookies and storage for one isolated agent partition (BT-3 settings action).
   * @param partitionKey - Agent or resident partition key hashed to `persist:agent-<24 hex>`.
   * @returns True after Electron confirms removal. An active tab, pending clear or missing storage adapter prevents removal.
   */
  async clearPartitionStorage(partitionKey: string): Promise<boolean> {
    if (this.disposed) return false
    const partition = agentTabPartitionName(partitionKey)
    if (this.clearingPartitions.has(partition) || [...this.tabs.values()].some(tab => tab.partition === partition)) return false
    const session = this.electron.sessionFromPartition(partition)
    if (typeof session.clearStorageData !== 'function') return false
    this.clearingPartitions.add(partition)
    try {
      await session.clearStorageData()
      return true
    } finally {
      this.clearingPartitions.delete(partition)
    }
  }

  /**
   * Reparent an existing agent tab between the hidden offscreen host window and the main dock window.
   * Reparenting into `'dock'` locks agent CDP input and focuses the `WebContents` for human sign-in;
   * returning to `'hidden'` unlocks agent CDP input and restores offscreen viewport bounds.
   * @param tabId - Identifier of the open agent tab.
   * @param mode - Destination container (`'dock'` or `'hidden'`).
   * @param bounds - Optional new bounds in logical DIPs.
   * @returns `true` when reparenting succeeded, or `false` when the tab or dock window was unavailable.
   */
  reparent(tabId: string, mode: AgentTabReparentMode, bounds?: AgentTabBounds): boolean {
    const tab = this.tabs.get(tabId)
    if (tab === undefined || tab.closed || tab.view.webContents.isDestroyed()) return false
    const destination = mode === 'dock' ? this.getDockWindow?.() : this.ensureHiddenHostWindow()
    if (destination === undefined || destination.isDestroyed()) return false
    const previousMode = tab.parentMode
    if (previousMode === 'hidden' && mode === 'dock') {
      tab.offscreenBounds = { ...tab.bounds }
    }
    if (tab.parentWindow !== destination) {
      if (!tab.parentWindow.isDestroyed()) {
        tab.parentWindow.contentView.removeChildView(tab.view)
      }
      destination.contentView.addChildView(tab.view)
      tab.parentWindow = destination
    }
    tab.parentMode = mode
    if (mode === 'dock') {
      tab.inputLocked = true
      if (bounds !== undefined) {
        tab.bounds = { ...bounds }
        tab.view.setBounds(tab.bounds)
      }
      tab.visible = true
      tab.view.setVisible(true)
      tab.view.webContents.focus?.()
    } else {
      tab.inputLocked = false
      tab.bounds = bounds === undefined ? { ...tab.offscreenBounds } : { ...bounds }
      tab.view.setBounds(tab.bounds)
      tab.visible = false
      tab.view.setVisible(false)
    }
    return true
  }

  /**
   * Close every currently open agent tab while keeping the manager reusable for a restarted Host.
   * @param reason - Machine-readable closure reason emitted to the Host if connected.
   */
  closeAll(reason = 'reset'): void {
    this.hostGeneration++
    for (const tab of [...this.adopted.values()]) this.dropShared(tab, undefined, reason)
    for (const tab of [...this.tabs.values()]) {
      this.teardownTab(tab, undefined, reason)
    }
  }

  /** Detach all debuggers, close every agent tab view, and destroy the hidden offscreen host window. Idempotent. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const tab of [...this.adopted.values()]) this.dropShared(tab, undefined, 'disposed', false)
    for (const tab of [...this.tabs.values()]) {
      this.teardownTab(tab, undefined, 'disposed', false)
    }
    if (this.hiddenHostWindow !== undefined) {
      const host = this.hiddenHostWindow
      this.hiddenHostWindow = undefined
      if (!host.isDestroyed()) host.destroy()
    }
  }

  private ensureHiddenHostWindow(): AgentTabBrowserWindowLike {
    if (this.hiddenHostWindow !== undefined && !this.hiddenHostWindow.isDestroyed()) {
      return this.hiddenHostWindow
    }
    const window = this.electron.createHostWindow({
      show: false,
      width: this.defaultWidth,
      height: this.defaultHeight,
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
    this.hiddenHostWindow = window
    return window
  }

  private configurePartitionSessionOnce(partition: string): void {
    if (this.configuredPartitions.has(partition)) return
    const browserSession = this.electron.sessionFromPartition(partition)
    this.configuredPartitions.add(partition)

    // Default-deny all browser capabilities (camera, mic, geolocation, notifications, midi, pointerLock, openExternal, etc.).
    browserSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
      callback(false)
    })
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setDevicePermissionHandler?.(() => false)
    browserSession.setDisplayMediaRequestHandler?.((_request, callback) => {
      callback({})
    })
    browserSession.setSpellCheckerEnabled?.(false)
    browserSession.allowNTLMCredentialsForDomains?.('')

    browserSession.on('will-download', (_event, item, webContents) => {
      const tab = this.tabsByWebContents.get(webContents)
      if (tab === undefined || tab.closed) {
        item.cancel()
        return
      }
      const savePath = resolveAgentTabDownloadPath(tab.workspaceDir, item.getFilename())
      if (savePath === undefined) {
        item.cancel()
        return
      }
      try {
        this.ensureDirectory(resolve(tab.workspaceDir, 'downloads'))
        item.setSavePath(savePath)
      } catch (_dirError) {
        // Failing to prepare the workspace downloads directory cancels the download rather than falling back.
        item.cancel()
      }
    })

    browserSession.webRequest.onBeforeRequest((details, callback) => {
      if (!URL.canParse(details.url)) {
        callback({ cancel: true })
        return
      }
      const url = new URL(details.url)
      const isNetwork = url.protocol === 'http:' || url.protocol === 'https:'
        || url.protocol === 'ws:' || url.protocol === 'wss:'
      if (isNetwork) {
        const tab = details.webContentsId === undefined ? undefined : this.tabsByWebContentsId.get(details.webContentsId)
        const blockedMainFrame = details.resourceType === 'mainFrame' && tab !== undefined
          && !isAgentTabNavigationAllowed(details.url, tab.policy, this.hostUrl())
        const forbidden = url.username !== '' || url.password !== ''
          || isOrsusHostLoopbackUrl(url, this.hostUrl())
          || blockedMainFrame
        callback({ cancel: forbidden })
        return
      }
      const allowedNonNetwork = url.protocol === 'about:' || url.protocol === 'data:' || url.protocol === 'blob:'
      callback({ cancel: !allowedNonNetwork })
    })
  }

  private isCurrent(tab: ManagedAgentTab): boolean {
    return !this.disposed && !tab.closed && this.tabs.get(tab.tabId) === tab
  }

  private async openTab(message: AgentTabOpenMessage): Promise<void> {
    if (this.tabs.has(message.tabId)) {
      this.sendToHost({
        type: 'agentTab.error',
        requestId: message.requestId,
        tabId: message.tabId,
        code: 'TAB_ALREADY_EXISTS',
        message: `Agent tab "${message.tabId}" is already open.`,
      })
      return
    }
    const policy: AgentTabNavigationPolicy = {
      ...(message.allowedSites === undefined ? {} : { allowedSites: message.allowedSites }),
      ...(message.blockedSites === undefined ? {} : { blockedSites: message.blockedSites }),
    }
    const initialUrl = message.initialUrl ?? 'about:blank'
    if (!isAgentTabNavigationAllowed(initialUrl, policy, this.hostUrl())) {
      this.sendToHost({
        type: 'agentTab.error',
        requestId: message.requestId,
        tabId: message.tabId,
        code: 'NAVIGATION_BLOCKED',
        message: `Initial URL is blocked by agent tab navigation policy: ${initialUrl}`,
      })
      return
    }

    let partition: string
    try {
      partition = agentTabPartitionName(message.partitionKey)
    } catch (error) {
      this.sendToHost({
        type: 'agentTab.error',
        requestId: message.requestId,
        tabId: message.tabId,
        code: 'INVALID_PARTITION',
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }

    if (this.clearingPartitions.has(partition)) {
      this.sendToHost({
        type: 'agentTab.error', requestId: message.requestId, tabId: message.tabId, code: 'PARTITION_BUSY',
        message: 'Agent browser data is being cleared. Retry after it finishes.',
      })
      return
    }
    this.configurePartitionSessionOnce(partition)
    const hiddenWindow = this.ensureHiddenHostWindow()
    const view = this.electron.createWebContentsView({
      webPreferences: {
        partition,
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        plugins: false,
        navigateOnDragDrop: false,
        disableDialogs: true,
        spellcheck: false,
        disableBlinkFeatures: 'PaymentRequest,CredentialManagement',
        autoplayPolicy: 'user-gesture-required',
      },
    })
    const initialBounds: AgentTabBounds = { x: 0, y: 0, width: this.defaultWidth, height: this.defaultHeight }
    hiddenWindow.contentView.addChildView(view)
    view.setBounds(initialBounds)
    view.webContents.setBackgroundThrottling?.(false)

    const wc = view.webContents
    const allowNav = (url: string): boolean => isAgentTabNavigationAllowed(url, policy, this.hostUrl())
    wc.setWindowOpenHandler(({ url }) => {
      // Popups never open native Electron windows; check policy for completeness and always deny.
      void allowNav(url)
      return { action: 'deny' }
    })
    wc.on('will-navigate', (event, url) => {
      if (!allowNav(url)) event.preventDefault()
    })
    wc.on('will-frame-navigate', (event) => {
      if (event.isMainFrame && !allowNav(event.url)) event.preventDefault()
    })
    wc.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
      if (isMainFrame && !allowNav(url)) event.preventDefault()
    })
    wc.on('will-attach-webview', (event) => {
      event.preventDefault()
    })
    wc.on('login', (event, _details, _authInfo, callback) => {
      event.preventDefault()
      callback()
    })
    wc.on('select-client-certificate', (event, _url, _list, callback) => {
      event.preventDefault()
      callback()
    })

    try {
      wc.debugger.attach(CDP_PROTOCOL_VERSION)
    } catch (error) {
      if (!hiddenWindow.isDestroyed()) hiddenWindow.contentView.removeChildView(view)
      if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false })
      this.sendToHost({
        type: 'agentTab.error',
        requestId: message.requestId,
        tabId: message.tabId,
        code: 'DEBUGGER_ATTACH_FAILED',
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }

    const tab: ManagedAgentTab = {
      tabId: message.tabId,
      partition,
      workspaceDir: message.workspaceDir,
      policy,
      view,
      targetId: `agent-tab-${message.tabId}`,
      parentMode: 'hidden',
      parentWindow: hiddenWindow,
      visible: false,
      bounds: initialBounds,
      offscreenBounds: { ...initialBounds },
      inputLocked: false,
      closed: false,
      inFlight: 0,
      lastCommand: Date.now(),
      superseded: false,
    }
    this.tabs.set(message.tabId, tab)
    this.tabsByWebContents.set(wc, tab)
    this.tabsByWebContentsId.set(wc.id, tab)

    wc.debugger.on('message', (_event, method, params, sessionId) => {
      if (!this.isCurrent(tab)) return
      const normalizedParams = isRecord(params) ? params : undefined
      this.sendToHost({
        type: 'agentTab.cdpEvent',
        tabId: tab.tabId,
        method,
        ...(normalizedParams === undefined ? {} : { params: normalizedParams }),
        ...(sessionId.length > 0 ? { sessionId } : {}),
      })
    })
    wc.debugger.on('detach', (_event, reason) => {
      if (!this.isCurrent(tab)) return
      this.teardownTab(tab, undefined, `debugger-detached:${reason}`)
    })
    wc.once('destroyed', () => {
      if (!this.isCurrent(tab)) return
      this.teardownTab(tab, undefined, 'webcontents-destroyed')
    })

    try {
      const targetInfoReply: unknown = await wc.debugger.sendCommand('Target.getTargetInfo')
      if (isRecord(targetInfoReply) && isRecord(targetInfoReply.targetInfo)
        && typeof targetInfoReply.targetInfo.targetId === 'string'
        && targetInfoReply.targetInfo.targetId.length > 0) {
        tab.targetId = targetInfoReply.targetInfo.targetId
      }
    } catch (_probeError) {
      // Keep deterministic fallback targetId when Target.getTargetInfo is unavailable before first navigation.
    }

    if (!this.isCurrent(tab)) return
    try {
      await wc.loadURL(initialUrl)
    } catch (loadError) {
      if (this.isCurrent(tab)) {
        this.teardownTab(tab, undefined, 'initial-load-failed', false)
        this.sendToHost({
          type: 'agentTab.error',
          requestId: message.requestId,
          tabId: message.tabId,
          code: 'INITIAL_LOAD_FAILED',
          message: loadError instanceof Error ? loadError.message : String(loadError),
        })
      }
      return
    }

    if (!this.isCurrent(tab)) return
    this.sendToHost({
      type: 'agentTab.opened',
      requestId: message.requestId,
      tabId: tab.tabId,
      targetId: tab.targetId,
      partition: tab.partition,
      url: wc.getURL(),
      title: wc.getTitle(),
    })
  }

  private closeTab(message: AgentTabCloseMessage): void {
    const tab = this.tabs.get(message.tabId)
    if (tab === undefined) {
      this.sendToHost({
        type: 'agentTab.closed',
        requestId: message.requestId,
        tabId: message.tabId,
        reason: 'not-found',
      })
      return
    }
    this.teardownTab(tab, message.requestId, 'closed')
  }

  private async runCdpCommand(message: AgentTabCdpCommandMessage): Promise<void> {
    const tab = this.tabs.get(message.tabId)
    if (tab === undefined || tab.closed || tab.view.webContents.isDestroyed()) {
      this.sendToHost({
        type: 'agentTab.cdpResponse',
        requestId: message.requestId,
        tabId: message.tabId,
        error: { code: CDP_REFUSED_ERROR_CODE, message: `Agent tab "${message.tabId}" is not open.` },
      })
      return
    }
    if (tab.inputLocked && isBlockedDuringDockTakeover(message.method)) {
      this.sendToHost({
        type: 'agentTab.cdpResponse',
        requestId: message.requestId,
        tabId: message.tabId,
        error: {
          code: CDP_REFUSED_ERROR_CODE,
          message: `AGENT_TAB_TAKEOVER_ACTIVE: ${message.method} is blocked while the tab is reparented in the dock for human sign-in.`,
        },
      })
      return
    }
    if (message.method === 'Page.navigate' && typeof message.params?.url === 'string'
      && !isAgentTabNavigationAllowed(message.params.url, tab.policy, this.hostUrl())) {
      this.sendToHost({
        type: 'agentTab.cdpResponse',
        requestId: message.requestId,
        tabId: message.tabId,
        error: { code: CDP_REFUSED_ERROR_CODE, message: `Navigation blocked by agent tab policy: ${message.params.url}` },
      })
      return
    }
    tab.inFlight++
    tab.lastCommand = Date.now()
    try {
      const raw: unknown = await tab.view.webContents.debugger.sendCommand(
        message.method,
        message.params,
        message.sessionId,
      )
      if (!this.isCurrent(tab)) return
      this.sendToHost({
        type: 'agentTab.cdpResponse',
        requestId: message.requestId,
        tabId: message.tabId,
        result: isRecord(raw) ? raw : {},
      })
    } catch (error) {
      if (!this.isCurrent(tab)) return
      this.sendToHost({
        type: 'agentTab.cdpResponse',
        requestId: message.requestId,
        tabId: message.tabId,
        error: {
          code: CDP_REFUSED_ERROR_CODE,
          message: error instanceof Error ? error.message : String(error),
        },
      })
    } finally {
      tab.inFlight--
      tab.lastCommand = Date.now()
    }
  }

  private setVisibility(message: AgentTabSetVisibilityMessage): void {
    const tab = this.tabs.get(message.tabId)
    if (tab === undefined || tab.closed || tab.view.webContents.isDestroyed()) return
    tab.visible = message.visible
    if (message.bounds !== undefined) {
      tab.bounds = { ...message.bounds }
      tab.view.setBounds(tab.bounds)
    }
    // A returned login view must be composited again inside its hidden parent.
    if (tab.parentMode === 'dock' || message.visible) tab.view.setVisible(message.visible)
  }

  private reparentTab(message: AgentTabReparentMessage): void {
    const tab = this.tabs.get(message.tabId)
    if (tab === undefined || tab.closed || tab.view.webContents.isDestroyed()) {
      this.sendToHost({
        type: 'agentTab.error',
        requestId: message.requestId,
        tabId: message.tabId,
        code: 'TAB_NOT_FOUND',
        message: `Agent tab "${message.tabId}" is not open.`,
      })
      return
    }
    const ok = this.reparent(message.tabId, message.mode, message.bounds)
    if (!ok) {
      this.sendToHost({
        type: 'agentTab.error',
        requestId: message.requestId,
        tabId: message.tabId,
        code: 'DOCK_UNAVAILABLE',
        message: 'Dock window is unavailable for reparenting.',
      })
      return
    }
    this.sendToHost({
      type: 'agentTab.reparented',
      requestId: message.requestId,
      tabId: message.tabId,
      mode: message.mode,
    })
  }

  private teardownTab(
    tab: ManagedAgentTab,
    requestId: number | undefined,
    reason: string,
    notifyHost = true,
  ): void {
    if (tab.closed) return
    tab.closed = true
    this.tabs.delete(tab.tabId)
    this.tabsByWebContents.delete(tab.view.webContents)
    this.tabsByWebContentsId.delete(tab.view.webContents.id)
    try {
      if (!tab.parentWindow.isDestroyed()) {
        tab.parentWindow.contentView.removeChildView(tab.view)
      }
    } catch (_removeError) {
      // Parent window may already be closing during quit.
    }
    try {
      if (!tab.view.webContents.isDestroyed() && tab.view.webContents.debugger.isAttached()) {
        tab.view.webContents.debugger.detach()
      }
    } catch (_detachError) {
      // Debugger may already be detached when webContents is destroyed.
    }
    try {
      if (!tab.view.webContents.isDestroyed()) {
        tab.view.webContents.close({ waitForBeforeUnload: false })
      }
    } catch (_closeError) {
      // Closing an already-closing WebContents is a no-op during teardown.
    }
    if (notifyHost && !this.disposed) {
      this.sendToHost({
        type: 'agentTab.closed',
        ...(requestId === undefined ? {} : { requestId }),
        tabId: tab.tabId,
        reason,
      })
    }
  }
}
