/**
 * HTTP transport and failure mapping shared by the hosted media providers: timeouts, bounded retries,
 * bounded response reads, credential lookup, and secret-free typed errors.
 * @module @moonweaveai/dsh-experimental-media-cloud/http
 */

import type { Context } from '@moonweaveai/cordis'
import type { ImageMediaType } from '@moonweaveai/dsh-attachment'
import { credentialRef } from '@moonweaveai/dsh-credentials'
import { MediaError, isMediaError } from '@moonweaveai/dsh-experimental-media'
import type { z } from 'zod'
import type { TransportConfig } from './config.ts'

/** The part of `fetch` the providers use. Tests and recorded-response replays inject their own. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** Waits `ms` milliseconds, or rejects with the signal's reason when it aborts first. */
export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>

/** Reads the current value of a credential reference. Called once per provider call; nothing is cached. */
export type CredentialLookup = (ref: string) => Promise<string | undefined>

/** Same-process dependencies of a hosted provider. */
export interface CloudDeps {
  readonly fetch: FetchLike
  readonly sleep: Sleep
  readonly credentials: CredentialLookup
}

/** One HTTP request. */
export interface CloudHttpRequest {
  readonly method: 'GET' | 'POST'
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string | FormData | undefined
  /** A repeatable request (a status poll or download). Only these retry after a server error or a network failure. */
  readonly idempotent?: boolean | undefined
}

/** A fully read response. */
export interface CloudHttpResponse {
  readonly status: number
  readonly body: Uint8Array
}

/** Statuses whose request the provider rejected before doing any work, so retrying cannot bill twice. */
const SAFE_RETRY_STATUSES: readonly number[] = [429, 503]

/** Statuses a repeatable request retries. */
const IDEMPOTENT_RETRY_STATUSES: readonly number[] = [429, 500, 502, 503, 504]

/** Longest provider text copied into an error message. */
const DETAIL_LIMIT = 200

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error ? reason : new Error('The operation was aborted.', { cause: reason })
}

/**
 * Default {@link Sleep}: a timer that clears itself when the signal aborts.
 * @param ms - delay in milliseconds.
 * @param signal - cancellation.
 * @returns after the delay.
 */
export function timerSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError(signal))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Remove secrets and control characters from provider text and cut it to a short length.
 * @param text - provider text, possibly echoing a credential.
 * @param secrets - credential values to blank out.
 * @returns text that is safe to place in an error message.
 */
export function sanitizeDetail(text: string, secrets: readonly string[]): string {
  let clean = text
  for (const secret of secrets) if (secret.length > 0) clean = clean.split(secret).join('[redacted]')
  clean = clean.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim()
  return clean.length > DETAIL_LIMIT ? `${clean.slice(0, DETAIL_LIMIT)}...` : clean
}

/** What an adapter learned from an error response. */
export interface FailureDetail {
  /** Provider message, if the body had one. */
  readonly message?: string | undefined
  /** The provider refused the request under its content policy. */
  readonly refused: boolean
}

/** Who is calling, for messages that never carry a credential. */
export interface FailureContext {
  readonly provider: string
  /** Credential reference name; a name, never a value. */
  readonly credentialRef: string
  /** Credential values to blank out of provider text. */
  readonly secrets: readonly string[]
}

/**
 * The error for a request the provider refused under its content policy.
 * @param provider - provider id for the message.
 * @returns `MEDIA_PROVIDER_REFUSED` with reason `provider`; the message names no prompt text.
 */
export function providerRefusal(provider: string): MediaError {
  return new MediaError('MEDIA_PROVIDER_REFUSED', `${provider} refused this request under its content policy. Change the prompt and try again.`, 'provider')
}

/**
 * Map a failed HTTP answer to a media error.
 * @param context - provider id, credential reference and secret values.
 * @param status - HTTP status.
 * @param detail - what the adapter read from the body.
 * @returns `MEDIA_PROVIDER_REFUSED` for a content-policy refusal, `MEDIA_PROVIDER_NOT_CONFIGURED` when the credential is
 *   rejected, `MEDIA_INVALID_REQUEST` for a rejected request, and `MEDIA_PROVIDER_FAILED` otherwise.
 */
export function httpFailure(context: FailureContext, status: number, detail: FailureDetail): MediaError {
  const { provider } = context
  if (detail.refused) return providerRefusal(provider)
  if (status === 401 || status === 403) {
    return new MediaError('MEDIA_PROVIDER_NOT_CONFIGURED', `${provider} rejected the credential (HTTP ${status}). Check the key stored under ${context.credentialRef}.`)
  }
  const text = detail.message === undefined ? '' : sanitizeDetail(detail.message, context.secrets)
  const suffix = text.length === 0 ? '' : `: ${text}`
  if (status === 400 || status === 413 || status === 422) {
    return new MediaError('MEDIA_INVALID_REQUEST', `${provider} rejected the request (HTTP ${status})${suffix}`)
  }
  if (status === 429) return new MediaError('MEDIA_PROVIDER_FAILED', `${provider} is rate limiting requests (HTTP 429). Try again later.`)
  return new MediaError('MEDIA_PROVIDER_FAILED', `${provider} failed to complete the request (HTTP ${status})${suffix}`)
}

/**
 * Read the credential for one call.
 * @param provider - provider id for messages.
 * @param ref - credential reference name.
 * @param lookup - credential reader.
 * @returns the secret value.
 * @throws MediaError `MEDIA_PROVIDER_NOT_CONFIGURED` when no value is stored.
 */
export async function requireCredential(provider: string, ref: string, lookup: CredentialLookup): Promise<string> {
  const value = await lookup(ref)
  if (value === undefined || value.length === 0) {
    throw new MediaError('MEDIA_PROVIDER_NOT_CONFIGURED', `${provider} has no credential. Store a key under ${ref} in the credential store.`)
  }
  return value
}

/**
 * Parse a response body against a schema.
 * @param provider - provider id for messages.
 * @param schema - fields the adapter needs.
 * @param body - response bytes.
 * @returns the parsed value.
 * @throws MediaError `MEDIA_PROVIDER_FAILED` when the body is not JSON or lacks the fields.
 */
export function parseBody<T>(provider: string, schema: z.ZodType<T>, body: Uint8Array): T {
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder().decode(body))
  } catch (error) {
    throw new MediaError('MEDIA_PROVIDER_FAILED', `${provider} returned a response that is not JSON.`, undefined, { cause: error })
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) throw new MediaError('MEDIA_PROVIDER_FAILED', `${provider} returned a response without the expected fields.`)
  return parsed.data
}

/**
 * Parse an error body leniently: a body that does not match yields no detail.
 * @param schema - schema of the provider's error envelope.
 * @param body - response bytes.
 * @returns the parsed envelope, or `undefined`.
 */
export function parseErrorBody<T>(schema: z.ZodType<T>, body: Uint8Array): T | undefined {
  let json: unknown
  try {
    json = JSON.parse(new TextDecoder().decode(body))
  } catch (error) {
    // A non-JSON error body (a proxy page) carries no provider detail; the status alone is reported.
    void error
    return undefined
  }
  const parsed = schema.safeParse(json)
  return parsed.success ? parsed.data : undefined
}

/**
 * Decode standard base64 provider output.
 * @param provider - provider id for messages.
 * @param value - base64 text.
 * @returns the bytes.
 * @throws MediaError `MEDIA_PROVIDER_FAILED` when the text is empty.
 */
export function decodeBase64(provider: string, value: string): Uint8Array {
  const bytes = Buffer.from(value, 'base64')
  if (bytes.byteLength === 0) throw new MediaError('MEDIA_PROVIDER_FAILED', `${provider} returned an empty image.`)
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/**
 * Identify image bytes by their signature.
 * @param provider - provider id for messages.
 * @param bytes - encoded image.
 * @returns the media type.
 * @throws MediaError `MEDIA_PROVIDER_FAILED` when the signature is not PNG, JPEG, WebP or GIF.
 */
export function sniffImageType(provider: string, bytes: Uint8Array): ImageMediaType {
  const head = Buffer.from(bytes.subarray(0, 12))
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (head.subarray(0, 3).toString('ascii') === 'GIF') return 'image/gif'
  throw new MediaError('MEDIA_PROVIDER_FAILED', `${provider} returned bytes that are not a supported image.`)
}

/**
 * Split a count into request batches.
 * @param count - images wanted.
 * @param size - most images one provider request returns.
 * @returns batch sizes that sum to `count`.
 */
export function batches(count: number, size: number): number[] {
  return Array.from({ length: Math.ceil(count / size) }, (_unused, index) => Math.min(size, count - index * size))
}

type Attempt = { readonly kind: 'response'; readonly response: CloudHttpResponse } | { readonly kind: 'network'; readonly name: string }

/** Sends HTTP requests for one provider under its {@link TransportConfig}. */
export class CloudHttp {
  /**
   * @param provider - provider id for messages.
   * @param settings - timeout, retry and size limits.
   * @param deps - `fetch` and `sleep`.
   */
  constructor(
    private readonly provider: string,
    private readonly settings: TransportConfig,
    private readonly deps: Pick<CloudDeps, 'fetch' | 'sleep'>,
  ) {}

  /**
   * Send one request, retrying a rate-limited or unavailable answer.
   * @param url - absolute URL.
   * @param request - method, headers, body and repeatability.
   * @param signal - caller cancellation.
   * @returns the final status and body, whatever the status.
   * @throws MediaError `MEDIA_PROVIDER_FAILED` on a timeout, a network failure that is not retried, or an oversized body.
   * @throws the signal's reason when the caller cancels.
   */
  async send(url: string, request: CloudHttpRequest, signal: AbortSignal): Promise<CloudHttpResponse> {
    for (let attempt = 0; ; attempt += 1) {
      const outcome = await this.attempt(url, request, signal)
      const retryable = outcome.kind === 'network'
        ? request.idempotent === true
        : (request.idempotent === true ? IDEMPOTENT_RETRY_STATUSES : SAFE_RETRY_STATUSES).includes(outcome.response.status)
      if (retryable && attempt < this.settings.maxRetries) {
        await this.deps.sleep(this.settings.retryDelayMs * 2 ** attempt, signal)
        continue
      }
      if (outcome.kind === 'network') {
        throw new MediaError('MEDIA_PROVIDER_FAILED', `${this.provider} could not be reached (${outcome.name}).`)
      }
      return outcome.response
    }
  }

  private async attempt(url: string, request: CloudHttpRequest, signal: AbortSignal): Promise<Attempt> {
    const timeout = new AbortController()
    const timer = setTimeout(() => { timeout.abort() }, this.settings.timeoutMs)
    try {
      const response = await this.deps.fetch(url, {
        method: request.method,
        headers: request.headers,
        ...request.body === undefined ? {} : { body: request.body },
        signal: AbortSignal.any([signal, timeout.signal]),
      })
      return { kind: 'response', response: { status: response.status, body: await this.read(response) } }
    } catch (error) {
      signal.throwIfAborted()
      if (isMediaError(error)) throw error
      if (timeout.signal.aborted) {
        throw new MediaError('MEDIA_PROVIDER_FAILED', `${this.provider} did not answer within ${this.settings.timeoutMs} ms.`)
      }
      return { kind: 'network', name: error instanceof Error ? error.name : 'Error' }
    } finally {
      clearTimeout(timer)
    }
  }

  private async read(response: Response): Promise<Uint8Array> {
    const limit = this.settings.maxResponseBytes
    const tooLarge = (): MediaError => new MediaError('MEDIA_PROVIDER_FAILED', `${this.provider} sent a response larger than ${limit} bytes.`)
    if (Number(response.headers.get('content-length')) > limit) throw tooLarge()
    if (response.body === null) return new Uint8Array(0)
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel()
        throw tooLarge()
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks)
  }
}

/** Reads what a provider's error body says. */
export type ErrorReader = (body: Uint8Array) => FailureDetail

/** Everything one provider adds around {@link CloudHttp}: its credential and its error format. */
export class CloudClient {
  private readonly http: CloudHttp

  /**
   * @param provider - provider id for messages.
   * @param credentialRef - credential reference read at the start of every call.
   * @param settings - timeout, retry and size limits.
   * @param deps - `fetch`, `sleep` and credential lookup.
   * @param readError - reads the provider's error body.
   */
  constructor(
    private readonly provider: string,
    private readonly credentialRef: string,
    settings: TransportConfig,
    private readonly deps: CloudDeps,
    private readonly readError: ErrorReader,
  ) {
    this.http = new CloudHttp(provider, settings, deps)
  }

  /**
   * Read the credential for one provider call.
   * @returns the current secret value.
   * @throws MediaError `MEDIA_PROVIDER_NOT_CONFIGURED` when none is stored.
   */
  key(): Promise<string> {
    return requireCredential(this.provider, this.credentialRef, this.deps.credentials)
  }

  /**
   * Send a request and require a 2xx answer.
   * @param key - credential value from {@link key}, blanked out of any error text.
   * @param url - absolute URL.
   * @param request - method, headers, body and repeatability.
   * @param signal - caller cancellation.
   * @returns the response body.
   * @throws MediaError mapped by {@link httpFailure} for a non-2xx answer.
   */
  async fetchOk(key: string, url: string, request: CloudHttpRequest, signal: AbortSignal): Promise<Uint8Array> {
    const response = await this.http.send(url, request, signal)
    if (response.status >= 200 && response.status < 300) return response.body
    const context = { provider: this.provider, credentialRef: this.credentialRef, secrets: [key] }
    throw httpFailure(context, response.status, this.readError(response.body))
  }
}

/**
 * Credential and network dependencies for a plugin running in a Cordis context.
 * @param ctx - context with `credentials`.
 * @returns the global `fetch`, a timer sleep, and a lookup that reads `ctx.credentials` on every call.
 */
export function contextDeps(ctx: Context): CloudDeps {
  return {
    fetch: (url, init) => globalThis.fetch(url, init),
    sleep: timerSleep,
    credentials: async ref => (await ctx.credentials.resolve(credentialRef(ref)))?.value,
  }
}
