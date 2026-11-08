/** Desktop readers for wave 2 group b05 flows that have no header-free host document. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

function decodeHtml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => {
      const code = Number(digits)
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, digits: string) => {
      const code = Number.parseInt(digits, 16)
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

async function bodyBytes(fetch: typeof globalThis.fetch, url: string, headers?: HeadersInit): Promise<Uint8Array> {
  const response = await fetch(url, headers ? { headers } : undefined)
  if (!response.ok) throw new Error('Feed request failed')
  return new Uint8Array(await response.arrayBuffer())
}

function utf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes)
}

function decodeListed(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 800)).toLowerCase()
  if (head.includes('charset=gbk') || head.includes('charset=gb2312')) return new TextDecoder('gbk').decode(bytes)
  const decoded = utf8(bytes)
  return decoded.includes('\uFFFD') ? new TextDecoder('gbk').decode(bytes) : decoded
}

interface FeedRow { id: string; title: string; url: string; publishedAt?: string; summary?: string }

function amebaEntries(html: string): FeedRow[] {
  if (!html.includes('BloggerEntryItem_Link__')) throw new Error('Invalid Ameba entries')
  const rows: FeedRow[] = []
  const pattern = /href="(https:\/\/ameblo\.jp\/[A-Za-z0-9_-]+\/entry-(\d+)\.html)"[^>]*>[\s\S]{0,900}?alt="([^"]*)"/g
  for (const match of html.matchAll(pattern)) {
    const title = decodeHtml(match[3] ?? '').replace(/の画像$/, '').trim()
    const id = match[2] ?? ''
    if (!/^[1-9][0-9]{4,20}$/.test(id) || !title) continue
    rows.push({ id, title: title.slice(0, 512), url: match[1] ?? '' })
  }
  return rows
}

function amebaRanking(html: string): FeedRow[] {
  if (!html.includes('RankingItem_Link__')) throw new Error('Invalid Ameba ranking')
  const links = [...html.matchAll(/class="RankingItem_Link__[^"]*" href="(https:\/\/ameblo\.jp\/([A-Za-z0-9_-]{2,40})\/)"/g)]
  const names = [...html.matchAll(/Nickname__[^"]*">([^<]+)/g)].map(match => decodeHtml(match[1] ?? ''))
  return links.flatMap((match, index): FeedRow[] => {
    const title = names[index] ?? ''
    const id = match[2] ?? ''
    if (!title || !/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38}[A-Za-z0-9])?$/.test(id)) return []
    return [{ id, title: title.slice(0, 512), url: match[1] ?? '' }]
  })
}

function goodreadsBooks(html: string): FeedRow[] {
  if (!html.includes('goodreads.com') && !html.includes('/book/show/')) throw new Error('Invalid Goodreads books')
  const rows: FeedRow[] = []
  const seen = new Set<string>()
  for (const match of html.matchAll(/<a title="([^"]*)" href="(\/book\/show\/(\d+)[^"]*)"/g)) {
    const id = match[3] ?? ''
    const title = decodeHtml(match[1] ?? '')
    if (!/^[1-9][0-9]{0,11}$/.test(id) || !title || seen.has(id)) continue
    seen.add(id)
    rows.push({ id, title: title.slice(0, 512), url: `https://www.goodreads.com${match[2]}` })
  }
  if (rows.length === 0) throw new Error('Invalid Goodreads books')
  return rows
}

function pttBoards(html: string): FeedRow[] {
  if (!html.includes('board-name')) throw new Error('Invalid PTT boards')
  return [...html.matchAll(
    /href="\/bbs\/([A-Za-z0-9_]{2,32})\/index\.html"[\s\S]{0,500}?<div class="board-title">([\s\S]*?)<\/div>/g,
  )].flatMap((match): FeedRow[] => {
    const id = match[1] ?? ''
    const title = decodeHtml(match[2] ?? '') || id
    if (!id || !title) return []
    return [{ id, title: title.slice(0, 512), url: `https://www.ptt.cc/bbs/${id}/index.html` }]
  })
}

function pttPosts(html: string, board: string): FeedRow[] {
  if (!html.includes('r-ent') && !html.includes('/bbs/')) throw new Error('Invalid PTT search')
  return [...html.matchAll(new RegExp(String.raw`href="/bbs/${board}/M\.(\d+)\.A\.([A-Z0-9]+)\.html">([^<]*)</a>`, 'g'))].flatMap((match): FeedRow[] => {
    const title = decodeHtml(match[3] ?? '')
    const stamp = match[1] ?? ''
    const suffix = match[2] ?? ''
    if (!title || !/^[1-9][0-9]{8,12}$/.test(stamp) || !/^[A-Z0-9]{3}$/.test(suffix)) return []
    return [{ id: `M.${stamp}.A.${suffix}`, title: title.slice(0, 512), url: `https://www.ptt.cc/bbs/${board}/M.${stamp}.A.${suffix}.html` }]
  })
}

const enshanChrome = new Set(['举报不良信息', '我的帖子', '新窗口打开'])

function enshanThreads(html: string): FeedRow[] {
  if (html.includes('<title>提示信息') || !html.includes('thread-')) throw new Error('Invalid Enshan threads')
  const seen = new Set<string>()
  return [...html.matchAll(
    /href="(?:https:\/\/www\.right\.com\.cn\/forum\/)?thread-(\d+)-1-1\.html"[^>]*>([^<]*)</g,
  )].flatMap((match): FeedRow[] => {
    const id = match[1] ?? ''
    const title = decodeHtml(match[2] ?? '')
    if (!/^[1-9][0-9]{3,12}$/.test(id) || title.length < 2 || enshanChrome.has(title) || seen.has(id)) return []
    seen.add(id)
    return [{ id, title: title.slice(0, 512), url: `https://www.right.com.cn/forum/thread-${id}-1-1.html` }]
  })
}

function sohuVideos(html: string): FeedRow[] {
  if (!html.includes('tv.sohu.com/v/')) throw new Error('Invalid Sohu videos')
  const seen = new Set<string>()
  return [...html.matchAll(/href="\/\/tv\.sohu\.com\/v\/([A-Za-z0-9+/=]{8,120})\.html"[^>]*>([^<]*)</g)].flatMap((match): FeedRow[] => {
    const id = match[1] ?? ''
    const title = decodeHtml(match[2] ?? '')
    if (!id || title.length < 2 || seen.has(id)) return []
    seen.add(id)
    return [{ id, title: title.slice(0, 512), url: `https://tv.sohu.com/v/${id}.html` }]
  })
}

function itpubItems(xml: string): FeedRow[] {
  if (!xml.includes('<rss') || !xml.includes('<item>')) throw new Error('Invalid ITPUB feed')
  return xml.split('<item>').slice(1).flatMap((chunk): FeedRow[] => {
    const title = decodeHtml(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/.exec(chunk)?.[1] ?? '')
    const link = /<link>([^<]+)<\/link>/.exec(chunk)?.[1]?.trim() ?? ''
    const id = /thread-(\d+)-/.exec(link)?.[1] ?? ''
    const author = /<author>([^<]*)<\/author>/.exec(chunk)?.[1]?.trim()
    const publishedAt = /<pubDate>([^<]+)<\/pubDate>/.exec(chunk)?.[1]?.trim()
    if (!title || !/^[1-9][0-9]{3,12}$/.test(id) || !/^https?:\/\/www\.itpub\.net\/thread-\d+-1-1\.html$/.test(link)) return []
    return [{
      id,
      title: title.slice(0, 512),
      url: link.replace(/^http:\/\//, 'https://'),
      ...(publishedAt && { publishedAt }),
      ...(author && { summary: author }),
    }]
  })
}

async function readAmebaEntries({ fetch }: { fetch: typeof globalThis.fetch }): Promise<FeedRow[]> {
  return amebaEntries(utf8(await bodyBytes(fetch, 'https://ameblo.jp/')))
}

async function readAmebaRanking({ fetch }: { fetch: typeof globalThis.fetch }): Promise<FeedRow[]> {
  return amebaRanking(utf8(await bodyBytes(fetch, 'https://ameblo.jp/blog_portal/all/ranking/')))
}

async function readGoodreads(fetch: typeof globalThis.fetch, url: string): Promise<FeedRow[]> {
  return goodreadsBooks(utf8(await bodyBytes(fetch, url)))
}

async function readPttBoards({ fetch }: { fetch: typeof globalThis.fetch }): Promise<FeedRow[]> {
  return pttBoards(utf8(await bodyBytes(fetch, 'https://www.ptt.cc/bbs/hotboards.html')))
}

async function readPttPosts(
  { fetch, args }: { fetch: typeof globalThis.fetch; args: Readonly<Record<string, unknown>> },
): Promise<FeedRow[]> {
  const target = typeof args.target === 'string' ? args.target : ''
  const match = /^([A-Za-z0-9_]{2,32})\/([A-Za-z0-9_\u4e00-\u9fff]{1,24})$/.exec(target)
  if (!match) throw new Error('Invalid PTT author')
  const board = match[1] ?? ''
  const author = match[2] ?? ''
  const url = `https://www.ptt.cc/bbs/${board}/search?q=${encodeURIComponent(`author:${author}`)}`
  return pttPosts(utf8(await bodyBytes(fetch, url, { cookie: 'over18=1' })), board)
}

async function readEnshan(fetch: typeof globalThis.fetch, url: string): Promise<FeedRow[]> {
  return enshanThreads(utf8(await bodyBytes(fetch, url, { referer: 'https://www.right.com.cn/forum/' })))
}

async function readSohu({ fetch }: { fetch: typeof globalThis.fetch }): Promise<FeedRow[]> {
  return sohuVideos(decodeListed(await bodyBytes(fetch, 'https://tv.sohu.com/')))
}

async function readItpub(fetch: typeof globalThis.fetch, url: string): Promise<FeedRow[]> {
  return itpubItems(decodeListed(await bodyBytes(fetch, url)))
}

/** Desktop readers for flows that need a browser session or a document the host fetcher cannot decode. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Ameba Blog', 'https://ameblo.jp', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://ameblo.jp'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' }, read: readAmebaEntries,
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://ameblo.jp'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' }, read: readAmebaRanking,
    },
  }),
  defineFeedSource('Goodreads', 'https://www.goodreads.com', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.goodreads.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' },
      read: ({ fetch }) => readGoodreads(fetch, 'https://www.goodreads.com/genres/new_releases/fiction'),
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.goodreads.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' },
      read: ({ fetch }) => readGoodreads(fetch, 'https://www.goodreads.com/list/show/1.Best_Books_Ever'),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.goodreads.com'], maxRequests: 1,
      parameters: [{ name: 'id', required: true }],
      input: { kind: 'account', argument: 'id', pattern: '[1-9][0-9]{0,9}' },
      fields: { id: 'id', title: 'title', url: 'url' },
      read: async ({ fetch, args }) => {
        const id = typeof args.id === 'string' ? args.id : ''
        if (!/^[1-9][0-9]{0,9}$/.test(id)) throw new Error('Invalid Goodreads author')
        return readGoodreads(fetch, `https://www.goodreads.com/author/list/${id}`)
      },
    },
  }),
  defineFeedSource('PTT', 'https://www.ptt.cc', {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.ptt.cc'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' }, read: readPttBoards,
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.ptt.cc'], maxRequests: 1,
      parameters: [{ name: 'target', required: true }],
      input: { kind: 'account', argument: 'target', pattern: '[A-Za-z0-9_]{2,32}/[A-Za-z0-9_\\u4e00-\\u9fff]{1,24}' },
      fields: { id: 'id', title: 'title', url: 'url' }, read: readPttPosts,
    },
  }),
  defineFeedSource('恩山无线论坛', 'https://www.right.com.cn', {
    F3: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.right.com.cn'], maxRequests: 1,
      parameters: [{ name: 'fid', required: true }],
      input: { kind: 'community', argument: 'fid', pattern: '[1-9][0-9]{0,4}' },
      fields: { id: 'id', title: 'title', url: 'url' },
      read: async ({ fetch, args }) => {
        const fid = typeof args.fid === 'string' ? args.fid : ''
        if (!/^[1-9][0-9]{0,4}$/.test(fid)) throw new Error('Invalid Enshan board')
        return readEnshan(fetch, `https://www.right.com.cn/forum/forum.php?mod=forumdisplay&fid=${fid}`)
      },
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.right.com.cn'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' },
      read: ({ fetch }) => readEnshan(fetch, 'https://www.right.com.cn/forum/forum.php?mod=guide&view=hot'),
    },
  }),
  defineFeedSource('搜狐视频', 'https://tv.sohu.com', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://tv.sohu.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' }, read: readSohu,
    },
  }),
  defineFeedSource('ITPUB', 'https://www.itpub.net', {
    F3: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.itpub.net'], maxRequests: 1,
      parameters: [{ name: 'fid', required: true }],
      input: { kind: 'community', argument: 'fid', pattern: '[1-9][0-9]{0,5}' },
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: async ({ fetch, args }) => {
        const fid = typeof args.fid === 'string' ? args.fid : ''
        if (!/^[1-9][0-9]{0,5}$/.test(fid)) throw new Error('Invalid ITPUB board')
        return readItpub(fetch, `https://www.itpub.net/forum.php?mod=rss&fid=${fid}`)
      },
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.itpub.net'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: ({ fetch }) => readItpub(fetch, 'https://www.itpub.net/forum.php?mod=rss'),
    },
  }),
]
