/** RubyGems' package download chart, search, and package descriptions. */
import { parse } from 'parse5'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element, elements, text } from './d11-html.ts'

const RUBYGEMS = 'https://rubygems.org'
const GEM = '[A-Za-z0-9_-]{1,128}'
const GEM_PATH = new RegExp(`^/gems/(${GEM})$`)
const STATS_TITLE = 'All Time Most Downloaded'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function chart(body: string): readonly ParsedFeedItem[] {
  const error = 'Invalid RubyGems all-time downloads chart'
  const article = element(parse(body), node => node.tagName === 'article'
    && element(node, heading => heading.tagName === 'h3' && text(heading) === STATS_TITLE) !== undefined)
  if (!article) throw new Error(error)
  const meters = [...elements(article)].filter(node => attribute(node, 'data-testid') === 'stats-graph-gem-meter')
  if (!meters.length || meters.length > 10) throw new Error(error)
  const ids = new Set<string>()
  let previous = Number.POSITIVE_INFINITY
  return meters.map((meter, index) => {
    const group = meter.parentNode && 'parentNode' in meter.parentNode && meter.parentNode.parentNode
    const anchor = group && element(group, node => node.tagName === 'a')
    const path = anchor && attribute(anchor, 'href')
    const id = path && GEM_PATH.exec(path)?.[1]
    const countLabel = text(meter)
    const count = Number(countLabel.replaceAll(',', ''))
    if (!anchor || !path || !id || text(anchor) !== id || ids.has(id)
      || !/^(?:0|[1-9]\d{0,2}(?:,\d{3})*)$/.test(countLabel) || !Number.isSafeInteger(count) || count > previous) throw new Error(error)
    ids.add(id)
    previous = count
    return { id, title: id, url: RUBYGEMS + path, summary: `#${index + 1} · RubyGems · ${countLabel} all-time downloads` }
  })
}

function packageUrl(name: string): string {
  return `${RUBYGEMS}/gems/${name}`
}

function canonicalGem(value: Record<string, unknown>): string | undefined {
  const name = value.name
  if (typeof name === 'string' && GEM_PATH.test('/gems/' + name) && value.project_uri === packageUrl(name)) return name
}

function itemGem(item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  const url = item.url ? URL.parse(item.url) : null
  if (url?.href === packageUrl(item.id) && GEM_PATH.test(url.pathname)) return item.id
}

/** RubyGems' first page of the official all-time package download ranking. */
export const rubyGemsRanking: FeedRoute = {
  sourceName: 'RubyGems', flow: 'F4', url: `${RUBYGEMS}/stats?locale=en`, parse: chart,
}

/** The public RubyGems package search API. */
export const rubyGemsNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'RubyGems', flow: 'F4', accept: 'application/json',
  resolve(query) {
    const url = new URL('/api/v1/search.json', RUBYGEMS)
    url.searchParams.set('query', query)
    return url
  },
  parse(body) {
    const rows: unknown = JSON.parse(body)
    if (!Array.isArray(rows)) throw new Error('Invalid RubyGems package search')
    return rows.slice(0, 20).flatMap((value): ParsedFeedItem[] => {
      const gem = record(value)
      const id = canonicalGem(gem)
      if (!id) return []
      const summary = typeof gem.info === 'string' && gem.info.trim()
      return [{ id, title: id, url: packageUrl(id), ...(summary && { summary }) }]
    })
  },
}

/** An exact package description for chart and package search results. */
export const rubyGemsNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'RubyGems', accept: 'application/json', coverage: 'summary',
  resolve(item) {
    const name = itemGem(item)
    return name ? new URL(`/api/v1/gems/${name}.json`, RUBYGEMS) : undefined
  },
  parse(body, item) {
    const name = itemGem(item)
    const gem = record(JSON.parse(body))
    if (name && canonicalGem(gem) === name && typeof gem.info === 'string' && gem.info.trim()) {
      return { text: gem.info.trim(), format: 'text' }
    }
  },
}
