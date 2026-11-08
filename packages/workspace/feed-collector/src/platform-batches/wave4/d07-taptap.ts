/** Public TapTap forum search and text of the selected original post. */
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { ParsedFeedItem } from '../../types.ts'

const ORIGIN = 'https://www.taptap.cn'
const CLIENT = 'V=1&PN=WebApp&VN=0.1.0&LANG=zh_CN&PLT=PC'
const MOMENT = /^https:\/\/www\.taptap\.cn\/moment\/([1-9]\d{0,19})$/
const GAME = /^https:\/\/www\.taptap\.cn\/app\/([1-9]\d{0,15})$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function endpoint(path: string, params: Record<string, string>): URL {
  const url = new URL(path, ORIGIN)
  url.search = new URLSearchParams({ ...params, 'X-UA': CLIENT }).toString()
  return url
}

function data(body: string): Record<string, unknown> | undefined {
  const payload = record(JSON.parse(body))
  return payload?.success === true ? record(payload.data) : undefined
}

function moment(raw: unknown): ParsedFeedItem | undefined {
  const row = record(raw)
  if (row?.type !== 'moment' || row.is_ad_moment === true) return undefined
  const post = record(row.moment)
  const id = text(post?.id_str)
  const sharing = record(post?.sharing)
  const summary = text(sharing?.description)
  const title = text(sharing?.title) ?? summary?.slice(0, 120)
  const link = text(sharing?.url)
  const url = link && URL.parse(link)
  if (!id || !/^[1-9]\d{0,19}$/.test(id) || !title || !url || url.origin !== ORIGIN
    || url.pathname !== `/moment/${id}` || url.username || url.password) return undefined
  const stamp = post?.publish_time || post?.created_time
  const publishedAt = typeof stamp === 'number' && Number.isSafeInteger(stamp) && stamp > 0 && stamp < 10_000_000_000
    ? new Date(stamp * 1000).toISOString() : undefined
  return { id, title, url: `${ORIGIN}/moment/${id}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

function postText(raw: unknown): string {
  const parts: string[] = []
  const remaining = [raw]
  while (remaining.length) {
    const node = record(remaining.pop())
    if (!node) continue
    if (Array.isArray(node.children)) {
      for (let i = node.children.length - 1; i >= 0; i--) remaining.push(node.children[i])
    } else if (typeof node.text === 'string') parts.push(node.text)
  }
  return parts.join('')
}

function detailTarget(item: ParsedFeedItem): { id: string; kind: 'app' | 'moment' } | undefined {
  if (!item.url) return undefined
  const game = GAME.exec(item.url)?.[1]
  if (game && (item.id === game || new RegExp(`^view:app:${game}:[1-9]\\d*$`).test(item.id))) {
    return { id: game, kind: 'app' }
  }
  const moment = MOMENT.exec(item.url)?.[1]
  if (moment && (item.id === moment || item.id === `saved:moment:${moment}` || new RegExp(`^view:moment:${moment}:[1-9]\\d*$`).test(item.id))) {
    return { id: moment, kind: 'moment' }
  }
}

/** Native search of TapTap's public forum posts. */
export const tapMomentSearch: NativeFeedSearchRoute = {
  sourceName: 'TapTap', flow: 'F3',
  resolve(query) {
    return endpoint('/webapiv2/topic-search/v2/by-keyword', { kw: query, from: '0', limit: '20' })
  },
  parse(body) {
    const list = data(body)?.list
    if (!Array.isArray(list)) throw new Error('TapTap returned an invalid forum search')
    const items = new Map<string, ParsedFeedItem>()
    for (const raw of list) {
      const post = moment(raw)
      if (post && !items.has(post.id)) items.set(post.id, post)
    }
    return [...items.values()]
  },
}

/** Read a matching public forum post or game description. */
export const tapMomentDetail: NativeFeedDetailRoute = {
  sourceName: 'TapTap',
  resolve(item) {
    const target = detailTarget(item)
    return target && endpoint(target.kind === 'app' ? '/webapiv2/app/v6/detail' : '/webapiv2/moment/v3/detail', { id: target.id })
  },
  parse(body, item) {
    const target = detailTarget(item)
    if (!target) return undefined
    const response = data(body)
    if (target.kind === 'app') {
      const app = record(response?.app)
      const content = text(record(app?.description)?.text)
      return app && String(app.id) === target.id && content ? { text: content, format: 'html' } : undefined
    }
    const post = record(response?.first_post)
    const nodes = record(post?.contents)?.json
    if (record(response?.moment)?.id_str !== target.id || post?.is_topic !== true || !Array.isArray(nodes)) return undefined
    const content = nodes.map(postText).filter(block => block.trim()).join('\n\n').trim()
    return content ? { text: content, format: 'text' } : undefined
  },
}
