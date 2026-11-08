/** Observe Skland's official signed browser requests for posts and article text. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { capture, date, decimal, list, record, text } from './d01-transport.ts'

const ORIGIN = 'https://www.skland.com'
const API = 'https://zonai.skland.com'
const CREDENTIAL = 'SK_OAUTH_CRED_KEY'
const ID = '[1-9][0-9]{0,19}'
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const ARTICLE = `https://www\\.skland\\.com/article\\?id=(${ID})`

interface Post {
  id: string
  title: string
  url: string
  summary?: string
  publishedAt?: string
}

function caption(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value.map(part => text(record(part).text) || text(record(part).content)).filter(Boolean).join('\n').trim()
}

function post(value: unknown): Post | undefined {
  const item = record(record(value).item)
  const id = decimal(item.id)
  const summary = caption(item.caption)
  const title = text(item.title) || summary.slice(0, 120)
  if (!id || !title) return undefined
  const publishedAt = date(item.publishedAtTs ?? item.createdAtTs, 1000)
  return { id, title, url: `${ORIGIN}/article?id=${id}`, ...(summary && { summary }), ...(publishedAt && { publishedAt }) }
}

function posts(data: Record<string, unknown>, author?: string): Post[] {
  const rows = list(data.list, 'Skland posts')
  const items = new Map<string, Post>()
  for (const row of rows) {
    if (author && decimal(record(record(row).user).id) !== author) throw new Error('Skland returned a different author')
    const item = post(row)
    if (item && !items.has(item.id)) items.set(item.id, item)
  }
  if (rows.length && !items.size) throw new Error('Skland returned no recognizable posts')
  return [...items.values()]
}

function input(value: unknown, pattern: string): string {
  if (typeof value !== 'string' || !new RegExp(`^(?:${pattern})$`).test(value)) throw new Error('Invalid Skland resource')
  return value
}

function pageUrl(path: string, params: Record<string, string>): string {
  const url = new URL(path, ORIGIN)
  url.search = new URLSearchParams(params).toString()
  return url.href
}

async function signedResponse(
  page: IPage | null, path: string, action: (page: IPage) => Promise<void>, matches?: (url: URL) => boolean,
): Promise<Record<string, unknown>> {
  const payload = await capture(page, { origin: API, path, method: 'GET', waitForAuthRetry: true, ...(matches && { matches }) }, action)
  if (payload.code === 10002) throw new FeedAuthRequiredError()
  if (payload.code !== 0) throw new Error('Skland rejected the read')
  return record(payload.data)
}

async function homeTab(page: IPage, label: '推荐' | '关注'): Promise<void> {
  await page.goto(`${ORIGIN}/`)
  await page.wait({ selector: '[class*="Navbar__CateItem"] .cate-name' })
  const selected = await page.evaluate(({ label, key, origin }) => {
    if (location.origin !== origin) return 'changed'
    if (!localStorage.getItem(key)) return 'guest'
    const target = [...document.querySelectorAll<HTMLElement>('[class*="Navbar__CateItem"] .cate-name')]
      .find(element => element.textContent.trim() === label)?.parentElement
    if (!target) return 'changed'
    target.click()
    return 'selected'
  }, { label, key: CREDENTIAL, origin: ORIGIN })
  if (selected === 'guest') throw new FeedAuthRequiredError()
  if (selected !== 'selected') throw new Error('Skland did not show the requested home tab')
}

const recommended: LocalFeedReader = async ({ page }) => posts(await signedResponse(page, '/web/v2/rec/index',
  target => homeTab(target, '推荐'), url => url.searchParams.get('gameId') === '0'))

const following: LocalFeedReader = async ({ page }) => posts(await signedResponse(page, '/web/v2/feed/index',
  target => homeTab(target, '关注')))

const topic: LocalFeedReader = async ({ page, args }) => {
  const id = input(args.input, ID)
  const data = await signedResponse(page, '/web/v2/tag/index', target => target.goto(pageUrl('/tag', { id })),
    url => url.searchParams.get('tagId') === id)
  if (decimal(record(data.tag).id) !== id) throw new Error('Skland returned a different topic')
  return posts(data)
}

const creator: LocalFeedReader = async ({ page, args }) => {
  const id = input(args.input, ID)
  return posts(await signedResponse(page, '/web/v2/user/items', target => target.goto(pageUrl('/profile', { id })),
    url => url.searchParams.get('userId') === id && url.searchParams.get('sortType') === '2'), id)
}

const search: LocalFeedReader = async ({ page, args }) => {
  const keyword = input(args.input, QUERY)
  return posts(await signedResponse(page, '/web/v2/search/item', target => target.goto(pageUrl('/search', { keyword })),
    url => url.searchParams.get('keyword') === keyword))
}

const detail: LocalFeedReader = async ({ page, args }) => {
  const url = input(args.input, ARTICLE)
  const id = new URL(url).searchParams.get('id')
  if (!id || !page) throw new Error('Skland article view is unavailable')
  const data = await signedResponse(page, '/web/v2/item', target => target.goto(url), target => target.searchParams.get('id') === id)
  const item = post(data)
  if (!item || item.id !== id) throw new Error('Skland returned a different article')
  if (!Object.keys(record(record(data.item).document)).length) {
    return [{ ...item, ...(item.summary && { content: { text: item.summary, format: 'text' } }) }]
  }
  await page.wait({ selector: '[class*="article__Document"]' })
  const content = await page.evaluate((expected) => {
    if (location.href !== expected) return ''
    return document.querySelector('[class*="article__ArticleWrapper"] [class*="article__Document"]')?.innerHTML.trim() ?? ''
  }, url)
  const bound = 60_000
  return [{ ...item, ...(content && { content: {
    text: content.slice(0, bound), format: 'html', ...(content.length > bound && { truncated: true }),
  } }) }]
}

const publicCommand = { driver: 'local', browser: true, authentication: 'anonymous', origin: ORIGIN,
  args: {}, fields: { publishedAt: 'publishedAt', summary: 'summary', content: 'content' },
} as const satisfies Omit<Extract<FeedCommand, { driver: 'local' }>, 'read'>

const session = {
  ...publicCommand, authentication: 'required', authStorage: { origin: ORIGIN, names: [CREDENTIAL] },
} as const

const selected = [{ name: 'input', required: true }] as const

/** Skland recommendations, following, selected topics and creators, and native article reads. */
export const sklandCommunityFeed = defineFeedSource('森空岛', ORIGIN, {
  F1: { ...session, read: recommended },
  F2: { ...session, read: following },
  F3: { ...publicCommand, read: topic, parameters: selected, input: { kind: 'community', argument: 'input', pattern: ID } },
  F5: { ...publicCommand, read: creator, parameters: selected, input: { kind: 'account', argument: 'input', pattern: ID } },
}, {
  loginUrl: `${ORIGIN}/`,
  search: { flow: 'F3', command: { ...publicCommand, read: search, parameters: selected,
    input: { kind: 'query', argument: 'input', pattern: QUERY } } },
  detail: { input: 'url', command: { ...publicCommand, read: detail, parameters: selected,
    input: { kind: 'url', argument: 'input', pattern: ARTICLE } } },
})
