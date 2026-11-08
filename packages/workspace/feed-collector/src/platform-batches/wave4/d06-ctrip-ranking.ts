/** Public destination attractions in the selected Ctrip city's native ranking order. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { parse } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements } from './d11-html.ts'

const ORIGIN = 'https://m.ctrip.com'
const RANKING_BASE = '/webapp/xranking/cranking/crankingCity/'
const BOARD_ID = /^[1-9]\d{11}$/
const ATTRACTION_PATH = /^\/webapp\/you\/gspoi\/sight\/[1-9]\d{0,11}\/0\.html$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function boardId(url: URL): string | undefined {
  if (url.origin !== ORIGIN || url.username || url.password || url.search || url.hash || !url.pathname.startsWith(RANKING_BASE)) return
  const name = url.pathname.slice(RANKING_BASE.length)
  const id = name.slice(0, -5)
  if (name.endsWith('.html') && BOARD_ID.test(id)) return id
}

function cityRanking(body: string, selected: URL): readonly ParsedFeedItem[] {
  const id = boardId(selected)
  const page = parse(body)
  const canonical = element(page, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  if (!id || !canonical || attribute(canonical, 'href') !== selected.href) throw new Error('Unexpected Ctrip ranking page')
  const lists = [...elements(page)]
    .filter(node => node.tagName === 'script' && attribute(node, 'type') === 'application/ld+json')
    .map(node => record(JSON.parse(node.childNodes.map(child => 'value' in child ? child.value : '').join(''))))
    .filter(node => node?.['@type'] === 'ItemList' && node.url === selected.href)
  const list = lists.length === 1 ? lists[0] : undefined
  const entries = list?.itemListElement
  const name = typeof list?.name === 'string' ? list.name.trim() : ''
  const total = list?.numberOfItems
  if (!name || typeof total !== 'number' || !Number.isSafeInteger(total)
    || !Array.isArray(entries) || !entries.length || entries.length > total) throw new Error('Invalid Ctrip ranking list')

  const seen = new Set<string>()
  return entries.map((value, index) => {
    const row = record(value)
    const attraction = record(row?.item)
    const url = typeof row?.url === 'string' ? URL.parse(row.url) : null
    const poi = url?.searchParams.get('poiId')
    const title = typeof row?.name === 'string' ? row.name.trim() : ''
    const rank = index + 1
    if (!url || url.origin !== ORIGIN || url.username || url.password || !ATTRACTION_PATH.test(url.pathname)
      || !poi || !/^[1-9]\d{0,15}$/.test(poi) || seen.has(poi) || url.searchParams.get('rankingId') !== id
      || row?.position !== rank || !title || attraction?.['@type'] !== 'TouristAttraction'
      || attraction.name !== row.name || attraction.url !== url.href) throw new Error('Invalid Ctrip ranked attraction')
    seen.add(poi)
    const description = typeof attraction.description === 'string' ? attraction.description.trim() : ''
    const summary = `${name} · #${rank}/${total}${description ? ` · ${description}` : ''}`
    return { id: poi, url: url.href, title, summary }
  })
}

/** Collect the first displayed page of a selected public Ctrip attraction ranking. */
export const ctripRankingInputs: readonly (readonly [string, FeedInputAdapter])[] = [['携程', {
  input: 'url', flows: ['F4'], format: 'json', fixedOrigin: ORIGIN, maxRequests: 1,
  resolve(input, flow) {
    if (flow !== 'F4') return undefined
    const url = URL.parse(BOARD_ID.test(input) ? `${RANKING_BASE}${input}.html` : input, ORIGIN)
    return url && (BOARD_ID.test(input) || input === url.href) && boardId(url) ? url : undefined
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Ctrip ranking returned HTTP ${response.status}`)
    return cityRanking(await response.text(), url)
  },
}]]
