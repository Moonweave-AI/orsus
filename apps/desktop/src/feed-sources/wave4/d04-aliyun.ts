/** Updates from authors and selected groups the connected Aliyun developer account follows. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, FeedUnavailableError, type FeedCommand } from '../../feed-descriptor.ts'
import { followedArticles } from './d04-followed-articles.ts'

const aliyun = 'https://developer.aliyun.com'
const accountEndpoint = '/developer/api/my/user/getUser'
const followsEndpoint = '/developer/api/profile/expert/getfollowList'
const articlesEndpoint = '/developer/api/article/listProfileArticles'
const activityEndpoint = '/developer/api/profile/listProfileDynamic'
const profileId = /^[a-z0-9]{8,32}$/
const articleId = /^[1-9]\d{0,12}$/
const followPageSize = 20
const groupSlug = '[a-z][a-z0-9_]{1,39}'
const groupInput = `(?:https://developer\\.aliyun\\.com/group/)?(${groupSlug})/?`
const groupSelection = new RegExp(`^${groupInput}$`)
const groupFollowButton = '#action-btns .btn-collect[data-action-code="aliyun-public-favorite"][data-bizcategory="developer-external-community-domain"]'

/** Aliyun's account sign-in with a return to the developer personal area. */
export const aliyunDeveloperLogin = `https://account.aliyun.com/login/login.htm?oauth_callback=${encodeURIComponent(`${aliyun}/my`)}`

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

async function readJson(fetcher: typeof fetch, path: string, params?: Record<string, string>): Promise<unknown> {
  const url = new URL(path, aliyun)
  if (params) url.search = new URLSearchParams(params).toString()
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Aliyun developer community returned HTTP ${response.status}`)
  const body = record(await response.json())
  if (String(body?.code) === '40001') throw new FeedAuthRequiredError()
  if (body?.success !== true || !Object.hasOwn(body, 'data')) throw new Error('Invalid Aliyun developer community response')
  return body.data
}

async function accountId(fetcher: typeof fetch): Promise<string> {
  const id = text(record(await readJson(fetcher, accountEndpoint))?.uccId)
  if (!id || !profileId.test(id)) throw new FeedAuthRequiredError()
  return id
}

async function followedAuthors(fetcher: typeof fetch, account: string): Promise<readonly string[]> {
  const authors = new Set<string>()
  let total: number | undefined
  for (let page = 1; ; page++) {
    const result = record(await readJson(fetcher, followsEndpoint, {
      uccId: account, pageNum: String(page), pageSize: String(followPageSize),
    }))
    const count = result?.total
    const list = result?.list
    // The API populates total but leaves its other PageInfo fields at their defaults.
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0
      || (total !== undefined && count !== total) || !Array.isArray(list)
      || list.length !== Math.min(followPageSize, count - authors.size)) {
      throw new Error('Incomplete Aliyun followed author list')
    }
    total = count
    for (const value of list) {
      const author = text(record(value)?.uccId)
      if (!author || !profileId.test(author) || authors.has(author)) throw new Error('Invalid Aliyun followed author')
      authors.add(author)
    }
    if (authors.size === total) return [...authors]
  }
}

function publishedArticles(value: unknown, author: string): readonly (ParsedFeedItem & { publishedAt: string })[] {
  if (!Array.isArray(value)) throw new Error('Invalid Aliyun author articles')
  const items: (ParsedFeedItem & { publishedAt: string })[] = []
  for (const raw of value) {
    const item = record(raw)
    if (!item || item.uccId !== author) throw new Error('Mismatched Aliyun author article')
    if (record(item.status)?.value !== 0) continue
    const id = text(item.articleId)
    const title = text(item.title)
    const date = text(item.createTime)
    const url = `${aliyun}/article/${id}`
    const timestamp = date && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(date) ? Date.parse(`${date.replace(' ', 'T')}+08:00`) : NaN
    if (!id || !articleId.test(id) || item.link !== url || !title || !Number.isFinite(timestamp)) throw new Error('Invalid Aliyun author article')
    const summary = text(item.intro)
    items.push({ id: `article:${id}`, title, url, publishedAt: new Date(timestamp).toISOString(), ...(summary && { summary }) })
  }
  return items
}

function publishedDiscussions(value: unknown, author: string): readonly (ParsedFeedItem & { publishedAt: string })[] {
  if (!Array.isArray(value)) throw new Error('Invalid Aliyun author activity')
  const items: (ParsedFeedItem & { publishedAt: string })[] = []
  for (const valueOfGroup of value) {
    const group = record(valueOfGroup)
    if (!Array.isArray(group?.list)) throw new Error('Invalid Aliyun author activity group')
    for (const row of group.list) {
      const item = record(row)
      if (item?.source !== 'ask') continue
      const question = String(item.id)
      const url = `${aliyun}/ask/${question}`
      const title = text(item.title)
      const date = text(item.gmtCreated)
      const time = date && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(date) ? Date.parse(`${date.replace(' ', 'T')}+08:00`) : NaN
      if (!articleId.test(question) || item.link !== url || !title || !Number.isFinite(time)) throw new Error('Invalid Aliyun author question')
      const publishedAt = new Date(time).toISOString()
      if (item.developerAnswer === null) {
        items.push({ id: `ask:${question}`, title, url, publishedAt })
      } else {
        const answer = record(item.developerAnswer)
        const id = String(answer?.id)
        if (!articleId.test(id) || String(answer?.questionId) !== question || answer?.uccId !== author) {
          throw new Error('Mismatched Aliyun author answer')
        }
        items.push({ id: `answer:${question}:${id}`, title, url, publishedAt })
      }
      if (items.length === 20) return items
    }
  }
  return items
}

async function readFollowedGroup(page: IPage | null, fetcher: typeof fetch | null | undefined, selection: string) {
  if (!page || !fetcher) throw new FeedAuthRequiredError()
  const slug = groupSelection.exec(selection)?.[1]
  if (!slug) throw new Error('Invalid Aliyun group')
  const account = await accountId(fetcher)
  const url = `${aliyun}/group/${slug}/`
  await page.goto(url)
  await page.wait({ selector: `${groupFollowButton} .action-pic` })
  const group = await page.evaluate(({ url, slug, buttonSelector }) => {
    const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
    const config: unknown = Reflect.get(globalThis, 'GLOBAL_CONFIG')
    if (!object(config)) return { status: 'wrong-group' }
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    const latest = document.querySelector('#community-detail .community-tabs-item.active')?.getAttribute('href')
    if (location.href !== url || canonical !== url || latest !== `/group/${slug}/`
      || config.exDomainCode !== slug || config.feedType !== 'all'
      || typeof config.domainId !== 'number' || !Number.isSafeInteger(config.domainId) || config.domainId < 1) return { status: 'wrong-group' }
    if (config.isLogin !== true) return { status: 'signed-out' }
    const buttons = [...document.querySelectorAll(buttonSelector)]
    const button = buttons[0]
    const icon = button?.querySelector('.action-pic')
    const follow = document.querySelector('#community-detail .community-folow-btn')
    if (buttons.length !== 1 || button?.getAttribute('data-object-id') !== String(config.domainId) || !icon || !follow) {
      return { status: 'unknown-follow' }
    }
    const isFollowed = follow.classList.contains('followed') && follow.textContent.trim() === '已关注'
    if (icon.classList.contains('action-collection-normalPic') && !isFollowed) return { status: 'not-followed' }
    if (!icon.classList.contains('action-collection-colorPic') || !isFollowed) return { status: 'unknown-follow' }
    const lists = [...document.querySelectorAll('#community-detail .community-detail-content .community-list')]
    if (!lists.length) return { status: 'unavailable' }
    return { status: 'ready', entries: lists.flatMap(list => [...list.querySelectorAll('.feed-item[data-id]')].map(row => ({
      id: row.getAttribute('data-id'),
      href: row.querySelector('a.feed-item-content-title')?.getAttribute('href'),
      title: row.querySelector('a.feed-item-content-title h3')?.textContent.trim(),
      summary: row.querySelector('.feed-item-content-desc')?.textContent.trim(),
    }))) }
  }, { url, slug, buttonSelector: groupFollowButton })
  if (group.status === 'signed-out' || await accountId(fetcher) !== account) throw new FeedAuthRequiredError()
  if (group.status === 'not-followed') throw new FeedUnavailableError('Selected Aliyun group is not followed')
  if (group.status !== 'ready' || !group.entries) throw new Error('Aliyun did not return the selected followed group feed')
  const items = new Map<string, ParsedFeedItem>()
  for (const row of group.entries) {
    const link = row.href ? URL.parse(row.href, aliyun) : null
    const match = link?.origin === aliyun && !link.username && !link.password && /^\/(article|ask)\/([1-9]\d{0,12})$/.exec(link.pathname)
    if (!match) continue
    if (match[2] !== row.id || !row.title) throw new Error('Invalid Aliyun group feed item')
    const id = `${match[1]}:${row.id}`
    if (!items.has(id)) items.set(id, { id, title: row.title, url: `${aliyun}${link.pathname}`, ...(row.summary && { summary: row.summary }) })
  }
  return [...items.values()]
}

const readFollowedAuthors = followedArticles({
  account: accountId, authors: followedAuthors,
  async articles(fetcher, author) {
    const [articles, activity] = await Promise.all([
      readJson(fetcher, articlesEndpoint, { uccId: author, pageNum: '1', pageSize: '20' }),
      readJson(fetcher, activityEndpoint, { uccId: author, pageNum: '1', pageSize: '20' }),
    ])
    return [...publishedArticles(articles, author), ...publishedDiscussions(activity, author)]
  },
})

/** Recent articles and Q&A from the full followed-author roster or an explicitly selected followed group. */
export const aliyunFollowing: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${aliyun}/`,
  input: { kind: 'community', argument: 'group', pattern: groupInput, optional: true },
  parameters: [{ name: 'group', required: false }],
  authCookies: { url: `${aliyun}${accountEndpoint}`, names: [['login_aliyunid_pk', 'login_apsaraid_pk']], verifyActor: accountId },
  networkOrigins: [aliyun], maxRequests: 256,
  read: context => typeof context.args.group === 'string'
    ? readFollowedGroup(context.page, context.sessionFetch, context.args.group)
    : readFollowedAuthors(context),
}
