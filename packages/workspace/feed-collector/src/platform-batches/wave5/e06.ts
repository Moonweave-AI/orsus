/** Verified public reads for wave 5 batch e06. */
import { JSDOM } from 'jsdom'
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'

const USER_AGENT = DEFAULT_USER_AGENT
const MAX_ITEMS = 30
const NOTE_API = 'https://note.com/api/v3/notes'
const NOTE_KEY = /^n[a-z0-9]{6,32}$/
const NOTE_USER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
const LINE_ID = /^[A-Za-z0-9]{4,16}$/
const NAVER_ARTICLE = /^(\d{3})\/(\d{8,12})$/
const CVE_ID = /^CVE-\d{4}-\d{4,}$/
const ITCH_GAME = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?\.itch\.io\/[a-z0-9][a-z0-9_-]{0,80}$/
const FIVECH_HOST = /^(?:[a-z0-9-]+\.)*(?:5ch\.io|5ch\.net|bbspink\.com)$/
const MEETUP_EVENT = /^https:\/\/www\.meetup\.com\/([a-z0-9]+(?:-[a-z0-9]+)*)\/events\/(\d+)\/?$/
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function jsonDocument(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function plainText(value: string): string {
  return value.replace(/<[^>]*>/g, ' ').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity) => {
    const body = entity.slice(1, -1)
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16)
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' '
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10)
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' '
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? ' '
  }).replace(/\s+/g, ' ').trim()
}

function isoTime(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 1_000_000_000_000) {
    return new Date(value).toISOString()
  }
  if (typeof value !== 'string' || !value.trim()) return undefined
  const parsed = Date.parse(value.trim())
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
}

function httpsUrl(value: string): URL | undefined {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  return url
}

function searchQuery(sourceName: string, query: string): string {
  const cleaned = query.trim()
  if (!cleaned || cleaned.length > 120 || /[\u0000-\u001f\u007f]/.test(cleaned)) {
    throw new Error(`Invalid ${sourceName} search query`)
  }
  return cleaned
}

function take(items: Map<string, ParsedFeedItem>, message: string): readonly ParsedFeedItem[] {
  if (items.size === 0) throw new Error(message)
  return [...items.values()]
}

function parseNoteTop(body: string): readonly ParsedFeedItem[] {
  const rows = record(jsonDocument(body, 'Invalid note.com recommendations'))?.data
  if (!Array.isArray(rows)) throw new Error('Invalid note.com recommendations')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const note = record(value)
    const user = record(note?.user)
    const key = text(note?.key)
    const urlname = text(user?.urlname)
    const title = plainText(text(note?.name)).slice(0, 300)
    if (note?.status !== 'published' || !NOTE_KEY.test(key) || !NOTE_USER.test(urlname) || !title || items.has(key)) continue
    const publishedAt = isoTime(note.publish_at)
    items.set(key, {
      id: key,
      title,
      url: `https://note.com/${urlname}/n/${key}`,
      ...(publishedAt && { publishedAt }),
    })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid note.com recommendations')
}

function parseNoteDetail(body: string, item: ParsedFeedItem): FeedItemBody | undefined {
  const note = record(record(jsonDocument(body, 'Invalid note.com article'))?.data)
  const html = text(note?.body)
  if (note?.key !== item.id || note.status !== 'published' || (!plainText(html) && !/<img\b/i.test(html))) return undefined
  return { text: html, format: 'html' }
}

function parseLineToday(body: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  for (const match of body.matchAll(/href="\/tw\/v3\/article\/([A-Za-z0-9]{4,16})"/g)) {
    const id = match[1] ?? ''
    if (!LINE_ID.test(id) || items.has(id)) continue
    const start = match.index + match[0].length
    const card = (body.slice(start, start + 12000).split('href="/tw/v3/article/')[0] ?? '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    const title = [...card.matchAll(/>([^<]{4,120})</g)]
      .map(part => plainText(part[1] ?? ''))
      .find(value => value.length >= 4 && !value.includes('{') && !value.startsWith('.'))
    if (!title) continue
    items.set(id, { id, title: title.slice(0, 300), url: `https://today.line.me/tw/v3/article/${id}` })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid LINE TODAY recommendations')
}

function parseLineArticle(body: string, item: ParsedFeedItem): FeedItemBody | undefined {
  const doc = new JSDOM(body).window.document
  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href')
  const expected = `https://today.line.me/tw/v3/article/${item.id}`
  const article = doc.querySelector('article.entityBodyModule')
  if (canonical !== expected || !article) return undefined
  article.querySelectorAll('script,style,noscript').forEach((node) => { node.remove() })
  return article.textContent.trim() ? { text: article.innerHTML, format: 'html' } : undefined
}

function parseNaverRanking(body: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  const pattern = /<a href="(https:\/\/n\.news\.naver\.com\/article\/(\d+)\/(\d+)[^"]*)" class="list_title[^"]*"[^>]*>\s*([^<]+)/g
  for (const match of body.matchAll(pattern)) {
    const oid = match[2] ?? ''
    const aid = match[3] ?? ''
    const id = `${oid}:${aid}`
    const title = plainText(match[4] ?? '').slice(0, 300)
    if (!NAVER_ARTICLE.test(`${oid}/${aid}`) || !title || items.has(id)) continue
    items.set(id, { id, title, url: `https://n.news.naver.com/article/${oid}/${aid}` })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid Naver News ranking')
}

function parseNaverArticle(body: string, item: ParsedFeedItem): FeedItemBody | undefined {
  const [publisher, articleId] = item.id.split(':')
  if (!publisher || !articleId || !NAVER_ARTICLE.test(`${publisher}/${articleId}`)) return undefined
  const doc = new JSDOM(body).window.document
  const canonical = doc.querySelector('meta[property="og:url"]')?.getAttribute('content')
  const article = doc.getElementById('dic_area')
  if (canonical !== `https://n.news.naver.com/article/${publisher}/${articleId}` || !article) return undefined
  article.querySelectorAll('script,style,noscript').forEach((node) => { node.remove() })
  return article.textContent.trim() ? { text: article.innerHTML, format: 'html' } : undefined
}

function parseMixcloudSearch(body: string): readonly ParsedFeedItem[] {
  const rows = record(jsonDocument(body, 'Invalid Mixcloud search'))?.data
  if (!Array.isArray(rows)) throw new Error('Invalid Mixcloud search')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const mix = record(value)
    const key = text(mix?.key)
    const title = plainText(text(mix?.name)).slice(0, 300)
    const url = httpsUrl(text(mix?.url))
    if (!/^\/[^/?#\s]+\/[^/?#\s]+\/$/.test(key) || key.includes('..') || !title || !url || url.origin !== 'https://www.mixcloud.com' || url.pathname !== key || url.search || url.hash || items.has(key)) continue
    const publishedAt = isoTime(mix?.created_time)
    items.set(key, { id: key, title, url: url.href, ...(publishedAt && { publishedAt }) })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid Mixcloud search')
}

function parseItchSearch(body: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  const pattern = /<a\b([^>]*\bclass="[^"]*\btitle\b[^"]*"[^>]*)>([^<]+)<\/a>/g
  for (const match of body.matchAll(pattern)) {
    const raw = /href="(https:\/\/[^"]+)"/.exec(match[1] ?? '')?.[1] ?? ''
    if (!ITCH_GAME.test(raw)) continue
    const url = httpsUrl(raw)
    const title = plainText(match[2] ?? '').slice(0, 300)
    const id = url ? `${url.hostname}${url.pathname}` : ''
    if (!url || !title || items.has(id)) continue
    const summary = plainText(/class="game_text">([^<]*)</.exec(body.slice(match.index, match.index + 800))?.[1] ?? '').slice(0, 500)
    items.set(id, { id, title, url: url.href, ...(summary && summary !== title && { summary }) })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid itch.io search')
}

function parseHatenaSearch(body: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  const pattern = /<h3 class="centerarticle-entry-title">\s*<a\b[^>]*href="(https:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g
  for (const match of body.matchAll(pattern)) {
    const url = httpsUrl(match[1] ?? '')
    const title = plainText(match[2] ?? '').slice(0, 300)
    if (!url || url.hostname === 'b.hatena.ne.jp' || url.pathname.length <= 1 || !title) continue
    const id = `${url.hostname}${url.pathname}`
    if (items.has(id)) continue
    items.set(id, { id, title, url: url.href })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid Hatena Bookmark search')
}

function hatenaDescription(body: string): string {
  const tag = /<meta\b[^>]*(?:property|name)="og:description"[^>]*>/i.exec(body)?.[0] ?? ''
  return plainText(/\bcontent="([^"]*)"/i.exec(tag)?.[1] ?? '').slice(0, 2000)
}

function parseHatenaEntry(body: string, item: ParsedFeedItem): FeedItemBody | undefined {
  const page = item.url ? httpsUrl(item.url) : undefined
  const description = hatenaDescription(body)
  if (!page || !description || item.id !== `${page.hostname}${page.pathname}`) return undefined
  const doc = new JSDOM(body).window.document
  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute('href')
    ?? doc.querySelector('meta[property="og:url"]')?.getAttribute('content')
  if (canonical !== `https://b.hatena.ne.jp/entry/s/${page.hostname}${page.pathname}`) return undefined
  return { text: description, format: 'text' }
}

function parseItunesSearch(body: string): readonly ParsedFeedItem[] {
  const rows = record(jsonDocument(body, 'Invalid podcast search'))?.results
  if (!Array.isArray(rows)) throw new Error('Invalid podcast search')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const show = record(value)
    const id = typeof show?.collectionId === 'number' && Number.isSafeInteger(show.collectionId) ? String(show.collectionId) : ''
    const title = plainText(text(show?.collectionName)).slice(0, 300)
    const url = httpsUrl(text(show?.collectionViewUrl))
    if (!/^[1-9]\d{1,18}$/.test(id) || !title || !url || url.origin !== 'https://podcasts.apple.com' || items.has(id)) continue
    const publishedAt = isoTime(show?.releaseDate)
    items.set(id, { id, title, url: url.href, ...(publishedAt && { publishedAt }) })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid podcast search')
}

function parseGameJoltSearch(body: string): readonly ParsedFeedItem[] {
  const games = record(record(jsonDocument(body, 'Invalid Game Jolt search'))?.payload)?.games
  if (!Array.isArray(games)) throw new Error('Invalid Game Jolt search')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of games) {
    const game = record(value)
    const slug = text(game?.slug)
    const title = plainText(text(game?.title)).slice(0, 300)
    const id = typeof game?.id === 'number' && Number.isSafeInteger(game.id) && game.id > 0 ? String(game.id) : ''
    if (game?.status !== 1 || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(slug) || !title || !id || items.has(id)) continue
    const publishedAt = isoTime(game.published_on)
    items.set(id, {
      id,
      title,
      url: `https://gamejolt.com/games/${slug}/${id}`,
      ...(publishedAt && { publishedAt }),
    })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid Game Jolt search')
}

function cveRows(body: string): readonly ParsedFeedItem[] {
  const rows = record(jsonDocument(body, 'Invalid CVE search'))?.vulnerabilities
  if (!Array.isArray(rows)) throw new Error('Invalid CVE search')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const cve = record(record(value)?.cve)
    const id = text(cve?.id)
    if (!CVE_ID.test(id) || items.has(id)) continue
    const descriptions = Array.isArray(cve?.descriptions) ? cve.descriptions : []
    const english = descriptions.flatMap((entry) => {
      const row = record(entry)
      const description = plainText(text(row?.value))
      return description ? [{ lang: text(row?.lang), description }] : []
    })
    const summary = (english.find(entry => entry.lang === 'en') ?? english[0])?.description.slice(0, 500) ?? ''
    const title = summary ? `${id}: ${summary}` : id
    const publishedAt = isoTime(cve?.published)
    items.set(id, {
      id,
      title: title.slice(0, 300),
      url: `https://nvd.nist.gov/vuln/detail/${id}`,
      ...(summary && { summary }),
      ...(publishedAt && { publishedAt }),
    })
    if (items.size >= MAX_ITEMS) break
  }
  return [...items.values()]
}

function parseCveSearch(body: string): readonly ParsedFeedItem[] {
  return take(new Map(cveRows(body).map(item => [item.id, item])), 'Invalid CVE search')
}

function parseCveDetail(body: string, item: ParsedFeedItem): FeedItemBody | undefined {
  const match = cveRows(body).find(row => row.id === item.id)
  return match?.summary ? { text: match.summary, format: 'text' } : undefined
}

function parseFiveChSearch(body: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  const pattern = /<a class="list_line_link" href="(\/\/[^"]+)"[^>]*>\s*<div class="list_line_link_title">([^<]*)<\/div>/g
  for (const match of body.matchAll(pattern)) {
    const url = httpsUrl(`https:${match[1] ?? ''}`)
    const title = plainText(match[2] ?? '').slice(0, 300)
    if (!url || !FIVECH_HOST.test(url.hostname) || !title) continue
    const path = /^\/test\/read\.cgi\/([a-z0-9_]+)\/(\d+)\/?$/.exec(url.pathname)
    const board = path?.[1]
    const thread = path?.[2]
    if (!board || !thread) continue
    const id = `${board}:${thread}`
    if (items.has(id)) continue
    items.set(id, { id, title, url: url.href })
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid 5ch search')
}

function parseMeetupSearch(body: string): readonly ParsedFeedItem[] {
  const items = new Map<string, ParsedFeedItem>()
  for (const match of body.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(match[1] ?? '')
    } catch (error) {
      void error
      continue
    }
    const rows = Array.isArray(parsed) ? parsed : [parsed]
    for (const value of rows) {
      const event = record(value)
      const url = event?.['@type'] === 'Event' ? httpsUrl(text(event.url)) : undefined
      const identity = url ? MEETUP_EVENT.exec(url.href) : undefined
      const id = identity?.[2] ?? ''
      const title = plainText(text(event?.name)).slice(0, 300)
      if (!url || !identity || !id || !title || items.has(id)) continue
      const summary = plainText(text(event?.description)).slice(0, 500)
      const publishedAt = isoTime(event?.startDate)
      items.set(id, {
        id,
        title,
        url: url.href,
        ...(summary && summary !== title && { summary }),
        ...(publishedAt && { publishedAt }),
      })
      if (items.size >= MAX_ITEMS) break
    }
    if (items.size >= MAX_ITEMS) break
  }
  return take(items, 'Invalid Meetup event search')
}

/** Public collection routes whose responses contained items. */
export const wave5E06Routes: readonly FeedRoute[] = [
  {
    sourceName: 'note.com',
    flow: 'F1',
    url: `${NOTE_API}?context=note_top`,
    userAgent: USER_AGENT,
    parse: parseNoteTop,
  },
  {
    sourceName: 'LINE TODAY',
    flow: 'F1',
    url: 'https://today.line.me/tw/v3/tab',
    userAgent: USER_AGENT,
    parse: parseLineToday,
  },
  {
    sourceName: 'Naver News',
    flow: 'F4',
    url: 'https://news.naver.com/main/ranking/popularDay.naver',
    userAgent: USER_AGENT,
    parse: parseNaverRanking,
  },
]

/** Selected-resource readers for batch e06. None of the verified reads needed one. */
export const wave5E06Inputs: readonly (readonly [string, FeedInputAdapter])[] = []

/** Public searches that returned parseable items from the requested URL. */
export const wave5E06SearchRoutes: readonly NativeFeedSearchRoute[] = [
  {
    sourceName: 'Mixcloud',
    flow: 'F4',
    userAgent: USER_AGENT,
    accept: 'application/json',
    resolve(query) {
      const url = new URL('https://api.mixcloud.com/search/')
      url.searchParams.set('q', searchQuery('Mixcloud', query))
      url.searchParams.set('type', 'cloudcast')
      url.searchParams.set('limit', '20')
      return url
    },
    parse: parseMixcloudSearch,
  },
  {
    sourceName: 'itch.io',
    flow: 'F4',
    userAgent: USER_AGENT,
    accept: 'text/html',
    resolve(query) {
      const url = new URL('https://itch.io/search')
      url.searchParams.set('q', searchQuery('itch.io', query))
      return url
    },
    parse: parseItchSearch,
  },
  {
    sourceName: 'Hatena Bookmark',
    flow: 'F4',
    userAgent: USER_AGENT,
    accept: 'text/html',
    resolve(query) {
      const url = new URL(`https://b.hatena.ne.jp/q/${encodeURIComponent(searchQuery('Hatena Bookmark', query))}`)
      url.searchParams.set('target', 'text')
      return url
    },
    parse: parseHatenaSearch,
  },
  {
    sourceName: 'Podcast通用RSS',
    flow: 'F5',
    userAgent: USER_AGENT,
    accept: 'application/json',
    resolve(query) {
      const url = new URL('https://itunes.apple.com/search')
      url.searchParams.set('term', searchQuery('Podcast通用RSS', query))
      url.searchParams.set('entity', 'podcast')
      url.searchParams.set('limit', '20')
      return url
    },
    parse: parseItunesSearch,
  },
  {
    sourceName: 'Game Jolt',
    flow: 'F4',
    userAgent: USER_AGENT,
    accept: 'application/json',
    resolve(query) {
      const url = new URL('https://gamejolt.com/site-api/web/search/games')
      url.searchParams.set('q', searchQuery('Game Jolt', query))
      return url
    },
    parse: parseGameJoltSearch,
  },
  {
    sourceName: '5ch',
    flow: 'F4',
    userAgent: USER_AGENT,
    accept: 'text/html',
    resolve(query) {
      const url = new URL('https://find.5ch.io/search')
      url.searchParams.set('q', searchQuery('5ch', query))
      return url
    },
    parse: parseFiveChSearch,
  },
  {
    sourceName: 'Meetup',
    flow: 'F4',
    userAgent: USER_AGENT,
    accept: 'text/html',
    resolve(query) {
      const url = new URL('https://www.meetup.com/find/')
      url.searchParams.set('source', 'EVENTS')
      url.searchParams.set('location', 'us--ny--New York')
      url.searchParams.set('keywords', searchQuery('Meetup', query))
      return url
    },
    parse: parseMeetupSearch,
  },
  {
    sourceName: '安全通告CVE',
    flow: 'F4',
    userAgent: USER_AGENT,
    accept: 'application/json',
    resolve(query) {
      const url = new URL('https://services.nvd.nist.gov/rest/json/cves/2.0')
      url.searchParams.set('keywordSearch', searchQuery('安全通告CVE', query))
      url.searchParams.set('resultsPerPage', '20')
      return url
    },
    parse: parseCveSearch,
  },
]

/** Item reads for pages that returned a body for a retained item. */
export const wave5E06DetailRoutes: readonly NativeFeedDetailRoute[] = [
  {
    sourceName: 'note.com',
    userAgent: USER_AGENT,
    accept: 'application/json',
    resolve(item) {
      const url = item.url ? httpsUrl(item.url) : undefined
      const path = url ? /^\/([A-Za-z0-9][A-Za-z0-9_-]{0,39})\/n\/(n[a-z0-9]{6,32})$/.exec(url.pathname) : undefined
      if (!url || url.origin !== 'https://note.com' || path?.[2] !== item.id) return undefined
      return new URL(`${NOTE_API}/${item.id}`)
    },
    parse: parseNoteDetail,
  },
  {
    sourceName: 'LINE TODAY',
    userAgent: USER_AGENT,
    accept: 'text/html',
    resolve(item) {
      const url = item.url ? httpsUrl(item.url) : undefined
      if (!url || url.origin !== 'https://today.line.me' || url.pathname !== `/tw/v3/article/${item.id}` || !LINE_ID.test(item.id)) return undefined
      return url
    },
    parse: parseLineArticle,
  },
  {
    sourceName: 'Naver News',
    userAgent: USER_AGENT,
    accept: 'text/html',
    resolve(item) {
      const url = item.url ? httpsUrl(item.url) : undefined
      const path = url ? /^\/article\/(\d+)\/(\d+)$/.exec(url.pathname) : undefined
      if (!url || url.origin !== 'https://n.news.naver.com' || !path || item.id !== `${path[1]}:${path[2]}`) return undefined
      return new URL(`${url.origin}${url.pathname}`)
    },
    parse: parseNaverArticle,
  },
  {
    sourceName: 'Hatena Bookmark',
    coverage: 'summary',
    userAgent: USER_AGENT,
    accept: 'text/html',
    resolve(item) {
      const page = item.url ? httpsUrl(item.url) : undefined
      if (!page || page.hostname === 'b.hatena.ne.jp' || page.pathname.length <= 1) return undefined
      return new URL(`https://b.hatena.ne.jp/entry/s/${page.hostname}${page.pathname}`)
    },
    parse: parseHatenaEntry,
  },
  {
    sourceName: '安全通告CVE',
    coverage: 'summary',
    userAgent: USER_AGENT,
    accept: 'application/json',
    resolve(item) {
      const url = item.url ? httpsUrl(item.url) : undefined
      if (!CVE_ID.test(item.id) || !url || url.origin !== 'https://nvd.nist.gov' || url.pathname !== `/vuln/detail/${item.id}`) return undefined
      const endpoint = new URL('https://services.nvd.nist.gov/rest/json/cves/2.0')
      endpoint.searchParams.set('cveId', item.id)
      return endpoint
    },
    parse: parseCveDetail,
  },
]
