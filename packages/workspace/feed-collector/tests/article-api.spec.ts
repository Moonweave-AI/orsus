import { describe, expect, it } from 'vitest'
import { articleApiRoutes } from '../src/routes/article-api.ts'

describe('DEV articles', () => {
  it('parses published articles and skips incomplete entries', () => {
    const route = articleApiRoutes.find(route => route.sourceName === 'Dev.to')!
    expect(route.flow).toBe('F5')
    expect(route.parse!(JSON.stringify([{ id: 12, title: ' Article ', url: 'https://dev.to/user/article', published_at: '2026-01-01T00:00:00Z' }, { id: 13 }]))).toEqual([
      { id: '12', title: 'Article', url: 'https://dev.to/user/article', publishedAt: '2026-01-01T00:00:00Z' },
    ])
    expect(() => route.parse!('{}')).toThrow('Invalid DEV articles')
  })
})

it('parses only article entries in the anonymous Juejin hot list', () => {
  const route = articleApiRoutes.find(route => route.sourceName === '稀土掘金')!
  const article_info = { article_id: '42', title: ' Trending ', brief_content: 'Summary' }
  const body = JSON.stringify({ err_no: 0, data: [
    { item_type: 2, item_info: { article_info } },
    { item_type: 4, item_info: { article_info } },
  ] })
  expect(route.parse?.(body)).toEqual([{ id: '42', title: 'Trending', url: 'https://juejin.cn/post/42', summary: 'Summary' }])
  expect(() => route.parse?.('{"err_no":1,"data":[]}')).toThrow()
})
