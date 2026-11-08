import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b12.ts'

const route = (sourceName: string, flow: string) => {
  const found = publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)
  if (!found?.parse) throw new Error(`Missing ${sourceName} ${flow}`)
  return found.parse
}

const publishedAt = '2023-11-14T22:13:20.000Z'

describe('wave 2 group b12 public feeds', () => {
  it('keeps resource selection out of this group', () => {
    expect(inputSources.size).toBe(0)
    expect(publicRoutes.map(item => `${item.sourceName}/${item.flow}`)).toEqual([
      '牛客求职讨论流/F1', '牛客求职讨论流/F3', '牛客求职讨论流/F4',
      '米游社/F3', '米游社/F4', '米游社/F5',
      '活动行/F1', '活动行/F4',
      '携程/F1', '携程/F4',
    ])
  })

  it('parses Nowcoder recommendations and drops rows that are not posts', () => {
    const parse = route('牛客求职讨论流', 'F1')
    expect(parse(JSON.stringify({ success: true, data: { records: [
      { contentType: 250, contentId: 100, contentData: { id: 100, title: ' <b>面经</b> ', uuid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', createTime: 1_700_000_000_000 } },
      { contentType: 74, momentData: { title: '动态', uuid: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', createdAt: 1_700_000_000_000 } },
      { contentType: 993 },
      { contentType: 250, contentId: 8, contentData: { id: 9, title: 'Mismatch', uuid: 'cccccccccccccccccccccccccccccccc' } },
      { contentType: 250, contentData: { id: 1, title: ' ', uuid: 'dddddddddddddddddddddddddddddddd' } },
      { contentType: 74, momentData: { title: 'No uuid' } },
      'row',
    ] } }))).toEqual([
      { id: '100', title: '面经', url: 'https://www.nowcoder.com/discuss/100', publishedAt },
      { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', title: '动态', url: 'https://www.nowcoder.com/feed/main/detail/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', publishedAt },
    ])
    expect(() => parse('{"success":false}')).toThrow('Invalid Nowcoder recommendations')
    expect(() => parse('[]')).toThrow('Invalid Nowcoder recommendations')
    expect(() => parse('not-json')).toThrow('Invalid Nowcoder recommendations')
  })

  it('parses Nowcoder topics and trending posts', () => {
    const topics = route('牛客求职讨论流', 'F3')
    const trending = route('牛客求职讨论流', 'F4')
    expect(topics(JSON.stringify({ success: true, data: { result: [
      { uuid: '9116a520970d49c387c4284caf9924d3', content: ' 秋招方向 ' },
      { uuid: 'not-a-uuid', content: 'Bad' },
      { content: 'Missing' },
    ] } }))).toEqual([
      { id: '9116a520970d49c387c4284caf9924d3', title: '秋招方向', url: 'https://www.nowcoder.com/creation/subject/9116a520970d49c387c4284caf9924d3' },
    ])
    expect(trending(JSON.stringify({ success: true, data: { result: [
      { type: 0, id: '947171892287336448', uuid: '3cd4802fc68d4d6c9ca93635ea9fde04', title: '双非和解' },
      { type: 74, id: '2936081', uuid: '82af09379e234a919f82c60a49c5a044', title: '转正' },
      { type: 9, id: '3', uuid: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', title: 'Other' },
      { type: 0, id: '0', uuid: 'ffffffffffffffffffffffffffffffff', title: 'Zero' },
    ] } }))).toEqual([
      { id: '947171892287336448', title: '双非和解', url: 'https://www.nowcoder.com/discuss/947171892287336448' },
      { id: '82af09379e234a919f82c60a49c5a044', title: '转正', url: 'https://www.nowcoder.com/feed/main/detail/82af09379e234a919f82c60a49c5a044' },
    ])
    expect(() => topics('{"success":true,"data":{}}')).toThrow('Invalid Nowcoder topics')
    expect(() => trending('{"success":true,"data":{"result":{}}}')).toThrow('Invalid Nowcoder trending')
  })

  it('parses Miyoushe forum posts and official recommendations', () => {
    const forum = route('米游社', 'F4')
    const official = route('米游社', 'F5')
    expect(forum(JSON.stringify({ retcode: 0, data: { list: [
      { post: { post_id: '79328881', subject: ' 玛瑙 ', game_id: 2, created_at: 1_700_000_000 } },
      { post: { post_id: '8', subject: 'Undated', game_id: 6 } },
      { post: { post_id: '9', subject: 'Unknown game', game_id: 99, created_at: 0 } },
      { post: { post_id: 'x', subject: 'Bad id', game_id: 2 } },
      { post: { subject: 'Missing id', game_id: 2 } },
      { notice: true },
    ] } }))).toEqual([
      { id: '79328881', title: '玛瑙', url: 'https://www.miyoushe.com/ys/article/79328881', publishedAt },
      { id: '8', title: 'Undated', url: 'https://www.miyoushe.com/sr/article/8' },
    ])
    expect(official(JSON.stringify({ retcode: 0, data: { list: [
      { post_id: '79329515', subject: ' 商品上新 ' },
      { post_id: '1', subject: ' ' },
      { subject: 'Missing' },
    ] } }))).toEqual([
      { id: '79329515', title: '商品上新', url: 'https://www.miyoushe.com/ys/article/79329515' },
    ])
    expect(() => forum('{"retcode":-1,"data":{}}')).toThrow('Invalid Miyoushe forum')
    expect(() => forum('{"retcode":0,"data":{"list":{}}}')).toThrow('Invalid Miyoushe forum')
    expect(() => official('{')).toThrow('Invalid Miyoushe official posts')
  })

  it('parses Huodongxing recommendation and rank sections', () => {
    const recommend = route('活动行', 'F1')
    const rank = route('活动行', 'F4')
    const html = [
      '<a href="https://3675941793468.huodongxing.com/event/7885539763511?utm_medium=%e7%8c%9c%e4%bd%a0%e5%96%9c%e6%ac%a2">解码爱奇艺 &#215; AIGC</a>',
      '<a href="https://www.huodongxing.com/event/9883985774300?utm_medium=强力推荐">其他栏目</a>',
      '<a href="https:// /event/1234567?utm_medium=猜你喜欢">坏链接</a>',
      '<a href="/event/4882097676700?utm_medium=活动人气排行榜"><img alt="社群森林&#183;爆品展"></a>',
      '<a href="/event/1884849405611?utm_medium=活动人气排行榜"><img alt="  "></a>',
    ].join('')
    expect(recommend(html)).toEqual([
      { id: '7885539763511', title: '解码爱奇艺 × AIGC', url: 'https://www.huodongxing.com/event/7885539763511' },
    ])
    expect(rank(html)).toEqual([
      { id: '4882097676700', title: '社群森林·爆品展', url: 'https://www.huodongxing.com/event/4882097676700' },
    ])
    expect(() => recommend('<html></html>')).toThrow('Invalid Huodongxing events')
    expect(() => rank('<a href="/event/1?utm_medium=活动人气排行榜">短</a>')).toThrow('Invalid Huodongxing events')
  })

  it('parses distinct Ctrip tour and flight cards from the homepage', () => {
    const tours = route('携程', 'F1')
    const flights = route('携程', 'F4')
    const html = [
      '<a href="https://vacations.ctrip.com/tour/detail/p3566821s2.html?ctm_ref=1" aria-label="跟团游名称:浙江普陀山风景区2日1晚跟团游,价格420元起,评分4.7分"></a>',
      '<a href="https://vacations.ctrip.com/tour/detail/p1s2.html" aria-label="跟团游名称:,价格1元起"></a>',
      '<a href="https://flights.ctrip.com/itinerary/roundtrip/SHA-KWE" aria-label="上海至贵阳往返机票,价格468元起"></a>',
      '<a href="https://user:pass@flights.ctrip.com/itinerary/roundtrip/SHA-DLC" aria-label="带凭据,价格1元起"></a>',
      '<a href="https://flights.ctrip.com/itinerary/roundtrip/bad" aria-label="坏航线,价格1元起"></a>',
    ].join('')
    expect(tours(html)).toEqual([
      { id: 'p3566821s2', title: '浙江普陀山风景区2日1晚跟团游', url: 'https://vacations.ctrip.com/tour/detail/p3566821s2.html' },
    ])
    expect(flights(html)).toEqual([
      { id: 'SHA-KWE', title: '上海至贵阳往返机票', url: 'https://flights.ctrip.com/itinerary/roundtrip/SHA-KWE' },
    ])
    expect(() => tours('<a href="https://flights.ctrip.com/itinerary/roundtrip/SHA-KWE" aria-label="机票,价格1元起"></a>')).toThrow('Invalid Ctrip tours')
    expect(() => flights('<html></html>')).toThrow('Invalid Ctrip flight deals')
  })
})
