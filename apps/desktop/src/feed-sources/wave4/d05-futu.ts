/** The Futunn community's recommendations, follows, topics, and author updates. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'

const origin = 'https://q.futunn.com'
const profile = origin + '/profile/999996?lang=zh-cn'
const recommend = origin + '/nnq/recommend'
const topicSquare = origin + '/nnq/topic-square'
const uidPattern = /^[1-9]\d{0,19}$/
const pages = 3
const authorsPerRead = 4
const apiHeaders = { accept: 'application/json', 'x-futu-nnq-new-website': 'nnq' }
const sessionCookies = { url: profile, names: ['uid', 'web_sig'] } as const

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function id(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof text === 'string' && uidPattern.test(text) ? text : undefined
}

function signedInUid(value: unknown): string {
  const state = record(value)
  if (state?.isLogin === false) throw new FeedAuthRequiredError()
  const uid = id(record(record(state?.loginUserInfo)?.userInfo)?.userId)
  if (state?.isLogin !== true || !uid || id(state.contentAccountUid) !== uid) throw new Error('Invalid Futunn community identity')
  return uid
}

async function api(fetcher: typeof fetch, endpoint: URL): Promise<Record<string, unknown>> {
  const response = await fetcher(endpoint, { headers: apiHeaders })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Futunn community returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (String(payload?.code) === '10888') throw new FeedAuthRequiredError()
  if (!payload) throw new Error('Invalid Futunn community response')
  return payload
}

async function followedPosts(fetcher: typeof fetch, author: string) {
  const endpoint = new URL('/nnq/personal-list', origin)
  endpoint.search = new URLSearchParams({ target_uid: author, type: '301', num: '10', load_list_type: '2' }).toString()
  const payload = await api(fetcher, endpoint)
  if (String(payload.result) === '-13') return []
  if (String(payload.result) !== '0' || !Array.isArray(payload.feed)) throw new Error('Invalid Futunn author posts')
  return projectPosts(payload.feed, { author })
}

function projectPosts(rows: readonly unknown[], selection: { author?: string; discussion?: string }) {
  return rows.flatMap((value) => {
    const row = record(value)
    const post = record(row?.feed_comm)
    const authorId = id(record(row?.author_info)?.user_id)
    const postId = id(post?.feed_id)
    const themes = row?.discussion_items
    if (!postId || (selection.author && authorId !== selection.author)
      || (selection.discussion && !(Array.isArray(themes)
        && themes.some(topic => id(record(record(topic)?.base)?.discussion_id) === selection.discussion)))
      || post?.feed_status !== 3 || record(post.view_permission)?.permission_type !== 0) return []
    const rich = record(row?.summary)?.rich_text
    const firstText = Array.isArray(rich) ? rich.map(value => record(value)?.text).find(text => typeof text === 'string' && text.trim() && !/^<br\s*\/?\s*>$/i.test(text)) : undefined
    const title = [row?.feed_title, firstText].find(text => typeof text === 'string' && text.trim())
    if (typeof title !== 'string') return []
    const stamp = Number(post.timestamp)
    if (!Number.isSafeInteger(stamp) || stamp < 1_000_000_000 || stamp >= 10_000_000_000) return []
    return [{ id: postId, title: title.trim().slice(0, 512), url: `${origin}/feed/${postId}`, publishedAt: new Date(stamp * 1000).toISOString() }]
  })
}

const read: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Futunn community requires a browser session')
  const snapshot = await page.evaluate(() => {
    const current = location.origin
    if (current === 'https://passport.futunn.com') return { isLogin: false }
    if (current !== 'https://q.futunn.com' || location.pathname !== '/profile/999996') return undefined
    const object = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
    const state = object(Reflect.get(globalThis, '__INITIAL_STATE__'))
    return state && {
      isLogin: state.isLogin,
      contentAccountUid: state.contentAccountUid,
      loginUserInfo: { userInfo: { userId: object(object(state.loginUserInfo)?.userInfo)?.userId } },
    }
  })
  const uid = signedInUid(snapshot)
  const items = new Map<string, { id: string; title: string; url: string }>()
  let offset = 0
  for (let index = 0; index < pages; index++) {
    const endpoint = new URL('/friends/get-follow-user', origin)
    endpoint.search = new URLSearchParams({
      target_uid: uid, type: '0', count: index === 0 ? '20' : '10', ...(offset && { offset: String(offset) }),
    }).toString()
    const payload = await api(sessionFetch, endpoint)
    if ((payload.code !== undefined && payload.code !== 0 && payload.code !== '0') || !Array.isArray(payload.userDetail)
      || typeof payload.hasMore !== 'boolean') throw new Error('Invalid Futunn following response')
    const rows: readonly unknown[] = payload.userDetail
    const previous = items.size
    for (const value of rows) {
      const row = record(value)
      const author = id(row?.uid)
      const title = typeof row?.nickname === 'string' ? row.nickname.trim().slice(0, 512) : ''
      if (author && title && !items.has(author)) items.set(author, { id: author, title, url: `${origin}/profile/${author}` })
    }
    if ((rows.length > 0 && items.size === previous) || (payload.hasMore && !rows.length)) {
      throw new Error('Invalid Futunn followed authors')
    }
    if (!payload.hasMore || items.size >= 40) break
    offset += rows.length
  }
  const followed = [...items.values()]
  const pagesOfPosts = await Promise.all(followed.slice(0, authorsPerRead).map(author => followedPosts(sessionFetch, author.id)))
  const posts = new Map(pagesOfPosts.flat().map(post => [post.id, post]))
  const refreshed = await sessionFetch(profile, { headers: { accept: 'text/html' } })
  if (refreshed.status === 401) throw new FeedAuthRequiredError()
  if (!refreshed.ok) throw new Error(`Futunn identity returned HTTP ${refreshed.status}`)
  const body = await refreshed.text()
  const state = /<script\b[^>]*>\s*window\.__INITIAL_STATE__\s*=\s*(\{[\s\S]*?\});\s*<\/script>/.exec(body)?.[1]
  if (!state) throw new Error('Invalid Futunn community identity page')
  if (signedInUid(JSON.parse(state)) !== uid) throw new FeedAuthRequiredError()
  return [
    ...[...posts.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 30),
    ...followed.slice(0, 40).map(author => ({ ...author, id: `author:${author.id}` })),
  ]
}

function selectedPosts(kind: 'discussion' | 'profile'): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('Futunn community requires a browser')
    const supplied = typeof args.resource === 'string' ? args.resource : ''
    const expected = uidPattern.test(supplied) ? supplied
      : new RegExp(`^https://q\\.futunn\\.com/(?:hk/)?${kind}/([1-9][0-9]{0,19})/?(?:\\?lang=zh-(?:cn|hk))?$`).exec(supplied)?.[1]
    if (!expected) throw new Error('Invalid Futunn community selection')
    await page.goto(`${origin}/${kind}/${expected}?lang=zh-cn`)
    const rows = await page.evaluate((scope, selection) => {
      if (location.origin !== 'https://q.futunn.com' || location.pathname !== `/${scope}/${selection}`) return null
      const object = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
      const scalar = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
      const state = object(Reflect.get(globalThis, '__INITIAL_STATE__'))
      const feed = object(scope === 'discussion' ? state?.newInfo : state?.feedData)
      if (scalar(scope === 'discussion' ? state?.discussionId : state?.targetUid) !== selection
        || scalar(feed?.result) !== '0' || !Array.isArray(feed?.feed)) return null
      return feed.feed.slice(0, 20).map((value: unknown) => {
        const row = object(value)
        const post = object(row?.feed_comm)
        const author = object(row?.author_info)
        const discussion = row?.discussion_items
        const richText = object(row?.summary)?.rich_text
        return {
          feed_comm: { feed_id: post?.feed_id, timestamp: post?.timestamp, feed_status: post?.feed_status,
            view_permission: { permission_type: object(post?.view_permission)?.permission_type } },
          author_info: { user_id: author?.user_id },
          feed_title: typeof row?.feed_title === 'string' ? row.feed_title.slice(0, 512) : undefined,
          discussion_items: Array.isArray(discussion)
            ? discussion.slice(0, 16).map((topic: unknown) => ({
              base: { discussion_id: object(object(topic)?.base)?.discussion_id },
            })) : [],
          summary: { rich_text: Array.isArray(richText)
            ? richText.slice(0, 12).map((part: unknown) => {
              const text = object(part)?.text
              return { text: typeof text === 'string' ? text.slice(0, 512) : undefined }
            }) : [] },
        }
      })
    }, kind, expected)
    if (!rows) throw new Error('Futunn selected posts unavailable')
    return [...new Map(projectPosts(rows, kind === 'profile' ? { author: expected } : { discussion: expected }).map(row => [row.id, row])).values()]
  }
}

const readRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Futunn recommendations require a browser session')
  const pageOrigin = await page.evaluate(() => location.origin)
  if (pageOrigin === 'https://passport.futunn.com') throw new FeedAuthRequiredError()
  if (pageOrigin !== origin) throw new Error('Unrecognized Futunn community page')
  await page.wait({ selector: '.nnq-list-item[fid]' })
  const result = await page.evaluate(() => {
    if (location.origin !== 'https://q.futunn.com' || location.pathname !== '/nnq/recommend') return { state: 'invalid' } as const
    const account = () => {
      const value: unknown = Reflect.get(globalThis, '__COMMON')
      const common: Record<string, unknown> | undefined = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
      const rawUid: unknown = common?.uid
      const uid = typeof rawUid === 'string' || typeof rawUid === 'number' ? String(rawUid) : ''
      return (common?.isLogin === true || common?.isLogin === 'true') && /^[1-9]\d{0,19}$/.test(uid) ? uid : undefined
    }
    const before = account()
    if (!before) return { state: 'logged-out' } as const
    const items = new Map<string, { id: string; title: string; url: string }>()
    for (const card of document.querySelectorAll('.nnq-list-item[fid]')) {
      const id = card.getAttribute('fid')
      if (!id || !/^[1-9]\d{0,19}$/.test(id) || items.has(id)) continue
      const url = `https://q.futunn.com/feed/${id}`
      const titleLink = card.querySelector<HTMLAnchorElement>('.feed-title a[href]')
      const timeLink = card.querySelector<HTMLAnchorElement>('.publish-time[href], .publish-time a[href]')
      if (titleLink?.href !== url && timeLink?.href.split('?')[0] !== url) continue
      const title = titleLink?.textContent.trim() || card.querySelector('.nnq-list-item-content .rich-text-wrapper')?.textContent.trim().slice(0, 160)
      if (title) items.set(id, { id, title: title.slice(0, 512), url })
      if (items.size >= 20) break
    }
    return account() === before ? { state: 'ready', items: [...items.values()] } as const : { state: 'logged-out' } as const
  })
  if (result.state === 'logged-out') throw new FeedAuthRequiredError()
  if (result.state !== 'ready' || !result.items.length) throw new Error('Futunn recommendations unavailable')
  return result.items
}

const hotTopics: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Futunn topic square requires a browser')
  await page.wait({ selector: '.tabs-scroll__link.active .tabname' })
  const items = await page.evaluate(() => {
    if (location.origin !== 'https://q.futunn.com' || location.pathname !== '/nnq/topic-square'
      || document.querySelector('.tabs-scroll__link.active .tabname')?.textContent.trim() !== '市场热点') return []
    const topics = new Map<string, { id: string; title: string; url: string }>()
    for (const row of document.querySelectorAll('#app .list-item-main-title')) {
      const link = row.querySelector<HTMLAnchorElement>('a[href]')
      const id = link && /^https:\/\/q\.futunn\.com\/discussion\/([1-9]\d{0,19})(?:\?|$)/.exec(link.href)?.[1]
      const title = row.textContent.trim()
      if (id && title && !topics.has(id)) topics.set(id, { id, title: title.slice(0, 512), url: `https://q.futunn.com/discussion/${id}` })
      if (topics.size >= 20) break
    }
    return [...topics.values()]
  })
  if (!items.length) throw new Error('Futunn market-hot topics unavailable')
  return items
}

/** Futunn's community streams and original user and topic selections. */
export const futuCommunityFeed = defineFeedSource('富途牛牛社区', origin, {
  F1: {
    driver: 'local', browser: true, authentication: 'required', origin: recommend, args: {},
    authCookies: sessionCookies, read: readRecommendations,
  },
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: profile, args: {},
    authCookies: sessionCookies, networkOrigins: [origin], maxRequests: pages + authorsPerRead + 1,
    fields: { publishedAt: 'publishedAt' },
    read,
  },
  F3: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'community', argument: 'resource', pattern: '(?:[1-9][0-9]{0,19}|https://q\\.futunn\\.com/(?:hk/)?discussion/[1-9][0-9]{0,19}/?(?:\\?lang=zh-(?:cn|hk))?)' },
    parameters: [{ name: 'resource', required: true }], fields: { publishedAt: 'publishedAt' }, read: selectedPosts('discussion'),
  },
  F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: `${topicSquare}?lang=zh-cn`, args: {}, read: hotTopics },
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'account', argument: 'resource', pattern: '(?:[1-9][0-9]{0,19}|https://q\\.futunn\\.com/(?:hk/)?profile/[1-9][0-9]{0,19}/?(?:\\?lang=zh-(?:cn|hk))?)' },
    parameters: [{ name: 'resource', required: true }], fields: { publishedAt: 'publishedAt' }, read: selectedPosts('profile'),
  },
}, { loginUrl: origin + '/nnq' })
