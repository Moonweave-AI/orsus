/** Desktop session feeds for wave 2 group b10. */
import { defineFeedSource, type FeedCommand, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { d02ZhihuAuth } from '../wave4/d02-zhihu.ts'

const SMZDM_RECOMMEND = 'https://post.smzdm.com/json_more/?tab_id=tuijian&p=1'
const SMZDM_SECTION = 'https://post.smzdm.com/json_more/?tab_id=196&p=1'
const SMZDM_HOT = 'https://post.smzdm.com/hot_json_more/?unit=day'
const SMZDM_POST = /^https:\/\/post\.smzdm\.com\/(?:talk\/)?p\/([a-z0-9]{8})\/$/

const smzdmHeaders = {
  accept: 'application/json, text/javascript, */*; q=0.01',
  referer: 'https://post.smzdm.com/',
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'x-requested-with': 'XMLHttpRequest',
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function readJson(body: string, message: string): unknown {
  try {
    return JSON.parse(body)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(message)
    throw error
  }
}

function parseSmzdmPosts(body: string): readonly { id: string; title: string; url: string; publishedAt?: string }[] {
  const payload = record(readJson(body, 'Invalid SMZDM posts'))
  if (payload?.error_code !== 0 || !Array.isArray(payload.data)) throw new Error('Invalid SMZDM posts')
  return payload.data.flatMap((value) => {
    const item = record(value)
    const id = item?.article_hash_id
    const title = item?.title
    const url = item?.article_url
    if (typeof id !== 'string' || !/^[a-z0-9]{8}$/.test(id) || typeof title !== 'string' || !title.trim() || typeof url !== 'string') return []
    if (SMZDM_POST.exec(url)?.[1] !== id) return []
    const published = item?.publish_time
    const publishedAt = typeof published === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(published) ? published : undefined
    return [{ id, title: title.trim(), url, ...(publishedAt && { publishedAt }) }]
  })
}

async function readSmzdm(url: string, fetch: typeof globalThis.fetch) {
  const response = await fetch(url, { headers: smzdmHeaders })
  if (!response.ok) throw new Error('Invalid SMZDM posts')
  return parseSmzdmPosts(await response.text())
}

function smzdm(url: string): FeedCommand {
  return {
    driver: 'local', browser: false, args: {}, networkOrigins: ['https://post.smzdm.com'], maxRequests: 1,
    fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
    read: async ({ fetch }) => readSmzdm(url, fetch),
  }
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('一亩三分地', 'https://www.1point3acres.com', {
    F5: {
      site: '1point3acres', name: 'latest', args: {},
      networkOrigins: ['https://www.1point3acres.com'], maxRequests: 1,
      fields: { id: 'tid', title: 'title', url: 'url', publishedAt: 'postTime' },
    },
  }),
  defineFeedSource('什么值得买社区', 'https://post.smzdm.com', {
    F1: smzdm(SMZDM_RECOMMEND),
    F3: smzdm(SMZDM_SECTION),
    F4: smzdm(SMZDM_HOT),
  }),
  defineFeedSource('知乎话题与圈子', 'https://www.zhihu.com', {
    F5: {
      site: 'zhihu', name: 'user-articles', args: {},
      authentication: 'required', authCookies: d02ZhihuAuth,
      input: { kind: 'account', argument: 'user', pattern: '[A-Za-z0-9_-]{1,50}' },
      fields: { title: 'title', url: 'url', publishedAt: 'created' },
    },
  }),
  defineFeedSource('微信读书', 'https://weread.qq.com', {
    F2: {
      site: 'weread', name: 'shelf', args: {},
      networkOrigins: ['https://i.weread.qq.com'], maxRequests: 1,
      fields: { id: 'bookId', title: 'title' },
    },
  }),
  defineFeedSource('Boss直聘', 'https://www.zhipin.com', {
    F1: { site: 'boss', name: 'search', args: {}, fields: { id: 'security_id', title: 'name', url: 'url' } },
  }),
  defineFeedSource('京东', 'https://www.jd.com', {
    F6: { site: 'jd', name: 'cart', args: {}, fields: { id: 'sku', title: 'title' } },
  }),
]
