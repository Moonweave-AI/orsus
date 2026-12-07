/** Additional read-only flows for Chinese social sources. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'
import { capture, date, decimal, json, list, record, text } from './wave4/d01-transport.ts'

const bilibili = 'https://www.bilibili.com'
const bilibiliApi = 'https://api.bilibili.com'
const bilibiliNav = '/x/web-interface/nav'
const bilibiliVideoId = /^BV[A-Za-z0-9]{10}$/
const favoritePageSize = 20
const maxFavoritePages = 3
const maxFavoriteFolders = 100
const weibo = 'https://weibo.com'
const weiboAccount = {
  authentication: 'required',
  authCookies: { url: weibo, names: ['SUB', 'SUBP'] },
} as const

async function bilibiliData(fetcher: typeof fetch, path: string, params?: URLSearchParams): Promise<Record<string, unknown>> {
  const url = new URL(path, bilibiliApi)
  if (params) url.search = params.toString()
  const response = await json(fetcher, url, 'Bilibili')
  if (response.code === -101) throw new FeedAuthRequiredError()
  if (response.code !== 0 || !response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
    throw new Error('Bilibili did not return the requested account data')
  }
  return record(response.data)
}

async function bilibiliActor(fetcher: typeof fetch): Promise<string> {
  const account = await bilibiliData(fetcher, bilibiliNav)
  const actor = decimal(account.mid)
  if (account.isLogin !== true || !actor) throw new FeedAuthRequiredError()
  return actor
}

const readBilibiliPopular: LocalFeedReader = async ({ page }) => {
  const response = await capture(page, {
    origin: bilibiliApi, path: '/x/web-interface/popular', method: 'GET',
    matches: url => url.searchParams.get('pn') === '1',
  }, async (active) => { await active.goto(bilibili + '/v/popular/all') })
  if (response.code !== 0) throw new Error('Bilibili rejected the popular videos request')
  const videos = list(record(response.data).list, 'Bilibili popular videos')
  const items = videos.flatMap((value) => {
    const video = record(value)
    const id = text(video.bvid)
    const title = text(video.title)
    if (!bilibiliVideoId.test(id) || !title) return []
    return [{ id, title, url: `${bilibili}/video/${id}`, publishedAt: date(video.pubdate, 1000), summary: text(video.desc).slice(0, 512) || undefined }]
  })
  if (!items.length) throw new Error('Bilibili popular videos are unavailable')
  return items
}

async function bilibiliFavoriteFolders(fetcher: typeof fetch, actor: string): Promise<readonly string[]> {
  const data = await bilibiliData(fetcher, '/x/v3/fav/folder/created/list-all', new URLSearchParams({ up_mid: actor }))
  const folders = data.list === null && data.count === 0 ? [] : list(data.list, 'Bilibili favorite folders')
  if (data.count !== folders.length || folders.length > maxFavoriteFolders) {
    throw new Error('Bilibili did not return the complete favorite folder list')
  }
  const ids = new Set<string>()
  const populated: string[] = []
  for (const value of folders) {
    const folder = record(value)
    const id = decimal(folder.id)
    if (!id || ids.has(id) || decimal(folder.mid) !== actor
      || typeof folder.media_count !== 'number' || !Number.isSafeInteger(folder.media_count) || folder.media_count < 0) {
      throw new Error('Bilibili returned an invalid favorite folder')
    }
    ids.add(id)
    if (folder.media_count > 0) populated.push(id)
  }
  return populated
}

async function bilibiliFavoritePage(fetcher: typeof fetch, actor: string, folder: string, page: number) {
  const data = await bilibiliData(fetcher, '/x/v3/fav/resource/list', new URLSearchParams({
    media_id: folder, pn: String(page), ps: String(favoritePageSize), order: 'mtime', type: '0', platform: 'web',
  }))
  const info = record(data.info)
  if (decimal(info.id) !== folder || decimal(info.mid) !== actor || typeof data.has_more !== 'boolean') {
    throw new Error('Bilibili did not return the selected favorite folder')
  }
  const empty = data.medias === null && info.media_count === 0 && !data.has_more
  const rows = empty ? [] : list(data.medias, 'Bilibili favorite videos')
  if (rows.length > favoritePageSize || data.has_more && !rows.length) throw new Error('Invalid Bilibili favorites page')
  return { rows, hasMore: data.has_more }
}

function bilibiliFavoriteItem(row: Record<string, unknown>) {
  const title = text(row.title)
  const bvid = text(row.bvid) || text(row.bv_id)
  const aid = decimal(row.id)
  const video = bilibiliVideoId.test(bvid) ? bvid : aid ? 'av' + aid : undefined
  const savedAt = date(row.fav_time, 1000)
  if (!video || !title || !savedAt) throw new Error('Bilibili returned an unreadable favorite video')
  const publishedAt = date(row.pubtime, 1000)
  const summary = text(row.intro).slice(0, 512)
  return { savedAt, item: { id: video, title, url: `${bilibili}/video/${video}`,
    ...(publishedAt && { publishedAt }), ...(summary && { summary }) } }
}

async function bilibiliFavorites(fetcher: typeof fetch, actor: string, limit: number): Promise<ParsedFeedItem[]> {
  let removedVideos = false
  const items = new Map<string, ReturnType<typeof bilibiliFavoriteItem>>()
  let folders = await bilibiliFavoriteFolders(fetcher, actor)
  for (let page = 1; page <= maxFavoritePages && folders.length > 0; page++) {
    const next: string[] = []
    for (const folder of folders) {
      const { rows, hasMore } = await bilibiliFavoritePage(fetcher, actor, folder, page)
      if (hasMore) next.push(folder)
      for (const value of rows) {
        const row = record(value)
        if (typeof row.type !== 'number') throw new Error('Invalid Bilibili favorite entry')
        if (row.type !== 2) continue
        if (typeof row.attr !== 'number' || !Number.isSafeInteger(row.attr) || row.attr < 0) {
          throw new Error('Invalid Bilibili favorite video status')
        }
        if (row.attr !== 0 || row.title === '已失效视频') {
          removedVideos = true
          continue
        }
        const entry = bilibiliFavoriteItem(row)
        const previous = items.get(entry.item.id)
        if (!previous || previous.savedAt < entry.savedAt) items.set(entry.item.id, entry)
      }
    }
    folders = next
  }
  if (!items.size && (removedVideos || folders.length)) throw new Error('Bilibili favorites contain no readable videos in the current window')
  return [...items.values()].sort((left, right) => right.savedAt.localeCompare(left.savedAt)).slice(0, limit).map(entry => entry.item)
}

const readBilibiliFavorites: LocalFeedReader = async ({ args, sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await bilibiliActor(sessionFetch)
  const limit = typeof args.limit === 'number' ? args.limit : 30
  const items = await bilibiliFavorites(sessionFetch, actor, limit)
  if (await bilibiliActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return items
}

const readBilibiliHistory: LocalFeedReader = async ({ args, sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  const actor = await bilibiliActor(sessionFetch)
  const limit = typeof args.limit === 'number' ? Math.min(args.limit, 30) : 30
  const data = await bilibiliData(sessionFetch, '/x/web-interface/history/cursor', new URLSearchParams({ ps: String(limit), type: 'archive' }))
  const history = list(data.list, 'Bilibili watch history')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of history) {
    const row = record(value)
    const item = record(row.history)
    if (item.business !== 'archive') continue
    const aid = decimal(item.oid)
    const bvid = text(item.bvid)
    const hasBvid = bilibiliVideoId.test(bvid)
    const video = hasBvid ? bvid : aid ? `av${aid}` : undefined
    if (!video) continue
    const url = `${bilibili}/video/${video}`
    const publishedAt = date(row.view_at, 1000)
    const archive = aid || video
    if (!items.has(archive)) items.set(archive, { id: hasBvid ? bvid : url, title: text(row.title) || video, url,
      ...(publishedAt && { publishedAt }) })
  }
  if (history.length && !items.size) throw new Error('Bilibili history did not contain identifiable videos')
  if (await bilibiliActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()].slice(0, limit)
}

const readBilibiliPersonal: LocalFeedReader = context =>
  context.args.view === 'history' ? readBilibiliHistory(context) : readBilibiliFavorites(context)

async function weiboActor(fetcher: typeof fetch): Promise<string> {
  const config = await json(fetcher, weibo + '/ajax/config/get_config', 'Weibo account')
  const actor = record(config.data)
  const id = decimal(actor.uid)
  if (config.ok !== 1 || actor.login === false || actor.login === 0 || !id) throw new FeedAuthRequiredError()
  return id
}

const readWeiboFavorites: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Weibo favorites require a platform window')
  const actor = await weiboActor(sessionFetch)
  const result = await json(sessionFetch, weibo + '/ajax/favorites/all_fav?uid=' + actor + '&page=1', 'Weibo favorites')
  if (result.ok !== 1) throw new Error('Weibo rejected the favorites request')
  const posts = list(result.data, 'Weibo favorites')
  const items = new Map<string, ParsedFeedItem>()
  for (const entry of posts) {
    const post = record(entry)
    const id = text(post.mblogid)
    const author = record(post.user)
    const uid = decimal(author.idstr ?? author.id)
    if (!/^[A-Za-z0-9]{5,24}$/.test(id) || !uid) continue
    const summary = text(post.text_raw).slice(0, 512)
    const timestamp = Date.parse(text(post.created_at))
    items.set(id, {
      id, title: summary || id, url: `${weibo}/${uid}/${id}`,
      ...(Number.isFinite(timestamp) && { publishedAt: new Date(timestamp).toISOString() }),
      ...(summary && { summary }),
    })
  }
  if (posts.length && !items.size) throw new Error('Weibo favorites contained no identifiable posts')
  if (await weiboActor(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return [...items.values()]
}

/** OpenCLI commands for selected accounts and personal collections. */
export const batch01Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('小红书', 'https://www.xiaohongshu.com', {
    F5: { site: 'xiaohongshu', name: 'user', args: {}, input: { kind: 'account', argument: 'id', pattern: '[a-fA-F0-9]{24}' }, fields: { id: 'id', title: 'title', url: 'url' } },
    F6: { site: 'xiaohongshu', name: 'saved', args: {}, fields: { id: 'id', title: 'title', url: 'url' } },
  }),
  defineFeedSource('知乎', 'https://www.zhihu.com', {
    F5: { site: 'zhihu', name: 'user-answers', args: {}, input: { kind: 'account', argument: 'user', pattern: '[A-Za-z0-9_-]+' }, fields: { title: 'question', url: 'url', publishedAt: 'created' } },
  }),
  defineFeedSource('微博', weibo, {
    F4: { ...weiboAccount, site: 'weibo', name: 'hot', args: {}, fields: { title: 'word', url: 'url' } },
    F5: { ...weiboAccount, site: 'weibo', name: 'user-posts', args: {}, input: { kind: 'account', argument: 'id', pattern: '[A-Za-z0-9_-]+' }, fields: { id: 'id', title: 'text', url: 'url', publishedAt: 'time' } },
    F6: {
      ...weiboAccount, driver: 'local', browser: true, origin: weibo, args: {}, maxRequests: 3, read: readWeiboFavorites,
      authCookies: { ...weiboAccount.authCookies, verifyActor: weiboActor },
    },
  }),
  defineFeedSource('抖音', 'https://www.douyin.com', {
    F5: { site: 'douyin', name: 'user-videos', args: { with_comments: false }, input: { kind: 'account', argument: 'sec_uid', pattern: '[A-Za-z0-9_-]+' }, fields: { id: 'aweme_id', title: 'title' } },
  }),
  defineFeedSource('Bilibili', bilibili, {
    F4: { driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: readBilibiliPopular },
    F5: {
      site: 'bilibili', name: 'user-videos', args: { order: 'pubdate' },
      authentication: 'required', authCookies: { url: bilibili, names: ['SESSDATA', 'DedeUserID'] },
      input: { kind: 'account', argument: 'uid', pattern: '[0-9]+' },
      fields: { id: 'bvid', title: 'title', url: 'url', publishedAt: 'date', summary: 'desc' },
    },
    F6: {
      driver: 'local', browser: true, authentication: 'required', origin: bilibili,
      authCookies: { url: bilibiliApi + bilibiliNav, names: ['SESSDATA', 'DedeUserID'], verifyActor: bilibiliActor },
      networkOrigins: [bilibiliApi], maxRequests: 3 + maxFavoriteFolders * maxFavoritePages,
      inputChoices: { argument: 'view', values: ['favorites', 'history'] },
      args: {}, parameters: [{ name: 'view' }, { name: 'limit' }], read: readBilibiliPersonal,
    },
  }),
]
