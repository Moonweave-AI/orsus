/** Public creations from a Bahamut creator selected for updates in Cantilune. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const API = 'https://api.gamer.com.tw'
const HOME = 'https://home.gamer.com.tw'
const CREATOR = /^[a-z0-9]{2,20}$/i
const ARTICLE = /^[1-9]\d{0,14}$/
const PAGE_SIZE = 30

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function creations(body: string, owner: string): readonly ParsedFeedItem[] {
  const response = record(JSON.parse(body))
  const list = record(response?.data)?.list
  if (response?.error || !Array.isArray(list) || list.length > PAGE_SIZE) throw new Error('Invalid Bahamut creation list')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of list) {
    const row = record(value)
    if (row?.userid !== owner || typeof row.csn !== 'string' || !ARTICLE.test(row.csn)
      || typeof row.title !== 'string' || !row.title.trim() || row.top !== '0' && row.top !== '1') {
      throw new Error('Invalid Bahamut creation or author')
    }
    if (row.top === '1') continue
    const summary = typeof row.content === 'string' ? row.content.trim() : ''
    const publishedAt = typeof row.ctime === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.ctime) ? row.ctime : undefined
    items.set(row.csn, { id: row.csn, title: row.title.trim(), url: `${HOME}/artwork.php?sn=${row.csn}`,
      ...(summary && { summary }), ...(publishedAt && { publishedAt }) })
  }
  return [...items.values()]
}

/** Read recent public creations for the selected Bahamut creator, excluding pinned older works. */
export const bahamutCreationSubscription: FeedInputAdapter = {
  input: 'account', flows: ['F2'], format: 'json', fixedOrigin: API,
  resolve(input, flow) {
    if (flow !== 'F2' || !CREATOR.test(input)) return undefined
    const url = new URL('/home/v2/creation_list.php', API)
    url.search = new URLSearchParams({ owner: input.toLowerCase(), page: '1', row: String(PAGE_SIZE) }).toString()
    return url
  },
  async readFixed(url, fetcher) {
    const owner = url.searchParams.get('owner')
    if (!owner || !CREATOR.test(owner)) throw new Error('Invalid Bahamut creator')
    const response = await fetcher(url, { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Bahamut returned HTTP ${response.status}`)
    return creations(await response.text(), owner)
  },
}
