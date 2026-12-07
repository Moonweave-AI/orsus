/** Desktop session feeds for wave 2 group b01. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { defineFeedSource, FeedPublicVerificationRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const JIN10_FLASH = 'https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1'
const JIN10_NEWS = 'https://xnews.jin10.com'
const JIN10_HOT = JIN10_NEWS + '/53'
const JIN10_SEARCH = 'https://search-open-api.jin10.com'
const JIN10_ARTICLE_ID = '[1-9][0-9]{0,9}'
const JIN10_ARTICLE_ID_MATCHER = new RegExp('^' + JIN10_ARTICLE_ID + '$')
const JIN10_SEARCH_QUERY = '[^\\u0000-\\u001f\\u007f]{1,96}'
const POJIE_SECTION = 'https://www.52pojie.cn/forum.php?mod=rss&fid=16'
const POJIE_HOT = 'https://www.52pojie.cn/forum.php?mod=guide&view=hot&rss=1'
const POJIE_LATEST = 'https://www.52pojie.cn/forum.php?mod=rss'
const ACFUN_HOME = 'https://www.acfun.cn/'
const ACFUN_USER = /^[1-9][0-9]{0,12}$/
const POJIE_THREAD = /^https:\/\/www\.52pojie\.cn\/thread-([1-9][0-9]{0,12})-1-1\.html$/
const POJIE_VIEW = /^https:\/\/www\.52pojie\.cn\/forum\.php\?mod=viewthread&tid=([1-9][0-9]{0,12})$/
const fields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const

interface FeedRow {
  id: string
  title: string
  url?: string
  publishedAt?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed || undefined
}

function decode(value: string): string {
  return value.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'")
}

function jsonValue(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

async function httpText(fetch: typeof globalThis.fetch, url: string, message: string, init?: RequestInit): Promise<string> {
  const response = await fetch(url, init)
  if (!response.ok) throw new Error(`${message} returned HTTP ${response.status}`)
  return response.text()
}

function httpsLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
    return url.href
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

function parseJin10(body: string): FeedRow[] {
  const payload = record(jsonValue(body, 'Invalid Jin10 flashes'))
  if (!payload || payload.status !== 200 || !Array.isArray(payload.data)) throw new Error('Invalid Jin10 flashes')
  return payload.data.flatMap((value): FeedRow[] => {
    const item = record(value)
    const data = record(item?.data)
    const id = typeof item?.id === 'string' && /^\d{10,24}$/.test(item.id) ? item.id : undefined
    const title = text(data?.content)
    const publishedAt = text(item?.time)
    if (!item || (item.type !== 0 && item.type !== 2) || data?.lock === true || !id || !title || !publishedAt
      || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(publishedAt)) return []
    const url = httpsLink(data?.link) ?? httpsLink(data?.source_link)
    return [{ id, title, ...(url && { url }), publishedAt }]
  })
}

const readJin10: LocalFeedReader = async ({ fetch }) => {
  const response = await fetch(JIN10_FLASH, {
    headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT, 'x-app-id': 'bVBF4FyRTn5NJF5n', 'x-version': '1.0.0' },
  })
  if (!response.ok) throw new Error(`Jin10 flashes returned HTTP ${response.status}`)
  return parseJin10(await response.text())
}

const readJin10Hot: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Jin10 hot headlines require a browser')
  return page.evaluate(({ expected, origin, idPattern }) => {
    const tab = document.querySelector('li.active > a[href="/53"][aria-current="page"] > span[track-category="资讯-热点头条"]')
    const list = document.querySelector('.jin10-news-index-list > .jin10-news-list')
    if (location.href !== expected || tab?.textContent.trim() !== '热点头条' || !list) {
      throw new Error('Jin10 hot headlines unavailable')
    }
    const items = new Map<string, { id: string; title: string; url: string; summary: string }>()
    const matcher = new RegExp('^' + idPattern + '$')
    for (const row of list.querySelectorAll<HTMLElement>(':scope > .jin10-news-list-item.news')) {
      if (row.querySelector('.jin10-news-list-item-footer .jin10-news-img-hot')?.textContent.trim() !== 'HOT') continue
      const id = row.dataset.id
      const anchor = row.querySelector<HTMLAnchorElement>(':scope > .jin10-news-list-item-info > a')
      const title = anchor?.querySelector('.jin10-news-list-item-title')?.textContent.trim()
      const summary = anchor?.querySelector('.jin10-news-list-item-introduction')?.textContent.trim() ?? ''
      const url = origin + '/details/' + (id ?? '')
      if (!id || !matcher.test(id) || !title || anchor?.href !== url) throw new Error('Invalid Jin10 hot headline')
      if (!items.has(id)) items.set(id, { id, title, url, summary })
    }
    return [...items.values()]
  }, { expected: JIN10_HOT, origin: JIN10_NEWS, idPattern: JIN10_ARTICLE_ID })
}

const readJin10Article: LocalFeedReader = async ({ page, args }) => {
  const id = args.id
  if (!page || typeof id !== 'string' || !JIN10_ARTICLE_ID_MATCHER.test(id)) throw new Error('Invalid Jin10 article')
  const url = JIN10_NEWS + '/details/' + id
  await page.goto(url)
  return page.evaluate(({ id, url }) => {
    const title = document.querySelector('.jin10-news-cdetails-title .news-app_title')?.textContent.trim()
    const article = document.querySelector<HTMLElement>('.jin10-news-details-body .jin10-news-cdetails-article')
    if (location.href !== url || !title || !article?.checkVisibility({ visibilityProperty: true })
      || article.closest('[hidden], [aria-hidden="true"]')) return []
    const text = article.innerText.trim()
    if (text) return [{ id, title, url, content: { text, format: 'text' } }]
    const images = [...article.querySelectorAll('img')].flatMap((image) => {
      const src = URL.parse(image.currentSrc || image.src)
      return src && !src.username && !src.password && ['https://img.jin10.com', 'https://gimg.jin10.com'].includes(src.origin)
        && image.checkVisibility({ visibilityProperty: true }) ? [src.href] : []
    })
    if (!images.length) return []
    const summary = document.querySelector('.jin10-news-cdetails-introduction')?.textContent.trim()
    return [{ id, title, url, content: { text: [summary, ...new Set(images)].filter(Boolean).join('\n\n'), format: 'text', truncated: true } }]
  }, { id, url })
}

const searchJin10: LocalFeedReader = async ({ args, fetch }) => {
  const keyword = typeof args.query === 'string' ? args.query.trim() : ''
  if (!new RegExp('^' + JIN10_SEARCH_QUERY + '$').test(keyword)) throw new Error('Invalid Jin10 search query')
  const url = new URL('/offset/search', JIN10_SEARCH)
  url.search = new URLSearchParams({ order: '1', type: 'news', keyword, vip: '0', offset: '0' }).toString()
  const response = await fetch(url, {
    headers: { accept: 'application/json', origin: 'https://search.jin10.com',
      'user-agent': DEFAULT_USER_AGENT, 'x-app-id': 'SRvUdAEfVxLO5NAd', 'x-version': '1.0.1' },
  })
  if (!response.ok) throw new Error(`Jin10 search returned HTTP ${response.status}`)
  const payload = record(jsonValue(await response.text(), 'Invalid Jin10 search response'))
  const data = record(payload?.data)
  if (payload?.status !== 200 || !Array.isArray(data?.list) || typeof data.total !== 'number'
    || !Number.isSafeInteger(data.total) || data.total < data.list.length) throw new Error('Invalid Jin10 search response')
  const rows = new Map<string, FeedRow & { summary?: string }>()
  for (const value of data.list) {
    const row = record(value)
    const id = typeof row?.id === 'number' || typeof row?.id === 'string' ? String(row.id) : ''
    const title = text(row?.title)
    if (row?.type !== 'news' || row.vip !== 0 || row.elite_vip !== 0 || row.web_redirect_url
      || !JIN10_ARTICLE_ID_MATCHER.test(id) || !title || rows.has(id)) continue
    const summary = text(row.introduction)
    const offset = row.offset
    const publishedAt = typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 1_000_000_000_000 && offset < 10_000_000_000_000
      ? new Date(offset).toISOString() : undefined
    rows.set(id, { id, title, url: JIN10_NEWS + '/details/' + id, ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
  }
  return [...rows.values()]
}

function pojieLink(value: string): { id: string; url: string } | undefined {
  const url = decode(value).trim()
  const thread = POJIE_THREAD.exec(url)
  const view = POJIE_VIEW.exec(url)
  const id = thread?.[1] ?? view?.[1]
  return id ? { id, url } : undefined
}

function parsePojie(xml: string): FeedRow[] {
  if (!xml.trimStart().startsWith('<?xml') || !xml.includes('<rss')) throw new Error('Invalid 52pojie feed')
  const seen = new Set<string>()
  const rows: FeedRow[] = []
  for (const item of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = item[1] ?? ''
    const title = text(decode(block.match(/<title>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/title>/)?.[1] ?? ''))
    const link = pojieLink(block.match(/<link>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/link>/)?.[1] ?? '')
    const publishedAt = text(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1])
    if (!title || !link || seen.has(link.id)) continue
    seen.add(link.id)
    rows.push({ id: link.id, title, url: link.url, ...(publishedAt && publishedAt.length <= 64 && { publishedAt }) })
  }
  return rows
}

function readPojie(url: string): LocalFeedReader {
  return async ({ fetch }) => {
    const response = await fetch(url, { headers: { accept: 'application/rss+xml, application/xml', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`52pojie returned HTTP ${response.status}`)
    return parsePojie(new TextDecoder('gbk').decode(await response.arrayBuffer()))
  }
}

const readPojieThread: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.id !== 'string' || !/^[1-9][0-9]{0,12}$/.test(args.id)) throw new Error('Invalid 52pojie thread')
  const origin = 'https://www.52pojie.cn'
  const id = args.id
  const path = `/thread-${id}-1-1.html`
  await page.goto(origin + path)
  const result = await page.evaluate(({ origin, id, path }) => {
    if (location.origin !== origin) return null
    if (location.pathname === '/waf_slider_verify.html') return 'verification-required'
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href
    if (location.pathname !== path || canonical !== origin + path) return null
    const permalink = [...document.querySelectorAll<HTMLAnchorElement>('a[id^="postnum"]')].find(anchor => anchor.href === canonical)
    const postNumber = permalink && /^postnum([0-9]+)$/.exec(permalink.id)?.[1]
    const post = postNumber && document.getElementById(`postmessage_${postNumber}`)
    const title = document.getElementById('thread_subject')?.textContent.trim()
    if (!post || !title || !post.innerText.trim() || post.closest('[hidden], [aria-hidden="true"]') || post.querySelector('.locked')) return null
    return { id, title, url: canonical, content: { text: post.innerHTML, format: 'html' } }
  }, { origin, id, path })
  if (result === 'verification-required') throw new FeedPublicVerificationRequiredError()
  return result ? [result] : []
}

function parseAcfunRecommend(html: string): FeedRow[] {
  const marker = 'index-monkey-recommend'
  const start = html.indexOf(marker)
  if (start < 0) throw new Error('Invalid AcFun recommendations')
  const next = html.indexOf('data-impr-config', start + marker.length)
  const section = html.slice(start, next > start ? next : start + 40_000)
  const seen = new Set<string>()
  const rows: FeedRow[] = []
  for (const match of section.matchAll(/data-title="([^"]+)"[\s\S]{0,500}?href="\/v\/ac([1-9][0-9]{0,12})"/g)) {
    const title = text(decode(match[1] ?? ''))
    const id = match[2]
    if (!title || !id || seen.has(id)) continue
    seen.add(id)
    rows.push({ id, title, url: `https://www.acfun.cn/v/ac${id}` })
  }
  return rows
}

function parseAcfunUploads(html: string): FeedRow[] {
  const marker = 'id="ac-space-video-list"'
  const start = html.indexOf(marker)
  if (start < 0) throw new Error('Invalid AcFun uploads')
  const next = html.indexOf('id="ac-space-', start + marker.length)
  const section = html.slice(start, next > start ? next : start + 80_000)
  const seen = new Set<string>()
  const rows: FeedRow[] = []
  for (const match of section.matchAll(
    /href="\/v\/ac([1-9][0-9]{0,12})"[\s\S]{0,800}?title="([^"]+)"[\s\S]{0,500}?<p class="date">(\d{4}\/\d{2}\/\d{2})<\/p>/g,
  )) {
    const id = match[1]
    const title = text(decode(match[2] ?? ''))
    const publishedAt = match[3]
    if (!id || !title || !publishedAt || seen.has(id)) continue
    seen.add(id)
    rows.push({ id, title, url: `https://www.acfun.cn/v/ac${id}`, publishedAt })
  }
  return rows
}

const readAcfunRecommend: LocalFeedReader = async ({ fetch }) => parseAcfunRecommend(await httpText(fetch, ACFUN_HOME, 'AcFun recommendations', {
  headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT },
}))

const readAcfunUploads: LocalFeedReader = async ({ args, fetch }) => {
  const uid = typeof args.uid === 'string' || typeof args.uid === 'number' ? String(args.uid) : ''
  if (!ACFUN_USER.test(uid)) throw new Error('Invalid AcFun user')
  return parseAcfunUploads(await httpText(fetch, `https://www.acfun.cn/u/${uid}`, 'AcFun uploads', {
    headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT },
  }))
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('金十数据', JIN10_NEWS, {
    F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: JIN10_HOT, args: {}, read: readJin10Hot },
    F5: { driver: 'local', browser: false, args: {}, networkOrigins: ['https://flash-api.jin10.com'], maxRequests: 1, fields, read: readJin10 },
  }, {
    search: { flow: 'F4', command: {
      driver: 'local', browser: false, authentication: 'anonymous', args: {},
      networkOrigins: [JIN10_SEARCH], maxRequests: 1, parameters: [{ name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: JIN10_SEARCH_QUERY }, read: searchJin10,
    } },
    detail: { input: 'id', command: {
      driver: 'local', browser: true, authentication: 'anonymous', origin: JIN10_HOT, args: {},
      parameters: [{ name: 'id', required: true }],
      input: { kind: 'query', argument: 'id', pattern: JIN10_ARTICLE_ID }, read: readJin10Article,
    } },
  }),
  defineFeedSource('52破解', 'https://www.52pojie.cn', {
    F3: { driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.52pojie.cn'], maxRequests: 1, fields, read: readPojie(POJIE_SECTION) },
    F4: { driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.52pojie.cn'], maxRequests: 1, fields, read: readPojie(POJIE_HOT) },
    F5: { driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.52pojie.cn'], maxRequests: 1, fields, read: readPojie(POJIE_LATEST) },
  }, {
    detail: { input: 'id', command: {
      driver: 'local', browser: true, authentication: 'anonymous',
      args: {}, parameters: [{ name: 'id', required: true }],
      input: { kind: 'query', argument: 'id', pattern: '[1-9][0-9]{0,12}' }, read: readPojieThread,
    } },
  }),
  defineFeedSource('AcFun', 'https://www.acfun.cn', {
    F1: { driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.acfun.cn'], maxRequests: 1, fields: { id: 'id', title: 'title', url: 'url' }, read: readAcfunRecommend },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.acfun.cn'], maxRequests: 1, fields,
      parameters: [{ name: 'uid', required: true }],
      input: { kind: 'channel', argument: 'uid', pattern: '[1-9][0-9]{0,12}' },
      read: readAcfunUploads,
    },
  }),
]
