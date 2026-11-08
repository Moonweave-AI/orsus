/** WordPress.com's authenticated Reader Following timeline. */
import { invalidWorkspaceResponse, workspaceItem, workspaceRequest, workspaceRows, workspaceUrl } from './workspace-request.mjs'

const API = 'https://public-api.wordpress.com/rest/v1.1'
const PAGE_SIZE = 20

function identifier(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value)) return value
}

/** Confirm the authorization grants Reader and basic user access only.
 * @param payload - WordPress.com OAuth token response.
 */
export function requireWordPressReaderGrant(payload) {
  const scope = payload?.scope === undefined ? 'read users' : payload.scope
  const granted = new Set(typeof scope === 'string' ? scope.trim().split(/[ ,]+/) : [])
  if (granted.size !== 2 || !granted.has('read') || !granted.has('users')
    || typeof payload.token_type !== 'string' || payload.token_type.toLowerCase() !== 'bearer') throw new Response(null, { status: 403 })
}

/** Verify a WordPress.com account using its documented identity endpoint.
 * @param token - Connected Reader grant.
 * @param upstream - Redirect-blocking broker transport.
 * @returns Stable account ID and display name.
 */
export async function wordpressReaderProfile(token, upstream) {
  const get = workspaceRequest(token, upstream)
  const profile = await get(workspaceUrl(API + '/me', { fields: 'ID,username,display_name' }))
  const id = identifier(profile?.ID)
  const name = profile?.username || profile?.display_name
  if (!id || typeof name !== 'string' || !name.trim()) throw invalidWorkspaceResponse()
  return { id, name: name.trim().slice(0, 128) }
}

/** Read actual recent posts from the connected user's followed blogs.
 * @param token - Connected Reader grant.
 * @param upstream - Redirect-blocking broker transport.
 * @returns One bounded page in native order with source-supplied article bodies.
 */
export async function readWordPressFollowing(token, upstream) {
  const get = workspaceRequest(token, upstream)
  const page = await get(workspaceUrl(API + '/read/following/', { number: String(PAGE_SIZE), fields: 'posts' }))
  const items = new Map()
  for (const post of workspaceRows(page?.posts, PAGE_SIZE)) {
    const site = identifier(post?.site_ID)
    const postId = identifier(post?.ID)
    const global = typeof post?.global_ID === 'string' && /^[a-f0-9]{32}$/i.test(post.global_ID) ? post.global_ID.toLowerCase() : undefined
    if ((!site || !postId) && !global) throw invalidWorkspaceResponse()
    const key = site && postId ? `wordpress:${site}:${postId}` : `wordpress:reader:${global}`
    if (!items.has(key)) items.set(key, workspaceItem(key, post.title || '(Untitled post)', post.URL, post.date, post.content, 'html'))
  }
  return [...items.values()]
}
