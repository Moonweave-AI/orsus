/** Public Chinese social and video feeds, search and detail operations. */
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { baijiahaoSearchRoutes } from './d01-baijiahao.ts'
import { doubanReviewInputs } from './d01-douban.ts'
import { jikeDailyRoutes, jikePublicDetailRoutes, jikePublicInputs } from './d01-jike.ts'
import { lofterDetailRoutes, lofterRecommendationRoutes, lofterTagSearchRoutes } from './d01-lofter.ts'
import { iqiyiSearchRoutes, tencentRankRoutes } from './d01-video.ts'
import { youkuCreatorInputs, youkuHomeRoutes } from './d01-youku.ts'

/** Public updates from selected creators and Jike circles. */
export const wave4D01Inputs = [...doubanReviewInputs, ...jikePublicInputs, ...youkuCreatorInputs]

/** Public recommendations, community selections and Tencent Video's hot-search chart. */
export const wave4D01Routes = [...lofterRecommendationRoutes, ...youkuHomeRoutes, ...tencentRankRoutes, ...jikeDailyRoutes]

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseYoukuSearch(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (payload.message !== 'success' || !Array.isArray(payload.pageComponentList)) throw new Error('Invalid Youku search response')
  const items = new Map<string, ParsedFeedItem>()
  let hasRows = false
  for (const component of payload.pageComponentList) {
    for (const block of Object.values(record(record(component).componentMap))) {
      const entries = record(block).data
      if (!Array.isArray(entries)) continue
      hasRows ||= entries.length > 0
      for (const value of entries) {
        const item = record(value)
        const title = string(record(item.titleDTO).displayName) || string(item.title)
        const action = record(record(item.leftButtonDTO).action)
        const candidate = URL.parse(string(action.value) || string(item.url))
        const directId = candidate?.origin === 'https://v.youku.com' && !candidate.username && !candidate.password
          ? /^\/v_show\/id_([A-Za-z0-9+/=]{8,80})\.html$/.exec(candidate.pathname)?.[1]
          : undefined
        const videoId = directId || string(item.videoId)
        if (!title || !/^X[A-Za-z0-9+/]{7,79}={0,2}$/.test(videoId) || items.has(videoId)) continue
        items.set(videoId, { id: videoId, title, url: 'https://v.youku.com/v_show/id_' + videoId + '.html' })
      }
    }
  }
  if (hasRows && !items.size) throw new Error('Youku search did not return a playable result')
  return [...items.values()]
}

/** Public native video, article and tag searches. */
export const wave4D01SearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: '优酷',
  flow: 'F1',
  resolve(query) {
    const url = new URL('https://search.youku.com/api/search')
    url.search = new URLSearchParams({ keyword: query, pg: '1', ob: '0' }).toString()
    return url
  },
  parse: parseYoukuSearch,
}, ...lofterTagSearchRoutes, ...baijiahaoSearchRoutes, ...iqiyiSearchRoutes]

/** Public post bodies and AcFun video descriptions. */
export const wave4D01DetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: 'AcFun',
  resolve(item) {
    const url = URL.parse(item.url ?? '')
    if (url?.origin !== 'https://www.acfun.cn' || url.username || url.password
      || /^\/v\/ac([1-9][0-9]*)\/?$/.exec(url.pathname)?.[1] !== item.id) return undefined
    return new URL('/v/ac' + item.id, url.origin)
  },
  parse(body, item) {
    const json = /^[ \t]*window\.pageInfo = window\.videoInfo = (\{.*\});[ \t]*$/m.exec(body)?.[1]
    if (!json) return undefined
    const data = record(JSON.parse(json))
    if (String(data.dougaId) !== item.id) return undefined
    const description = string(data.description)
    return description ? { text: description, format: 'text' } : undefined
  },
}, ...lofterDetailRoutes, ...jikePublicDetailRoutes]
