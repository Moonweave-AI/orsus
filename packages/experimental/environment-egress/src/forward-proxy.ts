/**
 * Non-intercepting SNI / HTTP `CONNECT` / plain HTTP forward proxy.
 * Decides on the `CONNECT` host and cleartext TLS ClientHello SNI, and on every plain HTTP request, without
 * ever decrypting TLS, terminating TLS, or requiring any CA certificate inside environments.
 * Destinations are resolved once, refused when any address is non-public, and dialed by that address.
 * @module @moonweaveai/orsus-experimental-environment-egress/forward-proxy
 */

import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http'
import { connect as netConnect, createServer as createTcpServer, isIP, type Server as TcpServer, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import type { EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { HostRoute } from './host-route.ts'
import { EgressError, toEgressErrorPayload } from './errors.ts'
import { listenServer } from './gateway.ts'
import { endToEndHeaders } from './headers.ts'
import { admitAnswers, admitProxyName, classifyAnswers, isPublicName, normalizeHostname, type VpnAccess } from './policy.ts'
import { drainRequestBody } from './request-drain.ts'
import { parseTlsClientHelloSni, type SniParseResult } from './sni.ts'
import { chmodUnixSocket, removeUnixSocket } from './sockets.ts'
import type {
  AddressConnector,
  DnsResolver,
  EgressAuditEvent,
  EgressDecision,
  EgressSpec,
  EvaluateDomainOptions,
  ForwardProxyEndpointInfo,
} from './types.ts'

const TLS_CONTENT_TYPE_HANDSHAKE = 0x16

/** Runtime dependencies consulted by one per-environment forward proxy listener. */
export interface ForwardProxyRuntimeContext {
  /** Owning environment identifier bound to this listener. */
  readonly environmentId: EnvironmentId
  /** Validated deployment settings. */
  readonly spec: EgressSpec
  /** Host path of the Unix socket the proxy listens on. */
  readonly socketPath: string
  /** Read the environment's bound agent id for audit records. */
  readonly readAgentId: () => string
  /** Evaluate a domain against the live policy and taint state. */
  readonly evaluateDomain: (host: string, options?: EvaluateDomainOptions) => EgressDecision
  /** Record one audit event (never carries secrets or Host paths). */
  readonly recordAudit: (event: Omit<EgressAuditEvent, 'seq' | 'timestamp'>) => void
  /** Resolve an approved hostname to addresses; every address must be public or the connection is refused. */
  readonly resolveHost: DnsResolver
  /** Host-only route for ordinary upstream connections. */
  readonly route?: HostRoute
  /** The person's permission for VPN stand-in addresses; absent refuses them. */
  readonly vpn?: VpnAccess
  /** Optional connector for an already-resolved address, replaced by loopback tests; defaults to `net.connect`. */
  readonly connectAddress?: AddressConnector | undefined
}

/** Running per-environment SNI/CONNECT forward proxy handle. */
export interface ForwardProxyHandle {
  /** Bound host, port, and proxy URL. */
  readonly endpoint: ForwardProxyEndpointInfo
  /**
   * Re-evaluate every open tunnel and in-flight HTTP exchange against the current policy and taint state,
   * destroying and auditing each one that is no longer allowed. Call after any policy narrowing or taint change.
   */
  revalidate(): void
  /**
   * Close the Unix socket listener and destroy all active client and upstream sockets to quiescence.
   * @returns resolution once the server, every tracked socket, and every in-flight handler have closed.
   */
  close(): Promise<void>
}

/** Destination of one tunnel or HTTP exchange, re-checked whenever policy or taint changes. */
interface ExchangeDestination {
  readonly host: string
  readonly port: number
  readonly options: EvaluateDomainOptions
  readonly action: 'tls-sni' | 'http-connect' | 'http-proxy'
}

/**
 * One tunnel or HTTP exchange from the moment its destination is allowed, including the handshake and name
 * resolution that precede the upstream connection. Revalidation destroys every socket it holds.
 */
interface LiveExchange extends ExchangeDestination {
  /** The client socket first; the upstream socket is appended once it exists. */
  readonly sockets: Socket[]
  /** Set once the connection relies on the person's VPN permission, so withdrawing it closes the connection. */
  viaVpn?: boolean
}

interface ProxyState {
  readonly runtime: ForwardProxyRuntimeContext
  readonly connect: AddressConnector
  readonly shutdown: AbortSignal
  readonly live: Set<LiveExchange>
  readonly track: (socket: Socket) => Socket
}

/**
 * Start a per-environment SNI/CONNECT/HTTP forward proxy without TLS interception.
 * @param runtime - per-environment policy evaluator, audit sink, resolver, and optional test connector.
 * @returns bound proxy endpoint, revalidation hook, and quiescent close handle.
 */
export async function startForwardProxy(runtime: ForwardProxyRuntimeContext): Promise<ForwardProxyHandle> {
  const sockets = new Set<Socket>()
  const closed: Promise<void>[] = []
  const inFlight = new Set<Promise<void>>()
  const shutdown = new AbortController()
  const live = new Set<LiveExchange>()

  const track = (socket: Socket): Socket => {
    if (sockets.has(socket)) return socket
    sockets.add(socket)
    closed.push(new Promise<void>((resolve) => {
      socket.once('close', () => {
        sockets.delete(socket)
        resolve()
      })
    }))
    return socket
  }
  const state: ProxyState = { runtime, connect: runtime.connectAddress ?? netConnect, shutdown: shutdown.signal, live, track }

  const httpServer: HttpServer = createHttpServer({ maxHeaderSize: runtime.spec.maxClientHelloBytes }, (req, res) => {
    runTask(inFlight, () => handlePlainHttp(state, req, res), () => { res.destroy() })
  })
  httpServer.headersTimeout = runtime.spec.handshakeTimeoutMs
  httpServer.on('connect', (req, duplex, head) => {
    // The server only emits `connect` for sockets it received from `net.Server`.
    const clientSocket = duplex as Socket
    runTask(inFlight, () => handleConnectTunnel(state, String(req.url), clientSocket, head), () => { clientSocket.destroy() })
  })
  httpServer.on('clientError', (_error, clientSocket) => {
    writeRawHttpError(clientSocket, 400, new EgressError('Malformed HTTP request.', 'EGRESS_INPUT_INVALID'))
  })

  const server: TcpServer = createTcpServer((clientSocket) => {
    track(clientSocket)
    clientSocket.on('error', () => { clientSocket.destroy() })
    runTask(inFlight, async () => {
      const initial = await readInitialChunk(clientSocket, runtime.spec.handshakeTimeoutMs)
      if (initial === undefined || initial.length === 0) {
        clientSocket.destroy()
        return
      }
      if (initial[0] === TLS_CONTENT_TYPE_HANDSHAKE) {
        await handleRawTlsSni(state, clientSocket, initial)
        return
      }
      clientSocket.unshift(initial)
      httpServer.emit('connection', clientSocket)
      // `readInitialChunk` left the socket paused; the HTTP parser does not resume it.
      clientSocket.resume()
    }, () => { clientSocket.destroy() })
  })

  await removeUnixSocket(runtime.socketPath)
  await listenServer(server, runtime.socketPath)
  await chmodUnixSocket(runtime.socketPath)
  const endpoint: ForwardProxyEndpointInfo = { socketPath: runtime.socketPath }

  let closing: Promise<void> | undefined
  return {
    endpoint,
    revalidate(): void {
      for (const exchange of [...live]) {
        const decision = runtime.evaluateDomain(exchange.host, exchange.options)
        const withdrawn = exchange.viaVpn === true && runtime.vpn?.allowed() !== true
        if (decision.allowed && !withdrawn) continue
        live.delete(exchange)
        runtime.recordAudit({
          component: 'forward-proxy',
          environmentId: runtime.environmentId,
          agentId: runtime.readAgentId(),
          action: 'tunnel-revoke',
          target: `${exchange.host}:${exchange.port}`,
          decision: 'deny',
          posture: decision.effectivePosture,
          tainted: decision.tainted,
          errorCode: 'EGRESS_DENIED',
          reason: `Open ${exchange.action} connection closed: ${withdrawn ? 'the person withdrew the VPN permission.' : decision.message}`,
        })
        for (const socket of exchange.sockets) socket.destroy()
      }
    },
    close(): Promise<void> {
      closing ??= (async () => {
        shutdown.abort(new Error('Forward proxy closed.'))
        await new Promise<void>((resolve) => {
          server.close(() => { resolve() })
          for (const socket of [...sockets]) socket.destroy()
        })
        await Promise.allSettled([...inFlight])
        await Promise.all([...closed])
        await removeUnixSocket(runtime.socketPath)
      })()
      return closing
    },
  }
}

/**
 * Register `destination` as a live exchange for the duration of `work`, so a policy or taint change that no longer
 * allows it destroys its sockets while it is still handshaking or resolving its name.
 */
async function withLiveExchange(
  state: ProxyState,
  destination: ExchangeDestination,
  client: Socket,
  work: (exchange: LiveExchange) => Promise<void>,
): Promise<void> {
  const exchange: LiveExchange = { ...destination, sockets: [client] }
  state.live.add(exchange)
  try {
    await work(exchange)
  } finally {
    state.live.delete(exchange)
  }
}

/** Run one handler, containing its failure with `onFailure` and recording it in `inFlight` until it settles. */
function runTask(inFlight: Set<Promise<void>>, work: () => Promise<void>, onFailure: () => void): void {
  const task: Promise<void> = work().catch(onFailure).finally(() => { inFlight.delete(task) })
  inFlight.add(task)
}

function auditStance(runtime: ForwardProxyRuntimeContext, protocol: EvaluateDomainOptions['protocol']): EgressDecision {
  return runtime.evaluateDomain('', { protocol })
}

function auditDecision(
  runtime: ForwardProxyRuntimeContext,
  action: 'tls-sni' | 'http-connect' | 'http-proxy',
  target: string,
  method: string | undefined,
  decision: EgressDecision,
): void {
  runtime.recordAudit({
    component: 'forward-proxy',
    environmentId: runtime.environmentId,
    agentId: runtime.readAgentId(),
    action,
    target,
    ...(method === undefined ? {} : { method }),
    decision: decision.allowed ? 'allow' : 'deny',
    posture: decision.effectivePosture,
    tainted: decision.tainted,
    ...(decision.allowed ? {} : { errorCode: 'EGRESS_DENIED' as const }),
    reason: decision.message,
  })
}

function auditRefusal(
  runtime: ForwardProxyRuntimeContext,
  action: 'tls-sni' | 'http-connect' | 'http-proxy',
  target: string,
  method: string | undefined,
  stance: EgressDecision,
  reason: string,
): void {
  runtime.recordAudit({
    component: 'forward-proxy',
    environmentId: runtime.environmentId,
    agentId: runtime.readAgentId(),
    action,
    target,
    ...(method === undefined ? {} : { method }),
    decision: 'deny',
    posture: stance.effectivePosture,
    tainted: stance.tainted,
    errorCode: 'EGRESS_DENIED',
    reason,
  })
}

function deniedError(runtime: ForwardProxyRuntimeContext, decision: EgressDecision, host: string): EgressError {
  return new EgressError(decision.message, 'EGRESS_DENIED', {
    environmentId: runtime.environmentId,
    domain: decision.host || host,
    posture: decision.effectivePosture,
    tainted: decision.tainted,
  })
}

async function handleRawTlsSni(state: ProxyState, client: Socket, firstChunk: Buffer): Promise<void> {
  const { runtime } = state
  const inspected = await readUntilClientHello(client, firstChunk, runtime.spec.maxClientHelloBytes, runtime.spec.handshakeTimeoutMs)
  if (inspected === undefined) {
    client.destroy()
    return
  }

  const { parsed, buffered } = inspected
  const stance = auditStance(runtime, 'tls-sni')
  if (parsed.kind !== 'sni') {
    auditRefusal(
      runtime,
      'tls-sni',
      parsed.kind === 'no-sni' ? 'missing-sni' : 'malformed-tls',
      undefined,
      stance,
      parsed.kind === 'malformed' ? parsed.reason : 'TLS ClientHello omitted required SNI hostname.',
    )
    client.destroy()
    return
  }

  const options: EvaluateDomainOptions = { port: 443, protocol: 'tls-sni' }
  const decision = runtime.evaluateDomain(parsed.hostname, options)
  auditDecision(runtime, 'tls-sni', `${decision.host || parsed.hostname}:443`, undefined, decision)
  if (!decision.allowed) {
    client.destroy()
    return
  }

  // Forward exact unmodified ClientHello bytes directly to upstream — no TLS termination.
  await withLiveExchange(state, { host: decision.host, port: 443, options, action: 'tls-sni' }, client, async (exchange) => {
    await relayTunnel(state, client, exchange, buffered)
  })
}

async function handleConnectTunnel(state: ProxyState, authority: string, client: Socket, head: Buffer): Promise<void> {
  const { runtime } = state
  state.track(client)
  const parsedTarget = parseAuthority(authority, 443)
  if (parsedTarget === undefined) {
    writeRawHttpError(client, 400, new EgressError('Malformed CONNECT authority.', 'EGRESS_INPUT_INVALID'))
    return
  }

  const options: EvaluateDomainOptions = { port: parsedTarget.port, protocol: 'http-connect' }
  const connectDecision = runtime.evaluateDomain(parsedTarget.host, options)
  if (!connectDecision.allowed) {
    auditDecision(runtime, 'http-connect', `${connectDecision.host || parsedTarget.host}:${parsedTarget.port}`, 'CONNECT', connectDecision)
    writeRawHttpError(client, 403, deniedError(runtime, connectDecision, parsedTarget.host))
    return
  }

  await withLiveExchange(
    state,
    { host: connectDecision.host, port: parsedTarget.port, options, action: 'http-connect' },
    client,
    async (exchange) => { await establishConnectTunnel(state, client, head, parsedTarget.port, connectDecision, exchange) },
  )
}

async function establishConnectTunnel(
  state: ProxyState,
  client: Socket,
  head: Buffer,
  port: number,
  connectDecision: EgressDecision,
  exchange: LiveExchange,
): Promise<void> {
  const { runtime } = state
  // Acknowledge CONNECT so the client sends its TLS ClientHello.
  client.write('HTTP/1.1 200 Connection Established\r\n\r\n')

  const firstPayload = head.length > 0
    ? head
    : await readInitialChunk(client, runtime.spec.handshakeTimeoutMs)
  if (firstPayload === undefined || firstPayload.length === 0) {
    client.destroy()
    return
  }

  const target = `${connectDecision.host}:${port}`
  const stance = auditStance(runtime, 'tls-sni')
  // A tunnel carries TLS only: cleartext protocols and mismatched names would skip the per-request checks.
  if (firstPayload[0] !== TLS_CONTENT_TYPE_HANDSHAKE) {
    auditRefusal(runtime, 'tls-sni', target, 'CONNECT', stance, 'CONNECT tunnels must start with a TLS ClientHello.')
    client.destroy()
    return
  }

  const inspected = await readUntilClientHello(client, firstPayload, runtime.spec.maxClientHelloBytes, runtime.spec.handshakeTimeoutMs)
  if (inspected === undefined) {
    client.destroy()
    return
  }
  if (inspected.parsed.kind !== 'sni') {
    auditRefusal(
      runtime,
      'tls-sni',
      target,
      'CONNECT',
      stance,
      inspected.parsed.kind === 'malformed'
        ? inspected.parsed.reason
        : 'TLS ClientHello inside CONNECT tunnel omitted SNI.',
    )
    client.destroy()
    return
  }

  const sniHost = normalizeHostname(inspected.parsed.hostname)
  if (sniHost !== connectDecision.host) {
    const shown = sniHost ?? 'an invalid name'
    auditRefusal(
      runtime,
      'tls-sni',
      `${sniHost ?? inspected.parsed.hostname}:${port}`,
      'CONNECT',
      stance,
      `TLS SNI '${shown}' does not match CONNECT host '${connectDecision.host}'.`,
    )
    client.destroy()
    return
  }

  auditDecision(runtime, 'http-connect', target, 'CONNECT', connectDecision)
  await relayTunnel(state, client, exchange, inspected.buffered)
}

/** Evaluate and forward one plain HTTP request; every request on a kept-alive connection passes through here. */
async function handlePlainHttp(state: ProxyState, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { runtime } = state
  const method = String(req.method).toUpperCase()

  let url: URL
  try {
    url = new URL(String(req.url))
  } catch (error: unknown) {
    // `req.url` is client input; an unparsable target is a 400 for the client, not a proxy fault.
    void error
    await refuseHttp(state, req, res, 400, new EgressError('HTTP proxy request requires an absolute http:// URL.', 'EGRESS_INPUT_INVALID'))
    return
  }
  if (url.protocol !== 'http:' || url.username !== '' || url.password !== '') {
    await refuseHttp(state, req, res, 400, new EgressError('Plain HTTP proxy only forwards credential-free http:// URLs; use CONNECT for HTTPS.', 'EGRESS_INPUT_INVALID'))
    return
  }

  const port = url.port === '' ? 80 : Number(url.port)
  const options: EvaluateDomainOptions = { port, protocol: 'http', method }
  const decision = runtime.evaluateDomain(url.hostname, options)
  auditDecision(runtime, 'http-proxy', `${decision.host || url.hostname}:${port}`, method, decision)
  if (!decision.allowed) {
    await refuseHttp(state, req, res, 403, deniedError(runtime, decision, url.hostname))
    return
  }

  // The destination is the request target; a different `Host` would let a shared edge serve another tenant.
  const claimedHost = req.headers.host
  if (claimedHost !== undefined && claimedHost.toLowerCase() !== url.host) {
    auditRefusal(runtime, 'http-proxy', `${decision.host}:${port}`, method, decision, 'Host header does not match the request target.')
    await refuseHttp(state, req, res, 400, new EgressError('Host header does not match the request target.', 'EGRESS_INPUT_INVALID', { domain: decision.host }))
    return
  }

  await withLiveExchange(state, { host: decision.host, port, options, action: 'http-proxy' }, req.socket, async (exchange) => {
    await forwardPlainHttp(state, req, res, { url, decision, port, method, exchange })
  })
}

/** Facts of one plain HTTP request already approved by policy. */
interface PlainHttpRequestFacts {
  readonly url: URL
  readonly decision: EgressDecision
  readonly port: number
  readonly method: string
  readonly exchange: LiveExchange
}

async function forwardPlainHttp(
  state: ProxyState,
  req: IncomingMessage,
  res: ServerResponse,
  facts: PlainHttpRequestFacts,
): Promise<void> {
  const { runtime } = state
  const { url, decision, port, method, exchange } = facts
  let upstream: Socket
  try {
    upstream = await dialPublic(state, exchange, req.socket, 'http')
  } catch (error: unknown) {
    await writeDialFailure(state, req, res, decision, port, 'http-proxy', method, error)
    return
  }
  upstream.setTimeout(runtime.spec.upstreamTimeoutMs)
  exchange.sockets.push(upstream)

  await new Promise<void>((resolve) => {
    const finish = (): void => { resolve() }
    const upstreamReq = httpRequest({
      createConnection: () => upstream,
      method,
      path: `${url.pathname}${url.search}`,
      headers: { ...endToEndHeaders(req.headers), host: url.host, connection: 'close' },
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode as number, endToEndHeaders(upstreamRes.headers))
      upstreamRes.pipe(res)
      // An upstream that drops mid-response must not leave the client waiting for the rest of the body.
      upstreamRes.once('close', () => {
        if (!res.writableEnded) res.destroy()
      })
    })
    upstream.once('close', finish)
    upstream.once('timeout', () => { upstream.destroy() })
    upstreamReq.on('error', () => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      writeHttpError(res, 502, new EgressError(`Upstream connection to '${decision.host}' failed.`, 'EGRESS_UPSTREAM_ERROR', { domain: decision.host }))
    })
    res.once('close', () => { upstream.destroy() })
    req.pipe(upstreamReq)
  })
}

async function writeDialFailure(
  state: ProxyState,
  req: IncomingMessage,
  res: ServerResponse,
  decision: EgressDecision,
  port: number,
  action: 'http-proxy',
  method: string,
  error: unknown,
): Promise<void> {
  const { runtime } = state
  if (error instanceof EgressError && isRefusal(error)) {
    auditRefusal(runtime, action, `${decision.host}:${port}`, method, decision, error.message)
    await refuseHttp(state, req, res, 403, error)
    return
  }
  // The client left or the proxy closed while the name resolved; nobody is waiting for a reply.
  if (res.destroyed || res.socket?.destroyed === true) return
  if (error instanceof EgressError && error.code === 'EGRESS_UPSTREAM_ERROR') {
    await refuseHttp(state, req, res, 502, error)
    return
  }
  await refuseHttp(state, req, res, 502, new EgressError(`Upstream connection to '${decision.host}' failed.`, 'EGRESS_UPSTREAM_ERROR', { domain: decision.host }))
}

/** Whether a dial failed because the destination is not permitted, rather than unreachable. */
function isRefusal(error: EgressError): boolean {
  return error.code === 'EGRESS_DENIED' || error.code === 'EGRESS_VPN_CONSENT_REQUIRED'
}

/**
 * Resolve the exchange's host once, refuse any address {@link admitAnswers} does not admit, and connect to the first
 * resolved address so a second resolution can never redirect the connection.
 * A public name this Host cannot look up goes to the proxy by name, only with the person's permission.
 * The connection is tracked for `close()` as soon as it exists and is never opened once the proxy closed or the client
 * left during the resolution.
 */
async function dialPublic(state: ProxyState, exchange: LiveExchange, client: Socket, scheme: 'http' | 'https'): Promise<Socket> {
  const { host, port } = exchange
  const closed = (): boolean => state.shutdown.aborted || client.destroyed
  const route = state.runtime.connectAddress === undefined ? state.runtime.route : undefined
  const origin = new URL(scheme + '://' + (isIP(host) === 6 ? `[${host}]` : host) + ':' + String(port))
  const abandoned = (): EgressError =>
    new EgressError(`Connection to '${host}' abandoned: the client or the proxy closed during name resolution.`, 'EGRESS_CLOSED', { domain: host })
  const unusable = (): EgressError =>
    new EgressError(`Name resolution for '${host}' returned no usable address.`, 'EGRESS_UPSTREAM_ERROR', { domain: host })
  // The Host proxy looks the name up itself, so a slow or poisoned DNS server of this network cannot cut off a site.
  if (route !== undefined && isPublicName(host) && await route.proxyFor(origin) !== undefined) {
    await refuseInternalName(state, exchange)
    if (closed()) throw abandoned()
    const socket = await route.tunnel(origin, host, client, state.shutdown, state.runtime.spec.upstreamTimeoutMs)
    if (closed()) {
      socket?.destroy()
      throw new EgressError('Proxy connection closed.', 'EGRESS_CLOSED')
    }
    if (socket !== undefined) {
      exchange.viaVpn = false
      return state.track(socket)
    }
  }
  let addresses: readonly string[] = []
  let lookupFailure: Error | undefined
  try {
    addresses = await state.runtime.resolveHost(host, state.shutdown)
  } catch (error: unknown) {
    lookupFailure = error instanceof Error ? error : new Error(String(error))
  }
  if (closed()) throw abandoned()
  let address = addresses[0]
  if (addresses.some(candidate => isIP(candidate) === 0)) throw unusable()
  if (address !== undefined) {
    // Fake-IP (`198.18.0.0/15`) answers for public hostnames (Clash/Sing-box/Mihomo TUN mode) are admitted.
    const classified = classifyAnswers(addresses)
    if (classified === 'vpn' && isPublicName(host)) {
      admitAnswers(host, addresses, state.runtime.vpn)
      exchange.viaVpn = false
    } else {
      exchange.viaVpn = admitAnswers(host, addresses, state.runtime.vpn) === 'vpn'
    }
  } else {
    if (route === undefined || !isPublicName(host) || await route.proxyFor(origin) === undefined) {
      throw lookupFailure ?? unusable()
    }
    admitProxyName(host, state.runtime.vpn)
    exchange.viaVpn = true
    address = host
  }
  if (route !== undefined) {
    const socket = await route.tunnel(origin, address, client, state.shutdown, state.runtime.spec.upstreamTimeoutMs)
    if (closed()) {
      socket?.destroy()
      throw new EgressError('Proxy connection closed.', 'EGRESS_CLOSED')
    }
    if (socket !== undefined) return state.track(socket)
    // The proxy was switched off meanwhile; a direct connection by name would skip the address check.
    if (address === host && isIP(host) === 0) throw unusable()
  }
  return state.track(state.connect({ host: address, port }))
}

/** Decisions about names that neither the deployment nor the person listed. */
const UNLISTED_NAME_REASONS: ReadonlySet<string> = new Set([
  'allowed-general-https', 'allowed-general-http-read', 'allowed-web-browsing',
])

/**
 * Refuse an unlisted name that this computer finds at an internal address, which its own proxy would otherwise reach.
 * Listed names skip the lookup: some providers answer blocked sites with a loopback address. A lookup without an
 * answer in time says nothing about the name.
 */
async function refuseInternalName(state: ProxyState, exchange: LiveExchange): Promise<void> {
  const { host } = exchange
  if (!UNLISTED_NAME_REASONS.has(state.runtime.evaluateDomain(host, exchange.options).reasonCode)) return
  const waiting = AbortSignal.any([state.shutdown, AbortSignal.timeout(state.runtime.spec.proxyNameCheckMs)])
  const addresses = await Promise.race([
    state.runtime.resolveHost(host, waiting).catch((_unanswered: unknown) => []),
    new Promise<readonly string[]>((resolve) => { waiting.addEventListener('abort', () => { resolve([]) }, { once: true }) }),
  ])
  if (classifyAnswers(addresses) === 'private') admitAnswers(host, addresses, state.runtime.vpn)
}

async function relayTunnel(
  state: ProxyState,
  client: Socket,
  exchange: LiveExchange,
  initialBytes: Buffer,
): Promise<void> {
  const { runtime } = state
  let upstream: Socket
  try {
    upstream = await dialPublic(state, exchange, client, 'https')
  } catch (error: unknown) {
    if (error instanceof EgressError && isRefusal(error)) {
      auditRefusal(
        runtime,
        exchange.action,
        `${exchange.host}:${exchange.port}`,
        undefined,
        runtime.evaluateDomain(exchange.host, exchange.options),
        error.message,
      )
    }
    client.destroy()
    return
  }
  upstream.setTimeout(runtime.spec.upstreamTimeoutMs)
  exchange.sockets.push(upstream)

  await new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      client.destroy()
      upstream.destroy()
      resolve()
    }

    upstream.once('timeout', finish)
    upstream.once('error', finish)
    client.once('error', finish)
    client.once('close', finish)
    upstream.once('close', finish)

    const startPipe = (): void => {
      upstream.setTimeout(0)
      upstream.write(initialBytes)
      client.pipe(upstream)
      upstream.pipe(client)
    }

    if (upstream.connecting) {
      upstream.once('connect', startPipe)
    } else {
      startPipe()
    }
  })
}

function parseAuthority(authority: string, defaultPort: number): { readonly host: string; readonly port: number } | undefined {
  if (authority.startsWith('[')) {
    const endBracket = authority.indexOf(']')
    if (endBracket <= 1) return undefined
    const host = authority.slice(1, endBracket)
    const rest = authority.slice(endBracket + 1)
    if (rest === '') return { host, port: defaultPort }
    if (!rest.startsWith(':')) return undefined
    const port = Number(rest.slice(1))
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return undefined
    return { host, port }
  }
  const lastColon = authority.lastIndexOf(':')
  if (lastColon === -1) return { host: authority, port: defaultPort }
  const host = authority.slice(0, lastColon)
  const port = Number(authority.slice(lastColon + 1))
  if (host.length === 0 || !Number.isInteger(port) || port < 1 || port > 65_535) return undefined
  return { host, port }
}

function writeRawHttpError(socket: Duplex, statusCode: number, error: EgressError): void {
  const statusText = statusCode === 403 ? 'Forbidden' : 'Bad Request'
  const body = JSON.stringify(toEgressErrorPayload(error))
  const response = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    'Content-Type: application/json',
    'Cache-Control: no-store',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    '',
    body,
  ].join('\r\n')
  socket.end(response)
}

/**
 * Answer a request the proxy does not forward. Its body is read within the drain limits before the reply, so closing
 * the connection afterwards cannot reset it and discard the reply.
 */
async function refuseHttp(
  state: ProxyState,
  req: IncomingMessage,
  res: ServerResponse,
  statusCode: number,
  error: EgressError,
): Promise<void> {
  const { deniedBodyDrainBytes: maxBytes, deniedBodyDrainTimeoutMs: timeoutMs } = state.runtime.spec
  await drainRequestBody(req, { maxBytes, timeoutMs })
  // A client that left during the drain is not waiting for the reply.
  if (res.destroyed) return
  writeHttpError(res, statusCode, error)
}

function writeHttpError(res: ServerResponse, statusCode: number, error: EgressError): void {
  const body = JSON.stringify(toEgressErrorPayload(error))
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    Connection: 'close',
  })
  res.end(body)
}

/** Read the next chunk the socket delivers, leaving it paused; `undefined` on timeout, close, or error. */
async function readInitialChunk(socket: Socket, timeoutMs: number): Promise<Buffer | undefined> {
  return await new Promise<Buffer | undefined>((resolve) => {
    const done = (value: Buffer | undefined): void => {
      clearTimeout(timer)
      socket.removeListener('data', onData)
      socket.removeListener('end', onEnd)
      socket.removeListener('close', onEnd)
      socket.removeListener('error', onEnd)
      resolve(value)
    }
    const timer = setTimeout(() => { done(undefined) }, timeoutMs)
    const onData = (chunk: Buffer): void => {
      socket.pause()
      done(chunk)
    }
    const onEnd = (): void => { done(undefined) }

    socket.once('data', onData)
    socket.once('end', onEnd)
    socket.once('close', onEnd)
    socket.once('error', onEnd)
    socket.resume()
  })
}

async function readUntilClientHello(
  socket: Socket,
  firstChunk: Buffer,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ readonly parsed: SniParseResult; readonly buffered: Buffer } | undefined> {
  if (firstChunk.length > maxBytes) return undefined
  let buffered = firstChunk
  while (true) {
    const parsed = parseTlsClientHelloSni(buffered)
    switch (parsed.kind) {
      case 'sni':
      case 'no-sni':
      case 'malformed':
      case 'not-tls':
        return { parsed, buffered }
      case 'need-more': {
        if (buffered.length >= maxBytes) return undefined
        const next = await readInitialChunk(socket, timeoutMs)
        if (next === undefined || next.length === 0 || buffered.length + next.length > maxBytes) return undefined
        buffered = Buffer.concat([buffered, next])
        break
      }
      /* v8 ignore next 2 -- closed union checked by the compiler. */
      default:
        return assertNever(parsed)
    }
  }
}
