import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import { describe, expect, it } from 'vitest'
import { publicRoutes } from '../../src/platform-batches/wave3/c13.ts'

const publishedAt = '2023-11-14T22:13:20.000Z'

function nextData(data: unknown): string {
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`
}

function weekly(rows: readonly unknown[], tab = 'week_hottest'): string {
  return nextData({ props: { pageProps: { initialState: { questionList: { currentTab: tab, questionList: { rows } } } } } })
}

function question(id: number, title: string, url = `/q/${id}`, created?: number): Record<string, unknown> {
  return { id, title, url, ...(created !== undefined && { created }) }
}

const parse = (sourceName: string, flow: string) => publicRoutes.find(route => route.sourceName === sourceName
  && route.flow === flow)!.parse!

describe('c13 public parsers', () => {
  it('keeps SegmentFault weekly hot questions in page order', () => {
    const parseWeekly = parse('SegmentFault思否', 'F4')
    expect(parseWeekly(weekly([
      question(1010000048305415, ' 一周热门 ', '/q/1010000048305415', 1700000000),
      question(1010000048305416, '错链', '/q/other', 1700000000),
      question(12, '短编号', '/q/12', 1700000000),
      { id: '1010000048305419', url: '/q/1010000048305419', title: '字符串', created: 1700000000 },
      question(1010000048305418, '无时间'),
    ]))).toEqual([
      { id: '1010000048305415', title: '一周热门', url: 'https://segmentfault.com/q/1010000048305415', publishedAt },
      { id: '1010000048305418', title: '无时间', url: 'https://segmentfault.com/q/1010000048305418' },
    ])
    expect(parseWeekly(weekly(Array.from({ length: 31 }, (_, index) => question(1010000048300001 + index, `题${index}`)))).map(item => item.id)).toHaveLength(30)
    expect(() => parseWeekly(weekly([question(1010000048305415, '最新')], 'newest'))).toThrow('Invalid SegmentFault weekly questions')
    expect(() => parseWeekly(weekly([]))).toThrow('Invalid SegmentFault weekly questions')
    expect(() => parseWeekly(nextData({ props: { pageProps: { initialState: { questionList: { currentTab: 'week_hottest' } } } } }))).toThrow('Invalid SegmentFault weekly questions')
    expect(() => parseWeekly('<script id="__NEXT_DATA__" type="application/json">{</script>')).toThrow('Invalid SegmentFault weekly questions')
    expect(() => parseWeekly('<script id="__NEXT_DATA__" type="application/json">[]</script>')).toThrow('Invalid SegmentFault weekly questions')
    expect(() => parseWeekly('')).toThrow('Invalid SegmentFault weekly questions')
    const route = publicRoutes.find(item => item.sourceName === 'SegmentFault思否' && item.flow === 'F4')!
    expect(route.url).toBe('https://segmentfault.com/questions/hottest/weekly')
    expect(route.userAgent).toBe(DEFAULT_USER_AGENT)
    expect(route.url).not.toContain('rsshub.app')
  })

})
