/**
 * The `http` executor. An empty host allowlist denies every request. Credentials are attached only when configured.
 * @module @moonweaveai/cantilune-experimental-automations/http-call
 */

import type { ExternalAction, ExternalContext, ExternalExecutor } from './types.ts'

/** Deployment settings for outbound HTTP actions. */
export interface HttpCallOptions {
  /** Exact hostnames (or `'*'` when explicitly enabled by user config) that may be called. An empty list denies every host. */
  readonly allowedHosts: readonly string[] | (() => readonly string[])
  /** Seconds before the request is aborted. */
  readonly timeoutSeconds: number
  /** Largest request or response body, in bytes. */
  readonly maxBodyBytes: number
  /** Credential reference whose value is sent as a bearer token. Empty sends no credential. */
  readonly credentialRef: string
  /**
   * HTTP implementation. The plugin passes the Host's `fetch`.
   * @param input - the validated URL.
   * @param init - request options, including the abort signal.
   * @returns the response.
   */
  readonly fetch: (input: URL, init: RequestInit) => Promise<Response>
  /**
   * Resolve the configured credential. Returns undefined when the secret is absent.
   * @param ref - credential reference from config.
   * @returns the secret, or undefined.
   */
  readonly resolveCredential: (ref: string) => Promise<string | undefined>
}

function isJsonBody(body: string): boolean {
  const trimmed = body.trim()
  if (trimmed === '' || (trimmed[0] !== '{' && trimmed[0] !== '[')) return false
  try {
    JSON.parse(trimmed)
    return true
  } catch (error: unknown) {
    void error
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parseHttpUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch (error: unknown) {
    void error
    throw new Error('the HTTP URL is not valid')
  }
  if (url.username !== '' || url.password !== '') throw new Error('the HTTP URL must not embed credentials')
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('the HTTP URL must use http or https')
  return url
}

function aborted(): Error {
  return new Error('the HTTP call was aborted; the remote outcome is uncertain')
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'AbortError')
}

async function readLimited(response: Response, maxBodyBytes: number): Promise<string> {
  const declared = response.headers.get('content-length')
  if (declared !== null && Number(declared) > maxBodyBytes) {
    await response.body?.cancel()
    throw new Error('the response body exceeds the configured limit')
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
      if (total > maxBodyBytes) {
        await reader.cancel()
        throw new Error('the response body exceeds the configured limit')
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function executeHttpCall(
  action: ExternalAction,
  context: ExternalContext,
  options: HttpCallOptions,
): Promise<string> {
  if (action.kind !== 'http') throw new Error(`expected an http action, received '${action.kind}'`)
  if (context.signal.aborted) throw aborted()
  const url = parseHttpUrl(action.url)
  const rawHosts = typeof options.allowedHosts === 'function' ? options.allowedHosts() : options.allowedHosts
  const hosts = new Set(rawHosts.map(host => host.trim().toLowerCase()).filter(host => host !== ''))
  if (!hosts.has('*') && !hosts.has(url.hostname.toLowerCase())) throw new Error(`host '${url.hostname}' is not on the HTTP allowlist`)
  const headers: Record<string, string> = { accept: 'application/json, text/plain;q=0.9' }
  if (action.body !== undefined) {
    headers['content-type'] = isJsonBody(action.body) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8'
    if (Buffer.byteLength(action.body) > options.maxBodyBytes) throw new Error('the request body exceeds the configured limit')
  }
  if (options.credentialRef !== '') {
    const secret = await options.resolveCredential(options.credentialRef)
    if (secret === undefined || secret.length === 0) throw new Error('the configured HTTP credential is not available')
    headers['authorization'] = `Bearer ${secret}`
  }
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(options.timeoutSeconds * 1000)])
  let response: Response
  try {
    response = await options.fetch(url, {
      method: action.method,
      headers,
      ...(action.body === undefined ? {} : { body: action.body }),
      redirect: 'error',
      signal,
    })
  } catch (error: unknown) {
    if (isAbort(error, context.signal)) throw aborted()
    if (error instanceof Error) throw error
    throw new Error('the HTTP call failed')
  }
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- the signal can abort while the call is awaited.
  if (context.signal.aborted) throw aborted()
  const text = await readLimited(response, options.maxBodyBytes)
  if (!response.ok) throw new Error(`the endpoint answered HTTP ${response.status}: ${text.slice(0, 200)}`)
  return `HTTP ${response.status} ${text}`.slice(0, 500)
}

/**
 * Build the executor the plugin registers for `http`.
 * @param options - allowlist, limits, and the Host fetch and credential lookup.
 * @returns the executor.
 */
export function createHttpExecutor(options: HttpCallOptions): ExternalExecutor {
  return {
    run(action, context) {
      return executeHttpCall(action, context, options)
    },
  }
}

/**
 * Read a credential secret from `ctx.credentials` without caching it.
 * @param value - the current `ctx.credentials` value.
 * @param ref - credential reference from config.
 * @returns the secret, or undefined when the service or the secret is absent.
 */
export async function resolveConfiguredCredential(value: unknown, ref: string): Promise<string | undefined> {
  if (!isRecord(value) || typeof value.resolve !== 'function') return undefined
  const resolve = value.resolve
  const resolved: unknown = await resolve.call(value, ref)
  if (!isRecord(resolved) || typeof resolved.value !== 'string' || resolved.value.length === 0) return undefined
  return resolved.value
}
