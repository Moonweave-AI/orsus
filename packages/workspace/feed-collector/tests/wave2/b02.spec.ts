import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b02.ts'

const route = (sourceName: string, flow: string) => {
  const found = publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)
  const parse = found?.parse
  if (!found || !parse) throw new Error(`Missing parser ${sourceName} ${flow}`)
  return { ...found, parse }
}

describe('b02 public parsers', () => {
  it('keeps OSChina hot blogs and news, and drops rows without a public path', () => {
    const parse = route('开源中国社区', 'F4').parse
    expect(parse(JSON.stringify({ code: 1, result: [
      { obj_id: 19781139, obj_title: ' Hot ', obj_type: 3, create_time: 1700000000000, userVo: { id: 593425 } },
      { obj_id: 12, obj_title: ' News ', obj_type: 4, create_time: 'not-a-time' },
      { obj_id: 9, obj_title: 'Orphan', obj_type: 3 },
      { obj_id: 8, obj_title: 'Other', obj_type: 1, userVo: { id: 1 } },
    ] }))).toEqual([
      { id: '19781139', title: 'Hot', url: 'https://my.oschina.net/u/593425/blog/19781139', publishedAt: new Date(1700000000000).toISOString() },
      { id: '12', title: 'News', url: 'https://www.oschina.net/news/12' },
    ])
    expect(() => parse('{}')).toThrow('Invalid OSChina hot list')
    expect(route('开源中国社区', 'F4').url).not.toContain('rsshub.app')
  })

  it('keeps one OSChina author blog and rejects a document without records', () => {
    const parse = inputSources.get('开源中国社区')!.parse!
    expect(parse(JSON.stringify({ success: true, result: { records: [
      { id: 18381769, title: ' Post ', createTime: '2025-05-07 17:00:47', userVo: { id: 3920392 } },
      { id: 2, title: ' ', userVo: { id: 3 } },
    ] } }))).toEqual([{ id: '18381769', title: 'Post', url: 'https://my.oschina.net/u/3920392/blog/18381769', publishedAt: '2025-05-07 17:00:47' }])
    expect(() => parse('{"result":{}}')).toThrow('Invalid OSChina blogs')
  })

  it('keeps Guokr category recommendations once and rejects a failed document', () => {
    const parse = route('果壳', 'F1').parse
    expect(parse(JSON.stringify({ ok: true, result: [
      { articles: [{ id: 470625, title: ' One ' }, { id: 470625, title: 'Duplicate' }, { id: 'x', title: 'Bad' }] },
      { articles: [{ id: 470626, title: ' Two ' }] },
      { name: 'empty' },
    ] }))).toEqual([
      { id: '470625', title: 'One', url: 'https://www.guokr.com/article/470625/' },
      { id: '470626', title: 'Two', url: 'https://www.guokr.com/article/470626/' },
    ])
    expect(() => parse('{"ok":false,"result":[]}')).toThrow('Invalid Guokr recommendations')
  })

  it('keeps Guokr articles for the official account and a subject', () => {
    const parse = route('果壳', 'F5').parse
    expect(parse(JSON.stringify([
      { id: 470626, title: ' Today ', date_published: '2026-11-05T17:15:05.878206+08:00' },
      { id: 1, title: '' },
    ]))).toEqual([{ id: '470626', title: 'Today', url: 'https://www.guokr.com/article/470626/', publishedAt: '2026-11-05T17:15:05.878206+08:00' }])
    expect(() => parse('{}')).toThrow('Invalid Guokr articles')
    expect(inputSources.get('果壳')!.parse).toBe(parse)
  })

  it('keeps the Douban weekly group rank and drops a group whose URL does not match its id', () => {
    const parse = route('豆瓣小组', 'F4').parse
    expect(parse(JSON.stringify({ feed: [
      { module: 'category_tags', title: '分类' },
      { module: 'top20_groups', groups: [
        { id: '735442', name: ' 社畜吃饭糊弄学 ', url: 'https://www.douban.com/group/735442/' },
        { id: '9', name: 'Moved', url: 'https://www.douban.com/group/8/' },
      ] },
    ] }))).toEqual([{ id: '735442', title: '社畜吃饭糊弄学', url: 'https://www.douban.com/group/735442/' }])
    expect(() => parse('{"feed":[]}')).toThrow('Invalid Douban group rank')
  })

  it('keeps Douban group topics and drops a topic URL for another id', () => {
    const parse = inputSources.get('豆瓣小组')!.parse!
    expect(parse(JSON.stringify({ topics: [
      { id: '504583242', title: ' 公园 ', url: 'https://www.douban.com/group/topic/504583242/?_spm_id=1', create_time: '2026-11-04 16:40:57' },
      { id: '2', title: 'Other', url: 'https://www.douban.com/group/topic/3/' },
    ] }))).toEqual([{ id: '504583242', title: '公园', url: 'https://www.douban.com/group/topic/504583242/', publishedAt: '2026-11-04 16:40:57' }])
    expect(() => parse('{}')).toThrow('Invalid Douban group topics')
  })

  it('keeps Sina recommendations, the click rank, and rolling news as separate documents', () => {
    const recommend = route('新浪新闻', 'F1').parse
    const article = { docid: 'comos:nixsmka6131505', title: ' Recommend ', url: 'https://news.sina.com.cn/xw/2026-11-05/doc-inixsmka6131505.shtml?cre=tianyi', ctime: '1700000000' }
    expect(recommend(JSON.stringify({ status: { code: 0 }, data: [article, { docid: 'x', title: 'Bad', url: 'http://news.sina.com.cn/a' }] }))).toEqual([{
      id: article.docid, title: 'Recommend', url: 'https://news.sina.com.cn/xw/2026-11-05/doc-inixsmka6131505.shtml', publishedAt: new Date(1700000000 * 1000).toISOString(),
    }])
    expect(() => recommend('{"status":{"code":1},"data":[]}')).toThrow('Invalid Sina recommendations')
    const rank = route('新浪新闻', 'F4').parse
    expect(rank('var data = {"data":[{"id":"6744594","title":" Rank ","url":"https://news.sina.com.cn/c/a.shtml?x=1","time":"Wed, 04 Nov 2026 23:00:14 +0800"},{"title":"No url"}]}')).toEqual([{
      id: '6744594', title: 'Rank', url: 'https://news.sina.com.cn/c/a.shtml', publishedAt: 'Wed, 04 Nov 2026 23:00:14 +0800',
    }])
    expect(() => rank('<html></html>')).toThrow('Invalid Sina rank')
    const roll = route('新浪新闻', 'F5').parse
    expect(roll(JSON.stringify({ result: { status: { code: 0 }, data: [{ docid: 'comos:roll', title: ' Roll ', url: 'https://finance.sina.com.cn/a.shtml', ctime: 1700000000 }] } }))).toEqual([{
      id: 'comos:roll', title: 'Roll', url: 'https://finance.sina.com.cn/a.shtml', publishedAt: new Date(1700000000 * 1000).toISOString(),
    }])
    expect(() => roll('{"result":{"status":{"code":0},"data":{}}}')).toThrow('Invalid Sina roll')
    expect(new Set([route('新浪新闻', 'F1').url, route('新浪新闻', 'F4').url, route('新浪新闻', 'F5').url]).size).toBe(3)
  })

  it('keeps Paper hot news and the current-affairs channel', () => {
    const rank = route('澎湃新闻', 'F4').parse
    expect(rank(JSON.stringify({ resultCode: 1, data: { hotNews: [
      { contId: '34404481', name: ' Hot ', publishTime: '2026-11-04 17:44:07' },
      { contId: '1', name: ' ' },
    ] } }))).toEqual([{ id: '34404481', title: 'Hot', url: 'https://www.thepaper.cn/newsDetail_forward_34404481', publishedAt: '2026-11-04 17:44:07' }])
    expect(() => rank('{"resultCode":0,"data":{}}')).toThrow('Invalid The Paper rank')
    const channel = route('澎湃新闻', 'F5')
    expect(channel.postJson).toBe('{"channelId":"25950"}')
    expect(channel.parse(JSON.stringify({ code: 200, data: { list: [{ contId: '34412735', name: ' Channel ', publishTime: '2026-11-05 17:22:31' }] } }))).toEqual([{
      id: '34412735', title: 'Channel', url: 'https://www.thepaper.cn/newsDetail_forward_34412735', publishedAt: '2026-11-05 17:22:31',
    }])
    expect(() => channel.parse('{"code":200,"data":{}}')).toThrow('Invalid The Paper channel')
  })

  it('keeps NetEase focus, the hot list, and the domestic column as separate documents', () => {
    const focus = route('网易新闻', 'F1').parse
    expect(focus(JSON.stringify({ code: 0, data: { items: [
      { docid: 'LAVUIBF805345ARG', title: ' Focus ', ptime: '2026-11-05 17:03:58' },
      { docid: 'short', title: 'Bad' },
    ] } }))).toEqual([{ id: 'LAVUIBF805345ARG', title: 'Focus', url: 'https://www.163.com/dy/article/LAVUIBF805345ARG.html', publishedAt: '2026-11-05 17:03:58' }])
    expect(() => focus('{"code":1,"data":{"items":[]}}')).toThrow('Invalid NetEase focus')
    const rank = route('网易新闻', 'F4').parse
    expect(rank(JSON.stringify({ code: 0, data: { items: [{ contentId: 'LATI5086055040N3', title: ' Hot ', ptime: '2026-11-04 17:20:40' }] } }))).toEqual([{
      id: 'LATI5086055040N3', title: 'Hot', url: 'https://www.163.com/dy/article/LATI5086055040N3.html', publishedAt: '2026-11-04 17:20:40',
    }])
    expect(() => rank('{"code":0,"data":{}}')).toThrow('Invalid NetEase rank')
    const column = route('网易新闻', 'F5').parse
    expect(column('artiList({"BD29LPUBwangning":[{"docid":"LB02OMJB0514BE2Q","title":" Column "},{"docid":"../x","title":"Bad"}]})')).toEqual([{
      id: 'LB02OMJB0514BE2Q', title: 'Column', url: 'https://www.163.com/dy/article/LB02OMJB0514BE2Q.html',
    }])
    expect(() => column('[]')).toThrow('Invalid NetEase column')
    expect(route('网易新闻', 'F1').url).not.toBe(route('网易新闻', 'F5').url)
  })

  it('keeps CSDN hot articles and homepage recommendations when the URL contains the product id', () => {
    const rank = route('CSDN资讯', 'F4').parse
    expect(rank(JSON.stringify({ code: 200, data: [
      { productId: '170048004', articleTitle: ' Rank ', articleDetailUrl: 'https://blog.csdn.net/user/article/details/170048004?spm=1', period: '2026-11-05-16' },
      { productId: '2', articleTitle: 'Moved', articleDetailUrl: 'https://blog.csdn.net/user/article/details/9' },
    ] }))).toEqual([{ id: '170048004', title: 'Rank', url: 'https://blog.csdn.net/user/article/details/170048004' }])
    expect(() => rank('{"code":200,"data":{}}')).toThrow('Invalid CSDN rank')
    const news = route('CSDN资讯', 'F5').parse
    expect(news(JSON.stringify({ code: 200, data: { 'www-blog-recommend': { info: [
      { extend: { product_id: '167225421', title: ' News ', url: 'https://blog.csdn.net/zmj_0817/article/details/167225421' } },
      { extend: { product_id: '3', title: 'Offsite', url: 'https://example.com/article/details/3' } },
    ] } } }))).toEqual([{ id: '167225421', title: 'News', url: 'https://blog.csdn.net/zmj_0817/article/details/167225421' }])
    expect(() => news('{"code":200,"data":{}}')).toThrow('Invalid CSDN news')
  })

  it('keeps Ximalaya discovery and popularity albums only when the album path matches the id', () => {
    const parse = route('喜马拉雅专栏', 'F1').parse
    expect(parse(JSON.stringify({ data: { albums: [
      { albumId: 203355, albumTitle: ' Album ', albumUrl: '/album/203355' },
      { albumId: 4, albumTitle: 'Moved', albumUrl: '/album/5' },
    ] } }))).toEqual([{ id: '203355', title: 'Album', url: 'https://www.ximalaya.com/album/203355' }])
    expect(() => parse('{"data":{}}')).toThrow('Invalid Ximalaya albums')
    expect(route('喜马拉雅专栏', 'F4').parse).toBe(parse)
    expect(route('喜马拉雅专栏', 'F1').url).not.toBe(route('喜马拉雅专栏', 'F4').url)
  })
})

describe('b02 input resolvers', () => {
  it('selects one OSChina user, one Guokr subject, one Douban group, and one Ximalaya album', () => {
    const oschina = inputSources.get('开源中国社区')!
    expect(oschina.resolve('3920392', 'F5')?.href).toBe('https://apiv1.oschina.net/oschinapi/blog/otherUser/web?userId=3920392&pageNum=1&pageSize=20')
    expect(oschina.resolve('0', 'F5')).toBeUndefined()
    expect(oschina.resolve('3920392', 'F4')).toBeUndefined()
    const guokr = inputSources.get('果壳')!
    expect(guokr.resolve('sci-fiction', 'F3')?.href).toBe('https://www.guokr.com/beta/proxy/science_api/articles?retrieve_type=by_subject&subject_key=sci-fiction&limit=20&page=1')
    expect(guokr.resolve('not-a-subject', 'F3')).toBeUndefined()
    expect(guokr.resolve('biology', 'F5')).toBeUndefined()
    const douban = inputSources.get('豆瓣小组')!
    expect(douban.resolve('648102', 'F3')?.href).toBe('https://m.douban.com/rexxar/api/v2/group/648102/topics?start=0&count=20')
    expect(douban.resolve('group/648102', 'F3')).toBeUndefined()
    const albums = inputSources.get('喜马拉雅专栏')!
    expect(albums.resolve('3558668', 'F5')?.href).toBe('https://mobile.ximalaya.com/mobile/v1/album/track/?albumId=3558668&pageSize=20&pageId=1')
    expect(albums.resolve('0', 'F5')).toBeUndefined()
    expect(albums.parse!(JSON.stringify({ ret: 0, data: { list: [
      { trackId: 1028897393, albumId: 3558668, title: ' Track ', createdAt: 1700000000000 },
      { trackId: 2, title: 'No album' },
    ] } }))).toEqual([{ id: '1028897393', title: 'Track', url: 'https://www.ximalaya.com/sound/1028897393', publishedAt: new Date(1700000000000).toISOString() }])
    expect(() => albums.parse!('{"ret":1,"data":{"list":[]}}')).toThrow('Invalid Ximalaya tracks')
  })

  it('does not redeclare flows this group already had', () => {
    expect(publicRoutes.map(item => `${item.sourceName}/${item.flow}`)).not.toContain('开源中国社区/F3')
    expect(publicRoutes.map(item => item.sourceName)).not.toContain('第一财经')
    expect(publicRoutes.some(item => item.url.includes('rsshub.app'))).toBe(false)
    expect(publicRoutes.filter(item => item.sourceName === '界面新闻')).toEqual([{
      sourceName: '界面新闻', flow: 'F5', url: 'https://a.jiemian.com/index.php?m=article&a=rss', userAgent: publicRoutes[0]?.userAgent,
    }])
  })
})
