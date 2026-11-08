import { describe, expect, it } from 'vitest'
import { publicRoutes } from '../src/platform-batches/batch-06.ts'

describe('Yicai latest articles', () => {
  it('extracts articles and rejects malformed or external paths', () => {
    const parse = publicRoutes[0]!.parse!
    expect(parse(JSON.stringify([{ NewsID: 12, NewsTitle: ' News ', url: '/news/12.html' }, { NewsID: 13, NewsTitle: 'Bad', url: '//evil.test/' }]))).toEqual([{ id: '12', title: 'News', url: 'https://www.yicai.com/news/12.html' }])
    expect(() => parse('{}')).toThrow('Invalid Yicai latest articles')
  })
})
