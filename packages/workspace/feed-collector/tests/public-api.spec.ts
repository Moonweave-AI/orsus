import { describe, expect, it } from 'vitest'
import { publicApiRoutes } from '../src/public-api.ts'

describe('public API routes', () => {
  it('parses Bluesky author posts and skips malformed records', () => {
    const route = publicApiRoutes.find(item => item.sourceName === 'Bluesky')!
    expect(route.flow).toBe('F5')
    expect(route.parse(JSON.stringify({ feed: [
      { post: { uri: 'at://did:plc:abc/app.bsky.feed.post/123', author: { handle: 'bsky.app' }, record: { text: 'Hello', createdAt: '2026-01-01T00:00:00Z' } } },
      { post: { uri: 'invalid', record: { text: 'Bad' } } },
    ] }))).toEqual([{ id: 'at://did:plc:abc/app.bsky.feed.post/123', title: 'Hello', url: 'https://bsky.app/profile/bsky.app/post/123', publishedAt: '2026-01-01T00:00:00Z', content: { text: 'Hello', format: 'text' } }])
    expect(() => route.parse('{}')).toThrow()
  })

  it('parses Hacker News front page stories', () => {
    const route = publicApiRoutes.find(item => item.sourceName === 'Hacker News')!
    expect(route.flow).toBe('F4')
    expect(route.parse(JSON.stringify({ hits: [{ objectID: '123', title: 'Story', created_at: '2026-01-01T00:00:00Z' }, { objectID: 'bad', title: 'Bad' }] }))).toEqual([
      { id: '123', title: 'Story', url: 'https://news.ycombinator.com/item?id=123', publishedAt: '2026-01-01T00:00:00Z' },
    ])
    expect(() => route.parse('{}')).toThrow()
  })
})
