/** Public feeds for wave 2 group b08. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const FEED_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const BITCHUTE_VIDEOS = 'https://api.bitchute.com/api/beta/videos'
const BITCHUTE_SUGGESTED = 'https://api.bitchute.com/api/beta9/videos'
const BITCHUTE_VIDEO_ID = /^[A-Za-z0-9]{8,32}$/
const GOG_CATALOG = 'https://catalog.gog.com/v1/catalog?limit=20&productType=in:game,pack&page=1&countryCode=US&locale=en-US&currencyCode=USD'
const FOURCHAN = 'https://a.4cdn.org'
const FIVECH = 'https://asahi.5ch.io'
const RUMBLE = 'https://rumble.com'
const RUMBLE_TRENDING = `${RUMBLE}/videos?sort=views&date=today`
const FIVE_BOARDS = ['fakenewsplus', 'idolplus', 'nagaraplus', 'newsplus'] as const

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_mark, digits: string) => {
      const code = Number(digits)
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_mark, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function plainText(value: string): string {
  return decodeEntities(value.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

function isoFromUnix(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  const date = new Date(value * 1000)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function parseBitchute(body: string): readonly ParsedFeedItem[] {
  const videos = record(JSON.parse(body))?.videos
  if (!Array.isArray(videos)) throw new Error('Invalid Bitchute videos')
  return videos.flatMap((value): ParsedFeedItem[] => {
    const video = record(value)
    const id = video?.video_id
    const title = video?.video_name
    const path = video?.video_url
    if (typeof id !== 'string' || !BITCHUTE_VIDEO_ID.test(id) || typeof title !== 'string' || !title.trim()) return []
    if (path !== `/video/${id}/`) return []
    const publishedAt = typeof video?.date_published === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(video.date_published)
      ? video.date_published : undefined
    return [{ id, title: title.trim(), url: `https://www.bitchute.com/video/${id}/`, ...(publishedAt && { publishedAt }) }]
  })
}

/** Search the public video results used by BitChute's search page. */
export const bitchuteNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'Bitchute', flow: 'F1', accept: 'application/json',
  resolve: () => new URL('https://api.bitchute.com/api/beta/search2/videos'),
  postJson: query => JSON.stringify({ query, offset: 0, limit: 20 }),
  parse: parseBitchute,
}

/** Read the public description for a retained, published BitChute video. */
export const bitchuteNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'Bitchute', accept: 'application/json',
  resolve(item) {
    return BITCHUTE_VIDEO_ID.test(item.id) && item.url === `https://www.bitchute.com/video/${item.id}/`
      ? new URL('https://api.bitchute.com/api/beta9/video') : undefined
  },
  postJson: item => JSON.stringify({ video_id: item.id }),
  parse(body, item) {
    const video = record(JSON.parse(body))
    return video?.video_id === item.id && video.state_id === 'published'
      && typeof video.description === 'string' && video.description.trim()
      ? { text: video.description, format: 'text' } : undefined
  },
}

function parseBilibiliRecommend(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const items = record(payload?.data)?.item
  if (!payload || payload.code !== 0 || !Array.isArray(items)) throw new Error('Invalid Bilibili recommendations')
  return items.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = item?.bvid
    if (typeof id !== 'string' || !/^BV[A-Za-z0-9]{10}$/.test(id) || typeof item?.title !== 'string' || !item.title.trim()) return []
    const publishedAt = isoFromUnix(item.pubdate)
    return [{ id, title: item.title.trim(), url: `https://www.bilibili.com/video/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseBilibiliRegion(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!payload || payload.code !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid Bilibili region ranking')
  return payload.data.flatMap((value): ParsedFeedItem[] => {
    const item = record(value)
    const id = item?.bvid
    if (typeof id !== 'string' || !/^BV[A-Za-z0-9]{10}$/.test(id) || typeof item?.title !== 'string' || !item.title.trim()) return []
    const publishedAt = typeof item.create === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(item.create) ? item.create : undefined
    return [{ id, title: item.title.trim(), url: `https://www.bilibili.com/video/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseGog(body: string): readonly ParsedFeedItem[] {
  const products = record(JSON.parse(body))?.products
  if (!Array.isArray(products)) throw new Error('Invalid GOG catalog')
  return products.flatMap((value): ParsedFeedItem[] => {
    const product = record(value)
    const id = typeof product?.id === 'string' && /^[0-9]{1,12}$/.test(product.id) ? product.id
      : typeof product?.id === 'number' && Number.isSafeInteger(product.id) && product.id > 0 ? String(product.id) : ''
    const link = product?.storeLink
    if (!id || typeof product?.title !== 'string' || !product.title.trim() || typeof link !== 'string' || !link.startsWith('https://www.gog.com/')) return []
    const release = typeof product.storeReleaseDate === 'string' ? /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(product.storeReleaseDate) : undefined
    const publishedAt = release ? `${release[1]}-${release[2]}-${release[3]}` : undefined
    return [{ id, title: product.title.trim(), url: link, ...(publishedAt && { publishedAt }) }]
  })
}

/** Search the public GOG storefront by its catalog query. */
export const gogNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'GOG', flow: 'F4', accept: 'application/json',
  resolve(query) {
    const url = new URL(GOG_CATALOG)
    url.searchParams.set('query', query)
    return url
  },
  parse: parseGog,
}

function gogProductSlug(value: unknown): string | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : undefined
  if (url?.origin !== 'https://www.gog.com' || url.username || url.password || url.search || url.hash) return undefined
  return /^\/(?:[a-z]{2}\/)?game\/([a-z0-9_]{1,100})$/.exec(url.pathname)?.[1]
}

/** Read the matching public GOG product synopsis. */
export const gogNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'GOG', coverage: 'summary', accept: 'application/json',
  resolve(item) {
    if (/^[1-9][0-9]{0,11}$/.test(item.id) && gogProductSlug(item.url)) {
      return new URL(`https://api.gog.com/products/${item.id}?expand=description`)
    }
  },
  parse(body, item) {
    const product = record(JSON.parse(body))
    const slug = gogProductSlug(item.url)
    const description = record(product?.description)?.full
    if (!slug || product?.id !== Number(item.id) || product.slug !== slug
      || gogProductSlug(record(product.links)?.product_card) !== slug || typeof description !== 'string') return undefined
    const text = plainText(description)
    return text ? { text, format: 'text' } : undefined
  },
}

function rumbleRows(value: unknown): readonly ParsedFeedItem[] {
  const items = record(value)?.items
  if (!Array.isArray(items)) throw new Error('Invalid Rumble video grid')
  return items.flatMap((entry): ParsedFeedItem[] => {
    const item = record(entry)
    const id = typeof item?.id === 'number' && Number.isSafeInteger(item.id) && item.id > 0 ? String(item.id) : ''
    const url = item?.url
    if (!id || typeof item?.title !== 'string' || !item.title.trim() || typeof url !== 'string' || !url.startsWith('https://rumble.com/')) return []
    const publishedAt = typeof item.upload_date === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(item.upload_date) ? item.upload_date : undefined
    return [{ id, title: item.title.trim(), url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseRumblePage(body: string): readonly ParsedFeedItem[] {
  const match = /<rum-videos-grid\b[^>]*>\s*<script type="application\/json">\s*([\s\S]*?)\s*<\/script>/.exec(body)
  if (!match?.[1]) throw new Error('Invalid Rumble video grid')
  try {
    return rumbleRows(JSON.parse(match[1]))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error('Invalid Rumble video grid')
  }
}

function* rumbleElements(root: DefaultTreeAdapterTypes.Node): Iterable<DefaultTreeAdapterTypes.Element> {
  if (defaultTreeAdapter.isElementNode(root)) yield root
  if ('childNodes' in root) {
    for (const child of root.childNodes) yield* rumbleElements(child)
  }
}

function rumbleAttribute(element: DefaultTreeAdapterTypes.Element | undefined, name: string): string | undefined {
  return element?.attrs.find(attribute => attribute.name === name)?.value
}

function rumbleClass(element: DefaultTreeAdapterTypes.Element, name: string): boolean {
  return rumbleAttribute(element, 'class')?.split(/\s+/).includes(name) === true
}

function rumbleText(node: DefaultTreeAdapterTypes.Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(rumbleText).join('') : ''
}

function parseRumbleTrending(body: string): readonly ParsedFeedItem[] {
  const document = [...rumbleElements(parse(body))]
  const canonical = document.find(node => node.tagName === 'link' && rumbleAttribute(node, 'rel') === 'canonical')
  const href = rumbleAttribute(canonical, 'href')
  const page = href && URL.parse(href)
  const main = document.find(node => node.tagName === 'main')
  if (!page || page.origin !== RUMBLE || page.pathname !== '/videos' || page.searchParams.get('sort') !== 'views'
    || page.searchParams.get('date') !== 'today' || page.searchParams.size !== 2 || !main
    || ![...rumbleElements(main)].some(node => node.tagName === 'h1' && rumbleText(node).trim() === 'Trending')) {
    throw new Error('Invalid Rumble Trending page')
  }
  const rows = new Map<string, ParsedFeedItem>()
  for (const list of rumbleElements(main)) {
    if (list.tagName !== 'ol') continue
    for (const entry of list.childNodes) {
      if (!defaultTreeAdapter.isElementNode(entry) || entry.tagName !== 'li' || !rumbleClass(entry, 'video-listing-entry')) continue
      const article = entry.childNodes.find(node => defaultTreeAdapter.isElementNode(node) && node.tagName === 'article' && rumbleClass(node, 'video-item'))
      if (!article) continue
      const card = [...rumbleElements(article)]
      const link = card.find(node => node.tagName === 'a' && rumbleClass(node, 'video-item--a'))
      const path = rumbleAttribute(link, 'href')
      const url = path && URL.parse(path, RUMBLE)
      const votes = card.find(node => rumbleClass(node, 'rumbles-vote') && rumbleAttribute(node, 'data-type') === '1')
      const id = rumbleAttribute(votes, 'data-id')
      const heading = card.find(node => node.tagName === 'h3' && rumbleClass(node, 'video-item--title'))
      const title = heading && rumbleText(heading).trim()
      if (!id || !/^[1-9][0-9]{0,14}$/.test(id) || rows.has(id) || !title || !url || url.origin !== RUMBLE
        || url.username || url.password || !/^\/v[a-z0-9]{4,20}(?:-[a-z0-9_-]+)?\.html$/i.test(url.pathname)) continue
      const time = card.find(node => node.tagName === 'time' && rumbleClass(node, 'video-item--time'))
      const date = rumbleAttribute(time, 'datetime')
      const publishedAt = date && /^\d{4}-\d{2}-\d{2}T/.test(date) && Number.isFinite(Date.parse(date)) ? date : undefined
      rows.set(id, { id, title, url: RUMBLE + url.pathname, ...(publishedAt && { publishedAt }) })
    }
  }
  if (!rows.size) throw new Error('Missing Rumble Trending videos')
  return [...rows.values()]
}

function chanTitle(post: Record<string, unknown>): string {
  if (typeof post.sub === 'string' && post.sub.trim()) return post.sub.trim()
  if (typeof post.semantic_url === 'string' && post.semantic_url.trim()) return post.semantic_url.replace(/-/g, ' ').trim()
  return typeof post.com === 'string' ? plainText(post.com) : ''
}

function chanItem(post: Record<string, unknown>, board: string, thread: string): ParsedFeedItem[] {
  const no = post.no
  if (typeof no !== 'number' || !Number.isSafeInteger(no) || no <= 0) return []
  const title = chanTitle(post)
  if (!title) return []
  const publishedAt = isoFromUnix(post.time)
  return [{
    id: String(no), title, url: `https://boards.4chan.org/${board}/thread/${thread}#p${no}`, ...(publishedAt && { publishedAt }),
  }]
}

function parse4chanPage(body: string, board: string): readonly ParsedFeedItem[] {
  const threads = record(JSON.parse(body))?.threads
  if (!Array.isArray(threads)) throw new Error('Invalid 4chan board')
  return threads.flatMap((value): ParsedFeedItem[] => {
    const posts = record(value)?.posts
    const op = record(Array.isArray(posts) ? posts[0] : undefined)
    if (!op || typeof op.no !== 'number') return []
    return chanItem(op, board, String(op.no))
  })
}

function parse4chanCatalog(body: string, board: string): readonly ParsedFeedItem[] {
  const pages: unknown = JSON.parse(body)
  if (!Array.isArray(pages)) throw new Error('Invalid 4chan catalog')
  const ranked = pages.flatMap((page) => {
    const threads = record(page)?.threads
    if (!Array.isArray(threads)) return []
    return threads.flatMap((value) => {
      const thread = record(value)
      const replies = thread?.replies
      if (!thread || typeof replies !== 'number' || !Number.isSafeInteger(replies) || replies < 0 || typeof thread.no !== 'number') return []
      const item = chanItem(thread, board, String(thread.no))
      return item[0] ? [{ item: item[0], replies }] : []
    })
  })
  ranked.sort((left, right) => right.replies - left.replies || left.item.id.localeCompare(right.item.id))
  return ranked.slice(0, 20).map(row => row.item)
}

function parse4chanThread(body: string, board: string, thread: string): readonly ParsedFeedItem[] {
  const posts = record(JSON.parse(body))?.posts
  if (!Array.isArray(posts)) throw new Error('Invalid 4chan thread')
  return posts.flatMap((value): ParsedFeedItem[] => {
    const post = record(value)
    return post ? chanItem(post, board, thread) : []
  })
}

function fivechBoard(value: string): value is typeof FIVE_BOARDS[number] {
  return FIVE_BOARDS.some(board => board === value)
}

function fivechCharset(header: string | null): 'utf-8' | 'shift_jis' {
  const label = /charset\s*=\s*"?([^";]+)/i.exec(header ?? '')?.[1]?.trim().toLowerCase()
  if (!label) return 'shift_jis'
  if (label === 'utf-8' || label === 'utf8') return 'utf-8'
  if (label === 'shift_jis' || label === 'shift-jis' || label === 'windows-31j' || label === 'x-sjis') return 'shift_jis'
  throw new Error('Invalid 5ch encoding')
}

async function fivechText(response: Response): Promise<string> {
  if (!response.ok) throw new Error(`5ch returned HTTP ${response.status}`)
  return new TextDecoder(fivechCharset(response.headers.get('content-type'))).decode(await response.arrayBuffer())
}

function fivechThreadUrl(board: string, id: string): string {
  return `https://asahi.5ch.io/test/read.cgi/${board}/${id}/`
}

function parse5chSubback(body: string, board: string): readonly ParsedFeedItem[] {
  if (!body.includes('<html') || !body.includes('id="trad"')) throw new Error('Invalid 5ch board')
  const items: ParsedFeedItem[] = []
  for (const match of body.matchAll(/<a href="([1-9][0-9]{8,15})\/l50">([^<]*)<\/a>/g)) {
    const id = match[1]
    const title = plainText(match[2] ?? '').replace(/^\d+:\s*/, '').replace(/\s+\(\d+\)\s*$/, '').trim()
    if (!id || !title) continue
    items.push({ id, title, url: fivechThreadUrl(board, id) })
  }
  return items
}

function parse5chSubject(body: string, board: string): readonly ParsedFeedItem[] {
  if (!body.includes('.dat<>')) throw new Error('Invalid 5ch subject')
  const ranked = body.split(/\r?\n/).flatMap((line) => {
    const match = /^([1-9][0-9]{8,15})\.dat<>(.*) \((\d+)\)\s*$/.exec(line)
    const count = match ? Number(match[3]) : Number.NaN
    const title = match ? plainText(match[2] ?? '').trim() : ''
    if (!match?.[1] || !title || !Number.isSafeInteger(count)) return []
    return [{ item: { id: match[1], title, url: fivechThreadUrl(board, match[1]) }, count }]
  })
  ranked.sort((left, right) => right.count - left.count || left.item.id.localeCompare(right.item.id))
  return ranked.slice(0, 30).map(row => row.item)
}

function parse5chDat(body: string, board: string, thread: string): readonly ParsedFeedItem[] {
  if (!body.includes('<>')) throw new Error('Invalid 5ch thread')
  const posts = body.split(/\r?\n/).flatMap((line, index): ParsedFeedItem[] => {
    const parts = line.split('<>')
    if (parts.length < 5) return []
    const title = plainText(parts[4] ?? '').trim() || plainText(parts[3] ?? '').trim()
    if (!title) return []
    const publishedAt = /^(\d{4}\/\d{2}\/\d{2})/.exec(parts[2] ?? '')?.[1]
    const number = index + 1
    return [{ id: `${thread}:${number}`, title, url: `${fivechThreadUrl(board, thread)}${number}`, ...(publishedAt && { publishedAt }) }]
  })
  return posts.slice(-40)
}

function gogUrl(order: string): string {
  return `${GOG_CATALOG}&order=${order}`
}

const bitchuteBody = (selection: 'suggested' | 'popular') => JSON.stringify({ selection, offset: 0, limit: 20, advertisable: true })

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Bitchute', flow: 'F1', url: BITCHUTE_SUGGESTED, userAgent: 'CantiluneFeed/1.0', postJson: bitchuteBody('suggested'), parse: parseBitchute },
  { sourceName: 'Bitchute', flow: 'F4', url: BITCHUTE_VIDEOS, userAgent: 'CantiluneFeed/1.0', postJson: bitchuteBody('popular'), parse: parseBitchute },
  { sourceName: 'Rumble', flow: 'F1', url: 'https://rumble.com/rss.php', userAgent: FEED_AGENT },
  { sourceName: 'Rumble', flow: 'F4', url: RUMBLE_TRENDING, userAgent: FEED_AGENT, parse: parseRumbleTrending },
  { sourceName: 'GOG', flow: 'F1', url: gogUrl('desc:trending'), parse: parseGog },
  { sourceName: 'GOG', flow: 'F4', url: gogUrl('desc:bestselling'), parse: parseGog },
  { sourceName: 'GOG', flow: 'F5', url: gogUrl('desc:storeReleaseDate'), parse: parseGog },
  { sourceName: 'Bilibili', flow: 'F1', url: 'https://api.bilibili.com/x/web-interface/index/top/feed/rcmd?ps=20', parse: parseBilibiliRecommend },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Bitchute', {
    input: 'channel', flows: ['F5'], format: 'xml', fixedOrigin: 'https://api.bitchute.com',
    resolve(input, flow) {
      if (flow !== 'F5' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/.test(input)) return undefined
      return new URL(`https://api.bitchute.com/feeds/rss/channel/${input}/`)
    },
  }],
  ['Rumble', {
    input: 'channel', flows: ['F5'], format: 'json', fixedOrigin: 'https://rumble.com', parse: parseRumblePage,
    resolve(input, flow) {
      const match = flow === 'F5' ? /^(c|user)\/([A-Za-z0-9][A-Za-z0-9._-]{0,62})$/.exec(input) : undefined
      const slug = match?.[2]
      if (!match?.[1] || !slug || slug === '.' || slug === '..' || slug.includes('..')) return undefined
      return new URL(`https://rumble.com/${match[1]}/${slug}`)
    },
  }],
  ['Bilibili', {
    input: 'community', flows: ['F3'], format: 'json', fixedOrigin: 'https://api.bilibili.com', parse: parseBilibiliRegion,
    resolve(input, flow) {
      if (flow !== 'F3' || !/^[1-9][0-9]{0,3}$/.test(input)) return undefined
      const url = new URL('https://api.bilibili.com/x/web-interface/ranking/region')
      url.searchParams.set('rid', input)
      url.searchParams.set('day', '3')
      return url
    },
  }],
  ['4chan', {
    input: 'community', flows: ['F3', 'F4', 'F5'], format: 'json', fixedOrigin: FOURCHAN, maxRequests: 1,
    resolve(input, flow) {
      if ((flow === 'F3' || flow === 'F4') && /^[a-z0-9]{1,8}$/.test(input)) {
        return new URL(`${FOURCHAN}/${input}/${flow === 'F3' ? '1.json' : 'catalog.json'}`)
      }
      const thread = flow === 'F5' ? /^([a-z0-9]{1,8})\/([1-9][0-9]{0,15})$/.exec(input) : undefined
      return thread?.[1] && thread[2] ? new URL(`${FOURCHAN}/${thread[1]}/thread/${thread[2]}.json`) : undefined
    },
    async readFixed(url, fetcher) {
      const page = /^\/([a-z0-9]{1,8})\/1\.json$/.exec(url.pathname)
      const catalog = /^\/([a-z0-9]{1,8})\/catalog\.json$/.exec(url.pathname)
      const thread = /^\/([a-z0-9]{1,8})\/thread\/([1-9][0-9]{0,15})\.json$/.exec(url.pathname)
      const board = page?.[1] ?? catalog?.[1] ?? thread?.[1]
      if (!board) throw new Error('Invalid 4chan resource')
      const response = await fetcher(url)
      if (!response.ok) throw new Error(`4chan returned HTTP ${response.status}`)
      const body = await response.text()
      if (page) return parse4chanPage(body, board)
      if (catalog) return parse4chanCatalog(body, board)
      if (!thread?.[2]) throw new Error('Invalid 4chan resource')
      return parse4chanThread(body, board, thread[2])
    },
  }],
  ['5ch', {
    input: 'community', flows: ['F3', 'F4', 'F5'], format: 'json', fixedOrigin: FIVECH, maxRequests: 1,
    resolve(input, flow) {
      if ((flow === 'F3' || flow === 'F4') && fivechBoard(input)) {
        return new URL(`${FIVECH}/${input}/${flow === 'F3' ? 'subback.html' : 'subject.txt'}`)
      }
      const thread = flow === 'F5' ? /^(fakenewsplus|idolplus|nagaraplus|newsplus)\/([1-9][0-9]{8,15})$/.exec(input) : undefined
      return thread?.[1] && thread[2] ? new URL(`${FIVECH}/${thread[1]}/dat/${thread[2]}.dat`) : undefined
    },
    async readFixed(url, fetcher) {
      const boardPage = /^\/(fakenewsplus|idolplus|nagaraplus|newsplus)\/subback\.html$/.exec(url.pathname)
      const subject = /^\/(fakenewsplus|idolplus|nagaraplus|newsplus)\/subject\.txt$/.exec(url.pathname)
      const dat = /^\/(fakenewsplus|idolplus|nagaraplus|newsplus)\/dat\/([1-9][0-9]{8,15})\.dat$/.exec(url.pathname)
      const board = boardPage?.[1] ?? subject?.[1] ?? dat?.[1]
      if (!board) throw new Error('Invalid 5ch resource')
      const body = await fivechText(await fetcher(url, { headers: { 'user-agent': FEED_AGENT, accept: 'text/plain, text/html' } }))
      if (boardPage) return parse5chSubback(body, board)
      if (subject) return parse5chSubject(body, board)
      if (!dat?.[2]) throw new Error('Invalid 5ch resource')
      return parse5chDat(body, board, dat[2])
    },
  }],
])
