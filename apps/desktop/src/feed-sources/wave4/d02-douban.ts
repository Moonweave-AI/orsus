/** Douban group membership, group search and topic reading. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { browserFetch, fixedUrl, numericId, publicOperation, record, responseJson, text, type D02Item } from './d02-remote.ts'

const DOUBAN = 'https://www.douban.com'
const MOVIE = 'https://movie.douban.com'
const MOBILE = 'https://m.douban.com'
const ACCOUNT = 'https://accounts.douban.com'
const GROUP_API = '/rexxar/api/v2/group'
const BOARD_LIMIT = 8
const AUTHOR_PAGES = 2
const AUTHOR_PAGE_SIZE = 20
const GROUP_ID = /^\/group\/([a-z\d][a-z\d_-]{0,79})\/$/i
const TOPIC_ID = /^\/group\/topic\/([1-9]\d{0,16})\/$/
const AUTHOR_SELECTION = /^(?<group>[1-9]\d{0,16}):(?<author>[1-9]\d{0,16})$/

async function movieActor(fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(`${MOVIE}/`, { headers: { accept: 'text/html' } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Douban movie account page returned HTTP ${response.status}`)
  const html = await response.text()
  const nav = /<div\b[^>]*class="[^"]*\btop-nav-info\b[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1]
  if (nav && /<a\b[^>]*class="[^"]*\bnav-login\b/.test(nav)) throw new FeedAuthRequiredError()
  const link = /<a\b[^>]*href="([^"]*\/people\/[^"]+)"[^>]*>/.exec(nav ?? '')?.[1]
  const url = link && URL.parse(link, DOUBAN)
  const actor = url && url.origin === DOUBAN && !url.username && !url.password
    ? /^\/people\/([a-z\d_-]{1,96})\/?$/i.exec(url.pathname)?.[1] : undefined
  if (!actor) throw new Error('Douban movie account identity is unavailable')
  return actor
}

/** Browser credentials and current account menu for Douban's own watched films. */
export const d02DoubanMovieAuth = { url: MOVIE, names: ['dbcl2'], verifyActor: movieActor }

function canonical(path: string): string {
  return `${DOUBAN}${path}`
}

function doubanTime(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}+08:00` : undefined
}

function decode(value: string): string {
  return value.replace(/<[^>]+>/g, '').replaceAll('&quot;', '"').replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').trim()
}

async function memberships(page: NonNullable<Parameters<LocalFeedReader>[0]['page']>) {
  await page.goto(`${DOUBAN}/group/mine`)
  const result = await page.evaluate(() => {
    const owner = document.querySelector<HTMLAnchorElement>('.nav-user-account a.bn-more[href*="/people/"], .top-nav-info a[href*="/people/"]')
    const nav = document.querySelector('.nav-user-account, .top-nav-info')
    const signedIn = Boolean(owner || nav?.querySelector('a[href*="logout"], a[href*="signout"]'))
    const heading = document.querySelector('#content h1, h1')?.textContent.trim() ?? ''
    const list = document.querySelector('#content .article')
    const links = Array.from(list?.querySelectorAll<HTMLAnchorElement>(
      'dl a[href*="/group/"], .group-list a[href*="/group/"], .groups-list a[href*="/group/"]',
    ) ?? [])
      .flatMap((anchor) => {
        const name = anchor.textContent.trim() || anchor.getAttribute('title')?.trim()
        return name ? [{ href: anchor.href, name }] : []
      })
    return {
      url: location.href, signedIn, owner: owner?.getAttribute('href') ?? null, heading,
      empty: /还没有加入任何小组|尚未加入小组|没有加入小组/.test(list?.textContent ?? ''), links,
    }
  })
  if (fixedUrl(result.url, ACCOUNT)) throw new FeedAuthRequiredError()
  const landed = fixedUrl(result.url, DOUBAN)
  if (!landed || !/^\/group\/mine\/?$/.test(landed.pathname) || !/^(我的小组|我加入的小组)/.test(result.heading)) {
    throw new Error('Douban account group list unavailable or verification required')
  }
  if (!result.signedIn) throw new FeedAuthRequiredError()
  const profile = fixedUrl(result.owner, DOUBAN)
  const owner = profile && /^\/people\/([a-z\d_-]{1,96})\/?$/i.exec(profile.pathname)?.[1]
  if (!owner) throw new Error('Douban account identity is unavailable')
  const groups = new Map<string, string>()
  for (const link of result.links) {
    const href = fixedUrl(link.href, DOUBAN)
    const key = href && GROUP_ID.exec(href.pathname)?.[1]
    if (!key || ['explore', 'mine', 'search', 'create', 'topic', 'my_topics', 'my_replied_topics', 'help'].includes(key)) continue
    if (!groups.has(key)) groups.set(key, link.name)
  }
  if (groups.size === 0 && !result.empty) throw new Error('Unrecognized empty Douban group list')
  return { owner, groups }
}

async function following(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const page = context.page
  if (!page) throw new Error('Douban group browser session unavailable')
  const { owner, groups } = await memberships(page)
  if (groups.size === 0) return []
  const fetcher = browserFetch(context)
  await page.goto(`${MOBILE}/`)
  const items = new Map<string, D02Item>()
  for (const [group, name] of [...groups].slice(0, BOARD_LIMIT)) {
    const url = new URL(`${GROUP_API}/${group}/topics?start=0&count=10&sortby=new`, MOBILE)
    const result = record(await responseJson(fetcher, url))
    if (!Array.isArray(result?.topics) || result.start !== 0) throw new Error('Invalid Douban group topic list')
    for (const value of result.topics) {
      const topic = record(value)
      const key = numericId(topic?.id)
      const title = text(topic?.title)
      const href = fixedUrl(topic?.url, DOUBAN)
      if (topic?.is_ad === true) continue
      if (topic?.type !== 'topic' || !href || TOPIC_ID.exec(href.pathname)?.[1] !== key || !key || !title) {
        throw new Error('Invalid Douban group topic')
      }
      const publishedAt = doubanTime(topic.create_time)
      const abstract = text(topic.abstract)
      if (!items.has(key)) items.set(key, {
        id: `topic:${key}`, title, url: canonical(href.pathname), ...(publishedAt && { publishedAt }),
        summary: abstract ? `${name} · ${abstract}` : name,
      })
    }
  }
  const after = await memberships(page)
  if (after.owner !== owner || [...groups.keys()].some(group => !after.groups.has(group))) {
    throw new Error('Douban account membership changed while reading')
  }
  return [...items.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

async function authored(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const selection = AUTHOR_SELECTION.exec(text(context.args.resource) ?? '')?.groups
  if (!selection?.group || !selection.author) throw new Error('Select a Douban group ID and author ID')
  const { group, author } = selection
  const board = record(await responseJson(context.fetch, new URL(`${GROUP_API}/${group}`, MOBILE)))
  const boardUrl = fixedUrl(board?.url, DOUBAN)
  const boardName = text(board?.name)
  if (board?.type !== 'group' || numericId(board.id) !== group || boardUrl?.pathname !== `/group/${group}/`
    || !boardName || board.topics_list_hidden_reason !== '') throw new Error('Douban group topics are unavailable')
  const items = new Map<string, D02Item>()
  for (let page = 0; page < AUTHOR_PAGES; page++) {
    const start = page * AUTHOR_PAGE_SIZE
    const url = new URL(`${GROUP_API}/${group}/topics?start=${start}&count=${AUTHOR_PAGE_SIZE}&sortby=new`, MOBILE)
    const data = record(await responseJson(context.fetch, url))
    if (data?.start !== start || data.count !== AUTHOR_PAGE_SIZE || !Array.isArray(data.topics)
      || typeof data.total !== 'number' || !Number.isSafeInteger(data.total) || data.total < 0) {
      throw new Error('Invalid Douban group publication page')
    }
    for (const value of data.topics) {
      const topic = record(value)
      if (topic?.is_ad === true) continue
      const owner = record(topic?.author)
      const ownerId = numericId(owner?.id)
      if (topic?.type !== 'topic' || !ownerId) throw new Error('Invalid Douban topic author')
      if (ownerId !== author) continue
      const id = numericId(topic.id)
      const title = text(topic.title)
      const link = fixedUrl(topic.url, DOUBAN)
      if (!id || !link || TOPIC_ID.exec(link.pathname)?.[1] !== id || !title) throw new Error('Invalid Douban authored topic')
      const publishedAt = doubanTime(topic.create_time)
      if (!items.has(id)) items.set(id, { id: `topic:${id}`, title, url: canonical(link.pathname),
        ...(publishedAt && { publishedAt }), summary: boardName })
    }
    if (start + AUTHOR_PAGE_SIZE >= data.total || data.topics.length === 0) break
  }
  return [...items.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

async function groupSearch(fetcher: typeof fetch, query: string): Promise<D02Item[]> {
  const url = new URL('/search/', MOBILE)
  url.searchParams.set('query', query)
  url.searchParams.set('type', '1019')
  const response = await fetcher(url, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`Douban search returned HTTP ${response.status}`)
  const body = await response.text()
  const groups = /<span class="search-results-modules-name">\s*小组\s*<\/span>\s*<ul class="search_results_subjects">([\s\S]*?)<\/ul>/
    .exec(body)?.[1]
  if (!groups) {
    if (/<ul class="search-results">\s*<span class="search-exception">没有搜索到，换个关键词吧。<\/span>\s*<\/ul>/.test(body)) return []
    throw new Error('Invalid Douban group search result')
  }
  const items = new Map<string, D02Item>()
  for (const entry of groups.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const href = fixedUrl(entry[1], MOBILE)
    const key = href && GROUP_ID.exec(href.pathname)?.[1]
    const title = decode(/<span class="subject-title">([\s\S]*?)<\/span>/.exec(entry[2] ?? '')?.[1] ?? '')
    if (!href || !key || !title || items.has(key)) continue
    items.set(key, { id: `group:${key}`, title, url: canonical(href.pathname) })
  }
  if (items.size === 0) throw new Error('Douban group search result contains no valid groups')
  return [...items.values()]
}

async function topicSearch(fetcher: typeof fetch, query: string): Promise<D02Item[]> {
  const url = new URL('/group/search', DOUBAN)
  url.search = new URLSearchParams({ q: query, cat: '1013' }).toString()
  const response = await fetcher(url, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`Douban topic search returned HTTP ${response.status}`)
  const body = await response.text()
  const heading = decode(/<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(body)?.[1] ?? '')
  if (heading !== `讨论搜索：${query}`) throw new Error('Invalid Douban topic search query response')
  const table = /<table class="olt">([\s\S]*?)<\/table>/.exec(body)?.[1]
  if (!table) {
    if (/<p class="no-result">\s*没有找到与“/.test(body)) return []
    throw new Error('Invalid Douban topic search results')
  }
  const items = new Map<string, D02Item>()
  for (const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const content = row[1] ?? ''
    const anchor = /<td class="td-subject">\s*<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(content)
    const href = fixedUrl(anchor?.[1], DOUBAN)
    const id = href && TOPIC_ID.exec(href.pathname)?.[1]
    const title = decode(anchor?.[2] ?? '')
    if (!href || !id || !title || items.has(id)) continue
    const board = decode(/<td>\s*<a\b[^>]*href="https:\/\/www\.douban\.com\/group\/[a-z\d_-]+\/"[^>]*>([\s\S]*?)<\/a>/.exec(content)?.[1] ?? '')
    const publishedAt = doubanTime(/<td class="td-time" title="([^"]+)"/.exec(content)?.[1])
    items.set(id, { id: `topic:${id}`, title, url: canonical(href.pathname), ...(board && { summary: board }),
      ...(publishedAt && { publishedAt }) })
  }
  if (items.size === 0) throw new Error('Douban topic search result contains no valid topics')
  return [...items.values()]
}

async function search(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const query = text(context.args.resource)
  if (!query || query.length > 200) throw new Error('Invalid Douban group query')
  const groups = await groupSearch(context.fetch, query)
  const topics = await topicSearch(context.fetch, query)
  return [...groups, ...topics]
}

async function detail(context: Parameters<LocalFeedReader>[0]): Promise<D02Item[]> {
  const url = fixedUrl(context.args.resource, DOUBAN) ?? fixedUrl(context.args.resource, MOBILE)
  const topic = url && TOPIC_ID.exec(url.pathname)?.[1]
  const group = url && GROUP_ID.exec(url.pathname)?.[1]
  const key = topic ?? group
  if (!url || !key) throw new Error('Invalid Douban group item URL')
  const result = record(await responseJson(context.fetch, new URL(`${GROUP_API}/${topic ? 'topic/' : ''}${key}`, MOBILE)))
  const kind = topic ? 'topic' : 'group'
  const returned = numericId(result?.id)
  const canonicalUrl = fixedUrl(result?.url, DOUBAN)
  const title = text(topic ? result?.title : result?.name)
  const content = text(topic ? result?.content : result?.desc)
  if (!returned || !canonicalUrl || result?.type !== kind
    || (topic ? returned !== key : returned !== key && canonicalUrl.pathname !== url.pathname)
    || (topic ? TOPIC_ID.exec(canonicalUrl.pathname)?.[1] !== key || result.is_private === true
      : !GROUP_ID.test(canonicalUrl.pathname)) || !title || !content) {
    throw new Error('Douban group item is unavailable')
  }
  const format = topic && result.is_richtext === true ? 'html' : 'text'
  const publishedAt = doubanTime(result.create_time)
  return [{ id: `${kind}:${returned}`, title, url: canonical(canonicalUrl.pathname), content: { text: content, format }, ...(publishedAt && { publishedAt }) }]
}

/** Douban groups with native membership and content reads. */
export const d02DoubanFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('豆瓣小组', DOUBAN, {
    F2: {
      driver: 'local', browser: true, args: {}, networkOrigins: [MOBILE], maxRequests: BOARD_LIMIT,
      authentication: 'required', authCookies: { url: DOUBAN, names: ['dbcl2'] }, read: following,
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: [MOBILE], maxRequests: AUTHOR_PAGES + 1,
      input: { kind: 'account', argument: 'resource', pattern: AUTHOR_SELECTION.source.slice(1, -1) },
      parameters: [{ name: 'resource', required: true }], read: authored,
    },
  }, {
    loginUrl: `${ACCOUNT}/passport/login`,
    search: { flow: 'F3', command: { ...publicOperation(MOBILE, 'query', search, 2), networkOrigins: [MOBILE, DOUBAN] } },
    detail: { input: 'url', command: publicOperation(MOBILE, 'url', detail) },
  }),
]
