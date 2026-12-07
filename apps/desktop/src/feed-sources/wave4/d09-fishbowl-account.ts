/** Fishbowl recommendations, posts in a joined Bowl, and the connected member’s own posts. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { list, record, text } from './d01-transport.ts'

const WEB = 'https://www.fishbowlapp.com'
const API = 'https://api.fishbowlapp.com'
const ROOT = `${API}/v4`
const OWN_POSTS = `${WEB}/fb/me/posts`
const ID = /^[0-9a-f]{24}$/u
const BOWL = String.raw`(?:https://www\.fishbowlapp\.com/bowl/)?([a-z0-9][a-z0-9-]{0,79})/?`
const SELECTION = new RegExp(`^${BOWL}$`, 'u')
const PAGE_SIZE = 20

const USERNAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/u
const PROFILE = String.raw`https://www\.fishbowlapp\.com/fb/me/posts/?`
const AUTHOR = new RegExp(`^${PROFILE}$`, 'u')

const fishbowlActor: FeedPageActor = {
  url: OWN_POSTS,
  startup: {
    url: `${ROOT}/user/newSession`,
    method: 'POST',
    verificationRequests: 2,
    actor: (body) => {
      const { user } = record(body)
      if (user === null) return null
      const id = text(record(user)._id)
      if (!ID.test(id)) throw new FeedUnavailableError('Fishbowl did not return an account identity')
      return id
    },
  },
  async verifyActor(page, actor, sessionFetch) {
    const ownPage = await page.evaluate(expected => location.href === expected || location.href === expected + '/', OWN_POSTS)
    if (!ownPage || !actor || !ID.test(actor) || !sessionFetch) return null
    await requireViewer(sessionFetch, actor)
    return actor
  },
}

async function readJson(fetcher: typeof fetch, url: URL): Promise<unknown> {
  if (url.origin !== API || url.username || url.password || !url.pathname.startsWith('/v4/')) {
    throw new Error('Unexpected Fishbowl API address')
  }
  const response = await fetcher(url, {
    credentials: 'include', redirect: 'error',
    headers: { accept: 'application/json', 'x-fishbowl-cookie-auth': 'true' },
  })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Fishbowl returned HTTP ${response.status}`)
  return response.json()
}

async function requireViewer(fetcher: typeof fetch, id: string): Promise<void> {
  const profile = record(await readJson(fetcher, new URL(`${ROOT}/users/${id}/profile`)))
  const username = text(profile.username)
  if (profile._id !== id || !USERNAME.test(username)) throw new FeedAuthRequiredError()
  const target = new URL(`${ROOT}/user/search`)
  target.search = new URLSearchParams({ includeSelf: 'true', q: username }).toString()
  const actors = list(await readJson(fetcher, target), 'Fishbowl current user').map(record)
    .filter(user => user.isCurrentUser === true)
  if (actors.length !== 1 || actors[0]?._id !== id) throw new FeedAuthRequiredError()
}

function posts(
  page: readonly unknown[], scope: { bowl?: string; actor?: string },
): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  for (const value of page) {
    const post = record(value)
    const id = text(post._id)
    if (!ID.test(id) || scope.bowl && post.feedId !== scope.bowl || scope.actor && post.userId !== scope.actor) {
      throw new Error('Fishbowl returned a post outside the selected feed')
    }
    if (post.messageType === 5) continue
    const body = text(post.text)
    if (!body) continue
    const date = text(post.date)
    const publishedAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(date) && Number.isFinite(Date.parse(date)) ? date : undefined
    if (!items.has(id)) items.set(id, {
      id, url: `${WEB}/post/${id}`, title: body.replace(/\r?\n[\s\S]*$/u, '').slice(0, 180),
      ...(publishedAt && { publishedAt }), content: { format: 'text', text: body },
    })
  }
  return [...items.values()]
}

async function requireMembership(fetcher: typeof fetch, bowl: string): Promise<void> {
  const roster = list(await readJson(fetcher, new URL(`${ROOT}/user/currentFeeds`)), 'Fishbowl joined Bowls')
  if (!roster.some((value) => {
    const entry = record(value)
    return entry._id === bowl && entry.isJoined === true && entry.pendingJoinRequest !== true && entry._isBlocked !== true
  })) throw new Error('The current account has not joined that Fishbowl Bowl')
}

async function selectedBowl(fetcher: typeof fetch, input: unknown): Promise<string> {
  const selection = SELECTION.exec(text(input))?.[1]
  if (!selection) throw new Error('Select a Fishbowl Bowl')
  const selected = new URL(`${ROOT}/feed/${selection}`)
  selected.search = new URLSearchParams({ v: '2', addNetworkingImages: 'true' }).toString()
  const result = record(await readJson(fetcher, selected))
  const bowl = text(result._id)
  if (!ID.test(bowl) || text(result.handleUrl) !== selection) throw new Error('Fishbowl returned a different Bowl')
  return bowl
}

async function pagedPosts(fetcher: typeof fetch, scope: { bowl: string } | { actor: string }) {
  const path = 'bowl' in scope ? `feed/${scope.bowl}/posts` : 'activities/posts'
  const items = new Map<string, ParsedFeedItem>()
  for (const start of [0, PAGE_SIZE]) {
    const target = new URL(`${ROOT}/${path}`)
    target.search = new URLSearchParams({ start: String(start), count: String(PAGE_SIZE), sort: 'byDate',
      ...('bowl' in scope && { skipSystemMessages: 'true' }),
    }).toString()
    const page = list(record(await readJson(fetcher, target)).posts, 'Fishbowl native posts')
    if (page.length > PAGE_SIZE) throw new Error('Fishbowl returned too many posts')
    for (const item of posts(page, scope)) if (!items.has(item.id)) items.set(item.id, item)
    if (page.length < PAGE_SIZE) break
  }
  return [...items.values()]
}

function readPosts(scope: 'home' | 'joined' | 'own'): LocalFeedReader {
  return async ({ args, actor, sessionFetch }) => {
    if (!actor || !sessionFetch) throw new FeedAuthRequiredError()
    let items: readonly ParsedFeedItem[]
    if (scope === 'home') {
      const result = record(await readJson(sessionFetch, new URL(`${ROOT}/feed/consolidated/meta`)))
      items = result.recommendedPosts === null ? [] : posts(list(result.recommendedPosts, 'Fishbowl recommendations').slice(0, PAGE_SIZE), {})
    } else if (scope === 'joined') {
      const bowl = await selectedBowl(sessionFetch, args.bowl)
      await requireMembership(sessionFetch, bowl)
      items = await pagedPosts(sessionFetch, { bowl })
      await requireMembership(sessionFetch, bowl)
    } else {
      if (!AUTHOR.test(text(args.author))) {
        throw new Error('Select the connected Fishbowl member’s own profile')
      }
      items = await pagedPosts(sessionFetch, { actor })
    }
    return items
  }
}

const signedIn = {
  driver: 'local', browser: true, origin: OWN_POSTS, authentication: 'required', args: {}, networkOrigins: [API],
  authPage: fishbowlActor,
} as const

/** Read explicit native recommendations, one verified joined Bowl, or the current account's own posts. */
export const fishbowlAccountCommands: OpenCliFeedDescriptor['commands'] = {
  F1: { ...signedIn, maxRequests: 5, read: readPosts('home') },
  F2: {
    ...signedIn, maxRequests: 9,
    input: { kind: 'community', argument: 'bowl', pattern: BOWL },
    parameters: [{ name: 'bowl', required: true }], read: readPosts('joined'),
  },
  F5: {
    ...signedIn, maxRequests: 6,
    input: { kind: 'actor', argument: 'author', pattern: PROFILE },
    parameters: [{ name: 'author', required: true }], read: readPosts('own'),
  },
}
