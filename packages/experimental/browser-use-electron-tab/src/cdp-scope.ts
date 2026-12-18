/**
 * Single-tab CDP message scoping for an agent-owned Electron `WebContentsView`.
 * Confines every CDP connection strictly to one tab's `targetId` and partition context,
 * blocks browser-global and cross-target escapes, filters cookie inspection to the active tab origin,
 * and enforces site navigation policy on `Page.navigate`.
 * @module
 */

import { assertNever } from '@moonweaveai/orsus-util-values'
import { checkSiteNavigationPolicy, type SitePolicy } from './policy.ts'
import { isTabTakeoverLockedMethod } from './signin-handoff.ts'

/** One DevTools Protocol JSON message. */
export interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly code: number; readonly message: string }
  readonly sessionId?: string
}

/** Result of evaluating a client CDP request through {@link CdpTabScope.fromClient}. */
export type TabClientDecision =
  | {
    readonly kind: 'forward'
    readonly id: number
    readonly method: string
    readonly params?: Record<string, unknown>
    readonly sessionId?: string
  }
  | {
    readonly kind: 'reply'
    readonly message: CdpMessage
    readonly events?: readonly CdpMessage[]
  }

/** Bridge command execution outcome passed into {@link CdpTabScope.fromBridgeResponse}. */
export type BridgeCommandOutcome =
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly error: { readonly code: number; readonly message: string } }

/** Bridge CDP event delivered into {@link CdpTabScope.fromBridgeEvent}. */
export interface BridgeCdpEvent {
  readonly method: string
  readonly params?: Record<string, unknown>
  readonly sessionId?: string
}

/** Target metadata exposed by `/json/list`, `Target.getTargets`, and `Target.getTargetInfo`. */
export interface ScopedTabTargetInfo {
  readonly targetId: string
  readonly type: 'page'
  readonly title: string
  readonly url: string
  readonly attached: boolean
  readonly canAccessOpener: false
  readonly browserContextId: string
}

/** Inputs that bind one {@link CdpTabScope} to a single agent browser tab. */
export interface CdpTabScopeOptions {
  /** Logical agent tab identifier. */
  readonly tabId: string
  /** Single CDP target identifier exposed to clients. */
  readonly targetId: string
  /** Isolated Electron session partition identifier presented as the sole browser context. */
  readonly browserContextId: string
  /** Initial URL loaded in the tab. */
  readonly initialUrl: string
  /** Initial document title of the tab. */
  readonly initialTitle: string
  /** Configured site navigation allow/block policy. */
  readonly sitePolicy: SitePolicy
  /** Optional authenticated Orsus Host loopback URL that the tab may never navigate to. */
  readonly hostLoopbackUrl?: string | undefined
  /** Product string returned by `Browser.getVersion`. */
  readonly browserProduct?: string | undefined
  /** User-Agent string returned by `Browser.getVersion`. */
  readonly userAgent?: string | undefined
}

const CDP_REFUSED = -32000
const INTERNAL_ID_BASE = 0x4000_0000
const DEFAULT_BROWSER_PRODUCT = 'Orsus-Electron-Tab/1.0'
const DEFAULT_USER_AGENT = 'Orsus-Agent-Tab'

const BLOCKED_DOMAIN_PREFIXES = [
  'Browser.',
  'Target.',
  'SystemInfo.',
  'Autofill.',
  'Tethering.',
  'Tracing.',
  'Memory.',
  'Inspector.',
  'FedCm.',
  'WebAuthn.',
] as const

const BLOCKED_TARGET_METHODS = new Set([
  'Target.createBrowserContext',
  'Target.disposeBrowserContext',
  'Target.createTarget',
  'Target.attachToBrowserTarget',
  'Target.exposeDevToolsProtocol',
  'Target.setRemoteLocations',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCdpError(value: unknown): value is NonNullable<CdpMessage['error']> {
  return isRecord(value) && typeof value.code === 'number' && typeof value.message === 'string'
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function targetInfoOf(params: Record<string, unknown> | undefined): Record<string, unknown> {
  const info = params?.targetInfo
  return isRecord(info) ? info : {}
}

function parseHttpOrigin(rawUrl: string): URL | undefined {
  if (!URL.canParse(rawUrl)) return undefined
  const parsed = new URL(rawUrl)
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : undefined
}

/**
 * RFC 6265 host/domain match deciding whether a cookie belongs to the tab's active hostname.
 * @param cookieDomain - Cookie `domain` attribute reported by CDP.
 * @param pageHostname - Active page hostname.
 * @returns `true` when the cookie is scoped to `pageHostname`.
 */
export function cookieDomainMatchesHost(cookieDomain: string, pageHostname: string): boolean {
  const host = pageHostname.toLowerCase()
  const domain = cookieDomain.trim().toLowerCase()
  if (domain.length === 0) return false
  if (domain.startsWith('.')) {
    const base = domain.slice(1)
    return base.length > 0 && (host === base || host.endsWith(`.${base}`))
  }
  return host === domain
}

/**
 * Parse and validate one JSON-encoded CDP frame.
 * @param text - Incoming UTF-8 WebSocket text payload.
 * @param client - When `true`, require a client request envelope with an id below the reserved internal range.
 * @returns Validated CDP message, or `undefined` when malformed.
 */
export function parseCdpMessage(text: string, client = false): CdpMessage | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (_malformedJson) {
    return undefined
  }
  if (!isRecord(value)) return undefined
  const { id, method, params, result, error, sessionId } = value
  if (id !== undefined && (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0)) return undefined
  if (method !== undefined && (typeof method !== 'string' || method.length === 0)) return undefined
  if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length === 0)) return undefined
  if (params !== undefined && !isRecord(params)) return undefined
  if (result !== undefined && !isRecord(result)) return undefined
  if (error !== undefined && !isCdpError(error)) return undefined
  if (client) {
    if (id === undefined || id >= INTERNAL_ID_BASE || method === undefined || result !== undefined || error !== undefined) {
      return undefined
    }
  } else if ((id === undefined) === (method === undefined)) {
    return undefined
  }
  return {
    ...(id === undefined ? {} : { id }),
    ...(method === undefined ? {} : { method }),
    ...(params === undefined ? {} : { params }),
    ...(result === undefined ? {} : { result }),
    ...(error === undefined ? {} : { error }),
    ...(sessionId === undefined ? {} : { sessionId }),
  }
}

type PendingKind = 'pass' | 'cookies' | 'navigate'

interface PendingRequest {
  readonly kind: PendingKind
  readonly clientSessionId?: string
  readonly navigateUrl?: string
}

/** Per-connection scoping state confining one DevTools WebSocket exclusively to one agent browser tab. */
export class CdpTabScope {
  /** Owning Electron tab identifier. */
  readonly tabId: string
  /** Single CDP page target identifier exposed to attached clients. */
  readonly targetId: string
  /** Synthetic browser context identifier reported for this tab's isolated partition. */
  readonly browserContextId: string
  /** Flat CDP session identifier bound to the tab target. */
  readonly tabSessionId: string
  private readonly sitePolicy: SitePolicy
  private readonly hostLoopbackUrl: string | undefined
  private readonly browserProduct: string
  private readonly userAgent: string
  private currentUrl: string
  private currentTitle: string
  private flatSessionAttached = false
  private lockedReason: string | undefined
  private readonly childSessions = new Set<string>()
  private readonly pending = new Map<number, PendingRequest>()

  /** @param options - Single-tab identity, site policy, and initial page metadata. */
  constructor(options: CdpTabScopeOptions) {
    this.tabId = options.tabId
    this.targetId = options.targetId
    this.browserContextId = options.browserContextId
    this.tabSessionId = `session-${options.targetId}`
    this.sitePolicy = options.sitePolicy
    this.hostLoopbackUrl = options.hostLoopbackUrl
    this.browserProduct = options.browserProduct ?? DEFAULT_BROWSER_PRODUCT
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT
    this.currentUrl = options.initialUrl
    this.currentTitle = options.initialTitle
  }

  /** Latest tracked page URL of this tab. */
  get url(): string { return this.currentUrl }

  /**
   * Update the address and title advertised to this client.
   * @param url - Main page address observed by the Desktop tab.
   * @param title - Current title reported in the navigation history.
   */
  updatePage(url: string, title: string): void {
    this.currentUrl = url
    this.currentTitle = title
  }

  /** Latest tracked document title of this tab. */
  get title(): string { return this.currentTitle }

  /** Whether agent CDP input and script mutations are locked out for active human takeover. */
  get inputLocked(): boolean { return this.lockedReason !== undefined }

  /**
   * Lock or unlock agent CDP input and DOM/script mutations during human sign-in takeover.
   * @param locked - `true` to refuse all agent input and script execution, `false` to resume.
   * @param reason - Optional non-sensitive reason (`'signin'`, `'manual'`).
   */
  setInputLocked(locked: boolean, reason = 'signin'): void {
    this.lockedReason = locked ? reason : undefined
  }

  /**
   * Build the sole `TargetInfo` record visible to this scoped connection.
   * @returns Single-target metadata for this tab.
   */
  targetInfo(): ScopedTabTargetInfo {
    return {
      targetId: this.targetId,
      type: 'page',
      title: this.currentTitle,
      url: this.currentUrl,
      attached: this.flatSessionAttached,
      canAccessOpener: false,
      browserContextId: this.browserContextId,
    }
  }

  /**
   * Decide whether a client CDP command is answered synthetically, refused, or forwarded to the tab bridge.
   * @param message - Validated client request envelope.
   * @returns Forwarding instruction or immediate synthetic reply/error.
   */
  fromClient(message: CdpMessage): TabClientDecision {
    const { id, method, sessionId } = message
    const params = message.params ?? {}
    const reply = (
      body: Pick<CdpMessage, 'result' | 'error'>,
      events?: readonly CdpMessage[],
    ): TabClientDecision => ({
      kind: 'reply',
      message: {
        ...(id === undefined ? {} : { id }),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...body,
      },
      ...(events === undefined || events.length === 0 ? {} : { events }),
    })
    const refuse = (text: string): TabClientDecision => reply({ error: { code: CDP_REFUSED, message: text } })
    const answer = (result: Record<string, unknown>, events?: readonly CdpMessage[]): TabClientDecision => reply({ result }, events)

    if (id === undefined || method === undefined) return refuse('message requires id and method')
    if (this.pending.has(id)) return refuse('request id is already in use')

    if (sessionId !== undefined && !this.isAdmittedSession(sessionId)) {
      return refuse('session not found')
    }
    if (params.browserContextId !== undefined && params.browserContextId !== this.browserContextId) {
      return refuse('browser context not found')
    }
    if (params.targetId !== undefined && stringOf(params.targetId) !== this.targetId) {
      return refuse('target not found')
    }
    const isFrameAck = method === 'Page.screencastFrameAck' && Number.isInteger(params.sessionId)
    if (params.sessionId !== undefined && !isFrameAck) {
      const paramSessionId = stringOf(params.sessionId)
      if (paramSessionId === undefined || !this.isAdmittedSession(paramSessionId)) {
        return refuse('session not found')
      }
    }

    if (method === 'Browser.getVersion') {
      return answer({
        protocolVersion: '1.3',
        product: this.browserProduct,
        revision: '',
        userAgent: this.userAgent,
        jsVersion: '',
      })
    }
    if (BLOCKED_TARGET_METHODS.has(method)) {
      return refuse(`${method} is blocked for a tab-scoped client`)
    }
    if (method === 'Target.closeTarget') {
      if (stringOf(params.targetId) !== this.targetId) return refuse('target not found')
      return refuse('Target.closeTarget is blocked for a tab-scoped client')
    }
    if (method === 'Target.getTargets') {
      return answer({ targetInfos: [this.targetInfo()] })
    }
    if (method === 'Target.getTargetInfo') {
      return answer({ targetInfo: this.targetInfo() })
    }
    if (method === 'Target.getBrowserContexts') {
      return answer({ browserContextIds: [this.browserContextId] })
    }
    if (method === 'Target.activateTarget') {
      if (stringOf(params.targetId) !== this.targetId) return refuse('target not found')
      return answer({})
    }
    if (method === 'Target.attachToTarget') {
      if (stringOf(params.targetId) !== this.targetId) return refuse('target not found')
      this.flatSessionAttached = true
      const events: CdpMessage[] = params.flatten === false
        ? []
        : [{
          method: 'Target.attachedToTarget',
          params: {
            sessionId: this.tabSessionId,
            targetInfo: this.targetInfo(),
            waitingForDebugger: false,
          },
        }]
      return answer({ sessionId: this.tabSessionId }, events)
    }
    if (method === 'Target.detachFromTarget') {
      const targetSession = stringOf(params.sessionId)
      if (targetSession === undefined) return refuse('session not found')
      if (targetSession === this.tabSessionId && this.flatSessionAttached) {
        this.flatSessionAttached = false
        return answer({}, [{
          method: 'Target.detachedFromTarget',
          params: { sessionId: this.tabSessionId, targetId: this.targetId },
        }])
      }
      if (this.childSessions.has(targetSession)) {
        return this.forward(id, method, params, sessionId, 'pass')
      }
      return refuse('session not found')
    }
    if (method === 'Target.setAutoAttach') {
      if (params.autoAttach === true && !this.flatSessionAttached) {
        this.flatSessionAttached = true
        return answer({}, [{
          method: 'Target.attachedToTarget',
          params: {
            sessionId: this.tabSessionId,
            targetInfo: this.targetInfo(),
            waitingForDebugger: false,
          },
        }])
      }
      return answer({})
    }
    if (method === 'Target.setDiscoverTargets') {
      const events: CdpMessage[] = params.discover === true
        ? [{ method: 'Target.targetCreated', params: { targetInfo: this.targetInfo() } }]
        : []
      return answer({}, events)
    }

    if (BLOCKED_DOMAIN_PREFIXES.some(prefix => method.startsWith(prefix))) {
      return refuse(`${method} is blocked for a tab-scoped client`)
    }
    if (this.lockedReason !== undefined && isTabTakeoverLockedMethod(method)) {
      return refuse(`AGENT_TAB_TAKEOVER_ACTIVE: ${method} is paused during human ${this.lockedReason} takeover`)
    }

    if (method === 'Storage.getCookies' || method === 'Network.getCookies') {
      return this.handleGetCookies(id, method, params, sessionId, refuse, answer)
    }
    if (method === 'Storage.setCookies' || method === 'Network.setCookie' || method === 'Network.setCookies') {
      const cookieError = this.validateSetCookiesOrigin(params)
      if (cookieError !== undefined) return refuse(cookieError)
      const sanitized = this.stripBrowserContextId(params)
      return this.forward(id, method, sanitized, sessionId, 'pass')
    }
    if (method === 'Storage.clearCookies') {
      const sanitized = this.stripBrowserContextId(params)
      return this.forward(id, method, sanitized, sessionId, 'pass')
    }

    if (method === 'Page.navigate') {
      const rawUrl = stringOf(params.url)
      if (rawUrl === undefined) return refuse('Page.navigate requires a string url')
      const decision = checkSiteNavigationPolicy(rawUrl, this.sitePolicy, this.hostLoopbackUrl)
      if (!decision.allowed) {
        return refuse(`Navigation blocked (${decision.code}): ${decision.reason}`)
      }
      return this.forward(id, method, { ...params, url: decision.normalizedUrl }, sessionId, 'navigate', decision.normalizedUrl)
    }

    return this.forward(id, method, message.params, sessionId, 'pass')
  }

  /**
   * Transform a bridge command reply into a scoped client CDP response.
   * Filters `Storage.getCookies` / `Network.getCookies` results to the active tab origin and updates tracked navigation state.
   * @param id - Original client CDP request id.
   * @param outcome - Bridge command result or error.
   * @returns Client-ready CDP response message, or `undefined` if no pending request matched.
   */
  fromBridgeResponse(id: number, outcome: BridgeCommandOutcome): CdpMessage | undefined {
    const entry = this.pending.get(id)
    this.pending.delete(id)
    if (entry === undefined) return undefined
    const sessionField = entry.clientSessionId === undefined ? {} : { sessionId: entry.clientSessionId }
    if (!outcome.ok) {
      return { id, ...sessionField, error: outcome.error }
    }
    switch (entry.kind) {
      case 'pass':
        return { id, ...sessionField, result: outcome.result }
      case 'navigate': {
        if (entry.navigateUrl !== undefined && outcome.result.errorText === undefined) {
          this.currentUrl = entry.navigateUrl
        }
        return { id, ...sessionField, result: outcome.result }
      }
      case 'cookies': {
        const currentOrigin = parseHttpOrigin(this.currentUrl)
        const rawCookies = Array.isArray(outcome.result.cookies) ? outcome.result.cookies : []
        const filtered = currentOrigin === undefined
          ? []
          : rawCookies.filter((cookie) => {
            if (!isRecord(cookie)) return false
            const domain = stringOf(cookie.domain)
            return domain !== undefined && cookieDomainMatchesHost(domain, currentOrigin.hostname)
          })
        return { id, ...sessionField, result: { ...outcome.result, cookies: filtered } }
      }
      /* v8 ignore next 2 -- closed-union exhaustiveness guard */
      default:
        return assertNever(entry.kind)
    }
  }

  /**
   * Filter an instrumentation event emitted by the tab's bridge before sending to the client.
   * Drops foreign targets/sessions, updates tracked page URL/title, and attaches the flat sessionId when active.
   * @param event - Raw CDP event from the Electron tab bridge.
   * @returns Client-ready CDP event message, or `undefined` when dropped.
   */
  fromBridgeEvent(event: BridgeCdpEvent): CdpMessage | undefined {
    const { method, params, sessionId } = event
    if (sessionId !== undefined && !this.childSessions.has(sessionId)) {
      return undefined
    }
    if (method === 'Page.frameNavigated' && isRecord(params?.frame) && params.frame.parentId === undefined) {
      const nextUrl = stringOf(params.frame.url)
      if (nextUrl !== undefined && nextUrl.length > 0) this.currentUrl = nextUrl
    }
    if (method.startsWith('Target.')) {
      return this.filterTargetEvent(event)
    }
    const clientSessionId = sessionId ?? (this.flatSessionAttached ? this.tabSessionId : undefined)
    return {
      method,
      ...(params === undefined ? {} : { params }),
      ...(clientSessionId === undefined ? {} : { sessionId: clientSessionId }),
    }
  }

  private isAdmittedSession(sessionId: string): boolean {
    return (this.flatSessionAttached && sessionId === this.tabSessionId) || this.childSessions.has(sessionId)
  }

  private stripBrowserContextId(params: Record<string, unknown>): Record<string, unknown> {
    if (!('browserContextId' in params)) return params
    const copy: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(params)) {
      if (key !== 'browserContextId') copy[key] = value
    }
    return copy
  }

  private handleGetCookies(
    id: number,
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
    refuse: (text: string) => TabClientDecision,
    answer: (result: Record<string, unknown>) => TabClientDecision,
  ): TabClientDecision {
    const currentOrigin = parseHttpOrigin(this.currentUrl)
    const requestedOrigin = stringOf(params.origin)
    if (requestedOrigin !== undefined) {
      const parsedRequested = parseHttpOrigin(requestedOrigin)
      if (parsedRequested === undefined || currentOrigin === undefined || parsedRequested.origin !== currentOrigin.origin) {
        return refuse(`${method} is restricted to the active tab origin`)
      }
    }
    if (params.urls !== undefined) {
      if (!Array.isArray(params.urls)) return refuse(`${method} urls must be an array of URLs`)
      for (const item of params.urls) {
        const urlStr = stringOf(item)
        const parsed = urlStr === undefined ? undefined : parseHttpOrigin(urlStr)
        if (parsed === undefined || currentOrigin === undefined || parsed.origin !== currentOrigin.origin) {
          return refuse(`${method} is restricted to the active tab origin`)
        }
      }
    }
    if (currentOrigin === undefined) {
      return answer({ cookies: [] })
    }
    const sanitized = this.stripBrowserContextId(params)
    return this.forward(id, method, sanitized, sessionId, 'cookies')
  }

  private validateSetCookiesOrigin(params: Record<string, unknown>): string | undefined {
    const currentOrigin = parseHttpOrigin(this.currentUrl)
    const candidates: readonly unknown[] = Array.isArray(params.cookies) ? params.cookies : [params]
    for (const candidate of candidates) {
      if (!isRecord(candidate)) continue
      const urlStr = stringOf(candidate.url)
      if (urlStr !== undefined) {
        const parsed = parseHttpOrigin(urlStr)
        if (parsed === undefined || currentOrigin === undefined || parsed.origin !== currentOrigin.origin) {
          return 'cookie mutation is restricted to the active tab origin'
        }
      }
      const domain = stringOf(candidate.domain)
      if (domain !== undefined) {
        if (currentOrigin === undefined || !cookieDomainMatchesHost(domain, currentOrigin.hostname)) {
          return 'cookie mutation is restricted to the active tab origin'
        }
      }
    }
    return undefined
  }

  private forward(
    id: number,
    method: string,
    params: Record<string, unknown> | undefined,
    clientSessionId: string | undefined,
    kind: PendingKind,
    navigateUrl?: string,
  ): TabClientDecision {
    const bridgeSessionId = clientSessionId === this.tabSessionId ? undefined : clientSessionId
    this.pending.set(id, {
      kind,
      ...(clientSessionId === undefined ? {} : { clientSessionId }),
      ...(navigateUrl === undefined ? {} : { navigateUrl }),
    })
    return {
      kind: 'forward',
      id,
      method,
      ...(params === undefined ? {} : { params }),
      ...(bridgeSessionId === undefined ? {} : { sessionId: bridgeSessionId }),
    }
  }

  private filterTargetEvent(event: BridgeCdpEvent): CdpMessage | undefined {
    const { method, params } = event
    switch (method) {
      case 'Target.targetInfoChanged': {
        const info = targetInfoOf(params)
        if (stringOf(info.targetId) !== this.targetId) return undefined
        const nextUrl = stringOf(info.url)
        const nextTitle = stringOf(info.title)
        if (nextUrl !== undefined) this.currentUrl = nextUrl
        if (nextTitle !== undefined) this.currentTitle = nextTitle
        return { method, params: { targetInfo: this.targetInfo() } }
      }
      case 'Target.attachedToTarget': {
        const info = targetInfoOf(params)
        const childSession = stringOf(params?.sessionId)
        const infoType = stringOf(info.type)
        const sameContext = info.browserContextId === undefined || info.browserContextId === this.browserContextId
        if (childSession === undefined || !sameContext || infoType === 'page' || infoType === 'browser') {
          return undefined
        }
        this.childSessions.add(childSession)
        return { method, ...(params === undefined ? {} : { params }) }
      }
      case 'Target.detachedFromTarget': {
        const detached = stringOf(params?.sessionId)
        if (detached === undefined || !this.childSessions.delete(detached)) return undefined
        return { method, ...(params === undefined ? {} : { params }) }
      }
      case 'Target.targetCrashed':
      case 'Target.targetDestroyed': {
        const targetId = stringOf(params?.targetId)
        if (targetId !== this.targetId) return undefined
        return { method, ...(params === undefined ? {} : { params }) }
      }
      default:
        return undefined
    }
  }
}
