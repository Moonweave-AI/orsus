/** Validated read-only requests shared by the group d02 native providers. */
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'

/** One normalized provider record before Desktop output limits. */
export interface D02Item {
  id: string
  title: string
  url?: string
  summary?: string
  content?: string | { text: string; format: 'text' | 'html' }
  publishedAt?: string
}

/** @param value - Provider JSON value.
 * @returns Its named fields when it is an object.
 */
export function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

/** @param value - Provider title, text or metadata value.
 * @returns Trimmed nonempty text.
 */
export function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

/** @param value - Provider ID carried as an integer or a decimal string.
 * @returns The exact decimal ID.
 */
export function numericId(value: unknown): string | undefined {
  const key = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof key === 'string' && /^[1-9]\d{0,19}$/.test(key) ? key : undefined
}

/** @param value - Provider-supplied link.
 * @param origin - Exact HTTPS origin for this operation.
 * @returns A same-origin URL with no embedded credentials.
 */
export function fixedUrl(value: unknown, origin: string): URL | undefined {
  const parsed = typeof value === 'string' && value.length <= 2048 ? URL.parse(value, origin) : undefined
  return parsed?.origin === origin && !parsed.username && !parsed.password ? parsed : undefined
}

/** @param context - The Desktop local reader context.
 * @returns Browser-scoped transport using the retained provider session.
 */
export function browserFetch(context: Parameters<LocalFeedReader>[0]): typeof fetch {
  if (!context.sessionFetch) throw new Error('Browser session transport is unavailable')
  return context.sessionFetch
}

/** @param fetcher - Guarded provider transport.
 * @param url - Fixed provider request URL.
 * @returns The untrusted decoded JSON for the owning provider to validate.
 */
export async function responseJson(fetcher: typeof fetch, url: URL): Promise<unknown> {
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Forum API returned HTTP ${response.status}`)
  return response.json()
}

/** @param origin - Exact permitted HTTPS origin.
 * @param kind - Remote operation input.
 * @param read - Provider-specific read implementation.
 * @param requests - Maximum HTTP request count.
 * @returns An anonymous command for an explicit public query or item.
 */
export function publicOperation(origin: string, kind: 'query' | 'url', read: LocalFeedReader, requests = 1): Extract<FeedCommand, { driver: 'local' }> {
  return {
    driver: 'local', browser: false, args: {}, networkOrigins: [origin], maxRequests: requests,
    input: { kind, argument: 'resource', pattern: kind === 'url' ? 'https?://[^\\s]{1,2000}' : '[^\\r\\n]{1,200}' },
    parameters: [{ name: 'resource', required: true }], read,
  }
}
