/** Public feeds for wave 3 group c07. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, FeedItemBody, ParsedFeedItem } from '../../types.ts'

const userAgent = DEFAULT_USER_AGENT
const JIUYAN_USER = /^[0-9a-f]{32}$/
const JIUYAN_ARTICLE = /^[A-Za-z0-9]{6,40}$/
const JIUYAN_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/
const BAHAMUT_BOARD = /^[1-9]\d{0,6}$/
const STOCK_TOPIC = '102'

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function decodeHtml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function plain(value: string): string {
  return decodeHtml(value.replace(/<[^>]+>/g, ' '))
}

function bounded(items: ParsedFeedItem[], message: string): readonly ParsedFeedItem[] {
  if (items.length === 0) throw new Error(message)
  return items.slice(0, 30)
}

function region(body: string, startMark: string, endMark: string, message: string): string {
  const start = body.indexOf(startMark)
  const end = start < 0 ? -1 : body.indexOf(endMark, start + startMark.length)
  if (start < 0 || end < 0) throw new Error(message)
  return body.slice(start, end)
}

function parseMafengwoGroups(body: string): readonly ParsedFeedItem[] {
  const section = region(body, '最活跃小组', '小组精选', 'Invalid Mafengwo active groups')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const match of section.matchAll(/href="\/g\/(\d+)\.html"[^>]*>([^<]+)<\/a>/g)) {
    const id = match[1] ?? ''
    const title = decodeHtml(match[2] ?? '')
    if (!/^[1-9]\d{0,11}$/.test(id) || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://www.mafengwo.cn/g/${id}.html` })
  }
  return bounded(items, 'Invalid Mafengwo active groups')
}

function parseOschinaHot(body: string): readonly ParsedFeedItem[] {
  const section = region(body, '热门资讯', '<footer', 'Invalid OSChina hot news')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const pattern = new RegExp(
    String.raw`<a class="ui circular small label type\d+">(\d+)<\/a>[\s\S]{0,700}?<a class="header" href=`
    + String.raw`"(https:\/\/www\.oschina\.net\/news\/(\d+)[^"]*)">([^<]+)<\/a>`,
    'g',
  )
  for (const match of section.matchAll(pattern)) {
    const rank = match[1] ?? ''
    const url = match[2] ?? ''
    const id = match[3] ?? ''
    const title = decodeHtml(match[4] ?? '')
    if (!/^\d+$/.test(rank) || !/^\d{4,12}$/.test(id) || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url })
  }
  return bounded(items, 'Invalid OSChina hot news')
}

function parseNicoRecommend(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('StageRecommendVideoCard')) throw new Error('Invalid Niconico recommendations')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const pattern = /href="https:\/\/www\.nicovideo\.jp\/watch\/(sm\d+)\?ref=nicotop_stage_video_content"[\s\S]{0,1800}?aria-label="([^"]+)"/g
  for (const match of body.matchAll(pattern)) {
    const id = match[1] ?? ''
    const title = decodeHtml(match[2] ?? '')
    if (!/^sm\d{5,12}$/.test(id) || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://www.nicovideo.jp/watch/${id}` })
  }
  return bounded(items, 'Invalid Niconico recommendations')
}

function parseBbcMostRead(body: string): readonly ParsedFeedItem[] {
  const section = region(body, 'data-component="mostRead"', '</ol>', 'Invalid BBC most read')
  if (!section.includes('Most read')) throw new Error('Invalid BBC most read')
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  const pattern = /<a href="(\/news\/articles\/([a-z0-9]+))"[^>]*>[\s\S]{0,500}?<span[^>]*>([^<]+)<\/span>/g
  for (const match of section.matchAll(pattern)) {
    const path = match[1] ?? ''
    const id = match[2] ?? ''
    const title = decodeHtml(match[3] ?? '')
    if (!/^[a-z0-9]{8,20}$/.test(id) || !title || seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://www.bbc.co.uk${path}` })
  }
  return bounded(items, 'Invalid BBC most read')
}

function parseBahamutBoard(body: string): readonly ParsedFeedItem[] {
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  let board = ''
  const pattern = /href="C\.php\?bsn=(\d+)&(?:amp;)?snA=(\d+)[^"]*"\s+class="b-list__main__title">([^<]+)/g
  for (const match of body.matchAll(pattern)) {
    const bsn = match[1] ?? ''
    const serial = match[2] ?? ''
    const title = decodeHtml(match[3] ?? '')
    if (!BAHAMUT_BOARD.test(bsn) || !/^[1-9]\d{0,11}$/.test(serial) || !title) continue
    if (!board) board = bsn
    if (bsn !== board) continue
    const id = `${bsn}-${serial}`
    if (seen.has(id)) continue
    seen.add(id)
    items.push({ id, title, url: `https://forum.gamer.com.tw/C.php?bsn=${bsn}&snA=${serial}` })
  }
  return bounded(items, 'Invalid Bahamut board')
}

interface Cursor {
  source: string
  index: number
}

function fail(message: string): never {
  throw new Error(message)
}

function skip(cursor: Cursor): void {
  const { source } = cursor
  while (cursor.index < source.length && /\s/.test(source[cursor.index] ?? '')) cursor.index += 1
}

function eat(cursor: Cursor, expected: string, message: string): void {
  if (!cursor.source.startsWith(expected, cursor.index)) fail(message)
  cursor.index += expected.length
}

function scanEnd(source: string, start: number, message: string): number {
  let depth = 0
  let string = false
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (string) {
      if (char === '\\') { index += 1; continue }
      if (char === '"') string = false
      continue
    }
    if (char === '"') { string = true; continue }
    if (char === '{' || char === '[' || char === '(') { depth += 1; continue }
    if (char === '}' || char === ']' || char === ')') {
      depth -= 1
      if (depth < 0) return index
    }
  }
  return fail(message)
}

function scanArguments(source: string, start: number, message: string): number {
  let depth = 0
  let string = false
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (string) {
      if (char === '\\') { index += 1; continue }
      if (char === '"') string = false
      continue
    }
    if (char === '"') { string = true; continue }
    if (char === '(') { depth += 1; continue }
    if (char === ')' && depth === 0) return index
    if (char === ')') depth -= 1
  }
  return fail(message)
}

function parseString(cursor: Cursor, message: string): string {
  eat(cursor, '"', message)
  let value = ''
  const { source } = cursor
  while (cursor.index < source.length) {
    const char = source[cursor.index] ?? ''
    if (char === '"') { cursor.index += 1; return value }
    if (char !== '\\') { value += char; cursor.index += 1; continue }
    const escaped = source[cursor.index + 1]
    if (escaped === 'u') {
      const hex = source.slice(cursor.index + 2, cursor.index + 6)
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail(message)
      value += String.fromCharCode(Number.parseInt(hex, 16))
      cursor.index += 6
      continue
    }
    const mapped = escaped === 'n' ? '\n' : escaped === 'r' ? '\r' : escaped === 't' ? '\t' : escaped === '"' || escaped === '\\' || escaped === '/' ? escaped : undefined
    if (mapped === undefined) fail(message)
    value += mapped
    cursor.index += 2
  }
  return fail(message)
}

function parseIdent(cursor: Cursor, message: string): string {
  const match = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(cursor.source.slice(cursor.index))
  if (!match?.[0]) fail(message)
  cursor.index += match[0].length
  return match[0]
}

function parseNumber(cursor: Cursor, message: string): number {
  const match = /^-?(?:\d+\.\d+|\d+|\.\d+)/.exec(cursor.source.slice(cursor.index))
  if (!match?.[0]) fail(message)
  const value = Number(match[0])
  if (!Number.isFinite(value)) fail(message)
  cursor.index += match[0].length
  return value
}

function parseObject(cursor: Cursor, env: ReadonlyMap<string, unknown> | undefined, message: string): Record<string, unknown> {
  eat(cursor, '{', message)
  const result: Record<string, unknown> = { __proto__: null }
  skip(cursor)
  if (cursor.source[cursor.index] === '}') { cursor.index += 1; return result }
  while (cursor.index < cursor.source.length) {
    skip(cursor)
    const key = cursor.source[cursor.index] === '"' ? parseString(cursor, message) : parseIdent(cursor, message)
    skip(cursor)
    eat(cursor, ':', message)
    const value = parseValue(cursor, env, message)
    if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') result[key] = value
    skip(cursor)
    if (cursor.source[cursor.index] === ',') { cursor.index += 1; skip(cursor); if (cursor.source[cursor.index] === '}') { cursor.index += 1; return result }; continue }
    if (cursor.source[cursor.index] === '}') { cursor.index += 1; return result }
    fail(message)
  }
  return fail(message)
}

function parseArray(cursor: Cursor, env: ReadonlyMap<string, unknown> | undefined, message: string): unknown[] {
  eat(cursor, '[', message)
  const result: unknown[] = []
  skip(cursor)
  if (cursor.source[cursor.index] === ']') { cursor.index += 1; return result }
  while (cursor.index < cursor.source.length) {
    result.push(parseValue(cursor, env, message))
    skip(cursor)
    if (cursor.source[cursor.index] === ',') { cursor.index += 1; skip(cursor); if (cursor.source[cursor.index] === ']') { cursor.index += 1; return result }; continue }
    if (cursor.source[cursor.index] === ']') { cursor.index += 1; return result }
    fail(message)
  }
  return fail(message)
}

function parseValue(cursor: Cursor, env: ReadonlyMap<string, unknown> | undefined, message: string): unknown {
  skip(cursor)
  const char = cursor.source[cursor.index]
  if (char === '"') return parseString(cursor, message)
  if (char === '{') return parseObject(cursor, env, message)
  if (char === '[') return parseArray(cursor, env, message)
  if (char === '-' || char === '.' || (char !== undefined && char >= '0' && char <= '9')) return parseNumber(cursor, message)
  if (cursor.source.startsWith('Array(0)', cursor.index)) {
    cursor.index += 'Array(0)'.length
    return []
  }
  const name = parseIdent(cursor, message)
  if (name === 'true') return true
  if (name === 'false') return false
  if (name === 'null') return null
  if (!env?.has(name)) fail(message)
  return env.get(name)
}

function parseLiteralList(source: string, message: string): unknown[] {
  const cursor: Cursor = { source, index: 0 }
  const values: unknown[] = []
  skip(cursor)
  if (cursor.index >= source.length) return values
  while (cursor.index < source.length) {
    values.push(parseValue(cursor, undefined, message))
    skip(cursor)
    if (cursor.index >= source.length) return values
    eat(cursor, ',', message)
  }
  return values
}

/** Read the Nuxt page payload embedded as a function of literal arguments.
 * @param body - HTML document.
 * @param message - Failure text when the payload is absent or not a data expression.
 * @returns The returned page object.
 */
function nuxtRoot(body: string, message: string): Record<string, unknown> {
  const marker = body.indexOf('window.__NUXT__')
  const start = marker < 0 ? -1 : body.indexOf('(function(', marker)
  const paramsEnd = start < 0 ? -1 : body.indexOf('){return', start)
  if (start < 0 || paramsEnd < 0) fail(message)
  const params = body.slice(start + '(function('.length, paramsEnd).split(',').map(name => name.trim()).filter(Boolean)
  let expressionStart = paramsEnd + '){return'.length
  while (/\s/.test(body[expressionStart] ?? '')) expressionStart += 1
  const expressionEnd = scanEnd(body, expressionStart, message)
  if (body[expressionEnd] !== '}' || body[expressionEnd + 1] !== '(') fail(message)
  const argumentsStart = expressionEnd + 2
  const argumentsEnd = scanArguments(body, argumentsStart, message)
  const values = parseLiteralList(body.slice(argumentsStart, argumentsEnd), message)
  if (values.length !== params.length) fail(message)
  const env = new Map(params.map((name, index) => [name, values[index]]))
  const cursor: Cursor = { source: body.slice(expressionStart, expressionEnd), index: 0 }
  const root = record(parseValue(cursor, env, message))
  skip(cursor)
  if (!root || cursor.index !== cursor.source.length) fail(message)
  return root
}

function jiuyanPage(body: string, message: string): { routePath: string; page: Record<string, unknown>; list: readonly unknown[] } {
  const root = nuxtRoot(body, message)
  const routePath = text(root.routePath)
  const data = root.data
  const page = Array.isArray(data) ? record(data[0]) : undefined
  if (!routePath || !page || !Array.isArray(page.list)) fail(message)
  return { routePath, page, list: page.list }
}

function jiuyanItem(value: unknown, message: string): ParsedFeedItem | undefined {
  const row = record(value)
  const id = text(row?.article_id)
  const title = plain(text(row?.title) ?? '')
  if (!row || !id || !JIUYAN_ARTICLE.test(id) || !title) return undefined
  const publishedAt = text(row.create_time)
  const clock = publishedAt && JIUYAN_CLOCK.test(publishedAt) ? publishedAt : undefined
  if (publishedAt && !clock) fail(message)
  return { id, title, url: `https://www.jiuyangongshe.com/a/${id}`, ...(clock ? { publishedAt: clock } : {}) }
}

/** Read the native article search results, excluding suggestions and stock cards.
 * @param body - Server-rendered search page.
 * @returns Articles in the native results order.
 */
export function parseJiuyanSearch(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Jiuyan article search'
  const { routePath, page, list } = jiuyanPage(body, message)
  if (routePath !== '/search/new' || typeof record(page.paginate)?.totalCount !== 'number') fail(message)
  const items = new Map<string, ParsedFeedItem>()
  for (const value of list) {
    const item = jiuyanItem(value, message)
    if (item && !items.has(item.id)) items.set(item.id, item)
  }
  if (list.length > 0 && items.size === 0) fail(message)
  return [...items.values()].slice(0, 30)
}

/** Read a public article body only when the requested article has no reading restrictions.
 * @param body - Server-rendered article page.
 * @param id - Requested article identifier.
 * @returns The public article body when available.
 */
export function parseJiuyanDetail(body: string, id: string): FeedItemBody | undefined {
  const root = nuxtRoot(body, 'Invalid Jiuyan article')
  const page = Array.isArray(root.data) ? record(root.data[0]) : undefined
  const article = record(page?.data)
  if (root.routePath !== `/a/${id}` || article?.article_id !== id || article.read_limit !== 0
    || article.read_pay_limit !== 0 || article.user_read_limit !== 0) return undefined
  const content = text(article.content)
  return content && plain(content) ? { text: content, format: 'html' } : undefined
}

/** Parse Jiuyan articles scoped to the requested native category.
 * @param body - Server-rendered topic page.
 * @param topic - Expected category identifier.
 * @returns Topic articles in the platform's page order.
 */
export function parseJiuyanTopic(body: string, topic: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Jiuyan topic'
  const { routePath, page, list } = jiuyanPage(body, message)
  const category = record(page.searchData)?.category_id
  if (routePath !== `/study_hot/0_${topic}` || String(category) !== topic) fail(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of list) {
    const row = record(value)
    const categories = row?.categoryIdSet
    const matches = Array.isArray(categories) && categories.some(item => String(item) === topic)
    const item = matches ? jiuyanItem(value, message) : undefined
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
  }
  return bounded(items, message)
}

function parseJiuyanHeat(body: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Jiuyan 30-day heat'
  const { routePath, page, list } = jiuyanPage(body, message)
  if (routePath !== '/study_30' || text(page.timeText) !== '30天热度') fail(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of list) {
    const item = jiuyanItem(value, message)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
  }
  return bounded(items, message)
}

function parseJiuyanAuthor(body: string, expectedUser?: string): readonly ParsedFeedItem[] {
  const message = 'Invalid Jiuyan author'
  const { routePath, page, list } = jiuyanPage(body, message)
  const userId = text(page.user_id)
  if (!userId || routePath !== `/u/${userId}` || (expectedUser ? userId !== expectedUser : !JIUYAN_USER.test(userId))) fail(message)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of list) {
    const row = record(value)
    const author = text(record(row?.user)?.user_id)
    if (row?.type !== 1 || author !== userId) continue
    const item = jiuyanItem(value, message)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    items.push(item)
  }
  return bounded(items, message)
}

/** Identify the daily article selections published by Jiuyan's official account.
 * @param body - Server-rendered official account page.
 * @returns The newest official digest and earlier editions on the current page.
 */
export function parseJiuyanEditorDigests(body: string): readonly ParsedFeedItem[] {
  const items = parseJiuyanAuthor(body, '1').filter(item => /^\d{1,2}月\s*\d{1,2}日?(?:\s*[-–—至]\s*(?:\d{1,2}月\s*)?\d{1,2}日)?\s*公社内容精选$/u.test(item.title))
  return bounded(items.sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')), 'Missing Jiuyan editorial digests')
}

function jiuyanAuthor(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5' || !JIUYAN_USER.test(input)) return undefined
  return new URL(`https://www.jiuyangongshe.com/u/${input}`)
}

function bahamutBoard(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !BAHAMUT_BOARD.test(input)) return undefined
  return new URL(`https://forum.gamer.com.tw/B.php?bsn=${input}`)
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '马蜂窝', flow: 'F4', url: 'https://www.mafengwo.cn/group/', userAgent, parse: parseMafengwoGroups },
  { sourceName: '韭研公社', flow: 'F3', url: 'https://www.jiuyangongshe.com/study_hot/0_102', userAgent, parse: body => parseJiuyanTopic(body, STOCK_TOPIC) },
  { sourceName: '韭研公社', flow: 'F4', url: 'https://www.jiuyangongshe.com/study_30', userAgent, parse: parseJiuyanHeat },
  { sourceName: '开源中国OSChina', flow: 'F4', url: 'https://www.oschina.net/news/column?columnId=4', userAgent, parse: parseOschinaHot },
  { sourceName: 'Niconico', flow: 'F1', url: 'https://www.nicovideo.jp/', userAgent, parse: parseNicoRecommend },
  { sourceName: 'BBC', flow: 'F4', url: 'https://www.bbc.co.uk/news', userAgent, parse: parseBbcMostRead },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['韭研公社', {
    input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://www.jiuyangongshe.com', parse: parseJiuyanAuthor, resolve: jiuyanAuthor,
  }],
  ['Bahamut巴哈姆特', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: 'https://forum.gamer.com.tw', parse: parseBahamutBoard, resolve: bahamutBoard,
  }],
])
