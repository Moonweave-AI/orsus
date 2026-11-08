/** Public feeds for wave 1 group a08. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { InstanceFeedDetailRoute, InstanceFeedSearchRoute, NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function decodeHtml(value: string): string {
  return value
    .replaceAll('&#034;', '"')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function httpsSite(input: string, path: string): URL | undefined {
  try {
    const site = new URL(input)
    if (site.protocol !== 'https:' || site.username || site.password || site.port || site.search || site.hash) return undefined
    site.pathname = `${site.pathname.replace(/\/+$/, '')}/${path}`
    return site
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

function route(sourceName: string, flow: FeedFlow, url: string, parse?: (body: string) => readonly ParsedFeedItem[]): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, ...(parse && { parse }) }
}

function lineUrl(value: unknown): string | undefined {
  const url = fields(value)
  if (typeof url.url === 'string' && url.url.startsWith('https://')) return url.url
  if (typeof url.hash === 'string' && /^[A-Za-z0-9]+$/.test(url.hash)) return `https://today.line.me/tw/v3/article/${url.hash}`
  return undefined
}

function parseLineToday(body: string): readonly ParsedFeedItem[] {
  const payload = fields(readJson(body, 'Invalid LINE TODAY feed'))
  if (!Array.isArray(payload.items)) throw new Error('Invalid LINE TODAY feed')
  return payload.items.flatMap((value: unknown): ParsedFeedItem[] => {
    const wrapper = fields(value)
    const articles: readonly unknown[] = Array.isArray(wrapper.contents) ? wrapper.contents : [value]
    return articles.flatMap((article: unknown): ParsedFeedItem[] => {
      const entry = fields(article)
      const title = typeof entry.title === 'string' ? entry.title.trim() : ''
      if (typeof entry.id !== 'string' || !entry.id || !title) return []
      const url = lineUrl(entry.url)
      if (!url) return []
      const publishedAt = typeof entry.publishTimeUnix === 'number' && Number.isFinite(entry.publishTimeUnix)
        ? new Date(entry.publishTimeUnix).toISOString()
        : undefined
      return [{ id: entry.id, title, url, ...(publishedAt && { publishedAt }) }]
    })
  })
}

function naverArticle(href: string, title: string): ParsedFeedItem | undefined {
  const matched = /^https:\/\/n\.news\.naver\.com\/(?:mnews\/)?article\/(\d+\/\d+)(?:\?|$)/.exec(href)
  const text = decodeHtml(title).replace(/<[^>]+>/g, '').trim()
  if (!matched?.[1] || !text) return undefined
  return { id: matched[1], title: text, url: `https://n.news.naver.com/article/${matched[1]}` }
}

function parseNaverMatches(body: string, marker: string, pattern: RegExp, message: string): readonly ParsedFeedItem[] {
  if (!body.includes(marker)) throw new Error(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const match of body.matchAll(pattern)) {
    const item = naverArticle(match[1] ?? '', match[2] ?? '')
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
  }
  if (items.length === 0) throw new Error(message)
  return items
}

function parseNaverHeadlines(body: string): readonly ParsedFeedItem[] {
  return parseNaverMatches(body, 'cnf_news', /<a href="(https:\/\/n\.news\.naver\.com\/article\/\d+\/\d+)" class="cnf_news(?:\s|")[^"]*"[^>]*>([\s\S]*?)<\/a>/g, 'Invalid Naver News front page')
}

async function readNaverFlash(fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(naverFlash, { headers: { 'user-agent': DEFAULT_USER_AGENT } })
  const charset = /;\s*charset\s*=\s*"?(euc-kr|utf-8)"?(?:\s*;|\s*$)/iu.exec(response.headers.get('content-type') ?? '')?.[1]
  if (!response.ok || !charset) throw new Error('Naver News flash list unavailable')
  const body = new TextDecoder(charset, { fatal: true }).decode(await response.arrayBuffer())
  return parseNaverMatches(body, 'newsflash_body', /<dt>\s*<a href="(https:\/\/n\.news\.naver\.com\/mnews\/article\/\d+\/\d+\?sid=001)" class="nclicks\(fls\.list\)"[^>]*>([^<]+)<\/a>/g, 'Invalid Naver News flash list')
}

const NAVER_MEDIA = 'https://media.naver.com'
const NAVER_ARTICLE = 'https://n.news.naver.com'
const NAVER_JOURNALIST = /^\/journalist\/(\d{3})\/[1-9]\d{0,11}$/u
const NAVER_JOURNALIST_ARTICLE = /^\/article\/(\d{3})\/(\d{10})$/u

async function readNaverJournalist(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const office = NAVER_JOURNALIST.exec(url.pathname)?.[1]
  if (!office) throw new Error('Invalid Naver News journalist URL')
  const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error('Naver News journalist unavailable')
  const { JSDOM } = await import('jsdom')
  const { window } = new JSDOM(await response.text(), { url: url.href })
  try {
    const doc = window.document
    const canonical = doc.querySelector('head meta[property="og:url"]')?.getAttribute('content')
    if (canonical !== url.href) throw new Error('Naver News returned a different journalist')
    const list = doc.querySelector('.journalist_article .press_edit_news_list')
    if (!list) throw new Error('Invalid Naver News journalist article list')
    const items = new Map<string, ParsedFeedItem>()
    for (const row of list.querySelectorAll('li.press_edit_news_item > a.press_edit_news_link')) {
      const href = URL.parse(row.getAttribute('href') ?? '')
      const article = href && NAVER_JOURNALIST_ARTICLE.exec(href.pathname)
      const title = row.querySelector('.press_edit_news_title')?.textContent.replace(/\s+/gu, ' ').trim()
      if (!href || href.origin !== NAVER_ARTICLE || href.username || href.password || href.hash || href.search !== '?type=journalists'
        || !article || article[1] !== office || !title) throw new Error('Invalid Naver News journalist article')
      const id = `${office}/${article[2]}`
      if (!items.has(id)) items.set(id, { id, title, url: `${NAVER_ARTICLE}/article/${id}` })
    }
    if (!items.size) throw new Error('Invalid Naver News journalist article list')
    return [...items.values()]
  } finally {
    window.close()
  }
}

function parseNaverRanking(body: string): readonly ParsedFeedItem[] {
  return parseNaverMatches(body, 'list_title', /<a href="(https:\/\/n\.news\.naver\.com\/article\/\d+\/\d+[^"]*)" class="list_title[^"]*"[^>]*>([^<]*)<\/a>/g, 'Invalid Naver News ranking')
}

function parseTistoryBest(body: string): readonly ParsedFeedItem[] {
  const data = fields(fields(readJson(body, 'Invalid Tistory popular posts')).data)
  if (!Array.isArray(data.contents)) throw new Error('Invalid Tistory popular posts')
  return data.contents.flatMap((value: unknown): ParsedFeedItem[] => {
    const entry = fields(value)
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    if (typeof entry.blogName !== 'string' || !/^[a-z0-9-]+$/.test(entry.blogName) || typeof entry.id !== 'number' || !title) return []
    if (typeof entry.pcLink !== 'string' || !entry.pcLink.startsWith('https://')) return []
    const publishedAt = typeof entry.publishedDate === 'string' ? entry.publishedDate : undefined
    return [{ id: `${entry.blogName}:${entry.id}`, title, url: entry.pcLink, ...(publishedAt && { publishedAt }) }]
  })
}

function parseNotePopular(body: string): readonly ParsedFeedItem[] {
  const payload = fields(readJson(body, 'Invalid note popular notes'))
  if (!Array.isArray(payload.data)) throw new Error('Invalid note popular notes')
  return payload.data.flatMap((value: unknown): ParsedFeedItem[] => {
    const entry = fields(value)
    const user = fields(entry.user)
    const title = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (typeof entry.key !== 'string' || !/^[A-Za-z0-9]+$/.test(entry.key) || typeof user.urlname !== 'string' || !/^[A-Za-z0-9_-]+$/.test(user.urlname) || !title) return []
    const publishedAt = typeof entry.publish_at === 'string' ? entry.publish_at : undefined
    return [{ id: entry.key, title, url: `https://note.com/${user.urlname}/n/${entry.key}`, ...(publishedAt && { publishedAt }) }]
  })
}

function latestConference(confs: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(confs)) return undefined
  const entries: readonly unknown[] = confs
  let selected: Record<string, unknown> | undefined
  let year = -1
  for (const value of entries) {
    const conf = fields(value)
    if (typeof conf.year !== 'number' || conf.year < year) continue
    selected = conf
    year = conf.year
  }
  return selected
}

function parseCallForPapers(body: string): readonly ParsedFeedItem[] {
  const payload = readJson(body, 'Invalid conference deadline list')
  if (!Array.isArray(payload)) throw new Error('Invalid conference deadline list')
  return payload.flatMap((value: unknown): ParsedFeedItem[] => {
    const series = fields(value)
    const seriesTitle = typeof series.title === 'string' ? series.title.trim() : ''
    const conf = latestConference(series.confs)
    if (!conf || !seriesTitle || typeof conf.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(conf.id) || typeof conf.year !== 'number') return []
    if (typeof conf.link !== 'string' || !conf.link.startsWith('https://')) return []
    const timeline = Array.isArray(conf.timeline) ? conf.timeline : []
    const deadline = fields(timeline.at(-1)).deadline
    const publishedAt = typeof deadline === 'string' ? deadline : undefined
    return [{ id: conf.id, title: `${seriesTitle} ${conf.year}`, url: conf.link, ...(publishedAt && { publishedAt }) }]
  })
}

function httpsResource(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  const resources: readonly unknown[] = value
  for (const entry of resources) {
    const resource = fields(entry)
    const url = typeof resource.url === 'string' ? URL.parse(resource.url) : undefined
    if (url?.protocol === 'https:' && !url.username && !url.password && ![...url.searchParams.keys()].some(key =>
      /^(?:password|passwd|username|(?:access_)?token|api[-_]?key|authorization|signature|x-amz-.+)$/i.test(key))) return url.href
  }
  return undefined
}

function parseCkanPackages(body: string, catalogSite?: URL): readonly ParsedFeedItem[] {
  const payload = fields(readJson(body, 'Invalid open-data package search'))
  const result = fields(payload.result)
  if (payload.success !== true || !Array.isArray(result.results)) throw new Error('Invalid open-data package search')
  return result.results.flatMap((value: unknown): ParsedFeedItem[] => {
    const entry = fields(value)
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    if (typeof entry.id !== 'string' || !entry.id || !title || entry.private === true
      || (entry.state !== undefined && entry.state !== 'active')) return []
    const url = catalogSite ? ckanDatasetPage(catalogSite, entry.id, entry.name) : httpsResource(entry.resources)
    const publishedAt = typeof entry.metadata_modified === 'string' ? entry.metadata_modified : undefined
    return [{ id: entry.id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}

const ckanSite = 'https://ckan.publishing.service.gov.uk'
const ckanPackageId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

function ckanDatasetPage(site: URL, id: string, name: unknown): string | undefined {
  if (!ckanPackageId.test(id) || typeof name !== 'string' || !/^[a-z0-9_-]{2,100}$/.test(name)) return undefined
  return site.origin === ckanSite && site.pathname === '/' ? `https://www.data.gov.uk/dataset/${id}/${name}`
    : new URL(site.pathname.replace(/\/+$/, '') + '/dataset/' + name, site.origin).href
}

const ckanActionPath = '/api/3/action/'

function ckanActionUrl(site: URL, action: 'package_search' | 'package_show'): URL {
  return new URL(site.pathname.replace(/\/+$/, '') + ckanActionPath + action, site.origin)
}

function ckanSearchUrl(query: string, site: URL): URL {
  const url = ckanActionUrl(site, 'package_search')
  url.search = new URLSearchParams({ rows: '20', q: query }).toString()
  return url
}

function ckanDetailUrl(id: string, site: URL): URL | undefined {
  if (!ckanPackageId.test(id)) return undefined
  const url = ckanActionUrl(site, 'package_show')
  url.searchParams.set('id', id)
  return url
}

function parseCkanDescription(body: string, item: Parameters<NativeFeedDetailRoute['parse']>[1]) {
  const payload = fields(readJson(body, 'Invalid open-data package record'))
  const entry = fields(payload.result)
  if (payload.success !== true || entry.id !== item.id || entry.private !== false || entry.state !== 'active'
    || typeof entry.notes !== 'string' || !entry.notes.trim()) return undefined
  return { text: entry.notes, format: 'text' } as const
}

/** Search the default public UK data catalog or the caller's exact CKAN instance. */
export const ckanNativeSearch: readonly (NativeFeedSearchRoute | InstanceFeedSearchRoute)[] = [{
  sourceName: '政府公开数据公告', flow: 'F4', accept: 'application/json',
  resolve: query => ckanSearchUrl(query, new URL(ckanSite)),
  parse: body => parseCkanPackages(body, new URL(ckanSite)),
}, {
  sourceName: '政府公开数据公告', flow: 'F5', instance: true, accept: 'application/json',
  resolve: ckanSearchUrl,
  async read(url, get) {
    const prefix = url.pathname.slice(0, -`${ckanActionPath}package_search`.length)
    return parseCkanPackages(await get(url), new URL(prefix + '/', url.origin))
  },
}]

/** Read dataset descriptions from the same public CKAN catalog. */
export const ckanNativeDetail: readonly (NativeFeedDetailRoute | InstanceFeedDetailRoute)[] = [{
  sourceName: '政府公开数据公告', coverage: 'summary', accept: 'application/json',
  resolve: item => ckanDetailUrl(item.id, new URL(ckanSite)), parse: parseCkanDescription,
}, {
  sourceName: '政府公开数据公告', instance: true, coverage: 'summary', accept: 'application/json',
  resolve: (item, _flow, site) => ckanDetailUrl(item.id, site), parse: parseCkanDescription,
}]

function parseRemoteOkJobs(body: string): readonly ParsedFeedItem[] {
  const entries = readJson(body, 'Invalid Remote OK feed')
  if (!Array.isArray(entries)) throw new Error('Invalid Remote OK feed')
  return entries.flatMap((value: unknown): ParsedFeedItem[] => {
    const job = fields(value)
    const title = typeof job.position === 'string' ? job.position.trim() : ''
    if (typeof job.id !== 'string' || !job.id || !title || typeof job.url !== 'string' || !job.url.startsWith('https://')) return []
    const publishedAt = typeof job.date === 'string' ? job.date : undefined
    return [{ id: job.id, title, url: job.url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseYcJobs(body: string): readonly ParsedFeedItem[] {
  const matched = /data-page="([^"]+)"/.exec(body)
  if (!matched?.[1]) throw new Error('Invalid Y Combinator jobs page')
  const props = fields(fields(readJson(decodeHtml(matched[1]), 'Invalid Y Combinator jobs page')).props)
  if (!Array.isArray(props.jobPostings)) throw new Error('Invalid Y Combinator jobs page')
  return props.jobPostings.flatMap((value: unknown): ParsedFeedItem[] => {
    const job = fields(value)
    const title = typeof job.title === 'string' ? job.title.trim() : ''
    const id = typeof job.id === 'number' && Number.isSafeInteger(job.id) ? String(job.id) : typeof job.id === 'string' ? job.id : ''
    if (!id || !title || typeof job.url !== 'string') return []
    const url = job.url.startsWith('https://') ? job.url : job.url.startsWith('/') && !job.url.startsWith('//') ? `https://www.ycombinator.com${job.url}` : ''
    if (!url.startsWith('https://')) return []
    const publishedAt = typeof job.createdAt === 'string' ? job.createdAt : undefined
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseGroupTopics(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('ZLl54')) throw new Error('Invalid Google Groups topic index')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const match of body.matchAll(new RegExp(
    String.raw`<a class="ZLl54[^"]*" href="(?:\.\/)?g\/([A-Za-z0-9._-]+)\/c\/([A-Za-z0-9_-]+)"[^>]*>(?:(?`
    + String.raw`!<\/a>)[\s\S])*?<span class="o1DPKc">([^<]*)<\/span>`,
    'g',
  ))) {
    const group = match[1] ?? ''
    const topic = match[2] ?? ''
    const title = decodeHtml(match[3] ?? '')
    if (!group || !topic || !title || seen.has(topic)) continue
    seen.add(topic)
    items.push({ id: topic, title, url: `https://groups.google.com/g/${group}/c/${topic}` })
  }
  if (items.length === 0) throw new Error('Invalid Google Groups topic index')
  return items
}

function ckanPackages(input: string, sort: string): URL | undefined {
  try {
    const site = new URL(input)
    if (site.protocol !== 'https:' || site.username || site.password || site.port || site.search || site.hash || site.pathname !== '/') return undefined
    const url = new URL('/api/action/package_search', site.origin)
    url.search = `rows=20&sort=${encodeURIComponent(sort)}`
    return url
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

const lineRecommendation = 'https://today.line.me/webapi/recommendation/flow/global?setting=6a311f20c22c286c6b170e8b&offset=0&length=20&country=tw'
const lineRanking = 'https://today.line.me/webapi/trending/category/mostView/listings/module:6555867c4085edd81c1bf16e?offset=0&length=20&country=tw&targetContent=ARTICLE&categories=100259:20&trendingEventPeriod=THREE_HOUR'
const lineHeadlines = 'https://today.line.me/webapi/listing/bec6c4d5-9b19-4cf1-9d40-d4fb79612346?offset=0&length=20&country=tw'
const naverHome = 'https://news.naver.com/'
const naverFlash = 'https://news.naver.com/main/list.naver?mode=LSD&mid=sec&sid1=001'
const conferenceDeadlines = 'https://ccfddl.com/conference/allconf.json'
const popularPackages = ckanSite + '/api/action/package_search?rows=20&sort=views_recent%20desc'
const updatedPackages = ckanSite + '/api/action/package_search?rows=20&sort=metadata_modified%20desc'

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  route('LINE TODAY', 'F1', lineRecommendation, parseLineToday),
  route('LINE TODAY', 'F4', lineRanking, parseLineToday),
  route('LINE TODAY', 'F5', lineHeadlines, parseLineToday),
  route('Naver News', 'F1', naverHome, parseNaverHeadlines),
  route('Naver News', 'F4', 'https://news.naver.com/main/ranking/popularDay.naver', parseNaverRanking),
  { sourceName: 'Naver News', flow: 'F5', url: naverFlash,
    read: { origins: [new URL(naverFlash).origin], maxRequests: 1, collect: readNaverFlash } },
  route('Tistory', 'F4', 'https://www.tistory.com/api/v1/home/best', parseTistoryBest),
  route('note.com', 'F1', 'https://note.com/rss'),
  route('note.com', 'F4', 'https://note.com/api/v3/notes?sort=popular&page=1', parseNotePopular),
  route('学术会议CFP', 'F4', conferenceDeadlines, parseCallForPapers),
  route('学术会议CFP', 'F5', conferenceDeadlines, parseCallForPapers),
  route('政府公开数据公告', 'F4', popularPackages, parseCkanPackages),
  route('政府公开数据公告', 'F5', updatedPackages, parseCkanPackages),
  route('Remote OK', 'F4', 'https://remoteok.com/api', parseRemoteOkJobs),
  route('Y Combinator Jobs', 'F4', 'https://www.ycombinator.com/jobs', parseYcJobs),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Naver News', {
    input: 'url', flows: ['F5'], format: 'xml', fixedOrigin: NAVER_MEDIA, maxRequests: 1,
    resolve(input, flow) {
      const url = URL.parse(input)
      return flow === 'F5' && url?.origin === NAVER_MEDIA && !url.username && !url.password && !url.search && !url.hash
        && NAVER_JOURNALIST.test(url.pathname) ? url : undefined
    },
    readFixed: readNaverJournalist,
  }],
  ['Naver Blog', {
    input: 'account', flows: ['F2', 'F5'], format: 'xml', fixedOrigin: 'https://rss.blog.naver.com',
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F5') || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/.test(input)) return undefined
      return new URL(`https://rss.blog.naver.com/${input}.xml`)
    },
  }],
  ['Tistory', {
    input: 'account', flows: ['F2', 'F5'], format: 'xml',
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F5') || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(input)) return undefined
      return new URL(`https://${input}.tistory.com/rss`)
    },
  }],
  ['note.com', {
    input: 'account', flows: ['F2'], format: 'xml', fixedOrigin: 'https://note.com',
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(input)) return undefined
      return new URL(`https://note.com/${input}/rss`)
    },
  }],
  ['学术会议CFP', {
    input: 'site', flows: ['F2'], format: 'xml',
    resolve: (input, flow) => flow === 'F2' ? httpsSite(input, 'feed/') : undefined,
  }],
  ['政府公开数据公告', {
    input: 'site', flows: ['F4', 'F5'], format: 'json', parse: body => parseCkanPackages(body),
    resolve(input, flow) {
      if (flow === 'F4') return ckanPackages(input, 'views_recent desc')
      if (flow === 'F5') return ckanPackages(input, 'metadata_modified desc')
      return undefined
    },
  }],
  ['高校实验室公告', {
    input: 'site', flows: ['F4', 'F5'], format: 'xml',
    resolve: (input, flow) => flow === 'F4' || flow === 'F5' ? httpsSite(input, 'feed/') : undefined,
  }],
  ['Google Groups邮件列表', {
    input: 'community', flows: ['F2', 'F3', 'F5'], format: 'xml', fixedOrigin: 'https://groups.google.com', parse: parseGroupTopics,
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F3' && flow !== 'F5') || !/^[A-Za-z0-9][A-Za-z0-9-]{0,80}$/.test(input)) return undefined
      return new URL(`https://groups.google.com/g/${input}`)
    },
  }],
  ['Groups.io', {
    input: 'community', flows: ['F2', 'F3', 'F5'], format: 'xml', fixedOrigin: 'https://groups.io',
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F3' && flow !== 'F5') || !/^[A-Za-z0-9][A-Za-z0-9-]{0,50}$/.test(input)) return undefined
      return new URL(`https://groups.io/g/${input}/rss`)
    },
  }],
  ['Remote OK', {
    input: 'query', flows: ['F2'], format: 'json', fixedOrigin: 'https://remoteok.com', parse: parseRemoteOkJobs,
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(input)) return undefined
      const url = new URL('https://remoteok.com/api')
      url.searchParams.set('tag', input)
      return url
    },
  }],
  ['Y Combinator Jobs', {
    input: 'query', flows: ['F2'], format: 'xml', fixedOrigin: 'https://www.ycombinator.com', parse: parseYcJobs,
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[a-z0-9]+(?:-[a-z0-9]+){0,5}$/.test(input)) return undefined
      return new URL(`https://www.ycombinator.com/jobs/role/${input}`)
    },
  }],
])
