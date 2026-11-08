import { describe, expect, it, vi } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b06.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)!

describe('b06 public parsers', () => {
  it('keeps Eleduck posts and drops malformed rows', () => {
    const parse = route('电鸭社区', 'F4').parse!
    expect(parse(JSON.stringify({ posts: [
      { id: '4lfRdv', title: ' Remote ', published_at: '2026-11-05T16:25:49.712+08:00' },
      { id: '../x', title: 'Bad' },
      { id: 'short', title: 'No' },
    ] }))).toEqual([{ id: '4lfRdv', title: 'Remote', url: 'https://eleduck.com/posts/4lfRdv', publishedAt: '2026-11-05T16:25:49.712+08:00' }])
    expect(() => parse('{}')).toThrow('Invalid Eleduck posts')
    expect(route('电鸭社区', 'F3').url).not.toBe(route('电鸭社区', 'F4').url)
    expect(route('电鸭社区', 'F4').url).not.toContain('rsshub.app')
  })

  it('keeps Jianshu notes and rejects a non-list document', () => {
    const parse = route('简书', 'F4').parse!
    expect(parse(JSON.stringify([
      { object: { data: { id: 12, title: ' Note ', slug: '3c3e78116422', first_shared_at: '2026-11-05T17:12:54.000+08:00' } } },
      { object: { data: { id: 13, title: 'Bad', slug: '../x' } } },
    ]))).toEqual([{ id: '12', title: 'Note', url: 'https://www.jianshu.com/p/3c3e78116422', publishedAt: '2026-11-05T17:12:54.000+08:00' }])
    expect(() => parse('{"notes":[]}')).toThrow('Invalid Jianshu notes')
  })

  it('keeps public Yuque books and docs and drops private rows', () => {
    const parse = inputSources.get('语雀公开知识库')!.parse!
    expect(parse(JSON.stringify({ data: [
      { id: 1840156, type: 'Book', public: 1, slug: 'organizations', name: ' 语雀空间 ', content_updated_at: '2020-09-29T10:47:04.000Z', user: { login: 'yuque' } },
      { id: 2, type: 'Book', public: 0, slug: 'secret', name: 'Hidden', user: { login: 'yuque' } },
      { id: 148020023, type: 'Doc', public: 1, slug: 'openapi', title: ' API ', published_at: '2026-07-22T08:31:30.000Z' },
      { id: 4, type: 'Doc', public: 1, slug: '../x', title: 'Bad' },
    ] }))).toEqual([
      { id: '1840156', title: '语雀空间', url: 'https://www.yuque.com/yuque/organizations', publishedAt: '2020-09-29T10:47:04.000Z' },
      { id: '148020023', title: 'API', url: 'https://www.yuque.com/go/doc/148020023', publishedAt: '2026-07-22T08:31:30.000Z' },
    ])
    expect(() => parse('{"books":[]}')).toThrow('Invalid Yuque feed')
  })

  it('keeps Ifeng JSONP rows and rejects an HTML shell', () => {
    const parse = route('凤凰科技', 'F4').parse!
    const body = `callback(${JSON.stringify({ code: 0, data: [
      { id: '7523946641183739904', title: ' Hot ', url: 'https://feng.ifeng.com/c/8xnkpuUDLA8', newsTime: '2026-11-05 11:18:28' },
      { id: 'bad id', title: 'Bad', url: 'http://tech.ifeng.com/c/x' },
    ] })})`
    expect(parse(body)).toEqual([{ id: '7523946641183739904', title: 'Hot', url: 'https://feng.ifeng.com/c/8xnkpuUDLA8', publishedAt: '2026-11-05 11:18:28' }])
    expect(() => parse('<!DOCTYPE html>')).toThrow('Invalid Ifeng list')
    expect(route('凤凰科技', 'F4').url).not.toBe(route('凤凰科技', 'F5').url)
  })

  it('keeps CCTV news rows and rejects a document without a list', () => {
    const parse = route('央视新闻', 'F5').parse!
    const item = { id: 'ARTIR7oPWdL72k5T3oBNs3Ui261105', title: ' 新闻 ', url: 'https://news.cctv.com/2026/11/05/ARTIR7oPWdL72k5T3oBNs3Ui261105.shtml', focus_date: '2026-11-05 17:07:51' }
    expect(parse(`news(${JSON.stringify({ data: { list: [item, { id: 'nope', title: 'Bad', url: 'https://evil.test/a' }] } })})`)).toEqual([{
      id: item.id, title: '新闻', url: item.url, publishedAt: '2026-11-05 17:07:51',
    }])
    expect(() => parse('news({"data":{}})')).toThrow('Invalid CCTV news')
    expect(route('央视新闻', 'F4').url).toBe(route('央视新闻', 'F5').url)
  })

  it('keeps Sohu articles that have an author id', () => {
    const parse = route('搜狐新闻', 'F5').parse!
    expect(parse(JSON.stringify([
      { id: 1096777882, authorId: 161795, title: ' 通报 ', publicTime: '2026-11-03T17:00:00.000+00:00' },
      { id: 1, title: 'No author' },
    ]))).toEqual([{ id: '1096777882', title: '通报', url: 'https://www.sohu.com/a/1096777882_161795', publishedAt: '2026-11-03T17:00:00.000+00:00' }])
    expect(() => parse('{"items":[]}')).toThrow('Invalid Sohu news')
  })

  it('keeps Guancha hot and rolling rows and drops unsafe paths', () => {
    const parse = route('观察者网', 'F4').parse!
    expect(parse(JSON.stringify({ code: 0, items: [
      { id: 907181, title: ' 热点 ', httpUrl: '/ChanJing/2026_11_05_907181.shtml' },
      { id: 2, title: 'Offsite', httpUrl: 'https://evil.test/a.shtml' },
    ] }))).toEqual([{ id: '907181', title: '热点', url: 'https://www.guancha.cn/ChanJing/2026_11_05_907181.shtml' }])
    expect(() => parse('{"code":1,"items":[]}')).toThrow('Invalid Guancha news')
    expect(route('观察者网', 'F5').url).not.toBe(route('观察者网', 'F4').url)
  })

  it('keeps Huawei hot blogs and latest blogs separately', () => {
    const hot = route('华为云开发者联盟', 'F4').parse!
    const latest = route('华为云开发者联盟', 'F5').parse!
    expect(hot(JSON.stringify([
      { title: ' Hot ', url_id: '513458' },
      { title: 'Bad', url_id: 'x' },
    ]))).toEqual([{ id: '513458', title: 'Hot', url: 'https://bbs.huaweicloud.com/blogs/513458' }])
    expect(latest(JSON.stringify({ blog_list: [
      { title: ' Latest ', url_id: '506271', created_at: 1792998538 },
      { title: ' ', url_id: '1' },
    ] }))).toEqual([{ id: '506271', title: 'Latest', url: 'https://bbs.huaweicloud.com/blogs/506271', publishedAt: '2026-10-26T07:08:58.000Z' }])
    expect(() => hot('{}')).toThrow('Invalid Huawei hot blogs')
    expect(() => latest('[]')).toThrow('Invalid Huawei blogs')
  })

  it('keeps Douban Read chart works and rejects a document without a list', () => {
    const parse = route('豆瓣阅读', 'F4').parse!
    expect(parse(JSON.stringify({ list: [
      { works: { id: '737072051', title: ' 上梁不正 ', url: '/column/75664452/' } },
      { works: { id: '1', title: 'Bad', url: 'https://evil.test/column/1/' } },
    ] }))).toEqual([{ id: '737072051', title: '上梁不正', url: 'https://read.douban.com/column/75664452/' }])
    expect(() => parse('{"works":[]}')).toThrow('Invalid Douban Read chart')
    expect(route('豆瓣阅读', 'F1').url).not.toBe(route('豆瓣阅读', 'F5').url)
    expect(route('豆瓣阅读', 'F4').url).not.toBe(route('豆瓣阅读', 'F5').url)
  })

  it('keeps The Paper creator headlines and drops rows without an id', () => {
    const parse = route('澎湃湃客', 'F3').parse!
    expect(parse(JSON.stringify({ code: 200, data: { list: [
      { contId: '34411530', name: ' 流感 ', pubTimeLong: 1793869269458 },
      { name: 'No id' },
    ] } }))).toEqual([{ id: '34411530', title: '流感', url: 'https://www.thepaper.cn/newsDetail_forward_34411530', publishedAt: '2026-11-05T09:01:09.458Z' }])
    expect(() => parse('{"code":10000,"data":{}}')).toThrow('Invalid The Paper list')
    expect(route('澎湃湃客', 'F3').url).not.toContain('rsshub.app')
  })
})

describe('b06 input resolvers', () => {
  it('selects an Eleduck user and rejects other flows', () => {
    const adapter = inputSources.get('电鸭社区')!
    expect(adapter.resolve('BjZhQG', 'F5')?.href).toBe('https://svc.eleduck.com/api/v1/users/BjZhQG/posts?page=1')
    expect(adapter.resolve('../x', 'F5')).toBeUndefined()
    expect(adapter.resolve('BjZhQG', 'F4')).toBeUndefined()
  })

  it('selects a Jianshu collection or user slug', () => {
    const adapter = inputSources.get('简书')!
    expect(adapter.resolve('yD9GAd', 'F3')?.href).toBe('https://www.jianshu.com/asimov/collections/slug/yD9GAd/public_notes?page=1&count=20&order_by=added_at')
    expect(adapter.resolve('9f23075abe05', 'F5')?.href).toBe('https://www.jianshu.com/asimov/users/slug/9f23075abe05/public_notes?page=1&count=20&order_by=shared_at')
    expect(adapter.resolve('bad/name', 'F5')).toBeUndefined()
    expect(adapter.resolve('yD9GAd', 'F2')).toBeUndefined()
  })

  it('selects a public Yuque group or book id', () => {
    const adapter = inputSources.get('语雀公开知识库')!
    expect(adapter.resolve('84140', 'F2')?.href).toBe('https://www.yuque.com/api/groups/84140/books?limit=20&offset=0')
    expect(adapter.resolve('75338', 'F5')?.href).toBe('https://www.yuque.com/api/docs?book_id=75338&limit=20')
    expect(adapter.resolve('0', 'F2')).toBeUndefined()
    expect(adapter.resolve('84140', 'F4')).toBeUndefined()
  })

  it('selects a Huawei blog tag and encodes it', () => {
    const adapter = inputSources.get('华为云开发者联盟')!
    expect(adapter.resolve('AI', 'F3')?.searchParams.get('tag_names')).toBe('AI')
    expect(adapter.resolve('人工智能', 'F3')?.searchParams.get('tag_names')).toBe('人工智能')
    expect(adapter.resolve('bad/tag', 'F3')).toBeUndefined()
    expect(adapter.resolve('AI', 'F4')).toBeUndefined()
  })

  it('posts a Paike user id and rejects another path', async () => {
    const adapter = inputSources.get('澎湃湃客')!
    const url = adapter.resolve('4221423', 'F5')
    expect(url?.href).toBe('https://api.thepaper.cn/contentapi/cont/pph/user?pphId=4221423')
    expect(adapter.resolve('0', 'F5')).toBeUndefined()
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(JSON.stringify({ code: 200, data: { list: [{ contId: '34384489', name: '细节' }] } }), { status: 200 }))
    expect(await adapter.readFixed!(url!, fetch)).toEqual([{ id: '34384489', title: '细节', url: 'https://www.thepaper.cn/newsDetail_forward_34384489' }])
    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.thepaper.cn/contentapi/cont/pph/user')
    fetch.mockResolvedValueOnce(new Response('no', { status: 503 }))
    await expect(adapter.readFixed!(url!, fetch)).rejects.toThrow('Paike posts returned HTTP 503')
    await expect(adapter.readFixed!(new URL('https://api.thepaper.cn/other?pphId=4221423'), fetch)).rejects.toThrow('Invalid Paike user')
  })
})
