/**
 * CDP message scoping for one Agent: confines a browser-level DevTools connection to one browser context.
 * Requests that name another context, target, or session are refused; events and responses about other contexts are
 * dropped, so a client never learns that they exist.
 * @module
 */

import { assertNever } from '@moonweaveai/dsh-util-values'

/** One CDP message as JSON. */
export interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: Record<string, unknown>
  readonly result?: Record<string, unknown>
  readonly error?: { readonly code: number; readonly message: string }
  readonly sessionId?: string
}

/** What reaches the client from the browser, and what the scope itself sends back to the browser. */
export interface BrowserDecision {
  /** Message to deliver to the client; absent drops the browser message. */
  readonly deliver?: CdpMessage | undefined
  /** Messages the scope sends to the browser on its own account. */
  readonly toBrowser: readonly CdpMessage[]
}

/** What to do with a client request. */
export type ClientDecision =
  | { readonly kind: 'forward'; readonly message: CdpMessage }
  | { readonly kind: 'reply'; readonly message: CdpMessage }

const REFUSED = -32000
/** First id of the requests the scope sends itself; client ids stay below it. */
const INTERNAL_ID_BASE = 0x4000_0000

type Pending = 'targets' | 'createTarget' | 'attach'

interface TargetInfo {
  readonly targetId?: string
  readonly browserContextId?: string
}

/** Methods without a target or context argument that a scoped client may call at browser level. */
const BROWSER_PASSTHROUGH = new Set([
  'Browser.getVersion',
  'Target.setDiscoverTargets',
  'Target.setAutoAttach',
  'Target.getTargetInfo',
  'SystemInfo.getInfo',
])

/** Target methods whose `targetId` must belong to the scoped context. */
const TARGET_METHODS = new Set([
  'Target.attachToTarget',
  'Target.closeTarget',
  'Target.activateTarget',
  'Target.detachFromTarget',
  'Target.exposeDevToolsProtocol',
  'Browser.getWindowForTarget',
])

/** Browser methods that take a `browserContextId`, defaulting to the scoped context. */
const CONTEXT_DEFAULTED = new Set([
  'Browser.setDownloadBehavior',
  'Browser.grantPermissions',
  'Browser.resetPermissions',
  'Browser.setPermission',
])

function refusal(id: number | undefined, message: string): CdpMessage {
  return { ...id === undefined ? {} : { id }, error: { code: REFUSED, message } }
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function targetInfoOf(params: Record<string, unknown> | undefined): TargetInfo {
  const info = params?.targetInfo
  return typeof info === 'object' && info !== null ? info : {}
}

/** Per-connection scoping state of one Agent's browser context. */
export class CdpContextScope {
  private readonly targets = new Set<string>()
  private readonly sessions = new Set<string>()
  private readonly pending = new Map<number, Pending>()
  private internalId = INTERNAL_ID_BASE

  /** @param contextId - the browser context this connection is confined to. */
  constructor(private readonly contextId: string) {}

  /**
   * Decide what happens to a message from the client.
   * @param message - the client's CDP message.
   * @returns the message to send to the browser, or the reply to return to the client.
   */
  fromClient(message: CdpMessage): ClientDecision {
    const { id, method, sessionId } = message
    const params = message.params ?? {}
    if (sessionId !== undefined) {
      return this.sessions.has(sessionId)
        ? { kind: 'forward', message }
        : { kind: 'reply', message: refusal(id, 'session not found') }
    }
    if (method === undefined) return { kind: 'reply', message: refusal(id, 'message has no method') }
    const refuse = (text: string): ClientDecision => ({ kind: 'reply', message: refusal(id, text) })
    const answer = (result: Record<string, unknown>): ClientDecision => ({ kind: 'reply', message: { ...id === undefined ? {} : { id }, result } })
    const forward = (next: CdpMessage, pending?: Pending): ClientDecision => {
      if (pending !== undefined && id !== undefined) this.pending.set(id, pending)
      return { kind: 'forward', message: next }
    }
    if (method === 'Target.createBrowserContext') return answer({ browserContextId: this.contextId })
    if (method === 'Target.getBrowserContexts') return answer({ browserContextIds: [this.contextId] })
    if (method === 'Target.disposeBrowserContext') {
      return params.browserContextId === this.contextId ? answer({}) : refuse('browser context not found')
    }
    if (method === 'Target.createTarget') {
      const requested = stringOf(params.browserContextId)
      if (requested !== undefined && requested !== this.contextId) return refuse('browser context not found')
      return forward({ ...message, params: { ...params, browserContextId: this.contextId } }, 'createTarget')
    }
    if (method === 'Target.getTargets') return forward(message, 'targets')
    if (method === 'Target.attachToBrowserTarget') return refuse('the browser target is not available to this client')
    if (TARGET_METHODS.has(method)) {
      const targetId = stringOf(params.targetId)
      if (targetId === undefined || !this.targets.has(targetId)) return refuse('target not found')
      return forward(message, method === 'Target.attachToTarget' ? 'attach' : undefined)
    }
    if (method.startsWith('Storage.') || CONTEXT_DEFAULTED.has(method)) {
      const requested = stringOf(params.browserContextId)
      if (requested !== undefined && requested !== this.contextId) return refuse('browser context not found')
      return forward({ ...message, params: { ...params, browserContextId: this.contextId } })
    }
    if (BROWSER_PASSTHROUGH.has(method)) {
      if (method === 'Target.getTargetInfo' && params.targetId !== undefined && !this.targets.has(stringOf(params.targetId) ?? '')) {
        return refuse('target not found')
      }
      return forward(message)
    }
    return refuse(`${method} is not available to a context-scoped client`)
  }

  /**
   * Decide what reaches the client from the browser.
   * A target of another context that the browser attached to this connection is resumed and detached at once, so a
   * client that auto-attaches with `waitForDebuggerOnStart` cannot stall another Agent's new pages.
   * @param message - the browser's CDP message.
   * @returns the message to deliver, if any, and the messages to send back to the browser.
   */
  fromBrowser(message: CdpMessage): BrowserDecision {
    const deliver = (next: CdpMessage | undefined): BrowserDecision => ({ deliver: next, toBrowser: [] })
    if (message.id !== undefined && message.method === undefined) {
      return message.id >= INTERNAL_ID_BASE ? deliver(undefined) : deliver(this.response(message))
    }
    const { method, sessionId } = message
    const params = message.params
    if (sessionId !== undefined) {
      if (!this.sessions.has(sessionId)) return deliver(undefined)
      if (method === 'Target.attachedToTarget') this.admitSession(params, true)
      return deliver(message)
    }
    switch (method) {
      case 'Target.targetCreated':
      case 'Target.targetInfoChanged': {
        const info = targetInfoOf(params)
        if (info.browserContextId !== this.contextId || info.targetId === undefined) return deliver(undefined)
        this.targets.add(info.targetId)
        return deliver(message)
      }
      case 'Target.attachedToTarget':
        return this.admitSession(params, false) ? deliver(message) : { deliver: undefined, toBrowser: this.release(params) }
      case 'Target.targetDestroyed':
      case 'Target.targetCrashed': {
        const targetId = stringOf(params?.targetId)
        if (targetId === undefined || !this.targets.has(targetId)) return deliver(undefined)
        if (method === 'Target.targetDestroyed') this.targets.delete(targetId)
        return deliver(message)
      }
      case 'Target.detachedFromTarget': {
        const detached = stringOf(params?.sessionId)
        return deliver(detached !== undefined && this.sessions.delete(detached) ? message : undefined)
      }
      default:
        return deliver(method?.startsWith('Target.') === true ? undefined : message)
    }
  }

  private release(params: Record<string, unknown> | undefined): CdpMessage[] {
    const sessionId = stringOf(params?.sessionId)
    if (sessionId === undefined) return []
    return [
      { id: this.internalId++, method: 'Runtime.runIfWaitingForDebugger', sessionId },
      { id: this.internalId++, method: 'Target.detachFromTarget', params: { sessionId } },
    ]
  }

  private admitSession(params: Record<string, unknown> | undefined, childOfOwn: boolean): boolean {
    const info = targetInfoOf(params)
    const session = stringOf(params?.sessionId)
    if (session === undefined || info.targetId === undefined) return false
    if (!childOfOwn && info.browserContextId !== this.contextId) return false
    this.targets.add(info.targetId)
    this.sessions.add(session)
    return true
  }

  private response(message: CdpMessage): CdpMessage | undefined {
    const id = message.id as number
    const kind = this.pending.get(id)
    this.pending.delete(id)
    if (kind === undefined || message.result === undefined) return message
    switch (kind) {
      case 'targets': {
        const infos = Array.isArray(message.result.targetInfos) ? message.result.targetInfos as TargetInfo[] : []
        const own = infos.filter(info => info.browserContextId === this.contextId)
        for (const info of own) if (info.targetId !== undefined) this.targets.add(info.targetId)
        return { ...message, result: { ...message.result, targetInfos: own } }
      }
      case 'createTarget': {
        const targetId = stringOf(message.result.targetId)
        if (targetId !== undefined) this.targets.add(targetId)
        return message
      }
      case 'attach': {
        const session = stringOf(message.result.sessionId)
        if (session !== undefined) this.sessions.add(session)
        return message
      }
      /* v8 ignore next 2 -- closed-union exhaustiveness guard */
      default:
        return assertNever(kind)
    }
  }
}
