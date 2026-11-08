/** Public feeds for wave 2 group b15. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const HOLIDAY_CALENDAR = /^[a-z]{2}(?:\.[a-z0-9_]+)?#holiday@group\.v\.calendar\.google\.com$/
const MANGO_COLLECTION = /^[1-9]\d{4,9}$/
const NOTION_PAGE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CHINA_HOLIDAYS = 'https://calendar.google.com/calendar/ical/zh.china%23holiday%40group.v.calendar.google.com/public/basic.ics'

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

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password) return undefined
  return url.href
}

function icsValue(event: string, name: string): string | undefined {
  for (const line of event.split(/\r?\n/)) {
    if (!line.startsWith(`${name}:`) && !line.startsWith(`${name};`)) continue
    const value = line.slice(line.indexOf(':') + 1).trim().replace(/\\n/g, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\').trim()
    return value || undefined
  }
  return undefined
}

function parsePublicCalendar(body: string): readonly ParsedFeedItem[] {
  const document = body.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').trim()
  if (!document.startsWith('BEGIN:VCALENDAR')) throw new Error('Invalid public calendar')
  return document.split('BEGIN:VEVENT').slice(1).flatMap((block): ParsedFeedItem[] => {
    const end = block.indexOf('END:VEVENT')
    if (end < 0) return []
    const event = block.slice(0, end)
    const id = icsValue(event, 'UID')
    const title = icsValue(event, 'SUMMARY')
    if (!id || !title) return []
    const publishedAt = icsValue(event, 'DTSTART')
    const url = httpsUrl(icsValue(event, 'URL'))
    return [{ id, title, ...(url && { url }), ...(publishedAt && { publishedAt }) }]
  })
}

function parseMangoRecommendations(body: string): readonly ParsedFeedItem[] {
  const data = fields(readJson(body, 'Invalid MangoTV recommendations')).data
  if (!Array.isArray(data)) throw new Error('Invalid MangoTV recommendations')
  return data.flatMap((value): ParsedFeedItem[] => {
    const video = fields(value)
    const clipId = typeof video.clipId === 'number' && Number.isSafeInteger(video.clipId) ? String(video.clipId) : ''
    const videoId = typeof video.videoId === 'number' && Number.isSafeInteger(video.videoId) ? String(video.videoId) : ''
    const title = (typeof video.title === 'string' && video.title.trim()) || (typeof video.name === 'string' && video.name.trim()) || ''
    if (!/^[1-9]\d{4,9}$/.test(clipId) || !/^[1-9]\d{4,12}$/.test(videoId) || !title) return []
    const dated = typeof video.desc === 'string' ? /^(\d{4}-\d{2}-\d{2})/.exec(video.desc)?.[1] : undefined
    return [{ id: videoId, title, url: `https://www.mgtv.com/b/${clipId}/${videoId}.html`, ...(dated && { publishedAt: dated }) }]
  })
}

function parseMangoRank(body: string): readonly ParsedFeedItem[] {
  const list = fields(fields(readJson(body, 'Invalid MangoTV rank')).data).list
  if (!Array.isArray(list)) throw new Error('Invalid MangoTV rank')
  return list.flatMap((value): ParsedFeedItem[] => {
    const show = fields(value)
    const id = typeof show.id === 'number' && Number.isSafeInteger(show.id) ? String(show.id) : ''
    const clipId = typeof show.clipId === 'number' && Number.isSafeInteger(show.clipId) ? String(show.clipId) : ''
    const title = typeof show.clipName === 'string' ? show.clipName.trim() : ''
    if (!id || !/^[1-9]\d{4,9}$/.test(clipId) || !title) return []
    const publishedAt = typeof show.dtime === 'string' && /^\d{8}$/.test(show.dtime) ? show.dtime : undefined
    return [{ id, title, url: `https://www.mgtv.com/b/${clipId}/`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseMangoUpdates(body: string): readonly ParsedFeedItem[] {
  const docs = fields(fields(readJson(body, 'Invalid MangoTV updates')).data).hitDocs
  if (!Array.isArray(docs)) throw new Error('Invalid MangoTV updates')
  return docs.flatMap((value): ParsedFeedItem[] => {
    const show = fields(value)
    const clipId = typeof show.clipId === 'string' && /^[1-9]\d{4,9}$/.test(show.clipId) ? show.clipId : ''
    const title = typeof show.title === 'string' ? show.title.trim() : ''
    if (!clipId || !title) return []
    const publishedAt = typeof show.se_updateTime === 'string' && show.se_updateTime.trim() ? show.se_updateTime.trim() : undefined
    return [{ id: clipId, title, url: `https://www.mgtv.com/b/${clipId}/`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseMangoEpisodes(body: string): readonly ParsedFeedItem[] {
  const list = fields(fields(readJson(body, 'Invalid MangoTV episodes')).data).list
  if (!Array.isArray(list)) throw new Error('Invalid MangoTV episodes')
  return list.flatMap((value): ParsedFeedItem[] => {
    const episode = fields(value)
    const id = typeof episode.video_id === 'string' && /^[1-9]\d{4,12}$/.test(episode.video_id) ? episode.video_id : ''
    const title = typeof episode.t1 === 'string' ? episode.t1.trim() : ''
    const path = typeof episode.url === 'string' ? episode.url : ''
    if (!id || !title || !/^\/b\/[1-9]\d{4,9}\/[1-9]\d{4,12}\.html$/.test(path)) return []
    const publishedAt = typeof episode.ts === 'string' && episode.ts.trim() ? episode.ts.trim() : undefined
    return [{ id, title, url: `https://www.mgtv.com${path}`, ...(publishedAt && { publishedAt }) }]
  })
}

function notionTitle(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value.flatMap(segment => Array.isArray(segment) && typeof segment[0] === 'string' && segment[0].trim() ? [segment[0].trim()] : []).join(' ').trim()
}

function notionRecord(entry: unknown): Record<string, unknown> | undefined {
  const outer = fields(fields(entry).value)
  if (outer.role === 'none') return undefined
  const nested = fields(outer.value)
  if (typeof nested.id === 'string') return nested
  return typeof outer.id === 'string' ? outer : undefined
}

function parseNotionPage(body: string, pageId: string): readonly ParsedFeedItem[] {
  const block = fields(fields(readJson(body, 'Invalid Notion public page')).recordMap).block
  if (!block || typeof block !== 'object' || Array.isArray(block)) throw new Error('Invalid Notion public page')
  const entries = fields(block)
  const page = notionRecord(entries[pageId])
  if (!page || page.id !== pageId || page.alive === false || !['page', 'collection_view_page'].includes(String(page.type))) {
    throw new Error('Selected Notion public page is unavailable')
  }
  const title = notionTitle(fields(page.properties).title)
  if (!title) return []
  const lines: string[] = []
  const seen = new Set([pageId])
  const truncation = { value: false }
  function visitChildren(parent: Record<string, unknown>) {
    if (!Array.isArray(parent.content)) return
    for (const child of parent.content) {
      if (typeof child !== 'string' || !NOTION_PAGE.test(child) || seen.has(child)) continue
      if (seen.size >= 30) { truncation.value = true; return }
      seen.add(child)
      const value = notionRecord(entries[child])
      if (!value) { truncation.value = true; continue }
      if (value.id !== child || value.parent_id !== parent.id || value.alive === false) continue
      if (['page', 'collection_view_page', 'collection_view'].includes(String(value.type))) continue
      const line = notionTitle(fields(value.properties).title)
      if (line) lines.push(line)
      visitChildren(value)
    }
  }
  visitChildren(page)
  const bodyBytes = new TextEncoder().encode(lines.join('\n'))
  const text = new TextDecoder().decode(bodyBytes.subarray(0, 8192), { stream: true })
  const edited = page.last_edited_time
  const publishedAt = typeof edited === 'number' && Number.isSafeInteger(edited) && edited > 0 && edited <= 8.64e15
    ? new Date(edited).toISOString() : undefined
  return [{ id: pageId, title, url: `https://www.notion.so/${pageId.replaceAll('-', '')}`, ...(publishedAt && { publishedAt }),
    ...(text && { content: { text, format: 'text', ...((truncation.value || bodyBytes.length > 8192) && { truncated: true }) } }),
  }]
}

function parseZhihuFeed(body: string): readonly ParsedFeedItem[] {
  const data = fields(readJson(body, 'Invalid Zhihu salt feed')).data
  if (!Array.isArray(data)) throw new Error('Invalid Zhihu salt feed')
  return data.flatMap((value): ParsedFeedItem[] => {
    const view = fields(fields(fields(value).data).view_data)
    const sku = fields(view.sku)
    const title = typeof sku.title === 'string' ? sku.title.trim() : ''
    const id = typeof view.id === 'string' && /^\d{8,24}$/.test(view.id) ? view.id
      : typeof sku.sku_id === 'string' && /^\d{8,24}$/.test(sku.sku_id) ? sku.sku_id : ''
    if (!id || !title) return []
    const url = httpsUrl(view.url) ?? httpsUrl(sku.url)
    return [{ id, title, ...(url && { url }) }]
  })
}

function parseZhihuAlbums(body: string): readonly ParsedFeedItem[] {
  const data = fields(readJson(body, 'Invalid Zhihu salt albums')).data
  if (!Array.isArray(data)) throw new Error('Invalid Zhihu salt albums')
  return data.flatMap((value): ParsedFeedItem[] => {
    const album = fields(value)
    const id = typeof album.id === 'string' && /^\d{8,24}$/.test(album.id) ? album.id : ''
    const title = typeof album.title === 'string' ? album.title.trim() : ''
    if (!id || !title) return []
    return [{ id, title, url: `https://www.zhihu.com/remix/albums/${id}` }]
  })
}

async function readDocument(url: URL, fetcher: typeof fetch, accept: string, message: string): Promise<string> {
  const response = await fetcher(url, { headers: { accept, 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`${message} returned HTTP ${response.status}`)
  return response.text()
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '公开日历ICS', flow: 'F5', url: CHINA_HOLIDAYS, userAgent: DEFAULT_USER_AGENT, parse: parsePublicCalendar },
  { sourceName: '芒果TV', flow: 'F1', url: 'https://rc.mgtv.com/pc/like?vid=0&did=web&limit=20', userAgent: DEFAULT_USER_AGENT, parse: parseMangoRecommendations },
  { sourceName: '芒果TV', flow: 'F4', url: 'https://top.bz.mgtv.com/client/getRankList?menuId=19&page=1&pageSize=20', userAgent: DEFAULT_USER_AGENT, parse: parseMangoRank },
  { sourceName: '芒果TV', flow: 'F5', url: 'https://pianku.api.mgtv.com/rider/list/pcweb/v3?allowedRC=1&platform=pcweb&channelId=1&pn=1&pc=20&huduan=1&_support=10000000&sort=2', userAgent: DEFAULT_USER_AGENT, parse: parseMangoUpdates },
  { sourceName: '知乎盐选', flow: 'F1', url: 'https://api.zhihu.com/market/feeds?limit=20&offset=0', userAgent: DEFAULT_USER_AGENT, parse: parseZhihuFeed },
  { sourceName: '知乎盐选', flow: 'F5', url: 'https://api.zhihu.com/market/album_headline', userAgent: DEFAULT_USER_AGENT, parse: parseZhihuAlbums },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['公开日历ICS', {
    input: 'channel', flows: ['F2'], format: 'xml', fixedOrigin: 'https://calendar.google.com', parse: parsePublicCalendar,
    resolve(input, flow) {
      if (flow !== 'F2' || !HOLIDAY_CALENDAR.test(input)) return undefined
      return new URL(`https://calendar.google.com/calendar/ical/${encodeURIComponent(input)}/public/basic.ics`)
    },
    readFixed: (url, fetcher) => readDocument(url, fetcher, 'text/calendar', 'Public calendar').then(parsePublicCalendar),
  }],
  ['芒果TV', {
    input: 'channel', flows: ['F2'], format: 'json', fixedOrigin: 'https://pcweb.api.mgtv.com', parse: parseMangoEpisodes,
    resolve(input, flow) {
      if (flow !== 'F2' || !MANGO_COLLECTION.test(input)) return undefined
      return new URL(`https://pcweb.api.mgtv.com/variety/showlist?allowedRC=1&platform=1&collection_id=${input}&page=1&size=20&_support=10000000`)
    },
    readFixed: (url, fetcher) => readDocument(url, fetcher, 'application/json', 'MangoTV episodes').then(parseMangoEpisodes),
  }],
  ['Notion公开主页', {
    input: 'channel', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://www.notion.so',
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F5') || !NOTION_PAGE.test(input)) return undefined
      const url = new URL('https://www.notion.so/api/v3/loadPageChunk')
      url.searchParams.set('pageId', input)
      return url
    },
    async readFixed(url, fetcher) {
      const pageId = url.searchParams.get('pageId')
      if (!pageId || !NOTION_PAGE.test(pageId)) throw new Error('Invalid Notion public page')
      const response = await fetcher(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': DEFAULT_USER_AGENT },
        body: JSON.stringify({ pageId, limit: 30, cursor: { stack: [] }, chunkNumber: 0, verticalColumns: false }),
      })
      if (!response.ok) throw new Error(`Notion public page returned HTTP ${response.status}`)
      return parseNotionPage(await response.text(), pageId)
    },
  }],
])
