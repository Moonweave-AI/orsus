/** Source ordering and safe failure classification shared by providers that download speech model files. */
import { deadline, TimeoutReason } from '@moonweaveai/orsus-timeout'
import type { SpeechDownloadFailure } from './types.ts'

const FAILURE_CODES: readonly [SpeechDownloadFailure['reason'], RegExp][] = [
  ['dns', /^(ENOTFOUND|EAI_AGAIN)$/],
  ['timeout', /^(ETIMEDOUT|ERR_SOCKET_CONNECTION_TIMEOUT|UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT)$/],
  ['certificate', /^(CERT_[A-Z_]+|ERR_TLS_CERT_ALTNAME_INVALID|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)$/],
  ['storage', /^(ENOSPC|EDQUOT|EACCES|EPERM|EROFS)$/],
  ['network', /^(ECONNREFUSED|ECONNRESET|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_SOCKET)$/],
]

/**
 * Inspect native fetch causes, including aggregate connection attempts, without publishing their messages.
 * @param failure - error received from the network or filesystem.
 * @returns an actionable category and recognized diagnostic code, or a generic failure.
 */
export function classifyDownloadFailure(failure: unknown): Pick<SpeechDownloadFailure, 'reason' | 'code'> {
  const pending: unknown[] = [failure], visited = new Set<Error>()
  let reason: SpeechDownloadFailure['reason'] = 'unknown'
  while (pending.length > 0) {
    const error = pending.shift()
    if (!(error instanceof Error) || visited.has(error)) continue
    visited.add(error)
    if (error instanceof TimeoutReason || error.name === 'TimeoutError') return { reason: 'timeout' }
    if ('code' in error && typeof error.code === 'string') {
      for (const [kind, pattern] of FAILURE_CODES) if (pattern.test(error.code)) return { reason: kind, code: error.code }
    }
    if (error instanceof TypeError && error.message === 'fetch failed') reason = 'network'
    pending.push(error.cause)
    if (error instanceof AggregateError) {
      const causes: readonly unknown[] = error.errors
      pending.push(...causes)
    }
  }
  return { reason }
}

/**
 * Probe mirrored copies of one file with HEAD and put the first 2xx source first, keeping the rest as fallbacks.
 * All probes settle before returning; if every probe fails, the configured order is preserved.
 * @param assetUrl - upstream file URL whose pathname every origin mirrors.
 * @param origins - nonempty candidate origins.
 * @param timeoutMs - maximum probe duration, including redirects.
 * @param signal - preparation cancellation or deadline.
 * @param timeoutCode - caller-owned code of the probe deadline.
 * @returns deduplicated download URLs; a single source is returned without a probe.
 */
export async function orderSourceUrls(assetUrl: string, origins: readonly string[], timeoutMs: number,
  signal: AbortSignal, timeoutCode: string): Promise<string[]> {
  signal.throwIfAborted()
  const path = new URL(assetUrl).pathname
  const urls = [...new Set(origins.map(origin => new URL(path, origin).href))]
  if (urls.length === 1) return urls
  const finished = new AbortController()
  using timeout = deadline(signal, timeoutMs, timeoutCode)
  const probing = AbortSignal.any([timeout.signal, finished.signal])
  const requests = urls.map(async url => ({ url, response: await fetch(url, { method: 'HEAD', signal: probing }) }))
  let preferred: string | undefined
  try {
    preferred = await Promise.any(requests.map(async (request) => {
      const { url, response } = await request
      if (!response.ok) throw new Error(`Model source probe returned HTTP ${response.status}`)
      return url
    }))
  } catch (_unavailableSources) {
    // Downloads can still work when an origin refuses HEAD or exceeds the probe deadline.
  } finally {
    finished.abort()
    const settled = await Promise.allSettled(requests)
    await Promise.allSettled(settled.map(async (result) => {
      if (result.status === 'fulfilled') await result.value.response.body?.cancel()
    }))
  }
  signal.throwIfAborted()
  return preferred === undefined ? urls : [preferred, ...urls.filter(url => url !== preferred)]
}
