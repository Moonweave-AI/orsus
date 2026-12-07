/** Read authorized room history through the owner's existing Element session. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedCommand, type FeedPageActor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://app.element.io'
const APP = `${ORIGIN}/`
const SERVER = '[A-Za-z0-9][A-Za-z0-9.-]{0,252}'
const IDENTIFIER = '[A-Za-z0-9._=+/-]{1,255}'
const SELECTOR = `(?:!${IDENTIFIER}(?::${SERVER})?|#${IDENTIFIER}:${SERVER})`
const AUTHOR = `@[-A-Za-z0-9._=+/]{1,255}:${SERVER}`
const LIMIT = 20
const PAGE_LIMIT = 3

type MatrixFeedItem = ParsedFeedItem & { publishedAt: string }
type MatrixSearchBody = { search_categories: { room_events: {
  search_term: string
  order_by: 'recent'
  keys: ['content.body']
  filter: { rooms: string[]; types: string[]; limit: number }
} } }
type MatrixTimelineFilter = { getRoomTimelineFilterComponent(): { toJSON(): { senders?: string[]; types: string[] } } }

interface MatrixEvent {
  getId(): string | undefined
  getRoomId(): string | undefined
  getSender(): string | undefined
  getDecryptionPromise(): Promise<void> | null
  getClearContent(): unknown
  isRedacted(): boolean
  isEncrypted(): boolean
  isDecryptionFailure(): boolean
  getType(): string
}

interface MatrixTimelineSet {
  getTimelineForEvent(eventId: string): object | null
}

interface MatrixRoom {
  roomId: string
  findEventById(id: string): MatrixEvent | undefined
  getUnfilteredTimelineSet(): MatrixTimelineSet
  getThread(id: string): { timelineSet: MatrixTimelineSet } | null
}

interface MatrixClient {
  getUserId(): string | null
  getDeviceId(): string | null
  getHomeserverUrl(): string
  whoami(): Promise<{ user_id?: unknown; device_id?: unknown; is_guest?: unknown }>
  getJoinedRooms(): Promise<{ joined_rooms?: unknown }>
  getRoomIdForAlias(alias: string): Promise<{ room_id?: unknown }>
  getRoomSummary(room: string): Promise<{ room_id?: unknown; world_readable?: unknown; membership?: unknown } | undefined>
  getRoom(room: string): MatrixRoom | null
  getEventTimeline(timelineSet: MatrixTimelineSet, eventId: string): Promise<object | null>
  decryptEventIfNeeded(event: MatrixEvent): Promise<void>
  search(params: { body: MatrixSearchBody; next_batch?: string }): Promise<unknown>
  createMessagesRequest(room: string, from: string | null, limit: number, direction: 'b', filter?: MatrixTimelineFilter): Promise<{ chunk?: unknown; end?: unknown }>
}

async function readRoom(
  origin: string,
  resource: string | undefined,
  limit: number,
  pages: number,
  preview = false,
  author?: string,
  query?: string,
) {
  if (location.origin !== origin) return { actor: null }
  const currentClient = () => (window as Window & { mxMatrixClientPeg?: { get(): MatrixClient | null } }).mxMatrixClientPeg?.get()
  let client = currentClient()
  for (let attempt = 0; !client && attempt < 12 && !/^#\/(?:login|register|welcome)\b/.test(location.hash); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 150))
    if (location.origin !== origin) return { actor: null }
    client = currentClient()
  }
  if (!client) return { actor: null }
  const user = client.getUserId()
  const device = client.getDeviceId()
  const server = client.getHomeserverUrl()
  const homeserver = URL.parse(server)
  if (!user || !/^@[^\s:]{1,255}:[^\s/]{1,255}$/.test(user) || !device || device.length > 255
    || homeserver?.protocol !== 'https:' || homeserver.username || homeserver.password || homeserver.port
    || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/i.test(homeserver.hostname)
    || /\.(?:localhost|local)$/i.test(homeserver.hostname)) return { actor: null }
  const sameClient = () => location.origin === origin && currentClient() === client && client.getUserId() === user
    && client.getDeviceId() === device && client.getHomeserverUrl() === server
  const sameActor = async () => {
    try {
      const owner = await client.whoami()
      return sameClient() && owner.user_id === user && owner.is_guest !== true
        && (owner.device_id === undefined || owner.device_id === device)
    } catch (error) {
      if (typeof error === 'object' && error && 'httpStatus' in error && error.httpStatus === 401) return false
      throw new Error('Matrix account verification failed')
    }
  }
  if (!await sameActor()) return { actor: null }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([homeserver.href, user, device])))
  const actor = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  if (resource === undefined) return sameClient() ? { actor } : { actor: null }
  const validRoom = (id: unknown): id is string => typeof id === 'string'
    && /^![A-Za-z0-9._=+/-]{1,255}(?::[A-Za-z0-9][A-Za-z0-9.-]{0,252})?$/.test(id)
  const joinedRooms = async () => {
    const rooms = (await client.getJoinedRooms()).joined_rooms
    if (!Array.isArray(rooms) || !rooms.every(validRoom)) throw new Error('Invalid Matrix joined room list')
    return new Set(rooms)
  }
  if (!sameClient()) return { actor: null }
  const all = resource === 'joined'
  const roster = await joinedRooms()
  const selected = all ? [...roster].map(id => ({ id, selector: id })) : await Promise.all(resource.split('|').map(async (selector) => {
    const id = selector.startsWith('#') ? (await client.getRoomIdForAlias(selector)).room_id : selector
    if (!validRoom(id)) throw new Error('Invalid Matrix room ID')
    return { id, selector }
  }))
  if (new Set(selected.map(room => room.id)).size !== selected.length) throw new Error('Duplicate Matrix room selection')
  const accountChanged = new Error('Matrix account changed')
  const historyUnavailable = new Error('Matrix decrypted history unavailable')
  const verifyClient = () => {
    if (!sameClient()) throw accountChanged
  }
  const filter: MatrixTimelineFilter | undefined = author || all ? {
    getRoomTimelineFilterComponent: () => ({ toJSON: () => ({
      ...(author && { senders: [author] }), types: ['m.room.message', 'm.room.encrypted'],
    }) }),
  } : undefined
  const readHistory = async ({ id: roomId, selector }: typeof selected[number]) => {
    const isJoined = roster.has(roomId)
    const worldReadable = async () => {
      const summary = await client.getRoomSummary(selector)
      return summary?.room_id === roomId && summary.world_readable === true && summary.membership !== 'ban'
    }
    const checkAccess = isJoined || !preview ? async () => (await joinedRooms()).has(roomId) : worldReadable
    const accessError = () => new Error(isJoined || !preview ? 'The selected Matrix room is not joined' : 'The selected Matrix room does not allow public history')
    if (!isJoined && (!preview || !await worldReadable())) throw accessError()
    verifyClient()
    const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
    const seen = new Set<string>()
    const roomModel = isJoined ? client.getRoom(roomId) : null
    const project = async (raw: unknown): Promise<MatrixFeedItem | undefined> => {
      const value = record(raw)
      if (!value) return
      const { type, room_id: room, event_id: id, origin_server_ts: date, sender, unsigned } = value
      if ((room !== undefined && room !== roomId) || record(unsigned)?.redacted_because || value.state_key !== undefined
        || (author && sender !== author)
        || typeof id !== 'string' || !/^\$[A-Za-z0-9._=+/-]{1,255}(?::[A-Za-z0-9.-]{1,253})?$/.test(id)
        || typeof date !== 'number' || !Number.isSafeInteger(date) || date <= 0 || date > 8.64e15 || seen.has(id)) return
      seen.add(id)
      let content = record(value.content)
      if (type === 'm.room.encrypted' && isJoined) {
        if (typeof sender !== 'string' || !roomModel || roomModel.roomId !== roomId) throw historyUnavailable
        let event = roomModel.findEventById(id)
        if (!event) {
          const relation = record(content?.['m.relates_to'])
          const timelineSet = relation?.rel_type === 'm.thread'
            ? typeof relation.event_id === 'string' ? roomModel.getThread(relation.event_id)?.timelineSet : undefined
            : roomModel.getUnfilteredTimelineSet()
          if (!timelineSet) throw historyUnavailable
          verifyClient()
          if (!await checkAccess()) throw accessError()
          verifyClient()
          try {
            await client.getEventTimeline(timelineSet, id)
          } catch (error) {
            const status = record(error)?.httpStatus
            if (status === 401) throw accountChanged
            if (status === 403 || status === 404) throw historyUnavailable
            throw error
          }
          verifyClient()
          if (client.getRoom(roomId) !== roomModel || !timelineSet.getTimelineForEvent(id)) throw historyUnavailable
          event = roomModel.findEventById(id)
        }
        if (!event || !event.isEncrypted() || event.getId() !== id || event.getRoomId() !== roomId || event.getSender() !== sender) {
          throw historyUnavailable
        }
        if (event.isRedacted()) return
        const pending = event.getDecryptionPromise()
        if (pending) await pending
        else if (event.getType() === 'm.room.encrypted' && !event.isDecryptionFailure()) {
          verifyClient()
          await client.decryptEventIfNeeded(event)
        }
        verifyClient()
        if (client.getRoom(roomId) !== roomModel || roomModel.findEventById(id) !== event) throw historyUnavailable
        if (event.isRedacted()) return
        if (event.isDecryptionFailure() || event.getType() === 'm.room.encrypted') throw historyUnavailable
        if (event.getType() !== 'm.room.message') return
        content = record(event.getClearContent())
      } else if (type !== 'm.room.message') {
        return
      }
      if (!content || (content.msgtype !== 'm.text' && content.msgtype !== 'm.notice' && content.msgtype !== 'm.emote')
        || record(content['m.relates_to'])?.rel_type === 'm.replace' || typeof content.body !== 'string' || !content.body.trim()) return
      const bytes = new TextEncoder().encode(content.body)
      const text = new TextDecoder().decode(bytes.subarray(0, 8192), { stream: true })
      return { id, title: text.trim().replace(/\n[\s\S]*$/, '').slice(0, 512), publishedAt: new Date(date).toISOString(),
        url: `https://matrix.to/#/${encodeURIComponent(roomId)}/${encodeURIComponent(id)}`,
        content: { text, format: 'text', ...(bytes.length > 8192 && { truncated: true }) },
      }
    }
    const items: MatrixFeedItem[] = []
    const cursors = new Set<string>()
    let cursor: string | null = null
    for (let index = 0; filter || query || index < pages; index++) {
      verifyClient()
      if (index > 0 && !await checkAccess()) throw accessError()
      verifyClient()
      let page: { chunk?: unknown; end?: unknown }
      if (query) {
        const result = await client.search({
          body: { search_categories: { room_events: { search_term: query, order_by: 'recent', keys: ['content.body'],
            filter: { rooms: [roomId], types: ['m.room.message'], limit } } } },
          ...(cursor && { next_batch: cursor }),
        })
        const matches = record(record(record(result)?.search_categories)?.room_events)
        if (!matches || (matches.results !== undefined && (!Array.isArray(matches.results) || matches.results.length > limit))) {
          throw new Error('Invalid Matrix room search results')
        }
        page = { chunk: (matches.results ?? []).map((match) => {
          const event = record(record(match)?.result)
          if (event?.room_id !== roomId || event.type !== 'm.room.message') throw new Error('Matrix returned a mismatched room search result')
          return event
        }), end: matches.next_batch }
      } else {
        page = filter ? await client.createMessagesRequest(roomId, cursor, limit, 'b', filter)
          : await client.createMessagesRequest(roomId, cursor, limit, 'b')
      }
      if (!Array.isArray(page.chunk) || page.chunk.length > limit) throw new Error('Invalid Matrix room messages')
      verifyClient()
      for (const event of page.chunk) {
        const item = await project(event)
        if (item) items.push(item)
      }
      if (items.length >= limit || page.end === undefined) break
      if (typeof page.end !== 'string' || !page.end || page.end.length > 2048 || cursors.has(page.end)) {
        throw new Error('Invalid Matrix room history cursor')
      }
      cursor = page.end
      cursors.add(cursor)
    }
    verifyClient()
    if (!all && !await checkAccess()) throw accessError()
    return items
  }
  try {
    let items: MatrixFeedItem[] = []
    for (const room of selected) {
      const history = await readHistory(room)
      if (query) { items = history.slice(0, limit); break }
      const distinct = new Map([...items, ...history].map(item => [item.id, item]))
      items = [...distinct.values()].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.id.localeCompare(a.id)).slice(0, limit)
    }
    if (!await sameActor()) return { actor: null }
    if (all) {
      const latest = await joinedRooms()
      if (latest.size !== roster.size || [...latest].some(id => !roster.has(id))) throw new Error('Matrix joined rooms changed during collection')
    }
    verifyClient()
    return { actor, items }
  } catch (error) {
    if (error === accountChanged || !sameClient()) return { actor: null }
    if (error === historyUnavailable) return { actor, unavailable: true as const }
    throw error
  }
}

const authPage: FeedPageActor = {
  url: APP,
  async verifyActor(page) {
    const result = pageResult(await page.evaluate(readRoom, ORIGIN, undefined, LIMIT, PAGE_LIMIT))
    if (result?.actor === null) return null
    if (!result || (typeof result.actor !== 'string' || !/^[a-f0-9]{64}$/.test(result.actor))) throw new Error('Element account could not be verified')
    return result.actor
  },
}

function roomMessages(flow: 'F2' | 'F3' | 'F5'): FeedCommand {
  const pattern = flow === 'F2' ? `(?:joined|${SELECTOR}(?:\\|${SELECTOR}){0,2})`
    : flow === 'F5' ? `(?:joined\\|author/(${AUTHOR})|${SELECTOR}(?:\\|author/(${AUTHOR}))?)` : SELECTOR
  const resource = new RegExp(`^(${pattern})$`)
  return {
    driver: 'local', browser: true, authentication: 'required', origin: APP, authPage, args: { limit: LIMIT },
    input: { kind: 'community', argument: 'room', pattern }, parameters: [{ name: 'room', required: true }, { name: 'limit' }],
    async read({ page, args }) {
      if (!page) throw new Error('Matrix room reading requires Element')
      const match = typeof args.room === 'string' ? resource.exec(args.room) : null
      if (!match || match[0] !== args.room) throw new Error('Invalid Matrix room selection')
      const author = match[2] ?? match[3]
      const selection = author ? match[0].slice(0, -('|author/'.length + author.length)) : match[0]
      const limit = typeof args.limit === 'number' ? Math.min(LIMIT, Math.max(1, Math.trunc(args.limit))) : LIMIT
      const result = pageResult(await page.evaluate(readRoom, ORIGIN, selection, limit, PAGE_LIMIT, flow !== 'F2', author))
      if (result?.actor === null) throw new FeedAuthRequiredError()
      if (result?.unavailable) throw new FeedUnavailableError('Decrypted history is unavailable in the Element device timeline')
      if (!result || !Array.isArray(result.items)) throw new Error('Matrix room messages are unavailable')
      const items: readonly unknown[] = result.items
      return items
    },
  }
}

const searchPattern = `${SELECTOR}\\|[^\\x00-\\x1f|]{1,480}`
const searchRoom: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: APP, authPage, args: { limit: LIMIT },
  input: { kind: 'query', argument: 'query', pattern: searchPattern },
  parameters: [{ name: 'query', required: true }, { name: 'limit' }],
  async read({ page, args }) {
    const value = typeof args.query === 'string' ? args.query : ''
    const [room, terms] = value.split('|')
    if (!page || new RegExp(`^${searchPattern}$`).exec(value)?.[0] !== value || !room || !terms?.trim()) {
      throw new Error('Invalid Matrix room search')
    }
    const limit = typeof args.limit === 'number' ? Math.min(LIMIT, Math.max(1, Math.trunc(args.limit))) : LIMIT
    const result = pageResult(await page.evaluate(readRoom, ORIGIN, room, limit, PAGE_LIMIT, false, undefined, terms.trim()))
    if (result?.actor === null) throw new FeedAuthRequiredError()
    if (!result || !Array.isArray(result.items)) throw new Error('Matrix room search is unavailable')
    const items: readonly unknown[] = result.items
    return items
  },
}

/** Joined room updates and selected public history through a verified Element account. */
export const matrixRoomFeeds = [defineFeedSource('Matrix公开房间公告', ORIGIN, {
  F2: roomMessages('F2'), F3: roomMessages('F3'), F5: roomMessages('F5'),
}, { loginUrl: `${APP}#/login`, search: { flow: 'F3', command: searchRoom } })]

function pageResult(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
