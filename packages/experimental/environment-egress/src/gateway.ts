/**
 * Per-environment Host reverse-proxy credential gateway.
 * Listens only on a private Unix domain socket in the environment's socket directory, which the provider mounts
 * into the environment, and routes `/<service>/…` to configured HTTPS upstreams while injecting per-request
 * credentials from `ctx.credentials`. Configured git remotes are served on the same `/<name>/…` routes, restricted to
 * smart-HTTP requests and streamed in both directions.
 * @module @moonweaveai/orsus-experimental-environment-egress/gateway
 */

import { createServer, type ClientRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https'
import type { Server as NetServer, Socket } from 'node:net'
import { Transform, type Readable } from 'node:stream'
import type { CredentialProvider } from '@moonweaveai/orsus-credentials'
import type { EgressPosture, EnvironmentId } from '@moonweaveai/orsus-experimental-environment'
import { assertNever } from '@moonweaveai/orsus-util-values'
import type { HostRoute } from './host-route.ts'
import { EgressError, toEgressErrorPayload } from './errors.ts'
import { endToEndHeaders } from './headers.ts'
import { isValidServiceName, normalizeRepositoryPath } from './policy.ts'
import { drainRequestBody } from './request-drain.ts'
import { chmodUnixSocket, prepareSocketDirectory, removeUnixSocket } from './sockets.ts'
import type {
  EgressAuditEvent,
  EgressPolicyRecord,
  EgressSpec,
  GatewayEndpointInfo,
  GatewayServiceSpec,
  GitCredentialServiceSpec,
  UpstreamDialer,
} from './types.ts'

const READ_ONLY_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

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
  /** Host socket directory of the environment and the gateway socket path in it. */
  readonly sockets: { readonly directory: string; readonly gateway: string }
  /**
   * Refusal reason when the environment's owner may not use the named credential now, or undefined when it may.
   * Consulted on every request and on every streamed chunk; the reason is shown to the environment and audited.
   */
  readonly authorizeCredential: (credential: string) => string | undefined
  /** Host-only route for ordinary upstream connections. */
  readonly route?: HostRoute
  /** Optional custom upstream TCP dialer for loopback test routing. */
  readonly dialUpstream?: UpstreamDialer | undefined
}

/** Running per-environment credential gateway handle. */
export interface GatewayServerHandle {
  /** Bound Unix socket path. */
  readonly endpoint: GatewayEndpointInfo
  /**
   * Re-check every request being served against the current policy, taint, and resident authorization, destroying
   * and auditing each one that is no longer allowed. Call after any policy narrowing or taint change.
   */
  revalidate(): void
  /**
   * Close the server, destroy active sockets and upstream requests, and unlink the Unix socket; the directory stays.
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
 * Start a per-environment credential gateway on a Unix socket in the environment's socket directory.
 * @param runtime - per-environment policy, credentials, audit sink, and TLS options.
 * @returns bound endpoint addresses and quiescent close handle.
 */
export async function startGatewayServer(runtime: GatewayRuntimeContext): Promise<GatewayServerHandle> {
  const socketPath = runtime.sockets.gateway
  await prepareSocketDirectory(runtime.spec.socketRoot, runtime.sockets.directory)
  await removeUnixSocket(socketPath)

  const unixSockets = new Set<Socket>()
  const upstreamRequests = new Set<ClientRequest>()
  const inFlight = new Set<Promise<void>>()
  const shutdown = new AbortController()
  const live = new Set<GatewayExchange>()
  const state: GatewayConnectionState = { upstreamRequests, live, shutdown: shutdown.signal }

  const makeHandler = () => (req: IncomingMessage, res: ServerResponse): void => {
    const task: Promise<void> = handleGatewayRequest(runtime, state, req, res)
      .catch((error: unknown) => {
        // A revoked exchange already destroyed its connection; nobody is waiting for a reply.
        if (res.destroyed) return
        /* v8 ignore next 4 -- defensive: no handler step throws after the response head is written. */
        if (res.headersSent) {
          res.destroy()
          return
        }
        const egressErr = error instanceof EgressError
          ? error
          : new EgressError('Credential gateway request failed.', 'EGRESS_UPSTREAM_ERROR', { cause: error })
        const tooLarge = error instanceof RequestBodyTooLargeError
        writeJsonError(res, tooLarge ? 413 : 502, egressErr, tooLarge)
      })
      .finally(() => { inFlight.delete(task) })
    inFlight.add(task)
  }

  const unixServer = createTrackedServer(makeHandler(), unixSockets)

  const closeAll = async (): Promise<void> => {
    shutdown.abort(new Error('Credential gateway closed.'))
    for (const upstreamReq of [...upstreamRequests]) upstreamReq.destroy()
    await closeTrackedServer(unixServer, unixSockets)
    await Promise.allSettled([...inFlight])
    await removeUnixSocket(socketPath)
  }

  try {
    await listenServer(unixServer, socketPath)
    await chmodUnixSocket(socketPath)
  } catch (error: unknown) {
    await closeAll()
    throw error
  }

  let closing: Promise<void> | undefined
  return {
    endpoint: { socketPath },
    revalidate(): void {
      for (const exchange of [...live]) exchange.revokeIfRefused()
    },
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
  /** Gateway requests currently being served; re-checked when policy, taint, or resident authorization changes. */
  readonly live: Set<GatewayExchange>
  /** Aborts when the gateway closes. */
  readonly shutdown: AbortSignal
}

/** Gateway route one request addresses: a credentialed HTTPS service or a credentialed git remote. */
type GatewayTarget =
  | { readonly kind: 'service'; readonly service: GatewayServiceSpec }
  | { readonly kind: 'git'; readonly entry: GitCredentialServiceSpec }

/** A denial of one gateway request: HTTP status, machine-readable code, and model-safe message. */
interface GatewayRefusal {
  readonly statusCode: number
  readonly code: EgressError['code']
  readonly message: string
}

function targetName(target: GatewayTarget): string {
  return target.kind === 'service' ? target.service.name : target.entry.name
}

function targetKind(target: GatewayTarget): GatewayAuditKind {
  return target.kind === 'service'
    ? { component: 'gateway', action: 'http-forward' }
    : { component: 'git-credential', action: 'git-credential' }
}

function disabledRefusal(serviceName: string): GatewayRefusal {
  return {
    statusCode: 403,
    code: 'EGRESS_DENIED',
    message: `Egress is disabled for this environment; gateway service '${serviceName}' cannot be reached.`,
  }
}

function grantRefusal(policy: EgressPolicyRecord, target: GatewayTarget): GatewayRefusal | undefined {
  if (target.kind === 'service') {
    const { service } = target
    const granted = service.allowedAgents.has(policy.agentId) || policy.grantedServices.includes(service.name)
    return granted ? undefined : {
      statusCode: 403,
      code: 'CREDENTIAL_NOT_GRANTED',
      message: `Gateway service '${service.name}' is not granted to agent '${policy.agentId}'.`,
    }
  }
  const { entry } = target
  const granted = entry.allowedAgents.has(policy.agentId) || policy.grantedServices.includes(entry.name)
  return granted ? undefined : {
    statusCode: 403,
    code: 'CREDENTIAL_NOT_GRANTED',
    message: `Git remote '${entry.name}' is not granted to agent '${policy.agentId}'.`,
  }
}

function taintRefusal(tainted: boolean, target: GatewayTarget, method: string): GatewayRefusal | undefined {
  if (!tainted) return undefined
  if (target.kind === 'service') {
    const { service } = target
    if (READ_ONLY_HTTP_METHODS.has(method) || service.allowWriteWhenTainted) return undefined
    return {
      statusCode: 403,
      code: 'EGRESS_DENIED',
      message: `Credentialed write (${method}) to gateway service '${service.name}' is refused during a tainted turn.`,
    }
  }
  const { entry } = target
  return entry.allowWhenTainted ? undefined : {
    statusCode: 403,
    code: 'EGRESS_DENIED',
    message: `Git remote '${entry.name}' is refused during a tainted turn.`,
  }
}

/** Refusal from the Host's resident, workforce, and credential-grant state for the environment's owner. */
function credentialRefusal(runtime: GatewayRuntimeContext, target: GatewayTarget): GatewayRefusal | undefined {
  const credential = target.kind === 'service' ? target.service.credentialRef : target.entry.credentialRef
  const reason = runtime.authorizeCredential(String(credential))
  return reason === undefined ? undefined : { statusCode: 403, code: 'CREDENTIAL_NOT_GRANTED', message: reason }
}

/**
 * Every refusal that can change while a request is in flight, in the order a request meets them: disabled
 * posture, grant, taint, and resident credential authorization.
 */
function currentRefusal(runtime: GatewayRuntimeContext, target: GatewayTarget, method: string): GatewayRefusal | undefined {
  const policy = runtime.readPolicy()
  if (policy.posture === 'disabled') return disabledRefusal(targetName(target))
  return grantRefusal(policy, target)
    ?? taintRefusal(runtime.isTainted(), target, method)
    ?? credentialRefusal(runtime, target)
}

/** One gateway request being served, which a state change that no longer allows it destroys. */
interface GatewayExchange {
  /** Whether {@link GatewayExchange.revokeIfRefused} destroyed this exchange. */
  revoked: boolean
  /** The outbound request, once dispatched. */
  upstream: ClientRequest | undefined
  /**
   * Re-check the request against the current policy, taint, and resident state; when it is no longer allowed,
   * audit the revocation and destroy the client connection and the outbound request.
   * @returns true when the exchange is revoked.
   */
  revokeIfRefused(): boolean
}

function openExchange(
  runtime: GatewayRuntimeContext,
  state: GatewayConnectionState,
  req: IncomingMessage,
  res: ServerResponse,
  target: GatewayTarget,
  method: string,
): GatewayExchange {
  const exchange: GatewayExchange = {
    revoked: false,
    upstream: undefined,
    revokeIfRefused(): boolean {
      if (exchange.revoked) return true
      const refusal = currentRefusal(runtime, target, method)
      if (refusal === undefined) return false
      exchange.revoked = true
      const policy = runtime.readPolicy()
      runtime.recordAudit({
        component: targetKind(target).component,
        action: 'tunnel-revoke',
        environmentId: runtime.environmentId,
        agentId: policy.agentId,
        target: targetName(target),
        method,
        decision: 'deny',
        posture: effectivePostureOf(policy, runtime.isTainted()),
        tainted: runtime.isTainted(),
        errorCode: refusal.code,
        reason: `Open gateway request closed: ${refusal.message}`,
      })
      req.destroy()
      res.destroy()
      exchange.upstream?.destroy()
      return true
    },
  }
  state.live.add(exchange)
  return exchange
}

function effectivePostureOf(policy: EgressPolicyRecord, tainted: boolean): EgressPosture {
  if (policy.posture === 'disabled') return 'disabled'
  return tainted ? 'strict' : policy.posture
}

/** Pass-through that destroys the exchange instead of forwarding a chunk once the exchange is no longer allowed. */
function revocationGuard(exchange: GatewayExchange): Transform {
  return new Transform({
    transform(chunk: Buffer, _encoding, callback): void {
      if (exchange.revokeIfRefused()) {
        callback(new EgressError('Gateway request revoked.', 'EGRESS_DENIED'))
        return
      }
      callback(null, chunk)
    },
  })
}

async function handleGatewayRequest(
  runtime: GatewayRuntimeContext,
  state: GatewayConnectionState,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const rawUrl = String(req.url)
  const method = String(req.method).toUpperCase()
  const policy = runtime.readPolicy()
  const tainted = runtime.isTainted()
  const effectivePosture = effectivePostureOf(policy, tainted)

  const route = parseServiceRoute(rawUrl)
  if (route === undefined) {
    await denyGateway(runtime, req, res, {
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

  const gitEntry = runtime.spec.gitServices.find(entry => entry.name === route.serviceName)
  const service = gitEntry === undefined ? runtime.spec.services.get(route.serviceName) : undefined
  const target: GatewayTarget | undefined = gitEntry !== undefined
    ? { kind: 'git', entry: gitEntry }
    : (service === undefined ? undefined : { kind: 'service', service })
  const auditKind: GatewayAuditKind = target === undefined
    ? { component: 'gateway', action: 'http-forward' }
    : targetKind(target)
  const denial = { ...auditKind, agentId: policy.agentId, method, posture: effectivePosture, tainted }
  const refuse = async (refusal: GatewayRefusal): Promise<void> => {
    await denyGateway(runtime, req, res, { ...denial, ...refusal, target: route.serviceName, service: route.serviceName })
  }

  if (effectivePosture === 'disabled') {
    await refuse(disabledRefusal(route.serviceName))
    return
  }

  if (target === undefined) {
    await refuse({
      statusCode: 403,
      code: 'CREDENTIAL_NOT_GRANTED',
      message: `Gateway service '${route.serviceName}' is unknown or not granted to this agent.`,
    })
    return
  }

  const exchange = openExchange(runtime, state, req, res, target, method)
  try {
    if (target.kind === 'git') {
      await handleGitRequest(runtime, state, req, res, { target, exchange, route, method, policy, effectivePosture, tainted })
      return
    }
    await handleServiceRequest(runtime, state, req, res, { target, exchange, route, method, policy, effectivePosture, tainted })
  } finally {
    state.live.delete(exchange)
  }
}

/** Facts of one gateway request already resolved before it is dispatched to its route. */
interface GatewayRequestContext<T extends GatewayTarget> {
  readonly target: T
  readonly exchange: GatewayExchange
  readonly route: ParsedServiceRoute
  readonly method: string
  readonly policy: EgressPolicyRecord
  readonly effectivePosture: EgressPosture
  readonly tainted: boolean
}

async function handleServiceRequest(
  runtime: GatewayRuntimeContext,
  state: GatewayConnectionState,
  req: IncomingMessage,
  res: ServerResponse,
  request: GatewayRequestContext<{ readonly kind: 'service'; readonly service: GatewayServiceSpec }>,
): Promise<void> {
  const { target, exchange, route, method, policy, effectivePosture, tainted } = request
  const { service } = target
  const deny = async (refusal: GatewayRefusal): Promise<void> => {
    await denyGateway(runtime, req, res, {
      ...refusal,
      component: 'gateway',
      action: 'http-forward',
      agentId: policy.agentId,
      target: service.name,
      service: service.name,
      method,
      posture: effectivePosture,
      tainted,
    })
  }

  const ungranted = grantRefusal(policy, target)
  if (ungranted !== undefined) {
    await deny(ungranted)
    return
  }

  if (service.allowedMethods !== undefined && !service.allowedMethods.has(method)) {
    await deny({ statusCode: 403, code: 'EGRESS_DENIED', message: `HTTP method ${method} is not permitted for gateway service '${service.name}'.` })
    return
  }

  const refused = taintRefusal(tainted, target, method) ?? credentialRefusal(runtime, target)
  if (refused !== undefined) {
    await deny(refused)
    return
  }

  // Per-request resolution from ctx.credentials — never cached across requests.
  const resolved = await runtime.credentials.resolve(service.credentialRef)
  if (resolved === undefined || resolved.value.length === 0) {
    await deny({ statusCode: 403, code: 'CREDENTIAL_NOT_GRANTED', message: `Credential for gateway service '${service.name}' is not configured or not granted.` })
    return
  }

  if (state.shutdown.aborted) throw new EgressError('Credential gateway closed.', 'EGRESS_CLOSED')
  if (exchange.revokeIfRefused()) return

  const body = await readBoundedBody(req, runtime.spec.maxGatewayBodyBytes)
  if (exchange.revokeIfRefused()) return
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

  const redactions = secretRepresentations(resolved.value, service.inject.kind === 'basic' ? service.inject.username : undefined)
  await forwardToUpstreamHttps(runtime, state, exchange, { serviceName: service.name, method, targetUrl, headers, body, redactions }, res)
}

/** Smart-HTTP endpoints a git remote serves: path suffix below the repository and the one method each accepts. */
const GIT_SMART_HTTP_ENDPOINTS: ReadonlyArray<{ readonly suffix: string; readonly method: string }> = [
  { suffix: '/info/refs', method: 'GET' },
  { suffix: '/git-upload-pack', method: 'POST' },
  { suffix: '/git-receive-pack', method: 'POST' },
]
const GIT_ADVERTISEMENT_QUERY = /^\?service=git-(?:upload|receive)-pack$/u

/** Request headers never forwarded on git requests; the gateway does not negotiate `100 Continue` with the upstream. */
const GIT_STRIPPED_REQUEST_HEADERS: ReadonlySet<string> = new Set(['expect'])

/**
 * Forward one smart-HTTP git request to the configured remote with the Host-resolved credential added as HTTP Basic
 * authentication. The request body and the response stream through without being buffered; every chunk of either
 * direction is checked against the current policy, taint, and resident state.
 */
async function handleGitRequest(
  runtime: GatewayRuntimeContext,
  state: GatewayConnectionState,
  req: IncomingMessage,
  res: ServerResponse,
  git: GatewayRequestContext<{ readonly kind: 'git'; readonly entry: GitCredentialServiceSpec }>,
): Promise<void> {
  const { target, exchange, route, method, policy, effectivePosture, tainted } = git
  const { entry } = target
  const deny = async (refusal: GatewayRefusal): Promise<void> => {
    await denyGateway(runtime, req, res, {
      ...refusal,
      component: 'git-credential',
      action: 'git-credential',
      agentId: policy.agentId,
      target: entry.host,
      domain: entry.host,
      service: entry.name,
      method,
      posture: effectivePosture,
      tainted,
    })
  }

  const ungranted = grantRefusal(policy, target)
  if (ungranted !== undefined) {
    await deny(ungranted)
    return
  }

  const repositoryPath = parseGitRepositoryPath(route, method)
  if (repositoryPath === undefined) {
    await deny({ statusCode: 403, code: 'EGRESS_DENIED', message: `Git remote '${entry.name}' serves only smart-HTTP clone, fetch, and push requests.` })
    return
  }
  if (entry.pathPrefix !== undefined && !isWithinRepositoryPrefix(repositoryPath, entry.pathPrefix)) {
    await deny({ statusCode: 403, code: 'CREDENTIAL_NOT_GRANTED', message: `Git remote '${entry.name}' does not serve the requested repository.` })
    return
  }

  const refused = taintRefusal(tainted, target, method) ?? credentialRefusal(runtime, target)
  if (refused !== undefined) {
    await deny(refused)
    return
  }

  // Per-request resolution from ctx.credentials — never cached across requests.
  const resolved = await runtime.credentials.resolve(entry.credentialRef)
  if (resolved === undefined || resolved.value.length === 0) {
    await deny({ statusCode: 403, code: 'CREDENTIAL_NOT_GRANTED', message: `Credential for git remote '${entry.name}' is not configured or not granted.` })
    return
  }

  if (state.shutdown.aborted) throw new EgressError('Credential gateway closed.', 'EGRESS_CLOSED')
  if (exchange.revokeIfRefused()) return

  const { targetUrl, headers } = buildUpstreamRequest(
    {
      upstream: entry.upstream,
      inject: { kind: 'basic', username: entry.username },
      stripRequestHeaders: GIT_STRIPPED_REQUEST_HEADERS,
    },
    route,
    req.headers,
    resolved.value,
  )

  runtime.recordAudit({
    component: 'git-credential',
    environmentId: runtime.environmentId,
    agentId: policy.agentId,
    action: 'git-credential',
    target: entry.host,
    method,
    decision: 'allow',
    posture: effectivePosture,
    tainted,
    reason: `Forwarded git ${method} request to '${entry.host}' for git remote '${entry.name}'.`,
  })

  await forwardToUpstreamHttps(
    runtime,
    state,
    exchange,
    {
      serviceName: entry.name,
      method,
      targetUrl,
      headers,
      body: req,
      redactions: secretRepresentations(resolved.value, entry.username),
    },
    res,
  )
}

/**
 * Repository path of a smart-HTTP git request, or `undefined` when the method, path, or query is not one that
 * `git clone`, `git fetch`, or `git push` sends.
 */
function parseGitRepositoryPath(route: ParsedServiceRoute, method: string): string | undefined {
  const endpoint = GIT_SMART_HTTP_ENDPOINTS.find(candidate => candidate.method === method && route.subPath.endsWith(candidate.suffix))
  if (endpoint === undefined) return undefined
  const queryAccepted = endpoint.suffix === '/info/refs' ? GIT_ADVERTISEMENT_QUERY.test(route.search) : route.search === ''
  if (!queryAccepted) return undefined
  return normalizeRepositoryPath(route.subPath.slice(0, route.subPath.length - endpoint.suffix.length))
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

/** Parts of a routed service that decide how one request is rewritten for its upstream. */
type UpstreamRouteSpec = Pick<GatewayServiceSpec, 'upstream' | 'inject' | 'stripRequestHeaders'>

function buildUpstreamRequest(
  service: UpstreamRouteSpec,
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

  for (const [key, value] of Object.entries(endToEndHeaders(incomingHeaders))) {
    if (key === 'authorization') continue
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
    /* v8 ignore next 2 -- closed union checked by the compiler. */
    default:
      assertNever(service.inject)
  }

  return { targetUrl, headers }
}

/** One request to a configured HTTPS upstream, already rewritten with the injected credential. */
interface UpstreamExchange {
  readonly serviceName: string
  readonly method: string
  readonly targetUrl: URL
  readonly headers: Record<string, string | string[]>
  /** A buffered body, or the client request streamed through without buffering. */
  readonly body: Buffer | Readable
  /** Spellings of the credential removed from response headers. */
  readonly redactions: readonly string[]
}

async function forwardToUpstreamHttps(
  runtime: GatewayRuntimeContext,
  state: GatewayConnectionState,
  exchange: GatewayExchange,
  upstream: UpstreamExchange,
  clientRes: ServerResponse,
): Promise<void> {
  const { serviceName, method, targetUrl, headers, body, redactions } = upstream
  // A streamed body keeps the client's own framing: its `content-length`, or chunked transfer coding when absent.
  if (Buffer.isBuffer(body)) {
    if (body.length > 0) {
      headers['content-length'] = String(body.length)
    } else {
      delete headers['content-length']
    }
  }

  const port = targetUrl.port === '' ? 443 : Number(targetUrl.port)
  const dialer = runtime.dialUpstream
  const socket = dialer === undefined
    ? await runtime.route?.tunnel(targetUrl, targetUrl.hostname, clientRes, state.shutdown, runtime.spec.upstreamTimeoutMs)
    : dialer(targetUrl.hostname, port)
  if (clientRes.destroyed || state.shutdown.aborted || exchange.revokeIfRefused()) {
    socket?.destroy()
    return
  }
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
    ...(socket === undefined ? {} : { socket }),
  }

  await new Promise<void>((resolve) => {
    const upstreamReq = httpsRequest(requestOptions, (upstreamRes) => {
      if (exchange.revokeIfRefused()) {
        upstreamRes.destroy()
        return
      }
      const outHeaders: Record<string, string | string[]> = {}
      for (const [key, value] of Object.entries(endToEndHeaders(upstreamRes.headers))) {
        outHeaders[key] = Array.isArray(value)
          ? value.map(item => redactSecret(item, redactions))
          : redactSecret(value, redactions)
      }
      clientRes.writeHead(upstreamRes.statusCode as number, outHeaders)
      const guard = revocationGuard(exchange)
      upstreamRes.pipe(guard).pipe(clientRes)
      guard.once('error', () => { upstreamRes.destroy() })
      upstreamRes.on('error', () => { clientRes.destroy() })
    })
    exchange.upstream = upstreamReq
    state.upstreamRequests.add(upstreamReq)

    const done = (): void => {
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
          new EgressError(`Upstream for gateway service '${serviceName}' timed out.`, 'EGRESS_UPSTREAM_ERROR', {
            environmentId: runtime.environmentId,
            service: serviceName,
          }),
        )
      }
      upstreamReq.destroy(new Error('upstream timed out'))
    })

    upstreamReq.on('error', () => {
      // Never forward upstream socket/TLS error text verbatim (it can contain Host paths or URLs).
      if (clientRes.headersSent || clientRes.destroyed) {
        clientRes.destroy()
        return
      }
      writeJsonError(
        clientRes,
        502,
        new EgressError(`Upstream connection for gateway service '${serviceName}' failed.`, 'EGRESS_UPSTREAM_ERROR', {
          environmentId: runtime.environmentId,
          service: serviceName,
        }),
      )
    })

    if (Buffer.isBuffer(body)) {
      if (body.length > 0) upstreamReq.write(body)
      upstreamReq.end()
      return
    }
    const guard = revocationGuard(exchange)
    body.once('error', () => { upstreamReq.destroy() })
    guard.once('error', () => { upstreamReq.destroy() })
    body.pipe(guard).pipe(upstreamReq)
  })
}

/**
 * Raw, URL-encoded (percent and form `+` spellings), and Base64 spellings of a credential that an upstream could
 * echo back in a response header, including the `username:secret` Base64 of an injected Basic header.
 */
function secretRepresentations(secretValue: string, basicUsername: string | undefined): readonly string[] {
  return [...new Set([
    secretValue,
    encodeURIComponent(secretValue),
    new URLSearchParams([['k', secretValue]]).toString().slice(2),
    Buffer.from(secretValue, 'utf8').toString('base64'),
    ...(basicUsername === undefined ? [] : [Buffer.from(`${basicUsername}:${secretValue}`, 'utf8').toString('base64')]),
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

    const onEnd = (): void => { resolve(Buffer.concat(chunks)) }
    const onData = (chunk: Buffer): void => {
      total += chunk.length
      if (total <= maxBytes) {
        chunks.push(chunk)
        return
      }
      req.off('data', onData)
      req.off('end', onEnd)
      // Discard the rest of the body so the 413 reply is delivered before the connection closes.
      req.resume()
      reject(new RequestBodyTooLargeError(`Gateway request body exceeds limit of ${maxBytes} bytes.`, 'EGRESS_INPUT_INVALID'))
    }
    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', (error: Error) => {
      reject(new EgressError('Failed to read gateway request body.', 'EGRESS_UPSTREAM_ERROR', { cause: error }))
    })
    req.once('close', () => {
      reject(new EgressError('Gateway request body ended before it was complete.', 'EGRESS_UPSTREAM_ERROR'))
    })
  })
}

/** Audit component and action recorded for decisions on one kind of gateway route. */
interface GatewayAuditKind {
  readonly component: 'gateway' | 'git-credential'
  readonly action: 'http-forward' | 'git-credential'
}

interface GatewayDenialOptions extends GatewayAuditKind {
  readonly statusCode: number
  readonly agentId: string
  readonly target: string
  readonly service?: string | undefined
  readonly domain?: string | undefined
  readonly method: string
  readonly posture: EgressPosture
  readonly tainted: boolean
  readonly code: EgressError['code']
  readonly message: string
}

/**
 * Audit a refusal, read the refused request's body within the drain limits, then send the typed error. The connection
 * closes after the reply when the body was not read completely.
 */
async function denyGateway(
  runtime: GatewayRuntimeContext,
  req: IncomingMessage,
  res: ServerResponse,
  options: GatewayDenialOptions,
): Promise<void> {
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
    method: options.method,
    decision: 'deny',
    posture: options.posture,
    tainted: options.tainted,
    errorCode: err.code,
    reason: err.message,
  })
  const drained = await drainRequestBody(req, {
    maxBytes: runtime.spec.deniedBodyDrainBytes,
    timeoutMs: runtime.spec.deniedBodyDrainTimeoutMs,
  })
  // A client that left during the drain is not waiting for the reply.
  if (res.destroyed) return
  writeJsonError(res, options.statusCode, err, !drained)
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
 * Bind a Node HTTP or stream server to a Unix socket path.
 * @param server - server instance to bind.
 * @param socketPath - Unix socket path.
 * @returns resolution once the server emits `listening`.
 */
export async function listenServer(
  server: NetServer,
  socketPath: string,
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
    server.listen(socketPath)
  })
}

async function closeTrackedServer(server: Server, sockets: Set<Socket>): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
    for (const socket of [...sockets]) socket.destroy()
  })
}
