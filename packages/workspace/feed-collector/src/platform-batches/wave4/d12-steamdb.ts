/** SteamDB's weekly rankings syndicated through its official Steam Community group. */
import { parse } from 'parse5'
import { parseFeed } from '../../parse.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { attribute, element } from './d11-html.ts'

const COMMUNITY = 'https://steamcommunity.com'
const STEAMDB = 'https://steamdb.info'
const FEED = COMMUNITY + '/groups/SteamDB/rss/'
const ANNOUNCEMENT = /^https:\/\/steamcommunity\.com\/groups\/SteamDB\/announcements\/detail\/([1-9]\d{0,19})$/
const WEEKLY_TITLE = /^Steam Global Top Sellers for week of [\dA-Za-z —–-]+ 20\d\d$/
const WEEKLY_URL = /^https:\/\/steamdb\.info\/topsellers\/(20\d{2}W(?:0[1-9]|[1-4]\d|5[0-3]))\/$/
const GROUP_ID = '103582791434298690'
const INVALID_BOARD = 'Invalid SteamDB weekly ranking announcement'

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function parseRanking(body: string, gid: string, title: string, publishedAt: string): readonly ParsedFeedItem[] {
  const document = parse(body)
  const canonical = element(document, node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const chart = canonical && attribute(canonical, 'href')
  if (!chart || !WEEKLY_URL.test(chart)) throw new Error(INVALID_BOARD)
  const store = element(document, node => attribute(node, 'data-partnereventstore') !== undefined)
  const events: unknown = JSON.parse(store && attribute(store, 'data-partnereventstore') || 'null')
  if (!Array.isArray(events)) throw new Error(INVALID_BOARD)
  const announcements = events.map(object).filter(event => event.clan_steamid === GROUP_ID && event.event_name === title)
    .map(event => object(event.announcement_body))
    .filter(entry => entry.gid === gid && entry.headline === title && entry.hidden === 0)
  const announcement = announcements[0]
  if (announcements.length !== 1 || typeof announcement?.body !== 'string') throw new Error(INVALID_BOARD)
  const linked = URL.parse(/^\[url=([^\]\s]+)\]/.exec(announcement.body)?.[1] ?? '')
  if (!linked || linked.username || linked.password || linked.hash
    || linked.origin + linked.pathname !== chart) throw new Error(INVALID_BOARD)
  const list = /\[olist\]([\s\S]*?)\[\/olist\]/.exec(announcement.body)?.[1]
  if (!list || !announcement.body.includes('[i]* excluding free to play games[/i]')) throw new Error(INVALID_BOARD)

  const entry = /\[\*\]\[url=([^\]\s]+)\]([\s\S]*?)\[\/url\]\[\/\*\]/g
  const ranks = [...list.matchAll(entry)]
  if (ranks.length !== 10 || list.replace(entry, '').trim()) throw new Error(INVALID_BOARD)
  const seen = new Set<string>()
  return ranks.map((match, rank) => {
    const target = URL.parse(match[1] ?? '')
    if (!target || target.origin !== STEAMDB || target.username || target.password || target.hash) throw new Error(INVALID_BOARD)
    const id = /^\/app\/([1-9]\d{0,9})\/charts\/$/.exec(target.pathname)?.[1]
    const titleText = match[2]?.trim()
    if (!id || Number(id) > 0xffffffff || !titleText || seen.has(id)) throw new Error(INVALID_BOARD)
    seen.add(id)
    return {
      id, title: titleText, url: STEAMDB + target.pathname, publishedAt,
      summary: `#${rank + 1} · ${title} · excluding free-to-play games`,
    }
  })
}

/** Read the latest SteamDB weekly global top ten, with rank, date and exact SteamDB app links. */
export const steamDbWeeklyRankRoute: FeedRoute = {
  sourceName: 'SteamDB', flow: 'F4', url: FEED,
  read: {
    origins: [COMMUNITY], maxRequests: 2,
    async collect(fetcher) {
      const feed = await fetcher(FEED)
      const ranked = parseFeed(await feed.text(), FEED).flatMap((item) => {
        const link = item.url && ANNOUNCEMENT.exec(item.url)
        const date = Date.parse(item.publishedAt ?? '')
        return link && link[1] && WEEKLY_TITLE.test(item.title) && Number.isFinite(date)
          ? [{ url: link[0], gid: link[1], title: item.title, date }] : []
      })
      const latest = ranked.toSorted((a, b) => b.date - a.date)[0]
      if (!latest) throw new Error(INVALID_BOARD)
      const page = await fetcher(latest.url)
      return parseRanking(await page.text(), latest.gid, latest.title, new Date(latest.date).toISOString())
    },
  },
}
