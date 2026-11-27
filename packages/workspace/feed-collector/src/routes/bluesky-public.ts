/** Normalize public Bluesky XRPC timelines independently of feed registration. */
import type { ParsedFeedItem } from '../types.ts'
import { recordOrEmpty as object } from '../value-readers.ts'

/** Normalize a Bluesky author feed for the selected or default author.
 * @param body - XRPC author feed response.
 * @returns Public posts with stable AT URI identities.
 */
export function parseBluesky(body: string): readonly ParsedFeedItem[] {
  const feed = object(JSON.parse(body)).feed
  if (!Array.isArray(feed)) throw new Error('Invalid Bluesky feed')
  return feed.flatMap((entry): ParsedFeedItem[] => {
    const post = object(object(entry).post)
    const record = object(post.record)
    const author = object(post.author)
    if (typeof post.uri !== 'string' || typeof record.text !== 'string' || !record.text.trim()) return []
    const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(post.uri)
    if (!match?.[1] || !match[2]) return []
    const actor = typeof author.handle === 'string' ? author.handle : match[1]
    const url = `https://bsky.app/profile/${encodeURIComponent(actor)}/post/${encodeURIComponent(match[2])}`
    const publishedAt = typeof record.createdAt === 'string' ? record.createdAt : undefined
    return [{ id: post.uri, title: record.text.trim(), url, content: { text: record.text, format: 'text' }, ...(publishedAt && { publishedAt }) }]
  })
}
