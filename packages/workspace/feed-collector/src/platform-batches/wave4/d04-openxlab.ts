/** Public keyword search and dataset README reads in the OpenXLab archive. */
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedSearchHit, ParsedFeedItem } from '../../types.ts'

const origin = 'https://openxlab.org.cn'
const datasets = '/datasets/api/v3/datasets'
const namePattern = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/
const idPattern = /^[1-9]\d{0,15}$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function retainedName(item: FeedSearchHit['item']): string | undefined {
  const url = URL.parse(item.url ?? '')
  if (url?.origin !== origin || url.username || url.password || url.search || url.hash
    || !url.pathname.startsWith('/datasets/') || !idPattern.test(item.id)) return undefined
  const name = url.pathname.slice('/datasets/'.length)
  return namePattern.test(name) ? name : undefined
}

/** Search the provider’s public dataset catalog by keyword. */
export const openXLabDatasetSearch: NativeFeedSearchRoute = {
  sourceName: 'OpenXLab', flow: 'F5', accept: 'application/json',
  resolve: () => new URL(`${datasets}/list`, origin),
  postJson: keywords => JSON.stringify({
    pageNo: 1, pageSize: 12, keywords, filters: [{ attr: 'standard' }, { attr: 'needAuth' }], lang: 'zh', sorts: [],
  }),
  parse(body) {
    const payload = record(JSON.parse(body))
    const list = record(payload.data).list
    if (payload.code !== 0 || !Array.isArray(list)) throw new Error('Invalid OpenXLab dataset search')
    const items = new Map<string, ParsedFeedItem>()
    for (const value of list.slice(0, 12)) {
      const row = record(value)
      if (row.state !== 'public' || typeof row.name !== 'string' || !namePattern.test(row.name)
        || !idPattern.test(String(row.id))) continue
      const id = String(row.id)
      const title = typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName.trim() : row.name
      if (!items.has(id)) items.set(id, { id, title, url: `${origin}/datasets/${row.name}` })
    }
    return [...items.values()]
  },
}

/** Read the original public README for the exact retained dataset. */
export const openXLabDatasetDetail: NativeFeedDetailRoute = {
  sourceName: 'OpenXLab', accept: 'application/json',
  resolve(item) {
    const name = retainedName(item)
    return name ? new URL(`${datasets}/${name.split('/').map(encodeURIComponent).join(',')}`, origin) : undefined
  },
  parse(body, item) {
    const name = retainedName(item)
    if (!name) return undefined
    const payload = record(JSON.parse(body))
    const dataset = record(payload.data)
    if (payload.code !== 0 || dataset.state !== 'public' || dataset.name !== name || String(dataset.id) !== item.id) return undefined
    return typeof dataset.readme === 'string' && dataset.readme.trim()
      ? { text: dataset.readme, format: 'text' }
      : undefined
  },
}
