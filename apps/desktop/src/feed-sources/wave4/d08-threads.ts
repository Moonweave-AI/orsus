/** Threads account feeds and Trending Now topics from their native web columns. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor } from '../../feed-descriptor.ts'
import { decimal, record, text } from './d01-transport.ts'
import { readMetaTab } from './d08-meta-relay.ts'

const THREADS = 'https://www.threads.com'
const ITEM_LIMIT = 20
const TREND_LIMIT = 15
const THREADS_ACTOR: FeedPageActor = {
  url: THREADS,
  async verifyActor(page) {
    return page.evaluate(async (origin) => {
      if (location.origin !== origin) throw new Error('Threads account page changed')
      if (/^\/login(?:\/|$)/.test(location.pathname)) return null
      for (let attempt = 0; attempt < 20; attempt++) {
        const load: unknown = Reflect.get(globalThis, 'require')
        if (typeof load === 'function') {
          const current: unknown = Reflect.apply(load, undefined, ['BarcelonaCurrentUser'])
          if (current !== null && (typeof current === 'object' || typeof current === 'function')
            && 'isLoggedIn' in current && 'getViewerID' in current
            && typeof current.isLoggedIn === 'function' && typeof current.getViewerID === 'function') {
            if (Reflect.apply(current.isLoggedIn, current, []) === false) return null
            const actor: unknown = Reflect.apply(current.getViewerID, current, [])
            if (Reflect.apply(current.isLoggedIn, current, []) === true && typeof actor === 'string' && /^[1-9][0-9]{0,24}$/.test(actor)) return actor
          }
        }
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      throw new Error('Threads account identity unavailable')
    }, THREADS)
  },
}

function threadsColumn(path: '/for_you' | '/following' | '/saved', title: 'For you' | 'Following' | 'Saved'): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'required', origin: THREADS, authPage: THREADS_ACTOR, args: {},
    async read({ page }) {
      if (!page) throw new Error('Missing Threads account page')
      const actor = await THREADS_ACTOR.verifyActor(page)
      if (!actor) throw new FeedAuthRequiredError()
      await page.goto(THREADS + path)
      for (let attempt = 0; attempt < 20; attempt++) {
        const result = await page.evaluate(({ origin, path, title, limit }) => {
          if (location.origin !== origin) return { state: 'unavailable' }
          if (/^\/login(?:\/|$)/.test(location.pathname)) return { state: 'signed-out' }
          if (location.pathname.replace(/\/$/, '') !== path) return { state: 'unavailable' }
          const region = '[role="region"][aria-label="Column body"]'
          const columns = [...document.querySelectorAll(region)].filter((node) => {
            if (node.closest('[hidden], [aria-hidden="true"]')) return false
            const head = node.parentElement?.previousElementSibling
            if (!head || head.closest('[hidden], [aria-hidden="true"]')) return false
            const current = head.querySelector('[aria-selected="true"], [aria-current="page"]')
            if (current) return current.textContent.trim() === title
            return head.textContent.trim() === title
          })
          const column = columns[0]
          if (columns.length !== 1 || !column) return { state: 'loading' }
          const itemSelector = '[data-virtualized]'
          const rows = new Map<string, { id: string; title: string; url: string; publishedAt: string }>()
          for (const item of column.querySelectorAll(itemSelector)) {
            if (item.parentElement?.closest(itemSelector) || item.closest('[hidden], [aria-hidden="true"]')) continue
            const time = item.querySelector('time[datetime]')
            const link = time?.closest<HTMLAnchorElement>('a[href]')
            const url = link && URL.parse(link.href)
            const match = url?.origin === origin && !url.username && !url.password
              ? /^\/@([a-z0-9_][a-z0-9_.]{0,29})\/post\/([a-z0-9_-]{6,20})\/?$/i.exec(url.pathname) : null
            const publishedAt = time?.getAttribute('datetime')
            const author = match?.[1]
            const id = match?.[2]
            if (!id || !author || !publishedAt || !Number.isFinite(Date.parse(publishedAt)) || rows.has(id)) continue
            rows.set(id, { id, title: '@' + author, url: `${origin}/@${author}/post/${id}`, publishedAt })
            if (rows.size === limit) break
          }
          if (rows.size) return { state: 'ready', rows: [...rows.values()] }
          const empty = [...column.querySelectorAll('[role="status"]')].some(node =>
            path === '/saved' && /^No saved posts(?: yet)?[.!]?$/i.test(node.textContent.trim())
            && !node.closest('[hidden], [aria-hidden="true"]'))
          return empty ? { state: 'ready', rows: [] } : { state: 'loading' }
        }, { origin: THREADS, path, title, limit: ITEM_LIMIT })
        if (result.state === 'unavailable') break
        if (result.state === 'signed-out') throw new FeedAuthRequiredError()
        if (result.state === 'ready' && result.rows) {
          if (await THREADS_ACTOR.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
          return result.rows
        }
        await page.sleep(0.25)
      }
      throw new Error('Threads selected column unavailable')
    },
  }
}

function trendVariables(value: unknown): boolean {
  const args = record(value)
  return (args.first === 5 || args.first === TREND_LIMIT) && args.serp_prefetch === true && args.surface_type === 'search_tab'
}

function topicText(value: unknown): string {
  const fragments: unknown = record(value).fragments
  return Array.isArray(fragments) ? fragments.map((fragment) => {
    const raw = record(fragment).plaintext
    return typeof raw === 'string' ? raw : ''
  }).join('').trim() : ''
}

function trendTopics(data: unknown): readonly ParsedFeedItem[] | undefined {
  // The native query owns the ranked list. Relay may wrap its entries in edges.
  const pending = [{ value: data, depth: 0 }]
  const lists: (readonly unknown[])[] = []
  while (pending.length && lists.length < 2) {
    const next = pending.pop()
    if (!next || next.depth > 8) continue
    const values: readonly unknown[] = Array.isArray(next.value) ? next.value : Object.values(record(next.value))
    if (Array.isArray(next.value) && values.some((value) => {
      const row = record(record(value).node ?? value)
      return typeof row.serp_query === 'string' && typeof row.trend_type === 'string'
    })) {
      if (values.length <= TREND_LIMIT) lists.push(values)
      continue
    }
    for (const value of values) {
      if (value && typeof value === 'object') pending.push({ value, depth: next.depth + 1 })
    }
  }
  const [ranked] = lists
  if (!ranked || lists.length !== 1) return undefined
  const items = new Map<string, ParsedFeedItem>()
  for (const value of ranked) {
    const row = record(record(value).node ?? value)
    const query = text(row.serp_query)
    const href = text(row.search_url)
    const link = href && URL.parse(href, THREADS)
    if (!query || query.length > 512 || !text(row.trend_type) || !link || link.protocol !== 'https:'
      || !['www.threads.com', 'www.threads.net'].includes(link.hostname) || link.port || link.username || link.password
      || !/^\/search\/?$/.test(link.pathname) || link.hash || link.searchParams.get('q') !== query
      || !['trends', 'timely_topics'].includes(link.searchParams.get('serp_type') ?? '')) continue
    const id = decimal(link.searchParams.get('trend_fbid'))
    if (!id || (row.fbid != null && decimal(row.fbid) !== id) || items.has(id)) continue
    const title = topicText(row.title_text_fragments) || query
    const summary = text(row.metagen_description) || topicText(row.summary_text_fragments)
    const url = new URL('/search', THREADS)
    url.searchParams.set('q', query)
    url.searchParams.set('serp_type', link.searchParams.get('serp_type') ?? '')
    url.searchParams.set('trend_fbid', id)
    items.set(id, { id, title, url: url.href, ...(summary && { summary }) })
  }
  return items.size ? [...items.values()] : undefined
}

/** Signed-in For you, Following, Trending Now topics and Saved on Threads. */
export const threadsAccount = defineFeedSource('Threads', THREADS, {
  F1: threadsColumn('/for_you', 'For you'),
  F2: threadsColumn('/following', 'Following'),
  F4: {
    driver: 'local', browser: true, authentication: 'required', origin: THREADS, authPage: THREADS_ACTOR, args: {},
    read: ({ page }) => readMetaTab(page, THREADS_ACTOR, {
      url: THREADS + '/search', operation: 'BarcelonaSearchTrendingTopicsSectionQuery', documentId: '29017007051275126',
      matchesVariables: trendVariables, parse: trendTopics, unavailableWhenMissing: true,
    }),
  },
  F6: threadsColumn('/saved', 'Saved'),
}, { loginUrl: `${THREADS}/login` })
