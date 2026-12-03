/**
 * Per-environment Host reverse-proxy credential gateway.
 * Listens on a private Unix domain socket (mounted into the environment) and an optional
 * loopback TCP endpoint (`gateway.cantilune.internal`), routes `/<service>/…` to configured
 * HTTPS upstreams while injecting per-request credentials from `ctx.credentials`, and serves
 * `/_git/credential` for the in-image `git` credential helper.
 * @module @moonweaveai/dsh-experimental-environment-egress/gateway
 */

import { chmod, lstat, mkdir, rm, unlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https'
import type { AddressInfo, Server as TcpServer, Socket } from 'node:net'
import { join } from 'node:path'
import type { CredentialProvider } from '@moonweaveai/dsh-credentials'
import type { EgressPosture, EnvironmentId } from '@moonweaveai/dsh-experimental-environment'
import { assertNever } from '@moonweaveai/dsh-util-values'
import { EgressError, toEgressErrorPayload } from './errors.ts'
import { isValidServiceName, normalizeHostname } from './policy.ts'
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
const GIT_CREDENTIAL_MAX_BODY_BYTES = 16 * 1024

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
  /** Optional Host-only CA certificates trusted when dialing configured HTTPS upstreams. */
  readonly upstreamCaPems?: readonly string[] | undefined
  /** Optional custom upstream TCP dialer for loopback test routing. */
  readonly dialUpstream?: UpstreamDialer | undefined
}

/** Running per-environment credential gateway handle. */
export interface GatewayServerHandle {
  /** Bound Unix socket path and optional TCP URL. */
  readonly endpoint: GatewayEndpointInfo
  /**
   * Close all servers, destroy active sockets, unlink the Unix socket, and remove its directory.
   * @returns resolution once every server and socket has settled.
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
  const safeDirName = encodeURIComponent(runtime.environmentId)
  const envDir = join(runtime.spec.socketRoot, safeDirName)
  const socketPath = join(envDir, 'gateway.sock')

  await mkdir(runtime.spec.socketRoot, { recursive: true, mode: 0o700 })
  await mkdir(envDir, { recursive: true, mode: 0o700 })
  await unlinkIfPresent(socketPath)

  const unixSockets = new Set<Socket>()
  const tcpSockets = new Set<Socket>()
  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    void handleGatewayRequest(runtime, req, res).catch((error: unknown) => {
      if (!res.headersSent) {
        const egressErr = error instanceof EgressError
          ? error
          : new EgressError('Credential gateway request failed.', 'EGRESS_UPSTREAM_ERROR', { cause: error })
        writeJsonError(res, statusForError(egressErr), egressErr)
      } else {
        res.destroy()
      }
    })
  }

  const unixServer = createTrackedServer(handle, unixSockets)
  let tcpServer: Server | undefined
  let tcpUrl: string | undefined

  try {
    await listenServer(unixServer, { path: socketPath })
    await chmod(socketPath, 0o600)

    if (runtime.spec.gatewayTcpHost !== '') {
      tcpServer = createTrackedServer(handle, tcpSockets)
      await listenServer(tcpServer, { host: runtime.spec.gatewayTcpHost, port: runtime.spec.gatewayTcpPort })
      const addr = tcpServer.address() as AddressInfo
      const formattedHost = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address
      tcpUrl = `http://${formattedHost}:${addr.port}`
    }
  } catch (error: unknown) {
    await closeTrackedServer(tcpServer, tcpSockets)
    await closeTrackedServer(unixServer, unixSockets)
    await cleanupSocketDirectory(envDir, socketPath)
    throw error
  }

  let closing: Promise<void> | undefined
  return {
    endpoint: { socketPath, tcpUrl },
    close(): Promise<void> {
      if (closing !== undefined) return closing
      closing = (async () => {
        await Promise.allSettled([
          closeTrackedServer(tcpServer, tcpSockets),
          closeTrackedServer(unixServer, unixSockets),
        ])
        await cleanupSocketDirectory(envDir, socketPath)
      })()
      return closing
    },
  }
}

async function handleGatewayRequest(
  runtime: GatewayRuntimeContext,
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

  await forwardToUpstreamHttps(runtime, service, method, targetUrl, headers, body, res)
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

  const rawBody = await readBoundedBody(req, GIT_CREDENTIAL_MAX_BODY_BYTES)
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

  const hostWithoutPort = parsed.host.split(':')[0] ?? ''
  const host = normalizeHostname(hostWithoutPort)
  const rawPath = 'path' in parsed && typeof parsed.path === 'string' ? parsed.path.replace(/^\/+/, '') : undefined
  if (host === undefined) {
    writeJsonError(res, 400, new EgressError('Git credential request `host` is invalid.', 'EGRESS_INPUT_INVALID'))
    return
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

  const entry = findMatchingGitService(runtime.spec.gitServices, host, rawPath, policy)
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
      if (path === undefined || !path.startsWith(entry.pathPrefix)) continue
    }
    if (best === undefined || (entry.pathPrefix?.length ?? -1) > (best.pathPrefix?.length ?? -1)) {
      best = entry
    }
  }
  return best
}

function parseServiceRoute(rawUrl: string): ParsedServiceRoute | undefined {
  const queryIdx = rawUrl.indexOf('?')
  const pathPart = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx)
  const search = queryIdx === -1 ? '' : rawUrl.slice(queryIdx)
  if (!pathPart.startsWith('/')) return undefined
  if (/%2f|%5c|%00/i.test(pathPart)) return undefined

  const trimmed = pathPart.slice(1)
  const slashIdx = trimmed.indexOf('/')
  const serviceName = slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)
  const subPath = slashIdx === -1 ? '' : trimmed.slice(slashIdx)

  if (!isValidServiceName(serviceName)) return undefined
  if (subPath.split('/').some(seg => seg === '..')) return undefined

  return { serviceName, subPath, search }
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
    if (HOP_BY_HOP_HEADERS.has(key)) continue
    if (service.stripRequestHeaders.has(key)) continue
    if (injectedHeaderName !== undefined && key === injectedHeaderName) continue
    headers[key] = value
  }

  switch (service.inject.kind) {
    case 'header':
      headers[service.inject.name.toLowerCase()] = `${service.inject.prefix ?? ''}${secretValue}`
      break
    case 'query':
      targetUrl.searchParams.set(service.inject.param, secretValue)
      break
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
  service: GatewayServiceSpec,
  method: string,
  targetUrl: URL,
  headers: Record<string, string | string[]>,
  body: Buffer,
  clientRes: ServerResponse,
): Promise<void> {
  if (body.length > 0) {
    headers['content-length'] = String(body.length)
  } else {
    delete headers['content-length']
  }

  const port = targetUrl.port === '' ? 443 : Number(targetUrl.port)
  const dialer = runtime.dialUpstream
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
    ...(runtime.upstreamCaPems === undefined ? {} : { ca: [...runtime.upstreamCaPems] }),
    ...(dialer === undefined ? {} : {
      // Supply a raw TCP socket connected by the test dialer; Node wraps it with real TLS + SNI.
      socket: dialer(targetUrl.hostname, port),
    }),
  }

  await new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resolve()
    }

    const upstreamReq = httpsRequest(requestOptions, (upstreamRes) => {
      const outHeaders: Record<string, string | string[]> = {}
      for (const [rawKey, value] of Object.entries(upstreamRes.headers)) {
        if (value === undefined) continue
        const key = rawKey.toLowerCase()
        if (HOP_BY_HOP_HEADERS.has(key)) continue
        outHeaders[key] = value
      }
      clientRes.writeHead(upstreamRes.statusCode ?? 502, outHeaders)
      upstreamRes.pipe(clientRes)
      upstreamRes.on('end', done)
      upstreamRes.on('error', () => {
        if (!clientRes.writableEnded) clientRes.destroy()
        done()
      })
    })

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('upstream timed out'))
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
      done()
    })

    upstreamReq.on('error', () => {
      // Never forward upstream socket/TLS error text verbatim (it can contain Host paths or URLs).
      if (!clientRes.headersSent) {
        writeJsonError(
          clientRes,
          502,
          new EgressError(`Upstream connection for gateway service '${service.name}' failed.`, 'EGRESS_UPSTREAM_ERROR', {
            environmentId: runtime.environmentId,
            service: service.name,
          }),
        )
      }
      done()
    })

    if (body.length > 0) upstreamReq.write(body)
    upstreamReq.end()
  })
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
        req.destroy()
        reject(new EgressError(`Gateway request body exceeds limit of ${maxBytes} bytes.`, 'EGRESS_INPUT_INVALID'))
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

function writeJsonError(res: ServerResponse, statusCode: number, error: EgressError): void {
  const payload = JSON.stringify(toEgressErrorPayload(error))
  res.writeHead(statusCode, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(payload)),
  })
  res.end(payload)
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
