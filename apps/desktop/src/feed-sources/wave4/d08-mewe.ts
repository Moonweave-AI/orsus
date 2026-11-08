/** MeWe account recommendations, following, selected groups and creator posts. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor } from '../../feed-descriptor.ts'
import { json, list, record, text } from './d01-transport.ts'

const MEWE = 'https://mewe.com'
const HOME = `${MEWE}/myworld`
const OBJECT_ID = '[A-Fa-f0-9]{24}'
const ID = new RegExp(`^${OBJECT_ID}$`)
const ITEM_LIMIT = 20

const MEWE_ACTOR: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    return page.evaluate(async (origin) => {
      if (location.origin !== origin) throw new Error('MeWe account page changed')
      const response = await fetch('/api/v2/me/info', {
        credentials: 'same-origin', redirect: 'error', headers: { accept: 'application/json' },
      })
      if (response.status === 401) return null
      if (!response.ok) throw new Error('MeWe account identity unavailable')
      const result: unknown = await response.json()
      const id: unknown = result && typeof result === 'object' && 'id' in result ? result.id : undefined
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) throw new Error('Invalid MeWe account identity')
      return id.toLowerCase()
    }, MEWE)
  },
}

type MeWeScope =
  | { kind: 'discover' | 'following'; path: string }
  | { kind: 'group' | 'account'; path: (id: string) => string }

function meweFeed(scope: MeWeScope): FeedCommand {
  const input: FeedCommand['input'] = scope.kind === 'group' || scope.kind === 'account'
    ? { kind: scope.kind === 'group' ? 'community' : 'account', argument: 'id', pattern: OBJECT_ID }
    : undefined
  return {
    driver: 'local', browser: true, authentication: 'required', origin: HOME, authPage: MEWE_ACTOR, args: {},
    ...(input && { input, parameters: [{ name: 'id', required: true }] }),
    async read({ args, sessionFetch }) {
      const target = input ? text(args.id).toLowerCase() : ''
      if (input && !ID.test(target)) throw new Error('Invalid MeWe resource')
      const endpoint = new URL(typeof scope.path === 'string' ? scope.path : scope.path(target), MEWE)
      endpoint.searchParams.set('limit', String(ITEM_LIMIT))
      const result = await json(sessionFetch, endpoint, 'MeWe feed', { headers: { accept: 'application/json' } })
      if (result.authenticated === false) throw new FeedAuthRequiredError()
      const entries = list(result.feed, 'MeWe feed')
      const pages = new Map<string, string>()
      for (const value of Array.isArray(result.pages) ? result.pages : []) {
        const page = record(value)
        const publicId = text(page.publicLinkId)
        if (ID.test(text(page.id)) && /^[A-Za-z0-9._-]{1,100}$/.test(publicId)) pages.set(text(page.id), publicId)
      }
      const rows = new Map<string, { id: string; title: string; url: string; publishedAt?: string; content?: string }>()
      for (const value of entries) {
        const post = record(value)
        const id = text(post.postItemId)
        if (!ID.test(id) || rows.has(id)) continue
        const group = text(post.groupId).toLowerCase()
        const page = text(post.pageId)
        const event = text(post.eventId)
        const owner = record(post.owner)
        const author = (text(post.userId) || text(owner.id)).toLowerCase()
        if ((scope.kind === 'group' && group !== target) || (scope.kind === 'account' && (author !== target || page))
          || (scope.kind === 'following' && ((group && group !== 'contacts') || page || event))) continue
        const url = new URL(`/post/show/${id}`, MEWE)
        if (page) {
          const publicId = pages.get(page)
          if (!publicId) continue
          url.searchParams.set('ppId', publicId)
        } else if (event && ID.test(event)) url.searchParams.set('eventId', event)
        else if (group && ID.test(group)) url.searchParams.set('groupId', group)
        const content = text(post.text)
        const ownerName = [text(owner.firstName), text(owner.lastName)].filter(Boolean).join(' ')
        const title = (content.split(/\r?\n/, 1)[0] || ownerName).slice(0, 512)
        if (!title) continue
        const timestamp = text(post.createdAt)
        const publishedAt = /^\d{4}-\d{2}-\d{2}T/.test(timestamp) && Number.isFinite(Date.parse(timestamp)) ? timestamp : undefined
        rows.set(id, { id, title, url: url.href, ...(content && { content }), ...(publishedAt && { publishedAt }) })
        if (rows.size === ITEM_LIMIT) break
      }
      if (entries.length && !rows.size) throw new Error('No posts from the selected MeWe feed')
      return [...rows.values()]
    },
  }
}

/** MeWe's account-visible post collections. */
export const meweAccount = defineFeedSource('MeWe', MEWE, {
  F1: meweFeed({ kind: 'discover', path: '/api/v2/home/onefeed/discover' }),
  F2: meweFeed({ kind: 'following', path: '/api/v2/home/following/feed' }),
  F3: meweFeed({ kind: 'group', path: id => `/api/v3/group/${id}/postsfeed` }),
  F5: meweFeed({ kind: 'account', path: id => `/api/v2/home/user/${id}/postsfeed` }),
}, { loginUrl: `${MEWE}/login` })
