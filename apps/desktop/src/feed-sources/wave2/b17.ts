/** Desktop session feeds for wave 2 group b17. */
import { createHash } from 'node:crypto'
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const YICHE_SECRET = '19DDD1FBDFF065D3A4DA777D2D7A81EC'
const YICHE_CID = '508'
const NEWS_PATH = /^\/[A-Za-z0-9/_.-]{1,160}$/
const FORUM_SLUG = /^[a-z0-9-]{1,40}$/
const CLOCK = /^20\d{2}-\d{2}-\d{2}(?: \d{2}:\d{2}:\d{2})?$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function digits(value: unknown, max: number): string | undefined {
  const raw = typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : text(value)
  if (!raw || raw.length > max || !/^[1-9]\d*$/.test(raw)) return undefined
  return raw
}

function yicheDay(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

function yicheHeaders(param: string): Record<string, string> {
  const timestamp = String(Date.now())
  const sign = createHash('md5').update(`cid=${YICHE_CID}&param=${param}${YICHE_SECRET}${timestamp}`).digest('hex')
  return {
    accept: 'application/json',
    'x-platform': 'pc',
    'x-timestamp': timestamp,
    cid: YICHE_CID,
    'x-sign': sign,
    'x-user-guid': 'bbf83b6180c92a4c7486913f08f79fd7',
    'x-city-id': '201',
    referer: 'https://www.yiche.com/',
  }
}

async function readYiche(
  path: string,
  data: Readonly<Record<string,
  string | number>>,
  fetch: typeof globalThis.fetch,
): Promise<Record<string, unknown>> {
  const param = JSON.stringify(data)
  const url = new URL(path, 'https://mapi.yiche.com')
  url.searchParams.set('cid', YICHE_CID)
  url.searchParams.set('param', param)
  const response = await fetch(url, { headers: yicheHeaders(param) })
  if (!response.ok) throw new Error('Invalid Yiche feed')
  const payload = record(JSON.parse(await response.text()))
  if (!payload || (payload.status !== '1' && payload.status !== 1)) throw new Error('Invalid Yiche feed')
  return payload
}

function yicheArticle(value: unknown): Record<string, string>[] {
  const item = record(value)
  const id = digits(item?.id, 12)
  const title = text(item?.title)
  const type = item?.type
  if (!item || !id || !title || (type !== 20 && type !== 21 && type !== 23 && type !== 2 && type !== 4)) return []
  const path = text(item.newsUrl)
  const url = type === 2 || type === 4
    ? `https://vc.yiche.com/vplay/${id}.html`
    : path && NEWS_PATH.test(path) && !path.includes('..') ? `https://news.yiche.com${path}` : undefined
  if (!url) return []
  const publishedAt = text(item.publishTime)
  return [{ id, title, url, ...(publishedAt && CLOCK.test(publishedAt) ? { publishedAt } : {}) }]
}

function yichePost(value: unknown): Record<string, string>[] {
  const item = record(value)
  const id = digits(item?.id, 12)
  const title = text(item?.title)
  const forum = text(item?.forumApp)
  const postType = item?.postType
  if (!item || !id || !title || !forum || !FORUM_SLUG.test(forum) || typeof postType !== 'number') return []
  const kind = postType === 2 ? 'ask' : postType === 3 ? 'play' : 'thread'
  const publishedAt = text(item.publishTime)
  return [{
    id, title, url: `https://baa.yiche.com/${forum}/${kind}-${id}.html`,
    ...(publishedAt && CLOCK.test(publishedAt) ? { publishedAt } : {}),
  }]
}

/** Vehicle review and automotive community commands. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('懂车帝', 'https://www.dongchedi.com', {
    F5: {
      site: 'dongchedi', name: 'koubei', authentication: 'anonymous', args: { limit: 15 },
      networkOrigins: ['https://www.dongchedi.com'],
      input: { kind: 'channel', argument: 'series_id', pattern: '[1-9][0-9]{0,8}' },
      fields: { id: 'rank', title: 'content', url: 'url' },
    },
  }),
  defineFeedSource('易车', 'https://hao.yiche.com', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://mapi.yiche.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: async ({ fetch }) => {
        const day = yicheDay()
        const payload = await readYiche('/web_api/information_api/api/v1/news_article/index_articles', {
          weight: 1, adTime: day, adCigdcid: '', advertPage: '',
        }, fetch)
        if (!Array.isArray(payload.data)) throw new Error('Invalid Yiche articles')
        return payload.data.flatMap(yicheArticle)
      },
    },
    F3: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://mapi.yiche.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: async ({ fetch }) => {
        const payload = await readYiche('/web_api/web_forum/api/web/post/home_page_post_flow_list', { pageIndex: 1, pageSize: 20 }, fetch)
        const list = record(payload.data)?.list
        if (!Array.isArray(list)) throw new Error('Invalid Yiche forum')
        return list.flatMap(yichePost)
      },
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://mapi.yiche.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: async ({ fetch }) => {
        const payload = await readYiche('/web_api/information_api/api/v1/news_article/articles_flow_ranking', {
          adTime: yicheDay(), adCigdcid: '',
        }, fetch)
        if (!Array.isArray(payload.data)) throw new Error('Invalid Yiche articles')
        return payload.data.flatMap(yicheArticle)
      },
    },
  }),
]
