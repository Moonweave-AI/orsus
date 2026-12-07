/** Reads Blind's signed-in For You feed and explicitly selected followed topics. */
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.teamblind.com'
const CHANNEL = '[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}'
const FOR_YOU = `${ORIGIN}/?sort=relevant`

const actorPage: FeedPageActor = {
  url: ORIGIN,
  async verifyActor(page) {
    return page.evaluate(async ({ origin, channel }) => {
      if (location.origin !== origin || !new RegExp(`^/(?:channels/${channel}/?)?$`).test(location.pathname)) return null
      function object(value: unknown): Record<string, unknown> | undefined {
        return typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : undefined
      }
      const deadline = performance.now() + 2200
      while (performance.now() < deadline) {
        for (const node of document.querySelectorAll('main, header, nav')) {
          const key = Object.getOwnPropertyNames(node).find(name => name.startsWith('__reactFiber$'))
          if (!key) continue
          let fiber = object(Reflect.get(node, key))
          for (let depth = 0; fiber && depth < 42; fiber = object(fiber.return), depth++) {
            const client = object(fiber.memoizedProps)?.client
            if (typeof client !== 'object' || client === null || !('getQueryData' in client)) continue
            if (typeof client.getQueryData !== 'function') continue
            const account: unknown = Reflect.apply(client.getQueryData, client, [['current-user', false]])
            const identity = object(account)
            if (identity?.authenticated === false || identity?.sessionOut === true) return null
            const actor = object(identity?.profile)?.publisherProvidedId
            if (identity?.authenticated === true && typeof actor === 'string' && /^[A-Za-z0-9_-]{6,160}$/.test(actor)) return actor
          }
        }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      throw new Error('Blind account profile is unavailable')
    }, { origin: ORIGIN, channel: CHANNEL })
  },
}

async function readTimeline(page: IPage, href: string, view: 'for-you' | 'following'): Promise<readonly ParsedFeedItem[]> {
  await page.goto(href)
  const result = await page.evaluate(({ href, origin, view }) => {
    const target = new URL(href)
    const canonical = URL.parse(document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '')
    if (location.origin !== origin || canonical?.origin !== origin
      || canonical.pathname.toLowerCase() !== target.pathname.toLowerCase()
      || location.pathname !== canonical.pathname || location.search !== target.search) throw new Error('Invalid Blind timeline page')

    const chunks: string[] = []
    for (const node of document.querySelectorAll('script:not([src])')) {
      const frame = /^self\.__next_f\.push\((\[1,[\s\S]*\])\);?$/.exec(node.textContent.trim())?.[1]
      if (!frame) continue
      const data: unknown = JSON.parse(frame)
      if (Array.isArray(data) && typeof data[1] === 'string') chunks.push(data[1])
    }
    function object(value: unknown): Record<string, unknown> | undefined {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value)) : undefined
    }
    function findProps(value: unknown, matches: (row: Record<string, unknown>) => boolean, depth = 0): Record<string, unknown> | undefined {
      if (depth > 24) return undefined
      const row = object(value)
      if (row && matches(row)) return row
      const children = row ? Object.values(row) : Array.isArray(value) ? value : []
      for (const child of children) {
        const result = findProps(child, matches, depth + 1)
        if (result) return result
      }
    }
    let feed: Record<string, unknown> | undefined
    let frame: unknown
    const label = view === 'for-you' ? 'Timeline-list' : 'Indiv.-topic-list'
    for (const line of chunks.join('').split('\n')) {
      if (!line.includes(`"gaArticleLocation":"${label}"`) || !line.includes('"articleList"')) continue
      const start = line.indexOf(':')
      if (start < 0) continue
      frame = JSON.parse(line.slice(start + 1))
      feed = findProps(frame, row => row.gaArticleLocation === label && object(row.initialData) !== undefined)
      if (feed) break
    }
    if (view === 'for-you' && feed?.isLoggedIn === false) return null
    const rows = object(feed?.initialData)?.articleList
    if (!Array.isArray(rows)) throw new Error('Missing Blind timeline')
    const boardId = feed?.channelId
    const channelId = feed?.feedBoardId
    if (view === 'for-you') {
      if (feed?.feedType !== 'home' || feed.orderBy !== 'relevant' || feed.isLoggedIn !== true) {
        throw new Error('Missing signed-in Blind For You timeline')
      }
    } else {
      if (typeof boardId !== 'string' || typeof channelId !== 'string'
        || !/^[1-9][0-9]+$/.test(boardId) || !/^[1-9][0-9]+$/.test(channelId)) throw new Error('Missing Blind topic timeline')
      if (!findProps(frame, row => row.boardId === Number(boardId) && row.isLoggedIn === true)) {
        throw new Error('Missing signed-in Blind topic page')
      }
    }
    const links = new Map<string, string>()
    for (const link of document.querySelectorAll('a[href^="/post/"]')) {
      const url = URL.parse(link.getAttribute('href') ?? '', origin)
      const id = url && /^\/post\/[A-Za-z0-9-]+-([a-z0-9]{8})$/.exec(url.pathname)?.[1]
      if (url?.origin === origin && id) links.set(id, origin + url.pathname)
    }
    const items = new Map<string, ParsedFeedItem>()
    for (const value of rows) {
      const row = object(value)
      if (view === 'following') {
        const details = object(row?.channelDetails)
        const relation = object(row?.channel)
        if (String(row?.boardId) !== boardId || String(row?.channelId) !== channelId || details?.url !== canonical.pathname
          || (details.boardType !== 'topic' && details.boardType !== 'ugc') || details.isAvailableWebTopic !== true
          || relation?.isMemberFollow !== true) throw new Error('Blind topic is not followed by the current account')
      }
      if (row?.articleType !== 'post' || row.restrictionScope !== null || row.isPromotedPost === true) continue
      const id = typeof row.alias === 'string' ? row.alias : ''
      const url = links.get(id)
      const title = typeof row.title === 'string' ? row.title.trim() : ''
      const summary = typeof row.content === 'string' ? row.content.trim() : ''
      if (id && url && title) items.set(id, { id, title, url, ...(summary && { summary }) })
      if (items.size === 20) break
    }
    if (!items.size && view === 'following') throw new Error('No readable posts in the followed Blind topic')
    return [...items.values()]
  }, { href, origin: ORIGIN, view })
  if (result === null) throw new FeedAuthRequiredError()
  return result
}

const readForYou: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Blind For You requires a browser page')
  return readTimeline(page, FOR_YOU, 'for-you')
}

const readFollowing: LocalFeedReader = async ({ page, args }) => {
  if (!page) throw new Error('Blind Following requires a browser page')
  const channel = typeof args.channel === 'string' ? args.channel : ''
  const slug = new RegExp(`^(?:https://www\\.teamblind\\.com/channels/)?(${CHANNEL})/?$`).exec(channel)?.[1]
  if (!slug) throw new Error('Invalid Blind followed channel')
  return readTimeline(page, `${ORIGIN}/channels/${slug}`, 'following')
}

/** Blind's For You feed and selected followed topic in its normal signed-in browser. */
export const blindFeed = defineFeedSource('Blind', ORIGIN, {
  F1: {
    driver: 'local', browser: true, authentication: 'required', origin: ORIGIN, authPage: actorPage, args: {}, read: readForYou,
  },
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: ORIGIN, authPage: actorPage, args: {},
    input: { kind: 'community', argument: 'channel', pattern: `(?:https://www\\.teamblind\\.com/channels/)?${CHANNEL}/?` },
    parameters: [{ name: 'channel', required: true }], read: readFollowing,
  },
})
