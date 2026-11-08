/** Public first-party video search and rankings. */
import type { NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const iqiyi = 'https://www.iqiyi.com'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function iqiyiResults(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const data = record(payload.data)
  if (payload.code !== 0 || !text(data.realQuery) || !Array.isArray(data.templates)) {
    throw new Error('Invalid iQiyi search response')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const value of data.templates) {
    const template = record(value)
    if (template.template === 119 || template.template === 125) continue
    const album = record(template.albumInfo)
    const url = URL.parse(text(album.pageUrl))
    if (album.siteId !== 'iqiyi' || url?.origin !== iqiyi || url.username || url.password) continue
    const id = /^\/v_([a-z0-9]{6,32})\.html$/.exec(url.pathname)?.[1]
    const title = text(album.title)
    if (!id || !title || items.has(id)) continue
    const brief = record(album.brief)
    const description = brief.key === '简介' ? text(brief.value) : ''
    const summary = (text(album.introduction) || description).slice(0, 512)
    items.set(id, {
      id, title, url: iqiyi + url.pathname,
      ...(summary && { summary }),
    })
  }
  if (!items.size && data.resultNum !== 0) throw new Error('iQiyi returned no verified video matches')
  return [...items.values()]
}

/** Submit keywords to iQiyi and keep the actual video matches and published synopses. */
export const iqiyiSearchRoutes: readonly NativeFeedSearchRoute[] = [{
  sourceName: '爱奇艺', flow: 'F1',
  resolve(query) {
    const url = new URL('https://mesh.if.iqiyi.com/portal/lw/search/homePageV3')
    url.search = new URLSearchParams({ key: query, current_page: '1', pageNum: '1', pageSize: '20' }).toString()
    return url
  },
  parse: iqiyiResults,
}]

function tencentRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  const data = record(payload.data)
  if (payload.ret !== 0 || data.ErrCode !== 0 || !Array.isArray(data.Results)) throw new Error('Invalid Tencent Video charts')
  const chart = data.Results.map(record).find(row => row.ChannelID === '0' && row.ChannelName === '热搜' && row.IsSelected === true)
  const videos = record(chart?.Result).ListInfo
  if (!Array.isArray(videos) || !videos.length) throw new Error('Tencent Video did not return its hot-search chart')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of videos.slice(0, 10)) {
    const video = record(value)
    const id = text(video.ID)
    const title = text(video.Query)
    if (!/^[a-z0-9]{15}$/.test(id) || !title || items.has(id)) continue
    const summary = text(video.SecondTitle)
    items.set(id, { id, title, url: 'https://v.qq.com/x/cover/' + id + '.html', ...(summary && { summary }) })
  }
  if (!items.size) throw new Error('Tencent Video hot-search chart has no valid videos')
  return [...items.values()]
}

/** The site's aggregate hot-search video chart in provider order. */
export const tencentRankRoutes: readonly FeedRoute[] = [{
  sourceName: '腾讯视频', flow: 'F4',
  url: 'https://pbaccess.video.qq.com/trpc.tencentvideohotlistdata.hotlistdata.DoSearchHotListHttp/getSearchHotListHttp?ChannelID=&PageSize=10&PageNum=0&SceneID=2',
  parse: tencentRank,
}]
