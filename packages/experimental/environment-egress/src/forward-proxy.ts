/**
 * Non-intercepting SNI / HTTP `CONNECT` / plain HTTP forward proxy.
 * Decides strictly on `CONNECT` host, cleartext TLS ClientHello SNI, and plain HTTP request target
 * without ever decrypting TLS, terminating TLS, or requiring any CA certificate inside environments.
 * @module @moonweaveai/dsh-experimental-environment-egress/forward-proxy
 */

import { connect as netConnect, createServer as createTcpServer, type AddressInfo, type Server as TcpServer, type Socket } from 'node:net'
import type { EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { EgressError, toEgressErrorPayload } from './errors.ts'
import { listenServer } from './gateway.ts'
import { normalizeHostname } from './policy.ts'
import { parseTlsClientHelloSni } from './sni.ts'
import type {
  EgressAuditEvent,
  EgressDecision,
  EgressSpec,
  EvaluateDomainOptions,
  ForwardProxyEndpointInfo,
  UpstreamDialer,
} from './types.ts'

const HEADER_END = Buffer.from('\r\n\r\n', 'ascii')
const TLS_CONTENT_TYPE_HANDSHAKE = 0x16

/** Runtime dependencies consulted by one per-environment forward proxy listener. */
export interface ForwardProxyRuntimeContext {
  /** Owning environment identifier bound to this listener. */
  readonly environmentId: EnvironmentId
  /** Validated deployment settings. */
  readonly spec: EgressSpec
  /** Read the environment's bound agent id for audit records. */
  readonly readAgentId: () => string
  /** Evaluate a domain against the live policy and taint state. */
  readonly evaluateDomain: (host: string, options?: EvaluateDomainOptions) => EgressDecision
  /** Record one audit event (never carries secrets or Host paths). */
  readonly recordAudit: (event: Omit<EgressAuditEvent, 'seq' | 'timestamp'>) => void
  /** Optional custom upstream dialer for loopback tests. */
  readonly dialUpstream?: UpstreamDialer | undefined
}

/** Running per-environment SNI/CONNECT forward proxy handle. */
export interface ForwardProxyHandle {
  /** Bound host, port, and proxy URL. */
  readonly endpoint: ForwardProxyEndpointInfo
  /**
   * Close the TCP listener and destroy all active client and upstream sockets to quiescence.
   * @returns resolution once the server and every tracked socket have closed.
   */
  close(): Promise<void>
}

/**
 * Start a per-environment SNI/CONNECT/HTTP forward proxy without TLS interception.
 * @param runtime - per-environment policy evaluator, audit sink, and optional test dialer.
 * @returns bound proxy endpoint and quiescent close handle.
 */
export async function startForwardProxy(runtime: ForwardProxyRuntimeContext): Promise<ForwardProxyHandle> {
  const activeSockets = new Set<Socket>()

  const track = (socket: Socket): Socket => {
    activeSockets.add(socket)
    socket.on('close', () => { activeSockets.delete(socket) })
    return socket
  }

  const server: TcpServer = createTcpServer((clientSocket) => {
    track(clientSocket)
    clientSocket.on('error', () => { clientSocket.destroy() })
    void handleClientConnection(runtime, clientSocket, track).catch(() => {
      clientSocket.destroy()
    })
  })

  await listenServer(server, { host: runtime.spec.proxyBindHost, port: runtime.spec.proxyBindPort })

  const addr = server.address() as AddressInfo
  const formattedHost = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address
  const endpoint: ForwardProxyEndpointInfo = {
    host: addr.address,
    port: addr.port,
    url: `http://${formattedHost}:${addr.port}`,
  }

  let closing: Promise<void> | undefined
  return {
    endpoint,
    close(): Promise<void> {
      if (closing !== undefined) return closing
      closing = (async () => {
        await new Promise<void>((resolve) => {
          server.close(() => { resolve() })
          for (const socket of [...activeSockets]) socket.destroy()
        })
      })()
      return closing
    },
  }
}

async function handleClientConnection(
  runtime: ForwardProxyRuntimeContext,
  client: Socket,
  track: (socket: Socket) => Socket,
): Promise<void> {
  const initial = await readInitialChunk(client, runtime.spec.maxClientHelloBytes, runtime.spec.handshakeTimeoutMs)
  if (initial === undefined || initial.length === 0) {
    client.destroy()
    return
  }

  if (initial[0] === TLS_CONTENT_TYPE_HANDSHAKE) {
    await handleRawTlsSni(runtime, client, initial, track)
    return
  }

  await handleHttpProxy(runtime, client, initial, track)
}

async function handleRawTlsSni(
  runtime: ForwardProxyRuntimeContext,
  client: Socket,
  firstChunk: Buffer,
  track: (socket: Socket) => Socket,
): Promise<void> {
  const inspected = await readUntilSni(
    client,
    firstChunk,
    runtime.spec.maxClientHelloBytes,
    runtime.spec.handshakeTimeoutMs,
  )
  if (inspected === undefined) {
    client.destroy()
    return
  }

  const { parsed, buffered } = inspected
  if (parsed.kind !== 'sni') {
    const decision = runtime.evaluateDomain('', { port: 443, protocol: 'tls-sni' })
    runtime.recordAudit({
      component: 'forward-proxy',
      environmentId: runtime.environmentId,
      agentId: runtime.readAgentId(),
      action: 'tls-sni',
      target: parsed.kind === 'no-sni' ? 'missing-sni' : 'malformed-tls',
      decision: 'deny',
      posture: decision.effectivePosture,
      tainted: decision.tainted,
      errorCode: 'EGRESS_DENIED',
      reason: parsed.kind === 'malformed' ? parsed.reason : 'TLS ClientHello omitted required SNI hostname.',
    })
    client.destroy()
    return
  }

  const decision = runtime.evaluateDomain(parsed.hostname, { port: 443, protocol: 'tls-sni' })
  runtime.recordAudit({
    component: 'forward-proxy',
    environmentId: runtime.environmentId,
    agentId: runtime.readAgentId(),
    action: 'tls-sni',
    target: `${decision.host || parsed.hostname}:443`,
    decision: decision.allowed ? 'allow' : 'deny',
    posture: decision.effectivePosture,
    tainted: decision.tainted,
    ...(decision.allowed ? {} : { errorCode: 'EGRESS_DENIED' as const }),
    reason: decision.message,
  })

  if (!decision.allowed) {
    client.destroy()
    return
  }

  // Forward exact unmodified ClientHello bytes directly to upstream — no TLS termination.
  await relayTcpTunnel(runtime, client, decision.host, 443, buffered, track)
}

async function handleHttpProxy(
  runtime: ForwardProxyRuntimeContext,
  client: Socket,
  firstChunk: Buffer,
  track: (socket: Socket) => Socket,
): Promise<void> {
  const head = await readUntilHeaderEnd(
    client,
    firstChunk,
    runtime.spec.maxClientHelloBytes,
    runtime.spec.handshakeTimeoutMs,
  )
  if (head === undefined) {
    client.destroy()
    return
  }

  const headerText = head.headerBytes.toString('latin1')
  const lines = headerText.split('\r\n')
  const requestLine = lines[0] ?? ''
  const parts = requestLine.split(' ')
  const method = (parts[0] ?? '').toUpperCase()
  const target = parts[1] ?? ''
  const version = parts[2] ?? 'HTTP/1.1'

  if (method === '' || target === '' || !version.startsWith('HTTP/')) {
    writeRawHttpError(client, 400, new EgressError('Malformed HTTP proxy request line.', 'EGRESS_INPUT_INVALID'))
    return
  }

  if (method === 'CONNECT') {
    await handleConnectTunnel(runtime, client, target, head.remainder, track)
    return
  }

  await handlePlainHttpForward(runtime, client, method, target, version, lines.slice(1), head.remainder, track)
}

async function handleConnectTunnel(
  runtime: ForwardProxyRuntimeContext,
  client: Socket,
  authority: string,
  remainder: Buffer,
  track: (socket: Socket) => Socket,
): Promise<void> {
  const parsedTarget = parseAuthority(authority, 443)
  if (parsedTarget === undefined) {
    writeRawHttpError(client, 400, new EgressError('Malformed CONNECT authority.', 'EGRESS_INPUT_INVALID'))
    return
  }

  const connectDecision = runtime.evaluateDomain(parsedTarget.host, {
    port: parsedTarget.port,
    protocol: 'http-connect',
  })

  if (!connectDecision.allowed) {
    runtime.recordAudit({
      component: 'forward-proxy',
      environmentId: runtime.environmentId,
      agentId: runtime.readAgentId(),
      action: 'http-connect',
      target: `${connectDecision.host || parsedTarget.host}:${parsedTarget.port}`,
      method: 'CONNECT',
      decision: 'deny',
      posture: connectDecision.effectivePosture,
      tainted: connectDecision.tainted,
      errorCode: 'EGRESS_DENIED',
      reason: connectDecision.message,
    })
    writeRawHttpError(
      client,
      403,
      new EgressError(connectDecision.message, 'EGRESS_DENIED', {
        environmentId: runtime.environmentId,
        domain: connectDecision.host || parsedTarget.host,
        posture: connectDecision.effectivePosture,
        tainted: connectDecision.tainted,
      }),
    )
    return
  }

  // Acknowledge CONNECT so the client sends its TLS ClientHello (or protocol bytes).
  client.write('HTTP/1.1 200 Connection Established\r\n\r\n')

  const firstPayload = remainder.length > 0
    ? remainder
    : await readInitialChunk(client, runtime.spec.maxClientHelloBytes, runtime.spec.handshakeTimeoutMs)
  if (firstPayload === undefined || firstPayload.length === 0) {
    client.destroy()
    return
  }

  let bytesToForward = firstPayload
  if (firstPayload[0] === TLS_CONTENT_TYPE_HANDSHAKE) {
    // Inspect cleartext SNI inside the CONNECT tunnel to block domain-fronting mismatches without decrypting TLS.
    const inspected = await readUntilSni(
      client,
      firstPayload,
      runtime.spec.maxClientHelloBytes,
      runtime.spec.handshakeTimeoutMs,
    )
    if (inspected === undefined) {
      client.destroy()
      return
    }
    bytesToForward = inspected.buffered
    if (inspected.parsed.kind !== 'sni') {
      runtime.recordAudit({
        component: 'forward-proxy',
        environmentId: runtime.environmentId,
        agentId: runtime.readAgentId(),
        action: 'tls-sni',
        target: `${connectDecision.host}:${parsedTarget.port}`,
        method: 'CONNECT',
        decision: 'deny',
        posture: connectDecision.effectivePosture,
        tainted: connectDecision.tainted,
        errorCode: 'EGRESS_DENIED',
        reason: 'TLS ClientHello inside CONNECT tunnel omitted or corrupted SNI.',
      })
      client.destroy()
      return
    }

    const sniHost = normalizeHostname(inspected.parsed.hostname)
    if (sniHost !== connectDecision.host) {
      runtime.recordAudit({
        component: 'forward-proxy',
        environmentId: runtime.environmentId,
        agentId: runtime.readAgentId(),
        action: 'tls-sni',
        target: `${sniHost ?? inspected.parsed.hostname}:${parsedTarget.port}`,
        method: 'CONNECT',
        decision: 'deny',
        posture: connectDecision.effectivePosture,
        tainted: connectDecision.tainted,
        errorCode: 'EGRESS_DENIED',
        reason: `TLS SNI '${sniHost ?? inspected.parsed.hostname}' does not match CONNECT host '${connectDecision.host}'.`,
      })
      client.destroy()
      return
    }
  }

  runtime.recordAudit({
    component: 'forward-proxy',
    environmentId: runtime.environmentId,
    agentId: runtime.readAgentId(),
    action: 'http-connect',
    target: `${connectDecision.host}:${parsedTarget.port}`,
    method: 'CONNECT',
    decision: 'allow',
    posture: connectDecision.effectivePosture,
    tainted: connectDecision.tainted,
    reason: connectDecision.message,
  })

  await relayTcpTunnel(runtime, client, connectDecision.host, parsedTarget.port, bytesToForward, track)
}

async function handlePlainHttpForward(
  runtime: ForwardProxyRuntimeContext,
  client: Socket,
  method: string,
  target: string,
  version: string,
  rawHeaderLines: readonly string[],
  remainder: Buffer,
  track: (socket: Socket) => Socket,
): Promise<void> {
  let url: URL
  try {
    url = new URL(target)
  } catch (error: unknown) {
    writeRawHttpError(client, 400, new EgressError('HTTP proxy request requires an absolute http:// URL.', 'EGRESS_INPUT_INVALID', { cause: error }))
    return
  }
  if (url.protocol !== 'http:') {
    writeRawHttpError(client, 400, new EgressError('Plain HTTP proxy only forwards http:// URLs; use CONNECT for HTTPS.', 'EGRESS_INPUT_INVALID'))
    return
  }

  const port = url.port === '' ? 80 : Number(url.port)
  const decision = runtime.evaluateDomain(url.hostname, { port, protocol: 'http', method })
  runtime.recordAudit({
    component: 'forward-proxy',
    environmentId: runtime.environmentId,
    agentId: runtime.readAgentId(),
    action: 'http-proxy',
    target: `${decision.host || url.hostname}:${port}`,
    method,
    decision: decision.allowed ? 'allow' : 'deny',
    posture: decision.effectivePosture,
    tainted: decision.tainted,
    ...(decision.allowed ? {} : { errorCode: 'EGRESS_DENIED' as const }),
    reason: decision.message,
  })

  if (!decision.allowed) {
    writeRawHttpError(
      client,
      403,
      new EgressError(decision.message, 'EGRESS_DENIED', {
        environmentId: runtime.environmentId,
        domain: decision.host || url.hostname,
        posture: decision.effectivePosture,
        tainted: decision.tainted,
      }),
    )
    return
  }

  const filteredHeaders = rawHeaderLines.filter((line) => {
    const lower = line.toLowerCase()
    return line !== '' && !lower.startsWith('proxy-connection:') && !lower.startsWith('proxy-authorization:')
  })
  const originForm = `${url.pathname}${url.search}` || '/'
  const rewritten = Buffer.from(`${method} ${originForm} ${version}\r\n${filteredHeaders.join('\r\n')}\r\n\r\n`, 'latin1')
  const payload = remainder.length > 0 ? Buffer.concat([rewritten, remainder]) : rewritten

  await relayTcpTunnel(runtime, client, decision.host, port, payload, track)
}

async function relayTcpTunnel(
  runtime: ForwardProxyRuntimeContext,
  client: Socket,
  host: string,
  port: number,
  initialBytes: Buffer,
  track: (socket: Socket) => Socket,
): Promise<void> {
  const dialer = runtime.dialUpstream
  const upstream = track(dialer !== undefined ? dialer(host, port) : netConnect({ host, port }))
  upstream.setTimeout(runtime.spec.upstreamTimeoutMs)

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
      if (initialBytes.length > 0) upstream.write(initialBytes)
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

function writeRawHttpError(socket: Socket, statusCode: number, error: EgressError): void {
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

async function readInitialChunk(socket: Socket, maxBytes: number, timeoutMs: number): Promise<Buffer | undefined> {
  return await new Promise<Buffer | undefined>((resolve) => {
    let settled = false
    const done = (value: Buffer | undefined): void => {
      if (settled) return
      settled = true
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
      if (chunk.length > maxBytes) {
        done(undefined)
        return
      }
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

async function readUntilSni(
  socket: Socket,
  firstChunk: Buffer,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ readonly parsed: ReturnType<typeof parseTlsClientHelloSni>; readonly buffered: Buffer } | undefined> {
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
        const next = await readInitialChunk(socket, maxBytes - buffered.length, timeoutMs)
        if (next === undefined || next.length === 0) return undefined
        buffered = Buffer.concat([buffered, next])
        break
      }
      default:
        return assertNever(parsed)
    }
  }
}

async function readUntilHeaderEnd(
  socket: Socket,
  firstChunk: Buffer,
  maxBytes: number,
  timeoutMs: number,
): Promise<{ readonly headerBytes: Buffer; readonly remainder: Buffer } | undefined> {
  let buffered = firstChunk
  while (true) {
    const idx = buffered.indexOf(HEADER_END)
    if (idx !== -1) {
      return {
        headerBytes: buffered.subarray(0, idx),
        remainder: buffered.subarray(idx + HEADER_END.length),
      }
    }
    if (buffered.length >= maxBytes) return undefined
    const next = await readInitialChunk(socket, maxBytes - buffered.length, timeoutMs)
    if (next === undefined || next.length === 0) return undefined
    buffered = Buffer.concat([buffered, next])
  }
}
