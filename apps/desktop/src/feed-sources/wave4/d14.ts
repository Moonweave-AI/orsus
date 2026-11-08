/** Account-bound community subscriptions and platform home feeds. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { socialSession } from '../global-social-session.ts'
import { metaPageActor } from './d08-meta-relay.ts'

const REDDIT = 'https://www.reddit.com'
const FACEBOOK = 'https://www.facebook.com'
const FACEBOOK_FEEDS = '/?filter=all&sk=h_chr'
const facebookActor = metaPageActor(FACEBOOK, '^/(?:login(?:\\.php)?|checkpoint)(?:/|$)')
const PINTEREST = 'https://www.pinterest.com'
const DAILYMOTION = 'https://www.dailymotion.com'
const REDDIT_SUB_PAGES = 2
const REDDIT_SUB_PAGE_SIZE = 100
const REDDIT_SUB_GROUP_SIZE = 25
const SNAPSHOT_SIZE = 20
const PINTEREST_SAVED_BOARDS = 3
const PINTEREST_FOLLOW_REQUEST_LIMIT = 300

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

async function sessionJson(fetcher: typeof fetch, url: URL | string, headers?: Readonly<Record<string, string>>): Promise<unknown> {
  const response = await fetcher(url, { headers: { accept: 'application/json', ...headers } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error('Platform resource unavailable')
  return response.json()
}

function redditListing(value: unknown): { rows: unknown[]; after: string | null } {
  const result = record(value)
  const data = record(result?.data)
  if (result?.kind !== 'Listing' || !Array.isArray(data?.children)
    || (data.after !== null && (typeof data.after !== 'string' || !/^t[35]_[a-z0-9]+$/i.test(data.after)))) {
    throw new Error('Invalid Reddit listing')
  }
  return { rows: data.children, after: data.after }
}

async function redditSubscriptions(fetcher: typeof fetch): Promise<Set<string>> {
  const groups = new Set<string>()
  let cursor: string | null = null
  const seen = new Set<string>()
  for (let page = 0; page < REDDIT_SUB_PAGES; page++) {
    const url = new URL('/subreddits/mine/subscriptions.json', REDDIT)
    url.searchParams.set('limit', String(REDDIT_SUB_PAGE_SIZE))
    url.searchParams.set('raw_json', '1')
    if (cursor) url.searchParams.set('after', cursor)
    const listing = redditListing(await sessionJson(fetcher, url))
    for (const value of listing.rows) {
      const row = record(value)
      const name = text(record(row?.data)?.display_name)?.toLowerCase()
      if (row?.kind !== 't5' || !name || !/^[a-z0-9_]{2,21}$/.test(name)) throw new Error('Invalid Reddit subscription')
      if (name !== 'all' && name !== 'popular') groups.add(name)
    }
    cursor = listing.after
    if (!cursor) return groups
    if (!listing.rows.length || seen.has(cursor)) throw new Error('Invalid Reddit subscription cursor')
    seen.add(cursor)
  }
  throw new Error('Reddit subscriptions exceed the supported snapshot size')
}

const redditFollowing: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Missing Reddit session transport')
  const identity = record(await sessionJson(sessionFetch, `${REDDIT}/api/me.json?raw_json=1`))
  if (!text(record(identity?.data)?.name) && !text(identity?.name)) throw new FeedAuthRequiredError()
  const names = [...await redditSubscriptions(sessionFetch)]
  const posts = new Map<string, { id: string; title: string; url: string; created: number; publishedAt: string; content?: string }>()
  for (let start = 0; start < names.length; start += REDDIT_SUB_GROUP_SIZE) {
    const group = names.slice(start, start + REDDIT_SUB_GROUP_SIZE)
    const listing = redditListing(await sessionJson(sessionFetch, `${REDDIT}/r/${group.join('+')}/new.json?limit=${SNAPSHOT_SIZE}&raw_json=1`))
    for (const value of listing.rows) {
      const row = record(value)
      const post = record(row?.data)
      const id = text(post?.id)
      const subreddit = text(post?.subreddit)?.toLowerCase()
      const title = text(post?.title)
      const permalink = text(post?.permalink)
      const matched = permalink && /^\/r\/([a-z0-9_]+)\/comments\/([a-z0-9]+)(?:\/[a-z0-9_%.-]+)?\/?$/i.exec(permalink)
      const created = post?.created_utc
      if (row?.kind !== 't3' || !id || !subreddit || !group.includes(subreddit) || !title
        || !matched || matched[1]?.toLowerCase() !== subreddit || matched[2] !== id
        || typeof created !== 'number' || !Number.isFinite(created) || created <= 0 || created >= 1e10 || posts.has(id)) continue
      const content = text(post?.selftext)
      posts.set(id, {
        id, title, url: `${REDDIT}/r/${subreddit}/comments/${id}/`, created,
        publishedAt: new Date(created * 1000).toISOString(),
        ...(content && content !== '[removed]' && content !== '[deleted]' && { content }),
      })
    }
  }
  return [...posts.values()].sort((left, right) => right.created - left.created).slice(0, SNAPSHOT_SIZE)
}

const pinterestHome: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Missing Pinterest session transport')
  if (!(await page.getCookies({ url: PINTEREST })).some(cookie => cookie.name === '_auth' && cookie.value === '1')) {
    throw new FeedAuthRequiredError()
  }
  const url = new URL('/resource/UserHomefeedResource/get/', PINTEREST)
  url.searchParams.set('source_url', '/')
  url.searchParams.set('data', JSON.stringify({
    options: { field_set_key: 'hifi', in_nux: false, prependPartner: false, page_size: SNAPSHOT_SIZE }, context: {},
  }))
  const response = await sessionJson(sessionFetch, url, {
    'x-requested-with': 'XMLHttpRequest', 'x-pinterest-appstate': 'active',
    'x-pinterest-pws-handler': 'www/index.js', 'x-pinterest-source-url': '/',
  })
  const resource = record(record(response)?.resource_response)
  if (resource?.status !== 'success' || !Array.isArray(resource.data)) throw new Error('Invalid Pinterest home feed')
  return pinterestPins(resource.data)
}

function pinterestPins(rows: readonly unknown[], boardId?: string, pinner?: { id: string; username: string }) {
  const seen = new Set<string>()
  return rows.flatMap((entry) => {
    const pin = record(entry)
    if (boardId && pin?.board && text(record(pin.board)?.id) !== boardId) return []
    if (pinner) {
      const owner = record(pin?.pinner)
      if (pin?.type !== 'pin' || pin.is_promoted === true || owner?.id !== pinner.id || owner.username !== pinner.username) return []
    }
    const node = text(pin?.node_id)
    const nodeId = node && /^[A-Za-z0-9+/]{1,60}={0,2}$/.test(node)
      ? /^Pin:(\d{1,24})$/.exec(Buffer.from(node, 'base64').toString('utf8'))?.[1] : undefined
    const id = nodeId ?? text(pin?.id)
    if (!id || !/^\d{1,24}$/.test(id) || seen.has(id) || (pin?.type && pin.type !== 'pin')) return []
    const metadata = record(record(pin?.story_pin_data)?.metadata)
    const content = text(pin?.description)
    const title = text(metadata?.pin_title) ?? text(pin?.title) ?? text(pin?.grid_title) ?? content ?? text(pin?.auto_alt_text) ?? id
    const createdAt = pinner && text(pin?.created_at)
    const publishedAt = createdAt && Number.isFinite(Date.parse(createdAt)) ? new Date(createdAt).toISOString() : undefined
    seen.add(id)
    return [{ id, title, url: `${PINTEREST}/pin/${id}/`, ...(content && { content }), ...(publishedAt && { publishedAt }) }]
  }).slice(0, SNAPSHOT_SIZE)
}

async function pinterestResource(fetcher: typeof fetch, resource: 'BoardsFeedResource' | 'BoardFeedResource' | 'UserFollowingResource' | 'UserPinsResource',
  source: string, handler: string, options: Record<string, unknown>, viewer?: { id: string; username: string }) {
  const url = new URL(`/resource/${resource}/get/`, PINTEREST)
  url.searchParams.set('source_url', source)
  url.searchParams.set('data', JSON.stringify({ options, context: {} }))
  const payload = await sessionJson(fetcher, url, {
    'x-requested-with': 'XMLHttpRequest', 'x-pinterest-appstate': 'active',
    'x-pinterest-pws-handler': handler, 'x-pinterest-source-url': source,
  })
  const response = record(payload)
  if (viewer) {
    const context = record(response?.client_context)
    const actor = record(context?.user)
    if (context?.is_authenticated !== true || actor?.id !== viewer.id || actor.username !== viewer.username) {
      throw new FeedAuthRequiredError()
    }
  }
  const result = record(response?.resource_response)
  if (result?.status !== 'success' || !Array.isArray(result.data)) throw new Error('Pinterest collection unavailable')
  return { rows: result.data as readonly unknown[], bookmark: result.bookmark }
}

async function pinterestViewer(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>) {
  if (!(await page.getCookies({ url: PINTEREST })).some(cookie => cookie.name === '_auth' && cookie.value === '1')) {
    throw new FeedAuthRequiredError()
  }
  const identity = record(await page.evaluate((origin) => {
    if (location.origin !== origin || location.pathname !== '/') return null
    const bootstrap = document.getElementById('__PWS_DATA__')?.textContent
    if (!bootstrap) return null
    const value: unknown = JSON.parse(bootstrap)
    const object = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
    const context = object(object(value)?.context)
    return context?.is_authenticated === true ? context.user : null
  }, PINTEREST))
  const user = text(identity?.username)
  const userId = text(identity?.id)
  if (!user || !/^[A-Za-z0-9_]{2,32}$/.test(user) || !userId || !/^[1-9][0-9]{0,24}$/.test(userId)) throw new FeedAuthRequiredError()
  return { id: userId, username: user }
}

/** Newest dated Pins across the viewer's explicitly followed profiles. */
const pinterestFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Missing Pinterest session transport')
  const viewer = await pinterestViewer(page)
  const profiles = new Map<string, string>()
  const bookmarks = new Set<string>()
  let bookmark: string | undefined
  for (;;) {
    const result = await pinterestResource(sessionFetch, 'UserFollowingResource', `/${viewer.username}/_following`, 'www/[username]/_following.js', {
      username: viewer.username, exclude_not_explictly_followed: true, explicit_following: true, page_size: SNAPSHOT_SIZE,
      ...(bookmark && { bookmarks: [bookmark] }),
    }, viewer)
    if (result.rows.length > SNAPSHOT_SIZE) throw new Error('Invalid Pinterest Following page')
    for (const value of result.rows) {
      const profile = record(value)
      const id = text(profile?.id)
      const username = text(profile?.username)
      if (profile?.type !== 'user' || !id || !/^[1-9][0-9]{0,24}$/.test(id) || id === viewer.id
        || !username || !/^[A-Za-z0-9_]{2,32}$/.test(username) || profiles.has(id)) throw new Error('Invalid Pinterest Following profile')
      profiles.set(id, username)
    }
    if (profiles.size + bookmarks.size + 1 > PINTEREST_FOLLOW_REQUEST_LIMIT) throw new Error('Pinterest Following exceeds the read budget')
    if (result.bookmark === '-end-') break
    if (typeof result.bookmark !== 'string' || !result.bookmark || result.bookmark.length > 2048
      || bookmarks.has(result.bookmark) || !result.rows.length) throw new Error('Invalid Pinterest Following bookmark')
    if (profiles.size + bookmarks.size + 1 === PINTEREST_FOLLOW_REQUEST_LIMIT) throw new Error('Pinterest Following exceeds the read budget')
    bookmark = result.bookmark
    bookmarks.add(bookmark)
  }
  const pins = new Map<string, ReturnType<typeof pinterestPins>[number]>()
  for (const [id, username] of profiles) {
    const { rows } = await pinterestResource(sessionFetch, 'UserPinsResource', `/${username}/_pins`, 'www/[username]/_pins.js', {
      username, is_own_profile_pins: false, field_set_key: 'grid_item', pin_filter: null, page_size: SNAPSHOT_SIZE,
    }, viewer)
    for (const pin of pinterestPins(rows, undefined, { id, username })) {
      if (pin.publishedAt && !pins.has(pin.id)) pins.set(pin.id, pin)
    }
  }
  const live = await pinterestViewer(page)
  if (live.id !== viewer.id || live.username !== viewer.username) throw new FeedAuthRequiredError()
  return [...pins.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? '')).slice(0, SNAPSHOT_SIZE)
}

const pinterestSaved: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Missing Pinterest session transport')
  const { id: userId, username: user } = await pinterestViewer(page)
  const { rows: boards } = await pinterestResource(sessionFetch, 'BoardsFeedResource', `/${user}/_saved`, 'www/[username]/_saved.js', {
    field_set_key: 'profile_grid_item', filter_stories: false, sort: 'last_pinned_to', username: user,
  })
  const pins = new Map<string, ReturnType<typeof pinterestPins>[number]>()
  const visited = new Set<string>()
  for (const value of boards) {
    const board = record(value)
    const owner = record(board?.owner)
    const id = text(board?.id)
    const path = text(board?.url)
    if (!id || !/^[1-9][0-9]{0,24}$/.test(id) || visited.has(id) || text(owner?.id) !== userId || text(owner?.username) !== user
      || !path || !new RegExp(`^/${user}/[a-zA-Z0-9_-]{1,128}/$`).test(path)) continue
    visited.add(id)
    const { rows } = await pinterestResource(sessionFetch, 'BoardFeedResource', path, 'www/[username]/[slug].js', {
      board_id: id, board_url: path, currentFilter: -1, field_set_key: 'react_grid_pin', filter_section_pins: true,
      sort: 'default', layout: 'default', page_size: SNAPSHOT_SIZE,
    })
    for (const pin of pinterestPins(rows, id)) {
      if (!pins.has(pin.id)) pins.set(pin.id, pin)
      if (pins.size === SNAPSHOT_SIZE) return [...pins.values()]
    }
    if (visited.size === PINTEREST_SAVED_BOARDS) break
  }
  if (boards.length && !visited.size) throw new Error('Pinterest Saved board ownership could not be verified')
  return [...pins.values()]
}

function facebookPermalink(value: unknown): { id: string; url: string } | undefined {
  if (typeof value !== 'string') return undefined
  const url = URL.parse(value, FACEBOOK)
  if (!url || url.origin !== FACEBOOK || url.username || url.password) return undefined
  const identity = /^\/(?:[a-z0-9.]+\/posts|groups\/[a-z0-9._-]+\/(?:posts|permalink))\/(\d{1,32}|pfbid[a-z0-9]{8,120})\/?$/i
    .exec(url.pathname)?.[1]
  if (identity) return { id: identity, url: FACEBOOK + url.pathname }
  if (!['/story.php', '/permalink.php'].includes(url.pathname)) return undefined
  const postId = url.searchParams.get('story_fbid')
  const author = url.searchParams.get('id')
  if (!postId || !/^(?:\d{1,32}|pfbid[a-z0-9]{8,120})$/i.test(postId) || !author || !/^\d{1,32}$/.test(author)) return undefined
  return { id: postId, url: `${FACEBOOK}/story.php?story_fbid=${postId}&id=${author}` }
}

function facebookPosts(mode: 'home' | 'following' | 'group' | 'author'): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('Missing Facebook page')
    const selectsResource = mode === 'group' || mode === 'author'
    const selected = selectsResource ? text(args.resource)?.toLowerCase() : ''
    if (selectsResource && (!selected || !/^(?=[a-z0-9._-]*[a-z0-9])[a-z0-9._-]{2,100}$/.test(selected))) {
      throw new Error('Invalid Facebook feed selection')
    }
    const actor = mode === 'following' ? await facebookActor.verifyActor(page) : undefined
    if (actor === null) throw new FeedAuthRequiredError()
    const path = mode === 'group' ? `/groups/${selected}/` : mode === 'author' ? `/${selected}/` : '/'
    if (mode === 'following') await page.goto(FACEBOOK + FACEBOOK_FEEDS, { settleMs: 2500 })
    if (selectsResource) await page.goto(FACEBOOK + path)
    const result: unknown = await page.evaluate(({ origin, limit, mode, path, selected }) => {
      if (location.origin !== origin || /^\/(?:login|checkpoint)(?:[/.]|$)/.test(location.pathname)
        || document.querySelector('form input[name="pass"]')) return { auth: false }
      if (location.pathname.replace(/\/$/, '').toLowerCase() !== path.replace(/\/$/, '')) return null
      if (mode === 'following') {
        const search = new URLSearchParams(location.search)
        if (search.size !== 2 || search.get('filter') !== 'all' || search.get('sk') !== 'h_chr') return null
        const rail = document.querySelectorAll('[role="banner"] ~ * [role="navigation"]')
        const confirmed = [...rail].some((nav) => {
          const filters = new Set([...nav.querySelectorAll<HTMLAnchorElement>('a[href]')].flatMap((anchor) => {
            const url = URL.parse(anchor.href)
            return url?.origin === origin && url.pathname === '/' && url.searchParams.get('sk') === 'h_chr'
              ? [url.searchParams.get('filter')] : []
          }))
          return filters.has('all') && filters.has('pages') && filters.has('groups')
        })
        if (!confirmed) return null
      }
      const alias = document.querySelector('meta[property="al:android:url"]')?.getAttribute('content') ?? ''
      const providerId = (mode === 'group' ? /^fb:\/\/group\/(\d{1,32})$/ : /^fb:\/\/profile\/(\d{1,32})$/).exec(alias)?.[1]
      const targets = new Set([selected, providerId].filter(Boolean))
      const main = document.querySelector('[role="main"], main')
      if (!main) return null
      const menus = '[aria-label="Actions for this post"], [aria-label="此帖子的操作"], [aria-label="针对此帖子的操作"], [aria-label="贴文的操作"]'
      const cards = new Set<Element>(main.querySelectorAll('[role="article"], article'))
      for (const menu of main.querySelectorAll(menus)) {
        let card: Element | undefined
        for (let node = menu.parentElement, depth = 0; node && node !== main && depth < 18; node = node.parentElement, depth++) {
          if (node.matches('[role="feed"], [role="main"], [role="navigation"]') || node.querySelectorAll(menus).length !== 1) break
          card = node
        }
        if (card) cards.add(card)
      }
      const rows = []
      const seen = new Set<string>()
      for (const card of [...cards].sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)) {
        if (rows.length >= limit) break
        if (card.getClientRects().length === 0) continue
        if (mode === 'following' && card.querySelector('[data-ad-rendering-role^="cta"], [attributionsrc*="/privacy_sandbox/comet/register/source/"]')) continue
        const link = [...card.querySelectorAll<HTMLAnchorElement>('a[href]')].find((anchor) => {
          const url = URL.parse(anchor.href)
          const article = anchor.closest('[role="article"], article')
          if (url?.origin !== origin || url.username || url.password || (article && article !== card)) return false
          const group = /^\/groups\/([a-z0-9._-]+)\/(?:posts|permalink)\/(?:pfbid[a-z0-9]+|[0-9]+)\/?$/i.exec(url.pathname)
          const author = /^\/([a-z0-9.]+)\/posts\/(?:pfbid[a-z0-9]+|[0-9]+)\/?$/i.exec(url.pathname)
          const story = ['/story.php', '/permalink.php'].includes(url.pathname) && url.searchParams.has('story_fbid')
          if (mode === 'group') return Boolean(group?.[1] && targets.has(group[1].toLowerCase()))
          if (mode === 'author') return (author?.[1] && targets.has(author[1].toLowerCase()))
            || (story && targets.has(url.searchParams.get('id') ?? undefined))
          return Boolean(group || author || story)
        })
        if (!link || link.href.length > 2048 || seen.has(link.href)) continue
        const message = card.querySelector<HTMLElement>('[data-ad-preview="message"], [data-ad-comet-preview="message"]')
        const author = card.querySelector<HTMLElement>('h2 a[href], h3 a[href], strong a[href]')
        const content = message?.innerText.trim().slice(0, 3000)
        const title = content?.split(/\r?\n/, 1)[0]?.slice(0, 512) ?? author?.innerText.trim().slice(0, 200)
        if (!title) continue
        const publishedAt = card.querySelector('time[datetime]')?.getAttribute('datetime')?.slice(0, 64)
        rows.push({ href: link.href, title, content, publishedAt })
        seen.add(link.href)
      }
      return { rows }
    }, { origin: FACEBOOK, limit: SNAPSHOT_SIZE, mode, path, selected })
    const payload = record(result)
    if (payload?.auth === false) throw new FeedAuthRequiredError()
    if (actor !== undefined && await facebookActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    if (!Array.isArray(payload?.rows)) throw new Error('Unrecognized Facebook post feed')
    const seen = new Set<string>()
    const rows = payload.rows.flatMap((value) => {
      const row = record(value)
      const post = facebookPermalink(row?.href)
      const title = text(row?.title)
      if (!post || !title || seen.has(post.id)) return []
      const content = text(row?.content)
      const publishedAt = text(row?.publishedAt)
      seen.add(post.id)
      return [{ ...post, title, ...(content && { content }), ...(publishedAt && { publishedAt }) }]
    })
    if (rows.length === 0) throw new Error('No identifiable Facebook posts')
    return rows
  }
}

function facebookSelection(mode: 'group' | 'author'): FeedCommand {
  return {
    driver: 'local', browser: true, ...socialSession.facebook, args: {},
    parameters: [{ name: 'resource', required: true }],
    input: { kind: mode === 'group' ? 'community' : 'account', argument: 'resource', pattern: '(?=[a-zA-Z0-9._-]*[a-zA-Z0-9])[a-zA-Z0-9._-]{2,100}' },
    read: facebookPosts(mode),
  }
}

const dailymotionFollowing: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing Dailymotion page')
  const result: unknown = await page.evaluate(({ origin, limit }) => {
    if (location.origin !== origin || location.pathname.startsWith('/signin')) return { auth: false }
    if (location.pathname !== '/following') return null
    const context: unknown = Reflect.get(globalThis, 'DM_Context')
    if (!context || typeof context !== 'object' || !('is_logged' in context) || !('route_name' in context) || context.route_name !== 'following') return null
    if (context.is_logged === false) return { auth: false }
    if (context.is_logged !== true) return null
    const feed = document.querySelector('.pg_following #content .pl_following_page')
    if (!feed) return null
    const rows = []
    const seen = new Set<string>()
    for (const anchor of feed.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (rows.length >= limit) break
      const url = URL.parse(anchor.href)
      if (url?.origin !== origin || !/^\/video\/x[a-z0-9]{3,15}$/i.test(url.pathname) || seen.has(url.pathname)) continue
      const title = (anchor.textContent.trim() || anchor.title.trim()).slice(0, 512)
      if (!title) continue
      rows.push({ path: url.pathname, title })
      seen.add(url.pathname)
    }
    return rows.length ? { rows } : null
  }, { origin: DAILYMOTION, limit: SNAPSHOT_SIZE })
  const payload = record(result)
  if (payload?.auth === false) throw new FeedAuthRequiredError()
  if (!Array.isArray(payload?.rows)) throw new Error('Unrecognized Dailymotion following page')
  return payload.rows.flatMap((value) => {
    const row = record(value)
    const id = /^\/video\/(x[a-z0-9]{3,15})$/i.exec(text(row?.path) ?? '')?.[1]
    const title = text(row?.title)
    return id && title ? [{ id, title, url: `${DAILYMOTION}/video/${id}` }] : []
  })
}

/** Account-bound replacements for relationship lists and query shortcuts. */
export const wave4D14Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Reddit', REDDIT, {
    F2: {
      driver: 'local', browser: true, ...socialSession.reddit, args: {}, origin: `${REDDIT}/`,
      maxRequests: 1 + REDDIT_SUB_PAGES + Math.ceil(REDDIT_SUB_PAGES * REDDIT_SUB_PAGE_SIZE / REDDIT_SUB_GROUP_SIZE),
      read: redditFollowing,
    },
  }, { loginUrl: `${REDDIT}/login/` }),
  defineFeedSource('Facebook', FACEBOOK, {
    F1: {
      driver: 'local', browser: true, ...socialSession.facebook, args: {}, origin: `${FACEBOOK}/`, read: facebookPosts('home'),
    },
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: FACEBOOK, authPage: facebookActor, args: {}, read: facebookPosts('following'),
    },
    F3: facebookSelection('group'),
    F5: facebookSelection('author'),
  }, { loginUrl: `${FACEBOOK}/login/` }),
  defineFeedSource('Pinterest', PINTEREST, {
    F1: {
      driver: 'local', browser: true, ...socialSession.pinterest, args: {}, origin: `${PINTEREST}/`, read: pinterestHome,
    },
    F2: {
      driver: 'local', browser: true, ...socialSession.pinterest, args: {}, origin: `${PINTEREST}/`,
      maxRequests: PINTEREST_FOLLOW_REQUEST_LIMIT, read: pinterestFollowing,
    },
    F6: {
      driver: 'local', browser: true, ...socialSession.pinterest, args: {}, origin: `${PINTEREST}/`,
      maxRequests: 1 + PINTEREST_SAVED_BOARDS, read: pinterestSaved,
    },
  }, {
    loginUrl: `${PINTEREST}/login/`,
    search: { flow: 'F1', command: {
      site: 'pinterest', name: 'search-pins', args: {}, ...socialSession.pinterest,
      input: { kind: 'query', argument: 'query', pattern: '.{1,80}' },
      fields: { id: 'pinId', title: 'title', url: 'url', content: 'description' },
    } },
  }),
  defineFeedSource('Dailymotion', DAILYMOTION, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${DAILYMOTION}/following`,
      authCookies: { url: `${DAILYMOTION}/following`, names: ['refresh_token'] }, read: dailymotionFollowing,
    },
  }, { loginUrl: `${DAILYMOTION}/signin?urlback=%2Ffollowing` }),
]
