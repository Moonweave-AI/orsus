/**
 * HTTP binding of the A2A gateway: bearer authentication, Agent Card and JSON-RPC routes, and the listener.
 * @module @moonweaveai/dsh-experimental-a2a/http
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { CallerConfig, ServerConfig } from './config.ts'
import { A2aError, httpStatusOf } from './errors.ts'
import type { A2aGateway } from './gateway.ts'
import { A2A_PROTOCOL_VERSION, type A2aCaller } from './types.ts'

const CARD_SUFFIX = '/.well-known/agent-card.json'

/** Same-process dependencies of the HTTP handler. */
export interface HttpDeps {
  readonly gateway: A2aGateway
  readonly server: ServerConfig
  readonly callers: readonly CallerConfig[]
  /** Receives a failure that has no caller to report to. */
  readonly report: (error: unknown) => void
}

/**
 * Authenticate a bearer token against the configured callers.
 * Every caller's digest is compared, so the time taken does not reveal which caller matched.
 * @param header - `Authorization` header value.
 * @param callers - configured callers.
 * @returns the matching caller, or `undefined` when the header is absent, malformed, or matches nobody.
 */
export function authenticate(header: string | undefined, callers: readonly CallerConfig[]): A2aCaller | undefined {
  const token = header === undefined ? undefined : /^Bearer ([^\s]+)$/.exec(header)?.[1]
  if (token === undefined) return undefined
  const digest = createHash('sha256').update(token).digest()
  let found: A2aCaller | undefined
  for (const caller of callers) {
    if (timingSafeEqual(digest, Buffer.from(caller.tokenSha256, 'hex')) && found === undefined) found = { id: caller.id }
  }
  return found
}

/**
 * Build the request handler of the endpoint.
 * @param deps - gateway and configuration.
 * @returns a `node:http` request listener.
 */
export function createRequestHandler(deps: HttpDeps): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    handle(deps, request).then((reply) => { send(response, reply) }).catch((error: unknown) => {
      deps.report(error)
      if (!response.headersSent) send(response, { status: 500, body: { error: 'Internal error.' } })
      else response.destroy()
    })
  }
}

/**
 * Start the HTTP listener.
 * @param deps - gateway and configuration.
 * @returns the listening server and its bound address.
 * @throws the listen failure, for example when the port is in use.
 */
export async function listen(deps: HttpDeps): Promise<{ server: Server; address: AddressInfo }> {
  const server = createServer(createRequestHandler(deps))
  server.requestTimeout = deps.server.requestTimeoutMs
  server.headersTimeout = Math.min(deps.server.requestTimeoutMs, 60_000)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(deps.server.port, deps.server.host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  return { server, address: server.address() as AddressInfo }
}

/**
 * Close a listener and its open connections.
 * @param server - listener from {@link listen}.
 * @returns after the listener has closed.
 */
export function close(server: Server): Promise<void> {
  return new Promise<void>((resolve) => {
    server.close(() => { resolve() })
    server.closeAllConnections()
  })
}

/** One HTTP answer: status, optional headers, and a JSON body. */
interface Reply {
  readonly status: number
  readonly body: unknown
  readonly headers?: Readonly<Record<string, string>>
}

const NOT_FOUND: Reply = { status: 404, body: { error: 'Not found.' } }
const UNAUTHORIZED: Reply = {
  status: httpStatusOf('unauthenticated'),
  body: { error: 'Authentication is required.' },
  headers: { 'www-authenticate': 'Bearer' },
}

// node:http sets `url` on every server request.
async function handle(deps: HttpDeps, request: IncomingMessage): Promise<Reply> {
  const route = parseRoute(request.url as string, deps.server.basePath)
  if (route === undefined) return NOT_FOUND
  const isCard = route.kind === 'card'
  if (request.method !== (isCard ? 'GET' : 'POST')) {
    return { status: 405, body: { error: 'Method not allowed.' }, headers: { allow: isCard ? 'GET' : 'POST' } }
  }
  const caller = authenticate(request.headers.authorization, deps.callers)
  if (route.kind === 'card') {
    if (caller === undefined && !deps.server.publicCard) return UNAUTHORIZED
    if (!deps.gateway.isServed(route.resident)) return NOT_FOUND
    return { status: 200, body: deps.gateway.agentCard(route.resident) }
  }
  if (caller === undefined) return UNAUTHORIZED
  if (!deps.gateway.isServed(route.resident)) return NOT_FOUND
  return rpc(deps, caller, route.resident, request)
}

async function rpc(deps: HttpDeps, caller: A2aCaller, resident: string, request: IncomingMessage): Promise<Reply> {
  const contentType = request.headers['content-type']
  if (contentType === undefined || !/^application\/json(?:\s*;|$)/i.test(contentType)) {
    return { status: httpStatusOf('content-type-not-supported'), body: { error: 'Send application/json.' } }
  }
  const version = request.headers['a2a-version']
  if (typeof version === 'string' && version.split('.')[0] !== A2A_PROTOCOL_VERSION.split('.')[0]) {
    return rpcError(new A2aError('version-not-supported', `Only A2A ${A2A_PROTOCOL_VERSION} is supported.`))
  }
  const body = await readBody(request, deps.server.maxBodyBytes)
  if (body === undefined) {
    return { status: 413, body: { error: 'The request body is too large.' }, headers: { connection: 'close' } }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    // JSON.parse rejects text that is not JSON; the caller gets the JSON-RPC parse error.
    return rpcError(new A2aError('parse-error', 'The body is not valid JSON.'))
  }
  return { status: 200, body: await deps.gateway.dispatch(caller, resident, parsed) }
}

/**
 * JSON-RPC error answer for a failure raised before dispatch.
 * @param error - the failure.
 * @returns the reply, with the HTTP status of the failure.
 */
function rpcError(error: A2aError): Reply {
  return { status: httpStatusOf(error.code), body: { jsonrpc: '2.0', id: null, error: { code: error.rpcCode, message: error.message } } }
}

/**
 * Split a request target into a resident and route kind.
 * @param target - `request.url`.
 * @param basePath - configured path prefix.
 * @returns the route, or `undefined` when the target is outside the endpoint.
 */
function parseRoute(target: string, basePath: string): { kind: 'card' | 'rpc'; resident: string } | undefined {
  const [path = ''] = target.split('?', 1)
  if (!path.startsWith(`${basePath}/`)) return undefined
  const rest = path.slice(basePath.length + 1)
  const kind = rest.endsWith(CARD_SUFFIX) ? 'card' : 'rpc'
  const raw = kind === 'card' ? rest.slice(0, -CARD_SUFFIX.length) : rest
  let resident: string
  try {
    resident = decodeURIComponent(raw)
  } catch {
    // decodeURIComponent rejects a malformed escape; no resident id contains one.
    return undefined
  }
  if (resident.length === 0 || resident.includes('/')) return undefined
  return { kind, resident }
}

/**
 * Read a request body up to a byte limit.
 * @param request - incoming request.
 * @param limit - largest accepted body in bytes.
 * @returns the text, or `undefined` when the body exceeds the limit.
 */
async function readBody(request: IncomingMessage, limit: number): Promise<string | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    size += buffer.length
    // Keep reading after the limit so the 413 reaches the client; the request timeout bounds the drain.
    if (size <= limit) chunks.push(buffer)
  }
  return size > limit ? undefined : Buffer.concat(chunks).toString('utf8')
}

function send(response: ServerResponse, reply: Reply): void {
  const text = JSON.stringify(reply.body)
  response.writeHead(reply.status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...reply.headers,
  })
  response.end(text)
}
