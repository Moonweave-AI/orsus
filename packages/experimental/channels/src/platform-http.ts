/**
 * Outbound helpers shared by the adapters that call a platform HTTP API: credential lookup and one bounded request
 * whose failure never carries the request URL or headers.
 * @module @moonweaveai/cantilune-experimental-channels/platform-http
 */

import type CredentialProvider from '@moonweaveai/cantilune-credentials'
import type { CredentialRef } from '@moonweaveai/cantilune-credentials'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { ChannelError } from './errors.ts'
import type { ChannelHttpClient, ChannelHttpRequest, ChannelHttpResponse } from './types.ts'

/** The part of the credential provider that adapters use. */
export type CredentialSource = Pick<CredentialProvider, 'resolve'>

/**
 * Read one credential for a single call.
 * @param credentials - credential lookup.
 * @param ref - configured credential reference.
 * @returns the credential value; the caller must not store or log it.
 * @throws ChannelError with `CHANNEL_CREDENTIAL_UNAVAILABLE` when the reference resolves to nothing.
 */
export async function requireCredential(credentials: CredentialSource, ref: CredentialRef): Promise<string> {
  const credential = await credentials.resolve(ref)
  if (credential === undefined) {
    throw new ChannelError(`credential '${ref}' is unavailable`, 'CHANNEL_CREDENTIAL_UNAVAILABLE')
  }
  return credential.value
}

/** Dependencies of {@link requestPlatform}. */
export interface PlatformRequestOptions {
  /** Sends the request. */
  readonly http: ChannelHttpClient
  /** Time source for the request timeout. */
  readonly clock: Clock
  /** Milliseconds before the request is aborted. */
  readonly timeoutMs: number
  /** Fixed text of the error raised when the transport fails; it names the operation and nothing else. */
  readonly failure: string
}

/**
 * Send one request and abort it after the timeout or when the caller aborts.
 * @param options - client, clock, timeout, and failure text.
 * @param request - the request; its URL and headers can carry secrets.
 * @param signal - aborts the request.
 * @returns the status and body text.
 * @throws ChannelError with `CHANNEL_SEND_FAILED` and no cause when the transport fails or times out.
 */
export async function requestPlatform(
  options: PlatformRequestOptions,
  request: ChannelHttpRequest,
  signal: AbortSignal,
): Promise<ChannelHttpResponse> {
  const timeout = new AbortController()
  const timer = options.clock.setTimeout(() => { timeout.abort() }, options.timeoutMs)
  try {
    return await options.http(request, AbortSignal.any([signal, timeout.signal]))
  } catch {
    // The cause is dropped on purpose: a transport error can name the request URL, which carries a secret.
    throw new ChannelError(options.failure, 'CHANNEL_SEND_FAILED')
  } finally {
    options.clock.clearTimeout(timer)
  }
}
