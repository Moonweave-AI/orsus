/** Public feeds for wave 2 group b13. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const googleSource = /^[A-Za-z][A-Za-z0-9]{1,40}$/
const tencentCover = /^[a-z0-9]{10,20}$/
const youkuShow = /^[a-f0-9]{16,40}$/
const youkuVideo = /video_(XN[A-Za-z0-9+/]{8,80}={0,2})/
const dated = /^\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function jsonDocument(body: string, invalid: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    throw new Error(invalid, { cause: error })
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9]\d{0,24}$/.test(value)) return value
  return undefined
}

function epochSeconds(value: unknown): string | undefined {
  const seconds = typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : typeof value === 'string' && /^\d{10}$/.test(value) ? Number(value) : undefined
  if (seconds === undefined || seconds < 1_000_000_000 || seconds > 9_999_999_999) return undefined
  return new Date(seconds * 1000).toISOString()
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) return undefined
  return url.href
}

function hostUrl(value: unknown, hosts: readonly string[]): string | undefined {
  const href = httpsUrl(value)
  if (!href || !hosts.includes(new URL(href).hostname)) return undefined
  return href
}

function iqiyiUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const url = new URL(value)
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined
  if (url.hostname !== 'www.iqiyi.com' && url.hostname !== 'iqiyi.com') return undefined
  url.protocol = 'https:'
  return url.href
}

function pathDigits(url: string): string | undefined {
  return /\/(\d+)(?:\/|$)/.exec(new URL(url).pathname)?.[1]
}

function datedText(value: unknown): string | undefined {
  return typeof value === 'string' && dated.test(value) ? value : undefined
}

function findYoukuVideo(value: unknown): string | undefined {
  if (typeof value === 'string') return youkuVideo.exec(value)?.[1]
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findYoukuVideo(entry)
      if (found) return found
    }
    return undefined
  }
  const row = record(value)
  if (!row) return undefined
  for (const entry of Object.values(row)) {
    const found = findYoukuVideo(entry)
    if (found) return found
  }
  return undefined
}

/** Youku search rows. Rows without a title and a v.youku.com watch URL are dropped. */
function parseYouku(body: string, invalid: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, invalid))
  if (!payload || payload.message !== 'success' || !Array.isArray(payload.pageComponentList)) throw new Error(invalid)
  const rows: unknown[] = []
  for (const component of payload.pageComponentList) {
    const mapped = record(record(component)?.componentMap)
    if (!mapped) continue
    for (const block of Object.values(mapped)) {
      const data = record(block)?.data
      if (Array.isArray(data)) {
        const entries: readonly unknown[] = data
        rows.push(...entries)
      }
    }
  }
  return rows.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const title = text(record(row?.titleDTO)?.displayName)
    const direct = hostUrl(record(record(row?.leftButtonDTO)?.action)?.value, ['v.youku.com'])
    const videoId = row ? findYoukuVideo(row) : undefined
    const url = direct ?? (videoId ? `https://v.youku.com/v_show/id_${videoId}.html` : undefined)
    if (!row || !title || !url) return []
    const showId = typeof row.showId === 'string' && youkuShow.test(row.showId) ? row.showId : undefined
    const publishedAt = datedText(row.publishTime)
    return [{ id: showId ?? videoId ?? url, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function iqiyiItem(title: string, link: unknown, publishedAt: unknown): ParsedFeedItem[] {
  const url = iqiyiUrl(link)
  const when = datedText(publishedAt)
  if (!title || !url) return []
  return [{ id: url, title, url, ...(when && { publishedAt: when }) }]
}

/** iQiyi homepage cards. Rows without an iqiyi.com page URL are dropped. */
function parseIqiyiRecommend(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, 'Invalid iQiyi recommendations'))
  if (!payload || payload.code !== 0 || !Array.isArray(payload.items)) throw new Error('Invalid iQiyi recommendations')
  const items: ParsedFeedItem[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry)
      return
    }
    const row = record(value)
    if (!row) return
    const title = text(row.title)
    const link = typeof row.page_url === 'string' ? row.page_url : row.play_url
    items.push(...iqiyiItem(title, link, row.date))
    for (const entry of Object.values(row)) visit(entry)
  }
  visit(payload.items)
  return items
}

/** iQiyi realtime album rank. Rows without an album URL are dropped. */
function parseIqiyiRank(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, 'Invalid iQiyi rank'))
  if (!payload || payload.code !== 'A00000' || !Array.isArray(payload.data)) throw new Error('Invalid iQiyi rank')
  return payload.data.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    if (!row) return []
    return iqiyiItem(text(row.album_name), row.album_play_url, row.period)
  })
}

/** iQiyi movie list sorted as the newest catalog. Rows without a play URL are dropped. */
function parseIqiyiUpdates(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, 'Invalid iQiyi updates'))
  const data = record(payload?.data)
  if (!payload || payload.code !== 'A00000' || !data || !Array.isArray(data.list)) throw new Error('Invalid iQiyi updates')
  return data.list.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    if (!row) return []
    return iqiyiItem(text(row.name), row.playUrl, row.period)
  })
}

function tencentPage(pageId: string): string {
  return JSON.stringify({
    page_params: {
      page_type: 'channel',
      page_id: pageId,
      scene: 'channel',
      new_mark_label_enabled: '1',
    },
    page_bypass_params: {
      params: {
        platform_id: '2',
        caller_id: '3000010',
        data_mode: 'default',
        user_mode: 'default',
        page_type: 'channel',
        page_id: pageId,
      },
      scene: 'channel',
      abtest_bypass_id: '1',
    },
  })
}

/** Tencent Video channel cards. Rows without a cover id are dropped. */
function parseTencent(body: string, invalid: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, invalid))
  const data = record(payload?.data)
  if (!payload || payload.ret !== 0 || !data || !Array.isArray(data.CardList)) throw new Error(invalid)
  const items: ParsedFeedItem[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry)
      return
    }
    const row = record(value)
    if (!row) return
    const params = record(row.params)
    const title = text(params?.title)
    const cid = typeof params?.cid === 'string' && tencentCover.test(params.cid) ? params.cid : undefined
    if (title && cid) {
      const publishedAt = datedText(params?.publish_date)
      items.push({
        id: cid,
        title,
        url: `https://v.qq.com/x/cover/${cid}.html`,
        ...(publishedAt && { publishedAt }),
      })
    }
    for (const entry of Object.values(row)) visit(entry)
  }
  visit(data.CardList)
  return items
}

function futuDocument(body: string, invalid: string): Record<string, unknown> {
  const payload = record(jsonDocument(body, invalid))
  if (!payload || payload.code !== 0) throw new Error(invalid)
  return payload
}

function futuItems(rows: unknown, invalid: string, read: (row: Record<string, unknown>) => ParsedFeedItem[]): readonly ParsedFeedItem[] {
  if (!Array.isArray(rows)) throw new Error(invalid)
  return rows.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    return row ? read(row) : []
  })
}

/** Community video posts. Rows without a Futunn watch URL are dropped. */
function parseFutuVideos(body: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid Futu videos'
  const data = record(futuDocument(body, invalid).data)
  return futuItems(record(data?.videoList)?.list, invalid, (row) => {
    const title = text(row.title)
    const url = hostUrl(row.targetUrl, ['q.futunn.com']) ?? hostUrl(row.surl, ['q.futunn.com'])
    if (!title || !url) return []
    const publishedAt = epochSeconds(row.timestamp)
    return [{ id: pathDigits(url) ?? digits(row.postId) ?? url, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

/** Topic sections. Rows without a topic URL are dropped. */
function parseFutuTopics(body: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid Futu topics'
  const data = record(record(futuDocument(body, invalid).data)?.data)
  return futuItems(data?.list, invalid, (row) => {
    const title = text(row.title)
    const id = digits(row.idx)
    const url = hostUrl(row.url, ['news.futunn.com'])
    if (!title || !id || !url) return []
    const publishedAt = epochSeconds(row.timestamp)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

/** Headline list. Rows without an article URL are dropped. */
function parseFutuHeadlines(body: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid Futu headlines'
  const data = record(futuDocument(body, invalid).data)
  return futuItems(data?.list, invalid, (row) => {
    const title = text(row.title)
    const url = hostUrl(row.url, ['news.futunn.com'])
    if (!title || !url) return []
    const publishedAt = epochSeconds(row.timestamp)
    return [{ id: pathDigits(url) ?? url, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

/** Flash updates. Rows without a flash URL are dropped. */
function parseFutuFlash(body: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid Futu flash'
  const data = record(record(futuDocument(body, invalid).data)?.data)
  return futuItems(data?.news, invalid, (row) => {
    const title = text(row.title)
    const url = hostUrl(row.detailUrl, ['news.futunn.com'])
    const id = digits(row.id) ?? (url ? pathDigits(url) : undefined)
    if (!title || !url || !id) return []
    const publishedAt = epochSeconds(row.time)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

/** Recommendation goods. Rows without a numeric goods id are dropped. */
function parsePinduoduo(body: string): readonly ParsedFeedItem[] {
  const payload = record(jsonDocument(body, 'Invalid Pinduoduo recommendations'))
  if (!payload || !Array.isArray(payload.goods_list)) throw new Error('Invalid Pinduoduo recommendations')
  return payload.goods_list.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = digits(row?.goods_id)
    const title = text(row?.goods_name)
    if (!id || !title) return []
    return [{ id, title, url: `https://mobile.yangkeduo.com/goods.html?goods_id=${id}` }]
  })
}

const tencentChannel = 'https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage?video_appid=3000010&vversion_platform=2'

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Google News', flow: 'F1', url: 'https://news.google.com/rss/search?q=latest&hl=en-US&gl=US&ceid=US:en' },
  { sourceName: 'Google News', flow: 'F3', url: 'https://news.google.com/rss/topics/CAAqKggKIiRDQkFTRlFvSUwyMHZNRGRqTVhZU0JXVnVMVlZUR2dKVlV5Z0FQAQ?hl=en-US&gl=US&ceid=US:en' },
  { sourceName: '优酷', flow: 'F1', url: 'https://search.youku.com/api/search?keyword=%E7%94%B5%E5%BD%B1&pg=1&ob=0', parse: body => parseYouku(body, 'Invalid Youku discovery') },
  { sourceName: '优酷', flow: 'F4', url: 'https://search.youku.com/api/search?keyword=%E7%94%B5%E5%BD%B1&pg=1&ob=2', parse: body => parseYouku(body, 'Invalid Youku ranking') },
  { sourceName: '优酷', flow: 'F5', url: 'https://search.youku.com/api/search?keyword=%E7%94%B5%E5%BD%B1&pg=1&ob=1', parse: body => parseYouku(body, 'Invalid Youku updates') },
  { sourceName: '爱奇艺', flow: 'F1', url: 'https://mesh.if.iqiyi.com/portal/lw/v7/channel/recommend?channelName=recommend', parse: parseIqiyiRecommend },
  { sourceName: '爱奇艺', flow: 'F4', url: 'https://pcw-api.iqiyi.com/album/album/fytoplist?cid=2&dim=hour&type=realTime&size=20&page=1', parse: parseIqiyiRank },
  { sourceName: '爱奇艺', flow: 'F5', url: 'https://pcw-api.iqiyi.com/search/recommend/list?channel_id=1&data_type=1&mode=11&page_id=1&ret_num=20', parse: parseIqiyiUpdates },
  { sourceName: '腾讯视频', flow: 'F1', url: tencentChannel, postJson: tencentPage('100101'), parse: body => parseTencent(body, 'Invalid Tencent recommendations') },
  { sourceName: '腾讯视频', flow: 'F4', url: tencentChannel, postJson: tencentPage('100113'), parse: body => parseTencent(body, 'Invalid Tencent ranking') },
  { sourceName: '腾讯视频', flow: 'F5', url: tencentChannel, postJson: tencentPage('100150'), parse: body => parseTencent(body, 'Invalid Tencent updates') },
  { sourceName: '富途牛牛社区', flow: 'F1', url: 'https://news.futunn.com/news-site-api/main/get-video-list?size=20', parse: parseFutuVideos },
  { sourceName: '富途牛牛社区', flow: 'F3', url: 'https://news.futunn.com/news-site-api/main/get-topics-list?pageSize=20', parse: parseFutuTopics },
  { sourceName: '富途牛牛社区', flow: 'F4', url: 'https://news.futunn.com/news-site-api/main/get-market-list?size=20', parse: parseFutuHeadlines },
  { sourceName: '富途牛牛社区', flow: 'F5', url: 'https://news.futunn.com/news-site-api/main/get-flash-list?pageSize=20', parse: parseFutuFlash },
  { sourceName: '拼多多', flow: 'F1', url: 'https://mobile.yangkeduo.com/proxy/api/api/alexa/goods/hub?page=1&size=20', parse: parsePinduoduo },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Google News', {
    input: 'query',
    flows: ['F5'],
    format: 'xml',
    fixedOrigin: 'https://news.google.com',
    resolve(input, flow) {
      if (flow !== 'F5' || !googleSource.test(input)) return undefined
      const url = new URL('https://news.google.com/rss/search')
      url.searchParams.set('q', `source:${input}`)
      url.searchParams.set('hl', 'en-US')
      url.searchParams.set('gl', 'US')
      url.searchParams.set('ceid', 'US:en')
      return url
    },
  }],
])
