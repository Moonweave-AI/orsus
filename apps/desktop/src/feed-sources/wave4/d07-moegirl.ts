/** Public category members, main-namespace revisions, and popular articles from Moegirlpedia. */
import { defineFeedSource, type LocalFeedReader } from '../../feed-descriptor.ts'
import { record, text } from './d01-transport.ts'

const ORIGIN = 'https://zh.moegirl.org.cn'
const CHART_API = 'https://grpc.moegirl.org.cn'
const CHART_PATH = '/moegirl.moepad.MoepadHomelandService/GetHomePopularTitle'
const CATEGORY_NAME = '[^\\u0000-\\u001f\\u007f#?/:]{1,120}'
const CATEGORY = new RegExp(`^(?:分类|分類|Category):(${CATEGORY_NAME})$`)
const RECENT = '最近更改'

function articleLink(href: string): URL | undefined {
  const url = URL.parse(href)
  if (!url || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash) return undefined
  if (!/^\/(?![^/]*\.(?:php|js)(?:\/|$))[^/:]{1,1024}(?:\/[^/:]+)*$/.test(url.pathname)) return undefined
  if (/%3a/i.test(url.pathname.slice(1).split('/')[0] ?? '')) return undefined
  return url
}

function revisionTime(value: unknown): string | undefined {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(text(value))
  if (!match) return undefined
  const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`
  const parsed = new Date(iso)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === iso ? iso : undefined
}

const readCategory: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Moegirlpedia requires a platform window')
  const input = text(args.input)
  const category = CATEGORY.exec(input)?.[1]?.trim().replace(/\s+/g, '_')
  const recent = input === RECENT
  if (!recent && !category) throw new Error('Invalid Moegirlpedia category')
  const url = new URL(recent ? '/Special:RecentChanges?namespace=0' : `/Category:${encodeURIComponent(category ?? '')}`, ORIGIN)
  const canonical = recent ? new URL('/Special:最近更改?namespace=0', ORIGIN).href : url.href
  await page.goto(url.href)
  await page.wait({ selector: '#mw-content-text' })
  const rows = await page.evaluate(({ expected, origin, recent }) => {
    if (location.origin !== origin || document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href !== expected) return null
    const region = document.querySelector(recent ? '#mw-content-text .mw-changeslist' : '#mw-content-text #mw-pages')
    if (!region || !recent && !document.body.classList.contains('ns-14')) return null
    if (recent) return [...region.querySelectorAll('.mw-changeslist-ns-0[data-mw-revid][data-mw-ts]')].map((row) => {
      const link = row.querySelector<HTMLAnchorElement>('a.mw-changeslist-title')
        ?? row.closest('table')?.querySelector<HTMLAnchorElement>('a.mw-changeslist-title')
      return { url: link?.href, title: link?.textContent, id: row.getAttribute('data-mw-revid'), timestamp: row.getAttribute('data-mw-ts'),
        summary: row.querySelector('.comment')?.textContent }
    })
    return [...region.querySelectorAll<HTMLAnchorElement>('.mw-category-group li a[href]:not(.new)')]
      .map(link => ({ url: link.href, title: link.textContent }))
  }, { expected: canonical, origin: ORIGIN, recent })
  if (!Array.isArray(rows)) throw new Error('Moegirlpedia did not return the selected collection')
  const items = new Map<string, { id: string; title: string; url: string; summary: string; publishedAt?: string }>()
  for (const value of rows) {
    const row = record(value)
    const href = articleLink(text(row.url))
    const title = text(row.title)
    if (!href || !title) continue
    const id = recent ? text(row.id) : href.href
    const publishedAt = recent ? revisionTime(row.timestamp) : undefined
    if (recent && (!/^[1-9]\d{0,15}$/.test(id) || !publishedAt)) throw new Error('Moegirlpedia returned an invalid revision')
    if (!items.has(id)) items.set(id, { id, title, url: href.href, summary: recent ? `词条编辑 ${text(row.summary)}`.trim() : `分类:${category}`,
      ...(publishedAt && { publishedAt }) })
  }
  if (rows.length && !items.size) throw new Error('Moegirlpedia returned no recognizable articles')
  return [...items.values()]
}

function rankedTitles(response: Uint8Array): string[] {
  // One uncompressed gRPC-Web message with a single protobuf string field, followed by status trailers.
  const bytes = Buffer.from(response)
  if (bytes.length < 12 || bytes[0] !== 0 || bytes[5] !== 10) throw new Error('Moegirlpedia returned an invalid chart')
  const messageEnd = 5 + bytes.readUInt32BE(1)
  if (messageEnd + 5 > bytes.length || bytes[messageEnd] !== 0x80
    || messageEnd + 5 + bytes.readUInt32BE(messageEnd + 1) !== bytes.length) {
    throw new Error('Moegirlpedia returned an incomplete chart')
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const status = decoder.decode(bytes.subarray(messageEnd + 5))
  if (!/^grpc-status:\s*0\r?$/m.test(status)) throw new Error('Moegirlpedia rejected the chart read')
  const first = bytes[6] ?? 0
  const second = bytes[7] ?? 0
  const start = first < 128 ? 7 : 8
  const length = first < 128 ? first : (first & 127) + second * 128
  if ((start === 8 && second >= 128) || start + length !== messageEnd) throw new Error('Moegirlpedia returned an invalid chart title list')
  const titles = decoder.decode(bytes.subarray(start, messageEnd)).split('\n').map(text)
  if (titles.length > 10 || titles.some(title => !title)) throw new Error('Moegirlpedia returned invalid chart titles')
  return titles
}

const readChart: LocalFeedReader = async ({ fetch }) => {
  const response = await fetch(`${CHART_API}${CHART_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' },
    body: Uint8Array.of(0, 0, 0, 0, 0),
  })
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/grpc-web+proto') {
    throw new Error(`Moegirlpedia chart unavailable (HTTP ${response.status})`)
  }
  return rankedTitles(new Uint8Array(await response.arrayBuffer())).map((title, index) => {
    const path = title.replaceAll(' ', '_').split('/').map(encodeURIComponent)
    const href = path.every(part => part && part !== '.' && part !== '..') && articleLink(`${ORIGIN}/${path.join('/')}`)
    if (!href) throw new Error('Moegirlpedia chart contains an invalid article title')
    return { id: `chart:${href.href}`, title, url: href.href, summary: `热门条目 · 第 ${index + 1} 名` }
  })
}

/** Main-namespace edits, category members, and the provider app's default popularity chart. */
export const moegirlCategoryFeed = defineFeedSource('萌娘百科', ORIGIN, {
  F3: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readCategory,
    fields: { publishedAt: 'publishedAt', summary: 'summary' },
    parameters: [{ name: 'input', required: true }],
    input: { kind: 'community', argument: 'input', pattern: `${RECENT}|(?:分类|分類|Category):${CATEGORY_NAME}` },
  },
  F4: {
    driver: 'local', browser: false, authentication: 'anonymous', args: {}, read: readChart,
    networkOrigins: [CHART_API], maxRequests: 1, fields: { summary: 'summary' },
  },
})
