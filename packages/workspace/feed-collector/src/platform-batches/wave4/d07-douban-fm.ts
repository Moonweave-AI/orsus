/** Read public playlists published by a selected Douban FM creator. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const SOURCE = '豆瓣FM'
const SITE = 'https://doubanfm.kuwo.cn'
const ORIGIN = 'https://u6.kuwo.cn'
const API = `${ORIGIN}/cgi-bin/musicu.fcg`
const MY_PAGE = 'fm.mooMyPage.mooMyPageServer'
const ID = /^[1-9]\d{0,15}$/
const PLAYLIST = /^https:\/\/doubanfm\.kuwo\.cn\/m\/playlist\.html\?id=([1-9]\d{0,15})$/

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function identifier(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const id = String(value)
  return ID.test(id) && Number.isSafeInteger(Number(id)) ? id : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function moduleData(value: unknown, name: string): Record<string, unknown> {
  const reply = object(value)
  const result = object(reply?.[name])
  const data = object(result?.data)
  if (reply?.code !== 0 || result?.code !== 0 || !data) throw new Error('Douban FM rejected the playlist request')
  return data
}

function playlist(id: string, title: string): ParsedFeedItem {
  return { id, title, url: `${SITE}/m/playlist.html?id=${id}` }
}

function rpc(module: string, method: string, param: Record<string, unknown>) {
  return { module, method, param }
}

function requestBody(operations: Record<string, ReturnType<typeof rpc>>): string {
  return JSON.stringify({ comm: { format: 'json', ct: '111', cv: '2030001', tmeAppID: 'fm' }, ...operations })
}

/** The selected Douban FM account's first page of published playlists. */
export const doubanFmCreator: readonly [string, FeedInputAdapter] = [SOURCE, {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: ORIGIN, maxRequests: 1,
  resolve(input, flow) {
    if (flow !== 'F5') return undefined
    const value = input.trim()
    let actor = identifier(value)
    if (!actor) {
      const url = URL.parse(value)
      if (url?.origin !== SITE || url.username || url.password || url.hash || url.pathname !== '/m/user.html'
        || url.searchParams.size !== 2 || url.searchParams.get('idType') !== '1') return undefined
      actor = identifier(url.searchParams.get('id'))
    }
    return actor ? new URL(`${API}?uin=${actor}`) : undefined
  },
  async readFixed(url, fetcher) {
    const actor = identifier(url.searchParams.get('uin'))
    if (!actor || url.href !== `${API}?uin=${actor}`) throw new Error('Invalid Douban FM creator')
    // These two modules also supply the profile and playlist tab in the publisher's web client.
    const response = await fetcher(API, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: requestBody({
        info: rpc(MY_PAGE, 'GuestBasicInfo', { id: actor, idType: 1 }),
        playlist: rpc('fm.mooReadPlayListAssets.MooReadPlayListAssetsServer', 'ReadPlayListAssets', {
          uin: Number(actor), tabType: 0, startIndex: 0,
        }),
      }),
    })
    if (!response.ok) throw new Error(`Douban FM returned HTTP ${response.status}`)
    const payload: unknown = await response.json()
    const info = moduleData(payload, 'info'), data = moduleData(payload, 'playlist')
    if (identifier(info.uin) !== actor || !Array.isArray(data.plOverview)) throw new Error('Douban FM returned a different creator')
    const seen = new Set<string>()
    const items: ParsedFeedItem[] = []
    for (const raw of data.plOverview) {
      const row = object(raw)
      const id = identifier(row?.id), title = text(row?.title), owner = identifier(row?.createUin)
      if (!id || !title || !owner || seen.has(id)) throw new Error('Invalid Douban FM creator playlist')
      seen.add(id)
      if (owner !== actor) continue
      const stamp = row?.timestamp
      const publishedAt = typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 0 && stamp < 10_000_000_000
        ? new Date(stamp * 1000).toISOString() : undefined
      const summary = text(row?.subTitle)
      items.push({ ...playlist(id, title), ...(publishedAt && { publishedAt }), ...(summary && { summary }) })
    }
    return items
  },
}]

/** Native description of the matching public playlist. */
export const doubanFmPlaylistDetail: NativeFeedDetailRoute = {
  sourceName: SOURCE, coverage: 'summary',
  resolve(item, flow) {
    return (flow === 'F5' || flow === 'F4') && item.url && PLAYLIST.exec(item.url)?.[1] === item.id
      && identifier(item.id) ? new URL(API) : undefined
  },
  postJson(item) {
    return requestBody({ detail: rpc('fm.mooDetailPage.MooPlaylistDetailSvr', 'QueryPlaylistDetailEx', { id: Number(item.id), lastIndex: 0 }) })
  },
  parse(body, item) {
    const data = moduleData(JSON.parse(body), 'detail')
    const header = object(object(data.songlist)?.header)
    if (identifier(header?.id) !== item.id || header?.status !== 0) return undefined
    const description = text(header.desc)
    return description ? { format: 'text', text: description } : undefined
  },
}
