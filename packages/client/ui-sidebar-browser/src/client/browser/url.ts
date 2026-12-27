/** Address parsing for the Sidebar browser's HTTP(S) allowlist. */
import { isLoopbackHostname } from '../../types.ts'

/** Maximum accepted address length; this bounds persisted navigation state. */
export const MAX_BROWSER_URL_LENGTH = 16 * 1024

/** A normalized Browser navigation target. */
export type BrowserTarget =
  | { readonly kind: 'https'; readonly url: string; readonly title: string; readonly icon?: string }
  | { readonly kind: 'http'; readonly url: string; readonly title: string; readonly icon?: string }

/** Why an address was refused before navigation. */
export type BrowserAddressFailure = 'empty' | 'invalid' | 'protocol' | 'credentials' | 'application-origin'

/** Result of parsing an address-bar value. */
export type BrowserAddressResult =
  | { readonly ok: true; readonly target: BrowserTarget }
  | { readonly ok: false; readonly reason: BrowserAddressFailure }

/**
 * Parse one address-bar value into the fixed protocol allowlist.
 * @param input - user or typed-open input.
 * @param applicationOrigin - current Orsus document origin, blocked for HTTPS.
 * @param searchUrl - address the encoded words are appended to when the value is not an address.
 * @returns a canonical target or the refusal reason.
 */
export function parseBrowserAddress(input: string, applicationOrigin?: string, searchUrl?: string): BrowserAddressResult {
  const trimmed = input.trim()
  if (trimmed === '') return { ok: false, reason: 'empty' }
  if (trimmed.length > MAX_BROWSER_URL_LENGTH) return { ok: false, reason: 'invalid' }
  const explicitScheme = /^[A-Za-z][A-Za-z\d+.-]*:(?!\d+(?:[/?#]|$))/u.test(trimmed)
  // Words, not an address: whitespace, or a single name that is neither `localhost` nor a `host:port`.
  const words = searchUrl !== undefined && !explicitScheme
    && (/\s/u.test(trimmed) || !/^(?:localhost\b|\[|[^/?#]*[.:])/u.test(trimmed))
  // Development servers on this computer rarely serve TLS.
  const scheme = /^(?:localhost|(?:[^/?#.]+\.)+localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/iu.test(trimmed)
    ? 'http' : 'https'
  const candidate = words ? `${searchUrl}${encodeURIComponent(trimmed)}` : explicitScheme ? trimmed : `${scheme}://${trimmed}`
  let url: URL
  try { url = new URL(candidate) } catch { return { ok: false, reason: 'invalid' } }
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'credentials' }
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    if (applicationOrigin !== undefined && applicationOrigin !== 'null') {
      try {
        const application = new URL(applicationOrigin)
        // Every loopback name reaches the same local server.
        if (url.origin === application.origin
            || (isLoopbackHostname(url.hostname) && isLoopbackHostname(application.hostname) && url.port === application.port)) {
          return { ok: false, reason: 'application-origin' }
        }
      } catch {
        // An unavailable application origin cannot grant access to a target.
      }
    }
    return { ok: true, target: { kind: url.protocol === 'https:' ? 'https' : 'http', url: url.href, title: url.hostname } }
  }
  return { ok: false, reason: 'protocol' }
}
