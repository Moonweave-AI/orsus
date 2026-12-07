/** Read the native first page of Kugou TOP500, retaining the chart's date and order. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { parse } from 'parse5'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, classText, element, elements, hasClass, text } from '../wave4/d11-html.ts'

const ORIGIN = 'https://www.kugou.com'
const NAME = '酷狗TOP500'
const SONG = /^https:\/\/www\.kugou\.com\/mixsong\/([a-z0-9]{1,16})\.html$/

function parseRanking(body: string): readonly ParsedFeedItem[] {
  const page = parse(body)
  const header = element(page, node => attribute(node, 'id') === 'pc_temp_title')
  const heading = header && element(header, node => node.tagName === 'h3')
  const update = header && classText(header, 'rank_update')
  const list = element(page, node => hasClass(node, 'pc_temp_songlist'))
  if (!heading || text(heading) !== NAME || !update || !/^20\d{2}-\d{2}-\d{2} 更新$/.test(update) || !list) {
    throw new Error('Kugou did not return the TOP500 chart')
  }
  const items: ParsedFeedItem[] = []
  const seen = new Set<string>()
  for (const row of elements(list)) {
    if (row.tagName !== 'li') continue
    const link = element(row, node => node.tagName === 'a' && hasClass(node, 'pc_temp_songname'))
    const url = link && attribute(link, 'href')
    const id = url && SONG.exec(url)?.[1]
    const title = link && attribute(link, 'title')?.trim()
    const position = classText(row, 'pc_temp_num')
    if (!id || !url || !title || id !== attribute(row, 'data-eid') || seen.has(id)
      || position !== String(items.length + 1) || attribute(row, 'data-index') !== String(items.length)) {
      throw new Error('Kugou returned an invalid ranked song')
    }
    seen.add(id)
    items.push({ id, title, url, summary: `${NAME} · #${position} · ${update}` })
  }
  if (!items.length) throw new Error('Kugou returned no ranked songs')
  return items
}

/** Native page one, rather than the retired mobile JSON response or a complete 500-song export. */
export const kugouTop500Route: FeedRoute = {
  sourceName: '酷狗音乐', flow: 'F4', url: `${ORIGIN}/yy/rank/home/1-8888.html`,
  userAgent: DEFAULT_USER_AGENT, parse: parseRanking,
}

/** Native track metadata for the exact encoded song retained from the chart; it does not expose audio or lyrics. */
export const kugouTop500Detail: NativeFeedDetailRoute = {
  sourceName: '酷狗音乐', coverage: 'summary', userAgent: DEFAULT_USER_AGENT, accept: 'text/html',
  resolve(item, flow) {
    return flow === 'F4' && item.url && SONG.exec(item.url)?.[1] === item.id ? new URL(item.url) : undefined
  },
  parse(body, item) {
    if (!item.url || SONG.exec(item.url)?.[1] !== item.id) return undefined
    const json = /\bvar dataFromSmarty\s*=\s*(\[[^\r\n]*?\])\s*,\s*\/\//.exec(body)?.[1]
    if (!json) return undefined
    const rows: unknown = JSON.parse(json)
    if (!Array.isArray(rows) || rows.length !== 1) return undefined
    const value: unknown = rows[0]
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const row = Object.fromEntries(Object.entries(value))
    const title = typeof row.song_name === 'string' ? row.song_name.trim() : ''
    const artist = typeof row.author_name === 'string' ? row.author_name.trim() : ''
    if (row.encode_album_audio_id !== item.id || typeof row.mixsongid !== 'number' || !Number.isSafeInteger(row.mixsongid)
      || row.mixsongid <= 0 || !title || !artist) return undefined
    const page = parse(body)
    const albumRow = element(page, node => node.tagName === 'p' && hasClass(node, 'albumName'))
    const albumLink = albumRow && element(albumRow, node => node.tagName === 'a')
    const album = albumLink && text(albumLink)
    const duration = typeof row.timelength === 'number' && Number.isSafeInteger(row.timelength) && row.timelength > 0
      ? Math.round(row.timelength / 1000) : undefined
    return { format: 'text', text: [title, `歌手：${artist}`, ...(album ? [`专辑：${album}`] : []),
      ...(duration ? [`时长：${duration} 秒`] : [])].join('\n') }
  },
}
