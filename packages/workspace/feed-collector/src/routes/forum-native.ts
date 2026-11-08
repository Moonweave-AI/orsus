/** Provider-native public forum lists, searches, and exact item readers. */
import { parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../input-routes.ts'
import { parseFeed } from '../parse.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../public-api.ts'
import type { FeedItemBody, ParsedFeedItem } from '../types.ts'

const V2EX = 'https://www.v2ex.com'
const DEV = 'https://dev.to'
const DEV_MEDIA = 'application/vnd.forem.api-v1+json'
const ELEDUCK = 'https://eleduck.com'
const ELEDUCK_API = 'https://svc.eleduck.com/api/v1'
const ALIGNMENT = 'https://www.alignmentforum.org'
const STACK_API = 'https://api.stackexchange.com/2.3'
const STACK_SOURCE = 'Stack Exchange Network'
const STACK_META = 'meta.stackexchange.com'
const DIGITS = /^[1-9][0-9]{0,15}$/
const ELEDUCK_ID = /^[A-Za-z0-9]{6,8}$/
const ALIGNMENT_ID = /^[A-Za-z0-9]{8,40}$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function numericId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value)
  return typeof value === 'string' && DIGITS.test(value) ? value : undefined
}

function https(value: unknown): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : undefined
  return url?.protocol === 'https:' && !url.username && !url.password && !url.port ? url : undefined
}

function apiUrl(endpoint: string, params: Record<string, string>): URL {
  const url = new URL(endpoint)
  url.search = new URLSearchParams(params).toString()
  return url
}

function htmlBody(value: unknown): FeedItemBody | undefined {
  const body = text(value)
  return body ? { text: body, format: 'html' } : undefined
}

function* elements(node: DefaultTreeAdapterTypes.Node): IterableIterator<DefaultTreeAdapterTypes.Element> {
  if ('attrs' in node) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
}

function attr(node: DefaultTreeAdapterTypes.Element, name: string): string | undefined {
  return node.attrs.find(value => value.name === name)?.value
}

function v2exTopic(value: unknown): string | undefined {
  const url = https(value)
  if (!url || (url.origin !== V2EX && url.origin !== 'https://v2ex.com')) return undefined
  return /^\/t\/([1-9][0-9]{0,15})\/?$/.exec(url.pathname)?.[1]
}

const v2exSearch: NativeFeedSearchRoute = {
  sourceName: 'V2EX', flow: 'F5', accept: 'application/json',
  // V2EX's public search box delegates topic text search to SoV2EX.
  resolve: query => apiUrl('https://www.sov2ex.com/api/search', { q: query }),
  parse(body) {
    const response = record(JSON.parse(body))
    if (response.timed_out !== false || !Array.isArray(response.hits)) throw new Error('Invalid SoV2EX search')
    return response.hits.flatMap((value): ParsedFeedItem[] => {
      const hit = record(value)
      const topic = record(hit._source)
      const id = numericId(topic.id)
      const title = text(topic.title)
      return id && numericId(hit._id) === id && title ? [{ id, title, url: `${V2EX}/t/${id}` }] : []
    })
  },
}

const v2exDetail: NativeFeedDetailRoute = {
  sourceName: 'V2EX', accept: 'application/json',
  resolve(item) {
    const id = v2exTopic(item.url)
    return id ? apiUrl(`${V2EX}/api/topics/show.json`, { id }) : undefined
  },
  parse(body, item) {
    const response: unknown = JSON.parse(body)
    if (!Array.isArray(response) || response.length !== 1) return undefined
    const topic = record(response[0])
    const expected = v2exTopic(item.url)
    return expected && numericId(topic.id) === expected && v2exTopic(topic.url) === expected && topic.deleted === 0
      ? htmlBody(topic.content_rendered) : undefined
  },
}

function devPath(value: unknown): string | undefined {
  const url = https(value)
  return url?.origin === DEV && /^\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname) ? url.pathname : undefined
}

const devSearch: NativeFeedSearchRoute = {
  sourceName: 'Dev.to', flow: 'F5', accept: DEV_MEDIA,
  resolve: query => apiUrl(`${DEV}/api/articles/search`, { q: query, per_page: '20' }),
  parse(body) {
    const rows: unknown = JSON.parse(body)
    if (!Array.isArray(rows)) throw new Error('Invalid DEV article search')
    return rows.flatMap((value): ParsedFeedItem[] => {
      const article = record(value)
      const id = numericId(article.id)
      const path = devPath(article.url)
      const title = text(article.title)
      const summary = text(article.description)
      const publishedAt = text(article.published_at)
      return id && path && path === article.path && title && article.type_of === 'article'
        ? [{ id, title, url: DEV + path, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }] : []
    })
  },
}

const devDetail: NativeFeedDetailRoute = {
  sourceName: 'Dev.to', accept: DEV_MEDIA,
  resolve(item) {
    const path = devPath(item.url)
    return path ? new URL(`${DEV}/api/articles${numericId(item.id) ? '/' + item.id : path}`) : undefined
  },
  parse(body, item) {
    const article = record(JSON.parse(body))
    const path = devPath(item.url)
    const id = numericId(item.id)
    return article.type_of === 'article' && path && devPath(article.url) === path && article.path === path
      && (!id || numericId(article.id) === id) ? htmlBody(article.body_html) : undefined
  },
}

function isEleduckPublic(post: Record<string, unknown>): boolean {
  return post.visibility === 'public' && post.hide === false && post.deleted === false
    && (post.status === 'published' || post.status === 'closed')
}

const eleduckSearch: NativeFeedSearchRoute = {
  sourceName: '电鸭社区', flow: 'F5', accept: 'application/json',
  resolve: query => apiUrl(`${ELEDUCK_API}/posts/search`, { q: query, page: '1', job: 'false' }),
  parse(body) {
    const posts = record(JSON.parse(body)).posts
    if (!Array.isArray(posts)) throw new Error('Invalid Eleduck search')
    return posts.flatMap((value): ParsedFeedItem[] => {
      const post = record(value)
      const id = text(post.id)
      const title = text(post.title)
      const publishedAt = text(post.published_at)
      const summary = text(post.summary)
      return id && ELEDUCK_ID.test(id) && title && isEleduckPublic(post)
        ? [{ id, title, url: `${ELEDUCK}/posts/${id}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }] : []
    })
  },
}

const eleduckDetail: NativeFeedDetailRoute = {
  sourceName: '电鸭社区', accept: 'application/json',
  resolve: item => ELEDUCK_ID.test(item.id) && item.url === `${ELEDUCK}/posts/${item.id}`
    ? new URL(`${ELEDUCK_API}/posts/${item.id}`) : undefined,
  parse(body, item) {
    const post = record(record(JSON.parse(body)).post)
    return post.id === item.id && isEleduckPublic(post) && post.paid_type === 'free' ? htmlBody(post.content) : undefined
  },
}

function alignmentPost(value: unknown): { id: string; url: URL } | undefined {
  const url = https(value)
  if (url?.origin !== ALIGNMENT) return undefined
  const match = /^\/posts\/([A-Za-z0-9]{8,40})(?:\/[a-z0-9-]{1,180})?\/?$/.exec(url.pathname)
  const id = match?.[1]
  return id ? { id, url: new URL(url.pathname, ALIGNMENT) } : undefined
}

const alignmentSearch: NativeFeedSearchRoute = {
  sourceName: 'Alignment Forum', flow: 'F5', accept: 'application/json',
  resolve: () => new URL('/api/search', ALIGNMENT),
  postJson: query => JSON.stringify({
    options: { emptyStringSearchResults: 'empty' },
    queries: [{ indexName: 'posts', params: { query, hitsPerPage: 20, facetFilters: [['af:true']] } }],
  }),
  parse(body, query) {
    const response: unknown = JSON.parse(body)
    const result = Array.isArray(response) && response.length === 1 ? record(response[0]) : {}
    if (result.index !== 'posts' || result.query !== query || !Array.isArray(result.hits)) throw new Error('Invalid Alignment Forum search')
    return result.hits.flatMap((value): ParsedFeedItem[] => {
      const post = record(value)
      const id = text(post.objectID)
      const title = text(post.title)
      const publishedAt = text(post.postedAt)
      if (!id || !ALIGNMENT_ID.test(id) || !title || post.af !== true) return []
      const slug = typeof post.slug === 'string' && /^[a-z0-9-]{1,180}$/.test(post.slug) ? '/' + post.slug : ''
      return [{ id, title, url: `${ALIGNMENT}/posts/${id}${slug}`, ...(publishedAt && { publishedAt }) }]
    })
  },
}

const alignmentDetail: NativeFeedDetailRoute = {
  sourceName: 'Alignment Forum', accept: 'text/html',
  resolve: item => alignmentPost(item.url)?.url,
  parse(body, item) {
    const expected = alignmentPost(item.url)
    const page = [...elements(parse(body))]
    const canonical = page.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
    if (!expected || !canonical || alignmentPost(attr(canonical, 'href'))?.id !== expected.id) return undefined
    const content = page.find(node => attr(node, 'class')?.split(/\s+/).includes('PostsPage-postContent'))
    return content && htmlBody(serialize(content))
  },
}

function stackSite(host: string): string | undefined {
  const network = /^([a-z0-9][a-z0-9-]*(?:\.meta)?)\.stackexchange\.com$/.exec(host)?.[1]
  if (network) return network
  if (/^(?:meta\.)?(?:superuser|serverfault|askubuntu)\.com$|^stackapps\.com$/.test(host)) return host.slice(0, -4)
  if (/^(?:[a-z]{2,8}\.)?(?:meta\.)?stackoverflow\.com$/.test(host)) return host.slice(0, -4)
  return /^(?:meta\.)?mathoverflow\.net$/.test(host) ? host : undefined
}

function stackSiteHost(site: string): string {
  if (site.endsWith('.net')) return site
  if (/(?:^|\.)(?:stackoverflow|superuser|serverfault|askubuntu|stackapps)$/.test(site)) return `${site}.com`
  return `${site}.stackexchange.com`
}

function stackQuery(query: string): { site: string; host: string; terms: string } {
  const selection = /^site:([^\s]+)\s+(.+)$/is.exec(query)
  const host = selection?.[1]?.toLowerCase() ?? STACK_META
  const terms = selection?.[2] ?? query
  const site = stackSite(host)
  if (!site || /^site:/i.test(terms) || !terms.trim()) throw new Error('Select a Stack Exchange site by its hostname and supply a query')
  return { site, host, terms }
}

function stackQuestion(value: unknown): { host: string; question: string; answer?: string; url: URL } | undefined {
  const url = https(value)
  if (!url || !stackSite(url.hostname)) return undefined
  const match = /^\/(?:questions|q)\/([1-9][0-9]{0,15})(?:\/[^/]+)?(?:\/([1-9][0-9]{0,15}))?\/?$/.exec(url.pathname)
  const question = match?.[1]
  if (!question) return undefined
  const fragment = numericId(url.hash.slice(1))
  const answer = match[2] ?? (fragment !== question ? fragment : undefined)
  return { host: url.hostname, question, ...(answer && { answer }), url }
}

function stackRows(body: string): readonly unknown[] {
  const response = record(JSON.parse(body))
  if (response.error_id !== undefined || !Array.isArray(response.items)) throw new Error('Invalid Stack Exchange response')
  return response.items
}

function unixDate(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000
    ? new Date(value * 1000).toISOString() : undefined
}

/** Newest questions and their public bodies for a selected Stack Exchange network site. */
export const stackNetworkQuestions: FeedInputAdapter = {
  input: 'site', flows: ['F3'], format: 'json', fixedOrigin: new URL(STACK_API).origin,
  resolve(input, flow) {
    const value = input.trim().toLowerCase()
    const selected = https(value.includes('://') ? value : `https://${value}`)
    if (flow !== 'F3' || !selected || selected.pathname !== '/' || selected.search || selected.hash) return undefined
    const site = stackSite(selected.hostname)
    if (!site || stackSiteHost(site) !== selected.hostname) return undefined
    return apiUrl(`${STACK_API}/questions`, { site, filter: 'withbody', pagesize: '15', sort: 'creation', order: 'desc' })
  },
  async readFixed(url, fetcher) {
    const site = url.searchParams.get('site')
    if (!site) throw new Error('Missing Stack Exchange site')
    const expected = stackSiteHost(site)
    const response = await fetcher(url, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Stack Exchange questions returned HTTP ${response.status}`)
    return stackRows(await response.text()).map((value) => {
      const question = record(value)
      const link = stackQuestion(question.link)
      const title = text(question.title)
      const publishedAt = unixDate(question.creation_date)
      if (!link || link.host !== expected || link.answer || link.question !== numericId(question.question_id) || !title || !publishedAt) {
        throw new Error('Stack Exchange returned a question outside the selected site')
      }
      const content = htmlBody(question.body)
      return { id: `${expected}:${link.question}`, title: nodeText(parse(title)), url: link.url.href, publishedAt, ...(content && { content }) }
    })
  },
}

const stackSearch: NativeFeedSearchRoute = {
  sourceName: STACK_SOURCE, flow: 'F5', accept: 'application/json',
  resolve(query) {
    const { site, terms } = stackQuery(query)
    return apiUrl(`${STACK_API}/search/advanced`, { site, q: terms, pagesize: '20', sort: 'relevance', order: 'desc' })
  },
  parse(body, query) {
    const { host } = stackQuery(query ?? '')
    return stackRows(body).flatMap((value): ParsedFeedItem[] => {
      const question = record(value)
      const link = stackQuestion(question.link)
      const title = text(question.title)
      const publishedAt = unixDate(question.creation_date)
      return link?.host === host && !link.answer && link.question === numericId(question.question_id) && title
        ? [{ id: `${host}:${link.question}`, url: link.url.href, title, ...(publishedAt && { publishedAt }) }] : []
    })
  },
}

const stackDetail: NativeFeedDetailRoute = {
  sourceName: STACK_SOURCE, accept: 'application/json',
  resolve(item) {
    const link = stackQuestion(item.url)
    const site = link && stackSite(link.host)
    if (!link || !site) return undefined
    return apiUrl(`${STACK_API}/${link.answer ? 'answers/' + link.answer : 'questions/' + link.question}`, { site, filter: 'withbody' })
  },
  parse(body, item) {
    const expected = stackQuestion(item.url)
    const rows = stackRows(body)
    if (!expected || rows.length !== 1) return undefined
    const value = record(rows[0])
    if (numericId(value.question_id) !== expected.question) return undefined
    if (expected.answer) return numericId(value.answer_id) === expected.answer ? htmlBody(value.body) : undefined
    const returned = stackQuestion(value.link)
    return returned?.host === expected.host && returned.question === expected.question && !returned.answer
      ? htmlBody(value.body) : undefined
  },
}

const GFAN = 'https://www.gfan.com'
const KANXUE = 'https://bbs.kanxue.com'
const LOBSTERS = 'https://lobste.rs'
const POJIE = 'https://www.52pojie.cn'

function hasClass(node: DefaultTreeAdapterTypes.Element, name: string): boolean {
  return attr(node, 'class')?.split(/\s+/u).includes(name) ?? false
}

function nodeText(node: DefaultTreeAdapterTypes.Node): string {
  if ('value' in node) return node.value
  return 'childNodes' in node ? node.childNodes.map(nodeText).join('') : ''
}

function canonical(page: readonly DefaultTreeAdapterTypes.Element[]): string | undefined {
  const link = page.find(node => node.tagName === 'link' && attr(node, 'rel') === 'canonical')
  return link && attr(link, 'href')
}

function exactPath(value: unknown, origin: string, path: RegExp): string | undefined {
  const url = https(value)
  return url?.origin === origin ? path.exec(url.pathname)?.[1] : undefined
}

function gfanArticle(value: unknown): string | undefined {
  return exactPath(value, GFAN, /^\/info\/([1-9][0-9]{0,15})\.html$/)
}

const gfanDetail: NativeFeedDetailRoute = {
  sourceName: '机锋论坛', accept: 'text/html',
  resolve: item => gfanArticle(item.url) === item.id ? new URL(`/info/${item.id}.html`, GFAN) : undefined,
  parse(body, item) {
    const page = [...elements(parse(body))]
    const binding = page.find(node => node.tagName === 'script' && /\bvar tid\s*=\s*[1-9][0-9]{0,15};/.test(nodeText(node)))
    if (!binding || /\bvar tid\s*=\s*([1-9][0-9]{0,15});/.exec(nodeText(binding))?.[1] !== item.id) return undefined
    const layout = page.find(node => hasClass(node, 'article-detail-container'))
    const article = layout && [...elements(layout)].find(node => hasClass(node, 'ql-content-pp'))
    return article && htmlBody(serialize(article))
  },
}

function pojieThread(value: unknown): string | undefined {
  const url = https(value)
  if (url?.origin !== POJIE) return undefined
  if (url.pathname === '/forum.php' && url.searchParams.get('mod') === 'viewthread') return numericId(url.searchParams.get('tid'))
  return /^\/thread-([1-9][0-9]{0,15})-1-1\.html$/.exec(url.pathname)?.[1]
}

function pojieSearchUrl(query: string): URL {
  return apiUrl('https://cn.bing.com/search', { q: `${query} site:52pojie.cn`, format: 'rss', form: 'AWRE' })
}

const pojieSearch: NativeFeedSearchRoute = {
  sourceName: '52破解', flow: 'F5', accept: 'application/rss+xml, application/xml',
  // The forum's anonymous search submits this site-qualified query to Bing.
  resolve: pojieSearchUrl,
  parse(body, query) {
    if (!query) throw new Error('Missing 52pojie search query')
    return parseFeed(body, pojieSearchUrl(query).href).flatMap((result): ParsedFeedItem[] => {
      const id = pojieThread(result.url)
      return id ? [{ id, title: result.title, url: `${POJIE}/thread-${id}-1-1.html`, ...(result.summary && { summary: result.summary }) }] : []
    })
  },
}

const pojieDetail: NativeFeedDetailRoute = {
  sourceName: '52破解', accept: 'text/html', encoding: 'gbk', desktopPreferred: 'anonymous',
  resolve(item) {
    const id = pojieThread(item.url)
    return id && (!numericId(item.id) || item.id === id) ? new URL(`/thread-${id}-1-1.html`, POJIE) : undefined
  },
  parse(body, item) {
    const expected = pojieThread(item.url)
    const page = [...elements(parse(body))]
    if (!expected || pojieThread(canonical(page)) !== expected) return undefined
    const anchor = page.find(node => node.tagName === 'a' && /^postnum[0-9]+$/.test(attr(node, 'id') ?? '')
      && attr(node, 'href') === `thread-${expected}-1-1.html`)
    const post = anchor && page.find(node => attr(node, 'id') === attr(anchor, 'id')?.replace(/^postnum/, 'postmessage_'))
    if (!post || [...elements(post)].some(node => hasClass(node, 'locked'))) return undefined
    return htmlBody(serialize(post))
  },
}

function kanxueThread(value: unknown): string | undefined {
  return exactPath(value, KANXUE, /^\/thread-([1-9][0-9]{0,15})\.htm$/)
}

const kanxueDetail: NativeFeedDetailRoute = {
  sourceName: '看雪论坛', accept: 'text/html', desktopPreferred: 'signed-in',
  resolve(item) {
    const id = kanxueThread(item.url)
    return id ? new URL(`/thread-${id}.htm`, KANXUE) : undefined
  },
  parse(body, item) {
    const expected = kanxueThread(item.url)
    const page = [...elements(parse(body))]
    const sameThread = page.some(node => node.tagName === 'script'
      && /\bvar threadid\s*=\s*'([1-9][0-9]{0,15})';/.exec(nodeText(node))?.[1] === expected)
    if (!expected || !sameThread) return undefined
    const card = page.find(node => hasClass(node, 'message_card'))
    const message = card && [...elements(card)].find(node => hasClass(node, 'message') && attr(node, 'isfirst') === '1')
    const content = message && [...elements(message)].find(node => hasClass(node, 'js-message-html'))
    return content && htmlBody(serialize(content))
  },
}

function lobstersStory(value: unknown): string | undefined {
  return exactPath(value, LOBSTERS, /^\/s\/([a-z0-9]{6})(?:\/[a-z0-9_]+)?\/?$/)
}

const lobstersSearch: NativeFeedSearchRoute = {
  sourceName: 'Lobsters', flow: 'F5', accept: 'text/html',
  resolve: query => apiUrl(`${LOBSTERS}/search`, { q: query, what: 'stories', order: 'relevance' }),
  parse(body, query) {
    const page = [...elements(parse(body))]
    const results = page.find(node => hasClass(node, 'searchresults'))
    const reportedQuery = results && [...elements(results)].find(node => hasClass(node, 'searchq'))
    const heading = results && [...elements(results)].find(node => hasClass(node, 'heading'))
    if (!reportedQuery || nodeText(reportedQuery).trim() !== query || !heading) throw new Error('Invalid Lobsters search')
    const list = page.find(node => node.tagName === 'ol' && hasClass(node, 'stories'))
    if (!list && !/^0 results? for$/.test(nodeText(heading).trim())) throw new Error('Missing Lobsters search results')
    if (!list) return []
    return [...elements(list)].flatMap((row): ParsedFeedItem[] => {
      const id = attr(row, 'data-shortid')
      if (row.tagName !== 'li' || !id || !hasClass(row, 'story') || attr(row, 'id') !== `story_${id}`) return []
      const children = [...elements(row)]
      const heading = children.find(node => node.tagName === 'h2' && hasClass(node, 'link'))
      const title = heading && text(nodeText(heading))
      const link = children.find(node => node.tagName === 'a' && hasClass(node, 'mobile_comments'))
      const url = link && URL.parse(attr(link, 'href') ?? '', LOBSTERS)
      const time = children.find(node => node.tagName === 'time')
      const publishedAt = time && unixDate(Number(attr(time, 'data-at-unix')))
      return title && url && lobstersStory(url.href) === id
        ? [{ id, title, url: url.href, ...(publishedAt && { publishedAt }) }] : []
    })
  },
}

const lobstersDetail: NativeFeedDetailRoute = {
  sourceName: 'Lobsters', accept: 'application/json',
  resolve(item) {
    const id = lobstersStory(item.url)
    return id ? new URL(`/s/${id}.json`, LOBSTERS) : undefined
  },
  parse(body, item) {
    const story = record(JSON.parse(body))
    const expected = lobstersStory(item.url)
    return expected && story.short_id === expected && lobstersStory(story.comments_url) === expected
      ? htmlBody(story.description) : undefined
  },
}

function xenForoThread(value: unknown, origin: string): string | undefined {
  return exactPath(value, origin, /^\/threads\/(?:[^/]+\.)?([1-9][0-9]{0,15})\/?$/)
}

function xenForoPage(page: readonly DefaultTreeAdapterTypes.Element[], template: string): DefaultTreeAdapterTypes.Element | undefined {
  return page.find(node => node.tagName === 'html' && attr(node, 'data-template') === template)
}

function xenForoSearch(sourceName: 'ResetEra' | 'NeoGAF', origin: string): NativeFeedSearchRoute {
  return {
    sourceName, flow: 'F5',
    resolve: () => new URL('/search/', origin),
    read: {
      maxRequests: 3,
      async get(url, fetcher, query) {
        const landing = await fetcher(url, { headers: { accept: 'text/html' } })
        const page = [...elements(parse(await landing.text()))]
        if (!xenForoPage(page, 'search_form')) throw new Error(`Invalid ${sourceName} search form`)
        const form = page.find(node => node.tagName === 'form' && attr(node, 'action') === '/search/search'
          && attr(node, 'method')?.toLowerCase() === 'post')
        const tokenInput = form && [...elements(form)].find(node => node.tagName === 'input' && attr(node, 'name') === '_xfToken')
        const token = tokenInput && attr(tokenInput, 'value')
        const csrf = landing.headers.getSetCookie().map(cookie => /^xf_csrf=([A-Z0-9%_-]+);/i.exec(cookie)?.[0].slice(0, -1))
          .find(cookie => cookie !== undefined)
        if (!token || !/^\d{1,16},[a-f0-9]{32}$/i.test(token) || !csrf) throw new Error(`Missing ${sourceName} guest search context`)
        // XenForo's read-only search form uses a transient anonymous CSRF cookie and returns a results URL in JSON.
        const formBody = new URLSearchParams({ keywords: query, 'c[container_only]': '1', order: 'relevance', _xfToken: token, _xfResponseType: 'json' })
        const response = await fetcher(new URL('/search/search', origin), {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', origin,
            referer: url.href, 'x-requested-with': 'XMLHttpRequest', cookie: csrf },
          body: formBody.toString(),
        })
        const payload = record(await response.json())
        const path = typeof payload.redirect === 'string' ? URL.parse(payload.redirect, origin) : undefined
        if (payload.status !== 'ok' || path?.origin !== origin || path.username || path.password
          || !/^\/search\/[1-9][0-9]{0,15}\/$/.test(path.pathname) || path.searchParams.get('q') !== query) {
          throw new Error(`Invalid ${sourceName} search response`)
        }
        return (await fetcher(path, { headers: { accept: 'text/html', cookie: csrf } })).text()
      },
    },
    parse(body, query) {
      const page = [...elements(parse(body))]
      const list = page.find(node => node.tagName === 'ol' && hasClass(node, 'block-body'))
      const title = page.find(node => node.tagName === 'h1' && hasClass(node, 'p-title-value'))
      const queryLink = title && [...elements(title)].find(node => node.tagName === 'a')
      const queryUrl = queryLink && URL.parse(attr(queryLink, 'href') ?? '', origin)
      if (!xenForoPage(page, 'search_results') || queryUrl?.origin !== origin || queryUrl.searchParams.get('q') !== query) {
        throw new Error(`Invalid ${sourceName} search results`)
      }
      if (!list) {
        const empty = page.find(node => node.tagName === 'div' && hasClass(node, 'block-body')
          && [...elements(node)].some(child => hasClass(child, 'blockMessage') && nodeText(child).trim() === 'No results found.'))
        if (empty) return []
        throw new Error(`Missing ${sourceName} results`)
      }
      return [...elements(list)].flatMap((node): ParsedFeedItem[] => {
        if (node.tagName !== 'h3' || !hasClass(node, 'contentRow-title')) return []
        const link = [...elements(node)].find(child => child.tagName === 'a')
        const url = link && URL.parse(attr(link, 'href') ?? '', origin)
        const id = url && xenForoThread(url.href, origin)
        const title = link && text(nodeText(link))
        return id && title ? [{ id, title, url: url.href }] : []
      })
    },
  }
}

function xenForoDetail(sourceName: 'ResetEra' | 'NeoGAF', origin: string): NativeFeedDetailRoute {
  return {
    sourceName, accept: 'text/html',
    resolve(item) {
      const id = xenForoThread(item.url, origin)
      const url = https(item.url)
      return id && url ? new URL(url.pathname, origin) : undefined
    },
    parse(body, item) {
      const id = xenForoThread(item.url, origin)
      const page = [...elements(parse(body))]
      const thread = xenForoPage(page, 'thread_view')
      if (!id || !thread || attr(thread, 'data-content-key') !== `thread-${id}`
        || xenForoThread(canonical(page), origin) !== id) return undefined
      const first = page.find(node => node.tagName === 'article' && hasClass(node, 'message--post'))
      const message = first && [...elements(first)].find(node => hasClass(node, 'bbWrapper'))
      return message && htmlBody(serialize(message))
    },
  }
}

const RESETERA = 'https://www.resetera.com'
const NEOGAF = 'https://www.neogaf.com'

/** Public full-text queries sent to the forum or its published search backend. */
export const forumNativeSearch: readonly NativeFeedSearchRoute[] = [
  v2exSearch, devSearch, eleduckSearch, alignmentSearch, stackSearch, pojieSearch, lobstersSearch,
  xenForoSearch('ResetEra', RESETERA), xenForoSearch('NeoGAF', NEOGAF),
]

/** Provider bodies resolved from the URL or ID retained by the collector. */
export const forumNativeDetail: readonly NativeFeedDetailRoute[] = [
  v2exDetail, devDetail, eleduckDetail, alignmentDetail, stackDetail, gfanDetail, pojieDetail, kanxueDetail, lobstersDetail,
  xenForoDetail('ResetEra', RESETERA), xenForoDetail('NeoGAF', NEOGAF),
]
