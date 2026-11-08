/** Desktop session feeds for wave 2 group b18. */
import { defineFeedSource, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const USER_AGENT = 'cantilune/0.0.1 (+https://github.com/deepseek-ai)'
const BOARD_MENU = 'https://www.2chan.net/bbsmenu.html'
const HOT_CATALOG = 'https://may.2chan.net/b/futaba.php?mode=cat&sort=6'
const NEW_CATALOG = 'https://may.2chan.net/b/futaba.php?mode=cat&sort=1'
const fields = { id: 'id', title: 'title', url: 'url' } as const

interface FeedRow {
  id: string
  title: string
  url: string
}

function text(value: string | undefined): string | undefined {
  if (!value) return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => {
      const code = Number(digits)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : _
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

async function futabaHtml(fetch: typeof globalThis.fetch, url: string, invalid: string): Promise<string> {
  const response = await fetch(url, { headers: { 'user-agent': USER_AGENT, accept: 'text/html' } })
  if (!response.ok) throw new Error(invalid)
  return new TextDecoder('shift_jis').decode(await response.arrayBuffer())
}

function boardUrl(href: string): string | undefined {
  if (href.includes('..') || !URL.canParse(href)) return undefined
  const url = new URL(href)
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  if (url.hostname !== '2chan.net' && !url.hostname.endsWith('.2chan.net')) return undefined
  if (!/^\/[A-Za-z0-9_./-]+\.htm$/.test(url.pathname)) return undefined
  return url.href
}

/** Board links on the Futaba menu. Links outside 2chan are dropped. */
function futabaBoards(body: string): FeedRow[] {
  if (!body.includes('target="cont"')) throw new Error('Invalid Futaba boards')
  const seen = new Set<string>()
  return [...body.matchAll(/<a href="([^"]+)" target="cont">([^<]*)<\/a>/g)].flatMap((match): FeedRow[] => {
    const href = match[1]
    const title = text(decodeHtml(match[2] ?? ''))
    const url = href ? boardUrl(href) : undefined
    if (!url || !title || seen.has(url)) return []
    seen.add(url)
    return [{ id: url, title, url }]
  })
}

/** Threads in one Futaba catalog. Rows without a subject are dropped. */
function futabaThreads(body: string, invalid: string): FeedRow[] {
  if (!body.includes('cattable')) throw new Error(invalid)
  const seen = new Set<string>()
  return [...body.matchAll(/<a href='res\/([1-9]\d{4,12})\.htm'[\s\S]{0,800}?<small>([^<]*)<\/small>/g)]
    .flatMap((match): FeedRow[] => {
      const id = match[1]
      const title = text(decodeHtml(match[2] ?? ''))
      if (!id || !title || seen.has(id)) return []
      seen.add(id)
      const url = `https://may.2chan.net/b/res/${id}.htm`
      return [{ id, title, url }]
    })
}

function readBoards(): LocalFeedReader {
  return async ({ fetch }) => futabaBoards(await futabaHtml(fetch, BOARD_MENU, 'Invalid Futaba boards'))
}

function readCatalog(url: string, invalid: string): LocalFeedReader {
  return async ({ fetch }) => futabaThreads(await futabaHtml(fetch, url, invalid), invalid)
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('2chan Futaba', 'https://www.2chan.net', {
    F3: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.2chan.net'], maxRequests: 1, fields,
      read: readBoards(),
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://may.2chan.net'], maxRequests: 1, fields,
      read: readCatalog(HOT_CATALOG, 'Invalid Futaba hot catalog'),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://may.2chan.net'], maxRequests: 1, fields,
      read: readCatalog(NEW_CATALOG, 'Invalid Futaba new catalog'),
    },
  }),
]
