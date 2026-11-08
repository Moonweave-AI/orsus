import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b13.ts'

function parser(sourceName: string, flow: 'F1' | 'F3' | 'F4' | 'F5') {
  const parse = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parse) throw new Error(`Missing parser: ${sourceName}/${flow}`)
  return parse
}

describe('Youku search orders', () => {
  const discovery = parser('优酷', 'F1')
  const ranking = parser('优酷', 'F4')
  const updates = parser('优酷', 'F5')
  const body = JSON.stringify({
    message: 'success',
    pageComponentList: [{
      componentMap: {
        1027: {
          data: [
            {
              showId: 'cdee9099d49b4137918b',
              titleDTO: { displayName: ' 哪吒 ' },
              leftButtonDTO: { action: { value: 'https://v.youku.com/v_show/id_XNjQ4NTM3ODA4OA==.html' } },
              publishTime: '2026-11-05 16:00:00',
            },
            {
              titleDTO: { displayName: '解说', action: { report: { scm: '20140669.search.rugc.video_XNjU3NjQ4OTYyOA==' } } },
              publishTime: 'soon',
            },
            { titleDTO: { displayName: '  ' }, showId: 'aaaaaaaaaaaaaaaa' },
            { titleDTO: { displayName: 'Off' }, leftButtonDTO: { action: { value: 'https://evil.test/a' } } },
            { titleDTO: { displayName: 'Secret' }, leftButtonDTO: { action: { value: 'https://user:pw@v.youku.com/v_show/id_x.html' } } },
            null,
          ],
        },
      },
    }],
  })

  it('keeps watch URLs and drops malformed rows', () => {
    expect(discovery(body)).toEqual([
      {
        id: 'cdee9099d49b4137918b',
        title: '哪吒',
        url: 'https://v.youku.com/v_show/id_XNjQ4NTM3ODA4OA==.html',
        publishedAt: '2026-11-05 16:00:00',
      },
      { id: 'XNjU3NjQ4OTYyOA==', title: '解说', url: 'https://v.youku.com/v_show/id_XNjU3NjQ4OTYyOA==.html' },
    ])
  })

  it('rejects a document that is not a search page', () => {
    expect(() => discovery('not json')).toThrow('Invalid Youku discovery')
    expect(() => discovery('{}')).toThrow('Invalid Youku discovery')
    expect(() => discovery('{"message":"success"}')).toThrow('Invalid Youku discovery')
    expect(() => ranking('{"message":"no","pageComponentList":[]}')).toThrow('Invalid Youku ranking')
    expect(() => updates('[]')).toThrow('Invalid Youku updates')
  })
})

describe('iQiyi documents', () => {
  const recommend = parser('爱奇艺', 'F1')
  const rank = parser('爱奇艺', 'F4')
  const updates = parser('爱奇艺', 'F5')

  it('keeps iqiyi.com pages and drops other rows', () => {
    expect(recommend(JSON.stringify({
      code: 0,
      items: [{
        title: '焦点图',
        data: [
          { title: ' 小城良方 ', page_url: 'http://www.iqiyi.com/v_eienwprun0.html', date: '2026-10-30' },
          { title: '广告', page_url: 'https://evil.test/a' },
          { title: '  ', page_url: 'https://www.iqiyi.com/v_blank.html' },
          { title: '播放', play_url: 'https://www.iqiyi.com/v_play.html', date: 'soon' },
          { title: '密钥', page_url: 'https://user:pw@www.iqiyi.com/v_secret.html' },
          null,
        ],
      }],
    }))).toEqual([
      { id: 'https://www.iqiyi.com/v_eienwprun0.html', title: '小城良方', url: 'https://www.iqiyi.com/v_eienwprun0.html', publishedAt: '2026-10-30' },
      { id: 'https://www.iqiyi.com/v_play.html', title: '播放', url: 'https://www.iqiyi.com/v_play.html' },
    ])
    expect(rank(JSON.stringify({
      code: 'A00000',
      data: [
        { album_name: ' 良方 ', album_play_url: 'http://www.iqiyi.com/a_13.html', period: '2026-10-30' },
        { album_name: 'Off', album_play_url: 'https://evil.test/a' },
        { album_name: ' ', album_play_url: 'https://www.iqiyi.com/a_blank.html' },
        null,
      ],
    }))).toEqual([
      { id: 'https://www.iqiyi.com/a_13.html', title: '良方', url: 'https://www.iqiyi.com/a_13.html', publishedAt: '2026-10-30' },
    ])
    expect(updates(JSON.stringify({
      code: 'A00000',
      data: { list: [{ name: ' 空枪 ', playUrl: 'http://iqiyi.com/v_kong.html', period: 'tomorrow' }, { name: 'No url' }] },
    }))).toEqual([
      { id: 'https://iqiyi.com/v_kong.html', title: '空枪', url: 'https://iqiyi.com/v_kong.html' },
    ])
  })

  it('rejects a document that is not the expected list', () => {
    expect(() => recommend('not json')).toThrow('Invalid iQiyi recommendations')
    expect(() => recommend('{"code":0}')).toThrow('Invalid iQiyi recommendations')
    expect(() => recommend('{"code":1,"items":[]}')).toThrow('Invalid iQiyi recommendations')
    expect(() => rank('{"code":"A00000","data":{}}')).toThrow('Invalid iQiyi rank')
    expect(() => updates('{"code":"A00000","data":{"list":{}}}')).toThrow('Invalid iQiyi updates')
  })
})

describe('Tencent Video channels', () => {
  const recommend = parser('腾讯视频', 'F1')
  const ranking = parser('腾讯视频', 'F4')
  const updates = parser('腾讯视频', 'F5')
  const body = JSON.stringify({
    ret: 0,
    data: {
      CardList: [
        { params: { title: '模块' } },
        { params: { title: ' 现在就出发 ', cid: 'mzc002001bk7moh', publish_date: '2026-10-10' } },
        { params: { title: 'Bad', cid: 'short' } },
        { params: { title: '   ', cid: 'mzc002001bk7moh' } },
        { children_list: { list: { cards: [{ params: { title: '折腰', cid: 'mzc00200kqpbtfg', publish_date: 'soon' } }] } } },
        null,
      ],
    },
  })

  it('keeps cover rows and drops malformed rows', () => {
    expect(recommend(body)).toEqual([
      { id: 'mzc002001bk7moh', title: '现在就出发', url: 'https://v.qq.com/x/cover/mzc002001bk7moh.html', publishedAt: '2026-10-10' },
      { id: 'mzc00200kqpbtfg', title: '折腰', url: 'https://v.qq.com/x/cover/mzc00200kqpbtfg.html' },
    ])
  })

  it('rejects a document that is not a channel page', () => {
    expect(() => recommend('not json')).toThrow('Invalid Tencent recommendations')
    expect(() => recommend('{"ret":0}')).toThrow('Invalid Tencent recommendations')
    expect(() => ranking('{"ret":1,"data":{"CardList":[]}}')).toThrow('Invalid Tencent ranking')
    expect(() => updates('[]')).toThrow('Invalid Tencent updates')
  })
})

describe('Futu community documents', () => {
  const videos = parser('富途牛牛社区', 'F1')
  const topics = parser('富途牛牛社区', 'F3')
  const headlines = parser('富途牛牛社区', 'F4')
  const flash = parser('富途牛牛社区', 'F5')

  it('keeps Futunn URLs and drops malformed rows', () => {
    expect(videos(JSON.stringify({
      code: 0,
      data: { videoList: { list: [
        { title: ' 选举 ', targetUrl: 'https://q.futunn.com/feed/117562827145220', timestamp: '1700000000' },
        { title: '备用', surl: 'https://q.futunn.com/nnq/hdetail?id=9' },
        { title: 'Off', targetUrl: 'https://evil.test/feed/1' },
        { title: '  ', targetUrl: 'https://q.futunn.com/feed/2' },
        null,
      ] } },
    }))).toEqual([
      { id: '117562827145220', title: '选举', url: 'https://q.futunn.com/feed/117562827145220', publishedAt: '2023-11-14T22:13:20.000Z' },
      { id: 'https://q.futunn.com/nnq/hdetail?id=9', title: '备用', url: 'https://q.futunn.com/nnq/hdetail?id=9' },
    ])
    expect(topics(JSON.stringify({
      code: 0,
      data: { data: { list: [
        { idx: '1359', title: ' 加密 ', url: 'https://news.futunn.com/news-topics/1359/crypto', timestamp: 1700000000 },
        { idx: '1', title: 'Off', url: 'http://news.futunn.com/news-topics/1/a' },
        { idx: '0', title: 'Zero', url: 'https://news.futunn.com/news-topics/0/a' },
      ] } },
    }))).toEqual([
      { id: '1359', title: '加密', url: 'https://news.futunn.com/news-topics/1359/crypto', publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
    expect(headlines(JSON.stringify({
      code: 0,
      data: { list: [
        { title: ' 要闻 ', url: 'https://news.futunn.com/post/1003524781/story', timestamp: '1700000000' },
        { title: '外站', url: 'https://evil.test/post/1' },
      ] },
    }))).toEqual([
      { id: '1003524781', title: '要闻', url: 'https://news.futunn.com/post/1003524781/story', publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
    expect(flash(JSON.stringify({
      code: 0,
      data: { data: { news: [
        { id: '1003538856', title: ' 快讯 ', detailUrl: 'https://news.futunn.com/flash/1003538856/bond', time: '1700000000' },
        { id: '2', title: 'Off', detailUrl: 'https://evil.test/flash/2' },
        { title: 'No id', detailUrl: 'https://news.futunn.com/flash/no-id' },
      ] } },
    }))).toEqual([
      { id: '1003538856', title: '快讯', url: 'https://news.futunn.com/flash/1003538856/bond', publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
  })

  it('rejects a document that is not the expected list', () => {
    expect(() => videos('not json')).toThrow('Invalid Futu videos')
    expect(() => videos('{"code":0}')).toThrow('Invalid Futu videos')
    expect(() => topics('{"code":0,"data":{}}')).toThrow('Invalid Futu topics')
    expect(() => headlines('{"code":1,"data":{"list":[]}}')).toThrow('Invalid Futu headlines')
    expect(() => flash('[]')).toThrow('Invalid Futu flash')
  })
})

describe('Pinduoduo recommendations', () => {
  const parse = parser('拼多多', 'F1')

  it('keeps numbered goods and drops malformed rows', () => {
    expect(parse(JSON.stringify({ goods_list: [
      { goods_id: 788260238478, goods_name: ' 手机壳 ' },
      { goods_id: 0, goods_name: 'Zero' },
      { goods_id: '12', goods_name: 'String id' },
      { goods_id: 3, goods_name: '   ' },
      null,
    ] }))).toEqual([
      { id: '788260238478', title: '手机壳', url: 'https://mobile.yangkeduo.com/goods.html?goods_id=788260238478' },
      { id: '12', title: 'String id', url: 'https://mobile.yangkeduo.com/goods.html?goods_id=12' },
    ])
  })

  it('rejects a document that is not the goods hub', () => {
    expect(() => parse('not json')).toThrow('Invalid Pinduoduo recommendations')
    expect(() => parse('{}')).toThrow('Invalid Pinduoduo recommendations')
    expect(() => parse('{"goods_list":{}}')).toThrow('Invalid Pinduoduo recommendations')
  })
})

describe('Google News publication search', () => {
  const adapter = inputSources.get('Google News')

  it('resolves a source name and rejects other inputs', () => {
    const url = adapter?.resolve('Reuters', 'F5')
    expect(url?.origin).toBe('https://news.google.com')
    expect(url?.pathname).toBe('/rss/search')
    expect(url?.searchParams.get('q')).toBe('source:Reuters')
    expect(url?.searchParams.get('hl')).toBe('en-US')
    expect(url?.searchParams.get('gl')).toBe('US')
    expect(url?.searchParams.get('ceid')).toBe('US:en')
    expect(adapter?.resolve('AP', 'F5')?.searchParams.get('q')).toBe('source:AP')
    expect(adapter?.resolve('A', 'F5')).toBeUndefined()
    expect(adapter?.resolve('The Verge', 'F5')).toBeUndefined()
    expect(adapter?.resolve('Reuters:extra', 'F5')).toBeUndefined()
    expect(adapter?.resolve('Reuters', 'F1')).toBeUndefined()
    expect(adapter?.resolve('Reuters', 'F4')).toBeUndefined()
  })
})
