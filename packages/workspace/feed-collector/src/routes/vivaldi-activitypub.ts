/** Public Vivaldi Social author posts when its federation documents require signed fetches. */
import type { ParsedFeedItem } from '../types.ts'

const ORIGIN = 'https://social.vivaldi.net'
const ACTOR_PATH = /^\/users\/([A-Za-z0-9_]{1,64})$/
const ID = /^[1-9][0-9]{0,24}$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function preview(value: string): string | undefined {
  return value.slice(0, 4096).replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim() || undefined
}

function authorPost(value: unknown, actor: URL, accountId?: string): ParsedFeedItem | undefined {
  const name = ACTOR_PATH.exec(actor.pathname)?.[1]
  const post = record(value)
  if (typeof post.id !== 'string' || !ID.test(post.id) || !['public', 'unlisted', 'private', 'direct'].includes(String(post.visibility))) {
    throw new Error('Invalid Vivaldi Social status')
  }
  if (post.reblog || post.visibility !== 'public') return undefined
  const publisher = record(post.account)
  const uri = typeof post.id === 'string' && ID.test(post.id) ? `${actor.href}/statuses/${post.id}` : undefined
  const url = typeof post.url === 'string' ? URL.parse(post.url) : undefined
  if (!uri || post.uri !== uri || typeof publisher.id !== 'string' || !ID.test(publisher.id)
    || accountId !== undefined && publisher.id !== accountId || publisher.uri !== actor.href
    || !url || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash
    || url.pathname !== `/@${name}/${post.id}` || typeof post.content !== 'string') {
    throw new Error('Vivaldi Social post does not belong to the selected author')
  }
  const warning = typeof post.spoiler_text === 'string' ? preview(post.spoiler_text) : undefined
  const content = post.sensitive === true || warning ? undefined : preview(post.content)
  const publishedAt = typeof post.created_at === 'string' ? post.created_at : undefined
  return {
    id: uri, title: warning ?? content ?? url.href, url: url.href, ...(publishedAt && { publishedAt }),
    ...(content && { content: { text: post.content, format: 'html' } }),
  }
}

/** Resolve one exact Vivaldi federation object through its public status API.
 * @param object - Selected ActivityPub object URI.
 * @returns Same-origin native endpoint, or undefined for another object form.
 */
export function vivaldiObjectEndpoint(object: URL): URL | undefined {
  const id = /^\/users\/[A-Za-z0-9_]{1,64}\/statuses\/([1-9][0-9]{0,24})$/.exec(object.pathname)?.[1]
  if (object.origin === ORIGIN && id && !object.username && !object.password && !object.search && !object.hash) {
    return new URL(`/api/v1/statuses/${id}`, object)
  }
}

/** Decode one native status only when its object and author match the selected federation URI.
 * @param body - Native status JSON.
 * @param object - Exact selected ActivityPub object URI.
 * @returns Matching public post, or undefined for a restricted or different object.
 */
export function vivaldiPublicObject(body: string, object: URL): ParsedFeedItem | undefined {
  if (!vivaldiObjectEndpoint(object)) return undefined
  const actor = new URL(object.href.slice(0, object.href.lastIndexOf('/statuses/')))
  const item = authorPost(JSON.parse(body), actor)
  return item?.id === object.href ? item : undefined
}

/** Read the selected Vivaldi actor through the instance's anonymous Mastodon account API.
 * @param actor - Selected federation actor URL.
 * @param get - Pinned same-origin transport; HTTP and body failures reject.
 * @returns One native author-post page, or undefined when this reader does not own the actor URL.
 * @throws When the provider identity or post response differs from the selected author.
 */
export async function vivaldiPublicActor(actor: URL, get: (url: URL) => Promise<string>): Promise<readonly ParsedFeedItem[] | undefined> {
  const name = ACTOR_PATH.exec(actor.pathname)?.[1]
  if (actor.origin !== ORIGIN || !name || actor.username || actor.password || actor.search || actor.hash) return undefined
  const lookup = new URL('/api/v1/accounts/lookup', actor)
  lookup.searchParams.set('acct', name)
  const account = record(JSON.parse(await get(lookup)))
  if (typeof account.id !== 'string' || !ID.test(account.id) || account.uri !== actor.href
    || account.username !== name || account.acct !== name || account.suspended === true) {
    throw new Error('Vivaldi Social returned a different author')
  }
  const accountId = account.id
  const endpoint = new URL(`/api/v1/accounts/${accountId}/statuses`, actor)
  endpoint.search = new URLSearchParams({ limit: '30', exclude_reblogs: 'true' }).toString()
  const response: unknown = JSON.parse(await get(endpoint))
  if (!Array.isArray(response) || response.length > 30) throw new Error('Invalid Vivaldi Social author posts')
  const seen = new Set<string>()
  return response.flatMap((entry) => {
    const item = authorPost(entry, actor, accountId)
    if (!item || seen.has(item.id)) return []
    seen.add(item.id)
    return [item]
  })
}
