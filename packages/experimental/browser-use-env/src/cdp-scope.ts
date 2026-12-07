/**
 * CDP message scoping for one Agent: confines a browser-level DevTools connection to one browser context.
 * Requests that name another context, target, or session are refused; events and responses about other contexts are
 * dropped, so a client never learns that they exist.
 * @module
 */

import { assertNever } from '@moonweaveai/cantilune-util-values'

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCdpError(value: unknown): value is NonNullable<CdpMessage['error']> {
  return isRecord(value) && typeof value.code === 'number' && typeof value.message === 'string'
}

/**
 * Decode a CDP envelope from either end of a WebSocket.
 * @param text - incoming frame.
 * @param client - require a client request with an id outside the gateway's reserved range.
 * @returns a validated envelope, or undefined for an invalid frame.
 */
export function parseCdpMessage(text: string, client = false): CdpMessage | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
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
    if (id === undefined || id >= INTERNAL_ID_BASE || method === undefined || result !== undefined || error !== undefined) return undefined
  } else if ((id === undefined) === (method === undefined)) {
    return undefined
  }
  return {
    ...id === undefined ? {} : { id },
    ...method === undefined ? {} : { method },
    ...params === undefined ? {} : { params },
    ...result === undefined ? {} : { result },
    ...error === undefined ? {} : { error },
    ...sessionId === undefined ? {} : { sessionId },
  }
}

type Pending = 'targets' | 'createTarget' | 'attach' | 'pass'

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
  'Browser.getWindowForTarget',
])

/** Browser methods that take a `browserContextId`, defaulting to the scoped context. */
const CONTEXT_DEFAULTED = new Set([
  'Browser.setDownloadBehavior',
  'Browser.grantPermissions',
  'Browser.resetPermissions',
  'Browser.setPermission',
])

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function targetInfoOf(params: Record<string, unknown> | undefined): Record<string, unknown> {
  const info = params?.targetInfo
  return isRecord(info) ? info : {}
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
    const reply = (body: Pick<CdpMessage, 'result' | 'error'>): ClientDecision => ({
      kind: 'reply', message: { ...id === undefined ? {} : { id }, ...sessionId === undefined ? {} : { sessionId }, ...body },
    })
    const refuse = (text: string): ClientDecision => reply({ error: { code: REFUSED, message: text } })
    const answer = (result: Record<string, unknown>): ClientDecision => reply({ result })
    if (method === undefined) return refuse('message has no method')
    const forward = (next: CdpMessage, pending: Pending = 'pass'): ClientDecision => {
      if (id !== undefined) this.pending.set(id, pending)
      return { kind: 'forward', message: next }
    }
    if (id !== undefined && this.pending.has(id)) return refuse('request id is already in use')
    if (sessionId !== undefined && !this.sessions.has(sessionId)) return refuse('session not found')
    if (params.browserContextId !== undefined && params.browserContextId !== this.contextId) return refuse('browser context not found')
    if (params.targetId !== undefined && !this.targets.has(stringOf(params.targetId) ?? '')) return refuse('target not found')
    const hasFrameId = method === 'Page.screencastFrameAck' && Number.isInteger(params.sessionId)
    if (params.sessionId !== undefined && !hasFrameId && !this.sessions.has(stringOf(params.sessionId) ?? '')) return refuse('session not found')
    if (method === 'Target.createBrowserContext') return answer({ browserContextId: this.contextId })
    if (method === 'Target.getBrowserContexts') return answer({ browserContextIds: [this.contextId] })
    if (method === 'Target.disposeBrowserContext') {
      return params.browserContextId === this.contextId ? answer({}) : refuse('browser context not found')
    }
    if (method === 'Target.createTarget') {
      return forward({ ...message, params: { ...params, browserContextId: this.contextId } }, 'createTarget')
    }
    if (method === 'Target.getTargets') return forward(message, 'targets')
    if (method === 'Target.attachToBrowserTarget') return refuse('the browser target is not available to this client')
    if (method === 'Target.detachFromTarget') {
      return params.sessionId === undefined ? refuse('session not found') : forward(message)
    }
    if (TARGET_METHODS.has(method)) {
      const targetId = stringOf(params.targetId)
      if (targetId === undefined || !this.targets.has(targetId)) return refuse('target not found')
      return forward(message, method === 'Target.attachToTarget' ? 'attach' : undefined)
    }
    if (method.startsWith('Storage.') || CONTEXT_DEFAULTED.has(method)) {
      return forward({ ...message, params: { ...params, browserContextId: this.contextId } })
    }
    if (BROWSER_PASSTHROUGH.has(method)) return forward(message)
    if (sessionId !== undefined && !/^(?:Browser|Target|SystemInfo)\./u.test(method)) return forward(message)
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
    const { method, sessionId } = message
    if (sessionId !== undefined && !this.sessions.has(sessionId)) return deliver(undefined)
    if (message.id !== undefined && message.method === undefined) {
      return message.id >= INTERNAL_ID_BASE ? deliver(undefined) : deliver(this.response(message, message.id))
    }
    const params = message.params
    switch (method) {
      case 'Target.targetCreated':
      case 'Target.targetInfoChanged': {
        const info = targetInfoOf(params)
        if (info.browserContextId !== this.contextId || typeof info.targetId !== 'string') return deliver(undefined)
        this.targets.add(info.targetId)
        return deliver(message)
      }
      case 'Target.attachedToTarget':
        return this.admitSession(params) ? deliver(message) : { deliver: undefined, toBrowser: this.release(params, sessionId) }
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

  private release(params: Record<string, unknown> | undefined, parentSessionId: string | undefined): CdpMessage[] {
    const sessionId = stringOf(params?.sessionId)
    if (sessionId === undefined) return []
    return [
      { id: this.internalId++, method: 'Runtime.runIfWaitingForDebugger', sessionId },
      { id: this.internalId++, method: 'Target.detachFromTarget', params: { sessionId }, ...parentSessionId === undefined ? {} : { sessionId: parentSessionId } },
    ]
  }

  private admitSession(params: Record<string, unknown> | undefined): boolean {
    const info = targetInfoOf(params)
    const session = stringOf(params?.sessionId)
    if (session === undefined || typeof info.targetId !== 'string' || info.browserContextId !== this.contextId) return false
    this.targets.add(info.targetId)
    this.sessions.add(session)
    return true
  }

  private response(message: CdpMessage, id: number): CdpMessage {
    const kind = this.pending.get(id)
    this.pending.delete(id)
    if (kind === undefined || message.result === undefined) return message
    switch (kind) {
      case 'targets': {
        const infos: readonly unknown[] = Array.isArray(message.result.targetInfos) ? message.result.targetInfos : []
        const own = infos.filter((info): info is Record<string, unknown> => isRecord(info) && info.browserContextId === this.contextId)
        for (const info of own) if (typeof info.targetId === 'string') this.targets.add(info.targetId)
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
      case 'pass':
        return message
      /* v8 ignore next 2 -- closed-union exhaustiveness guard */
      default:
        return assertNever(kind)
    }
  }
}
