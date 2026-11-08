/** Native topic hot lists from signed-in first-party news and finance clients. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { list, record, text } from '../wave4/d01-transport.ts'

const jike = 'https://web.okjike.com'
const api = 'https://api.ruguoapp.com'
const topicId = /^[a-f0-9]{24}$/
const username = /^[A-Za-z0-9_-]{1,80}$/

function selection(value: unknown): string {
  const raw = text(value)
  if (topicId.test(raw)) return raw
  const url = URL.parse(raw)
  const match = url && /^\/topic\/([a-f0-9]{24})\/selected$/.exec(url.pathname)
  if (!url || url.origin !== jike || url.username || url.password || url.search || url.hash || !match?.[1]) throw new Error('Invalid Jike hot topic selection')
  return match[1]
}

async function sessionHeaders(page: Pick<IPage, 'evaluate'>): Promise<Record<string, string> | null> {
  const credentials: unknown = await page.evaluate(() => location.origin === 'https://web.okjike.com'
    ? { token: localStorage.getItem('JK_ACCESS_TOKEN'), device: localStorage.getItem('JK_DEVICE_ID') } : null)
  if (credentials === null) return null
  const row = record(credentials)
  const token = text(row.token)
  const device = text(row.device)
  if (!token) return null
  if (!/^[\x21-\x7e]{1,4096}$/.test(token) || device && !/^[A-Za-z0-9_-]{1,128}$/.test(device)) throw new Error('Invalid Jike browser session')
  return { accept: 'application/json', 'content-type': 'application/json', 'x-jike-access-token': token,
    platform: 'web', ...(device && { 'x-jike-device-id': device }) }
}

async function json(fetcher: typeof fetch, url: URL, headers: Record<string, string>, body?: string): Promise<Record<string, unknown>> {
  const response = await fetcher(url, { method: body === undefined ? 'GET' : 'POST', credentials: 'include',
    redirect: 'error', headers, ...(body !== undefined && { body }) })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Jike returned HTTP ${response.status}`)
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Jike returned an unreadable response')
  const payload = record(await response.json())
  if (payload.success !== true) throw new Error('Jike rejected the selected hot list')
  return payload
}

const jikeActor: FeedPageActor = {
  url: `${jike}/explore`,
  startup: {
    url: `${api}/1.0/users/profile`, method: 'GET', verificationRequests: 1,
    actor(body) {
      const payload = record(body)
      const actor = text(record(payload.user).username)
      return payload.success === true && username.test(actor) ? actor : null
    },
  },
  async verifyActor(page, _startupActor, sessionFetch) {
    const headers = await sessionHeaders(page)
    if (!headers || !sessionFetch) return null
    const payload = await json(sessionFetch, new URL('/1.0/users/profile', api), headers)
    const actor = text(record(payload.user).username)
    if (!username.test(actor)) throw new Error('Jike account identity unavailable')
    return actor
  },
}

const readJikeHot: LocalFeedReader = async ({ page, args, actor, sessionFetch }) => {
  if (!page || !actor || !sessionFetch) throw new FeedAuthRequiredError()
  const selected = selection(args.topic)
  if (await jikeActor.verifyActor(page, undefined, sessionFetch) !== actor) throw new FeedAuthRequiredError()
  const headers = await sessionHeaders(page)
  if (!headers) throw new FeedAuthRequiredError()
  const detailUrl = new URL('/1.0/topics/getDetail', api)
  detailUrl.searchParams.set('id', selected)
  const topic = record((await json(sessionFetch, detailUrl, headers)).data)
  const name = text(topic.content)
  const tab = list(topic.tabs, 'Jike topic tabs').map(record).find(tab => tab.type === 'selected')
  if (topic.id !== selected || topic.type !== 'TOPIC' || topic.isValid !== true || topic.operateStatus !== 'ONLINE'
    || !name || tab?.name !== '热门') throw new Error('The selected Jike topic has no native hot tab')
  const payload = await json(sessionFetch, new URL('/1.0/topics/tabs/selected/feed', api), headers,
    JSON.stringify({ topicId: selected, limit: 20 }))
  const posts = list(payload.data, 'Jike hot posts')
  const seen = new Set<string>()
  const items = posts.flatMap((value) => {
    const post = record(value)
    const id = text(post.id)
    const content = text(post.content)
    if (post.type !== 'ORIGINAL_POST' || post.status !== 'NORMAL' || post.isSuppressed === true
      || record(post.topic).id !== selected || !topicId.test(id) || !content || seen.has(id)) return []
    seen.add(id)
    const title = content.split('\n')[0]?.slice(0, 200) || text(record(post.user).screenName)
    const time = Date.parse(text(post.createdAt))
    return [{ id, title, url: `${jike}/originalPost/${id}`, content,
      ...(Number.isFinite(time) && { publishedAt: new Date(time).toISOString() }), summary: `${name} · 热门 #${seen.size}` }]
  })
  if (!items.length) throw new Error('Jike native hot tab returned no readable posts')
  if (await jikeActor.verifyActor(page, undefined, sessionFetch) !== actor) throw new FeedAuthRequiredError()
  return items
}

/** Explicit topic selection reads its native 热门 tab in provider order, with no chronological fallback. */
export const wave7NewsFinanceFeeds = [defineFeedSource('即刻', jike, {
  F4: {
    driver: 'local', browser: true, authentication: 'required', origin: `${jike}/explore`, authPage: jikeActor,
    args: {}, networkOrigins: [api], maxRequests: 6,
    input: { kind: 'community', argument: 'topic', pattern: '(?:[a-f0-9]{24}|https://web\\.okjike\\.com/topic/[a-f0-9]{24}/selected)' },
    parameters: [{ name: 'topic', required: true }], fields: { content: 'content', contentFormat: 'text' }, read: readJikeHot,
  },
})]
