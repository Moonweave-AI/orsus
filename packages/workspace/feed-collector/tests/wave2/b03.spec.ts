import { describe, expect, it, vi } from 'vitest'
import { ctoBlogDetail, inputSources, publicRoutes } from '../../src/platform-batches/wave2/b03.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const parse = (sourceName: string, flow: string) => publicRoutes.find(route => route.sourceName === sourceName
  && route.flow === flow)!.parse!
const publishedAt = '2026-11-02T23:07:08.000Z'
const moment = 1793660828

describe('b03 public parsers', () => {
  it('preserves the 51CTO 24-hour reading ranks and rejects another chart or an untrusted article link', () => {
    const read = parse('51CTO', 'F4')
    const row = (rank: number, href: string, title: string) => `<li class="follow-item clearfix"><span class="ranking-num">${rank}</span>
      <strong class="tit"><a href="${href}">${title}</a></strong><span class="hotnum">222</span></li>`
    const chart = (title: string, ...rows: string[]) => `<div class="contentbank"><div class="ranking-title">${title}</div>
      <ul class="ranking-list">${rows.join('')}</ul></div>`
    const first = row(1, 'https://blog.51cto.com/author/15064241', 'AI &amp; Linux')
    const second = row(2, 'https://blog.51cto.com/u_12/15064242', 'Second')
    expect(read(chart('24小时阅读排行', first, second))).toEqual([
      { id: '15064241', title: 'AI & Linux', url: 'https://blog.51cto.com/author/15064241', summary: '#1 · 热度 222' },
      { id: '15064242', title: 'Second', url: 'https://blog.51cto.com/u_12/15064242', summary: '#2 · 热度 222' },
    ])
    expect(() => read(chart('全站综合热榜', first))).toThrow('rank is unavailable')
    expect(() => read(chart('24小时阅读排行', second))).toThrow('Invalid 51CTO daily reading rank item')
    expect(() => read(chart('24小时阅读排行', first.replace('blog.51cto.com', 'example.org')))).toThrow('Invalid 51CTO daily reading rank item')
  })

  it('reads only the retained public 51CTO blog article body', () => {
    const url = 'https://blog.51cto.com/author/15064241'
    const item = { id: '15064241', title: 'Article', url }
    const markup = `<article class="detail-content-left"><div class="article-detail">
      <div class="artical-content"><p>Full body</p></div></div></article>
      <script>
var router="blog/index";
var blog_id=15064241;
var cururl="${url}";
</script>`
    expect(ctoBlogDetail.resolve(item, 'F4')?.href).toBe(url)
    expect(ctoBlogDetail.resolve({ ...item, id: '15064242' }, 'F4')).toBeUndefined()
    expect(ctoBlogDetail.parse(markup, item)).toEqual({ text: '<p>Full body</p>', format: 'html' })
    expect(ctoBlogDetail.parse(markup.replace('blog_id=15064241', 'blog_id=15064242'), item)).toBeUndefined()
  })

  it('keeps Tencent News recommendations and the hot list, and drops banners', () => {
    const recommend = parse('腾讯新闻', 'F1')
    const hot = parse('腾讯新闻', 'F4')
    expect(recommend(JSON.stringify({ code: 0, data: [
      { id: '20261105A09SVT00', articletype: '0', title: ' 推荐 ', publish_time: '2026-11-05 14:37:27', link_info: { url: 'https://new.qq.com/rain/a/20261105A09SVT00' } },
      { id: '20261105A09SVT01', articletype: '560', title: '横幅', link_info: { url: 'https://new.qq.com/rain/a/20261105A09SVT01' } },
      { id: 'bad', articletype: '0', title: '坏编号', link_info: { url: 'https://new.qq.com/rain/a/bad' } },
      { id: '20261105A09SVT02', articletype: 0, title: '无时间', url: 'https://view.inews.qq.com/a/20261105A09SVT02' },
    ] }))).toEqual([
      { id: '20261105A09SVT00', title: '推荐', url: 'https://new.qq.com/rain/a/20261105A09SVT00', publishedAt: '2026-11-05 14:37:27' },
      { id: '20261105A09SVT02', title: '无时间', url: 'https://view.inews.qq.com/a/20261105A09SVT02' },
    ])
    expect(hot(JSON.stringify({ ret: 0, idlist: [{ newslist: [
      { id: '20261105A03TTW00', articletype: '0', title: ' 热点 ', url: 'https://view.inews.qq.com/a/20261105A03TTW00', timestamp: moment },
      { id: 'TIP2022042216544300', articletype: '560', title: '每10分钟更新一次' },
    ] }] }))).toEqual([
      { id: '20261105A03TTW00', title: '热点', url: 'https://view.inews.qq.com/a/20261105A03TTW00', publishedAt },
    ])
    expect(() => recommend('{}')).toThrow('Invalid Tencent News recommendations')
    expect(() => recommend(JSON.stringify({ code: 10008, data: null }))).toThrow('Invalid Tencent News recommendations')
    expect(() => hot('{"ret":0}')).toThrow('Invalid Tencent News hot list')
    expect(() => hot(JSON.stringify({ ret: 1, idlist: [{ newslist: [] }] }))).toThrow('Invalid Tencent News hot list')
    expect(publicRoutes.find(route => route.sourceName === '腾讯新闻' && route.flow === 'F1')!.url).not.toContain('rsshub.app')
  })

  it('keeps distinct Caixin homepage and latest rows', () => {
    const home = parse('财新', 'F4')
    const latest = parse('财新', 'F5')
    expect(home(JSON.stringify({ code: '0', data: { list: [
      { id: '102501155', title: ' 首页 ', web_url: 'https://china.caixin.com/2026-11-05/102501155.html', time: moment },
      { id: '102501156', title: '外链', web_url: 'https://evil.test/102501156.html', time: moment },
      { id: '102', title: '短', web_url: 'https://china.caixin.com/2026-11-05/102.html' },
    ] } }))).toEqual([
      { id: '102501155', title: '首页', url: 'https://china.caixin.com/2026-11-05/102501155.html', publishedAt },
    ])
    expect(latest(JSON.stringify({ code: 0, data: { articleList: [
      { contentId: '102501404', title: ' 最新 ', url: 'https://opinion.caixin.com/2026-11-05/102501404.html', time: moment * 1000 },
      { contentId: '102501405', title: '栏目', url: 'http://opinion.caixin.com' },
    ] } }))).toEqual([
      { id: '102501404', title: '最新', url: 'https://opinion.caixin.com/2026-11-05/102501404.html', publishedAt },
    ])
    expect(() => home('{"code":0}')).toThrow('Invalid Caixin homepage')
    expect(() => latest('{"code":"0","data":{"articleList":[]}}')).toThrow('Invalid Caixin latest')
    expect(publicRoutes.find(route => route.sourceName === '财新' && route.flow === 'F4')!.url)
      .not.toBe(publicRoutes.find(route => route.sourceName === '财新' && route.flow === 'F5')!.url)
  })

  it('keeps CSDN hot-rank rows whose detail URL matches the product id', () => {
    const hot = parse('CSDN博客', 'F4')
    expect(hot(JSON.stringify({ code: 200, data: [
      { productId: 170048004, userName: '2401_86326742', articleTitle: ' 部署 ', articleDetailUrl: 'https://blog.csdn.net/2401_86326742/article/details/170048004' },
      { productId: 170048005, userName: '2401_86326742', articleTitle: '错链', articleDetailUrl: 'https://blog.csdn.net/other/article/details/170048005' },
      { productId: 12, userName: '../x', articleTitle: '路径' },
    ] }))).toEqual([
      { id: '170048004', title: '部署', url: 'https://blog.csdn.net/2401_86326742/article/details/170048004' },
    ])
    expect(() => hot('{"code":200}')).toThrow('Invalid CSDN hot rank')
    expect(() => hot('{"code":500,"data":[]}')).toThrow('Invalid CSDN hot rank')
    expect(() => hot('{"code":200,"data":[]}')).toThrow('CSDN hot rank has no articles')
  })

  it('requests the current CSDN general ranking with its page referrer', async () => {
    const route = publicRoutes.find(item => item.sourceName === 'CSDN博客' && item.flow === 'F4')
    if (!route?.read) throw new Error('Missing CSDN ranking')
    const row = { productId: 170048004, userName: 'author', articleTitle: '部署', articleDetailUrl: 'https://blog.csdn.net/author/article/details/170048004' }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 200, data: [row, row] }))
    await expect(route.read.collect(fetcher)).resolves.toEqual([{ id: '170048004', title: '部署', url: row.articleDetailUrl }])
    expect(route.read.origins).toEqual(['https://blog.csdn.net'])
    expect(route.read.maxRequests).toBe(1)
    const [target, options] = fetcher.mock.calls[0] ?? []
    expect(requestUrl(target)).toBe('https://blog.csdn.net/phoenix/web/blog/hot-rank?page=0&pageSize=25&type=')
    expect(new Headers(options?.headers).get('referer')).toBe('https://blog.csdn.net/rank/list')
    fetcher.mockResolvedValueOnce(new Response('Security Verification', { status: 521 }))
    await expect(route.read.collect(fetcher)).rejects.toThrow('HTTP 521')
  })

  it('keeps Datawhale activities, hot lessons, and articles as separate lists', () => {
    const activities = parse('Datawhale社区', 'F3')
    const lessons = parse('Datawhale社区', 'F4')
    const articles = parse('Datawhale社区', 'F5')
    expect(activities(JSON.stringify({ code: 0, data: { rows: [
      { id: 607, name: ' ROCm ', beginAt: '2026-10-08T00:00:00' },
      { id: 608, name: '无时间' },
      { id: 0, name: '零' },
    ] } }))).toEqual([
      { id: '607', title: 'ROCm', url: 'https://www.datawhale.cn/activity/607', publishedAt: '2026-10-08T00:00:00' },
      { id: '608', title: '无时间', url: 'https://www.datawhale.cn/activity/608' },
    ])
    expect(lessons(JSON.stringify({ code: 0, data: { rows: [
      { learn: { id: 239, title: ' Hello-Agents ' } },
      { learn: { id: 240, title: '' } },
      { heat: 1 },
    ] } }))).toEqual([{ id: '239', title: 'Hello-Agents', url: 'https://www.datawhale.cn/learn/summary/239' }])
    expect(articles(JSON.stringify({ code: 0, data: { rows: [
      { id: 757, title: ' 实训营 ', createTime: '2026-10-20T10:48:45' },
      { id: '758', title: '无时间' },
    ] } }))).toEqual([
      { id: '757', title: '实训营', url: 'https://www.datawhale.cn/article/757', publishedAt: '2026-10-20T10:48:45' },
      { id: '758', title: '无时间', url: 'https://www.datawhale.cn/article/758' },
    ])
    expect(() => activities('{"code":0}')).toThrow('Invalid Datawhale activities')
    expect(() => lessons('{"code":1,"data":{"rows":[]}}')).toThrow('Invalid Datawhale lessons')
    expect(() => articles('{"code":0,"data":{}}')).toThrow('Invalid Datawhale articles')
    const urls = ['F3', 'F4', 'F5'].map(flow => publicRoutes.find(route => route.sourceName === 'Datawhale社区' && route.flow === flow)!.url)
    expect(new Set(urls).size).toBe(3)
  })

  it('keeps OSChina news and blog rows and drops other object types', () => {
    const community = parse('开源中国OSChina', 'F3')
    expect(community(JSON.stringify({ code: 1, result: [
      { obj_id: 503412, obj_type: 4, obj_title: ' 资讯 ', ident: 'gotc', create_time: moment * 1000 },
      { obj_id: 18381769, obj_type: 3, obj_title: '博客', userVo: { id: 3920392 } },
      { obj_id: 9, obj_type: 3, obj_title: '无作者' },
      { obj_id: 8, obj_type: 1, obj_title: '其他' },
      { obj_id: 7, obj_type: 4, obj_title: '坏标识', ident: '../x' },
    ] }))).toEqual([
      { id: '503412', title: '资讯', url: 'https://www.oschina.net/news/503412/gotc', publishedAt },
      { id: '18381769', title: '博客', url: 'https://my.oschina.net/u/3920392/blog/18381769' },
      { id: '7', title: '坏标识', url: 'https://www.oschina.net/news/7' },
    ])
    expect(() => community('{"code":1}')).toThrow('Invalid OSChina community')
    expect(() => community('{"code":0,"result":[]}')).toThrow('Invalid OSChina community')
  })

  it('keeps the Tencent Cloud column and latest article routes', () => {
    const column = parse('腾讯云开发者社区', 'F3')
    const latest = parse('腾讯云开发者社区', 'F5')
    const body = JSON.stringify({ list: [
      { articleId: 2615984, title: ' 人工智能 ', createTime: moment },
      { articleId: 2615985, title: '无时间' },
      { articleId: 0, title: '零' },
    ] })
    expect(column(body)).toEqual([
      { id: '2615984', title: '人工智能', url: 'https://cloud.tencent.com/developer/article/2615984', publishedAt },
      { id: '2615985', title: '无时间', url: 'https://cloud.tencent.com/developer/article/2615985' },
    ])
    expect(latest(body)).toEqual(column(body))
    const columnRoute = publicRoutes.find(route => route.sourceName === '腾讯云开发者社区' && route.flow === 'F3')!
    const latestRoute = publicRoutes.find(route => route.sourceName === '腾讯云开发者社区' && route.flow === 'F5')!
    expect(columnRoute.url).toBe(latestRoute.url)
    expect(columnRoute.postJson).not.toBe(latestRoute.postJson)
    expect(publicRoutes.some(route => route.sourceName === '腾讯云开发者社区' && route.flow === 'F4')).toBe(false)
    expect(JSON.parse(columnRoute.postJson!)).toMatchObject({ classifyId: 2 })
    expect(JSON.parse(latestRoute.postJson!)).toMatchObject({ classifyId: 0 })
    expect(() => column('{}')).toThrow('Invalid Tencent Cloud articles')
    expect(() => column('{"list":{}}')).toThrow('Invalid Tencent Cloud articles')
  })

  it('keeps Gelonghui article and flash rows and drops other result types', () => {
    const articles = parse('格隆汇', 'F5')
    const flashes = parse('格隆汇', 'F3')
    expect(articles(JSON.stringify({ statusCode: 200, result: [
      { type: 'contents', data: { title: ' 文章 ', link: 'https://www.gelonghui.com/p/7311296', timestamp: moment } },
      { type: 'ad', data: { title: '广告', link: 'https://www.gelonghui.com/p/1' } },
      { type: 'contents', data: { title: '外链', link: 'https://evil.test/p/2' } },
    ] }))).toEqual([
      { id: '7311296', title: '文章', url: 'https://www.gelonghui.com/p/7311296', publishedAt },
    ])
    expect(flashes(JSON.stringify({ statusCode: 200, result: [
      { id: 2748080, title: ' 快讯 ', route: 'https://www.gelonghui.com/live/2748080', createTimestamp: moment },
      { id: 2748081, title: '错链', route: 'https://www.gelonghui.com/live/1' },
      { id: 2748082, title: '无链' },
    ] }))).toEqual([
      { id: '2748080', title: '快讯', url: 'https://www.gelonghui.com/live/2748080', publishedAt },
    ])
    expect(() => articles('{"statusCode":200}')).toThrow('Invalid Gelonghui articles')
    expect(() => flashes('{"statusCode":400,"result":[]}')).toThrow('Invalid Gelonghui flashes')
  })

  it('points Investing headlines and all-news at distinct official RSS documents', () => {
    const headlines = publicRoutes.find(route => route.sourceName === '英为财情Investing.com' && route.flow === 'F4')!
    const news = publicRoutes.find(route => route.sourceName === '英为财情Investing.com' && route.flow === 'F5')!
    expect(headlines.url).toBe('https://cn.investing.com/rss/286.rss')
    expect(news.url).toBe('https://cn.investing.com/rss/news.rss')
    expect(headlines.parse).toBeUndefined()
    expect(news.parse).toBeUndefined()
    expect(publicRoutes.every(route => !route.url.includes('rsshub.app'))).toBe(true)
  })
})

describe('b03 input resolvers', () => {
  it('selects one Tencent News author and one Eastmoney bar', () => {
    const author = inputSources.get('腾讯新闻')!
    const bar = inputSources.get('东方财富股吧')!
    expect(author.resolve('8QMZ2X5a5YUeujw=', 'F5')?.href).toBe('https://i.news.qq.com/getSubNewsMixedList?guestSuid=8QMZ2X5a5YUeujw%3D&tabId=om_index')
    expect(author.resolve('../uid', 'F5')).toBeUndefined()
    expect(author.resolve('8QMZ2X5a5YUeujw=', 'F1')).toBeUndefined()
    expect(author.parse!(JSON.stringify({ ret: 0, newslist: [
      { id: '20261104A0ES9Z00', articletype: '0', longtitle: ' 作者 ', url: 'https://view.inews.qq.com/a/20261104A0ES9Z00', timestamp: moment },
      { id: '20261104A0ES9Z01', articletype: '4', title: '视频', url: 'https://view.inews.qq.com/a/20261104A0ES9Z01' },
    ] }))).toEqual([
      { id: '20261104A0ES9Z00', title: '作者', url: 'https://view.inews.qq.com/a/20261104A0ES9Z00', publishedAt },
    ])
    expect(() => author.parse!('{"ret":0}')).toThrow('Invalid Tencent News author')
    expect(bar.resolve('600519', 'F3')?.href).toBe('https://gbapi.eastmoney.com/apparticlelist/api/Article/Articlelist?code=600519&ps=20&p=1&sorttype=0&version=8008000&product=Guba&plat=Web')
    expect(bar.resolve('2922094262312522', 'F3')).toBeUndefined()
    expect(bar.resolve('../600519', 'F3')).toBeUndefined()
    expect(bar.resolve('600519', 'F5')).toBeUndefined()
    expect(bar.parse!(JSON.stringify({ re: [
      { post_id: 1792682771, post_title: ' 讨论 ', post_publish_time: '2026-11-05 17:10:37', post_guba: { stockbar_code: 'gssz' } },
      { post_id: 1792682772, post_title: '无吧' },
      { post_id: 12, post_title: '短', post_guba: { stockbar_code: 'gssz' } },
    ] }))).toEqual([
      { id: '1792682771', title: '讨论', url: 'https://guba.eastmoney.com/news,gssz,1792682771.html', publishedAt: '2026-11-05 17:10:37' },
    ])
    expect(() => bar.parse!('{"re":true}')).toThrow('Invalid Eastmoney guba posts')
    expect(inputSources.has('CSDN博客')).toBe(false)
  })
})
