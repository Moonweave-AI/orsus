/** Browser wire client: Remote transport and connection generations. */
import type { Context } from '@moonweaveai/cordis'
import {
  ConnectionController,
  type ConnectionRecoveryConfig,
  type ConnectionGeneration,
  type ConnectionGenerationSource,
  type ConnectionSinks,
  type ConnectionState,
} from './connection.ts'
import { createWebConnectionRpc, pageRpcFetch, type RpcFetch, type RpcStreamOpen, type UnaryAuthorization } from './rpc.ts'
import { CarrierRequests, type CarrierLimits } from './carrier.ts'
import { isLoopbackHostname } from '../loopback-hostname.ts'
import type { ClientConnectionRpc } from '../rpc.ts'
import { resolveConnectionConfig } from '../recovery-config.ts'
import type { ConnectionInteractions } from '../connect-protocol.ts'
import { openConnectionWebSocket, type ConnectionWebSocket, type ConnectionWebSocketFactory } from './socket.ts'

export type { ConnectionInteractions } from '../connect-protocol.ts'
export type { ConnectionWebSocket, ConnectionWebSocketFactory } from './socket.ts'
export { ConnectionLostError } from './carrier.ts'

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * A connection generation was established. Wire-derived caches must
     * repull; long-lived streams own their own resume and baseline lifecycle.
     * @mode emit
     */
    'connection/reset'(): void
  }
}

// ---- Browser-safe protocol and shared value re-exports ----
export type {
  MessageId,
  RpcRequest, RpcResponse, RpcResult,
  ClientRequest, ServerResponse, RpcMessage,
  SessionId, SessionEvent, ContentBlock, StreamChunk,
} from './api.ts'
export {
  RpcId,
  transportError,
} from './api.ts'

// Connection loop types are public through ConnectionHandle.start; the
// controller remains package-internal.
export type {
  ConnectionRecoveryConfig,
  ConnectionGeneration,
  ConnectionGenerationSource,
  ConnectionHostInfo,
  ConnectionSinks,
  ConnectionState,
} from './connection.ts'
export type {
  ClientConnectionRpc, ConnectionRpcFailure, ConnectionRpcResult,
} from '../rpc.ts'
export type { RpcFetch } from './rpc.ts'

/** Optional Fetch-backed facilities on the active Client Connection carrier. */
export interface ConnectionHttp {
  /** Send a document-relative exact-route request through the selected authenticated carrier. */
  readonly fetch: RpcFetch
  /**
   * Add request-only authorization to exact shared unary endpoints.
   * @param endpoints - channel-relative endpoint names.
   * @param authorization - headers and lifetime for this authorization.
   * @returns disposer removing only these registrations.
   */
  authorizeUnary(endpoints: readonly string[], authorization: UnaryAuthorization): () => void
}

/** Observable identity and Host facts for the active connection generation. */
export interface ConnectionGenerationState {
  /** Active generation, or undefined before readiness and while reconnecting. */
  getSnapshot(): ConnectionGeneration | undefined
  /** Subscribe to generation establishment, replacement, and loss. */
  subscribe(listener: () => void): () => void
}

/** Observable recovery lifecycle of the owned Connection loop. */
export interface ConnectionStateSource {
  /** Current state, or undefined before the first connection outcome. */
  getSnapshot(): ConnectionState | undefined
  /** Subscribe to state changes. */
  subscribe(listener: () => void): () => void
}

/** Required services (none — this is the wire root). */
export const inject: string[] = []

/**
 * Physical carrier selected when the Connection service is installed. The
 * served web app omits it and gets HTTP + WebSocket; a shell that owns a
 * different transport (the worker preview's postMessage tunnel) provides both
 * halves instead of forking this plugin.
 */
export interface ClientTransportHooks {
  /**
   * Already decoded logical RPC carrier. When present it replaces the HTTP
   * caller outright: no envelopes, no `fetch`, no `openStream` (an in-process
   * Host such as a test mock plugs in here).
   */
  rpc?: ClientConnectionRpc
  /** Transport for generic unary RPC channels (the Typert gateway); unused when `rpc` is present. */
  fetch?: RpcFetch
  /** Worker-local Gateway stream carrier; absent when the page uses the Gateway WebSocket or `rpc` is present. */
  openStream?: RpcStreamOpen
  /**
   * Bundle transport for the module system, present when the carrier also owns
   * bundle bytes (the worker tunnel). Absent in the served web app, whose
   * bundles load over HTTP.
   */
  loadBundle?(url: string): Promise<void>
  /**
   * The transport owner declares the page owns the Host outright: the Host
   * runs inside a worker this page spawned, so no other party can reach it and
   * the loopback stand-in for "the owner's own machine" is vacuous.
   * `ctx.connection.isLoopback` then reports the privileged surface reachable
   * regardless of the page authority. Only a shell that assembles its own
   * transport can set this; served pages never carry the global at all.
   */
  ownsHost?: boolean
  /** Authenticated WebSocket factory; omission uses the browser API and its cookie jar. */
  createWebSocket?: ConnectionWebSocketFactory
  /** Host base URL for desktop or Node sockets; omission uses the document base. */
  streamBaseUrl?: string
}

/** Page global carrying {@link ClientTransportHooks}; absent in the served web app. */
interface ClientTransportGlobal {
  __ORSUS_TRANSPORT__?: ClientTransportHooks
  __ORSUS_CONNECTION_RECOVERY__?: unknown
}

/** Browser location fields used to classify loopback authority. */
export interface ConnectionLocation {
  readonly hostname: string
}

/** Instance-local inputs for installing a Connection service. */
export interface ConnectionInstallOptions {
  /** Forwarded-event participation; omission selects answer for a page and none otherwise. */
  readonly interactions?: ConnectionInteractions
  /** Explicit physical carrier; omit for the browser HTTP + WebSocket carrier. */
  readonly transport?: ClientTransportHooks
  /** Reconnect timing overrides; omitted fields use controller defaults. */
  readonly recovery?: ConnectionRecoveryConfig
  /** Page location; omit for a non-browser composition. */
  readonly location?: ConnectionLocation
}

/**
 * The ctx.connection service API. API Gateway supplies generation readiness
 * and reset callbacks; Connection stays independent of downstream domain state.
 */
export interface ConnectionHandle {
  /** Forwarded-event participation selected at installation. */
  readonly interactions: ConnectionInteractions
  /**
   * Whether the privileged surface is reachable: the page authority is
   * loopback, the transport declares the page owns the Host
   * ({@link ClientTransportHooks.ownsHost}), or the context is not a browser.
   */
  readonly isLoopback: boolean
  /** Current Remote event generation and the Host facts carried by its opening frame. */
  readonly generation: ConnectionGenerationState
  /** Current recovery lifecycle for connection-specific consumers. */
  readonly state: ConnectionStateSource
  /** How long this page leaves a lost connection unannounced, for consumers that keep their own state of it. */
  readonly lossNoticeMs?: number
  /** Generic logical RPC channels over the same Connection transport. */
  readonly rpc: ClientConnectionRpc
  /** Fetch-backed facilities, when the installed carrier supports them. */
  readonly http?: ConnectionHttp
  /**
   * Create a socket on the selected carrier; the channel owns framing and closing.
   * @param path - absolute logical channel path, resolved beneath the Host mount.
   * @returns a newly connecting socket using the installed authentication factory.
   */
  openWebSocket(path: string): ConnectionWebSocket
  /** Reset retry progression and replace the current attempt immediately. */
  reconnect(): void
  /**
   * Register the sole source defining Host generations. The source reports
   * ready only after its incremental listeners are attached.
   * @param source - long-lived generation source owned by the push carrier.
   * @returns disposer withdrawing the source and stopping an active loop.
   */
  registerGenerationSource(source: ConnectionGenerationSource): () => void
  /**
   * Start the connect/reconnect loop with the consumer's state callbacks.
   * API Gateway owns the loop; a second call throws.
   * @param sinks - connection-state callbacks.
   * @param config - explicit timing overrides; omitted fields use Host bootstrap timing.
   * @returns lifecycle controls for the loop.
   */
  start(sinks: ConnectionSinks, config?: ConnectionRecoveryConfig): ConnectionLoop
}

/** Controls retained by the sole owner of a running connection loop. */
export interface ConnectionLoop {
  /** Stop the loop and withdraw its active generation. */
  stop(): void
}

interface ConnectionOwner {
  readonly token: object
  readonly source: ConnectionGenerationSource
  readonly controller: ConnectionController
  readonly stopNetworkWatch: () => void
}

interface BrowserNetworkTarget {
  readonly navigator?: { readonly onLine?: boolean }
  addEventListener(type: 'online' | 'offline', listener: () => void): void
  removeEventListener(type: 'online' | 'offline', listener: () => void): void
}

/** Longest pause between two looks at the clock that tell sleep apart from running. */
const WAKE_TICK_MS = 5000

/**
 * The browser's network state describes the way to other computers, and changes whenever a VPN, a virtual adapter, or
 * Wi-Fi comes or goes. For a Host on this computer it is at most a hint.
 * @param hostStillThere - omitted for a Host on another computer, whose connection `offline` ends; otherwise the
 *   connection is ended only when this resolves false.
 */
function watchBrowserNetwork(
  controller: ConnectionController, wakeGapMs: number, hostStillThere?: () => Promise<boolean>,
): () => void {
  const browser = (globalThis as { readonly window?: BrowserNetworkTarget }).window
  const initiallyAvailable = browser?.navigator?.onLine
  if (browser === undefined || initiallyAvailable === undefined) return () => {}
  const online = (): void => { controller.resume() }
  let stopped = false
  const offline = (): void => {
    if (hostStillThere === undefined) {
      controller.setNetworkAvailable(false)
      return
    }
    void hostStillThere().then((there) => {
      if (!there && !stopped && browser.navigator?.onLine === false) controller.setNetworkAvailable(false)
    })
  }
  if (hostStillThere === undefined) controller.setNetworkAvailable(initiallyAvailable)
  browser.addEventListener('online', online)
  browser.addEventListener('offline', offline)
  let seen = Date.now()
  const wake = wakeGapMs === 0 ? undefined : setInterval(() => {
    const now = Date.now()
    const slept = now - seen > wakeGapMs
    seen = now
    // Connections from before the sleep may be silent for good, and no event says so.
    if (slept) controller.reconnect()
  }, Math.min(WAKE_TICK_MS, Math.ceil(wakeGapMs / 2)))
  return () => {
    stopped = true
    clearInterval(wake)
    browser.removeEventListener('online', online)
    browser.removeEventListener('offline', offline)
  }
}

/**
 * Install one Context-owned Connection service from explicit composition inputs.
 * @param ctx - client Cordis context.
 * @param options - interaction participation, physical carrier, reconnect timing, and page location.
 */
export function installConnection(ctx: Context, options: ConnectionInstallOptions = {}): void {
  const pageLocation = options.location
  const transport = options.transport
  const recovery = options.recovery ?? {}
  const interactions = options.interactions ?? (pageLocation === undefined ? 'none' : 'answer')
  const fetch = transport?.fetch ?? pageRpcFetch
  const unaryAuthorizations = new Map<string, UnaryAuthorization>()
  let limits: CarrierLimits | undefined
  const requests = new CarrierRequests(fetch, () => limits, () => {
    console.warn('[connection] the Host stopped answering; replacing the connection')
    handle.reconnect()
  })
  const rpc = transport?.rpc
    ?? createWebConnectionRpc(requests.fetch, transport?.openStream, endpoint => unaryAuthorizations.get(endpoint))
  let generationSource: ConnectionGenerationSource | undefined
  let owner: ConnectionOwner | undefined
  let generationId = 0
  let generation: ConnectionGeneration | undefined
  let state: ConnectionState | undefined
  const generationListeners = new Set<() => void>()
  const stateListeners = new Set<() => void>()
  const publishGeneration = (next: ConnectionGeneration | undefined): void => {
    if (Object.is(generation, next)) return
    generation = next
    for (const listener of [...generationListeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[connection] generation listener threw:', error)
      }
    }
  }
  let lossNotice: ReturnType<typeof setTimeout> | undefined
  let unannounced: ConnectionState | undefined
  /** Hold a loss back until it has lasted `graceMs`; recovery within that time is never announced. */
  const announceState = (next: ConnectionState, graceMs: number): void => {
    if (next !== 'connected' && state === 'connected' && graceMs > 0) {
      unannounced = next
      lossNotice ??= setTimeout(() => {
        lossNotice = undefined
        publishState(unannounced)
      }, graceMs)
      return
    }
    publishState(next)
  }
  const publishState = (next: ConnectionState | undefined): void => {
    if (next === 'connected' || next === undefined) {
      clearTimeout(lossNotice)
      lossNotice = undefined
    }
    if (state === next) return
    state = next
    for (const listener of [...stateListeners]) {
      try {
        listener()
      } catch (error) {
        console.error('[connection] state listener threw:', error)
      }
    }
  }
  const releaseOwner = (current: ConnectionOwner): void => {
    if (owner !== current) return
    owner = undefined
    limits = undefined
    current.stopNetworkWatch()
    current.controller.stop()
    publishGeneration(undefined)
    publishState(undefined)
  }
  const handle: ConnectionHandle = {
    interactions,
    get lossNoticeMs() { return resolveConnectionConfig(recovery).lossNoticeMs },
    openWebSocket: path => openConnectionWebSocket(path, transport?.createWebSocket, transport?.streamBaseUrl),
    isLoopback: transport?.ownsHost === true || pageLocation === undefined || isLoopbackHostname(pageLocation.hostname),
    generation: {
      getSnapshot: () => generation,
      subscribe: (listener) => {
        generationListeners.add(listener)
        return () => { generationListeners.delete(listener) }
      },
    },
    state: {
      getSnapshot: () => state,
      subscribe: (listener) => {
        stateListeners.add(listener)
        return () => { stateListeners.delete(listener) }
      },
    },
    rpc,
    ...transport?.rpc === undefined ? {
      http: {
        fetch: requests.fetch,
        authorizeUnary(endpoints, authorization) {
          const owned = new Set(endpoints)
          for (const endpoint of owned) {
            if (unaryAuthorizations.has(endpoint)) throw new Error(`connection: endpoint ${JSON.stringify(endpoint)} already has authorization`)
          }
          for (const endpoint of owned) unaryAuthorizations.set(endpoint, authorization)
          let active = true
          return () => {
            if (!active) return
            active = false
            for (const endpoint of owned) unaryAuthorizations.delete(endpoint)
          }
        },
      },
    } : {},
    reconnect() {
      if (owner === undefined) return
      // Without a generation no state change reports the drop.
      if (generation === undefined) requests.drop()
      owner.controller.reconnect()
    },
    registerGenerationSource(source) {
      if (generationSource !== undefined) {
        throw new Error('connection: a generation source is already registered')
      }
      generationSource = source
      return () => {
        if (generationSource !== source) return
        generationSource = undefined
        const current = owner
        if (current?.source === source) releaseOwner(current)
      }
    },
    start(sinks, config) {
      if (owner !== undefined) throw new Error('connection: the stream loop is already owned by another consumer')
      const source = generationSource
      if (source === undefined) throw new Error('connection: no generation source is registered')
      const token = {}
      const timing = { ...recovery, ...config }
      const { lossNoticeMs, requestStallMs, requestCheckTimeoutMs, wakeGapMs } = resolveConnectionConfig(timing)
      const ownsGeneration = (): boolean => owner?.token === token
      const controller = new ConnectionController(source, {
        ...sinks,
        onConnected: (host) => {
          const nextGeneration = { id: ++generationId, host }
          publishGeneration(nextGeneration)
          if (!ownsGeneration() || !Object.is(generation, nextGeneration)) return
          sinks.onConnected?.(host)
        },
        onStateChange: (state) => {
          // Before any listener: what listeners send for the new state must not be ended with the old one.
          if (state !== 'connected') {
            if (generation !== undefined) requests.drop()
            publishGeneration(undefined)
          } else if (generationId > 0) {
            requests.endUnanswered()
          }
          if (!ownsGeneration()) return
          announceState(state, lossNoticeMs)
          sinks.onStateChange?.(state)
        },
      }, timing)
      // A shell's own Host process needs no asking: the shell watches it.
      const hostStillThere = transport?.ownsHost === true ? () => Promise.resolve(true)
        : pageLocation !== undefined && isLoopbackHostname(pageLocation.hostname) ? () => requests.reachable()
          : undefined
      const current = { token, source, controller, stopNetworkWatch: watchBrowserNetwork(controller, wakeGapMs, hostStillThere) }
      owner = current
      // A worker-local carrier has no network connection that could go silent.
      if (transport?.openStream === undefined && transport?.rpc === undefined) {
        limits = {
          stallMs: requestStallMs, checkTimeoutMs: requestCheckTimeoutMs, ownHost: transport?.ownsHost === true,
        }
      }
      controller.start()
      return {
        stop: () => { releaseOwner(current) },
      }
    },
  }
  ctx.provide('connection', handle)
}

/**
 * Client plugin body: read the page composition and install its Connection service.
 * @param ctx - client Cordis context.
 */
export function apply(ctx: Context): void {
  const globals = globalThis as ClientTransportGlobal
  const pageLocation = typeof location === 'undefined' ? undefined : location
  const transport = globals.__ORSUS_TRANSPORT__
  installConnection(ctx, {
    ...(transport === undefined ? {} : { transport }),
    recovery: resolveConnectionConfig(globals.__ORSUS_CONNECTION_RECOVERY__),
    ...(pageLocation === undefined ? {} : { location: pageLocation }),
  })
}
