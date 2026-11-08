import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b01.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)

describe('b01 public parsers', () => {
  it('reads SSPAI Matrix and the separate Hot Content endpoint in provider order', () => {
    const matrix = route('少数派', 'F3')?.parse
    const hot = route('少数派', 'F4')
    const parseHot = hot?.parse
    if (!matrix || !parseHot) throw new Error('Missing SSPAI parser')
    expect(matrix(JSON.stringify({ list: [
      { id: 118091, title: ' Glancelet ', released_at: 1793756470 },
      { id: 2, title: ' ' },
    ] }))).toEqual([{ id: '118091', title: 'Glancelet', url: 'https://sspai.com/post/118091', publishedAt: '2026-11-04T01:41:10.000Z' }])
    expect(hot.url).toBe('https://sspai.com/api/v1/article/hot/page/get?limit=10&offset=0')
    expect(parseHot(JSON.stringify({ error: 0, data: [
      { id: 118541, title: ' 新玩意 ', released_time: 1793869888 },
      { id: 118546, title: ' MacBook Pro ', released_time: 1793887251 },
    ] }))).toEqual([
      { id: '118541', title: '新玩意', url: 'https://sspai.com/post/118541', publishedAt: '2026-11-05T09:11:28.000Z' },
      { id: '118546', title: 'MacBook Pro', url: 'https://sspai.com/post/118546', publishedAt: '2026-11-05T14:00:51.000Z' },
    ])
    expect(() => matrix('{"list":{}}')).toThrow('Invalid SSPAI Matrix')
    expect(() => parseHot(JSON.stringify({ error: 1, data: [] }))).toThrow('Invalid SSPAI hot articles')
    expect(route('少数派', 'F5')).toBeUndefined()
  })

  it('keeps Wallstreetcn daily hot articles and live wires and drops a mismatched link', () => {
    const hot = route('华尔街见闻', 'F4')?.parse
    const live = route('华尔街见闻', 'F5')?.parse
    if (!hot || !live) throw new Error('Missing Wallstreetcn parser')
    expect(hot(JSON.stringify({ code: 20000, data: { day_items: [
      { id: 3785134, title: ' 热门 ', uri: 'https://wallstreetcn.com/articles/3785134', display_time: 1793835037 },
      { id: 12, title: 'Moved', uri: 'https://evil.test/articles/12' },
    ] } }))).toEqual([{ id: '3785134', title: '热门', url: 'https://wallstreetcn.com/articles/3785134', publishedAt: '2026-11-04T23:30:37.000Z' }])
    expect(live(JSON.stringify({ code: 20000, data: { items: [
      { id: 3194963, title: '', content_text: ' 快讯 ', uri: 'https://wallstreetcn.com/livenews/3194963', display_time: 1793871000 },
      { id: 4, title: ' ', content_text: ' ', uri: 'https://wallstreetcn.com/livenews/4' },
    ] } }))).toEqual([{ id: '3194963', title: '快讯', url: 'https://wallstreetcn.com/livenews/3194963', publishedAt: '2026-11-05T09:30:00.000Z' }])
    expect(() => hot('{"code":20000,"data":{}}')).toThrow('Invalid Wallstreetcn hot articles')
    expect(() => live('nope')).toThrow('Invalid Wallstreetcn live')
  })

  it('keeps CLS hot and depth articles and drops ads and duplicate ids', () => {
    const hot = route('财联社', 'F4')?.parse
    const depth = route('财联社', 'F5')?.parse
    if (!hot || !depth) throw new Error('Missing CLS parser')
    expect(hot(JSON.stringify({ errno: 0, data: [
      { id: 2525668, title: ' 早报 ', ctime: 1793864530 },
      { id: 2525668, title: '重复' },
      { id: 9, title: '广告', is_ad: true },
    ] }))).toEqual([{ id: '2525668', title: '早报', url: 'https://www.cls.cn/detail/2525668', publishedAt: '2026-11-05T07:42:10.000Z' }])
    expect(depth(JSON.stringify({ errno: 0, data: { top_article: [{ id: 2526177, title: ' 头条 ' }], depth_list: [{ id: 2526177, title: '重复' }, { id: 8, title: ' ' }] } }))).toEqual([{
      id: '2526177', title: '头条', url: 'https://www.cls.cn/detail/2526177',
    }])
    expect(() => hot('{"errno":1,"data":[]}')).toThrow('Invalid CLS hot articles')
    expect(() => depth('{"data":{}}')).toThrow('Invalid CLS depth')
    expect(route('财联社', 'F4')?.url).not.toContain('rsshub.app')
  })

  it('keeps TapTap new and hot games and drops an advertisement', () => {
    const parse = route('TapTap', 'F4')?.parse
    if (!parse) throw new Error('Missing TapTap parser')
    expect(parse(JSON.stringify({ success: true, data: { list: [
      { is_ad: false, type: 'app', app: { id: 168332, title: ' 原神 ', released_time: 1793244998 } },
      { is_ad: true, type: 'app', app: { id: 1, title: 'Ad' } },
      { is_ad: false, type: 'moment', app: { id: 2, title: 'Post' } },
    ] } }))).toEqual([{ id: '168332', title: '原神', url: 'https://www.taptap.cn/app/168332', publishedAt: '2026-10-29T03:36:38.000Z' }])
    expect(() => parse('{"data":{}}')).toThrow('Invalid TapTap chart')
    expect(() => parse('{"success":false,"data":{"list":[]}}')).toThrow('Invalid TapTap chart')
    expect(route('TapTap', 'F1')?.url).toContain('type_name=new')
    expect(route('TapTap', 'F4')?.url).toContain('type_name=hot')
    expect(route('TapTap', 'F4')?.url).toContain('limit=15')
    expect(route('TapTap', 'F1')?.parse).toBe(parse)
  })

  it('keeps AcFun articles and rank videos and drops a row without an id', () => {
    const articles = route('AcFun', 'F3')?.parse
    const rank = route('AcFun', 'F4')?.parse
    if (!articles || !rank) throw new Error('Missing AcFun parser')
    expect(articles(JSON.stringify({ result: 0, data: [
      { articleId: 48963229, title: ' 文章 ', createTime: 1793788924000 },
      { articleId: 0, title: 'Zero' },
    ] }))).toEqual([{ id: '48963229', title: '文章', url: 'https://www.acfun.cn/a/ac48963229', publishedAt: '2026-11-04T10:42:04.000Z' }])
    expect(rank(JSON.stringify({ result: 0, rankList: [
      { contentId: 48961067, contentTitle: ' 排行 ', contributeTime: 1793788251880 },
      { contentId: 3, title: ' ' },
    ] }))).toEqual([{ id: '48961067', title: '排行', url: 'https://www.acfun.cn/v/ac48961067', publishedAt: '2026-11-04T10:30:51.880Z' }])
    expect(() => articles('{"result":1,"data":[]}')).toThrow('Invalid AcFun articles')
    expect(() => rank('{"result":0}')).toThrow('Invalid AcFun rank')
  })

  it('points Chiphell forum, hot, and review feeds at the origin RSS', () => {
    expect(route('Chiphell', 'F3')?.url).toBe('https://www.chiphell.com/forum.php?mod=rss')
    expect(route('Chiphell', 'F3')?.parse).toBeUndefined()
    expect(route('Chiphell', 'F4')?.url).toBe('https://www.chiphell.com/forum.php?mod=guide&view=hot&rss=1')
    expect(route('Chiphell', 'F5')?.url).toBe('https://www.chiphell.com/portal.php?mod=rss&catid=1')
    for (const item of publicRoutes) expect(item.url).not.toContain('rsshub.app')
  })
})

describe('b01 input readers', () => {
  it('selects a TapTap forum and changelog and drops a moment whose link does not match its id', async () => {
    const adapter = inputSources.get('TapTap')
    if (!adapter?.readFixed) throw new Error('Missing TapTap adapter')
    expect(adapter.resolve('60809', 'F3')?.pathname).toBe('/webapiv2/group/v1/detail')
    expect(adapter.resolve('60809', 'F5')?.searchParams.get('app_id')).toBe('60809')
    expect(adapter.resolve('../60809', 'F5')).toBeUndefined()
    expect(adapter.resolve('60809', 'F4')).toBeUndefined()
    const fetch = async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      if (url.pathname.endsWith('/detail')) return Response.json({ data: { group: { id: 46137 } } })
      if (url.pathname.endsWith('/by-group')) return Response.json({ data: { list: [
        { moment: { id_str: '867192698681950902', created_time: 1793807651, topic: { summary: ' 帖子 ' }, sharing: { url: 'https://www.taptap.cn/moment/867192698681950902' } } },
        { moment: { id_str: '12', topic: { summary: 'Moved' }, sharing: { url: 'https://evil.test/moment/12' } } },
      ] } })
      return new Response('no', { status: 404 })
    }
    expect(await adapter.readFixed(adapter.resolve('60809', 'F3')!, fetch)).toEqual([{
      id: '867192698681950902', title: '帖子', url: 'https://www.taptap.cn/moment/867192698681950902', publishedAt: '2026-11-04T15:54:11.000Z',
    }])
    const updates = async () => Response.json({ data: { list: [
      { version_label: '6.8.0 (662)', update_date: 1793350803, whatsnew: { text: '<div> Hello </div>' } },
      { version_label: '../bad', update_date: 1, whatsnew: { text: 'Bad' } },
    ] } })
    expect(await adapter.readFixed(adapter.resolve('60809', 'F5')!, updates)).toEqual([{
      id: '60809:6.8.0 (662)', title: 'Hello', url: 'https://www.taptap.cn/app/60809', publishedAt: '2026-10-30T09:00:03.000Z',
    }])
    await expect(adapter.readFixed(adapter.resolve('60809', 'F3')!, async () => Response.json({ data: { group: {} } }))).rejects.toThrow('Invalid TapTap forum')
    await expect(adapter.readFixed(adapter.resolve('60809', 'F5')!, async () => new Response('no', { status: 502 }))).rejects.toThrow('Invalid TapTap updates returned HTTP 502')
  })

  it('selects a Lofter blog and collection and drops a post on another host', async () => {
    const adapter = inputSources.get('LOFTER')
    if (!adapter?.readFixed) throw new Error('Missing Lofter adapter')
    expect(adapter.resolve('i', 'F5')?.searchParams.get('blogdomain')).toBe('i.lofter.com')
    expect(adapter.resolve('552041', 'F3')?.searchParams.get('collectionid')).toBe('552041')
    expect(adapter.resolve('bad/name', 'F5')).toBeUndefined()
    expect(adapter.resolve('i', 'F1')).toBeUndefined()
    expect(adapter.resolve('i', 'F3')).toBeUndefined()
    const post = { id: 11733682109, title: ' 规范 ', blogPageUrl: 'https://i.lofter.com/post/4a3a_2bb61c7bd', publishTime: 1710399560863 }
    const fetch = async () => Response.json({ meta: { status: 200 }, response: { posts: [{ post }, { post: { id: 2, title: 'Bad', blogPageUrl: 'https://evil.test/x' } }] } })
    expect(await adapter.readFixed(adapter.resolve('i', 'F5')!, fetch)).toEqual([{
      id: '11733682109', title: '规范', url: 'https://i.lofter.com/post/4a3a_2bb61c7bd', publishedAt: '2024-03-14T06:59:20.863Z',
    }])
    const collection = async () => Response.json({ meta: { status: 200 }, response: { items: [{ post: { id: 3, digest: '<p> 合集 </p>', blogPageUrl: 'https://www.lofter.com/post/abc' } }] } })
    expect(await adapter.readFixed(adapter.resolve('552041', 'F3')!, collection)).toEqual([{ id: '3', title: '合集', url: 'https://www.lofter.com/post/abc' }])
    await expect(adapter.readFixed(adapter.resolve('i', 'F5')!, async () => Response.json({ meta: { status: 404 }, response: {} }))).rejects.toThrow('Invalid Lofter posts')
    await expect(adapter.readFixed(adapter.resolve('552041', 'F3')!, async () => new Response('no', { status: 403 }))).rejects.toThrow('Invalid Lofter collection returned HTTP 403')
  })
})
