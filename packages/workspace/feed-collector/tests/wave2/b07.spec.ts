import { expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b07.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const route = (sourceName: string, flow: string) => {
  const found = publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)
  if (!found?.parse) throw new Error(`missing ${sourceName} ${flow}`)
  return found
}

const hot = route('百度智能云社区', 'F4')
const articles = route('百度智能云社区', 'F5')
const focus = route('汽车之家', 'F1')
const rank = route('汽车之家', 'F4')
const news = route('汽车之家', 'F5')
const qyer = route('穷游', 'F4')
const stations = route('蜻蜓FM', 'F1')
const words = route('蜻蜓FM', 'F4')
const hot3dm = route('3DM游戏', 'F4')
const news3dm = route('3DM游戏', 'F5')
const hotAli = route('游侠网', 'F4')
const newsAli = route('游侠网', 'F5')
const trends = route('GETTR', 'F4')
const baidu = inputSources.get('百度智能云社区')!
const qingting = inputSources.get('蜻蜓FM')!
const game = inputSources.get('3DM游戏')!
const ali = inputSources.get('游侠网')!
const gettr = inputSources.get('GETTR')!

function nextData(pageProps: unknown): string {
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script>`
}

it('parses Baidu AI Cloud hot articles and the community article list', () => {
  expect(hot.parse!(JSON.stringify([
    { id: 3547357, title: ' Manual ' },
    { id: 1, title: ' ' },
    { title: 'Missing id' },
  ]))).toEqual([{ id: '3547357', title: 'Manual', url: 'https://developer.baidu.com/article/detail.html?id=3547357' }])
  expect(articles.parse!(JSON.stringify({ success: true, page: { result: [
    { id: 9405217, title: ' Parser ', introduction: ' Cheaper ', updatedAt: '2026-10-29T09:32:17Z' },
    { id: 2, title: 'Same', introduction: 'Same', updatedAt: 'yesterday' },
    { id: 'no', title: 'Bad' },
  ] } }))).toEqual([{
    id: '9405217', title: 'Parser', url: 'https://developer.baidu.com/article/detail.html?id=9405217',
    publishedAt: '2026-10-29T09:32:17Z', summary: 'Cheaper',
  }, { id: '2', title: 'Same', url: 'https://developer.baidu.com/article/detail.html?id=2' }])
  expect(() => hot.parse!('{}')).toThrow('Invalid Baidu AI Cloud hot articles')
  expect(() => hot.parse!('nope')).toThrow('Invalid Baidu AI Cloud hot articles')
  expect(() => articles.parse!('{"success":false}')).toThrow('Invalid Baidu AI Cloud articles')
  expect(baidu.resolve('speech', 'F3')?.href).toBe('https://cloud.baidu.com/api/bce_developer/article/list?pageNo=1&pageSize=20&productKey=speech')
  expect(baidu.resolve('ai-capabilities', 'F3')?.href).toContain('productKey=ai-capabilities')
  expect(baidu.resolve('Speech', 'F3')).toBeUndefined()
  expect(baidu.resolve('../speech', 'F3')).toBeUndefined()
  expect(baidu.resolve('speech', 'F5')).toBeUndefined()
  expect(baidu.parse!(JSON.stringify({ success: true, page: { result: [] } }))).toEqual([])
})

it('parses Autohome recommendations, the sales rank, and the news list', () => {
  const focusBody = nextData({ focusNewsData: { bigFocusData: [
    { longtitle: ' Mona ', landurl: 'http://www.autohome.com.cn/news/202611/1318141.html' },
    { longtitle: 'Other', landurl: 'https://example.com/news/202611/1.html' },
    { longtitle: ' ', landurl: 'https://www.autohome.com.cn/news/202611/2.html' },
  ] } })
  expect(focus.parse!(focusBody)).toEqual([{ id: '202611/1318141', title: 'Mona', url: 'https://www.autohome.com.cn/news/202611/1318141.html' }])
  expect(rank.url).toBe('https://www.autohome.com.cn/rank/1')
  expect(rank.parse!(nextData({ listRes: { list: [
    { seriesid: '5769', seriesname: ' Model Y ', rank: '01', salecount: 50359, priceinfo: '26.35万' },
    { seriesid: 1, seriesname: ' ' },
    { seriesid: '7806', seriesname: '星愿', rank: '02', salecount: 44275 },
  ] } }))).toEqual([
    { id: '5769', title: 'Model Y', url: 'https://www.autohome.com.cn/5769/', summary: '26.35万' },
    { id: '7806', title: '星愿', url: 'https://www.autohome.com.cn/7806/' },
  ])
  const page = '<ul class="article"><li><a href="//www.autohome.com.cn/news/202611/1318189.html#pvareaid=1"><h3>Chery &amp; T11</h3></a></li><li><a href="//www.autohome.com.cn/news/202611/1318189.html"><h3>Chery &amp; T11</h3></a></li><li><a href="//www.autohome.com.cn/news/202611/8.html"><h3> </h3></a></li></ul>'
  expect(news.parse!(page)).toEqual([{ id: '202611/1318189', title: 'Chery & T11', url: 'https://www.autohome.com.cn/news/202611/1318189.html' }])
  expect(() => focus.parse!('<html></html>')).toThrow('Invalid Autohome recommendations')
  expect(() => focus.parse!(nextData({ focusNewsData: {} }))).toThrow('Invalid Autohome recommendations')
  expect(() => focus.parse!(nextData({ focusNewsData: { bigFocusData: [] } }))).toThrow('Invalid Autohome recommendations')
  expect(() => rank.parse!(nextData({}))).toThrow('Invalid Autohome sales rank')
  expect(() => news.parse!('<html></html>')).toThrow('Invalid Autohome news')
  expect(() => news.parse!('<ul class="article"></ul>')).toThrow('Invalid Autohome news')
})

it('parses Qyer featured threads and drops a blank image title', () => {
  const html = '<a href="https://bbs.qyer.com/thread-3973449-1.html" class="cs-cover"><img alt="Linfen &amp; China"></a><a href="https://bbs.qyer.com/thread-1-1.html"><img alt=" "></a>'
  expect(qyer.parse!(html)).toEqual([{ id: '3973449', title: 'Linfen & China', url: 'https://bbs.qyer.com/thread-3973449-1.html' }])
  expect(() => qyer.parse!('<html></html>')).toThrow('Invalid Qyer threads')
  expect(() => qyer.parse!('bbs.qyer.com/thread-1')).toThrow('Invalid Qyer threads')
})

it('parses Qingting stations, hot words, and one channel', async () => {
  expect(stations.parse!(JSON.stringify({ Success: 'ok', Data: [
    { content_id: 4891, content_type: 'channel', title: ' Chengdu ', nowplaying: 'News' },
    { content_id: 2, content_type: 'replay', title: 'Skip' },
    { content_id: 3, content_type: 'channel', title: ' ' },
  ] }))).toEqual([{ id: '4891', title: 'Chengdu', url: 'https://www.qtfm.cn/radios/4891', summary: 'News' }])
  expect(words.parse!(JSON.stringify({ data: [
    { name: '全部', hot_keywords: [' 三体 ', '三体', ' ', 'x'.repeat(41)] },
    { name: '空' },
  ] }))).toEqual([{ id: '三体', title: '三体', url: 'https://www.qtfm.cn/search/?keyword=%E4%B8%89%E4%BD%93' }])
  expect(() => stations.parse!('{"Success":"no"}')).toThrow('Invalid Qingting stations')
  expect(() => stations.parse!('nope')).toThrow('Invalid Qingting stations')
  expect(() => words.parse!('{}')).toThrow('Invalid Qingting hot words')
  expect(qingting.resolve('397220', 'F5')?.href).toBe('https://i.qtfm.cn/capi/v3/channel/397220?user_id=null')
  expect(qingting.resolve('12', 'F5')).toBeUndefined()
  expect(qingting.resolve('397220', 'F1')).toBeUndefined()
  const version = '4439623107420a02714d82cd38ee786a'
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const href = requestUrl(input)
    if (href.includes('/capi/v3/channel/')) return Response.json({ data: { v: version, title: 'Show' } })
    return Response.json({ data: { programs: [
      { id: 18081486, title: ' Episode ', update_time: '2021-05-27 11:00:31' },
      { id: 2, title: ' ' },
      { id: 'bad', title: 'Nope' },
    ] } })
  })
  expect(await qingting.readFixed!(qingting.resolve('397220', 'F5')!, fetch)).toEqual([{
    id: '18081486', title: 'Episode', url: 'https://www.qtfm.cn/channels/397220/programs/18081486/', publishedAt: '2021-05-27 11:00:31',
  }])
  expect(requestUrl(fetch.mock.calls[1]?.[0])).toBe(`https://i.qtfm.cn/capi/channel/397220/programs/${version}?curpage=1&pagesize=20&order=desc`)
  const idle = vi.fn<typeof globalThis.fetch>()
  await expect(qingting.readFixed!(new URL('https://i.qtfm.cn/capi/v3/channel/12'), idle)).rejects.toThrow('Invalid Qingting channel')
  await expect(qingting.readFixed!(new URL('https://i.qtfm.cn/capi/v3/channel/397220?user_id=9'), idle)).rejects.toThrow('Invalid Qingting channel')
  expect(idle).not.toHaveBeenCalled()
  await expect(qingting.readFixed!(qingting.resolve('397220', 'F5')!, vi.fn<typeof globalThis.fetch>(async () => new Response('no', { status: 502 })))).rejects.toThrow('Qingting returned HTTP 502')
  await expect(qingting.readFixed!(qingting.resolve('397220', 'F5')!, vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: {} })))).rejects.toThrow('Invalid Qingting channel')
  await expect(qingting.readFixed!(qingting.resolve('397220', 'F5')!, vi.fn<typeof globalThis.fetch>(async (input) => {
    if (requestUrl(input).includes('/programs/')) return Response.json({})
    return Response.json({ data: { v: version } })
  }))).rejects.toThrow('Invalid Qingting programs')
  await expect(qingting.readFixed!(qingting.resolve('397220', 'F5')!, vi.fn<typeof globalThis.fetch>(async (input) => {
    if (requestUrl(input).includes('/programs/')) return new Response('no', { status: 503 })
    return Response.json({ data: { v: version } })
  }))).rejects.toThrow('Qingting returned HTTP 503')
})

it('parses 3DM hot news, the article list, and a section id', () => {
  const hotPage = '近期热门<a href="https://www.3dmgame.com/news/202611/3958893.html" target="_blank"><i></i>Robot &amp; price</a><a href="https://www.3dmgame.com/news/202611/1.html"><i></i> </a>'
  expect(hot3dm.parse!(hotPage)).toEqual([{ id: '202611/3958893', title: 'Robot & price', url: 'https://www.3dmgame.com/news/202611/3958893.html' }])
  const list = '<a href="https://www.3dmgame.com/news/202611/3959028.html" class="bt">Workshop</a><span class="time">2026-11-05 16:10:45</span><a href="https://www.3dmgame.com/news/202611/2.html" class="bt"> </a>'
  expect(news3dm.parse!(`class="bt"${list}`)).toEqual([{
    id: '202611/3959028', title: 'Workshop', url: 'https://www.3dmgame.com/news/202611/3959028.html', publishedAt: '2026-11-05 16:10:45',
  }])
  expect(game.parse!(list)).toEqual([{
    id: '202611/3959028', title: 'Workshop', url: 'https://www.3dmgame.com/news/202611/3959028.html', publishedAt: '2026-11-05 16:10:45',
  }])
  expect(game.resolve('game', 'F3')?.href).toBe('https://www.3dmgame.com/news/game/')
  expect(game.resolve('news_36_1', 'F3')).toBeUndefined()
  expect(game.resolve('game', 'F4')).toBeUndefined()
  expect(() => hot3dm.parse!('<html></html>')).toThrow('Invalid 3DM hot news')
  expect(() => hot3dm.parse!('近期热门')).toThrow('Invalid 3DM hot news')
  expect(() => news3dm.parse!('<html></html>')).toThrow('Invalid 3DM news')
  expect(() => game.parse!('class="bt"')).toThrow('Invalid 3DM news')
})

it('parses Ali213 hot picks, the latest list, and a section id', () => {
  const hotPage = '>热门精选<<a href="https://www.ali213.net/news/html/2026-11/1051479.html" class="item sm hashover"><div class="infotit">Zone &amp; War</div></a>>推荐阅读<'
  expect(hotAli.parse!(hotPage)).toEqual([{ id: '2026-11/1051479', title: 'Zone & War', url: 'https://www.ali213.net/news/html/2026-11/1051479.html' }])
  const list = '<a href="https://www.ali213.net/news/html/2026-11/1052233.html" title="Hotel &amp; fare">'
  expect(newsAli.parse!(list)).toEqual([{ id: '2026-11/1052233', title: 'Hotel & fare', url: 'https://www.ali213.net/news/html/2026-11/1052233.html' }])
  expect(ali.resolve('zl', 'F3')?.href).toBe('https://www.ali213.net/news/zl/')
  expect(ali.resolve('new', 'F3')).toBeUndefined()
  expect(ali.resolve('game', 'F5')).toBeUndefined()
  expect(() => hotAli.parse!('>热门精选<')).toThrow('Invalid Ali213 hot news')
  expect(() => hotAli.parse!('>推荐阅读<')).toThrow('Invalid Ali213 hot news')
  expect(() => newsAli.parse!('<html></html>')).toThrow('Invalid Ali213 news')
  expect(() => ali.parse!('/news/html/')).toThrow('Invalid Ali213 news')
})

it('parses GETTR trends and a public following list', () => {
  const postedAt = new Date(1_793_870_693_064).toISOString()
  expect(trends.parse!(JSON.stringify({
    rc: 'OK',
    result: {
      data: { list: [
        { activity: { pstid: 'p45fr9ye0e5' } },
        { activity: { pstid: 'pblank' } },
        { activity: { tgt_id: 'not-a-post' } },
      ] },
      aux: { post: { p45fr9ye0e5: { txt: 'Pakistan\nmore', cdate: 1_793_870_693_064 }, pblank: { txt: ' ' } } },
    },
  }))).toEqual([{ id: 'p45fr9ye0e5', title: 'Pakistan', url: 'https://gettr.com/post/p45fr9ye0e5', publishedAt: postedAt }])
  expect(gettr.parse!(JSON.stringify({
    rc: 'OK',
    result: { data: { list: ['gettr', '../x', 'ab'] }, aux: { uinf: { gettr: { ousername: ' GETTR ' } } } },
  }))).toEqual([{ id: 'gettr', title: 'GETTR', url: 'https://gettr.com/user/gettr' }, { id: 'ab', title: 'ab', url: 'https://gettr.com/user/ab' }])
  expect(gettr.resolve('gettrcreatorday', 'F2')?.href).toBe('https://api.gettr.com/u/user/gettrcreatorday/followings?offset=0&max=20')
  expect(gettr.resolve('bad/name', 'F2')).toBeUndefined()
  expect(gettr.resolve('gettr', 'F4')).toBeUndefined()
  expect(() => trends.parse!('{"rc":"ERR"}')).toThrow('Invalid GETTR trends')
  expect(() => trends.parse!('nope')).toThrow('Invalid GETTR trends')
  expect(() => gettr.parse!('{"rc":"OK"}')).toThrow('Invalid GETTR follows')
})
