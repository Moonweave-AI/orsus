/** iQiyi search results and the Tencent Video hot-search chart. */
import { describe, expect, it } from 'vitest'
import { iqiyiSearchRoutes, tencentRankRoutes } from '../../src/platform-batches/wave4/d01-video.ts'

describe('iQiyi video search', () => {
  it('submits the requested keywords and preserves only video matches and their synopses', () => {
    const route = iqiyiSearchRoutes[0]
    if (!route) throw new Error('Missing iQiyi search')
    expect(route.resolve('三体 & 科幻').searchParams.get('key')).toBe('三体 & 科幻')
    const albumInfo = { title: '三体', siteId: 'iqiyi', playQipuId: 4337812094279000, pageUrl: 'https://www.iqiyi.com/v_15vn2dfvqd0.html?track=1',
      introduction: '短介绍', brief: { key: '简介', value: '完整简介' } }
    expect(route.parse(JSON.stringify({ code: 0, data: { realQuery: '三体', templates: [
      { template: 125, albumInfo },
      { template: 108, albumInfo: { ...albumInfo, pageUrl: 'https://external.test/v_15vn2dfvqd0.html' } },
      { template: 101, albumInfo },
    ] } }))).toEqual([{
      id: '15vn2dfvqd0', title: '三体', url: 'https://www.iqiyi.com/v_15vn2dfvqd0.html', summary: '短介绍',
    }])
    expect(() => route.parse('{"code":-1,"data":{"templates":[]}}')).toThrow('Invalid iQiyi search response')
  })
})

describe('Tencent Video hot-search chart', () => {
  it('preserves the aggregate chart order and excludes category-only rows', () => {
    const route = tencentRankRoutes[0]
    if (!route?.parse) throw new Error('Missing Tencent Video chart')
    const episode = { ID: 'mzc00200zsqz54y', Query: '走马上任' }
    const aggregate = { ChannelID: '0', ChannelName: '热搜', IsSelected: true, Result: { ListInfo: [
      episode, { ID: 'mzc002001bk7moh', Query: '现在就出发 第4季' },
    ] } }
    const category = { ...aggregate, ChannelID: '1', ChannelName: '电影', IsSelected: false }
    const envelope = (Results: object[]) => JSON.stringify({ ret: 0, data: { ErrCode: 0, Results } })
    expect(route.parse(envelope([category, aggregate]))).toMatchObject([
      { id: episode.ID, title: episode.Query }, { id: 'mzc002001bk7moh', title: '现在就出发 第4季' },
    ])
    expect(() => route.parse?.(envelope([category]))).toThrow('did not return its hot-search chart')
  })
})
