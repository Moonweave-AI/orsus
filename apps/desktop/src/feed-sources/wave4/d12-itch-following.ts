/** Read itch.io activity from the current account's own My Feed. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://itch.io'
const PUBLIC = ORIGIN + '/feed'
const FOLLOWING = ORIGIN + '/my-followings'
const FEED = ORIGIN + '/my-feed'

type BrowserWindow = Window & { I?: { current_user?: null | { id?: unknown } } }
type Item = { id: string; title: string; url: string; summary?: string }
type Result = { kind: 'signed-out' } | { kind: 'actor'; id: string } | { kind: 'roster'; names: string[] } | { kind: 'events'; items: Item[] }

function activity(origin: string, mode: 'actor' | 'roster' | 'events', allowed: readonly string[], expected: string): Result {
  if (location.origin !== origin) throw new Error('Unexpected itch.io document')
  const user = (window as BrowserWindow).I?.current_user
  if (user === null || location.pathname === '/login') return { kind: 'signed-out' }
  const id = typeof user?.id === 'number' && Number.isSafeInteger(user.id) ? String(user.id) : user?.id
  if (typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id)) throw new Error('itch.io account identity is unavailable')
  if (mode === 'actor') return { kind: 'actor', id }
  if (id !== expected) return { kind: 'signed-out' }

  function profile(href: string | null): string | undefined {
    const url = href && URL.parse(href, origin)
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
    if (url.origin === origin) return /^\/profile\/([a-zA-Z0-9_-]{1,64})\/?$/.exec(url.pathname)?.[1]?.toLowerCase()
    if (url.pathname === '/') return /^([a-z0-9][a-z0-9-]{0,62})\.itch\.io$/.exec(url.hostname)?.[1]
  }
  if (mode === 'roster') {
    if (location.pathname !== '/my-followings') throw new Error('itch.io returned a different following list')
    const root = document.querySelector('.user_list_page, .followers_page, .followings_page, .follow_list_page, main')
    const heading = root?.querySelector('h1, h2')?.textContent.trim() ?? ''
    if (!root || !/^(?:My following(?:s)?|I['’]m following|Following)(?:\s+\(?\d+\)?)?$/i.test(heading)) {
      throw new Error('itch.io following list is unavailable')
    }
    const roster = new Set<string>()
    for (const a of root.querySelectorAll('a[href]')) {
      const name = profile(a.getAttribute('href'))
      if (name) roster.add(name)
      if (roster.size > 1000) throw new Error('itch.io following list exceeds the read limit')
    }
    if (!roster.size && !root.querySelector('.empty_message, .empty_state, .no_results')) throw new Error('itch.io did not return a following list')
    return { kind: 'roster', names: [...roster] }
  }

  const tab = document.querySelector('.feed_header a.header_tab.active[data-label="tab_my_feed"][href="/my-feed"]')
  const grid = document.querySelector('.events_page .feed_column')
  if (location.pathname !== '/my-feed' || !tab || !grid) throw new Error('itch.io did not return My Feed')
  const followed = new Set(allowed)
  const items = new Map<string, Item>()
  for (const row of grid.querySelectorAll('.event_row')) {
    const userLink = row.querySelector('a.event_source_user[data-label="event_user"]')
    const account = profile(userLink?.getAttribute('href') ?? null)
    if (!account || !followed.has(account)) continue
    const event = row.querySelector('a.event_time[data-label="event_permlink"]')
    const canonical = URL.parse(event?.getAttribute('href') ?? '', origin)
    const eventPath = canonical?.origin === origin && !canonical.username && !canonical.password ? canonical.pathname : ''
    if (!/^\/(?:event\/\d{1,16}|e\/\d{1,16}\/[a-zA-Z0-9_-]{1,220}|c\/\d{1,16}\/[a-zA-Z0-9_-]{1,220})\/?$/.test(eventPath)) continue
    const author = userLink?.textContent.trim()
    const verb = row.querySelector('.event_user_action strong')?.textContent.trim()
    if (!author || !verb) continue
    const summary = (author + ' ' + verb).slice(0, 512)
    const subject = row.querySelector('.event_main_content a.object_title, .event_main_content .game_title a')?.textContent.trim() || summary
    const time = event?.getAttribute('title') ?? ''
    const eventId = /^\/(?:event|e)\/(\d+)/.exec(eventPath)?.[1]
    const key = eventId ? 'event:' + eventId : 'collection:' + eventPath + ':' + account + ':' + time
    if (!items.has(key)) items.set(key, { id: key, title: subject.slice(0, 512), url: origin + eventPath, summary })
    if (items.size >= 25) break
  }
  return { kind: 'events', items: [...items.values()] }
}

const actor: FeedPageActor = {
  url: PUBLIC,
  async verifyActor(page) {
    const result = await page.evaluate(activity, ORIGIN, 'actor', [], '')
    if (result.kind === 'signed-out') return null
    if (result.kind !== 'actor') throw new Error('Invalid itch.io account response')
    return result.id
  },
}

const read: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  const id = await actor.verifyActor(page)
  if (!id) throw new FeedAuthRequiredError()
  await page.goto(FOLLOWING)
  const roster = await page.evaluate(activity, ORIGIN, 'roster', [], id)
  if (roster.kind === 'signed-out') throw new FeedAuthRequiredError()
  if (roster.kind !== 'roster') throw new Error('Invalid itch.io following list')
  await page.goto(FEED)
  const result = await page.evaluate(activity, ORIGIN, 'events', roster.names, id)
  if (result.kind === 'signed-out') throw new FeedAuthRequiredError()
  if (result.kind !== 'events') throw new Error('Invalid itch.io activity response')
  return result.items
}

/** Native activity from creators on the connected itch.io account's own following list. */
export const itchFollowingFeed = defineFeedSource('itch.io', ORIGIN, {
  F2: { driver: 'local', browser: true, authentication: 'required', authPage: actor, origin: PUBLIC,
    args: {}, fields: { summary: 'summary' }, read },
}, { loginUrl: ORIGIN + '/login' })
