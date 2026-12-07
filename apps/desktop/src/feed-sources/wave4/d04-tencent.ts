/** The signed-in subscriptions and following stream from Tencent Cloud's developer community. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { date, decimal, record, text } from './d01-transport.ts'

const origin = 'https://developer.cloud.tencent.com'
const followingPage = `${origin}/?tab=follow`
const followingPageSize = 10

async function request(fetcher: typeof fetch, path: string, body: object): Promise<Record<string, unknown>> {
  const response = await fetcher(`${origin}${path}`, {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Tencent Cloud following returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (payload.code === 401 || payload.code === 403) throw new FeedAuthRequiredError()
  return payload
}

async function readPage(fetcher: typeof fetch, page: number) {
  const { list, total } = await request(fetcher, '/api/home/article-list', { page, pagesize: followingPageSize, classifyId: 0, type: 'follow' })
  if (!Array.isArray(list) || typeof total !== 'number' || !Number.isSafeInteger(total) || total < list.length
    || list.length > followingPageSize || (!list.length && total > 0)) throw new Error('Invalid Tencent Cloud following list')
  const items = list.map((value): ParsedFeedItem => {
    const row = record(value)
    const id = decimal(row.articleId)
    const title = text(row.title)
    if (!id || id.length > 12 || !title || row.status !== 2) throw new Error('Invalid Tencent Cloud following article')
    const summary = text(row.summary)
    const publishedAt = date(row.createTime, 1_000)
    return { id, title, url: `https://cloud.tencent.com/developer/article/${id}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
  })
  return { total, items }
}

const readFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Tencent Cloud following requires an isolated browser')
  const landed = await page.evaluate(() => location.origin)
  if (landed !== origin) throw new FeedAuthRequiredError()
  const session = await request(sessionFetch, '/api/user/session', {})
  if (session.isLogined !== true || session.isQCommunityLogined !== true || session.isDifferentUin === true) {
    throw new FeedAuthRequiredError()
  }
  const first = await readPage(sessionFetch, 1)
  const rows = first.total > followingPageSize ? [...first.items, ...(await readPage(sessionFetch, 2)).items] : first.items
  return [...new Map(rows.map(row => [row.id, row])).values()]
}

/** Require the community's logged-in session before reading its native follow tab. */
export const tencentCloudFollowing = defineFeedSource('腾讯云开发者社区', origin, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin, args: {},
    authCookies: { url: followingPage, names: [['qcommunity_session', 'skey', 'p_skey']] },
    networkOrigins: [origin], maxRequests: 3, read: readFollowing,
  },
}, { loginUrl: followingPage })
