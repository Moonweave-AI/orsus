/** Public feeds for wave 1 group a20. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseDoubanMovies(body: string): readonly ParsedFeedItem[] {
  const subjects = record(JSON.parse(body))?.subjects
  if (!Array.isArray(subjects)) throw new Error('Invalid Douban movie recommendations')
  return subjects.flatMap((value): ParsedFeedItem[] => {
    const subject = record(value)
    const title = text(subject?.title)
    const url = text(subject?.url)
    const id = url && /^https:\/\/movie\.douban\.com\/subject\/(\d+)\/?$/.exec(url)?.[1]
    if (!subject || !title || !id) return []
    return [{ id, title, url: `https://movie.douban.com/subject/${id}/` }]
  })
}

function parseDoubanSelected(body: string): readonly ParsedFeedItem[] {
  const payload = record(JSON.parse(body))
  if (!payload) throw new Error('Invalid Douban feed')
  if (Array.isArray(payload.items)) return payload.items.flatMap(parseDoubanStatus)
  if (Array.isArray(payload.topics)) return payload.topics.flatMap(parseDoubanTopic)
  throw new Error('Invalid Douban feed')
}

function parseDoubanStatus(value: unknown): ParsedFeedItem[] {
  const status = record(record(value)?.status)
  const id = status && (typeof status.id === 'number' || typeof status.id === 'string') ? String(status.id) : ''
  const card = record(status?.card)
  const title = text(status?.text) ?? text(card?.title)
  const url = text(status?.url)
  if (!/^[0-9]+$/.test(id) || !title || status?.is_private === true || status?.is_status_ad === true || !url
    || !/^https:\/\/www\.douban\.com\/people\/[0-9]+\/status\/[0-9]+\/?(?:\?.*)?$/.test(url)) return []
  const publishedAt = text(status?.create_time)
  return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
}

function parseDoubanTopic(value: unknown): ParsedFeedItem[] {
  const topic = record(value)
  const id = topic && (typeof topic.id === 'number' || typeof topic.id === 'string') ? String(topic.id) : ''
  const title = text(topic?.title)
  if (!topic || topic.is_ad === true || !/^[0-9]+$/.test(id) || !title) return []
  const publishedAt = text(topic.create_time)
  return [{ id, title, url: `https://www.douban.com/group/topic/${id}/`, ...(publishedAt && { publishedAt }) }]
}

function parseMeetup(body: string, field: 'recommendedEvents' | 'eventSearch'): readonly ParsedFeedItem[] {
  const connection = record(record(record(JSON.parse(body))?.data)?.[field])
  if (!connection || !Array.isArray(connection.edges)) throw new Error('Invalid Meetup events')
  return connection.edges.flatMap((value): ParsedFeedItem[] => {
    const node = record(record(value)?.node)
    const id = text(node?.id)
    const title = text(node?.title)
    const url = text(node?.eventUrl)
    if (!node || !id || !/^[0-9]+$/.test(id) || !title || !url
      || !/^https:\/\/www\.meetup\.com\/[a-z0-9-]+\/events\/[0-9]+\/?$/.test(url)) return []
    const publishedAt = text(node.dateTime)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseConfluence(body: string): readonly ParsedFeedItem[] {
  const results = record(JSON.parse(body))?.results
  if (!Array.isArray(results)) throw new Error('Invalid Confluence search')
  return results.flatMap((value): ParsedFeedItem[] => {
    const result = record(value)
    const content = record(result?.content)
    const id = text(content?.id)
    const title = text(result?.title)
    const path = text(result?.url)
    if (!id || !/^[0-9]+$/.test(id) || !title || !path || !path.startsWith('/') || path.startsWith('//')) return []
    const stamp = result?.timestamp
    const publishedAt = text(result?.lastModified) ?? (typeof stamp === 'number' && Number.isFinite(stamp) ? new Date(stamp).toISOString() : undefined)
    return [{ id, title, url: `https://confluence.atlassian.com${path}`, ...(publishedAt && { publishedAt }) }]
  })
}

function parseEventbriteOrganizer(body: string): readonly ParsedFeedItem[] {
  const events = record(JSON.parse(body))?.events
  if (!Array.isArray(events)) throw new Error('Invalid Eventbrite organizer events')
  return events.flatMap((value): ParsedFeedItem[] => {
    const event = record(value)
    const name = record(event?.name)
    const start = record(event?.start)
    const id = text(event?.id)
    const title = text(name?.text)
    const url = text(event?.url)
    if (!id || !/^[0-9]+$/.test(id) || !title || !url || !/^https:\/\/www\.eventbrite\.[a-z.]+\/e\/[^/?#]+$/.test(url)) return []
    const publishedAt = text(start?.utc)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseTrello(body: string, actionBoard: string | undefined): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Trello feed')
  return payload.slice(0, 20).flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const id = text(row?.id)
    if (!row || !id || !/^[0-9a-f]{24}$/.test(id)) return []
    if (actionBoard) return parseTrelloAction(id, row, actionBoard)
    if (typeof row.type === 'string') return []
    const title = text(row.name)
    const url = text(row.url)
    if (!title || !url || !/^https:\/\/trello\.com\/[bc]\/[A-Za-z0-9]+(?:\/.*)?$/.test(url)) return []
    const publishedAt = text(row.dateLastActivity)
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseTrelloAction(id: string, row: Record<string, unknown>, selected: string): ParsedFeedItem[] {
  const data = record(row.data)
  const card = record(data?.card)
  const board = record(data?.board)
  const action = text(row.type)
  const title = text(card?.name)
  const shortLink = text(card?.shortLink)
  const publishedAt = text(row.date)
  if (board?.shortLink !== selected || !action || !trelloActionTypes.includes(action) || !title
    || !shortLink || !trelloBoard.test(shortLink) || !publishedAt || !Number.isFinite(Date.parse(publishedAt))) return []
  const comment = action === 'commentCard' ? text(data?.text) : undefined
  const summary = action === 'commentCard' ? 'Card comment' : action === 'createCard' ? 'Card created' : 'Card updated'
  return [{ id, title, url: `https://trello.com/c/${shortLink}`, publishedAt, summary,
    ...(comment && { content: { text: comment.slice(0, 8192), format: 'text', ...(comment.length > 8192 && { truncated: true }) } }),
  }]
}

function parseYuque(body: string): readonly ParsedFeedItem[] {
  const entries = record(JSON.parse(body))?.data
  if (!Array.isArray(entries)) throw new Error('Invalid Yuque feed')
  return entries.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const id = entry && typeof entry.id === 'number' ? String(entry.id) : ''
    if (!entry || !/^[1-9][0-9]{0,15}$/.test(id)) return []
    const docTitle = text(entry.title)
    const bookName = text(entry.name)
    const slug = text(entry.slug)
    const login = text(record(entry.user)?.login)
    const publishedAt = text(entry.updated_at)
    if (docTitle) return [{ id, title: docTitle, url: `https://www.yuque.com/go/doc/${id}`, ...(publishedAt && { publishedAt }) }]
    if (!bookName || !slug || !login || !/^[A-Za-z0-9_-]{1,80}$/.test(slug) || !/^[A-Za-z0-9_-]{1,80}$/.test(login)) return []
    return [{ id, title: bookName, url: `https://www.yuque.com/${login}/${slug}`, ...(publishedAt && { publishedAt }) }]
  })
}

const doubanId = /^[1-9][0-9]{0,15}$/
const numericId = /^[1-9][0-9]{1,18}$/
const trelloBoard = /^[A-Za-z0-9]{8}$/
const trelloActionTypes = ['createCard', 'commentCard', 'updateCard']
const meetupGroup = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: '豆瓣', flow: 'F1', url: 'https://movie.douban.com/j/search_subjects?type=movie&tag=%E7%83%AD%E9%97%A8&sort=recommend&page_limit=20&page_start=0', parse: parseDoubanMovies },
  {
    sourceName: 'Meetup', flow: 'F1', url: 'https://www.meetup.com/gql2',
    postJson: JSON.stringify({ query: 'query { recommendedEvents(filter: {lat: 40.7128, lon: -74.006, eventType: ONLINE}, first: 20, sort: {sortField: RELEVANCE}) { edges { node { id title eventUrl dateTime } } } }' }),
    parse: body => parseMeetup(body, 'recommendedEvents'),
  },
  {
    sourceName: 'Meetup', flow: 'F4', url: 'https://www.meetup.com/gql2',
    postJson: JSON.stringify({ query: 'query { recommendedEvents(filter: {lat: 40.7128, lon: -74.006}, first: 20, sort: {sortField: RELEVANCE}) { edges { node { id title eventUrl dateTime } } } }' }),
    parse: body => parseMeetup(body, 'recommendedEvents'),
  },
  {
    sourceName: 'Meetup', flow: 'F3', url: 'https://www.meetup.com/gql2',
    postJson: JSON.stringify({ query: 'query { eventSearch(filter: {query: "technology", lat: 40.7128, lon: -74.006}, first: 20, sort: {sortField: RELEVANCE}) { edges { node { id title eventUrl dateTime } } } }' }),
    parse: body => parseMeetup(body, 'eventSearch'),
  },
  { sourceName: 'Confluence页面动态', flow: 'F5', url: 'https://confluence.atlassian.com/rest/api/search?cql=type%3Dpage%20order%20by%20lastModified%20desc&limit=20', parse: parseConfluence },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['豆瓣', {
    input: 'account', flows: ['F2', 'F3'], format: 'json', fixedOrigin: 'https://m.douban.com',
    resolve(input, flow) {
      if (!doubanId.test(input)) return undefined
      if (flow === 'F2') return new URL(`https://m.douban.com/rexxar/api/v2/status/user_timeline/${input}?start=0&count=20`)
      if (flow === 'F3') return new URL(`https://m.douban.com/rexxar/api/v2/group/${input}/topics?start=0&count=20`)
      return undefined
    },
    parse: parseDoubanSelected,
  }],
  ['Meetup', {
    input: 'community', flows: ['F5'], format: 'xml', fixedOrigin: 'https://www.meetup.com',
    resolve(input, flow) {
      if (flow !== 'F5' || input.length > 80 || !meetupGroup.test(input)) return undefined
      return new URL(`https://www.meetup.com/${input}/events/rss/`)
    },
  }],
  ['Eventbrite', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://www.eventbrite.com',
    resolve(input, flow) {
      if (flow !== 'F5' || !numericId.test(input)) return undefined
      return new URL(`https://www.eventbrite.com/api/v3/organizers/${input}/events/?status=live&order_by=start_desc`)
    },
    parse: parseEventbriteOrganizer,
  }],
  ['Trello看板动态', {
    input: 'community', flows: ['F2', 'F3', 'F5'], format: 'json', fixedOrigin: 'https://trello.com',
    resolve(input, flow) {
      if ((flow === 'F2' || flow === 'F3' || flow === 'F5') && trelloBoard.test(input)) {
        const resource = flow === 'F3' ? 'cards?fields=id,name,url,dateLastActivity&limit=20'
          : `actions?filter=${trelloActionTypes.join(',')}&limit=20`
        return new URL(`https://trello.com/1/boards/${input}/${resource}`)
      }
      return undefined
    },
    async readFixed(url, fetcher) {
      const selected = /^\/1\/boards\/([A-Za-z0-9]{8})\/(cards|actions)$/.exec(url.pathname)
      if (!selected) throw new Error('Invalid Trello board')
      const response = await fetcher(url)
      if (!response.ok) throw new Error(`Trello returned HTTP ${response.status}`)
      return parseTrello(await response.text(), selected[2] === 'actions' ? selected[1] : undefined)
    },
  }],
  ['语雀知识库更新', {
    input: 'community', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://www.yuque.com',
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F5') || !numericId.test(input)) return undefined
      const path = flow === 'F2' ? `groups/${input}/books?limit=20&offset=0` : `docs?book_id=${input}&limit=20`
      return new URL(`https://www.yuque.com/api/${path}`)
    },
    parse: parseYuque,
  }],
])
