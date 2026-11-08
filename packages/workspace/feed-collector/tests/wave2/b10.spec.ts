import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave2/b10.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)!

describe('b10 public parsers', () => {
  it('keeps new WeRead books and drops rows without a book id', () => {
    const parse = route('微信读书', 'F5').parse!
    expect(parse(JSON.stringify({ books: [
      { bookInfo: { bookId: '3300236096', title: ' Guide ', publishTime: '2026-10-21 00:00:00', deepLink: 'https://weread.qq.com/book-detail?type=1&v=abc123' } },
      { bookInfo: { bookId: 'bad', title: 'Skipped', deepLink: 'https://weread.qq.com/book-detail?type=1&v=abc123' } },
      { bookInfo: { bookId: '12', title: ' Bare ', deepLink: 'https://evil.test/book' } },
    ] }))).toEqual([
      { id: '3300236096', title: 'Guide', url: 'https://weread.qq.com/book-detail?type=1&v=abc123', publishedAt: '2026-10-21 00:00:00' },
      { id: '12', title: 'Bare' },
    ])
    expect(() => parse('{"books":{}}')).toThrow('Invalid WeRead new books')
    expect(route('微信读书', 'F5').url).not.toContain('rsshub.app')
  })

  it('keeps Tonghuashun hot stocks and news with matching sequence urls', () => {
    const hot = route('同花顺', 'F4').parse!
    expect(hot(JSON.stringify({ status_code: 0, data: { stock_list: [
      { code: '002086', name: ' 东方海洋 ' },
      { code: '20', name: 'Short' },
    ] } }))).toEqual([{ id: '002086', title: '东方海洋', url: 'https://stockpage.10jqka.com.cn/002086/' }])
    expect(() => hot('{"data":{}}')).toThrow('Invalid Tonghuashun hot stocks')

    const news = route('同花顺', 'F5').parse!
    expect(news(JSON.stringify({ code: '200', data: { list: [
      { id: '5580933', seq: '681512913', title: ' 景旺电子 ', url: 'https://news.10jqka.com.cn/20261105/c681512913.shtml', ctime: '1793870477' },
      { id: '2', seq: '3', title: 'Moved', url: 'https://evil.test/20261105/c3.shtml', ctime: '1793870477' },
    ] } }))).toEqual([{
      id: '5580933', title: '景旺电子', url: 'https://news.10jqka.com.cn/20261105/c681512913.shtml', publishedAt: '2026-11-05T09:21:17.000Z',
    }])
    expect(() => news('{"code":"400","data":{"list":[]}}')).toThrow('Invalid Tonghuashun news')
    expect(route('同花顺', 'F4').url).not.toBe(route('同花顺', 'F5').url)
  })

  it('keeps Zhihu hot topics in the native section and skips ordinary categories', () => {
    const topics = route('知乎话题与圈子', 'F4').parse!
    const ordinary = '<div><a href="/topic/19555513"><strong>生活方式</strong></a></div>'
    const list = `<ul class="list hot-topics">
      <li><a class="avatar-link" href="/topic/19588303"><img alt="节气"></a><div class="content"><a href="/topic/19588303">节气</a></div></li>
      <li><div class="content"><a href="/topic/19865724"> 神器 </a></div></li>
      <li><div class="content"><a href="/topic/19588303">重复</a></div></li>
      <li><div class="content"><a href="https://elsewhere.test/topic/19555513">外部话题</a></div></li>
    </ul>`
    const page = `${ordinary}<div class="zm-side-section explore-side-section"><h3>热门话题</h3>${list}</div>`
    expect(topics(page)).toEqual([
      { id: '19588303', title: '节气', url: 'https://www.zhihu.com/topic/19588303' },
      { id: '19865724', title: '神器', url: 'https://www.zhihu.com/topic/19865724' },
    ])
    expect(() => topics(`${ordinary}${list}`)).toThrow('Invalid Zhihu topics')
  })

  it('keeps Zhihu ring records', () => {
    const rings = route('知乎话题与圈子', 'F3').parse!
    const ringId = '1927399294656319577'
    const body = `<script id="js-initialData" type="text/json">${JSON.stringify({ initialState: { entities: { rings: {
      [ringId]: { ringId, ringName: ' AI ', actionUrl: `https://www.zhihu.com/ring/host/${ringId}` },
      other: { ringId: '1', ringName: 'Short', actionUrl: 'https://www.zhihu.com/ring/host/1' },
    } } } })}</script>`
    expect(rings(body)).toEqual([{ id: ringId, title: 'AI', url: `https://www.zhihu.com/ring/host/${ringId}` }])
    expect(() => rings('<html></html>')).toThrow('Invalid Zhihu rings')
  })
})

describe('b10 input resolvers', () => {
  it('selects Scholar publication order and citation order for one author id', () => {
    const adapter = inputSources.get('Google Scholar')!
    const parse = adapter.parse!
    expect(adapter.resolve('JicYPdAAAAAJ', 'F5')?.href).toBe('https://scholar.google.com/citations?user=JicYPdAAAAAJ&hl=en&cstart=0&pagesize=20&sortby=pubdate&view_op=list_works&json=1')
    expect(adapter.resolve('JicYPdAAAAAJ', 'F4')?.searchParams.get('sortby')).toBe('citedby')
    expect(adapter.resolve('short', 'F5')).toBeUndefined()
    expect(adapter.resolve('JicYPdAAAAAJ', 'F2')).toBeUndefined()
    expect(parse(JSON.stringify({ B: [
      '<tr class="gsc_a_tr"><a href="/citations?citation_for_view=JicYPdAAAAAJ:h7-KW5G1enMC" class="gsc_a_at"> Paper </a><span class="gsc_a_h">2026</span></tr>',
      '<tr class="gsc_a_tr"><a class="gsc_a_at">Bare</a></tr>',
    ].join('') }))).toEqual([{
      id: 'JicYPdAAAAAJ:h7-KW5G1enMC',
      title: 'Paper',
      url: 'https://scholar.google.com/citations?view_op=view_citation&hl=en&user=JicYPdAAAAAJ&citation_for_view=JicYPdAAAAAJ:h7-KW5G1enMC',
      publishedAt: '2026',
    }])
    expect(parse('{"B":""}')).toEqual([])
    expect(() => parse('{"N":1}')).toThrow('Invalid Scholar papers')
  })

  it('maps a channel id to its Shorts playlist and rejects the channel feed', () => {
    const adapter = inputSources.get('YouTube Shorts')!
    expect(adapter.resolve('UCX6OQ3DkcsbYNE6H8uQQuVA', 'F5')?.href).toBe('https://www.youtube.com/feeds/videos.xml?playlist_id=UUSHX6OQ3DkcsbYNE6H8uQQuVA')
    expect(adapter.resolve('UCX6OQ3DkcsbYNE6H8uQQuVA', 'F1')).toBeUndefined()
    expect(adapter.resolve('UUSHX6OQ3DkcsbYNE6H8uQQuVA', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://www.youtube.com/feeds/videos.xml?channel_id=UCX6OQ3DkcsbYNE6H8uQQuVA', 'F5')).toBeUndefined()
  })
})
