import { describe, expect, it } from 'vitest'
import { publicRoutes } from '../../src/platform-batches/wave2/b16.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)!

describe('b16 public parsers', () => {
  it('keeps public GitLink projects and drops closed or malformed rows', () => {
    const parse = route('GitLink', 'F5').parse!
    expect(parse(JSON.stringify({ projects: [
      { id: 5988, name: ' 确实开源 ', is_public: true, identifier: 'forgeplus', full_last_update_time: '2026-11-05T17:22:02.000+08:00', description: ' 平台 ', author: { login: 'Gitlink' } },
      { id: 9, name: 'Bare', is_public: true, identifier: 'bare', description: ' ', author: { login: 'dev' } },
      { id: 3, name: 'Hidden', is_public: false, identifier: 'hidden', author: { login: 'dev' } },
      { id: 0, name: 'Zero', is_public: true, identifier: 'zero', author: { login: 'dev' } },
      { id: 4, name: 'Bad', is_public: true, identifier: '../secret', author: { login: 'dev' } },
    ] }))).toEqual([
      { id: '5988', title: '确实开源', url: 'https://www.gitlink.org.cn/Gitlink/forgeplus', publishedAt: '2026-11-05T17:22:02.000+08:00', summary: '平台' },
      { id: '9', title: 'Bare', url: 'https://www.gitlink.org.cn/dev/bare' },
    ])
    expect(() => parse('{}')).toThrow('Invalid GitLink projects')
    expect(() => parse('not-json')).toThrow('Invalid GitLink projects')
    const original = JSON.parse
    JSON.parse = () => { throw new TypeError('boom') }
    try {
      expect(() => parse('{}')).toThrow(TypeError)
    } finally {
      JSON.parse = original
    }
    expect(route('GitLink', 'F3').url).toContain('category_id=4')
    expect(route('GitLink', 'F4').url).toContain('praises_count')
    expect(route('GitLink', 'F4').url).not.toBe(route('GitLink', 'F5').url)
  })

  it('keeps Tencent hot-search quotes and rejects a document without a row array', () => {
    const parse = route('腾讯自选股', 'F1').parse!
    expect(parse(JSON.stringify({ code: 0, data: [
      ['sz300274', ' 阳光电源 ', 'GP-A-CYB'],
      ['sz001381', 'C皇冠新材', 'GP-A', 'hot'],
      ['bad', '名称'],
      ['sh600000', ' '],
      { code: 'sh600000' },
    ] }))).toEqual([
      { id: 'sz300274', title: '阳光电源', url: 'https://gu.qq.com/sz300274' },
      { id: 'sz001381', title: 'C皇冠新材', url: 'https://gu.qq.com/sz001381' },
    ])
    expect(() => parse('{"code":0,"data":{}}')).toThrow('Invalid Tencent hot stocks')
    expect(route('腾讯自选股', 'F1').url).not.toContain('rsshub.app')
  })

  it('keeps the A-share gainers rank and drops rows without a market code', () => {
    const parse = route('腾讯自选股', 'F4').parse!
    expect(parse(JSON.stringify({ code: 0, data: { rank_list: [
      { code: 'bj920007', name: ' 酉立智能 ' },
      { code: 'usAAPL', name: 'Apple' },
      { name: '缺少代码' },
      null,
    ] } }))).toEqual([{ id: 'bj920007', title: '酉立智能', url: 'https://gu.qq.com/bj920007' }])
    expect(() => parse('{"code":0,"data":{}}')).toThrow('Invalid Tencent rank')
    expect(route('腾讯自选股', 'F4').url).not.toBe(route('腾讯自选股', 'F1').url)
  })

  it('keeps Shanghai index news on gu.qq.com and drops a mismatched link', () => {
    const parse = route('腾讯自选股', 'F5').parse!
    const id = 'nesSN20261105172027b67b66ed'
    expect(parse(JSON.stringify({ code: 0, data: { data: [
      { id, title: ' 沪指 ', time: '2026-11-05 17:01:34', url: `https://gu.qq.com/resources/shy/news/detail-v2/index.html#/index?id=${id}&s=b` },
      { id: 'nesSN2026110517014994c20bba', title: '无时间', url: 'https://gu.qq.com/resources/shy/news/detail-v2/index.html#/index?id=nesSN2026110517014994c20bba' },
      { id: 'nesSNnotlinked0001', title: '错链', url: 'https://gu.qq.com/resources/shy/news/detail-v2/index.html#/index?id=other' },
      { id: 'nesSNhttp0000000001', title: '明文', url: 'http://gu.qq.com/resources/shy/news/detail-v2/index.html' },
    ] } }))).toEqual([
      { id, title: '沪指', url: `https://gu.qq.com/resources/shy/news/detail-v2/index.html#/index?id=${id}&s=b`, publishedAt: '2026-11-05 17:01:34' },
      { id: 'nesSN2026110517014994c20bba', title: '无时间', url: 'https://gu.qq.com/resources/shy/news/detail-v2/index.html#/index?id=nesSN2026110517014994c20bba' },
    ])
    expect(() => parse('{"code":1,"data":{"data":[]}}')).toThrow('Invalid Tencent stock news')
  })

  it('keeps featured Deepshare mentors and drops everyone else', () => {
    const parse = route('深度之眼', 'F4').parse!
    expect(parse(JSON.stringify({ code: 'ok', data: { items: [
      { id: '1', slug: 'mentor-6696dbb3d0d5', name: ' 齐老师 ', detail_url: '/mentor/mentor-6696dbb3d0d5', is_featured: true },
      { id: '2', slug: 'mentor-1cea4053d27e', name: '千尘老师', detail_url: '/mentor/mentor-1cea4053d27e', is_featured: false },
      { id: '3', slug: '../secret', name: '坏', detail_url: '/mentor/../secret', is_featured: true },
    ] } }))).toEqual([{ id: '1', title: '齐老师', url: 'https://deepshare.net/mentor/mentor-6696dbb3d0d5' }])
    expect(() => parse('{"code":"ok","data":{}}')).toThrow('Invalid Deepshare mentors')
  })

  it('keeps Deepshare research topics whose detail path matches the slug', () => {
    const parse = route('深度之眼', 'F5').parse!
    expect(parse(JSON.stringify({ code: 'ok', data: { items: [
      { id: '1', slug: 'topic-5e5b2662b759', title: ' 大语言模型智能体 ', detail_url: '/research/small-group/topic-5e5b2662b759' },
      { id: '2', slug: 'topic-4c2d46824062', title: '错路径', detail_url: '/topics/topic-4c2d46824062' },
    ] } }))).toEqual([{ id: '1', title: '大语言模型智能体', url: 'https://deepshare.net/research/small-group/topic-5e5b2662b759' }])
    expect(() => parse('not-json')).toThrow('Invalid Deepshare topics')
    expect(route('深度之眼', 'F4').url).not.toBe(route('深度之眼', 'F5').url)
  })

  it('splits Dazhihui pins from the news stream and drops a path that is not an article', () => {
    const pins = route('大智慧', 'F1').parse!
    const stream = route('大智慧', 'F5').parse!
    const body = JSON.stringify({ err: 0, data: { list: [
      { title: ' 置顶稿 ', resType: '置顶', url: '/wap/data/news/txs/2026/11/557650.json', summary: ' 摘要 ' },
      { title: '快讯', resType: '', url: '/wap/data/news/zb/2026/11/557748.json' },
      { title: '坏链接', resType: '置顶', url: 'https://evil.test/a.json' },
      null,
    ] } })
    expect(pins(body)).toEqual([{ id: '557650', title: '置顶稿', url: 'https://mnews.dzh.com.cn/wap/data/news/txs/2026/11/557650.json', summary: '摘要' }])
    expect(stream(body)).toEqual([
      { id: '557650', title: '置顶稿', url: 'https://mnews.dzh.com.cn/wap/data/news/txs/2026/11/557650.json', summary: '摘要' },
      { id: '557748', title: '快讯', url: 'https://mnews.dzh.com.cn/wap/data/news/zb/2026/11/557748.json' },
    ])
    expect(() => stream('{"err":1,"data":{"list":[]}}')).toThrow('Invalid Dazhihui news')
    expect(publicRoutes.every(item => !item.url.includes('rsshub.app'))).toBe(true)
  })

  it('retains the Dazhihui stock bar rank and rejects duplicate or out-of-order securities', () => {
    const board = route('大智慧', 'F4')
    const rows = [
      { symbol: 'SZ300308', name: '中际旭创', hotness: 5.05733 },
      { symbol: 'SZ300502', name: '新易盛', hotness: 5.05732 },
    ]
    const parse = board.parse!
    expect(board.url).toBe('https://stockbarhotstk.dzh.com.cn/stockBarHotStk/APIHotStksAllGuBa?size=20&page=1')
    expect(parse(JSON.stringify({ ErrCode: 0, Data: rows }))).toEqual([
      { id: 'SZ300308', title: '中际旭创', summary: '股吧热榜第 1 名 · SZ300308 · 社区讨论热度 5.05733' },
      { id: 'SZ300502', title: '新易盛', summary: '股吧热榜第 2 名 · SZ300502 · 社区讨论热度 5.05732' },
    ])
    expect(() => parse(JSON.stringify({ ErrCode: 0, Data: [...rows].reverse() }))).toThrow('Invalid Dazhihui stock bar rank row')
    expect(() => parse(JSON.stringify({ ErrCode: 0, Data: [rows[0], rows[0]] }))).toThrow('Invalid Dazhihui stock bar rank row')
    expect(() => parse('{"ErrCode":403,"Data":[]}')).toThrow('Invalid Dazhihui stock bar rank')
  })
})
