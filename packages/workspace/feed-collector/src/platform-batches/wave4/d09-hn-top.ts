/** Hacker News front-page items in the official RSS order. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { parseFeed as parseDocument } from 'feedsmith'
import { parseFeed } from '../../parse.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const SITE = 'https://news.ycombinator.com'
const TOP_RSS = `${SITE}/rss`
const STORY = /^https:\/\/news\.ycombinator\.com\/item\?id=([1-9]\d{0,15})$/

function topStories(body: string): readonly ParsedFeedItem[] {
  const normalized = parseFeed(body, TOP_RSS)
  const rss = parseDocument(body)
  if (rss.format !== 'rss' || rss.feed.title !== 'Hacker News' || rss.feed.link !== `${SITE}/`
    || !rss.feed.items?.length || rss.feed.items.length !== normalized.length) throw new Error('Invalid Hacker News front page')

  const seen = new Set<string>()
  return rss.feed.items.map((entry, index) => {
    const url = entry.comments
    const id = url && STORY.exec(url)?.[1]
    const item = normalized[index]
    if (!url || !id || !item || !entry.title?.trim() || seen.has(id)) throw new Error('Invalid Hacker News front-page item')
    seen.add(id)
    return { id, url, title: item.title, ...(item.publishedAt && { publishedAt: item.publishedAt }) }
  })
}

/** Read the official Top feed with canonical Hacker News discussion identities. */
export const hackerNewsTopRoutes: readonly FeedRoute[] = [{
  sourceName: 'Hacker News', flow: 'F4', url: TOP_RSS, userAgent: DEFAULT_USER_AGENT, parse: topStories,
}]
