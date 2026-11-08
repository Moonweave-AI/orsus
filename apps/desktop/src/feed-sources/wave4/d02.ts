/** Native topic, saved-item and search reads for Chinese forums. */
import { createHash } from 'node:crypto'
import {
  defineFeedSource, FeedAuthRequiredError, type FeedCommand,
  type LocalFeedReader, type OpenCliFeedDescriptor,
} from '../../feed-descriptor.ts'
import { d02DiscuzFeeds } from './d02-discuz.ts'
import { d02SiteFeeds } from './d02-public.ts'
import { d02DoubanFeeds } from './d02-douban.ts'
import { d02ItpubAuthor, d02ItpubBlogOperations } from './d02-itpub.ts'
import { d02OschinaFeeds } from './d02-oschina.ts'
import { d02SaltFeeds } from './d02-salt.ts'
import { d02ZhihuFeeds } from './d02-zhihu.ts'

const LINUX = 'https://linux.do'
const V2EX = 'https://www.v2ex.com'
const ITPUB = 'https://www.itpub.net'
const TIEBA = 'https://tieba.baidu.com'
const PAGE_LIMIT = 4
const TIEBA_FOLLOWED_BOARD_LIMIT = 8
const FIELDS = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt', summary: 'summary' }
const NUMERIC_ID = /^[1-9]\d{0,15}$/
const TIEBA_PORTRAIT = 'tb\\.1\\.[A-Za-z0-9]{1,20}\\.[A-Za-z0-9_-]{1,100}'
const TIEBA_PC_SIGN_SALT = '36770b1f34c9bbf2e7d1a99d2b82fa9e'
const WATCH_LEVELS = ['watching', 'tracking', 'watching-first-post']
const WATCH_FILTER = `in:${WATCH_LEVELS.join(',')}`
const DISCOURSE_TOPIC_PATH = /^\/t\/(?:(?:[^/]+)\/)?([1-9]\d{0,15})(?:\/([1-9]\d{0,8}))?\/?$/

interface ForumRow {
  id: string
  title: string
  url: string
  publishedAt?: string
  summary?: string
  content?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function id(value: unknown): string | undefined {
  const key = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof key === 'string' && NUMERIC_ID.test(key) ? key : undefined
}

function epochSeconds(value: unknown): string | undefined {
  const seconds = typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : value
  return typeof seconds === 'number' && Number.isInteger(seconds) && seconds > 0 && seconds <= 9_999_999_999
    ? new Date(seconds * 1000).toISOString() : undefined
}

function sameOriginUrl(value: string, origin: string): URL | undefined {
  const url = URL.parse(value, origin)
  return url?.origin === origin && !url.username && !url.password ? url : undefined
}

function pagedUrl(value: unknown, current: URL): URL | undefined {
  if (value === undefined || value === null) return undefined
  const url = typeof value === 'string' ? sameOriginUrl(value, current.origin) : undefined
  if (url && url.pathname === current.pathname.replace(/\.json$/, '')) url.pathname += '.json'
  if (!url || url.pathname !== current.pathname || url.hash
    || url.searchParams.getAll('page').length !== 1
    || !/^\d{1,5}$/.test(url.searchParams.get('page') ?? '')
    || Number(url.searchParams.get('page')) !== Number(current.searchParams.get('page') ?? 0) + 1
    || url.searchParams.get('q') !== current.searchParams.get('q')) {
    throw new Error('Invalid Discourse next page')
  }
  const expected = new URL(current)
  expected.searchParams.set('page', url.searchParams.get('page') ?? '')
  return expected
}

function session(context: Parameters<LocalFeedReader>[0]): typeof fetch {
  if (!context.sessionFetch) throw new Error('Platform browser session is unavailable')
  return context.sessionFetch
}

async function json(fetcher: typeof fetch, url: URL, authenticated = false): Promise<unknown> {
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (authenticated && response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Forum returned HTTP ${response.status}`)
  return response.json()
}

async function currentDiscourseUser(fetcher: typeof fetch): Promise<Record<string, unknown>> {
  const response = await fetcher(`${LINUX}/session/current.json`, { headers: { accept: 'application/json' } })
  if (response.status === 404 || response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Discourse session returned HTTP ${response.status}`)
  const payload: unknown = await response.json()
  const account = record(record(payload)?.current_user)
  if (!account) throw new Error('Invalid Discourse session response')
  return account
}

async function discourseUser(fetcher: typeof fetch): Promise<string> {
  const username = (await currentDiscourseUser(fetcher)).username
  if (typeof username !== 'string' || !/^[\p{L}\p{M}\d_.-]{1,60}$/u.test(username) || username === '.' || username === '..') {
    throw new Error('Invalid Discourse session response')
  }
  return username
}

async function discourseActor(fetcher: typeof fetch): Promise<string> {
  const actor = id((await currentDiscourseUser(fetcher)).id)
  if (!actor) throw new Error('Invalid Discourse account ID')
  return actor
}

async function tiebaActor(fetcher: typeof fetch): Promise<string> {
  const payload = await json(fetcher, new URL('/f/user/json_userinfo', TIEBA), true)
  if (payload === null) throw new FeedAuthRequiredError()
  const portrait = text(record(record(payload)?.data)?.user_portrait)
  if (!portrait || !/^[a-zA-Z0-9_.-]{1,160}$/.test(portrait)) throw new Error('Invalid Tieba account identity')
  return portrait
}

function topic(value: unknown): ForumRow | undefined {
  const data = record(value)
  const key = id(data?.id)
  const title = text(data?.title)
  if (!key || !title) return undefined
  const publishedAt = text(data?.created_at)
  return { id: key, title, url: `${LINUX}/t/${key}`, ...(publishedAt && { publishedAt }) }
}

function bookmark(value: unknown): ForumRow | undefined {
  const row = record(value)
  if (row?.bookmarkable_type !== 'Topic' && row?.bookmarkable_type !== 'Post') return undefined
  if (row.deleted === true || row.hidden === true) return undefined
  const key = id(row.id)
  const topicId = id(row.topic_id)
  const postNumber = id(row.linked_post_number)
  const title = text(row.title)
  const slug = text(row.slug)
  if (!key || !topicId || !postNumber || !title) throw new Error('Invalid Discourse bookmark')
  if (postNumber !== '1' && (!slug || slug === '.' || slug === '..' || slug.includes('/'))) {
    throw new Error('Invalid Discourse bookmark slug')
  }
  const url = postNumber === '1' ? `${LINUX}/t/${topicId}`
    : `${LINUX}/t/${encodeURIComponent(slug ?? '')}/${topicId}/${postNumber}`
  const publishedAt = text(row.created_at)
  return { id: key, title, url, ...(publishedAt && { publishedAt }) }
}

async function readDiscourseAccount(context: Parameters<LocalFeedReader>[0], saved: boolean): Promise<ForumRow[]> {
  const fetcher = session(context)
  const username = await discourseUser(fetcher)
  let url: URL | undefined = new URL(saved ? `/u/${encodeURIComponent(username)}/bookmarks.json` : '/filter.json', LINUX)
  if (!saved) url.searchParams.set('q', WATCH_FILTER)
  const items = new Map<string, ForumRow>()
  for (let page = 0; url && page < PAGE_LIMIT; page++) {
    const payload = record(await json(fetcher, url, true))
    const result = record(saved ? payload?.user_bookmark_list : payload?.topic_list)
    if (saved && Array.isArray(payload?.bookmarks) && payload.bookmarks.length === 0) break
    if (!saved && page === 0) {
      const options = result?.filter_option_info
      if (result?.filter !== 'filter' || !Array.isArray(options)
        || !WATCH_LEVELS.every(level => options.some(value => record(value)?.name === `in:${level}`))) {
        throw new Error('Discourse notification filters are unavailable')
      }
    }
    const values = saved ? result?.bookmarks : result?.topics
    if (!Array.isArray(values)) throw new Error('Invalid Discourse account list')
    for (const value of values) {
      const row = saved ? bookmark(value) : topic(value)
      if (!row && !saved) throw new Error('Invalid Discourse topic')
      if (row && !items.has(row.id)) items.set(row.id, row)
    }
    url = pagedUrl(saved ? result?.more_bookmarks_url : result?.more_topics_url, url)
  }
  return [...items.values()]
}

function command(origin: string, maxRequests: number, read: LocalFeedReader, browser = false): FeedCommand {
  return { driver: 'local', browser, args: {}, networkOrigins: [origin], maxRequests, fields: FIELDS, read }
}

function browserAccount(origin: string, cookie: string, maxRequests: number, read: LocalFeedReader): FeedCommand {
  return { ...command(origin, maxRequests, read, true), origin, authentication: 'required', authCookies: { url: origin, names: [cookie] } }
}

function resource(source: FeedCommand, kind: 'actor' | 'community' | 'query' | 'url', pattern: string): FeedCommand {
  if (source.driver !== 'local') throw new Error('Expected a local forum command')
  return { ...source, input: { kind, argument: 'resource', pattern }, parameters: [{ name: 'resource', required: true }] }
}

async function readDiscourseSearch(context: Parameters<LocalFeedReader>[0]): Promise<ForumRow[]> {
  const fetcher = session(context)
  const query = text(context.args.resource)
  if (!query || query.length > 200) throw new Error('Invalid Discourse search query')
  const url = new URL('/search.json', LINUX)
  url.searchParams.set('q', query)
  const payload = record(await json(fetcher, url, true))
  const grouped = record(payload?.grouped_search_result)
  if (!Array.isArray(payload?.posts) || !Array.isArray(grouped?.post_ids) || grouped.error) {
    throw new Error('Invalid Discourse search result')
  }
  if (grouped.post_ids.length === 0) return []
  if (!Array.isArray(payload.topics)) throw new Error('Invalid Discourse search topics')
  const topics = new Map<string, ForumRow>()
  const posts = new Map<string, Record<string, unknown>>()
  for (const value of payload.topics) {
    const row = topic(value)
    if (row) topics.set(row.id, row)
  }
  for (const value of payload.posts) {
    const post = record(value)
    const key = id(post?.id)
    if (key && post) posts.set(key, post)
  }
  const hits = new Map<string, ForumRow>()
  for (const postId of grouped.post_ids) {
    const key = id(postId)
    const post = key ? posts.get(key) : undefined
    const topicId = id(post?.topic_id)
    const row = topicId ? topics.get(topicId) : undefined
    const summary = text(post?.blurb)
    if (row && !hits.has(row.id)) hits.set(row.id, { ...row, ...(summary && { summary }) })
  }
  return [...hits.values()]
}

async function readDiscourseDetail(context: Parameters<LocalFeedReader>[0]): Promise<ForumRow[]> {
  const fetcher = session(context)
  const input = text(context.args.resource)
  const url = input && sameOriginUrl(input, LINUX)
  const target = url ? DISCOURSE_TOPIC_PATH.exec(url.pathname) : undefined
  const key = target?.[1]
  if (!url || !key || url.search || url.hash) throw new Error('Invalid Discourse topic URL')
  const postNumber = target[2] ?? '1'
  const endpoint = new URL(postNumber === '1' ? `/t/${key}.json` : `${url.pathname.replace(/\/$/, '')}.json`, LINUX)
  const payload = record(await json(fetcher, endpoint, true))
  const row = topic(payload)
  const posts = record(payload?.post_stream)?.posts
  if (row?.id !== key || !Array.isArray(posts)) throw new Error('Invalid Discourse topic response')
  const post = posts.map(record).find(value => id(value?.topic_id) === key && id(value?.post_number) === postNumber)
  const content = text(post?.cooked)
  if (!content) throw new Error('Discourse post is unavailable')
  return [{ ...row, url: url.href, content }]
}

function plain(html: string): string {
  return html.replace(/<[^>]*>/g, '').replace(/&(#\d+|#x[\da-f]+|amp|quot|apos|lt|gt|nbsp);/gi, (entity, value: string) => {
    switch (value.toLowerCase()) {
      case 'amp': return '&'
      case 'quot': return '"'
      case 'apos': return "'"
      case 'lt': return '<'
      case 'gt': return '>'
      case 'nbsp': return ' '
      default: {
        const code = value.toLowerCase().startsWith('#x') ? Number.parseInt(value.slice(2), 16) : Number(value.slice(1))
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity
      }
    }
  }).replace(/\s+/g, ' ').trim()
}

function attribute(tag: string, name: 'href' | 'class'): string {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return (match?.[1] ?? match?.[2] ?? '').replaceAll('&amp;', '&')
}

function links(html: string): { href: string; classes: string[]; title: string }[] {
  return Array.from(html.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a>/gi), match => ({
    href: attribute(match[1] ?? '', 'href'),
    classes: attribute(match[1] ?? '', 'class').split(/\s+/),
    title: plain(match[2] ?? ''),
  }))
}

async function readV2exFavorites(context: Parameters<LocalFeedReader>[0]): Promise<ForumRow[]> {
  const fetcher = session(context)
  const home = await fetcher(V2EX, { headers: { accept: 'text/html' } })
  if (!home.ok) throw new Error(`V2EX home returned HTTP ${home.status}`)
  const homeHtml = await home.text()
  if (links(homeHtml).some(link => link.classes.includes('top') && /^(?:https:\/\/(?:www|edge)\.v2ex\.com)?\/signin(?:\?|$)/.test(link.href))) {
    throw new FeedAuthRequiredError()
  }
  const items = new Map<string, ForumRow>()
  for (let page = 1; page <= PAGE_LIMIT; page++) {
    const url = new URL('/my/topics', V2EX)
    if (page > 1) url.searchParams.set('p', String(page))
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (response.status === 401 || (response.status >= 300 && response.status < 400)) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`V2EX favorites returned HTTP ${response.status}`)
    const html = await response.text()
    if (/<form\b[^>]*action=["']\/signin(?:[?"'])/i.test(html)) throw new FeedAuthRequiredError()
    const main = /<div\s+id=["']Main["'][^>]*>([\s\S]*?)<div\s+id=["']Bottom["']/i.exec(html)?.[1]
    if (!main) throw new Error('Invalid V2EX favorites page')
    const selected = [...main.matchAll(/<span\b[^>]*class=["']item_title["'][^>]*>([\s\S]*?)<\/span>/gi)]
      .flatMap(match => links(match[1] ?? '').filter(link => link.classes.includes('topic-link')))
    const countBefore = items.size
    for (const link of selected) {
      const target = sameOriginUrl(link.href, V2EX)
      const key = target && !target.search ? /^\/t\/([1-9]\d{0,15})$/.exec(target.pathname)?.[1] : undefined
      if (!key || !link.title) throw new Error('Invalid V2EX favorite topic')
      if (!items.has(key)) items.set(key, { id: key, title: link.title, url: `${V2EX}/t/${key}` })
    }
    if (selected.length === 0 && !/收藏的主题|收藏主题|Favorite Topics/i.test(main)) throw new Error('Unrecognized empty V2EX favorites page')
    if (selected.length < 20 || items.size === countBefore) break
  }
  return [...items.values()]
}

async function readV2exDetail(context: Parameters<LocalFeedReader>[0]): Promise<ForumRow[]> {
  const key = id(context.args.resource)
  if (!key) throw new Error('Invalid V2EX topic ID')
  const url = new URL('/api/topics/show.json', V2EX)
  url.searchParams.set('id', key)
  const payload = await json(context.fetch, url)
  const post = Array.isArray(payload) && payload.length === 1 ? record(payload[0]) : undefined
  const title = text(post?.title)
  if (id(post?.id) !== key || !title || post?.deleted !== 0 || typeof post.content !== 'string') {
    throw new Error('V2EX topic is unavailable')
  }
  return [{ id: key, title, url: `${V2EX}/t/${key}`, content: post.content }]
}

async function readTiebaDetail(context: Parameters<LocalFeedReader>[0]): Promise<ForumRow[]> {
  const key = id(context.args.resource)
  if (!key || !context.page) throw new Error('Invalid Tieba thread selection')
  const url = `${TIEBA}/p/${key}`
  await context.page.goto(url)
  const post = await context.page.evaluate(async () => {
    const readPost = () => ({
      url: location.origin + location.pathname,
      title: document.querySelector('.pb-title-wrap.pc-pb-title')?.textContent.replace(/-百度贴吧\s*$/, '').trim(),
      content: document.querySelector('.pb-content-wrap')?.textContent.trim(),
    })
    const first = readPost()
    if (first.title && first.content) return first
    return new Promise<ReturnType<typeof readPost>>((resolve) => {
      const settle = () => {
        observer.disconnect()
        clearTimeout(timer)
        resolve(readPost())
      }
      const observer = new MutationObserver(() => {
        const current = readPost()
        if (current.title && current.content) settle()
      })
      const timer = setTimeout(settle, 4000)
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true })
    })
  })
  if (post.url !== url || !post.title || !post.content) throw new Error('Tieba thread body is unavailable')
  return [{ id: key, title: post.title, url, content: post.content }]
}

async function readTiebaAuthor(context: Parameters<LocalFeedReader>[0]): Promise<ForumRow[]> {
  const portrait = text(context.args.resource)
  if (!portrait || !new RegExp(`^${TIEBA_PORTRAIT}$`).test(portrait)) throw new Error('Invalid Tieba author portrait')
  const items = new Map<string, ForumRow>()
  for (let page = 1; page <= PAGE_LIMIT; page++) {
    const params = signedTiebaPc({ _client_type: '20', pn: String(page), portrait, rn: '20', subapp_type: 'pc', type: '1' })
    const url = new URL('/c/u/feed/myThread', TIEBA)
    url.search = params.toString()
    const payload = record(await json(context.fetch, url))
    const data = record(payload?.data)
    if (payload?.error_code !== 0 || !data || (data.has_more !== 0 && data.has_more !== 1)) {
      throw new Error('Invalid Tieba authored topics response')
    }
    // The PC API can keep has_more set when the terminal page omits list.
    if (data.list == null) break
    if (!Array.isArray(data.list)) throw new Error('Invalid Tieba authored topics list')
    for (const entry of data.list) {
      const row = record(entry)
      if (row?.type !== 1) throw new Error('Tieba author topics returned a different content type')
      const thread = record(row.thread_info)
      if (row.private !== 0 || thread?.is_deleted === 1) continue
      const author = text(record(thread?.author)?.portrait)?.split('?')[0]
      const key = id(thread?.tid)
      const title = text(thread?.title)
      if (author !== portrait || !key || !title) throw new Error('Invalid Tieba authored topic')
      const publishedAt = epochSeconds(thread?.create_time)
      if (!items.has(key)) items.set(key, { id: key, title, url: `${TIEBA}/p/${key}`, ...(publishedAt && { publishedAt }) })
    }
    if (data.has_more === 0 || data.list.length === 0) break
  }
  return [...items.values()]
}

function signedTiebaPc(values: Record<string, string>): URLSearchParams {
  const params = new URLSearchParams(values)
  params.sort()
  // Tieba PC signs the sorted key-value pairs before query encoding.
  const signed = [...params].map(([key, value]) => `${key}=${value}`).join('')
  params.set('sign', createHash('md5').update(signed + TIEBA_PC_SIGN_SALT).digest('hex'))
  return params
}

async function readTiebaFollowing(context: Parameters<LocalFeedReader>[0]): Promise<ForumRow[]> {
  const fetcher = session(context)
  const headers = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }
  const following = await fetcher(`${TIEBA}/c/f/forum/forumGuide`, {
    method: 'POST', headers: { ...headers, 'subapp-type': 'hybrid' }, body: 'sort_type=3&call_from=3',
  })
  if (following.status === 401) throw new FeedAuthRequiredError()
  if (!following.ok) throw new Error(`Tieba followed boards returned HTTP ${following.status}`)
  const membership = record(await following.json())
  if (membership?.is_login === 0) throw new FeedAuthRequiredError()
  if (membership?.is_login !== 1 || membership.error_code !== 0 || !Array.isArray(membership.like_forum)) {
    throw new Error('Invalid Tieba followed boards')
  }
  const boards = new Map<string, string>()
  for (const value of membership.like_forum) {
    const board = record(value)
    const fid = id(board?.forum_id)
    const name = text(board?.forum_name)
    if (!fid || !name || name.length > 100) throw new Error('Invalid Tieba followed board')
    if (!boards.has(fid)) boards.set(fid, name)
    if (boards.size === TIEBA_FOLLOWED_BOARD_LIMIT) break
  }
  const items = new Map<string, ForumRow>()
  for (const [fid, name] of boards) {
    const params = signedTiebaPc({
      kw: encodeURIComponent(name), pn: '1', sort_type: '1', is_newfrs: '1', is_newfeed: '1',
      rn: '30', rn_need: '20', tbs: '', subapp_type: 'pc', _client_type: '20',
    })
    const response = await fetcher(`${TIEBA}/c/f/frs/page_pc`, {
      method: 'POST', headers: { ...headers, 'x-requested-with': 'XMLHttpRequest' }, body: params.toString(),
    })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`Tieba followed board returned HTTP ${response.status}`)
    const payload = record(await response.json())
    const cards = record(payload?.page_data)?.feed_list
    if (payload?.error_code !== 0 || !Array.isArray(cards)) throw new Error('Invalid Tieba followed board feed')
    for (const value of cards) {
      const card = record(value)
      if (card?.layout !== 'feed') continue
      const info = record(record(card.feed)?.business_info_map)
      if (id(info?.forum_id) !== fid) continue
      const key = id(info?.thread_id)
      const title = text(info?.title)
      const publishedAt = epochSeconds(info?.create_time)
      if (!key || !title || !publishedAt) throw new Error('Invalid Tieba followed topic')
      const excerpt = text(info?.abstract)
      if (!items.has(key)) items.set(key, {
        id: key, title, url: `${TIEBA}/p/${key}`, publishedAt,
        summary: excerpt ? `${name}吧 · ${excerpt}` : `${name}吧`,
      })
    }
  }
  return [...items.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

async function readItpubHot({ fetch }: Parameters<LocalFeedReader>[0]): Promise<ForumRow[]> {
  const url = new URL('/forum.php?mod=guide&view=hot', ITPUB)
  const response = await fetch(url, { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error(`ITPUB hot guide returned HTTP ${response.status}`)
  const html = new TextDecoder('gb18030').decode(await response.arrayBuffer())
  const activeTab = /<li\b[^>]*class=["']xw1 a["'][^>]*>\s*<a href=["']forum\.php\?mod=guide&amp;view=hot["']>最新热门<\/a>/i
  const main = /<div\s+id=["']threadlist["'][^>]*>([\s\S]*?)<div\s+class=["']bm bw0 pgs cl["']/i.exec(html)?.[1]
  if (!main || !activeTab.test(html)) throw new Error('Invalid ITPUB hot guide')
  const items = new Map<string, ForumRow>()
  for (const link of links(main)) {
    if (!link.classes.includes('xst') || !link.title) continue
    const target = sameOriginUrl(link.href, ITPUB)
    const key = target && !target.search ? /^\/thread-([1-9]\d{0,15})-1-1\.html$/.exec(target.pathname)?.[1] : undefined
    if (key && !items.has(key)) items.set(key, { id: key, title: link.title, url: `${ITPUB}/thread-${key}-1-1.html` })
  }
  if (items.size === 0 && !/<p class=["']emp["']>\s*暂时还没有帖子\s*<\/p>/.test(main)) {
    throw new Error('Unrecognized empty ITPUB hot guide')
  }
  return [...items.values()]
}

const v2exDetail = resource(command(V2EX, 1, readV2exDetail), 'community', '[1-9][0-9]{0,15}')
const tiebaDetail = resource(command(TIEBA, 1, readTiebaDetail, true), 'community', '[1-9][0-9]{0,15}')
const linuxDetail = resource(browserAccount(LINUX, '_t', 1, readDiscourseDetail), 'url', 'https://[^\\s]{1,2000}')
const linuxSearch = resource(browserAccount(LINUX, '_t', 1, readDiscourseSearch), 'query', '[^\\r\\n]{1,200}')
/** Discourse session credentials and the current stable Linux.do account ID. */
export const d02LinuxAuth = { url: LINUX, names: ['_t'], verifyActor: discourseActor }
/** Baidu browser credentials and the current Tieba profile portrait ID. */
export const d02TiebaAuth = { url: TIEBA, names: ['BDUSS'], verifyActor: tiebaActor }

/** Browser-backed account feeds and native forum search and detail commands. */
export const wave4D02Feeds: readonly OpenCliFeedDescriptor[] = [
  ...d02DiscuzFeeds,
  ...d02SiteFeeds,
  ...d02DoubanFeeds,
  ...d02OschinaFeeds,
  ...d02SaltFeeds,
  ...d02ZhihuFeeds,
  defineFeedSource('Linux.do', LINUX, {
    F2: { ...browserAccount(LINUX, '_t', PAGE_LIMIT + 1, context => readDiscourseAccount(context, false)), authCookies: d02LinuxAuth },
    F6: { ...browserAccount(LINUX, '_t', PAGE_LIMIT + 1, context => readDiscourseAccount(context, true)), authCookies: d02LinuxAuth },
  }, {
    loginUrl: `${LINUX}/login`,
    search: { flow: 'F3', command: { ...linuxSearch, authCookies: d02LinuxAuth } },
    detail: { input: 'url', command: { ...linuxDetail, authCookies: d02LinuxAuth, fields: { ...FIELDS, content: 'content', contentFormat: 'html' } } },
  }),
  defineFeedSource('V2EX', V2EX, { F6: browserAccount(V2EX, 'A2', PAGE_LIMIT + 1, readV2exFavorites) }, {
    loginUrl: `${V2EX}/signin`,
    detail: { input: 'id', command: { ...v2exDetail, fields: { ...FIELDS, content: 'content', contentFormat: 'text' } } },
  }),
  defineFeedSource('ITPUB', ITPUB, { F4: command(ITPUB, 1, readItpubHot), F5: d02ItpubAuthor }, d02ItpubBlogOperations),
  defineFeedSource('百度贴吧', TIEBA, {
    F2: { ...browserAccount(TIEBA, 'BDUSS', TIEBA_FOLLOWED_BOARD_LIMIT + 1, readTiebaFollowing), authCookies: d02TiebaAuth },
    F5: resource(command(TIEBA, PAGE_LIMIT, readTiebaAuthor), 'actor', TIEBA_PORTRAIT),
  }, {
    search: {
      flow: 'F3',
      command: {
        site: 'tieba', name: 'search', args: { page: 1 }, networkOrigins: [TIEBA],
        authentication: 'required', authCookies: d02TiebaAuth,
        input: { kind: 'query', argument: 'keyword', pattern: '[^\\r\\n]{1,200}' },
        fields: { ...FIELDS, summary: 'snippet' },
      },
    },
    detail: {
      input: 'id',
      command: { ...tiebaDetail, authentication: 'required', authCookies: d02TiebaAuth, fields: { ...FIELDS, content: 'content', contentFormat: 'text' } },
    },
  }),
]
