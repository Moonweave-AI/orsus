/** Zhihu's signed-in topic and circle membership and newest posts. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { capture } from './d01-transport.ts'
import { browserFetch, fixedUrl, numericId, publicOperation, record, responseJson, text, type D02Item } from './d02-remote.ts'

const ZHIHU = 'https://www.zhihu.com'
const API = 'https://api.zhihu.com'
const TOPIC_PAGE_SIZE = 20
const AUTHOR = '[a-zA-Z0-9_-]{1,96}'
const RESOURCE = '(?:(?:topic|circle):|https://www\\.zhihu\\.com/(?:topic/|ring/host/))[1-9]\\d{0,19}/?'
/** Zhihu browser credentials and the verified current profile token. */
export const d02ZhihuAuth = { url: ZHIHU, names: ['z_c0'], verifyActor: account }

async function account(fetcher: typeof fetch): Promise<string> {
  const payload = record(await responseJson(fetcher, new URL('/api/v4/me?include=url_token', ZHIHU)))
  const token = text(payload?.url_token)
  if (!token || !/^[a-z\d_-]{1,96}$/i.test(token)) throw new Error('Zhihu account identity is unavailable')
  return token
}

function previewTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return undefined
  const millis = value < 10_000_000_000 ? value * 1000 : value
  return millis <= 9_999_999_999_999 ? new Date(millis).toISOString() : undefined
}

type Membership = Pick<D02Item, 'id' | 'title'>

async function memberships(
  fetcher: typeof fetch,
  first: URL,
  parse: (page: Record<string, unknown>) => Membership[],
): Promise<Membership[]> {
  const pages = new Set<string>()
  const items = new Map<string, Membership>()
  let url = first
  let total: number | undefined
  for (;;) {
    url.searchParams.sort()
    pages.add(url.href)
    const envelope = record(await responseJson(fetcher, url))
    const paging = record(envelope?.paging)
    if (!envelope || typeof paging?.is_end !== 'boolean') throw new Error('Invalid Zhihu membership page')
    if (paging.totals !== undefined) {
      if (typeof paging.totals !== 'number' || !Number.isSafeInteger(paging.totals) || paging.totals < 0
        || (total !== undefined && total !== paging.totals)) throw new Error('Invalid Zhihu membership total')
      total = paging.totals
    }
    const rows = parse(envelope)
    for (const membership of rows) {
      if (items.has(membership.id)) throw new Error('Repeated Zhihu membership')
      items.set(membership.id, membership)
    }
    if (total !== undefined && (paging.is_end ? items.size !== total : items.size >= total)) {
      throw new Error('Incomplete Zhihu membership list')
    }
    if (paging.is_end) return [...items.values()]
    const next = typeof paging.next === 'string' && paging.next.length <= 4096 && URL.parse(paging.next, url)
    if (!rows.length || !next || next.hostname !== first.hostname || !['http:', 'https:'].includes(next.protocol)
      || next.port || next.username || next.password || next.pathname !== first.pathname || next.hash) {
      throw new Error('Invalid Zhihu membership continuation')
    }
    next.protocol = 'https:'
    for (const [key, value] of first.searchParams) {
      if (key === 'offset') continue
      if (next.searchParams.getAll(key).length > 1 || (next.searchParams.has(key) && next.searchParams.get(key) !== value)) {
        throw new Error('Invalid Zhihu membership continuation')
      }
      next.searchParams.set(key, value)
    }
    next.searchParams.sort()
    if (pages.has(next.href)) throw new Error('Repeated Zhihu membership continuation')
    url = next
  }
}

function topics(fetcher: typeof fetch, user: string): Promise<Membership[]> {
  const url = new URL(`/api/v4/members/${user}/following-topic-contributions?offset=0&limit=${TOPIC_PAGE_SIZE}`, ZHIHU)
  return memberships(fetcher, url, (envelope) => {
    if (!Array.isArray(envelope.data)) throw new Error('Invalid Zhihu followed topic list')
    return envelope.data.map((value) => {
      const topic = record(record(value)?.topic)
      const key = numericId(topic?.id)
      const title = text(topic?.name)
      if (topic?.type !== 'topic' || !key || !title) throw new Error('Invalid Zhihu followed topic')
      return { id: `topic:${key}`, title }
    })
  })
}

function circles(fetcher: typeof fetch): Promise<Membership[]> {
  return memberships(fetcher, new URL('/api/v4/rings/v1/my?scene=pc', ZHIHU), (envelope) => {
    const data = record(envelope.data)
    if (data?.join_tab_name !== '我加入的圈子' || !Array.isArray(data.joined)) throw new Error('Invalid Zhihu joined circle list')
    return data.joined.map((value) => {
      const circle = record(value)
      const key = numericId(circle?.ring_id)
      const title = text(circle?.ring_name)
      if (!key || !title || circle?.is_login_joined !== true) throw new Error('Invalid Zhihu joined circle')
      return { id: `circle:${key}`, title }
    })
  })
}

async function following(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const page = context.page
  if (!page) throw new Error('Zhihu followed topics and circles require a browser session')
  const fetcher = browserFetch(context)
  const user = await account(fetcher)
  const followedTopics = await topics(fetcher, user)
  const joinedCircles = await circles(fetcher)
  const updates = new Map<string, D02Item>()
  for (const membership of [...followedTopics, ...joinedCircles]) {
    for (const item of await newestPosts(page, membership, { waitForPosts: true })) {
      if (!updates.has(item.id)) updates.set(item.id, item)
    }
  }
  if (await account(fetcher) !== user) throw new FeedAuthRequiredError()
  return [...updates.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

function plain(value: unknown): string | undefined {
  return text(text(value)?.replace(/<[^>]+>/g, ''))
}

function post(value: unknown, resourceTitle?: string): D02Item | undefined {
  const entry = record(value)
  const id = numericId(entry?.id)
  const kind = entry?.type
  if (!entry || !id || entry.is_delete === true || entry.is_deleted === true
    || (kind !== 'answer' && kind !== 'article' && kind !== 'question' && kind !== 'pin')) return undefined
  const question = record(entry.question)
  const questionId = numericId(question?.id)
  const pin = kind === 'pin' && Array.isArray(entry.content) ? entry.content.map(value => record(value)).find(value => value?.type === 'text') : undefined
  const excerpt = plain(entry.excerpt) ?? plain(pin?.content)
  const title = plain(kind === 'answer' ? question?.title : entry.title ?? entry.excerpt_title) ?? excerpt?.slice(0, 120)
    ?? (kind === 'pin' ? '知乎想法' : undefined)
  if (!title || (kind === 'answer' && !questionId)) return undefined
  const url = kind === 'article' ? `https://zhuanlan.zhihu.com/p/${id}` : kind === 'pin' ? `${ZHIHU}/pin/${id}`
    : kind === 'question' ? `${ZHIHU}/question/${id}` : `${ZHIHU}/question/${questionId}/answer/${id}`
  const publishedAt = previewTime(entry.created_time ?? entry.created_at ?? entry.created)
  const summary = [resourceTitle, excerpt].filter(Boolean).join(' · ')
  return { id: `${kind}:${id}`, title, url, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

async function newestPosts(
  page: NonNullable<Parameters<LocalFeedReader>[0]['page']>,
  membership: Pick<D02Item, 'id'> & Partial<Pick<D02Item, 'title'>>,
  options: { author?: string; limit?: number; waitForPosts?: boolean } = {},
): Promise<D02Item[]> {
  const { author, limit = TOPIC_PAGE_SIZE, waitForPosts } = options
  const circle = membership.id.startsWith('circle:')
  const id = numericId(membership.id.split(':')[1])
  if (!id) throw new Error('Invalid Zhihu followed resource')
  const selected = new URL(circle ? `/ring/host/${id}?tab=latest` : `/topic/${id}/newest`, ZHIHU)
  const path = circle ? `/api/v4/rings/v1/${id}/feeds/new/pc` : `/api/v5.1/topics/${id}/feeds/timeline_activity/v2`
  const items = new Map<string, D02Item>()
  let offset = '0'
  const cursors = new Set([offset])
  await capture(page, {
    origin: ZHIHU, path, method: 'GET', preserveIds: true,
    matches: url => url.searchParams.getAll('offset').length <= 1 && (url.searchParams.get('offset') ?? '0') === offset,
    async acceptResponse(result) {
      const paging = record(result.paging)
      if (!Array.isArray(result.data) || typeof paging?.is_end !== 'boolean') throw new Error('Invalid Zhihu newest feed')
      for (const value of result.data) {
        const entry: unknown = circle ? value : record(value)?.target
        if (author && record(record(entry)?.author)?.url_token !== author) continue
        const item = post(entry, membership.title)
        if (item && !items.has(item.id)) items.set(item.id, item)
      }
      if (paging.is_end || items.size >= limit || (!author && (!waitForPosts || items.size > 0))) return true
      const next = typeof paging.next === 'string' && URL.parse(paging.next, ZHIHU)
      const cursor = next && next.searchParams.get('offset')
      // The continuation is a cursor hint. Only the exact HTTPS request issued by the page is read.
      if (!next || !['http:', 'https:'].includes(next.protocol) || next.hostname !== selected.hostname || next.port
        || next.pathname !== path || next.username || next.password || next.hash
        || !cursor || cursor.length > 1024 || next.searchParams.getAll('offset').length !== 1 || cursors.has(cursor)) {
        throw new Error('Invalid Zhihu newest feed continuation')
      }
      offset = cursor
      cursors.add(cursor)
      const scrolled = await page.evaluate(({ origin, pathname, search }) => {
        if (location.origin !== origin || location.pathname !== pathname || location.search !== search) return false
        window.scrollTo(0, document.documentElement.scrollHeight)
        return true
      }, { origin: selected.origin, pathname: selected.pathname, search: selected.search })
      if (!scrolled) throw new Error('Zhihu newest feed could not load the next page')
      return false
    },
  }, async (browser) => {
    await browser.goto(selected.href)
    const landed = fixedUrl(await browser.evaluate(() => location.href), ZHIHU)
    if (landed?.pathname === '/signin') throw new FeedAuthRequiredError()
    if (landed?.pathname !== selected.pathname) throw new Error('Zhihu followed resource page is unavailable')
  })
  return author ? [...items.values()].slice(0, limit) : [...items.values()]
}

function selectedPosts(byAuthor: boolean): FeedCommand {
  const pattern = byAuthor ? RESOURCE + '@' + AUTHOR : RESOURCE
  const selector = new RegExp(`^(${RESOURCE})${byAuthor ? `@(${AUTHOR})` : ''}$`)
  return {
    driver: 'local', browser: true, origin: ZHIHU, args: {}, networkOrigins: [ZHIHU], maxRequests: 2,
    authentication: 'required', authCookies: d02ZhihuAuth,
    input: { kind: byAuthor ? 'account' : 'community', argument: 'resource', pattern },
    parameters: [{ name: 'resource', required: true }, ...(byAuthor ? [{ name: 'limit' }] : [])],
    async read(context) {
      const input = text(context.args.resource)
      const match = input ? selector.exec(input) : undefined
      const resource = match?.[1]
      const page = context.page
      if (!match || !resource || !page) throw new Error('Invalid Zhihu topic or circle selection')
      const id = /([1-9]\d{0,19})\/?$/.exec(resource)?.[1]
      if (!id) throw new Error('Invalid Zhihu resource ID')
      const circle = resource.startsWith('circle:') || resource.includes('/ring/host/')
      const fetcher = browserFetch(context)
      const actor = await account(fetcher)
      const limit = typeof context.args.limit === 'number' ? context.args.limit : TOPIC_PAGE_SIZE
      const posts = await newestPosts(page, { id: `${circle ? 'circle' : 'topic'}:${id}` }, {
        ...(match[2] && { author: match[2] }), limit,
      })
      if (await account(fetcher) !== actor) throw new FeedAuthRequiredError()
      return posts
    },
  }
}

async function nativeDetail(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const selected = fixedUrl(context.args.resource, ZHIHU)
  const pinId = selected && /^\/pin\/([1-9]\d{0,19})\/?$/.exec(selected.pathname)?.[1]
  if (pinId) {
    const entry = record(await responseJson(context.fetch, new URL(`/pins/${pinId}`, API)))
    const item = post(entry)
    const body = text(entry?.content_html)
    if (!item || item.id !== `pin:${pinId}` || entry?.is_deleted !== false || entry.state !== 'normal'
      || entry.view_permission !== 'all' || !body) throw new Error('Zhihu public pin is unavailable')
    return [{ ...item, content: { text: body, format: 'html' } }]
  }
  const id = selected && /^\/ring\/host\/([1-9]\d{0,19})\/?$/.exec(selected.pathname)?.[1]
  if (!id) throw new Error('Invalid Zhihu circle URL')
  const url = new URL(`/api/v4/rings/v1/${id}?scene=pc`, ZHIHU)
  const circle = record(await responseJson(context.fetch, url))
  const title = text(circle?.ring_name)
  const description = text(circle?.ring_desc)
  const gate = record(circle?.gated_info)
  if (numericId(circle?.id) !== id || !title || !description || gate?.has_gate !== false) {
    throw new Error('Zhihu public circle description is unavailable')
  }
  return [{ id: `circle:${id}`, title, url: `${ZHIHU}/ring/host/${id}`, content: { text: description, format: 'text' } }]
}

async function nativeSearch(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const query = text(context.args.resource)
  const page = context.page
  if (!query || query.length > 200 || !page) throw new Error('Zhihu search query or browser is unavailable')
  const items = new Map<string, D02Item>()
  for (const tab of ['topic', 'ring'] as const) {
    const target = new URL('/search', ZHIHU)
    target.searchParams.set('type', tab)
    target.searchParams.set('q', query)
    const result = await capture(page, {
      origin: ZHIHU, path: '/api/v4/search_v3', method: 'GET',
      matches: url => url.searchParams.get('q') === query && url.searchParams.get('t') === tab && url.searchParams.get('offset') === '0',
    }, async (browser) => {
      await browser.goto(target.href)
      const landed = fixedUrl(await browser.evaluate(() => location.href), ZHIHU)
      if (landed?.pathname === '/signin') throw new FeedAuthRequiredError()
      if (landed?.pathname !== target.pathname || landed.searchParams.get('type') !== tab || landed.searchParams.get('q') !== query) {
        throw new Error('Zhihu native search page is unavailable')
      }
    })
    const paging = record(result.paging)
    if (!Array.isArray(result.data) || typeof paging?.is_end !== 'boolean') throw new Error('Invalid Zhihu native search result')
    for (const value of result.data) {
      const object = record(record(value)?.object)
      const item = tab === 'topic' ? object : record(object?.ring)
      const key = numericId(item?.id)
      const title = plain(item?.name)
      if (!key || !title) continue
      const kind = tab === 'topic' ? 'topic' : 'circle'
      const stableId = `${kind}:${key}`
      const url = `${ZHIHU}/${tab === 'topic' ? 'topic' : 'ring/host'}/${key}`
      if (!items.has(stableId)) items.set(stableId, { id: stableId, title, url })
    }
  }
  return [...items.values()]
}

/** Native updates from followed Zhihu topics and joined circles and explicitly selected scopes. */
export const d02ZhihuFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('知乎话题与圈子', ZHIHU, {
    F2: {
      driver: 'local', browser: true, origin: `${ZHIHU}/ring`, args: {}, networkOrigins: [ZHIHU],
      maxRequests: 256, authentication: 'required',
      authCookies: d02ZhihuAuth, read: following,
    },
    F3: selectedPosts(false),
    F5: selectedPosts(true),
  }, {
    loginUrl: `${ZHIHU}/signin?next=%2Fring`,
    search: { flow: 'F3', command: {
      ...publicOperation(ZHIHU, 'query', nativeSearch), browser: true, authentication: 'required', authCookies: d02ZhihuAuth,
    } },
    detail: { input: 'url', command: { ...publicOperation(ZHIHU, 'url', nativeDetail), networkOrigins: [ZHIHU, API] } },
  }),
]
