/** Public feeds for wave 3 group c04. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const ITEM_LIMIT = 30
const TIGER_ORIGIN = 'https://www.laohu8.com'
const ALIYUN_ORIGIN = 'https://developer.aliyun.com'
const TIGER_AUTHOR = /^[1-9]\d{12,19}$/
const TIGER_THEME = /^[0-9a-f]{32}$/
const ALIYUN_GROUP = /^[a-z][a-z0-9_]{1,39}$/
const TIGER_THEME_PATH = /^\/subject\/theme\/([0-9a-f]{32})\/?$/
const TIGER_AUTHOR_PATH = /^\/personal\/([1-9]\d{12,19})\/?$/
const ALIYUN_GROUP_PATH = /^\/group\/([a-z][a-z0-9_]{1,39})\/?$/

function route(sourceName: string, flow: FeedFlow, url: string, parse: (body: string) => readonly ParsedFeedItem[]): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, parse }
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return trimmed || undefined
}

function idString(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)) return value
  return undefined
}

function stamp(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined
  if (value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function day(value: string | undefined): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const parts = value.split('-')
  const year = Number(parts[0])
  const month = Number(parts[1])
  const date = Number(parts[2])
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(date)) return undefined
  const parsed = new Date(Date.UTC(year, month - 1, date))
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== date) return undefined
  return value
}

function jsonValue(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function decodeHtml(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|quot|amp|lt|gt|apos);/g, (entity) => {
    if (entity === '&quot;') return '"'
    if (entity === '&amp;') return '&'
    if (entity === '&lt;') return '<'
    if (entity === '&gt;') return '>'
    if (entity === '&apos;') return "'"
    const code = entity.startsWith('&#x') ? Number.parseInt(entity.slice(3, -1), 16) : Number.parseInt(entity.slice(2, -1), 10)
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity
  })
}

function selectedId(input: string, idPattern: RegExp, hosts: readonly string[], pathPattern: RegExp): string | undefined {
  if (idPattern.test(input)) return input
  try {
    const url = new URL(input)
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password || url.port || url.search || url.hash) return undefined
    return pathPattern.exec(url.pathname)?.[1]
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

function httpsUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return undefined
    return url
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

function appJson(body: string, message: string): Record<string, unknown> {
  const encoded = /id="__APP_DATA__">([\s\S]*?)<\/textarea>/.exec(body)?.[1]
  const payload = encoded ? record(jsonValue(decodeHtml(encoded), message)) : undefined
  if (!payload) throw new Error(message)
  return payload
}

function tigerPostUrl(id: string, link: unknown): string | undefined {
  const url = httpsUrl(link)
  if (!url || (url.hostname !== 'laohu8.com' && url.hostname !== 'www.laohu8.com') || url.pathname !== `/post/${id}`) return undefined
  return `${TIGER_ORIGIN}/post/${id}`
}

function tigerPosts(list: readonly unknown[], message: string): readonly ParsedFeedItem[] {
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of list) {
    if (items.length >= ITEM_LIMIT) break
    const post = record(value)
    const id = idString(post?.id)
    const title = text(post?.title)
    const url = id ? tigerPostUrl(id, post?.link) : undefined
    if (!id || !title || !url || seen.has(id)) continue
    seen.add(id)
    const publishedAt = stamp(post?.gmtCreate)
    items.push({ id, title, url, ...(publishedAt && { publishedAt }) })
  }
  if (items.length === 0) throw new Error(message)
  return items
}

function parseTigerHot(body: string): readonly ParsedFeedItem[] {
  const hot = record(appJson(body, 'Invalid Tiger hot feed').hotFeedData)
  const list = hot?.list
  if (!Array.isArray(list)) throw new Error('Invalid Tiger hot feed')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of list) {
    if (items.length >= ITEM_LIMIT) break
    const row = record(value)
    const cards = row?.cardData
    const card = Array.isArray(cards) ? record(cards[0]) : undefined
    const id = idString(card?.tweetId)
    const title = text(card?.title)
    const url = id ? tigerPostUrl(id, card?.shareLink) : undefined
    if (row?.cardType !== 'TWEET' || !id || !title || !url || seen.has(id)) continue
    seen.add(id)
    const publishedAt = stamp(card?.gmtCreate)
    items.push({ id, title, url, ...(publishedAt && { publishedAt }) })
  }
  if (items.length === 0) throw new Error('Invalid Tiger hot feed')
  return items
}

function parseTigerSelection(body: string): readonly ParsedFeedItem[] {
  const data = appJson(body, 'Invalid Tiger community')
  if (record(data.themeInfo) && Array.isArray(data.allList)) return tigerPosts(data.allList, 'Invalid Tiger theme')
  if (record(data.userPageInfo) && Array.isArray(data.tweetList)) return tigerPosts(data.tweetList, 'Invalid Tiger posts')
  throw new Error('Invalid Tiger community')
}

function aliyunTarget(href: string): { id: string; url: string } | undefined {
  const match = /^(?:https:\/\/developer\.aliyun\.com)?\/(article|ask)\/([1-9]\d{0,12})\/?$/.exec(href)
  const kind = match?.[1]
  const id = match?.[2]
  if ((kind !== 'article' && kind !== 'ask') || !id) return undefined
  return { id: `${kind}:${id}`, url: `${ALIYUN_ORIGIN}/${kind}/${id}` }
}

function aliyunItem(target: { id: string; url: string } | undefined, title: string | undefined,
  publishedAt: string | undefined, seen: Set<string>): ParsedFeedItem[] {
  if (!target || !title || seen.has(target.id)) return []
  seen.add(target.id)
  return [{ id: target.id, title, url: target.url, ...(publishedAt && { publishedAt }) }]
}

function parseAliyunGroup(body: string): readonly ParsedFeedItem[] {
  const blocks = [...body.matchAll(/<li class="all-list-box[^"]*">([\s\S]*?)<\/li>/g)]
  const seen = new Set<string>()
  const items = blocks.length > 0
    ? blocks.flatMap((match) => {
      const block = match[1] ?? ''
      let target: { id: string; url: string } | undefined
      for (const href of block.matchAll(/href="([^"]+)"/g)) {
        if (!href[1]) continue
        target = aliyunTarget(href[1])
        if (target) break
      }
      return aliyunItem(target, text(/<h3\b[^>]*>([\s\S]*?)<\/h3>/.exec(block)?.[1]),
        day(/<span class="time">([^<]*)<\/span>/.exec(block)?.[1]), seen)
    })
    : [...body.matchAll(
      /<a class="feed-item-content-title"[^>]*href="([^"]+)"[^>]*>\s*<h3\b[^>]*>([\s\S]*?)<\/h3>/g,
    )].flatMap(match => aliyunItem(
      match[1] ? aliyunTarget(match[1]) : undefined, text(match[2]), undefined, seen,
    ))
  if ((blocks.length === 0 && !body.includes('class="feed-item-content-title"')) || items.length === 0) throw new Error('Invalid Aliyun group')
  return items.slice(0, ITEM_LIMIT)
}

function parseQbitaiHot(body: string): readonly ParsedFeedItem[] {
  const start = body.indexOf('<!--热门文章 start-->')
  const end = start < 0 ? -1 : body.indexOf('<!--热门文章 end-->', start)
  if (start < 0 || end < 0) throw new Error('Invalid Qbitai hot articles')
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  const blocks = body.slice(start, end).match(/<a href="https:\/\/www\.qbitai\.com\/\d{4}\/\d{2}\/[1-9]\d{0,12}\.html"[\s\S]*?<\/a>/g) ?? []
  for (const block of blocks) {
    if (items.length >= ITEM_LIMIT) break
    const match = new RegExp(
      String.raw`href="(https:\/\/www\.qbitai\.com\/(\d{4})\/(\d{2})\/([1-9]\d{0,12})\.html)"[\s\S]*?<h4>([`
    + String.raw`\s\S]*?)<\/h4>[\s\S]*?<div class="info">(\d{4}-\d{2}-\d{2})<\/div>`,
      '',
    ).exec(block)
    const url = match?.[1]
    const year = match?.[2]
    const month = match?.[3]
    const id = match?.[4]
    const title = text(match?.[5])
    const publishedAt = day(match?.[6])
    if (!url || !year || !month || !id || !title || !publishedAt || !publishedAt.startsWith(`${year}-${month}-`) || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url, publishedAt })
  }
  if (items.length === 0) throw new Error('Invalid Qbitai hot articles')
  return items
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  route('老虎社区', 'F4', `${TIGER_ORIGIN}/community`, parseTigerHot),
  route('量子位', 'F4', 'https://www.qbitai.com/', parseQbitaiHot),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['老虎社区', {
    input: 'community', flows: ['F3', 'F5'], format: 'xml', fixedOrigin: TIGER_ORIGIN, parse: parseTigerSelection,
    resolve(input, flow) {
      const hosts = ['www.laohu8.com', 'laohu8.com']
      const theme = flow === 'F3' ? selectedId(input, TIGER_THEME, hosts, TIGER_THEME_PATH) : undefined
      const author = flow === 'F5' ? selectedId(input, TIGER_AUTHOR, hosts, TIGER_AUTHOR_PATH) : undefined
      if (theme) return new URL(`/subject/theme/${theme}`, TIGER_ORIGIN)
      if (author) return new URL(`/personal/${author}`, TIGER_ORIGIN)
      return undefined
    },
  }],
  ['阿里云开发者社区', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: ALIYUN_ORIGIN, parse: parseAliyunGroup,
    resolve(input, flow) {
      const group = flow === 'F3' ? selectedId(input, ALIYUN_GROUP, ['developer.aliyun.com'], ALIYUN_GROUP_PATH) : undefined
      return group ? new URL(`/group/${group}/`, ALIYUN_ORIGIN) : undefined
    },
  }],
])
