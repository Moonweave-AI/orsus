import { describe, expect, it } from 'vitest'
import { publisherAppInputs } from '../src/routes/publisher-apps.ts'

const cases = [
  ['Substack', 'on', 'https://on.substack.com/feed'],
  ['Tumblr博客', 'staff', 'https://staff.tumblr.com/rss'],
  ['Tumblr', 'staff', 'https://staff.tumblr.com/rss'],
  ['Medium', 'medium-blog', 'https://medium.com/feed/medium-blog'],
] as const

describe('publisher feeds', () => {
  it.each(cases)('resolves %s', (name, input, expected) => {
    const adapter = publisherAppInputs.get(name)!
    expect(adapter.resolve(input, 'F5')?.href).toBe(expected)
    expect(adapter.resolve(input, 'F1')).toBeUndefined()
    if (name === 'Tumblr博客') {
      expect(adapter.resolve('photography', 'F3')?.href).toBe('https://api.tumblr.com/v2/tagged?tag=photography&api_key=jXEKg45EriP62z0zSUEWHNMMtRtZuO384nXnCd9zLk1yaDWBva')
      expect(adapter.resolve('bad/tag', 'F3')).toBeUndefined()
      expect(adapter.parse?.('{"meta":{"status":200},"response":[{"id_string":"10","post_url":"https://example.tumblr.com/post/10","summary":"A photo","date":"2026-11-06 01:34:36 GMT"}]}')).toEqual([{
        id: '10', title: 'A photo', url: 'https://example.tumblr.com/post/10', publishedAt: '2026-11-06T01:34:36.000Z',
      }])
      expect(() => adapter.parse?.('{"meta":{"status":200},"response":[]}')).toThrow('Invalid Tumblr tag posts')
    }
    for (const invalid of ['https://example.com', '../feed', 'user@host', 'name?x=1', '']) expect(adapter.resolve(invalid, 'F5')).toBeUndefined()
  })
})
