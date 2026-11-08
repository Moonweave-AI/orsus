/** Provider-published descriptions of selected videos and series. */
import type { LocalFeedReader } from '../../feed-descriptor.ts'
import { capture, decimal, list, record, text } from './d01-transport.ts'

const tencent = 'https://v.qq.com'
const iqiyi = 'https://www.iqiyi.com'
const tencentPath = /^\/x\/(?:cover\/([a-z0-9]{15})(?:\/([a-z0-9]{11}))?|page\/([a-z0-9]{11}))\.html$/
const iqiyiPath = /^\/v_([a-z0-9]{6,32})\.html$/
const tencentCreatorPattern = '[1-9][0-9]{9}'
const tencentSeriesPattern = '[a-z0-9]{15}'

/** Canonical Tencent Video series, episode, or short-video URL. */
export const tencentDetailInput = 'https://v\\.qq\\.com/x/(?:cover/[a-z0-9]{15}(?:/[a-z0-9]{11})?|page/[a-z0-9]{11})\\.html(?:\\?[^#]{1,512})?'

/** Tencent Video creator ID or the opaque cover ID for a selected series. */
export const tencentUpdateInput = `(?:${tencentCreatorPattern}|${tencentSeriesPattern})`

/** iQiyi identities used by public and connected-account feeds. */
export const iqiyiDetailInput = '(?:[a-z0-9]{6,32}|https://(?:www\\.)?iqiyi\\.com/v_[a-z0-9]{6,32}\\.html(?:\\?[^#]{1,512})?)'

/** First-party Yangshipin album or live program URL with a dedicated synopsis field. */
export const yangshipinDetailInput = 'https://www\\.yangshipin\\.cn/(?:video/home\\?cid|live/detail\\?pid)=[a-zA-Z0-9]{4,30}'

function samePath(value: unknown, url: URL): boolean {
  const candidate = URL.parse(text(value))
  return candidate?.origin === url.origin && candidate.pathname === url.pathname && !candidate.username && !candidate.password
}

/** Read the synopsis from the matching Tencent Video object or its declared series. */
export const readTencentDetail: LocalFeedReader = async ({ page, args }) => {
  const supplied = URL.parse(text(args.video))
  const match = supplied?.origin === tencent && !supplied.username && !supplied.password ? tencentPath.exec(supplied.pathname) : null
  if (!page || !supplied || !match) throw new Error('A Tencent Video URL is required')
  const [, cover, episode, standalone] = match
  const id = episode ?? standalone ?? cover
  const target = new URL(supplied.pathname, tencent)
  await page.goto(target.href)
  await page.wait({ selector: 'script[type="application/ld+json"]' })
  const state: unknown = await page.evaluate(() => ({
    location: location.origin + location.pathname,
    metadata: document.querySelector('script[type="application/ld+json"]')?.textContent.slice(0, 131072),
  }))
  const response = record(state)
  const current = URL.parse(text(response.location))
  if (!current || current.origin !== tencent || !tencentPath.test(current.pathname)) throw new Error('Tencent Video did not load the selected video')
  const metadata = record(JSON.parse(text(response.metadata)))
  const graph = list(metadata['@graph'], 'Tencent Video metadata').map(record)
  const video = graph.find(node => node['@type'] === 'VideoObject' && samePath(node.contentUrl, current))
  const isSeries = cover && !episode
  if (!id || !video || (isSeries ? !samePath(record(video.partOfSeries).url, target) : !samePath(response.location, target))) {
    throw new Error('Tencent Video metadata did not match the selected item')
  }
  const title = text(isSeries ? record(video.partOfSeries).name : video.name) || text(video.name)
  const summary = text(video.description)
  if (!title || !summary || summary === title || summary === title + ' - 腾讯视频') throw new Error('Tencent Video synopsis is unavailable')
  return [{ id, title, url: target.href, summary }]
}

const readTencentEpisodes: LocalFeedReader = async ({ page, args }) => {
  const series = text(args.resource)
  const payload = await capture(page, {
    origin: 'https://pbaccess.video.qq.com',
    path: '/trpc.vector_layout.page_view.PageService/getPage',
    method: 'POST',
    matchesRequest(body) {
      const params = record(body.page_params)
      return params.cid === series && params.req_from === 'web_vsite'
        && (body.page_context === '' || !!body.page_context && typeof body.page_context === 'object'
          && !Array.isArray(body.page_context) && Object.keys(body.page_context).length === 0)
    },
  }, async (active) => { await active.goto(tencent + '/x/cover/' + series + '.html') })
  if (payload.ret !== 0) throw new Error('Tencent Video rejected the series request')
  const card = list(record(payload.data).CardList, 'Tencent Video series').map(record)
    .find(item => item.type === 'pc_web_episode_list')
  const params = record(card?.params)
  if (params.desk_module_type !== 'episode_list' || params.is_all_data !== 'true') {
    throw new Error('Tencent Video did not return a complete episode list')
  }
  const groups = Object.values(record(card?.children_list))
  if (!groups.length || groups.length > 300) throw new Error('Tencent Video episode list is unavailable')
  const items = new Map<string, { number: number; id: string; title: string; url: string }>()
  for (const group of groups) {
    for (const value of list(record(group).cards, 'Tencent Video episodes')) {
      const episode = record(record(value).params)
      const id = text(episode.vid)
      const number = /^(?:第)?([1-9][0-9]{0,4})(?:集)?$/.exec(text(episode.title))?.[1]
      const title = text(episode.union_title)
      if (episode.cid !== series || episode.is_trailer !== '0' || !number || !/^[a-z0-9]{11}$/.test(id) || !title) continue
      items.set(id, { number: Number(number), id, title, url: tencent + '/x/cover/' + series + '/' + id + '.html' })
    }
  }
  if (!items.size) throw new Error('Tencent Video has no published episodes for the selected series')
  return [...items.values()].sort((first, second) => second.number - first.number).slice(0, 30)
    .map(({ id, title, url }) => ({ id, title, url }))
}

const readTencentCreator: LocalFeedReader = async ({ page, args }) => {
  const creator = text(args.resource)
  const path = '/s/videoplus/' + creator + '/2'
  const album = '.album__title[title="Ta的其它视频"]'
  const payload = await capture(page, {
    origin: 'https://pbaccess.video.qq.com',
    path: '/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData',
    method: 'POST',
    matchesRequest(body) {
      const params = record(body.page_params)
      return params.vcuid === creator && params.page_id === 'creator_personal_page_cid_card_waterfall'
        && params.rtype === 'vcuid' && params.tag_id === 'creator_sv_video_nums' && params.req_tag_list === params.tag_id
        && body.page_context === undefined
    },
  }, async (active) => {
    await active.goto(tencent + path)
    await active.wait({ selector: album + ', .poster__title[title]' })
    if (!await active.evaluate(({ album, path }) => {
      if (location.origin !== 'https://v.qq.com' || location.pathname !== path) return false
      const target = document.querySelector(album)
      if (target instanceof HTMLElement) target.click()
      return true
    }, { album, path })) throw new Error('Tencent Video did not open the selected creator')
  })
  const data = record(payload.data)
  if (payload.ret !== 0 || typeof data.has_next_page !== 'boolean') throw new Error('Tencent Video rejected the creator request')
  const items = new Map<string, { id: string; title: string; url: string; summary?: string }>()
  for (const group of list(data.module_list_datas, 'Tencent Video creator groups')) {
    for (const module of list(record(group).module_datas, 'Tencent Video creator modules')) {
      for (const value of list(record(record(module).item_data_lists).item_datas, 'Tencent Video creator works')) {
        const video = record(record(value).item_params)
        const id = text(video.vid)
        const title = text(video.title_new)
        if (video.vcuid !== creator || video.is_public !== '1' || video.video_status !== '2' || !/^[a-z0-9]{11}$/.test(id) || !title) continue
        const summary = text(video.desc).slice(0, 512)
        items.set(id, { id, title, url: tencent + '/x/page/' + id + '.html', ...(summary && summary !== title && { summary }) })
      }
    }
  }
  if (!items.size) throw new Error('Tencent Video did not return public works for the selected creator')
  return [...items.values()].slice(0, 30)
}

/** Read public short videos from the selected creator or numbered episodes from the selected series. */
export const readTencentUpdates: LocalFeedReader = async (context) => {
  const resource = text(context.args.resource)
  if (new RegExp(`^${tencentCreatorPattern}$`).test(resource)) return readTencentCreator(context)
  if (new RegExp(`^${tencentSeriesPattern}$`).test(resource)) return readTencentEpisodes(context)
  throw new Error('A Tencent Video creator or series ID is required')
}

/** Read the published synopsis after matching the player response to the exact iQiyi video. */
export const readIqiyiDetail: LocalFeedReader = async ({ page, args }) => {
  const id = text(args.video)
  const supplied = URL.parse(id)
  const path = supplied && ['https://www.iqiyi.com', 'https://iqiyi.com'].includes(supplied.origin)
    && !supplied.username && !supplied.password ? supplied.pathname : '/v_' + id + '.html'
  if (!page || !iqiyiPath.test(path)) throw new Error('An iQiyi video is required')
  const target = new URL(path, iqiyi)
  const payload = await capture(page, {
    origin: 'https://mesh.if.iqiyi.com', path: '/player/pcw/video/playervideoinfo', method: 'GET',
  }, async (active) => { await active.goto(target.href) })
  const video = record(payload.data)
  const playerUrl = URL.parse(text(video.vu))
  const title = text(video.vn)
  if (payload.code !== 'A00000' || !title || playerUrl?.hostname !== target.hostname || playerUrl.pathname !== path
    || !['https:', 'http:'].includes(playerUrl.protocol) || playerUrl.port || playerUrl.username || playerUrl.password) {
    throw new Error('iQiyi player metadata did not match the selected video')
  }
  await page.wait({ selector: 'meta[name="description"]:not([content^="爱奇艺-在线视频网站"])' })
  const state: unknown = await page.evaluate(() => ({
    location: location.origin + location.pathname,
    synopsis: document.querySelector('meta[name="description"]')?.getAttribute('content')?.slice(0, 4096),
  }))
  const result = record(state)
  const summary = text(result.synopsis)
  if (!samePath(result.location, target) || !summary || summary.startsWith('爱奇艺-在线视频网站') || summary === title) {
    throw new Error('iQiyi synopsis is unavailable')
  }
  return [{ id, title, url: target.href, summary }]
}

/** Read the short-video works from the requested public iQiyi creator page. */
export const readIqiyiCreator: LocalFeedReader = async ({ page, args }) => {
  const creator = decimal(args.creator)
  if (!page || !creator) throw new Error('An iQiyi creator ID is required')
  const target = iqiyi + '/creator/' + creator
  const payload = await capture(page, {
    origin: 'https://mesh.if.iqiyi.com', path: '/tvg/my/home/video_works_dynamic', method: 'GET',
    matches: url => url.searchParams.get('uploader_id') === creator && url.searchParams.get('page') === '1',
  }, async (active) => { await active.goto(target) })
  const selector = 'span[class^="info_starIqiyiId__"]'
  await page.wait({ selector })
  const account = await page.evaluate(({ selector, creator }) => {
    if (location.origin !== 'https://www.iqiyi.com' || location.pathname !== '/creator/' + creator) return null
    return document.querySelector(selector)?.textContent.trim()
  }, { selector, creator })
  const data = record(payload.data)
  if (account !== creator || payload.status_code !== 0 || (data.has_more !== 0 && data.has_more !== 1)) {
    throw new Error('iQiyi did not return the selected creator')
  }
  const videos = list(data.videos, 'iQiyi creator videos')
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (const value of videos.slice(0, 30)) {
    const video = record(value)
    const url = URL.parse(text(video.page_url))
    const id = url?.origin === iqiyi && !url.username && !url.password ? iqiyiPath.exec(url.pathname)?.[1] : undefined
    const title = text(video.title)
    if (video.video_status === 5 && id && title) items.set(id, { id, title, url: iqiyi + '/v_' + id + '.html' })
  }
  if (!items.size && (videos.length || data.has_more || data.total_num !== 0)) throw new Error('Invalid iQiyi creator videos')
  return [...items.values()]
}

/** Read the published synopsis only from the selected album or live program. */
export const readYangshipinDetail: LocalFeedReader = async ({ page, args }) => {
  const id = text(args.video)
  if (!page || !new RegExp('^' + yangshipinDetailInput + '$').test(id)) {
    throw new Error('A Yangshipin album or live program URL is required')
  }
  const url = new URL(id)
  const live = url.pathname === '/live/detail'
  const selector = live ? '.live .live-main-l-intro:not(:empty)' : '.video-home .video-main-l-intro:not(:empty)'
  await page.goto(id)
  await page.wait({ selector })
  const result: unknown = await page.evaluate((live) => {
    const element = document.querySelector(live ? '.live' : '.video-home')
    const field = (value: unknown, key: string): unknown =>
      value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined
    const component: unknown = element && Reflect.get(element, '__vue__')
    const info = field(field(component, '$data'), 'videoInfo')
    const description = field(info, 'descr')
    return {
      location: location.origin + location.pathname + location.search,
      resource: field(info, live ? 'pid' : 'cid'),
      title: field(info, 'title'),
      summary: typeof description === 'string' ? description.slice(0, 4096) : null,
    }
  }, live)
  const response = record(result)
  const current = URL.parse(text(response.location))
  const parameter = live ? 'pid' : 'cid'
  const resource = url.searchParams.get(parameter)
  const title = text(response.title)
  const summary = text(response.summary)
  if (current?.origin !== url.origin || current.pathname !== url.pathname
    || current.searchParams.get(parameter) !== resource || String(response.resource) !== resource
    || !title || !summary || summary === title) {
    throw new Error('Yangshipin synopsis did not match the selected item')
  }
  return [{ id, title, url: id, summary }]
}
