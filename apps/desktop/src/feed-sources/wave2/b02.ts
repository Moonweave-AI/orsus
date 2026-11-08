/** Desktop session feeds for wave 2 group b02. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const fields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const
const PRODUCT_AGENT = 'cantilune/0.0.1 (+https://github.com/deepseek-ai)'
const QIDIAN_FREE = 'https://m.qidian.com/free'
const QIDIAN_RANK = 'https://m.qidian.com/rank/yuepiao'
const JINGJI_HOME = 'https://www.21jingji.com/'
const JIEMIAN_FLASHES = 'https://papi.jiemian.com/page/api/kuaixun/getlistmore'
const ARTICLE_21 = /^https:\/\/m\.21jingji\.com\/article\/\d{8}\/herald\/([0-9a-f]{32})\.html$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = decodeHtml(value).replace(/\s+/g, ' ').trim()
  return trimmed || undefined
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d+$/.test(value)) return value
  return undefined
}

function published(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const millis = value > 10_000_000_000 ? value : value * 1000
    const date = new Date(millis)
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
  }
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (/^\d{10,13}$/.test(trimmed)) return published(Number(trimmed))
  if (!trimmed || trimmed.length > 64 || Number.isNaN(Date.parse(trimmed))) return undefined
  return trimmed
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, code: string) => codePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => codePoint(Number.parseInt(code, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function codePoint(code: number): string {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

async function document(fetch: typeof globalThis.fetch, url: string, message: string): Promise<string> {
  const response = await fetch(url, { headers: { 'user-agent': PRODUCT_AGENT, accept: 'text/html, application/json' } })
  if (!response.ok) throw new Error(`${message} returned HTTP ${response.status}`)
  return response.text()
}

function jsonDocument(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function qidianData(html: string): Record<string, unknown> {
  const match = /<script id="vite-plugin-ssr_pageContext" type="application\/json">([\s\S]*?)<\/script>/.exec(html)
  const payload = record(match?.[1] ? jsonDocument(match[1], 'Invalid Qidian page') : undefined)
  const props = record(record(payload?.pageContext)?.pageProps)
  const page = record(props?.pageData)
  if (!page) throw new Error('Invalid Qidian page')
  return page
}

function qidianBooks(rows: unknown, message: string): Record<string, unknown>[] {
  if (!Array.isArray(rows)) throw new Error(message)
  return rows.flatMap((value): Record<string, unknown>[] => {
    const book = record(value)
    const id = digits(book?.bid)
    const title = text(book?.bName)
    if (!id || !title) return []
    return [{ id, title, url: `https://book.qidian.com/info/${id}/` }]
  })
}

/** Read the recent chapters listed by Qidian for one book.
 * @param fetch - Guarded transport for the mobile Qidian origin.
 * @param bookId - Numeric platform book ID.
 * @returns Chapters in the order shown on the book page.
 */
export async function readQidianChapters(
  fetch: typeof globalThis.fetch,
  bookId: string,
): Promise<{ id: string; title: string; url: string; publishedAt?: string }[]> {
  if (!/^[1-9]\d{5,12}$/.test(bookId)) throw new Error('Invalid Qidian book')
  const chapters = qidianData(await document(fetch, `https://m.qidian.com/book/${bookId}/`, 'Qidian chapters')).recentChapters
  if (!Array.isArray(chapters)) throw new Error('Invalid Qidian chapters')
  return chapters.flatMap((value) => {
    const chapter = record(value)
    const id = digits(chapter?.id)
    const title = text(chapter?.cN)
    if (!id || !title) return []
    const publishedAt = published(chapter?.uT)
    return [{ id, title, url: `https://m.qidian.com/chapter/${bookId}/${id}/`, ...(publishedAt && { publishedAt }) }]
  })
}

function jingjiArticles(html: string, pattern: RegExp, message: string): Record<string, unknown>[] {
  const sections = [...html.matchAll(pattern)]
  if (sections.length === 0) throw new Error(message)
  const seen = new Set<string>()
  return sections.flatMap((section): Record<string, unknown>[] => [...(section[1] ?? '').matchAll(/<a href="(https:\/\/m\.21jingji\.com\/article\/[^"]+)"([^>]*)>/g)].flatMap((match): Record<string, unknown>[] => {
    const href = match[1]
    const id = href ? ARTICLE_21.exec(href)?.[1] : undefined
    const title = text(/title="([^"]*)"/.exec(match[2] ?? '')?.[1])
    if (!id || !title || !href || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: href }]
  }))
}

/** Session-backed flows that have no public feed document. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('界面新闻', 'https://www.jiemian.com', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://papi.jiemian.com'], maxRequests: 1, fields,
      read: async ({ fetch }) => {
        const url = `${JIEMIAN_FLASHES}?cid=1324kb&start_time=${Math.floor(Date.now() / 1000)}&page=1&tagid=1324`
        const response = await fetch(url, { headers: { 'user-agent': PRODUCT_AGENT, accept: 'application/json' } })
        if (!response.ok) throw new Error(`Jiemian flashes returned HTTP ${response.status}`)
        const result = record(record(jsonDocument(await response.text(), 'Invalid Jiemian flashes'))?.result)
        if (!result || !Array.isArray(result.list)) throw new Error('Invalid Jiemian flashes')
        return result.list.flatMap((value): Record<string, unknown>[] => {
          const flash = record(value)
          const id = digits(flash?.id)
          const title = text(flash?.title)
          if (!id || !title) return []
          return [{ id, title, url: `https://www.jiemian.com/article/${id}.html`, ...(published(flash?.publishtime) && { publishedAt: published(flash?.publishtime) }) }]
        })
      },
    },
  }),
  defineFeedSource('起点中文网', 'https://www.qidian.com', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://m.qidian.com'], maxRequests: 1, fields,
      read: async ({ fetch }) => qidianBooks(qidianData(await document(fetch, QIDIAN_FREE, 'Qidian free books')).curFree, 'Invalid Qidian free books'),
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://m.qidian.com'], maxRequests: 1, fields,
      read: async ({ fetch }) => qidianBooks(qidianData(await document(fetch, QIDIAN_RANK, 'Qidian rank')).records, 'Invalid Qidian rank'),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://m.qidian.com'], maxRequests: 1, fields,
      parameters: [{ name: 'bookId', required: true }],
      input: { kind: 'channel', argument: 'bookId', pattern: '[1-9][0-9]{5,12}' },
      read: async ({ fetch, args }) => readQidianChapters(fetch, String(args.bookId)),
    },
  }),
  defineFeedSource('21世纪经济报道', 'https://www.21jingji.com', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.21jingji.com'], maxRequests: 1, fields,
      read: async ({ fetch }) => jingjiArticles(await document(fetch, JINGJI_HOME, '21jingji rank'), /<ul class="hot-list">([\s\S]*?)<\/ul>/g, 'Invalid 21jingji rank'),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.21jingji.com'], maxRequests: 1, fields,
      read: async ({ fetch }) => jingjiArticles(await document(fetch, JINGJI_HOME, '21jingji news'), /<div class="news-list">\s*<ul>([\s\S]*?)<\/ul>/g, 'Invalid 21jingji news'),
    },
  }),
]
