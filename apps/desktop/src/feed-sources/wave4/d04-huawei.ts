/** Huawei Cloud developer blog posts from the signed-in following tabs. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, record, text } from './d01-transport.ts'

const origin = 'https://bbs.huaweicloud.com'
const dataOrigin = 'https://devdata.huaweicloud.com'
const authOrigin = 'https://auth.huaweicloud.com'
const blogPage = `${origin}/blogs`
const loginUrl = new URL('/authui/login', authOrigin)
const loginCallback = new URL('/index/login', dataOrigin)
loginCallback.searchParams.set('forwardUrl', blogPage)
loginUrl.search = new URLSearchParams({ service: loginCallback.href, locale: 'zh-cn' }).toString()

const followingPath = '/rest/cbc/ecocommunity/community'
const followedLists = [
  { path: 'get-my-follower-blog-list', filter: 'user_id' },
  { path: 'get-my-attend-tag-blogs', filter: 'tag_id' },
] as const

async function account(fetcher: typeof fetch): Promise<string> {
  const url = `${dataOrigin}/rest/developer/fwdu/rest/developer/user/hdcommunityservice/v1/member/get-personal-info`
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Huawei Cloud community returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const id = decimal(payload.id)
  if (!id || payload.error_code === 'HD.92010003') throw new FeedAuthRequiredError()
  return id
}

function decode(value: string | undefined): string {
  return text(value?.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>').replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&'))
}

function parseFollowing(html: string) {
  if (/<div class="no-data-box no-blogs-data\s+no-focus-data"/.test(html)) return { items: [], end: true }
  const end = /<div class="norecommend-blog-block blog-page-block" data-islastpage="([01])"/i.exec(html)?.[1]
  if (end === undefined) throw new Error('Invalid Huawei Cloud following list')
  const items = html.split('class="blogs-item"').slice(1).map((card): ParsedFeedItem => {
    const titleLink = /<a\b[^>]*class="blogs-title\b[^"]*"[^>]*>/.exec(card)?.[0]
    const id = titleLink && /\bhref="\/blogs\/([1-9][0-9]{0,11})"/.exec(titleLink)?.[1]
    const title = decode(titleLink && /\btitle="([^"]*)"/.exec(titleLink)?.[1])
    if (!id || !title) throw new Error('Invalid Huawei Cloud followed blog')
    const summary = decode(/class="blogs-intro\b[^"]*"\s+title="([^"]*)"/.exec(card)?.[1])
    const localDate = /class="blogs-create-time">([0-9]{4})\/([0-9]{2})\/([0-9]{2})</.exec(card)
    const publishedAt = localDate?.slice(1).join('-')
    return { id, title, url: `${origin}/blogs/${id}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
  })
  if (!items.length || items.length > 15) throw new Error('Invalid Huawei Cloud following rows')
  return { items, end: end === '1' }
}

async function listPage(fetcher: typeof fetch, list: (typeof followedLists)[number], page: number) {
  const url = new URL(`${followingPath}/${list.path}`, origin)
  url.search = new URLSearchParams({ page_no: String(page), page_size: '15', [list.filter]: '' }).toString()
  const response = await fetcher(url, { headers: { accept: 'text/html' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Huawei Cloud following returned HTTP ${response.status}`)
  return parseFollowing(await response.text())
}

const readFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Huawei Cloud following requires an isolated browser')
  if (await page.evaluate(() => location.origin) !== origin) throw new FeedAuthRequiredError()
  const user = await account(sessionFetch)
  const items = new Map<string, ParsedFeedItem>()
  for (const list of followedLists) {
    const first = await listPage(sessionFetch, list, 1)
    const rows = first.end ? first.items : [...first.items, ...(await listPage(sessionFetch, list, 2)).items]
    for (const item of rows) if (!items.has(item.id)) items.set(item.id, item)
  }
  if (await account(sessionFetch) !== user) throw new FeedAuthRequiredError()
  return [...items.values()]
}

/** Read the user's followed authors and followed tags after verifying the community account. */
export const huaweiCloudFollowing = defineFeedSource('华为云开发者联盟', origin, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: blogPage, args: {},
    authCookies: { url: loginUrl.href, names: [['SSOTGC', 'SSOJTC']] },
    networkOrigins: [origin, dataOrigin], maxRequests: 6, read: readFollowing,
  },
}, { loginUrl: loginUrl.href })
