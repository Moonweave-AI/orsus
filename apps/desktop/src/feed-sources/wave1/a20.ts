/** Desktop session feeds for wave 1 group a20. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { json } from '../wave4/d01-transport.ts'

const browserAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36'
const wechatPublisher = 'https://mp.weixin.qq.com'
const MEETUP = 'https://www.meetup.com'
const MEETUP_GQL = '/gql2'
const MEETUP_ACTOR = JSON.stringify({ query: 'query { self { id } }' })
const MEETUP_GROUPS = JSON.stringify({ query: `query {
  self { id memberships(first: 20) { edges { node {
    id name urlname link
    events(first: 3, status: ACTIVE) { edges { node { id title dateTime eventUrl status } } }
  } } } }
}` })

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function setCookies(headers: Headers): readonly string[] {
  return typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : []
}

function cookie(headers: Headers, name: string): string | undefined {
  for (const header of setCookies(headers)) {
    const pair = header.split(';', 1)[0] ?? ''
    const eq = pair.indexOf('=')
    if (eq > 0 && pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim()
  }
  return undefined
}

async function eventbriteEvents(
  fetch: typeof globalThis.fetch,
  search: Readonly<Record<string,
  string | boolean>>,
): Promise<Record<string, unknown>[]> {
  const home = await fetch('https://www.eventbrite.com/signin/', { headers: { accept: 'text/html', 'user-agent': browserAgent } })
  if (!home.ok) throw new Error(`Eventbrite returned HTTP ${home.status}`)
  const token = cookie(home.headers, 'csrftoken')
  const cookies = setCookies(home.headers).map(item => item.split(';', 1)[0]?.trim()).filter((item): item is string => !!item && item.includes('='))
  if (!token || cookies.length === 0) throw new Error('Invalid Eventbrite session')
  const response = await fetch('https://www.eventbrite.com/api/v3/destination/search/', {
    method: 'POST',
    headers: {
      accept: 'application/json', 'content-type': 'application/json', 'user-agent': browserAgent,
      origin: 'https://www.eventbrite.com', referer: 'https://www.eventbrite.com/', 'x-csrftoken': token, cookie: cookies.join('; '),
    },
    body: JSON.stringify({ event_search: { dates: 'current_future', page: 1, page_size: 20, dedup: true, ...search } }),
  })
  if (!response.ok) throw new Error(`Eventbrite returned HTTP ${response.status}`)
  const results = record(record(await response.json())?.events)?.results
  if (!Array.isArray(results)) throw new Error('Invalid Eventbrite search')
  return results.flatMap((value): Record<string, unknown>[] => {
    const event = record(value)
    const id = text(event?.id)
    const title = text(event?.name)
    const url = text(event?.url)
    if (!event || !id || !/^[0-9]+$/.test(id) || !title || !url || !/^https:\/\/www\.eventbrite\.[a-z.]+\/e\/[^/?#]+$/.test(url)) return []
    const publishedAt = text(event.published)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function eventbrite(search: Readonly<Record<string, string | boolean>>): FeedCommand {
  return {
    driver: 'local', browser: false, args: {}, networkOrigins: ['https://www.eventbrite.com'], maxRequests: 2,
    fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
    read: ({ fetch }) => eventbriteEvents(fetch, search),
  }
}

async function meetupSelf(sessionFetch: typeof fetch, body?: string): Promise<Record<string, unknown>> {
  const response = await sessionFetch(`${MEETUP}${MEETUP_GQL}`, {
    method: 'POST', ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body }),
  })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`Meetup returned HTTP ${response.status}`)
  const payload = record(await response.json())
  if (Array.isArray(payload?.errors) && payload.errors.length) throw new Error('Meetup rejected the query')
  const self = record(payload?.data)?.self
  if (self === null) throw new FeedAuthRequiredError()
  const actor = record(self)
  if (!actor || !/^[1-9]\d{0,19}$/.test(text(actor.id) ?? '')) throw new Error('Invalid Meetup account')
  return actor
}

async function meetupIdentity(sessionFetch: typeof fetch): Promise<string> {
  return String((await meetupSelf(sessionFetch)).id)
}

const meetupGroups: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Meetup groups require a browser session')
  const actor = await meetupSelf(sessionFetch, MEETUP_GROUPS)
  const edges = record(actor.memberships)?.edges
  if (!Array.isArray(edges)) throw new Error('Invalid Meetup memberships')
  const items = new Map<string, Record<string, unknown>>()
  for (const value of edges) {
    const node = record(record(value)?.node)
    const id = text(node?.id)
    const title = text(node?.name)
    const slug = text(node?.urlname) ?? /^https:\/\/www\.meetup\.com\/([a-z0-9-]+)\/?$/i.exec(text(node?.link) ?? '')?.[1]
    if (!id || !/^[1-9]\d{0,19}$/.test(id) || !title || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(slug)) continue
    items.set(id, { id, title, url: `${MEETUP}/${slug}/` })
    const events = record(node?.events)?.edges
    if (events === undefined || events === null) continue
    if (!Array.isArray(events)) throw new Error('Invalid Meetup group events')
    for (const value of events) {
      const event = record(record(value)?.node)
      if (event?.status !== 'ACTIVE') continue
      const eventId = text(event.id)
      const title = text(event.title)
      const url = URL.parse(text(event.eventUrl) ?? '')
      const dateTime = text(event.dateTime)
      const publishedAt = dateTime && Number.isFinite(Date.parse(dateTime)) ? new Date(dateTime).toISOString() : undefined
      if (!eventId || !/^[a-z0-9]{1,64}$/i.test(eventId) || !title || !publishedAt || url?.origin !== MEETUP
        || url.username || url.password || url.pathname.replace(/\/$/, '').toLowerCase() !== `/${slug}/events/${eventId}`.toLowerCase()) {
        throw new Error('Invalid Meetup group event')
      }
      items.set(`event:${eventId}`, { id: `event:${eventId}`, title, url: `${url.origin}${url.pathname}`, publishedAt })
    }
  }
  if ((await meetupSelf(sessionFetch, MEETUP_ACTOR)).id !== actor.id) throw new FeedAuthRequiredError()
  return [...items.values()]
}

function jsonValue(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`Invalid WeChat article list: ${error instanceof Error ? error.message : 'unreadable'}`)
  }
}

function wechatArticles(payload: unknown): Record<string, unknown>[] {
  const ret = record(record(payload)?.base_resp)?.ret
  if (ret === 200003) throw new FeedAuthRequiredError()
  if (ret !== undefined && ret !== 0) throw new Error('WeChat rejected the article list request')
  const pageText = record(payload)?.publish_page
  if (typeof pageText !== 'string') throw new Error('Invalid WeChat article list')
  const publishList = record(jsonValue(pageText))?.publish_list
  if (!Array.isArray(publishList)) throw new Error('Invalid WeChat article list')
  const rows = publishList.flatMap((value): Record<string, unknown>[] => {
    const infoText = text(record(value)?.publish_info)
    if (!infoText) return []
    let info: unknown
    try {
      info = JSON.parse(infoText)
    } catch (error) {
      // One broken publish entry does not invalidate the rest of the list.
      void error
      return []
    }
    const publication = record(info)
    const articles = publication?.appmsg_info ?? publication?.appmsgex
    if (!Array.isArray(articles)) return []
    return articles.flatMap((article): Record<string, unknown>[] => {
      const row = record(article)
      if (row?.is_deleted === true) return []
      const title = text(row?.title)
      const url = text(row?.content_url ?? row?.link)
      const id = text(row?.aid) ?? (typeof row?.appmsgid === 'number' || typeof row?.appmsgid === 'string' ? String(row.appmsgid) : undefined)
      if (!title || !id || !url || !/^https:\/\/mp\.weixin\.qq\.com\/s(?:\/[A-Za-z0-9_-]+|\?[A-Za-z0-9_&=%.-]+)\/?$/.test(url)) return []
      const timestamp = row?.create_time ?? record(publication?.sent_info)?.time
      const published = typeof timestamp === 'number' && Number.isFinite(timestamp) ? new Date(timestamp * 1000) : undefined
      const publishedAt = published && Number.isFinite(published.getTime()) ? published.toISOString() : undefined
      return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
    })
  })
  if (publishList.length && !rows.length) throw new Error('WeChat published list contained no identifiable articles')
  return rows
}

async function wechatToken(page: IPage): Promise<string> {
  await page.goto(wechatPublisher + '/')
  await page.wait(2)
  const href: unknown = await page.evaluate('window.location.href')
  const url = typeof href === 'string' && URL.canParse(href) ? new URL(href) : undefined
  const token = url?.searchParams.get('token')
  if (url?.origin !== wechatPublisher || url.pathname !== '/cgi-bin/home' || !token || !/^\d{1,20}$/.test(token)) {
    throw new FeedAuthRequiredError()
  }
  return token
}

const wechatList: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page) throw new Error('WeChat official account publications require a platform window')
  const token = await wechatToken(page)
  const params = new URLSearchParams({
    sub: 'list', search_field: 'null', begin: '0', count: '10', query: '', type: '101_1',
    free_publish_type: '1', sub_action: 'list_ex', token, lang: 'zh_CN', f: 'json', ajax: '1',
  })
  return wechatArticles(await json(sessionFetch, `${wechatPublisher}/cgi-bin/appmsgpublish?${params}`, 'WeChat published articles'))
}

const wechatFields = { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' } as const
const wechatQuery = { kind: 'query', argument: 'query', pattern: '[^\\s/\\\\](?:[^/\\\\]{0,38}[^\\s/\\\\])?' } as const

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Eventbrite', 'https://www.eventbrite.com', {
    F1: eventbrite({ online_events_only: true }),
    F4: eventbrite({}),
  }),
  defineFeedSource('Meetup', MEETUP, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', origin: MEETUP,
      authCookies: { url: MEETUP, names: ['MEETUP_MEMBER'], actorPostPath: MEETUP_GQL, actorPostBody: MEETUP_ACTOR, verifyActor: meetupIdentity },
      args: {}, networkOrigins: [MEETUP], maxRequests: 2,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: meetupGroups,
    },
  }, { loginUrl: `${MEETUP}/login/` }),
  defineFeedSource('微信公众号文章', 'https://weixin.sogou.com', {
    F2: { site: 'weixin', name: 'search', args: { limit: 10 }, input: wechatQuery, fields: { id: 'url', title: 'title', url: 'url', publishedAt: 'publish_time' } },
    F5: { site: 'weixin', name: 'search', args: { limit: 10 }, input: wechatQuery, fields: { id: 'url', title: 'title', url: 'url', publishedAt: 'publish_time' } },
  }),
  defineFeedSource('微信公众号订阅', wechatPublisher, {
    F5: {
      driver: 'local', browser: true, authentication: 'required',
      authCookies: { url: wechatPublisher, names: ['slave_sid', 'slave_user'] },
      args: {}, networkOrigins: [wechatPublisher], maxRequests: 1,
      fields: wechatFields,
      read: wechatList,
    },
  }),
]
