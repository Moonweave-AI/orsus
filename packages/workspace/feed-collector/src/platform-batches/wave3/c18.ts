/** Public feeds for wave 3 group c18. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const ITEM_LIMIT = 30
const QYER_MESSAGE = 'Invalid Qyer forum'
const CVF_MESSAGE = 'Invalid CVF author papers'
const QYER_ORIGIN = 'https://m.qyer.com'
const CVF_ORIGIN = 'https://openaccess.thecvf.com'
const FORUM_ID = /^[1-9]\d{0,3}$/
const THREAD_ID = /^[1-9]\d{0,11}$/
const CVF_AUTHOR = /^[A-Za-z][A-Za-z .'-]{0,78}[A-Za-z]$/
const CVF_PAPER = /^\/content\/([A-Za-z0-9]+)\/html\/([A-Za-z0-9][A-Za-z0-9_]{0,180})\.html$/
const CVF_CONFERENCES = new Set([
  'CVPR2021', 'CVPR2022', 'CVPR2023', 'CVPR2024', 'CVPR2025', 'CVPR2026',
  'ICCV2021', 'ICCV2023', 'ICCV2025',
  'WACV2021', 'WACV2022', 'WACV2023', 'WACV2024', 'WACV2025', 'WACV2026',
])

const htmlHeaders = { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT }

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  const raw = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  return raw || undefined
}

function decode(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function forumId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 9999) return String(value)
  return typeof value === 'string' && FORUM_ID.test(value) ? value : undefined
}

function threadId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) {
    const id = String(value)
    return THREAD_ID.test(id) ? id : undefined
  }
  return typeof value === 'string' && THREAD_ID.test(value) ? value : undefined
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function initialState(body: string): Record<string, unknown> {
  const marker = 'window.__INITIAL_STATE__='
  const start = body.indexOf(marker)
  const blob = start < 0 ? '' : body.slice(start + marker.length)
  const end = blob.indexOf(';(function()')
  if (end < 0) throw new Error(QYER_MESSAGE)
  const state = record(readJson(blob.slice(0, end), QYER_MESSAGE))
  if (!state) throw new Error(QYER_MESSAGE)
  return state
}

/** Topics from one mobile forum page, in the board's list order. */
function parseQyerForum(body: string, expectedForumId?: string): readonly ParsedFeedItem[] {
  const data = record(record(initialState(body).renderData)?.data)
  const forum = record(data?.forum)
  const list = record(data?.threads)?.list
  const id = forumId(forum?.id)
  if (!id || text(forum?.url) !== `${QYER_ORIGIN}/bbs/forum-${id}-1.html` || (expectedForumId !== undefined && expectedForumId !== id) || !Array.isArray(list)) {
    throw new Error(QYER_MESSAGE)
  }
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  for (const value of list) {
    if (items.length >= ITEM_LIMIT) break
    const item = record(value)
    const thread = threadId(item?.id)
    const title = text(item?.subject)
    const url = text(item?.url)
    if (!thread || !title || url !== `${QYER_ORIGIN}/bbs/thread-${thread}-1.html` || seen.has(thread)) continue
    seen.add(thread)
    const author = text(record(item?.user)?.username)
    items.push({ id: thread, title, url, ...(author && author !== title && { summary: author }) })
  }
  if (list.length > 0 && items.length === 0) throw new Error(QYER_MESSAGE)
  return items
}

function qyerForum(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3' || !FORUM_ID.test(input)) return undefined
  return new URL(`${QYER_ORIGIN}/bbs/forum-${input}-1.html`)
}

async function readQyerForum(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const forum = /^\/bbs\/forum-([1-9]\d{0,3})-1\.html$/.exec(url.pathname)?.[1]
  if (!forum) throw new Error(QYER_MESSAGE)
  const response = await fetcher(url, { headers: htmlHeaders })
  if (!response.ok) throw new Error(`Qyer returned HTTP ${response.status}`)
  return parseQyerForum(await response.text(), forum)
}

/** Papers returned by one conference's author search. */
function parseCvfAuthorPapers(body: string): readonly ParsedFeedItem[] {
  const author = decode(/<p><i>Results for "([^"]*)"\.<\/i><\/p>/.exec(body)?.[1] ?? '')
  if (!author || !CVF_AUTHOR.test(author)) throw new Error(CVF_MESSAGE)
  const seen = new Set<string>()
  const items: ParsedFeedItem[] = []
  const matches = [...body.matchAll(/<dt class="ptitle">\s*<br>\s*<a href="([^"]+)">([^<]*)<\/a>\s*<\/dt>/g)]
  for (const match of matches) {
    if (items.length >= ITEM_LIMIT) break
    // A ptitle match always captures the href and the title.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const href = match[1]!
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const rawTitle = match[2]!
    const index = match.index
    const paper = CVF_PAPER.exec(href)
    if (!paper) continue
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const conference = paper[1]!
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const slug = paper[2]!
    const title = decode(rawTitle)
    const next = body.indexOf('<dt class="ptitle">', index + match[0].length)
    const block = body.slice(index, next < 0 ? undefined : next)
    const authored = block.includes(`name="query_author" value="${author}"`)
      || block.includes(`name="query_author" value="${author.replaceAll("'", '&#39;')}"`)
    if (!CVF_CONFERENCES.has(conference) || !slug || !title || seen.has(slug) || !authored) continue
    seen.add(slug)
    items.push({
      id: slug,
      title,
      url: `${CVF_ORIGIN}${href}`,
      ...(author !== title && { summary: author }),
    })
  }
  if (matches.length > 0 && items.length === 0) throw new Error(CVF_MESSAGE)
  return items
}

function cvfAuthor(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5') return undefined
  const slash = input.indexOf('/')
  if (slash <= 0) return undefined
  const conference = input.slice(0, slash)
  const author = input.slice(slash + 1)
  if (!CVF_CONFERENCES.has(conference) || !CVF_AUTHOR.test(author)) return undefined
  const url = new URL(`${CVF_ORIGIN}/${conference}`)
  url.searchParams.set('query_author', author)
  return url
}

async function readCvfAuthor(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const conference = url.pathname.slice(1)
  const author = url.searchParams.get('query_author') ?? ''
  if (!CVF_CONFERENCES.has(conference) || !CVF_AUTHOR.test(author)) throw new Error(CVF_MESSAGE)
  const response = await fetcher(new URL(`${CVF_ORIGIN}/${conference}`), {
    method: 'POST',
    headers: { ...htmlHeaders, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ query_author: author }).toString(),
  })
  if (!response.ok) throw new Error(`CVF returned HTTP ${response.status}`)
  const body = await response.text()
  const echoed = decode(/<p><i>Results for "([^"]*)"\.<\/i><\/p>/.exec(body)?.[1] ?? '')
  if (echoed !== author) throw new Error(CVF_MESSAGE)
  const items = parseCvfAuthorPapers(body)
  if (items.some(item => !item.url?.startsWith(`${CVF_ORIGIN}/content/${conference}/`))) throw new Error(CVF_MESSAGE)
  return items
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = []

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['穷游', {
    input: 'community',
    flows: ['F3'],
    format: 'xml',
    fixedOrigin: QYER_ORIGIN,
    maxRequests: 1,
    resolve: qyerForum,
    parse: body => parseQyerForum(body),
    readFixed: readQyerForum,
  }],
  ['CVF Open Access', {
    input: 'query',
    flows: ['F5'],
    format: 'xml',
    fixedOrigin: CVF_ORIGIN,
    maxRequests: 1,
    resolve: cvfAuthor,
    parse: parseCvfAuthorPapers,
    readFixed: readCvfAuthor,
  }],
])
