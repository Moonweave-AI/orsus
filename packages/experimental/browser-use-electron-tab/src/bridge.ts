/**
 * Bridge contracts and implementations connecting the scoped loopback CDP gateway to Electron main,
 * an in-memory deterministic fake tab backend, or a real upstream CDP WebSocket target.
 * @module
 */

import { WebSocket, type RawData } from 'ws'
import { AgentBrowserTabError } from './errors.ts'
import { agentTabPartitionName, checkSiteNavigationPolicy, type SitePolicy } from './policy.ts'

/** Bounds rectangle in logical DIPs for visibility and dock reparenting calls. */
export interface ElectronTabBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Reparent target container for an agent browser tab. */
export type ElectronTabReparentMode = 'hidden' | 'dock'

/** Parameters sent to Electron main to open one isolated agent browser tab. */
export interface OpenElectronTabRequest {
  readonly tabId: string
  readonly partitionKey: string
  readonly workspaceDir: string
  readonly initialUrl?: string
  readonly allowedSites?: readonly string[]
  readonly blockedSites?: readonly string[]
}

/** Metadata returned after Electron main opens and attaches an agent browser tab. */
export interface OpenedElectronTab {
  readonly tabId: string
  readonly targetId: string
  readonly partition: string
  readonly url: string
  readonly title: string
}

/** One CDP instrumentation event emitted from an agent browser tab's debugger. */
export interface ElectronTabCdpEvent {
  readonly tabId: string
  readonly method: string
  readonly params?: Record<string, unknown>
  readonly sessionId?: string
}

/** Transport seam between `@moonweaveai/orsus-experimental-browser-use-electron-tab` and Electron main. */
export interface ElectronTabBridge {
  /**
   * Open an isolated agent browser tab and attach its CDP debugger.
   * @param request - Tab identity, partition key, workspace directory, and optional initial URL/site rules.
   * @param signal - Optional cancellation signal.
   * @returns Metadata of the opened tab including its `targetId` and `partition`.
   */
  openTab(request: OpenElectronTabRequest, signal?: AbortSignal): Promise<OpenedElectronTab>
  /**
   * Close and destroy an open agent browser tab.
   * @param tabId - Identifier of the tab to close.
   * @param signal - Optional cancellation signal.
   * @returns Completion once Electron main confirms closure.
   */
  closeTab(tabId: string, signal?: AbortSignal): Promise<void>
  /**
   * Send one DevTools Protocol command to an open agent browser tab's attached debugger.
   * @param tabId - Target agent tab identifier.
   * @param method - CDP method name.
   * @param params - Optional CDP method parameters.
   * @param sessionId - Optional child CDP session identifier.
   * @param signal - Optional cancellation signal.
   * @returns CDP result record returned by the tab debugger.
   */
  sendCdpCommand(
    tabId: string,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  /**
   * Subscribe to CDP instrumentation events emitted by one agent browser tab.
   * @param tabId - Target agent tab identifier.
   * @param listener - Callback receiving events for `tabId`.
   * @returns Disposer that removes the listener.
   */
  onCdpEvent(tabId: string, listener: (event: ElectronTabCdpEvent) => void): () => void
  /**
   * Notify Electron main of dock visibility and optional viewport bounds changes.
   * @param tabId - Target agent tab identifier.
   * @param visible - Whether the tab preview or docked view is currently visible.
   * @param bounds - Optional logical viewport bounds.
   */
  setVisibility(tabId: string, visible: boolean, bounds?: ElectronTabBounds): void
  /**
   * Reparent an open agent browser tab between the hidden offscreen host window and the dock window.
   * @param tabId - Target agent tab identifier.
   * @param mode - Destination parent (`'hidden'` or `'dock'`).
   * @param bounds - Optional logical viewport bounds.
   * @param signal - Optional cancellation signal.
   * @returns Completion once reparenting succeeds.
   */
  reparentTab(tabId: string, mode: ElectronTabReparentMode, bounds?: ElectronTabBounds, signal?: AbortSignal): Promise<void>
  /** Optional teardown hook called when the plugin or owner disposes. */
  dispose?(): Promise<void>
}

/** Minimal Node process IPC channel seam used by {@link HostIpcElectronTabBridge}. */
export interface HostIpcChannel {
  send(message: unknown, callback?: (error: Error | null) => void): boolean
  on(event: 'message', listener: (message: unknown) => void): void
  off(event: 'message', listener: (message: unknown) => void): void
}

/** Options for {@link HostIpcElectronTabBridge}. */
export interface HostIpcElectronTabBridgeOptions {
  /** Milliseconds to wait for any correlated IPC response before rejecting with `AGENT_TAB_COMMAND_TIMEOUT`. */
  readonly commandTimeoutMs: number
  /** Optional injectable IPC channel; defaults to Node's `process` IPC channel when running under Electron Desktop Host. */
  readonly channel?: HostIpcChannel | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function subscribeTabEvent(
  map: Map<string, Set<(event: ElectronTabCdpEvent) => void>>,
  tabId: string,
  listener: (event: ElectronTabCdpEvent) => void,
): () => void {
  let set = map.get(tabId)
  if (set === undefined) {
    set = new Set()
    map.set(tabId, set)
  }
  set.add(listener)
  return () => {
    const current = map.get(tabId)
    current?.delete(listener)
    if (current?.size === 0) map.delete(tabId)
  }
}

function defaultProcessIpcChannel(): HostIpcChannel | undefined {
  if (typeof process.send !== 'function') return undefined
  return {
    send: (message, callback) => process.send?.(message, undefined, undefined, callback) ?? false,
    on: (event, listener) => { process.on(event, listener) },
    off: (event, listener) => { process.off(event, listener) },
  }
}

interface PendingIpcCall {
  readonly tabId: string
  readonly timer: ReturnType<typeof setTimeout>
  readonly cleanupAbort: () => void
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
}

/**
 * Default {@link ElectronTabBridge} implementation speaking the Desktop Host `agentTab.*` Node IPC protocol.
 */
export class HostIpcElectronTabBridge implements ElectronTabBridge {
  private readonly commandTimeoutMs: number
  private readonly channel: HostIpcChannel | undefined
  private readonly pending = new Map<number, PendingIpcCall>()
  private readonly eventListeners = new Map<string, Set<(event: ElectronTabCdpEvent) => void>>()
  private readonly closedListeners = new Map<string, () => void>()
  private nextRequestId = 1
  private disposed = false
  private readonly onMessageBound: (message: unknown) => void

  /** @param options - Command timeout and optional injectable IPC channel. */
  constructor(options: HostIpcElectronTabBridgeOptions) {
    this.commandTimeoutMs = options.commandTimeoutMs
    this.channel = options.channel ?? defaultProcessIpcChannel()
    this.onMessageBound = (message: unknown) => { this.handleIncoming(message) }
    this.channel?.on('message', this.onMessageBound)
  }

  /** Whether an active Host-Main IPC channel is connected. */
  get connected(): boolean {
    return !this.disposed && this.channel !== undefined
  }

  async openTab(request: OpenElectronTabRequest, signal?: AbortSignal): Promise<OpenedElectronTab> {
    const reply = await this.request(request.tabId, requestId => ({
      type: 'agentTab.open',
      requestId,
      tabId: request.tabId,
      partitionKey: request.partitionKey,
      workspaceDir: request.workspaceDir,
      ...(request.initialUrl === undefined ? {} : { initialUrl: request.initialUrl }),
      ...(request.allowedSites === undefined ? {} : { allowedSites: request.allowedSites }),
      ...(request.blockedSites === undefined ? {} : { blockedSites: request.blockedSites }),
    }), signal)
    if (!isRecord(reply)
      || reply.type !== 'agentTab.opened' || reply.tabId !== request.tabId
      || typeof reply.targetId !== 'string'
      || typeof reply.partition !== 'string'
      || typeof reply.url !== 'string'
      || typeof reply.title !== 'string') {
      throw new AgentBrowserTabError('Desktop main returned a malformed agentTab.opened reply.', 'AGENT_TAB_OPEN_FAILED')
    }
    return {
      tabId: reply.tabId,
      targetId: reply.targetId,
      partition: reply.partition,
      url: reply.url,
      title: reply.title,
    }
  }

  /**
   * Wait for Desktop to confirm that storage and cache have been cleared.
   * @param partitionKey - Agent partition with no open tabs.
   * @returns Completion after Electron has cleared site data and cache.
   */
  async clearPartition(partitionKey: string): Promise<void> {
    const reply = await this.request('', requestId => ({ type: 'agentTab.clearPartition', requestId, partitionKey }))
    if (!isRecord(reply) || reply.type !== 'agentTab.partitionCleared' || reply.partitionKey !== partitionKey) {
      throw new AgentBrowserTabError('Desktop did not confirm partition cleanup.', 'AGENT_TAB_PARTITION_CLEAR_FAILED')
    }
  }

  /**
   * Observe native tab closure independently of requests from the Host.
   * @param tabId - Watched tab.
   * @param listener - Called when Desktop closes the tab unexpectedly.
   * @returns Disposer for the listener.
   */
  onClosed(tabId: string, listener: () => void): () => void {
    this.closedListeners.set(tabId, listener)
    return () => { this.closedListeners.delete(tabId) }
  }

  async closeTab(tabId: string, signal?: AbortSignal): Promise<void> {
    await this.request(tabId, requestId => ({
      type: 'agentTab.close',
      requestId,
      tabId,
    }), signal)
  }

  async sendCdpCommand(
    tabId: string,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const reply = await this.request(tabId, requestId => ({
      type: 'agentTab.cdpCommand',
      requestId,
      tabId,
      method,
      ...(params === undefined ? {} : { params }),
      ...(sessionId === undefined ? {} : { sessionId }),
    }), signal)
    return isRecord(reply) ? reply : {}
  }

  onCdpEvent(tabId: string, listener: (event: ElectronTabCdpEvent) => void): () => void {
    return subscribeTabEvent(this.eventListeners, tabId, listener)
  }

  setVisibility(tabId: string, visible: boolean, bounds?: ElectronTabBounds): void {
    if (this.disposed || this.channel === undefined) return
    this.channel.send({
      type: 'agentTab.setVisibility',
      tabId,
      visible,
      ...(bounds === undefined ? {} : { bounds }),
    })
  }

  async reparentTab(
    tabId: string,
    mode: ElectronTabReparentMode,
    bounds?: ElectronTabBounds,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request(tabId, requestId => ({
      type: 'agentTab.reparent',
      requestId,
      tabId,
      mode,
      ...(bounds === undefined ? {} : { bounds }),
    }), signal)
  }

  dispose(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.disposed = true
    this.channel?.off('message', this.onMessageBound)
    const closed = new AgentBrowserTabError('Electron agent tab bridge has been disposed.', 'AGENT_TAB_CLOSED')
    for (const [requestId, call] of this.pending) {
      clearTimeout(call.timer)
      call.cleanupAbort()
      this.pending.delete(requestId)
      call.reject(closed)
    }
    this.closedListeners.clear()
    this.eventListeners.clear()
    return Promise.resolve()
  }

  private request(tabId: string, buildPayload: (requestId: number) => Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (this.disposed) {
      return Promise.reject(new AgentBrowserTabError('Electron agent tab bridge is closed.', 'AGENT_TAB_CLOSED'))
    }
    if (this.channel === undefined) {
      return Promise.reject(new AgentBrowserTabError(
        'Electron agent tab IPC channel is unavailable outside the Desktop Host child process.',
        'AGENT_TAB_BRIDGE_UNAVAILABLE',
      ))
    }
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error
        ? signal.reason
        : new AgentBrowserTabError('Agent tab request was canceled.', 'AGENT_TAB_CLOSED'))
    }
    const channel = this.channel
    const requestId = this.nextRequestId++
    return new Promise<unknown>((resolve, reject) => {
      const cleanup = (): void => {
        const entry = this.pending.get(requestId)
        if (entry === undefined) return
        clearTimeout(entry.timer)
        entry.cleanupAbort()
        this.pending.delete(requestId)
      }
      const onAbort = (): void => {
        cleanup()
        reject(signal?.reason instanceof Error
          ? signal.reason
          : new AgentBrowserTabError('Agent tab request was canceled.', 'AGENT_TAB_CLOSED'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        cleanup()
        reject(new AgentBrowserTabError(
          `Electron agent tab IPC request ${requestId} timed out after ${this.commandTimeoutMs}ms.`,
          'AGENT_TAB_COMMAND_TIMEOUT',
        ))
      }, this.commandTimeoutMs)
      timer.unref()
      this.pending.set(requestId, {
        tabId,
        timer,
        cleanupAbort: () => { signal?.removeEventListener('abort', onAbort) },
        resolve,
        reject,
      })
      channel.send(buildPayload(requestId), (sendError) => {
        if (sendError !== null) {
          cleanup()
          reject(new AgentBrowserTabError(
            `Failed sending Electron agent tab IPC message: ${sendError.message}`,
            'AGENT_TAB_BRIDGE_UNAVAILABLE',
            { cause: sendError },
          ))
        }
      })
    })
  }

  private handleIncoming(raw: unknown): void {
    if (!isRecord(raw) || typeof raw.type !== 'string') return
    switch (raw.type) {
      case 'agentTab.cdpEvent': {
        if (typeof raw.tabId !== 'string' || typeof raw.method !== 'string') return
        const listeners = this.eventListeners.get(raw.tabId)
        if (listeners === undefined) return
        const event: ElectronTabCdpEvent = {
          tabId: raw.tabId,
          method: raw.method,
          ...(isRecord(raw.params) ? { params: raw.params } : {}),
          ...(typeof raw.sessionId === 'string' && raw.sessionId.length > 0 ? { sessionId: raw.sessionId } : {}),
        }
        for (const listener of [...listeners]) listener(event)
        return
      }
      case 'agentTab.partitionCleared':
      case 'agentTab.opened':
      case 'agentTab.reparented': {
        if (typeof raw.requestId !== 'number') return
        this.settle(raw.requestId, true, raw)
        return
      }
      case 'agentTab.closed': {
        if (typeof raw.requestId === 'number') {
          this.settle(raw.requestId, true, undefined)
        }
        if (typeof raw.tabId === 'string') {
          if (raw.requestId === undefined) this.closedListeners.get(raw.tabId)?.()
          const reason = typeof raw.reason === 'string' ? raw.reason : 'closed'
          this.rejectPendingForTab(raw.tabId, new AgentBrowserTabError(`Agent tab "${raw.tabId}" closed (${reason}).`, 'AGENT_TAB_CLOSED'))
        }
        return
      }
      case 'agentTab.cdpResponse': {
        if (typeof raw.requestId !== 'number') return
        if (isRecord(raw.error) && typeof raw.error.message === 'string') {
          this.settle(raw.requestId, false, new AgentBrowserTabError(raw.error.message, 'AGENT_TAB_CDP_REFUSED'))
          return
        }
        this.settle(raw.requestId, true, isRecord(raw.result) ? raw.result : {})
        return
      }
      case 'agentTab.error': {
        if (typeof raw.requestId !== 'number') return
        const message = typeof raw.message === 'string' ? raw.message : 'Agent tab operation failed.'
        const code = raw.code === 'PARTITION_CLEAR_FAILED' ? 'AGENT_TAB_PARTITION_CLEAR_FAILED'
          : raw.code === 'NAVIGATION_BLOCKED' ? 'AGENT_TAB_NAVIGATION_BLOCKED' : 'AGENT_TAB_OPEN_FAILED'
        this.settle(raw.requestId, false, new AgentBrowserTabError(message, code))
        return
      }
      default:
        return
    }
  }

  private settle(requestId: number, ok: boolean, value: unknown): void {
    const entry = this.pending.get(requestId)
    if (entry === undefined) return
    clearTimeout(entry.timer)
    entry.cleanupAbort()
    this.pending.delete(requestId)
    if (ok) entry.resolve(value)
    else entry.reject(value instanceof Error ? value : new AgentBrowserTabError(String(value), 'AGENT_TAB_OPEN_FAILED'))
  }

  private rejectPendingForTab(tabId: string, error: Error): void {
    for (const [requestId, entry] of this.pending) {
      if (entry.tabId !== tabId) continue
      clearTimeout(entry.timer)
      entry.cleanupAbort()
      this.pending.delete(requestId)
      entry.reject(error)
    }
  }
}

/** Recorded CDP command observed by {@link FakeElectronTabBridge}. */
export interface RecordedCdpCommand {
  readonly tabId: string
  readonly method: string
  readonly params?: Record<string, unknown>
  readonly sessionId?: string
}

/** Fake cookie record stored inside {@link FakeElectronTabBridge} for origin-scoping tests. */
export interface FakeTabCookie {
  readonly name: string
  readonly value: string
  readonly domain: string
  readonly path?: string
}

/** Mutable state of one simulated tab inside {@link FakeElectronTabBridge}. */
export interface FakeElectronTabState {
  readonly tabId: string
  readonly targetId: string
  readonly partition: string
  readonly workspaceDir: string
  readonly allowedSites?: readonly string[]
  readonly blockedSites?: readonly string[]
  url: string
  title: string
  visible: boolean
  bounds?: ElectronTabBounds
  parentMode: ElectronTabReparentMode
  screencastActive: boolean
  screencastOptions?: Record<string, unknown>
  ackedFrameSessions: number[]
  cookies: FakeTabCookie[]
}

/** Options for {@link FakeElectronTabBridge}. */
export interface FakeElectronTabBridgeOptions {
  /** Optional custom handler overriding default fake CDP command execution. */
  readonly onCommand?: (
    tab: FakeElectronTabState,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined
  /** Optional Orsus Host loopback URL enforced during fake `openTab` / `Page.navigate`. */
  readonly hostLoopbackUrl?: string
}

/** Deterministic in-memory {@link ElectronTabBridge} for unit and integration tests. */
export class FakeElectronTabBridge implements ElectronTabBridge {
  /** Active simulated tabs indexed by tab identifier. */
  readonly tabs = new Map<string, FakeElectronTabState>()
  /** Ordered record of CDP commands observed by this test double. */
  readonly commands: RecordedCdpCommand[] = []
  private readonly listeners = new Map<string, Set<(event: ElectronTabCdpEvent) => void>>()
  private readonly onCommand: FakeElectronTabBridgeOptions['onCommand']
  private readonly hostLoopbackUrl: string | undefined
  private targetSeq = 1

  /** @param options - Optional command interceptor and Host loopback URL. */
  constructor(options: FakeElectronTabBridgeOptions = {}) {
    this.onCommand = options.onCommand
    this.hostLoopbackUrl = options.hostLoopbackUrl
  }

  openTab(request: OpenElectronTabRequest): Promise<OpenedElectronTab> {
    if (this.tabs.has(request.tabId)) {
      return Promise.reject(new AgentBrowserTabError(`Tab "${request.tabId}" is already open.`, 'AGENT_TAB_OPEN_FAILED'))
    }
    const policy: SitePolicy = {
      mode: request.allowedSites !== undefined ? 'allowlist' : request.blockedSites !== undefined ? 'denylist' : 'all',
      allow: request.allowedSites ?? [],
      deny: request.blockedSites ?? [],
    }
    const initialUrl = request.initialUrl ?? 'about:blank'
    const decision = checkSiteNavigationPolicy(initialUrl, policy, this.hostLoopbackUrl)
    if (!decision.allowed) {
      return Promise.reject(new AgentBrowserTabError(decision.reason, 'AGENT_TAB_NAVIGATION_BLOCKED'))
    }
    const partition = agentTabPartitionName(request.partitionKey)
    const targetId = `target-${request.tabId}-${this.targetSeq++}`
    const state: FakeElectronTabState = {
      tabId: request.tabId,
      targetId,
      partition,
      workspaceDir: request.workspaceDir,
      ...(request.allowedSites === undefined ? {} : { allowedSites: request.allowedSites }),
      ...(request.blockedSites === undefined ? {} : { blockedSites: request.blockedSites }),
      url: decision.normalizedUrl,
      title: decision.normalizedUrl === 'about:blank' ? '' : `Title for ${decision.normalizedUrl}`,
      visible: false,
      parentMode: 'hidden',
      screencastActive: false,
      ackedFrameSessions: [],
      cookies: [],
    }
    this.tabs.set(request.tabId, state)
    return Promise.resolve({
      tabId: state.tabId,
      targetId: state.targetId,
      partition: state.partition,
      url: state.url,
      title: state.title,
    })
  }

  closeTab(tabId: string): Promise<void> {
    this.tabs.delete(tabId)
    this.listeners.delete(tabId)
    return Promise.resolve()
  }

  async sendCdpCommand(
    tabId: string,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    const tab = this.tabs.get(tabId)
    if (tab === undefined) {
      throw new AgentBrowserTabError(`Tab "${tabId}" is not open.`, 'AGENT_TAB_CLOSED')
    }
    this.commands.push({
      tabId,
      method,
      ...(params === undefined ? {} : { params }),
      ...(sessionId === undefined ? {} : { sessionId }),
    })
    if (this.onCommand !== undefined) {
      const custom = await this.onCommand(tab, method, params, sessionId)
      if (custom !== undefined) return custom
    }
    switch (method) {
      case 'Page.enable':
      case 'Runtime.enable':
      case 'DOM.enable':
      case 'Network.enable':
      case 'Page.setLifecycleEventsEnabled':
      case 'Emulation.setFocusEmulationEnabled':
      case 'Runtime.runIfWaitingForDebugger':
        return {}
      case 'Page.navigate': {
        const url = typeof params?.url === 'string' ? params.url : ''
        tab.url = url
        tab.title = `Page: ${url}`
        this.emitCdpEvent(tabId, 'Page.frameNavigated', {
          frame: { id: 'main-frame', loaderId: 'loader-1', url, securityOrigin: URL.canParse(url) ? new URL(url).origin : '://' },
        })
        return { frameId: 'main-frame', loaderId: 'loader-1' }
      }
      case 'Page.getFrameTree':
        return {
          frameTree: {
            frame: {
              id: 'main-frame',
              loaderId: 'loader-1',
              url: tab.url,
              securityOrigin: URL.canParse(tab.url) ? new URL(tab.url).origin : '://',
              mimeType: 'text/html',
            },
          },
        }
      case 'Runtime.evaluate': {
        const expression = typeof params?.expression === 'string' ? params.expression : ''
        if (expression === 'document.title') {
          return { result: { type: 'string', value: tab.title } }
        }
        if (expression === 'location.href') {
          return { result: { type: 'string', value: tab.url } }
        }
        if (expression === '1 + 1') {
          return { result: { type: 'number', value: 2 } }
        }
        return { result: { type: 'string', value: `eval:${expression}` } }
      }
      case 'Storage.getCookies':
      case 'Network.getCookies':
        return {
          cookies: tab.cookies.map(cookie => ({
            name: cookie.name,
            value: cookie.value,
            domain: cookie.domain,
            path: cookie.path ?? '/',
          })),
        }
      case 'Page.startScreencast':
        tab.screencastActive = true
        if (params !== undefined) tab.screencastOptions = { ...params }
        return {}
      case 'Page.stopScreencast':
        tab.screencastActive = false
        return {}
      case 'Page.screencastFrameAck':
        if (typeof params?.sessionId === 'number') tab.ackedFrameSessions.push(params.sessionId)
        return {}
      default:
        return {}
    }
  }

  onCdpEvent(tabId: string, listener: (event: ElectronTabCdpEvent) => void): () => void {
    return subscribeTabEvent(this.listeners, tabId, listener)
  }

  setVisibility(tabId: string, visible: boolean, bounds?: ElectronTabBounds): void {
    const tab = this.tabs.get(tabId)
    if (tab === undefined) return
    tab.visible = visible
    if (bounds !== undefined) tab.bounds = { ...bounds }
  }

  reparentTab(tabId: string, mode: ElectronTabReparentMode, bounds?: ElectronTabBounds): Promise<void> {
    const tab = this.tabs.get(tabId)
    if (tab === undefined) {
      return Promise.reject(new AgentBrowserTabError(`Tab "${tabId}" is not open.`, 'AGENT_TAB_CLOSED'))
    }
    tab.parentMode = mode
    tab.visible = mode === 'dock'
    if (bounds !== undefined) tab.bounds = { ...bounds }
    return Promise.resolve()
  }

  /**
   * Inject a simulated CDP event from the fake tab debugger to all subscribers.
   * @param tabId - Target simulated tab identifier.
   * @param method - CDP event method name.
   * @param params - Optional event payload.
   * @param sessionId - Optional child session identifier.
   */
  emitCdpEvent(tabId: string, method: string, params?: Record<string, unknown>, sessionId?: string): void {
    const set = this.listeners.get(tabId)
    if (set === undefined) return
    const event: ElectronTabCdpEvent = {
      tabId,
      method,
      ...(params === undefined ? {} : { params }),
      ...(sessionId === undefined ? {} : { sessionId }),
    }
    for (const listener of [...set]) listener(event)
  }

  dispose(): Promise<void> {
    this.tabs.clear()
    this.listeners.clear()
    return Promise.resolve()
  }
}

/** Options for {@link UpstreamCdpElectronTabBridge}. */
export interface UpstreamCdpElectronTabBridgeOptions {
  /** Resolves the upstream page-level CDP WebSocket URL for a newly opened tab. */
  readonly resolveUpstreamWsUrl: (request: OpenElectronTabRequest) => Promise<{
    readonly wsUrl: string
    readonly targetId: string
    readonly url?: string
    readonly title?: string
  }>
  /** Milliseconds to wait for one upstream CDP command response. */
  readonly commandTimeoutMs: number
  /** Largest incoming WebSocket payload in bytes. */
  readonly maxMessageBytes: number
}

interface UpstreamTabConnection {
  readonly ws: WebSocket
  readonly pending: Map<number, {
    readonly timer: ReturnType<typeof setTimeout>
    readonly resolve: (result: Record<string, unknown>) => void
    readonly reject: (error: Error) => void
  }>
  nextId: number
}

function rawDataToUtf8(data: RawData): string {
  if (typeof data === 'string') return data
  if (Buffer.isBuffer(data)) return data.toString('utf8')
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.from(data).toString('utf8')
}

/**
 * Real CDP WebSocket proxy implementation of {@link ElectronTabBridge}.
 * Backs the scoped loopback gateway with any real upstream page-level CDP target (such as Chromium or a real WS CDP server).
 */
export class UpstreamCdpElectronTabBridge implements ElectronTabBridge {
  private readonly connections = new Map<string, UpstreamTabConnection>()
  private readonly listeners = new Map<string, Set<(event: ElectronTabCdpEvent) => void>>()

  /** @param options - Upstream WebSocket resolver, command timeout, and frame size cap. */
  constructor(private readonly options: UpstreamCdpElectronTabBridgeOptions) {}

  async openTab(request: OpenElectronTabRequest, signal?: AbortSignal): Promise<OpenedElectronTab> {
    signal?.throwIfAborted()
    const upstream = await this.options.resolveUpstreamWsUrl(request)
    const ws = new WebSocket(upstream.wsUrl, {
      maxPayload: this.options.maxMessageBytes,
      perMessageDeflate: false,
    })
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        ws.terminate()
        reject(new AgentBrowserTabError('Opening upstream CDP tab was canceled.', 'AGENT_TAB_CLOSED'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      ws.once('open', () => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      })
      ws.once('error', (error) => {
        signal?.removeEventListener('abort', onAbort)
        reject(new AgentBrowserTabError(`Upstream CDP WebSocket failed: ${error.message}`, 'AGENT_TAB_OPEN_FAILED', { cause: error }))
      })
    })
    const connection: UpstreamTabConnection = { ws, pending: new Map(), nextId: 1 }
    this.connections.set(request.tabId, connection)
    ws.on('message', (data, isBinary) => {
      if (isBinary) return
      let parsed: unknown
      try {
        parsed = JSON.parse(rawDataToUtf8(data))
      } catch (_invalidJson) {
        return
      }
      if (!isRecord(parsed)) return
      if (typeof parsed.id === 'number') {
        const entry = connection.pending.get(parsed.id)
        if (entry === undefined) return
        clearTimeout(entry.timer)
        connection.pending.delete(parsed.id)
        if (isRecord(parsed.error) && typeof parsed.error.message === 'string') {
          entry.reject(new AgentBrowserTabError(parsed.error.message, 'AGENT_TAB_CDP_REFUSED'))
        } else {
          entry.resolve(isRecord(parsed.result) ? parsed.result : {})
        }
        return
      }
      if (typeof parsed.method === 'string') {
        const set = this.listeners.get(request.tabId)
        if (set === undefined) return
        const event: ElectronTabCdpEvent = {
          tabId: request.tabId,
          method: parsed.method,
          ...(isRecord(parsed.params) ? { params: parsed.params } : {}),
          ...(typeof parsed.sessionId === 'string' && parsed.sessionId.length > 0 ? { sessionId: parsed.sessionId } : {}),
        }
        for (const listener of [...set]) listener(event)
      }
    })
    ws.once('close', () => {
      this.connections.delete(request.tabId)
      const closed = new AgentBrowserTabError(`Upstream CDP connection closed for tab "${request.tabId}".`, 'AGENT_TAB_CLOSED')
      for (const [id, entry] of connection.pending) {
        clearTimeout(entry.timer)
        connection.pending.delete(id)
        entry.reject(closed)
      }
    })
    return {
      tabId: request.tabId,
      targetId: upstream.targetId,
      partition: agentTabPartitionName(request.partitionKey),
      url: upstream.url ?? request.initialUrl ?? 'about:blank',
      title: upstream.title ?? '',
    }
  }

  async closeTab(tabId: string): Promise<void> {
    const connection = this.connections.get(tabId)
    this.connections.delete(tabId)
    this.listeners.delete(tabId)
    if (connection === undefined) return
    if (connection.ws.readyState === WebSocket.CLOSED) return
    await new Promise<void>((resolve) => {
      connection.ws.once('close', () => { resolve() })
      connection.ws.terminate()
    })
  }

  sendCdpCommand(
    tabId: string,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const connection = this.connections.get(tabId)
    if (connection === undefined || connection.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new AgentBrowserTabError(`Upstream CDP tab "${tabId}" is not connected.`, 'AGENT_TAB_CLOSED'))
    }
    if (signal?.aborted) {
      return Promise.reject(new AgentBrowserTabError('Upstream CDP command was canceled.', 'AGENT_TAB_CLOSED'))
    }
    const id = connection.nextId++
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        connection.pending.delete(id)
        reject(new AgentBrowserTabError(`Upstream CDP command ${method} timed out.`, 'AGENT_TAB_COMMAND_TIMEOUT'))
      }, this.options.commandTimeoutMs)
      timer.unref()
      const onAbort = (): void => {
        clearTimeout(timer)
        connection.pending.delete(id)
        reject(new AgentBrowserTabError(`Upstream CDP command ${method} was canceled.`, 'AGENT_TAB_CLOSED'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      connection.pending.set(id, {
        timer,
        resolve: (result) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(result)
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
      })
      connection.ws.send(JSON.stringify({
        id,
        method,
        ...(params === undefined ? {} : { params }),
        ...(sessionId === undefined ? {} : { sessionId }),
      }))
    })
  }

  onCdpEvent(tabId: string, listener: (event: ElectronTabCdpEvent) => void): () => void {
    return subscribeTabEvent(this.listeners, tabId, listener)
  }

  setVisibility(_tabId: string, _visible: boolean, _bounds?: ElectronTabBounds): void {
    // Upstream raw WebSocket targets do not expose a native Electron view surface.
  }

  reparentTab(_tabId: string, _mode: ElectronTabReparentMode, _bounds?: ElectronTabBounds): Promise<void> {
    return Promise.resolve()
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.connections.keys()].map(tabId => this.closeTab(tabId)))
  }
}
