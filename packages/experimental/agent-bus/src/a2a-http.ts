/**
 * Minimal Node HTTP adapter exposing an {@link A2aTaskBridge} over both JSON-RPC 2.0
 * and HTTP+JSON/REST bindings from `spec/a2a.proto` (`lf.a2a.v1`), including
 * `/.well-known/agent-card.json`, Bearer auth + tenant enforcement, SSE streaming,
 * and secret-scrubbed error responses.
 * @module @moonweaveai/orsus-experimental-agent-bus/a2a-http
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  A2A_ERROR_CODES,
  A2A_EXTENSIONS_HEADER,
  A2A_PROTOCOL_VERSION,
  A2A_VERSION_HEADER,
  A2A_WELL_KNOWN_AGENT_CARD_PATH,
  A2aProtocolError,
  a2aSendMessageRequestSchema,
  a2aTaskPushNotificationConfigSchema,
  assertSupportedA2aVersion,
  scrubSensitiveErrorText,
  type A2aAgentCard,
  type A2aAuthPrincipal,
  type A2aStreamResponse,
  type A2aTaskBridge,
  type A2aTaskState,
} from './a2a.ts'

const DEFAULT_MAX_BODY_BYTES = 1_048_576

/** Options configuring {@link createA2aHttpHandler}. */
export interface A2aHttpHandlerOptions {
  /** Signed public AgentCard served at `/.well-known/agent-card.json`. */
  readonly publicCard: A2aAgentCard
  /** Optional authenticated extended AgentCard served at `/extendedAgentCard`. */
  readonly extendedCard?: A2aAgentCard | undefined
  /** Bridge routing accepted tasks onto `ctx.agentBus`. */
  readonly bridge: A2aTaskBridge
  /** Authenticate an incoming Bearer token and return its authorized tenant/Space scope. */
  readonly authenticate: (token: string, requestedTenant: string | undefined) => Promise<A2aAuthPrincipal | undefined>
    | A2aAuthPrincipal | undefined
  /** Locally supported A2A extension URIs checked against required card extensions. */
  readonly supportedExtensions?: ReadonlySet<string> | undefined
  /** Maximum JSON request body size in bytes (default `1 MiB`). */
  readonly maxBodyBytes?: number | undefined
}

function sendJson(res: ServerResponse, status: number, payload: unknown, headers: Readonly<Record<string, string>> = {}): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION,
    ...headers,
  })
  res.end(body)
}

function sendSse(res: ServerResponse, frame: A2aStreamResponse): void {
  res.write(`data: ${JSON.stringify(frame)}\n\n`)
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name.toLowerCase()]
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return raw[0]
  return undefined
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk as Uint8Array
    total += buf.byteLength
    if (total > maxBytes) {
      throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_REQUEST, `Request body exceeds ${maxBytes} bytes`)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function parseJsonBody(text: string): unknown {
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch (_badJson) {
    void _badJson
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_REQUEST, 'Request body is not valid JSON')
  }
}

function parseParams<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  value: unknown,
  label: string,
): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_PARAMS, `Invalid ${label}`)
  }
  return parsed.data
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch (_badEncoding) {
    void _badEncoding
    throw new A2aProtocolError(A2A_ERROR_CODES.INVALID_REQUEST, 'Malformed URI segment')
  }
}

function parseOptionalInt(raw: string | null): number | undefined {
  if (raw === null) return undefined
  const value = Number.parseInt(raw, 10)
  return Number.isFinite(value) ? value : undefined
}

function isTerminalState(state: A2aTaskState | undefined): boolean {
  return state === 'TASK_STATE_COMPLETED'
    || state === 'TASK_STATE_FAILED'
    || state === 'TASK_STATE_CANCELED'
    || state === 'TASK_STATE_REJECTED'
}

function writeSseHeaders(res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    [A2A_VERSION_HEADER]: A2A_PROTOCOL_VERSION,
  })
}

async function streamSendMessage(
  res: ServerResponse,
  bridge: A2aTaskBridge,
  principal: A2aAuthPrincipal,
  parsed: Parameters<A2aTaskBridge['sendMessage']>[1],
): Promise<void> {
  const state = { headersWritten: false }
  const emit = (ev: A2aStreamResponse): void => {
    if (res.writableEnded) return
    if (!state.headersWritten) {
      writeSseHeaders(res)
      state.headersWritten = true
    }
    sendSse(res, ev)
  }
  const task = await bridge.sendMessage(principal, parsed, { onEvent: emit })
  if (!state.headersWritten && !res.writableEnded) {
    writeSseHeaders(res)
    sendSse(res, { task })
  }
  if (!res.writableEnded) res.end()
}

function streamSubscription(
  req: IncomingMessage,
  res: ServerResponse,
  bridge: A2aTaskBridge,
  principal: A2aAuthPrincipal,
  taskId: string,
): void {
  const current = bridge.getTask(principal, taskId)
  const buffered: A2aStreamResponse[] = []
  let ready = false
  let closed = false
  const finish = (): void => {
    if (closed) return
    closed = true
    stop()
    res.end()
  }
  const emit = (ev: A2aStreamResponse): void => {
    if (closed) return
    sendSse(res, ev)
    if (isTerminalState(ev.statusUpdate?.status.state)) finish()
  }
  const stop = bridge.subscribeToTask(principal, taskId, (ev) => {
    if (!ready) {
      buffered.push(ev)
      return
    }
    emit(ev)
  })
  writeSseHeaders(res)
  sendSse(res, { task: current })
  ready = true
  for (const ev of buffered) emit(ev)
  req.on('close', () => {
    closed = true
    stop()
  })
  res.on('close', () => {
    closed = true
    stop()
  })
}

function checkExtensions(req: IncomingMessage, supported: ReadonlySet<string>, card: A2aAgentCard): void {
  const requested = headerValue(req, A2A_EXTENSIONS_HEADER)
  if (requested === undefined || requested.trim() === '') return
  const requiredUris = new Set(
    (card.capabilities.extensions ?? []).filter(ext => ext.required === true).map(ext => ext.uri),
  )
  for (const part of requested.split(',')) {
    const uri = part.trim()
    if (uri !== '' && requiredUris.has(uri) && !supported.has(uri)) {
      throw new A2aProtocolError(
        A2A_ERROR_CODES.EXTENSION_SUPPORT_REQUIRED,
        `Extension '${uri}' is not supported`,
        { extensionUri: uri },
      )
    }
  }
}

/**
 * Create a Node `http.RequestListener` implementing A2A v1.0 JSON-RPC 2.0 and HTTP+JSON/REST bindings.
 * @param options - signed AgentCards, bridge, auth verifier, and byte limits.
 * @returns Node HTTP request handler safe to pass to `http.createServer`.
 */
export function createA2aHttpHandler(options: A2aHttpHandlerOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const supported = options.supportedExtensions ?? new Set<string>()
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES

  const requireAuth = async (
    req: IncomingMessage,
    res: ServerResponse,
    tenant: string | undefined,
  ): Promise<A2aAuthPrincipal | undefined> => {
    const authHeader = headerValue(req, 'authorization')
    const match = authHeader === undefined ? null : /^Bearer\s+(\S+)$/iu.exec(authHeader.trim())
    if (match === null || match[1] === undefined) {
      sendJson(res, 401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'Bearer token required' } }, {
        'www-authenticate': 'Bearer realm="a2a"',
      })
      return undefined
    }
    const principal = await options.authenticate(match[1], tenant)
    if (principal === undefined || principal.revoked === true) {
      sendJson(res, 401, { error: { code: 401, status: 'UNAUTHENTICATED', message: 'Bearer token invalid or revoked' } }, {
        'www-authenticate': 'Bearer realm="a2a", error="invalid_token"',
      })
      return undefined
    }
    if (tenant !== undefined && tenant !== '' && tenant !== principal.spaceId) {
      sendJson(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Cross-tenant access denied' } })
      return undefined
    }
    return principal
  }

  const handleJsonRpc = async (req: IncomingMessage, res: ServerResponse, tenant: string | undefined): Promise<void> => {
    const raw = parseJsonBody(await readBody(req, maxBodyBytes))
    if (typeof raw !== 'object' || raw === null) {
      const err = new A2aProtocolError(A2A_ERROR_CODES.INVALID_REQUEST, 'Invalid JSON-RPC payload')
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: err.toJsonRpcError() })
      return
    }
    const rpc = raw as { readonly jsonrpc?: unknown; readonly id?: unknown; readonly method?: unknown; readonly params?: unknown }
    const id = (typeof rpc.id === 'string' || typeof rpc.id === 'number' || rpc.id === null) ? rpc.id : null
    if (rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
      const err = new A2aProtocolError(A2A_ERROR_CODES.INVALID_REQUEST, 'Invalid JSON-RPC envelope')
      sendJson(res, 400, { jsonrpc: '2.0', id, error: err.toJsonRpcError() })
      return
    }
    const params = typeof rpc.params === 'object' && rpc.params !== null ? rpc.params as Record<string, unknown> : {}
    const bodyTenant = typeof params['tenant'] === 'string' && params['tenant'] !== '' ? params['tenant'] : undefined
    const effectiveTenant = tenant ?? bodyTenant
    const principal = await requireAuth(req, res, effectiveTenant)
    if (principal === undefined) return
    if (bodyTenant !== undefined && bodyTenant !== principal.spaceId) {
      sendJson(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Cross-tenant access denied' } })
      return
    }
    try {
      switch (rpc.method) {
        case 'SendMessage': {
          const parsed = parseParams(a2aSendMessageRequestSchema, params, 'SendMessageRequest')
          const task = await options.bridge.sendMessage(principal, parsed)
          sendJson(res, 200, { jsonrpc: '2.0', id, result: { task } })
          return
        }
        case 'SendStreamingMessage': {
          const parsed = parseParams(a2aSendMessageRequestSchema, params, 'SendMessageRequest')
          await streamSendMessage(res, options.bridge, principal, parsed)
          return
        }
        case 'SubscribeToTask': {
          const taskId = typeof params['id'] === 'string' ? params['id'] : ''
          streamSubscription(req, res, options.bridge, principal, taskId)
          return
        }
        case 'GetTask': {
          const taskId = typeof params['id'] === 'string' ? params['id'] : ''
          const historyLength = typeof params['historyLength'] === 'number' ? params['historyLength'] : undefined
          sendJson(res, 200, { jsonrpc: '2.0', id, result: options.bridge.getTask(principal, taskId, historyLength) })
          return
        }
        case 'ListTasks': {
          const result = options.bridge.listTasks(principal, {
            ...(typeof params['contextId'] === 'string' ? { contextId: params['contextId'] } : {}),
            ...(typeof params['status'] === 'string' ? { status: params['status'] as A2aTaskState } : {}),
            ...(typeof params['pageSize'] === 'number' ? { pageSize: params['pageSize'] } : {}),
            ...(typeof params['pageToken'] === 'string' ? { pageToken: params['pageToken'] } : {}),
            ...(typeof params['includeArtifacts'] === 'boolean' ? { includeArtifacts: params['includeArtifacts'] } : {}),
          })
          sendJson(res, 200, { jsonrpc: '2.0', id, result })
          return
        }
        case 'CancelTask': {
          const taskId = typeof params['id'] === 'string' ? params['id'] : ''
          sendJson(res, 200, { jsonrpc: '2.0', id, result: options.bridge.cancelTask(principal, taskId) })
          return
        }
        case 'GetExtendedAgentCard': {
          if (options.extendedCard === undefined) {
            throw new A2aProtocolError(A2A_ERROR_CODES.EXTENDED_AGENT_CARD_NOT_CONFIGURED, 'Extended AgentCard is not configured')
          }
          sendJson(res, 200, { jsonrpc: '2.0', id, result: options.extendedCard })
          return
        }
        case 'CreateTaskPushNotificationConfig': {
          const parsed = parseParams(a2aTaskPushNotificationConfigSchema, params, 'TaskPushNotificationConfig')
          const taskId = typeof params['taskId'] === 'string' && params['taskId'] !== ''
            ? params['taskId']
            : (parsed.taskId ?? '')
          const cfg = options.bridge.createPushConfig(principal, taskId, parsed)
          sendJson(res, 200, { jsonrpc: '2.0', id, result: cfg })
          return
        }
        case 'ListTaskPushNotificationConfigs': {
          const taskId = typeof params['taskId'] === 'string' ? params['taskId'] : ''
          const configs = options.bridge.listPushConfigs(principal, taskId)
          sendJson(res, 200, { jsonrpc: '2.0', id, result: { configs, nextPageToken: '' } })
          return
        }
        case 'GetTaskPushNotificationConfig': {
          const taskId = typeof params['taskId'] === 'string' ? params['taskId'] : ''
          const configId = typeof params['id'] === 'string' ? params['id'] : ''
          sendJson(res, 200, { jsonrpc: '2.0', id, result: options.bridge.getPushConfig(principal, taskId, configId) })
          return
        }
        case 'DeleteTaskPushNotificationConfig': {
          const taskId = typeof params['taskId'] === 'string' ? params['taskId'] : ''
          const configId = typeof params['id'] === 'string' ? params['id'] : ''
          options.bridge.deletePushConfig(principal, taskId, configId)
          sendJson(res, 200, { jsonrpc: '2.0', id, result: {} })
          return
        }
        default:
          throw new A2aProtocolError(A2A_ERROR_CODES.METHOD_NOT_FOUND, `Unknown A2A method '${rpc.method}'`)
      }
    } catch (error: unknown) {
      const a2aError = error instanceof A2aProtocolError
        ? error
        : new A2aProtocolError(A2A_ERROR_CODES.INVALID_AGENT_RESPONSE, scrubSensitiveErrorText(String(error)))
      sendJson(res, a2aError.httpStatus, { jsonrpc: '2.0', id, error: a2aError.toJsonRpcError() })
    }
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const pathname = url.pathname
      const method = (req.method ?? 'GET').toUpperCase()

      if (method === 'GET' && pathname === A2A_WELL_KNOWN_AGENT_CARD_PATH) {
        sendJson(res, 200, options.publicCard)
        return
      }

      assertSupportedA2aVersion(headerValue(req, A2A_VERSION_HEADER))
      checkExtensions(req, supported, options.publicCard)

      // JSON-RPC 2.0 endpoint: POST / or POST /{tenant}
      if (method === 'POST' && /^\/(?:[^/]+\/?)?$/u.test(pathname)) {
        const tenantSegment = pathname.replace(/^\/+|\/+$/gu, '')
        await handleJsonRpc(req, res, tenantSegment === '' ? undefined : decodePathSegment(tenantSegment))
        return
      }

      // Extract optional /{tenant} prefix on REST paths from spec/a2a.proto.
      const matchSend = /^(?:\/([^/]+))?\/message:(send|stream)$/u.exec(pathname)
      if (method === 'POST' && matchSend !== null) {
        const tenant = matchSend[1] === undefined ? undefined : decodePathSegment(matchSend[1])
        const principal = await requireAuth(req, res, tenant)
        if (principal === undefined) return
        const parsed = parseParams(
          a2aSendMessageRequestSchema,
          parseJsonBody(await readBody(req, maxBodyBytes)),
          'SendMessageRequest',
        )
        if (parsed.tenant !== undefined && parsed.tenant !== '' && parsed.tenant !== principal.spaceId) {
          sendJson(res, 403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Cross-tenant access denied' } })
          return
        }
        if (matchSend[2] === 'stream') {
          await streamSendMessage(res, options.bridge, principal, parsed)
          return
        }
        const task = await options.bridge.sendMessage(principal, parsed)
        sendJson(res, 200, { task })
        return
      }

      const matchExtCard = /^(?:\/([^/]+))?\/extendedAgentCard$/u.exec(pathname)
      if (method === 'GET' && matchExtCard !== null) {
        const tenant = matchExtCard[1] === undefined ? undefined : decodePathSegment(matchExtCard[1])
        const principal = await requireAuth(req, res, tenant)
        if (principal === undefined) return
        if (options.extendedCard === undefined) {
          throw new A2aProtocolError(A2A_ERROR_CODES.EXTENDED_AGENT_CARD_NOT_CONFIGURED, 'Extended AgentCard is not configured')
        }
        sendJson(res, 200, options.extendedCard)
        return
      }

      const matchList = /^(?:\/([^/]+))?\/tasks$/u.exec(pathname)
      if (method === 'GET' && matchList !== null) {
        const tenant = matchList[1] === undefined ? undefined : decodePathSegment(matchList[1])
        const principal = await requireAuth(req, res, tenant)
        if (principal === undefined) return
        const contextId = url.searchParams.get('contextId')
        const statusParam = url.searchParams.get('status')
        const pageToken = url.searchParams.get('pageToken')
        const pageSize = parseOptionalInt(url.searchParams.get('pageSize'))
        const result = options.bridge.listTasks(principal, {
          ...(contextId === null ? {} : { contextId }),
          ...(statusParam === null ? {} : { status: statusParam as A2aTaskState }),
          ...(pageSize === undefined ? {} : { pageSize }),
          ...(pageToken === null ? {} : { pageToken }),
          includeArtifacts: url.searchParams.get('includeArtifacts') === 'true',
        })
        sendJson(res, 200, result)
        return
      }

      const matchCancel = /^(?:\/([^/]+))?\/tasks\/([^/:]+):cancel$/u.exec(pathname)
      if (method === 'POST' && matchCancel !== null && matchCancel[2] !== undefined) {
        const tenant = matchCancel[1] === undefined ? undefined : decodePathSegment(matchCancel[1])
        const principal = await requireAuth(req, res, tenant)
        if (principal === undefined) return
        sendJson(res, 200, options.bridge.cancelTask(principal, decodePathSegment(matchCancel[2])))
        return
      }

      const matchSubscribe = /^(?:\/([^/]+))?\/tasks\/([^/:]+):subscribe$/u.exec(pathname)
      if (method === 'GET' && matchSubscribe !== null && matchSubscribe[2] !== undefined) {
        const tenant = matchSubscribe[1] === undefined ? undefined : decodePathSegment(matchSubscribe[1])
        const principal = await requireAuth(req, res, tenant)
        if (principal === undefined) return
        streamSubscription(req, res, options.bridge, principal, decodePathSegment(matchSubscribe[2]))
        return
      }

      const matchGet = /^(?:\/([^/]+))?\/tasks\/([^/:]+)$/u.exec(pathname)
      if (method === 'GET' && matchGet !== null && matchGet[2] !== undefined) {
        const tenant = matchGet[1] === undefined ? undefined : decodePathSegment(matchGet[1])
        const principal = await requireAuth(req, res, tenant)
        if (principal === undefined) return
        const historyLength = parseOptionalInt(url.searchParams.get('historyLength'))
        sendJson(res, 200, options.bridge.getTask(principal, decodePathSegment(matchGet[2]), historyLength))
        return
      }

      const matchPushItem = /^(?:\/([^/]+))?\/tasks\/([^/]+)\/pushNotificationConfigs\/([^/]+)$/u.exec(pathname)
      if (matchPushItem !== null && matchPushItem[2] !== undefined && matchPushItem[3] !== undefined) {
        const tenant = matchPushItem[1] === undefined ? undefined : decodePathSegment(matchPushItem[1])
        const principal = await requireAuth(req, res, tenant)
        if (principal === undefined) return
        const taskId = decodePathSegment(matchPushItem[2])
        const cfgId = decodePathSegment(matchPushItem[3])
        if (method === 'GET') {
          sendJson(res, 200, options.bridge.getPushConfig(principal, taskId, cfgId))
          return
        }
        if (method === 'DELETE') {
          options.bridge.deletePushConfig(principal, taskId, cfgId)
          sendJson(res, 200, {})
          return
        }
      }

      const matchPushCol = /^(?:\/([^/]+))?\/tasks\/([^/]+)\/pushNotificationConfigs$/u.exec(pathname)
      if (matchPushCol !== null && matchPushCol[2] !== undefined) {
        const tenant = matchPushCol[1] === undefined ? undefined : decodePathSegment(matchPushCol[1])
        const principal = await requireAuth(req, res, tenant)
        if (principal === undefined) return
        const taskId = decodePathSegment(matchPushCol[2])
        if (method === 'POST') {
          const parsed = parseParams(
            a2aTaskPushNotificationConfigSchema,
            parseJsonBody(await readBody(req, maxBodyBytes)),
            'TaskPushNotificationConfig',
          )
          sendJson(res, 200, options.bridge.createPushConfig(principal, taskId, parsed))
          return
        }
        if (method === 'GET') {
          sendJson(res, 200, { configs: options.bridge.listPushConfigs(principal, taskId), nextPageToken: '' })
          return
        }
      }

      sendJson(res, 404, new A2aProtocolError(A2A_ERROR_CODES.METHOD_NOT_FOUND, `Route '${method} ${pathname}' not found`).toRestError())
    } catch (error: unknown) {
      const a2aError = error instanceof A2aProtocolError
        ? error
        : new A2aProtocolError(A2A_ERROR_CODES.INVALID_AGENT_RESPONSE, scrubSensitiveErrorText(String(error)))
      if (!res.headersSent) {
        sendJson(res, a2aError.httpStatus, a2aError.toRestError())
      } else {
        res.end()
      }
    }
  }
}
