/**
 * Per-environment Host reverse-proxy credential gateway.
 * Listens on a private Unix domain socket (mounted into the environment) and an optional
 * loopback TCP endpoint (`gateway.cantilune.internal`), routes `/<service>/…` to configured
 * HTTPS upstreams while injecting per-request credentials from `ctx.credentials`, and serves
 * `/_git/credential` for the in-image `git` credential helper.
 * @module @moonweaveai/dsh-experimental-environment-egress/gateway
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { chmod, lstat, mkdir, rm, unlink } from 'node:fs/promises'
import { createServer, type ClientRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https'
import type { AddressInfo, Server as TcpServer, Socket } from 'node:net'
import { dirname, join } from 'node:path'
import type { CredentialProvider } from '@moonweaveai/dsh-credentials'
import type { EgressPosture, EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { EgressError, toEgressErrorPayload } from './errors.ts'
import { isValidServiceName, normalizeHostname, normalizeRepositoryPath } from './policy.ts'
import type {
  EgressAuditEvent,
  EgressPolicyRecord,
  EgressSpec,
  GatewayEndpointInfo,
  GatewayServiceSpec,
  GitCredentialServiceSpec,
  UpstreamDialer,
} from './types.ts'

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
])

const READ_ONLY_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const GATEWAY_TOKEN_HEADER = 'x-cantilune-gateway-token'
const GATEWAY_SOCKET_FILE = 'g.sock'
const SOCKET_DIRECTORY_KEY_BYTES = 16

/** Longest Unix socket path that fits `sun_path` on macOS (104 bytes) and Linux (108 bytes), leaving room for the terminator. */
export const MAX_UNIX_SOCKET_PATH_BYTES = 103

/**
 * Host path of one environment's gateway Unix socket. The directory name is a fixed-length digest of the
 * environment id so the path length does not depend on the id length.
 * @param socketRoot - Host directory holding per-environment socket directories.
 * @param environmentId - environment identifier.
 * @returns absolute socket path.
 */
export function gatewaySocketPath(socketRoot: string, environmentId: string): string {
  const key = createHash('sha256').update(environmentId).digest('hex').slice(0, SOCKET_DIRECTORY_KEY_BYTES)
  return join(socketRoot, key, GATEWAY_SOCKET_FILE)
}

/** Request body above the configured limit; answered with HTTP 413. */
class RequestBodyTooLargeError extends EgressError {}

/** Runtime state reader consulted by a gateway instance on every request. */
export interface GatewayRuntimeContext {
  /** Owning environment identifier bound to this gateway instance. */
  readonly environmentId: EnvironmentId
  /** Validated deployment settings. */
  readonly spec: EgressSpec
  /** Host credential seam resolved per request (never cached). */
  readonly credentials: CredentialProvider
  /** Read the environment's current policy record (reflects live widenings). */
  readonly readPolicy: () => EgressPolicyRecord
  /** Read whether the environment is currently in a tainted turn. */
  readonly isTainted: () => boolean
  /** Record one audit event (never includes secret values or Host paths). */
  readonly recordAudit: (event: Omit<EgressAuditEvent, 'seq' | 'timestamp'>) => void
  /** Per-attachment token the TCP listener requires in `x-cantilune-gateway-token`; the Unix socket relies on file permissions. */
  readonly tcpToken: string
  /** Optional custom upstream TCP dialer for loopback test routing. */
  readonly dialUpstream?: UpstreamDialer | undefined
}

/** Running per-environment credential gateway handle. */
export interface GatewayServerHandle {
  /** Bound Unix socket path and optional TCP URL. */
  readonly endpoint: GatewayEndpointInfo
  /**
   * Close all servers, destroy active sockets and upstream requests, unlink the Unix socket, and remove its directory.
   * @returns resolution once every server, socket, upstream request, and in-flight handler has settled.
   */
  close(): Promise<void>
}

interface ParsedServiceRoute {
  readonly serviceName: string
  readonly subPath: string
  readonly search: string
}

/**
 * Start a per-environment credential gateway on a private Unix socket and optional TCP listener.
 * @param runtime - per-environment policy, credentials, audit sink, and TLS options.
 * @returns bound endpoint addresses and quiescent close handle.
 */
export async function startGatewayServer(runtime: GatewayRuntimeContext): Promise<GatewayServerHandle> {
  const socketPath = gatewaySocketPath(runtime.spec.socketRoot, runtime.environmentId)
  const envDir = dirname(socketPath)

  await mkdir(runtime.spec.socketRoot, { recursive: true, mode: 0o700 })
  await mkdir(envDir, { recursive: true, mode: 0o700 })
  await unlinkIfPresent(socketPath)

  const unixSockets = new Set<Socket>()
  const tcpSockets = new Set<Socket>()
  const upstreamRequests = new Set<ClientRequest>()
  const inFlight = new Set<Promise<void>>()
  const shutdown = new AbortController()
  const state: GatewayConnectionState = { upstreamRequests, shutdown: shutdown.signal }

  const makeHandler = (requireToken: boolean) => (req: IncomingMessage, res: ServerResponse): void => {
    const task: Promise<void> = handleGatewayRequest(runtime, state, requireToken, req, res)
      .catch((error: unknown) => {
        if (res.headersSent) {
          res.destroy()
          return
        }
        const egressErr = error instanceof EgressError
          ? error
          : new EgressError('Credential gateway request failed.', 'EGRESS_UPSTREAM_ERROR', { cause: error })
        const tooLarge = error instanceof RequestBodyTooLargeError
        writeJsonError(res, tooLarge ? 413 : statusForError(egressErr), egressErr, tooLarge)
      })
      .finally(() => { inFlight.delete(task) })
    inFlight.add(task)
  }

  const unixServer = createTrackedServer(makeHandler(false), unixSockets)
  let tcpServer: Server | undefined
  let tcpUrl: string | undefined

  const closeAll = async (): Promise<void> => {
    shutdown.abort(new Error('Credential gateway closed.'))
    for (const upstreamReq of [...upstreamRequests]) upstreamReq.destroy()
    await Promise.allSettled([
      closeTrackedServer(tcpServer, tcpSockets),
      closeTrackedServer(unixServer, unixSockets),
    ])
    await Promise.allSettled([...inFlight])
    await cleanupSocketDirectory(envDir, socketPath)
  }

  try {
    await listenServer(unixServer, { path: socketPath })
    await chmod(socketPath, 0o600)

    if (runtime.spec.gatewayTcpHost !== '') {
      tcpServer = createTrackedServer(makeHandler(true), tcpSockets)
      await listenServer(tcpServer, { host: runtime.spec.gatewayTcpHost, port: runtime.spec.gatewayTcpPort })
      const addr = tcpServer.address() as AddressInfo
      const formattedHost = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address
      tcpUrl = `http://${formattedHost}:${addr.port}`
    }
  } catch (error: unknown) {
    await closeAll()
    throw error
  }

  let closing: Promise<void> | undefined
  return {
    endpoint: { socketPath, tcpUrl },
    close(): Promise<void> {
      closing ??= closeAll()
      return closing
    },
  }
}

/** Per-listener-pair state shared by every gateway request handler. */
interface GatewayConnectionState {
  /** Outbound upstream requests destroyed when the gateway closes. */
  readonly upstreamRequests: Set<ClientRequest>
  /** Aborts when the gateway closes. */
  readonly shutdown: AbortSignal
}

async function handleGatewayRequest(
  runtime: GatewayRuntimeContext,
  state: GatewayConnectionState,
  requireToken: boolean,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const rawUrl = req.url ?? '/'
  const method = (req.method ?? 'GET').toUpperCase()
  const policy = runtime.readPolicy()
  const tainted = runtime.isTainted()
  const effectivePosture: EgressPosture = policy.posture === 'disabled'
    ? 'disabled'
    : (tainted ? 'strict' : policy.posture)

  if (requireToken && !tokenMatches(req.headers[GATEWAY_TOKEN_HEADER], runtime.tcpToken)) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: 'tcp-listener',
      method,
      posture: effectivePosture,
      tainted,
      code: 'CREDENTIAL_NOT_GRANTED',
      message: 'The TCP gateway listener requires this environment\'s gateway token.',
    })
    return
  }

  if (rawUrl === '/_git/credential' || rawUrl.startsWith('/_git/credential?')) {
    await handleGitCredentialRequest(runtime, req, res, method, policy, effectivePosture, tainted)
    return
  }

  const route = parseServiceRoute(rawUrl)
  if (route === undefined) {
    denyGateway(runtime, res, {
      statusCode: 400,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: 'invalid-path',
      method,
      posture: effectivePosture,
      tainted,
      code: 'EGRESS_INPUT_INVALID',
      message: 'Malformed gateway request path.',
    })
    return
  }

  if (effectivePosture === 'disabled') {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: route.serviceName,
      service: route.serviceName,
      method,
      posture: effectivePosture,
      tainted,
      code: 'EGRESS_DENIED',
      message: `Egress is disabled for this environment; gateway service '${route.serviceName}' cannot be reached.`,
    })
    return
  }

  const service = runtime.spec.services.get(route.serviceName)
  if (service === undefined) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: route.serviceName,
      service: route.serviceName,
      method,
      posture: effectivePosture,
      tainted,
      code: 'CREDENTIAL_NOT_GRANTED',
      message: `Gateway service '${route.serviceName}' is unknown or not granted to this agent.`,
    })
    return
  }

  const isGranted = service.allowedAgents.has(policy.agentId) || policy.grantedServices.includes(service.name)
  if (!isGranted) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: service.name,
      service: service.name,
      method,
      posture: effectivePosture,
      tainted,
      code: 'CREDENTIAL_NOT_GRANTED',
      message: `Gateway service '${service.name}' is not granted to agent '${policy.agentId}'.`,
    })
    return
  }

  if (service.allowedMethods !== undefined && !service.allowedMethods.has(method)) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: service.name,
      service: service.name,
      method,
      posture: effectivePosture,
      tainted,
      code: 'EGRESS_DENIED',
      message: `HTTP method ${method} is not permitted for gateway service '${service.name}'.`,
    })
    return
  }

  if (tainted && !READ_ONLY_HTTP_METHODS.has(method) && !service.allowWriteWhenTainted) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: service.name,
      service: service.name,
      method,
      posture: effectivePosture,
      tainted,
      code: 'EGRESS_DENIED',
      message: `Credentialed write (${method}) to gateway service '${service.name}' is refused during a tainted turn.`,
    })
    return
  }

  // Per-request resolution from ctx.credentials — never cached across requests.
  const resolved = await runtime.credentials.resolve(service.credentialRef)
  if (resolved === undefined || resolved.value.length === 0) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: service.name,
      service: service.name,
      method,
      posture: effectivePosture,
      tainted,
      code: 'CREDENTIAL_NOT_GRANTED',
      message: `Credential for gateway service '${service.name}' is not configured or not granted.`,
    })
    return
  }

  if (state.shutdown.aborted) throw new EgressError('Credential gateway closed.', 'EGRESS_CLOSED')

  const body = await readBoundedBody(req, runtime.spec.maxGatewayBodyBytes)
  const { targetUrl, headers } = buildUpstreamRequest(service, route, req.headers, resolved.value)

  runtime.recordAudit({
    component: 'gateway',
    environmentId: runtime.environmentId,
    agentId: policy.agentId,
    action: 'http-forward',
    target: service.name,
    method,
    decision: 'allow',
    posture: effectivePosture,
    tainted,
    reason: `Forwarded ${method} request to configured upstream for service '${service.name}'.`,
  })

  await forwardToUpstreamHttps(runtime, state, service, method, targetUrl, headers, body, resolved.value, res)
}

async function handleGitCredentialRequest(
  runtime: GatewayRuntimeContext,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  policy: EgressPolicyRecord,
  effectivePosture: EgressPosture,
  tainted: boolean,
): Promise<void> {
  if (method !== 'POST') {
    const err = new EgressError('Git credential endpoint accepts POST requests only.', 'EGRESS_INPUT_INVALID')
    writeJsonError(res, 405, err)
    return
  }

  const rawBody = await readBoundedBody(req, runtime.spec.gitCredentialMaxBodyBytes)
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody.toString('utf8'))
  } catch (error: unknown) {
    writeJsonError(res, 400, new EgressError('Git credential request body must be valid JSON.', 'EGRESS_INPUT_INVALID', { cause: error }))
    return
  }

  if (
    typeof parsed !== 'object'
    || parsed === null
    || !('host' in parsed)
    || typeof parsed.host !== 'string'
  ) {
    writeJsonError(res, 400, new EgressError('Git credential request requires a string `host`.', 'EGRESS_INPUT_INVALID'))
    return
  }

  if (!('protocol' in parsed) || parsed.protocol !== 'https') {
    writeJsonError(res, 400, new EgressError('Git credentials are issued for `protocol` "https" only.', 'EGRESS_INPUT_INVALID'))
    return
  }

  const [hostWithoutPort = '', port, ...extraAuthority] = parsed.host.split(':')
  const host = normalizeHostname(hostWithoutPort)
  if (host === undefined || extraAuthority.length > 0 || (port !== undefined && port !== '443')) {
    writeJsonError(res, 400, new EgressError('Git credential request `host` is invalid.', 'EGRESS_INPUT_INVALID'))
    return
  }
  let repositoryPath: string | undefined
  if ('path' in parsed && typeof parsed.path === 'string' && parsed.path !== '') {
    repositoryPath = normalizeRepositoryPath(parsed.path)
    if (repositoryPath === undefined) {
      writeJsonError(res, 400, new EgressError('Git credential request `path` is invalid.', 'EGRESS_INPUT_INVALID'))
      return
    }
  }

  if (effectivePosture === 'disabled') {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'git-credential',
      action: 'git-credential',
      agentId: policy.agentId,
      target: host,
      domain: host,
      posture: effectivePosture,
      tainted,
      code: 'EGRESS_DENIED',
      message: `Egress is disabled for this environment; git credential for '${host}' refused.`,
    })
    return
  }

  const entry = findMatchingGitService(runtime.spec.gitServices, host, repositoryPath, policy)
  if (entry === undefined) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'git-credential',
      action: 'git-credential',
      agentId: policy.agentId,
      target: host,
      domain: host,
      posture: effectivePosture,
      tainted,
      code: 'CREDENTIAL_NOT_GRANTED',
      message: `Git credential for host '${host}' is not granted to agent '${policy.agentId}'.`,
    })
    return
  }

  if (tainted && !entry.allowWhenTainted) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'git-credential',
      action: 'git-credential',
      agentId: policy.agentId,
      target: host,
      domain: host,
      service: entry.name,
      posture: effectivePosture,
      tainted,
      code: 'EGRESS_DENIED',
      message: `Git credential for host '${host}' is refused during a tainted turn.`,
    })
    return
  }

  const resolved = await runtime.credentials.resolve(entry.credentialRef)
  if (resolved === undefined || resolved.value.length === 0) {
    denyGateway(runtime, res, {
      statusCode: 403,
      component: 'git-credential',
      action: 'git-credential',
      agentId: policy.agentId,
      target: host,
      domain: host,
      service: entry.name,
      posture: effectivePosture,
      tainted,
      code: 'CREDENTIAL_NOT_GRANTED',
      message: `Git credential for host '${host}' is not configured or not granted.`,
    })
    return
  }

  runtime.recordAudit({
    component: 'git-credential',
    environmentId: runtime.environmentId,
    agentId: policy.agentId,
    action: 'git-credential',
    target: host,
    decision: 'allow',
    posture: effectivePosture,
    tainted,
    reason: `Issued per-request git credential for host '${host}' (service '${entry.name}').`,
  })

  const payload = JSON.stringify({ username: entry.username, password: resolved.value })
  res.writeHead(200, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(payload)),
  })
  res.end(payload)
}

function findMatchingGitService(
  entries: readonly GitCredentialServiceSpec[],
  host: string,
  path: string | undefined,
  policy: EgressPolicyRecord,
): GitCredentialServiceSpec | undefined {
  let best: GitCredentialServiceSpec | undefined
  for (const entry of entries) {
    if (entry.host !== host) continue
    const granted = entry.allowedAgents.has(policy.agentId) || policy.grantedServices.includes(entry.name)
    if (!granted) continue
    if (entry.pathPrefix !== undefined) {
      if (path === undefined || !isWithinRepositoryPrefix(path, entry.pathPrefix)) continue
    }
    if (best === undefined || (entry.pathPrefix?.length ?? -1) > (best.pathPrefix?.length ?? -1)) {
      best = entry
    }
  }
  return best
}

/** Whether `path` is the prefix itself, a child of it, or the same repository with a `.git` suffix. */
function isWithinRepositoryPrefix(path: string, prefix: string): boolean {
  return path === prefix
    || path.startsWith(`${prefix}/`)
    || path === `${prefix}.git`
    || path.startsWith(`${prefix}.git/`)
}

function parseServiceRoute(rawUrl: string): ParsedServiceRoute | undefined {
  const queryIdx = rawUrl.indexOf('?')
  const pathPart = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx)
  const search = queryIdx === -1 ? '' : rawUrl.slice(queryIdx)
  if (!pathPart.startsWith('/') || pathPart.includes('\\')) return undefined

  const trimmed = pathPart.slice(1)
  const slashIdx = trimmed.indexOf('/')
  const serviceName = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)
  const subPath = slashIdx === -1 ? '' : trimmed.slice(slashIdx)

  if (!isValidServiceName(serviceName)) return undefined
  if (subPath.split('/').some(segment => !isSafeRouteSegment(segment))) return undefined

  return { serviceName, subPath, search }
}

/** Whether one raw path segment, after percent-decoding, stays a plain name below the service upstream path. */
function isSafeRouteSegment(segment: string): boolean {
  let decoded: string
  try {
    decoded = decodeURIComponent(segment)
  } catch (error: unknown) {
    // A malformed percent sequence is an invalid segment, not a server fault.
    void error
    return false
  }
  return decoded !== '.' && decoded !== '..' && !/[/\\\0]/.test(decoded)
}

function buildUpstreamRequest(
  service: GatewayServiceSpec,
  route: ParsedServiceRoute,
  incomingHeaders: IncomingMessage['headers'],
  secretValue: string,
): { readonly targetUrl: URL; readonly headers: Record<string, string | string[]> } {
  const basePath = service.upstream.pathname.endsWith('/')
    ? service.upstream.pathname.slice(0, -1)
    : service.upstream.pathname
  const combinedPath = `${basePath}${route.subPath}` || '/'
  const targetUrl = new URL(service.upstream.origin)
  targetUrl.pathname = combinedPath
  targetUrl.search = route.search

  const headers: Record<string, string | string[]> = {}
  const injectedHeaderName = service.inject.kind === 'header'
    ? service.inject.name.toLowerCase()
    : (service.inject.kind === 'basic' ? 'authorization' : undefined)

  for (const [rawKey, value] of Object.entries(incomingHeaders)) {
    if (value === undefined) continue
    const key = rawKey.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(key) || key === 'authorization' || key === GATEWAY_TOKEN_HEADER) continue
    if (service.stripRequestHeaders.has(key)) continue
    if (injectedHeaderName !== undefined && key === injectedHeaderName) continue
    headers[key] = value
  }

  switch (service.inject.kind) {
    case 'header':
      headers[service.inject.name.toLowerCase()] = `${service.inject.prefix ?? ''}${secretValue}`
      break
    case 'query': {
      const param = service.inject.param.toLowerCase()
      for (const key of [...targetUrl.searchParams.keys()]) {
        if (key.toLowerCase() === param) targetUrl.searchParams.delete(key)
      }
      targetUrl.searchParams.set(service.inject.param, secretValue)
      break
    }
    case 'basic': {
      const encoded = Buffer.from(`${service.inject.username}:${secretValue}`, 'utf8').toString('base64')
      headers.authorization = `Basic ${encoded}`
      break
    }
    default:
      assertNever(service.inject)
  }

  return { targetUrl, headers }
}

async function forwardToUpstreamHttps(
  runtime: GatewayRuntimeContext,
  state: GatewayConnectionState,
  service: GatewayServiceSpec,
  method: string,
  targetUrl: URL,
  headers: Record<string, string | string[]>,
  body: Buffer,
  secretValue: string,
  clientRes: ServerResponse,
): Promise<void> {
  if (body.length > 0) {
    headers['content-length'] = String(body.length)
  } else {
    delete headers['content-length']
  }

  const port = targetUrl.port === '' ? 443 : Number(targetUrl.port)
  const dialer = runtime.dialUpstream
  const upstreamCaPems = runtime.spec.upstreamCaPems
  const requestOptions: HttpsRequestOptions = {
    agent: false,
    protocol: 'https:',
    hostname: targetUrl.hostname,
    port,
    path: `${targetUrl.pathname}${targetUrl.search}`,
    method,
    headers,
    servername: targetUrl.hostname,
    rejectUnauthorized: true,
    timeout: runtime.spec.upstreamTimeoutMs,
    ...(upstreamCaPems.length === 0 ? {} : { ca: [...upstreamCaPems] }),
    ...(dialer === undefined ? {} : {
      // Supply a raw TCP socket connected by the test dialer; Node wraps it with real TLS + SNI.
      socket: dialer(targetUrl.hostname, port),
    }),
  }
  const redactions = secretRepresentations(secretValue)

  await new Promise<void>((resolve) => {
    let settled = false
    const upstreamReq = httpsRequest(requestOptions, (upstreamRes) => {
      const outHeaders: Record<string, string | string[]> = {}
      for (const [rawKey, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined) continue
        const key = rawKey.toLowerCase()
        if (HOP_BY_HOP_HEADERS.has(key)) continue
        outHeaders[key] = Array.isArray(value)
          ? value.map(item => redactSecret(item, redactions))
          : redactSecret(value, redactions)
      }
      clientRes.writeHead(upstreamRes.statusCode ?? 502, outHeaders)
      upstreamRes.pipe(clientRes)
      upstreamRes.on('error', () => {
        if (!clientRes.writableEnded) clientRes.destroy()
      })
    })
    state.upstreamRequests.add(upstreamReq)

    const done = (): void => {
      if (settled) return
      settled = true
      state.upstreamRequests.delete(upstreamReq)
      resolve()
    }
    upstreamReq.once('close', done)
    clientRes.once('close', () => { upstreamReq.destroy() })

    upstreamReq.on('timeout', () => {
      if (!clientRes.headersSent) {
        writeJsonError(
          clientRes,
          504,
          new EgressError(`Upstream for gateway service '${service.name}' timed out.`, 'EGRESS_UPSTREAM_ERROR', {
            environmentId: runtime.environmentId,
            service: service.name,
          }),
        )
      }
      upstreamReq.destroy(new Error('upstream timed out'))
    })

    upstreamReq.on('error', () => {
      // Never forward upstream socket/TLS error text verbatim (it can contain Host paths or URLs).
      if (clientRes.headersSent) {
        clientRes.destroy()
        return
      }
      writeJsonError(
        clientRes,
        502,
        new EgressError(`Upstream connection for gateway service '${service.name}' failed.`, 'EGRESS_UPSTREAM_ERROR', {
          environmentId: runtime.environmentId,
          service: service.name,
        }),
      )
    })

    if (body.length > 0) upstreamReq.write(body)
    upstreamReq.end()
  })
}

/** Raw, URL-encoded, and Base64 spellings of a credential that an upstream could echo back in a response header. */
function secretRepresentations(secretValue: string): readonly string[] {
  return [...new Set([
    secretValue,
    encodeURIComponent(secretValue),
    Buffer.from(secretValue, 'utf8').toString('base64'),
  ])]
}

function redactSecret(value: string, representations: readonly string[]): string {
  let redacted = value
  for (const representation of representations) redacted = redacted.split(representation).join('[redacted]')
  return redacted
}

async function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false

    req.on('data', (chunk: Buffer) => {
      if (done) return
      total += chunk.length
      if (total > maxBytes) {
        done = true
        // Keep reading and discarding so the 413 reply is delivered before the connection closes.
        chunks.length = 0
        reject(new RequestBodyTooLargeError(`Gateway request body exceeds limit of ${maxBytes} bytes.`, 'EGRESS_INPUT_INVALID'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks))
    })
    req.on('error', (error: Error) => {
      if (done) return
      done = true
      reject(new EgressError('Failed to read gateway request body.', 'EGRESS_UPSTREAM_ERROR', { cause: error }))
    })
  })
}

interface GatewayDenialOptions {
  readonly statusCode: number
  readonly component: 'gateway' | 'git-credential'
  readonly action: 'http-forward' | 'git-credential'
  readonly agentId: string
  readonly target: string
  readonly service?: string | undefined
  readonly domain?: string | undefined
  readonly method?: string | undefined
  readonly posture: EgressPosture
  readonly tainted: boolean
  readonly code: EgressError['code']
  readonly message: string
}

function denyGateway(runtime: GatewayRuntimeContext, res: ServerResponse, options: GatewayDenialOptions): void {
  const err = new EgressError(options.message, options.code, {
    environmentId: runtime.environmentId,
    service: options.service,
    domain: options.domain,
    posture: options.posture,
    tainted: options.tainted,
  })
  runtime.recordAudit({
    component: options.component,
    environmentId: runtime.environmentId,
    agentId: options.agentId,
    action: options.action,
    target: options.target,
    ...(options.method === undefined ? {} : { method: options.method }),
    decision: 'deny',
    posture: options.posture,
    tainted: options.tainted,
    errorCode: err.code,
    reason: err.message,
  })
  writeJsonError(res, options.statusCode, err)
}

function writeJsonError(res: ServerResponse, statusCode: number, error: EgressError, closeConnection = false): void {
  const payload = JSON.stringify(toEgressErrorPayload(error))
  res.writeHead(statusCode, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(payload)),
    ...(closeConnection ? { connection: 'close' } : {}),
  })
  res.end(payload)
}

function tokenMatches(presented: string | string[] | undefined, expected: string): boolean {
  if (typeof presented !== 'string') return false
  const left = createHash('sha256').update(presented).digest()
  const right = createHash('sha256').update(expected).digest()
  return timingSafeEqual(left, right)
}

function statusForError(error: EgressError): number {
  switch (error.code) {
    case 'EGRESS_DENIED':
    case 'CREDENTIAL_NOT_GRANTED':
      return 403
    case 'EGRESS_INPUT_INVALID':
      return 400
    case 'EGRESS_POLICY_NOT_FOUND':
      return 404
    case 'EGRESS_CONFLICT':
      return 409
    case 'EGRESS_CLOSED':
      return 503
    case 'EGRESS_UPSTREAM_ERROR':
      return 502
    default:
      return assertNever(error.code)
  }
}

function createTrackedServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  sockets: Set<Socket>,
): Server {
  const server = createServer(handler)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => { sockets.delete(socket) })
  })
  return server
}

/**
 * Bind a Node HTTP or TCP server to a Unix socket path or TCP host and port.
 * @param server - server instance to bind.
 * @param target - Unix socket path or TCP host/port target.
 * @returns resolution once the server emits `listening`.
 */
export async function listenServer(
  server: TcpServer,
  target: { readonly path: string } | { readonly host: string; readonly port: number },
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    if ('path' in target) server.listen(target.path)
    else server.listen(target.port, target.host)
  })
}

async function closeTrackedServer(server: Server | undefined, sockets: Set<Socket>): Promise<void> {
  if (server === undefined) return
  await new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
    for (const socket of [...sockets]) socket.destroy()
  })
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    const stats = await lstat(path)
    if (stats.isSymbolicLink() || stats.isSocket() || stats.isFile()) {
      await unlink(path)
    }
  } catch (error: unknown) {
    // Missing path before bind or after cleanup is expected; rethrow permission or I/O failures.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return
    throw error
  }
}

async function cleanupSocketDirectory(envDir: string, socketPath: string): Promise<void> {
  await unlinkIfPresent(socketPath).catch(() => undefined)
  try {
    const stats = await lstat(envDir)
    if (stats.isSymbolicLink()) await unlink(envDir)
    else if (stats.isDirectory()) await rm(envDir, { recursive: true, force: true })
  } catch (error: unknown) {
    // Directory already absent during teardown.
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return
  }
}
