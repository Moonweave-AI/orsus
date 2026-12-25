/** A local HTTP server that plays the product, and a context bound to it. Every app test uses both. */

import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { brandString } from '@moonweaveai/orsus-brand'
import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import { checkPlace, checkScope, filterScope } from '@moonweaveai/orsus-experimental-integrations/src/scope.ts'
import type {
  AppContext, AppDefinition, AuthValues, ConnectionId, OperationResult,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { onTestFinished } from 'vitest'

/** One request the server received. */
export interface Received {
  readonly method: string
  /** Path without the query. */
  readonly path: string
  readonly query: URLSearchParams
  readonly headers: Readonly<Record<string, string>>
  readonly body: Buffer
}

/** One answer. `json` sets the content type; `body` sends bytes as they are. */
export interface Answer {
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly json?: unknown
  readonly body?: string | Uint8Array
}

/** A running server with everything it received. */
export interface AppServerFixture {
  readonly url: string
  readonly received: readonly Received[]
}

/**
 * Start a server on a free local port; it stops when the test ends.
 * @param answer - answers one request; `undefined` answers 404.
 * @returns the address and the received requests.
 */
export async function appServer(answer: (request: Received) => Answer | undefined): Promise<AppServerFixture> {
  const received: Received[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const url = new URL(request.url ?? '/', 'http://local')
      const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)]))
      const entry: Received = { method: request.method ?? 'GET', path: decodeURIComponent(url.pathname), query: url.searchParams, headers, body: Buffer.concat(chunks) }
      received.push(entry)
      const reply = answer(entry) ?? { status: 404, json: { message: 'not found' } }
      response.writeHead(reply.status ?? 200, { ...reply.json === undefined ? {} : { 'content-type': 'application/json' }, ...reply.headers })
      response.end(reply.json === undefined ? reply.body ?? '' : JSON.stringify(reply.json))
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received }
}

/** Options of {@link appContext}. */
export interface ContextOptions {
  readonly baseUrl: string
  readonly values?: AuthValues
  /** Sign-in method id; the app's first one when absent. */
  readonly method?: string
  readonly maxItems?: number
  readonly signal?: AbortSignal
}

/**
 * Build the context an operation receives, with short waits.
 * @param app - the app.
 * @param options - server and sign-in values.
 * @returns the context.
 */
export function appContext(app: AppDefinition, options: ContextOptions): AppContext {
  const method = app.auth.find(item => item.id === options.method) ?? app.auth[0]
  if (method === undefined) throw new Error(`${app.id} has no sign-in method`)
  const values = options.values ?? {}
  const signal = options.signal ?? new AbortController().signal
  return {
    connection: { id: brandString<ConnectionId>('test-connection'), baseUrl: options.baseUrl, account: '' },
    http: createAppHttp({
      baseUrl: options.baseUrl, method, values: () => Promise.resolve(values), signal, timeoutMs: 5_000, maxBytes: 4_000_000,
      maxRetries: 2, maxWaitMs: 2_000, sleep: () => Promise.resolve(),
    }),
    signal,
    maxItems: options.maxItems ?? 50,
    secret: key => values[key],
  }
}

/**
 * Run one operation the way the service does: the input passes the schema first, and a change needs its preview.
 * @param app - the app.
 * @param id - operation id.
 * @param input - raw input.
 * @param context - context from {@link appContext}.
 * @returns the result with the preview of a change.
 */
export async function run(
  app: AppDefinition, id: string, input: unknown, context: AppContext,
): Promise<OperationResult & { readonly preview?: string }> {
  const operation = app.operations.find(item => item.id === id)
  if (operation === undefined) throw new Error(`${app.id} has no operation ${id}`)
  const value = operation.input.parse(input)
  const preview = operation.effect === 'read' ? undefined : operation.preview?.(value)
  if (operation.effect !== 'read' && (preview === undefined || preview === '')) throw new Error(`${id} changes something and shows no preview`)
  return { ...await operation.run(context, value), ...preview === undefined ? {} : { preview } }
}

/**
 * Read an answer as the data its operation documents, through the JSON text that is stored and sent.
 * @param view - answer of an operation.
 * @returns its data.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the test names the data type its operation documents
export function dataOf<T>(view: { readonly data: OperationResult['data'] }): T {
  return JSON.parse(JSON.stringify(view.data)) as T
}

/**
 * Run one operation as the service does for an agent on a connection limited to chosen parts: the input is checked,
 * the record is located, and the answer of a read is narrowed.
 * @param app - the app.
 * @param id - operation id.
 * @param input - raw input.
 * @param context - context from {@link appContext}.
 * @param allowed - chosen parts.
 * @returns the result an agent receives.
 */
export async function runLimited(
  app: AppDefinition, id: string, input: unknown, context: AppContext, allowed: readonly string[],
): Promise<OperationResult> {
  const operation = app.operations.find(item => item.id === id)
  if (operation === undefined) throw new Error(`${app.id} has no operation ${id}`)
  const value = operation.input.parse(input)
  checkScope(app, operation, value, allowed)
  await checkPlace(app, operation, context, value, allowed)
  const result = await operation.run(context, value)
  return operation.effect === 'read' ? filterScope(app, operation, value, result, allowed) : result
}
