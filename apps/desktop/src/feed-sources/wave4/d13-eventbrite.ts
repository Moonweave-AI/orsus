/** Eventbrite’s personalized and followed-organizer feeds in its isolated Web session. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.eventbrite.com'
const HOME = ORIGIN + '/'
const LOGIN = ORIGIN + '/login/?referrer=%2F'
const LIMIT = 20
const ORGANIZER = '(?:https://www\\.eventbrite\\.com/o/(?:[a-z0-9-]+-)?)?([1-9][0-9]{0,19})/?'
const ORGANIZER_INPUT = new RegExp(`^${ORGANIZER}$`)
type FeedSnapshot = { actor: string; items: ParsedFeedItem[] } | { actor: null }

async function readEventbritePage(origin: string, limit: number, organizer?: string): Promise<FeedSnapshot> {
  const signedOut = () => location.origin !== origin || /^\/(?:login|signin|signup)(?:\/|$)/.test(location.pathname)
  if (signedOut()) return { actor: null }
  const signal = AbortSignal.timeout(8_000)
  const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

  async function request(path: string, maxBytes: number, body?: string): Promise<Record<string, unknown> | null> {
    const response = await fetch(origin + path, { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal,
      headers: { accept: 'application/json', ...(body && { 'content-type': 'application/json' }) },
      ...(body && { method: 'POST', body }) })
    if (response.status === 401) {
      await response.body?.cancel()
      return null
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('Eventbrite account view is unavailable')
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let bytes = 0
    let text = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > maxBytes) throw new Error('Eventbrite account response is too large')
        text += decoder.decode(value, { stream: true })
      }
    } finally {
      await reader.cancel()
      reader.releaseLock()
    }
    const value = record(JSON.parse(text + decoder.decode()))
    if (!value) throw new Error('Invalid Eventbrite account response')
    return value
  }

  async function currentActor(): Promise<string | null> {
    const identity = await request('/home/api/user/id/', 64 * 1024)
    if (!identity || identity.id === '' || identity.id === null || signedOut()) return null
    const id = typeof identity.id === 'number' && Number.isSafeInteger(identity.id) ? String(identity.id) : identity.id
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('Eventbrite account response has no identity')
    return id
  }

  const before = await currentActor()
  if (!before) return { actor: null }
  const rows = new Map<string, ParsedFeedItem>()
  function addEvent(eventId: unknown, eventName: unknown, eventUrl: unknown, eventSummary: unknown, published?: unknown) {
    const id = typeof eventId === 'number' && Number.isSafeInteger(eventId) ? String(eventId) : eventId
    const title = typeof eventName === 'string' ? eventName.trim().slice(0, 512) : ''
    const url = typeof eventUrl === 'string' ? URL.parse(eventUrl) : null
    if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id) || !title || !url || url.origin !== origin
      || url.username || url.password || /^\/e\/[a-z0-9-]+-tickets-([1-9][0-9]{0,19})\/?$/.exec(url.pathname)?.[1] !== id
      || rows.has(id)) return
    const summary = typeof eventSummary === 'string' ? eventSummary.trim().slice(0, 512) : ''
    const stamp = typeof published === 'string' ? Date.parse(published) : Number.NaN
    rows.set(id, { id, title, url: origin + url.pathname, ...(summary && { summary }),
      ...(Number.isFinite(stamp) && { publishedAt: new Date(stamp).toISOString() }) })
  }
  if (organizer) {
    if (!/^[1-9][0-9]{0,19}$/.test(organizer)) throw new Error('Invalid Eventbrite organizer')
    const follow = await request(`/organizer-profile/api/organizers/${organizer}/follow-status/`, 64 * 1024)
    if (follow?.authenticated !== true) return { actor: null }
    const follower = typeof follow.userId === 'number' && Number.isSafeInteger(follow.userId) ? String(follow.userId) : follow.userId
    if (follower !== before) return { actor: null }
    if (typeof follow.followedByYou !== 'boolean') throw new Error('Eventbrite follow state is unavailable')
    if (follow.followedByYou) {
      const endpoint = `/api/v3/organizers/${organizer}/events/?status=live&order_by=start_desc`
      for (const index of [1, 2]) {
        const events = await request(index === 1 ? endpoint : endpoint + '&page=2', 1024 * 1024)
        const paging = record(events?.pagination)
        if (!Array.isArray(events?.events) || events.events.length > 50 || paging?.page_number !== index
          || typeof paging.has_more_items !== 'boolean') throw new Error('Eventbrite followed organizer events are unavailable')
        for (const value of events.events) {
          const event = record(value)
          if (event?.organizer_id !== organizer) throw new Error('Eventbrite event belongs to another organizer')
          if (event.listed !== true || event.status !== 'live' || event.is_locked === true
            || (event.privacy_setting != null && event.privacy_setting !== 'unlocked')) continue
          addEvent(event.id, record(event.name)?.text, event.url, event.summary, event.changed ?? event.published)
        }
        if (!paging.has_more_items) break
      }
    }
  } else if (limit) {
    if (location.pathname !== '/') throw new Error('Eventbrite For You page is unavailable')
    const history = (name: string) => (localStorage.getItem(name) ?? '').slice(0, 4096).split(',')
      .map(value => value.trim().toLowerCase().slice(0, 256)).filter(Boolean).slice(0, 10)
    const recommendation = await request('/home/api/search/recommendations/', 1024 * 1024,
      JSON.stringify({ recentSearches: history('search:autocomplete:history'), recentViews: history('user_recent_views') }))
    if (!recommendation) return { actor: null }
    const buckets = recommendation.buckets
    if (!Array.isArray(buckets) || buckets.length > 30) throw new Error('Eventbrite For You is unavailable')
    let hadEvents = false
    for (const value of buckets) {
      const bucket = record(value)
      if (!Array.isArray(bucket?.events) || bucket.events.length > 100) throw new Error('Eventbrite recommendation shelf is invalid')
      if (bucket.key === 'liked_events' || bucket.name === 'My liked events') continue
      hadEvents ||= bucket.events.length > 0
      for (const value of bucket.events) {
        const event = record(value)
        if (!event || event.isPromoted === true || event.isCancelled === true || event.isProtected === true) continue
        addEvent(event.id, event.name, event.url, event.summary)
        if (rows.size === limit) break
      }
      if (rows.size === limit) break
    }
    if (hadEvents && !rows.size) throw new Error('Eventbrite For You results did not identify readable events')
  }
  if (limit && before !== await currentActor()) return { actor: null }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(before))
  if (signedOut()) return { actor: null }
  const items = [...rows.values()]
  if (organizer) items.sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
  return { actor: Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join(''), items: items.slice(0, limit) }
}

const authPage: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    const data = pageResult(await page.evaluate(readEventbritePage, ORIGIN, 0))
    if (data?.actor === null) return null
    if (!data || (typeof data.actor !== 'string' || !/^[a-f0-9]{64}$/.test(data.actor))) throw new Error('Eventbrite account is unavailable')
    return data.actor
  },
}

function eventbriteRead(followed: boolean): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'required', origin: HOME, authPage, args: { limit: LIMIT },
    ...(followed && { input: { kind: 'account' as const, argument: 'organizer', pattern: ORGANIZER } }),
    parameters: [{ name: 'limit' }, ...(followed ? [{ name: 'organizer', required: true }] : [])],
    async read({ page, args }) {
      if (!page) throw new Error('Eventbrite requires a connected browser')
      const resource = followed && typeof args.organizer === 'string' ? ORGANIZER_INPUT.exec(args.organizer)?.[1] : undefined
      if (followed && !resource) throw new Error('Invalid Eventbrite organizer selection')
      const limit = typeof args.limit === 'number' ? Math.min(args.limit, LIMIT) : LIMIT
      const data = pageResult(await page.evaluate(readEventbritePage, ORIGIN, limit, resource))
      if (data?.actor === null) throw new FeedAuthRequiredError()
      if (!data || !Array.isArray(data.items)) throw new Error('Eventbrite account feed is unavailable')
      const items: readonly unknown[] = data.items
      return items
    },
  }
}

/** Eventbrite's signed-in recommendations and events of one selected followed organizer. */
export const eventbriteAccountFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Eventbrite', ORIGIN, { F1: eventbriteRead(false), F2: eventbriteRead(true) }, { loginUrl: LOGIN }),
]

function pageResult(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
