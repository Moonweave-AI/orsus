import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c05.ts'

const trending = publicRoutes.find(route => route.sourceName === 'Binance Square' && route.flow === 'F4')!
const top = publicRoutes.find(route => route.sourceName === '新智元' && route.flow === 'F4')!

describe('wave 3 group c05 public feeds', () => {
  it('keeps the verified trending list and Top 10 page', () => {
    expect(publicRoutes.map(route => [route.sourceName, route.flow])).toEqual([
      ['Binance Square', 'F4'],
      ['新智元', 'F4'],
    ])
    expect(inputSources.size).toBe(0)
    expect(trending.url).toContain('type=1')
    expect(trending.url).toContain('pageSize=20')
    expect(trending.url).not.toContain('rsshub.app')
    expect(top.url).toBe('https://aiera.com.cn/asi-articles.html')
    expect(publicRoutes.every(route => route.userAgent && route.parse)).toBe(true)
  })

  it('parses Binance Square trending posts in response order', () => {
    const posts = Array.from({ length: 31 }, (_, index) => ({
      id: index === 0 ? 9 : String(index + 1),
      title: index === 1 ? '  Named  ' : '',
      content: index === 1 ? 'ignored body' : index === 2 ? '   ' : ` post ${index + 1} `,
      date: index === 0 ? 1_700_000_000 : index === 3 ? 1_700_000_000_000 : 'yesterday',
    }))
    posts.splice(4, 0, { id: '0', title: 'Zero', content: '', date: 1_700_000_000 })
    const items = trending.parse!(JSON.stringify({ code: '000000', data: { vos: [null, 'skip', ...posts] } }))
    expect(items).toHaveLength(30)
    expect(items[0]).toEqual({
      id: '9', title: 'post 1', url: 'https://www.binance.com/en/square/post/9', publishedAt: '2023-11-14T22:13:20.000Z',
    })
    expect(items[1]).toEqual({ id: '2', title: 'Named', url: 'https://www.binance.com/en/square/post/2' })
    expect(items[2]).toEqual({
      id: '4', title: 'post 4', url: 'https://www.binance.com/en/square/post/4', publishedAt: '2023-11-14T22:13:20.000Z',
    })
    expect(items.at(-1)?.id).toBe('31')
    expect(trending.parse!(JSON.stringify({ code: '000000', data: { vos: [] } }))).toEqual([])
    expect(() => trending.parse!('nope')).toThrow('Invalid Binance Square trending')
    expect(() => trending.parse!('{"code":"000002","data":{"vos":[]}}')).toThrow('Invalid Binance Square trending')
    expect(() => trending.parse!('{"code":"000000","data":{}}')).toThrow('Invalid Binance Square trending')
  })

  it('parses the 新智元 Top 10 rail and ignores the latest column', () => {
    const html = [
      '<a class="art" href="asi-post.html?id=122394"><h3>最新文章</h3></a>',
      '<aside class="rail">',
      '<h2>Top <i>10</i> 热文</h2>',
      '<a class="top" href="asi-post.html?id=117512"><span class="no">1</span><h4>数学 &amp; 证明</h4></a>',
      '<a class="top" href="https://www.aiera.com.cn/asi-post.html?id=117546"><span class="no">2</span><h4>  中文版  </h4></a>',
      '<a class="top" href="asi-post.html?id=117512"><span class="no">3</span><h4>重复</h4></a>',
      '<a class="top" href="asi-post.html?id=1"><span class="no">4</span><h4> </h4></a>',
      '<p>按最近 30 天累计阅读量排序</p>',
      '</aside>',
    ].join('')
    expect(top.parse!(html)).toEqual([
      { id: '117512', title: '数学 & 证明', url: 'https://aiera.com.cn/asi-post.html?id=117512' },
      { id: '117546', title: '中文版', url: 'https://aiera.com.cn/asi-post.html?id=117546' },
    ])
    expect(top.parse!('<aside class="rail"><h2>Top <i>10</i> 热文</h2><p>累计阅读量</p></aside>')).toEqual([])
    expect(() => top.parse!('<html><a class="top" href="asi-post.html?id=1"><h4>外栏</h4></a></html>')).toThrow('Invalid 新智元 Top 10')
    expect(() => top.parse!('<aside class="rail"><h2>Top <i>10</i> 热文</h2><a class="top" href="nope">累计阅读量</a></aside>')).toThrow('Invalid 新智元 Top 10')
  })
})
