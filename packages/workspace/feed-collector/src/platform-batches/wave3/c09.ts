/** Public feeds for wave 3 group c09. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const LEMON8 = 'https://www.lemon8-app.com'
const LEMON8_FOR_YOU = LEMON8 + '/feed/foryou?region=us'
const LEMON8_AUTHOR = /^[A-Za-z0-9_](?:[A-Za-z0-9._]{0,29}[A-Za-z0-9_])?$/
const LEMON8_POST = /^[1-9][0-9]{15,19}$/
const LEMON8_USER_POST = /^\$UserPost\+(?:@|%40)([A-Za-z0-9_](?:[A-Za-z0-9._]{0,29}[A-Za-z0-9_])?)$/
const LEMON8_TOPIC_PATH = /^\/topic\/([1-9][0-9]{15,19})\/?$/
const ITEM_LIMIT = 30

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return trimmed || undefined
}

function lemonDocument(body: string, message: string): Record<string, unknown> {
  const marker = 'data-ttark="__remixContext"'
  const at = body.indexOf(marker)
  const start = at < 0 ? -1 : body.indexOf('>', at)
  const end = start < 0 ? -1 : body.indexOf('</script>', start)
  if (start < 0 || end < start) throw new Error(message)
  const raw = body.slice(start + 1, end).trim()
  let json = raw
  if (raw.startsWith('%7B')) {
    try {
      json = decodeURIComponent(raw)
    } catch (error) {
      if (error instanceof URIError) throw new Error(message)
      throw error
    }
  }
  const document = record(readJson(json, message))
  if (!document) throw new Error(message)
  return document
}

function loaderRoutes(document: Record<string, unknown>, message: string): Record<string, unknown>[] {
  const loader = record(record(document.state)?.loaderData)
  if (!loader) throw new Error(message)
  return Object.values(loader).flatMap((value) => {
    const route = record(value)
    return route ? [route] : []
  })
}

function lemonPost(value: unknown, author?: string): ParsedFeedItem[] {
  const item = record(value)
  const id = item?.groupId
  const handle = text(record(item?.author)?.linkName)
  if (!item || typeof id !== 'string' || !LEMON8_POST.test(id) || !handle || !LEMON8_AUTHOR.test(handle)) return []
  if (author && handle !== author) return []
  const title = text(item.title) ?? text(item.shortContent)
  if (!title) return []
  return [{ id, title, url: `${LEMON8}/@${handle}/${id}?region=us` }]
}

function parseLemon8ForYou(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Lemon8 recommendations'
  const feed = loaderRoutes(lemonDocument(body, message), message)
    .map(route => record(route['$FeedData+foryou']))
    .find(item => item)
  if (!feed || record(feed.params)?.category !== '0' || !Array.isArray(feed.items)) throw new Error(message)
  return feed.items.flatMap(value => lemonPost(value)).slice(0, ITEM_LIMIT)
}

function parseLemon8Author(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Lemon8 author'
  const found = loaderRoutes(lemonDocument(body, message), message).flatMap(route => Object.entries(route).flatMap(([key, value]) => {
    const handle = LEMON8_USER_POST.exec(key)?.[1]
    const feed = record(value)
    if (!handle || !feed || !Array.isArray(feed.items)) return []
    return [{ handle, items: feed.items }]
  }))
  const match = found[0]
  if (found.length !== 1 || !match) throw new Error(message)
  return match.items.flatMap(value => lemonPost(value, match.handle)).slice(0, ITEM_LIMIT)
}

function authorHandle(pathname: string): string | undefined {
  if (!pathname.startsWith('/@')) return undefined
  const handle = pathname.slice(2)
  return LEMON8_AUTHOR.test(handle) ? handle : undefined
}

async function readLemon8Author(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const handle = authorHandle(url.pathname)
  if (!handle) throw new Error('Invalid Lemon8 author')
  const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`Lemon8 author returned HTTP ${response.status}`)
  const body = await response.text()
  const key = `$UserPost+%40${handle}`
  if (!body.includes(key) && !body.includes(encodeURIComponent(key)) && !body.includes(`$UserPost+@${handle}`)) {
    throw new Error('Invalid Lemon8 author')
  }
  const items = parseLemon8Author(body)
  if (items.some(item => !item.url?.startsWith(`${LEMON8}/@${handle}/`))) throw new Error('Invalid Lemon8 author')
  return items
}

function topicId(url: URL | undefined): string | undefined {
  if (url?.origin !== LEMON8 || url.username || url.password || url.hash || (url.search && url.search !== '?region=us')) return undefined
  return LEMON8_TOPIC_PATH.exec(url.pathname)?.[1]
}

async function readLemon8Popular(url: URL, id: string, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`Lemon8 topic returned HTTP ${response.status}`)
  const message = 'Invalid Lemon8 Popular topic'
  const document = lemonDocument(await response.text(), message)
  const loader = record(record(document.state)?.loaderData)
  const topic = record(loader?.['routes/topic.$hashtag_id'])
  const seo = record(topic?.$SEOCurrentTraffic)
  const info = record(topic?.[`$HashtagInfo+${id}`])
  const tab = record(topic?.[`$HashtagPopularPost+${id}`])
  const streams: readonly unknown[] = Array.isArray(info?.stream_tab_list) ? info.stream_tab_list : []
  const popular = streams.map(record).some(stream => stream?.tab_name_en === 'Popular' && stream.sort_type === 0)
  if (seo?.canonicalUrl !== url.href || seo.pageType !== 'hashtag' || seo.hashtagId !== id || info?.id !== id
    || !popular || !Array.isArray(tab?.items)) throw new Error(message)
  const items = new Map<string, ParsedFeedItem>()
  for (const value of tab.items) {
    const [item] = lemonPost(value)
    if (item && !items.has(item.id)) items.set(item.id, item)
    if (items.size === ITEM_LIMIT) break
  }
  if (tab.items.length && !items.size) throw new Error(message)
  return [...items.values()]
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Lemon8', flow: 'F1', url: LEMON8_FOR_YOU, userAgent: DEFAULT_USER_AGENT, parse: parseLemon8ForYou },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Lemon8', {
    input: 'account', inputByFlow: { F4: 'channel' }, flows: ['F4', 'F5'], format: 'json', fixedOrigin: LEMON8, parse: parseLemon8Author,
    resolve(input, flow) {
      if (flow === 'F4') {
        const id = LEMON8_POST.test(input) ? input : topicId(URL.parse(input) ?? undefined)
        return id ? new URL(`/topic/${id}?region=us`, LEMON8) : undefined
      }
      if (flow !== 'F5' || !LEMON8_AUTHOR.test(input)) return undefined
      const url = new URL(`/@${input}`, LEMON8)
      url.searchParams.set('region', 'us')
      return url
    },
    readFixed(url, fetcher) {
      const id = topicId(url)
      return id ? readLemon8Popular(url, id, fetcher) : readLemon8Author(url, fetcher)
    },
  }],
])
