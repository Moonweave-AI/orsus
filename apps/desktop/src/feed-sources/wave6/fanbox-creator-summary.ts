/** Public Fanbox creator reads shared by history and detail operations. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.fanbox.cc'
const API = 'https://api.fanbox.cc'
const CREATOR = /^[a-z0-9][a-z0-9-]{0,40}$/
const USER = /^[1-9][0-9]{0,19}$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

/** Normalize one native creator profile.
 * @param value - Creator returned by the Fanbox API.
 * @returns Stable creator identity and profile summary, or undefined for malformed fields.
 */
export function fanboxCreatorSummary(value: unknown): ParsedFeedItem | undefined {
  const creator = record(value)
  const user = record(creator?.user)
  const id = user?.userId
  const slug = creator?.creatorId
  const title = typeof user?.name === 'string' ? user.name.trim() : ''
  if (typeof id !== 'string' || !USER.test(id) || typeof slug !== 'string' || !CREATOR.test(slug) || !title) return undefined
  const description = typeof creator?.description === 'string' ? creator.description.trim() : ''
  return { id: `creator:${id}`, title, url: `https://${slug}.fanbox.cc/`, ...(description && { summary: description }) }
}

/** Read one public creator endpoint with the first-party Origin required by Fanbox.
 * @param fetcher - Guarded public fetch.
 * @param method - Native creator read operation.
 * @param params - Explicit creator identifiers.
 * @returns The native response body; rejects HTTP and API failures.
 */
export async function fanboxCreatorRequest(fetcher: typeof fetch, method: 'creator.listByIds' | 'creator.get', params: URLSearchParams): Promise<unknown> {
  const response = await fetcher(`${API}/${method}?${params}`, {
    headers: { accept: 'application/json', Origin: ORIGIN, 'user-agent': DEFAULT_USER_AGENT },
  })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Fanbox creator read returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (!payload || payload.error !== undefined || !Object.hasOwn(payload, 'body')) throw new Error('Invalid Fanbox creator response')
  return payload.body
}
