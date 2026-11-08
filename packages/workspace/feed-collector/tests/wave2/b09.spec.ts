import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b09.ts'

const parse = (name: string, flow: string) => publicRoutes.find(route => route.sourceName === name && route.flow === flow)!.parse!
const publishedAt = '2023-11-14T22:13:20.000Z'
const userId = '1556564194374926'

describe('b09 public parsers', () => {
  it('reads Eastmoney news, sectors, and filings, and drops malformed rows', () => {
    const news = parse('东方财富', 'F1')
    const sectors = parse('东方财富', 'F3')
    const filings = parse('东方财富', 'F5')
    expect(news(JSON.stringify({ code: '1', data: { fastNewsList: [
      { code: '202611053923571548', title: ' 特斯拉 ', showTime: '2026-11-05 17:10:43', summary: '盘前' },
      { code: '202611053923571549', title: '无时间', summary: '无时间' },
      { code: '202611053923571550', title: '坏时间', showTime: 'tomorrow' },
      { code: '12', title: '短' },
      { title: '无编号' },
    ] } }))).toEqual([
      { id: '202611053923571548', title: '特斯拉', url: 'https://finance.eastmoney.com/a/202611053923571548.html', publishedAt: '2026-11-05 17:10:43', summary: '盘前' },
      { id: '202611053923571549', title: '无时间', url: 'https://finance.eastmoney.com/a/202611053923571549.html' },
      { id: '202611053923571550', title: '坏时间', url: 'https://finance.eastmoney.com/a/202611053923571550.html' },
    ])
    expect(sectors(JSON.stringify({ rc: 0, data: { diff: [{ f12: 'BK1316', f14: ' 光伏辅材 ' }, { f12: '600519', f14: '茅台' }, { f14: '无名' }] } }))).toEqual([{ id: 'BK1316', title: '光伏辅材', url: 'https://quote.eastmoney.com/bk/90.BK1316.html' }])
    expect(filings(JSON.stringify({ success: 1, data: { list: [
      { art_code: 'AN202611051831456109', title: ' 过户 ', notice_date: '2026-11-06 00:00:00', codes: [{ stock_code: '002628' }] },
      { art_code: 'AN202611051831456110', title: '无日期', codes: [{ stock_code: '002628' }] },
      { art_code: 'AN202611051831456111', title: '坏代码', codes: [{ stock_code: '12345' }] },
      { art_code: 'AN202611051831456112', title: '无列表' },
      { art_code: 'AN1', title: '短', codes: [{ stock_code: '002628' }] },
      { art_code: 'AN202611051831456109', title: '无代码', codes: [] },
    ] } }))).toEqual([
      { id: 'AN202611051831456109', title: '过户', url: 'https://data.eastmoney.com/notices/detail/002628/AN202611051831456109.html', publishedAt: '2026-11-06 00:00:00' },
      { id: 'AN202611051831456110', title: '无日期', url: 'https://data.eastmoney.com/notices/detail/002628/AN202611051831456110.html' },
    ])
    expect(() => news('{}')).toThrow('Invalid Eastmoney news')
    expect(() => news(JSON.stringify({ code: '0', data: { fastNewsList: [] } }))).toThrow('Invalid Eastmoney news')
    expect(() => sectors('{"rc":1}')).toThrow('Invalid Eastmoney sectors')
    expect(() => filings(JSON.stringify({ success: 0, data: { list: [] } }))).toThrow('Invalid Eastmoney announcements')
  })

  it('reads Douyin recommendations and the hot search, and drops malformed rows', () => {
    const feed = parse('抖音', 'F1')
    const hot = parse('抖音', 'F4')
    expect(feed(JSON.stringify({ status_code: 0, aweme_list: [
      { aweme_id: '7703901729477916901', desc: ' 语文 ', create_time: 1700000000 },
      { aweme_id: '7703901729477916903', desc: '无时间' },
      { aweme_id: '7703901729477916904', desc: '零', create_time: 0 },
      { aweme_id: '7703901729477916905', desc: '小数', create_time: 1.5 },
      { aweme_id: '7703901729477916906', desc: '短串', create_time: '170000000' },
      { aweme_id: '7703901729477916907', desc: '对象', create_time: {} },
      { aweme_id: '7703901729477916908', caption: ' 字幕 ' },
      { aweme_id: '7703901729477916909', desc: '远', create_time: 86400000000000 },
      { aweme_id: '12', desc: '短' },
      { aweme_id: '7703901729477916902', desc: ' ', caption: '' },
    ] }))).toEqual([
      { id: '7703901729477916901', title: '语文', url: 'https://www.douyin.com/video/7703901729477916901', publishedAt },
      { id: '7703901729477916903', title: '无时间', url: 'https://www.douyin.com/video/7703901729477916903' },
      { id: '7703901729477916904', title: '零', url: 'https://www.douyin.com/video/7703901729477916904' },
      { id: '7703901729477916905', title: '小数', url: 'https://www.douyin.com/video/7703901729477916905' },
      { id: '7703901729477916906', title: '短串', url: 'https://www.douyin.com/video/7703901729477916906' },
      { id: '7703901729477916907', title: '对象', url: 'https://www.douyin.com/video/7703901729477916907' },
      { id: '7703901729477916908', title: '字幕', url: 'https://www.douyin.com/video/7703901729477916908' },
      { id: '7703901729477916909', title: '远', url: 'https://www.douyin.com/video/7703901729477916909' },
    ])
    expect(hot(JSON.stringify({ status_code: 0, data: { word_list: [
      { sentence_id: 2731081, word: ' 放假 ', event_time: 1700000000 },
      { sentence_id: 'x', word: '坏' },
      { sentence_id: '2', word: ' ' },
    ] } }))).toEqual([{ id: '2731081', title: '放假', url: `https://www.douyin.com/search/${encodeURIComponent('放假')}`, publishedAt }])
    expect(() => feed('{"status_code":0}')).toThrow('Invalid Douyin feed')
    expect(() => hot(JSON.stringify({ status_code: 5, data: { word_list: [] } }))).toThrow('Invalid Douyin hot list')
  })

  it('reads Kuaishou hot words and Bluesky follows, feeds, and trends', () => {
    const hot = parse('快手', 'F4')
    const follows = parse('Bluesky', 'F2')
    const feeds = parse('Bluesky', 'F3')
    const trends = parse('Bluesky', 'F4')
    expect(hot(JSON.stringify({ data: { visionHotRank: { result: 1, items: [{ id: '放假', name: ' 放假 ' }, { name: ' ' }, { name: '只有名字' }] } } }))).toEqual([
      { id: '放假', title: '放假', url: `https://www.kuaishou.com/search/video?searchKey=${encodeURIComponent('放假')}` },
      { id: '只有名字', title: '只有名字', url: `https://www.kuaishou.com/search/video?searchKey=${encodeURIComponent('只有名字')}` },
    ])
    expect(follows(JSON.stringify({ follows: [{ handle: 'Bsky.App', displayName: ' Bluesky ', description: ' official ' }, { handle: 'not a handle', displayName: 'Bad' }, { handle: 'ok.bsky.social' }] }))).toEqual([
      { id: 'bsky.app', title: 'Bluesky', url: 'https://bsky.app/profile/bsky.app', summary: 'official' },
      { id: 'ok.bsky.social', title: 'ok.bsky.social', url: 'https://bsky.app/profile/ok.bsky.social' },
    ])
    expect(feeds(JSON.stringify({ feeds: [
      { uri: 'at://did:plc:3guzzweuqraryl3rdkimjamk/app.bsky.feed.generator/for-you', displayName: ' For You ', description: ' mix ', creator: { handle: 'SpaceCowboy17.bsky.social' } },
      { uri: 'at://did:plc:3guzzweuqraryl3rdkimjamk/app.bsky.feed.generator/bare', creator: { handle: 'a.bsky.social' } },
      { displayName: 'No uri', creator: { handle: 'a.bsky.social' } },
      { uri: 'at://did:plc:short/app.bsky.feed.generator/x', displayName: 'Bad', creator: { handle: 'a.bsky.social' } },
      { uri: 'at://did:plc:3guzzweuqraryl3rdkimjamk/app.bsky.feed.generator/no-creator', displayName: 'No' },
    ] }))).toEqual([{
      id: 'at://did:plc:3guzzweuqraryl3rdkimjamk/app.bsky.feed.generator/for-you',
      title: 'For You',
      url: 'https://bsky.app/profile/spacecowboy17.bsky.social/feed/for-you',
      summary: 'mix',
    }, {
      id: 'at://did:plc:3guzzweuqraryl3rdkimjamk/app.bsky.feed.generator/bare',
      title: 'bare',
      url: 'https://bsky.app/profile/a.bsky.social/feed/bare',
    }])
    expect(trends(JSON.stringify({ topics: [
      { link: '/profile/did:plc:qrz3lhbyuxbeilrc6nekdqme/feed/fb7b005a5b87', topic: ' Zelda ', description: ' reviews ' },
      { link: '/profile/evil/feed/../x', topic: 'Bad' },
      { link: '/profile/did:plc:qrz3lhbyuxbeilrc6nekdqme/feed/abc', topic: ' ' },
    ] }))).toEqual([{ id: '/profile/did:plc:qrz3lhbyuxbeilrc6nekdqme/feed/fb7b005a5b87', title: 'Zelda', url: 'https://bsky.app/profile/did:plc:qrz3lhbyuxbeilrc6nekdqme/feed/fb7b005a5b87', summary: 'reviews' }])
    expect(() => hot('{"data":{}}')).toThrow('Invalid Kuaishou hot rank')
    expect(() => follows('{}')).toThrow('Invalid Bluesky follows')
    expect(() => feeds('{"feeds":{}}')).toThrow('Invalid Bluesky feeds')
    expect(() => trends('[]')).toThrow('Invalid Bluesky trends')
  })

  it('reads the Juejin frontend section and drops malformed articles', () => {
    const articles = parse('稀土掘金', 'F3')
    expect(articles(JSON.stringify({ err_no: 0, data: [
      { article_id: '7699673660088582184', article_info: { title: ' Coffee ', ctime: '1700000000', brief_content: ' talk ' } },
      { article_id: '12', article_info: { title: '短' } },
      { article_info: { title: '无编号' } },
    ] }))).toEqual([{ id: '7699673660088582184', title: 'Coffee', url: 'https://juejin.cn/post/7699673660088582184', publishedAt, summary: 'talk' }])
    expect(() => articles(JSON.stringify({ err_no: 2, data: [] }))).toThrow('Invalid Juejin articles')
    expect(() => articles('{"err_no":0}')).toThrow('Invalid Juejin articles')
  })
})

describe('b09 Juejin account feeds', () => {
  const adapter = inputSources.get('稀土掘金')!

  it('accepts a user id for follows and articles only', () => {
    expect(adapter.resolve(userId, 'F2')?.href).toBe(`https://api.juejin.cn/user_api/v1/follow/followees?user_id=${userId}&cursor=0&limit=20`)
    expect(adapter.resolve(userId, 'F5')?.href).toBe(`https://api.juejin.cn/content_api/v1/article/query_list?user_id=${userId}`)
    expect(adapter.resolve('12', 'F2')).toBeUndefined()
    expect(adapter.resolve(`${userId}12345`, 'F5')).toBeUndefined()
    expect(adapter.resolve(userId, 'F3')).toBeUndefined()
    expect(adapter.resolve(userId, 'F1')).toBeUndefined()
  })

  it('reads follows and articles, and rejects a bad user document', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ err_no: 0, data: { data: [{ user_id: '2189882892232029', user_name: ' 王中阳 ', description: ' AI ' }, { user_id: '12', user_name: '短' }] } }))
      .mockResolvedValueOnce(Response.json({ err_no: 0, data: [{ article_id: '7699673660088582184', article_info: { title: ' Coffee ', ctime: 1700000000 } }, { article_id: '12', article_info: { title: '短' } }] }))
      .mockResolvedValueOnce(new Response('no', { status: 502 }))
      .mockResolvedValueOnce(new Response('no', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ err_no: 0, data: {} }))
    expect(await adapter.readFixed!(adapter.resolve(userId, 'F2')!, fetch)).toEqual([{ id: '2189882892232029', title: '王中阳', url: 'https://juejin.cn/user/2189882892232029', summary: 'AI' }])
    expect(await adapter.readFixed!(adapter.resolve(userId, 'F5')!, fetch)).toEqual([{ id: '7699673660088582184', title: 'Coffee', url: 'https://juejin.cn/post/7699673660088582184', publishedAt }])
    const posted = fetch.mock.calls[1]?.[1]
    expect(posted).toMatchObject({ method: 'POST' })
    expect(posted?.body).toContain(userId)
    await expect(adapter.readFixed!(adapter.resolve(userId, 'F5')!, fetch)).rejects.toThrow('Juejin articles returned HTTP 502')
    await expect(adapter.readFixed!(adapter.resolve(userId, 'F2')!, fetch)).rejects.toThrow('Juejin follows returned HTTP 503')
    await expect(adapter.readFixed!(adapter.resolve(userId, 'F2')!, fetch)).rejects.toThrow('Invalid Juejin follows')
    await expect(adapter.readFixed!(new URL('https://api.juejin.cn/content_api/v1/article/query_list?user_id=12'), fetch)).rejects.toThrow('Invalid Juejin user')
    await expect(adapter.readFixed!(new URL(`https://api.juejin.cn/other?user_id=${userId}`), fetch)).rejects.toThrow('Invalid Juejin user')
  })
})
