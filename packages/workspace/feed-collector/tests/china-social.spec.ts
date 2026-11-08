import { expect, it } from 'vitest'
import { feedCatalog } from '../src/catalog.ts'
import { chinaSocialRoutes } from '../src/routes/china-social.ts'

it('registers community topic feeds for catalog sources', () => {
  expect(chinaSocialRoutes.map(({ sourceName, flow }) => [sourceName, flow])).toEqual([
    ['Bilibili', 'F4'],
    ['SegmentFault思否', 'F3'],
    ['Linux.do', 'F3'],
  ])
  for (const route of chinaSocialRoutes) {
    expect(feedCatalog.find(source => source.name === route.sourceName)?.flows).toContain(route.flow)
    expect(new URL(route.url).protocol).toBe('https:')
  }
})


it('parses popular videos and rejects failed or malformed API responses', () => {
  const parse = chinaSocialRoutes.find(route => route.sourceName === 'Bilibili')?.parse
  expect(parse).toBeDefined()
  expect(parse?.(JSON.stringify({ code: 0, data: { list: [
    { bvid: 'BV1234567890', title: ' Video ', pubdate: 1 },
    { bvid: '../bad', title: 'Bad' },
    { bvid: 'BV1234567891', title: '' },
  ] } }))).toEqual([{ id: 'BV1234567890', title: 'Video', url: 'https://www.bilibili.com/video/BV1234567890', publishedAt: '1970-01-01T00:00:01.000Z' }])
  expect(() => parse?.('{"code":-1}')).toThrow()
  expect(() => parse?.('{"code":0,"data":{}}')).toThrow()
})
