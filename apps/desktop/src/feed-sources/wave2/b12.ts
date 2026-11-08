/** Desktop session feeds for wave 2 group b12. */
import { createHash, randomUUID } from 'node:crypto'
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const COOLAPK_AGENT = 'Dalvik/2.1.0 (Linux; U; Android 10; Redmi K30 5G) +CoolMarket/11.0-2101202'
const COOLAPK_HEADLINE = 'https://api.coolapk.com/v6/page/dataList?url=%23%2ffeed%2fheadlineV8List%3ftype%3d0%2c5%2c9%2c8%2c12%2c10%2c11%2c13%26title%3d%E5%8E%86%E5%8F%B2%E5%A4%B4%E6%9D%A1%26page%3d1'
const COOLAPK_TOPIC = 'https://api.coolapk.com/v6/page/dataList?url=%23%2Ffeed%2FmultiTagFeedList%3FlistType%3Ddateline_desc%26tag=%E6%95%B0%E7%A0%81&title=%E6%9C%80%E6%96%B0%E5%8F%91%E5%B8%83&subTitle=&page=1'
const COOLAPK_HOT = 'https://api.coolapk.com/v6/page/dataList?url=%2Ffeed%2FstatList%3FcacheExpires%3D300%26statType%3Dday%26sortField%3Ddetailnum%26title%3D%E4%BB%8A%E6%97%A5%E7%83%AD%E9%97%A8&title=%E4%BB%8A%E6%97%A5%E7%83%AD%E9%97%A8&subTitle=&page=1'
const COOLAPK_LATEST = 'https://api.coolapk.com/v6/page/dataList?url=%23%2ffeed%2fdigestList%3ftype%3d0%2c5%2c12%2c10%2c11%2c13%2c8%2c9%26title%3d%E6%9C%80%E6%96%B0%E5%8A%A8%E6%80%81%26page%3d1'
const MIYOUSHE_GAME: Readonly<Record<string, string>> = {
  '1': 'bh3', '2': 'ys', '3': 'bh2', '4': 'wd', '5': 'dby', '6': 'sr', '8': 'zzz',
}
const feedFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function digits(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) return value
  return undefined
}

function plain(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return text || undefined
}

function unixTime(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return undefined
  const millis = value > 10_000_000_000 ? value : value * 1000
  const date = new Date(millis)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}

function coolapkToken(): string {
  const deviceId = randomUUID()
  const now = Math.round(Date.now() / 1000)
  const stamp = createHash('md5').update(String(now)).digest('hex')
  const source = `token://com.coolapk.market/c67ef5943784d09750dcfbb31020f0ab?${stamp}$${deviceId}&com.coolapk.market`
  const signed = createHash('md5').update(Buffer.from(source).toString('base64')).digest('hex')
  return `${signed}${deviceId}0x${now.toString(16)}`
}

async function coolapkJson(fetch: typeof globalThis.fetch, url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      'X-App-Id': 'com.coolapk.market',
      'X-App-Token': coolapkToken(),
      'X-Sdk-Int': '29',
      'X-Sdk-Locale': 'zh-CN',
      'X-App-Version': '11.0',
      'X-Api-Version': '11',
      'X-App-Code': '2101202',
      'User-Agent': COOLAPK_AGENT,
    },
  })
  if (!response.ok) throw new Error(`Coolapk feed returned HTTP ${response.status}`)
  const body = await response.text()
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid Coolapk feed')
    throw error
  }
}

function coolapkRows(payload: unknown, message: string): unknown[] {
  const data = record(payload)?.data
  if (!Array.isArray(data)) throw new Error(message)
  return data
}

function coolapkPosts(payload: unknown): Record<string, unknown>[] {
  const rows = coolapkRows(payload, 'Invalid Coolapk feed').flatMap((value): Record<string, unknown>[] => {
    const row = record(value)
    const id = digits(row?.id)
    const title = plain(row?.message_title) ?? plain(row?.message) ?? plain(row?.title)
    const path = typeof row?.url === 'string' ? row.url : ''
    const url = URL.parse(`https://www.coolapk.com${path}`)
    if (!row || row.entityType === 'card' || !id || !title || !url || !/^\/feed\/[0-9]+$/.test(url.pathname)) return []
    const publishedAt = unixTime(row.dateline)
    return [{ id, title, url: `https://www.coolapk.com${url.pathname}`, ...(publishedAt && { publishedAt }) }]
  })
  if (rows.length === 0) throw new Error('Invalid Coolapk feed')
  return rows
}

function coolapkFollows(payload: unknown): Record<string, unknown>[] {
  return coolapkRows(payload, 'Invalid Coolapk follows').flatMap((value): Record<string, unknown>[] => {
    const row = record(value)
    const id = digits(row?.fuid)
    const title = plain(row?.fusername)
    if (!id || !title) return []
    const publishedAt = unixTime(row?.dateline)
    return [{ id, title, url: `https://www.coolapk.com/u/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function coolapkFeed(url: string) {
  return {
    driver: 'local' as const,
    browser: false,
    args: {},
    networkOrigins: ['https://api.coolapk.com'],
    maxRequests: 1,
    fields: feedFields,
    read: async ({ fetch }: { fetch: typeof globalThis.fetch }) => coolapkPosts(await coolapkJson(fetch, url)),
  }
}

function miyousheList(payload: unknown): unknown[] {
  const root = record(payload)
  const text = root && typeof root.message === 'string' ? root.message : ''
  if (!root || root.retcode !== 0) {
    if (root?.retcode === -100 || /登录/.test(text)) throw new Error('Miyoushe login is required')
    throw new Error('Invalid Miyoushe feed')
  }
  const list = record(root.data)?.list
  if (!Array.isArray(list)) throw new Error('Invalid Miyoushe feed')
  return list
}

function miyoushePosts(payload: unknown): Record<string, unknown>[] {
  return miyousheList(payload).flatMap((value): Record<string, unknown>[] => {
    const post = record(record(value)?.post)
    const id = typeof post?.post_id === 'string' && /^[1-9][0-9]*$/.test(post.post_id) ? post.post_id : undefined
    const title = plain(post?.subject)
    const game = typeof post?.game_id === 'number' ? MIYOUSHE_GAME[String(post.game_id)] : undefined
    if (!id || !title || !game) return []
    const publishedAt = unixTime(post?.created_at)
    return [{ id, title, url: `https://www.miyoushe.com/${game}/article/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

async function miyousheTimeline(page: IPage | null): Promise<Record<string, unknown>[]> {
  if (!page) throw new Error('Miyoushe login is required')
  await page.goto('https://www.miyoushe.com/')
  return miyoushePosts(await page.fetchJson('https://bbs-api.miyoushe.com/painter/wapi/timeline/list?gids=2&page_size=20'))
}

async function miyousheFavourites(page: IPage | null): Promise<Record<string, unknown>[]> {
  if (!page) throw new Error('Miyoushe login is required')
  await page.goto('https://www.miyoushe.com/')
  const info = record(await page.fetchJson('https://bbs-api.miyoushe.com/user/wapi/getUserFullInfo'))
  const message = info && typeof info.message === 'string' ? info.message : ''
  const uid = digits(record(record(info?.data)?.user_info)?.uid)
  if (!info || info.retcode !== 0 || !uid || /登录/.test(message)) throw new Error('Miyoushe login is required')
  return miyoushePosts(await page.fetchJson(`https://bbs-api.miyoushe.com/post/wapi/userFavouritePost?size=20&uid=${uid}&offset=`))
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('前程无忧51job', 'https://we.51job.com', {
    F1: { site: '51job', name: 'hot', args: { sort: '综合', area: '全国', limit: 20 }, fields: { id: 'jobId', title: 'title', url: 'url', publishedAt: 'issueDate' } },
    F5: { site: '51job', name: 'hot', args: { sort: '最新', area: '全国', limit: 20 }, fields: { id: 'jobId', title: 'title', url: 'url', publishedAt: 'issueDate' } },
  }),
  defineFeedSource('幕布', 'https://mubu.com', {
    F5: { site: 'mubu', name: 'docs', args: {}, fields: { id: 'id', title: 'name', publishedAt: 'updated' } },
  }),
  defineFeedSource('1688', 'https://www.1688.com', {
    F1: { site: '1688', name: 'search', args: { query: '办公用品', limit: 20 }, fields: { id: 'offer_id', title: 'title', url: 'item_url' } },
  }),
  defineFeedSource('大众点评', 'https://www.dianping.com', {
    F1: { site: 'dianping', name: 'search', args: { keyword: '美食', city: '上海', limit: 20 }, fields: { id: 'shop_id', title: 'name', url: 'url' } },
    F3: { site: 'dianping', name: 'search', args: { keyword: '景点', city: '上海', limit: 20 }, fields: { id: 'shop_id', title: 'name', url: 'url' } },
  }),
  defineFeedSource('Booking.com', 'https://www.booking.com', {
    F1: {
      site: 'booking', name: 'search',
      args: { destination: '东京', checkin: '2027-01-15', checkout: '2027-01-17', lang: 'zh-cn', limit: 15 },
      fields: { id: 'slug', title: 'name', url: 'url' },
    },
  }),
  defineFeedSource('酷安', 'https://www.coolapk.com', {
    F1: coolapkFeed(COOLAPK_HEADLINE),
    F2: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://api.coolapk.com'], maxRequests: 1,
      parameters: [{ name: 'uid', required: true }],
      input: { kind: 'account', argument: 'uid', pattern: '[1-9][0-9]{0,11}' },
      fields: feedFields,
      read: async ({ args, fetch }) => {
        const uid = String(args.uid)
        if (!/^[1-9][0-9]{0,11}$/.test(uid)) throw new Error('Invalid Coolapk account')
        return coolapkFollows(await coolapkJson(fetch, `https://api.coolapk.com/v6/user/followList?uid=${uid}&page=1`))
      },
    },
    F3: coolapkFeed(COOLAPK_TOPIC),
    F4: coolapkFeed(COOLAPK_HOT),
    F5: coolapkFeed(COOLAPK_LATEST),
  }),
  defineFeedSource('米游社', 'https://www.miyoushe.com', {
    F2: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.miyoushe.com', 'https://bbs-api.miyoushe.com'], maxRequests: 1,
      fields: feedFields,
      read: ({ page }) => miyousheTimeline(page),
    },
    F6: {
      driver: 'local', browser: true, args: {}, networkOrigins: ['https://www.miyoushe.com', 'https://bbs-api.miyoushe.com'], maxRequests: 2,
      fields: feedFields,
      read: ({ page }) => miyousheFavourites(page),
    },
  }),
]
