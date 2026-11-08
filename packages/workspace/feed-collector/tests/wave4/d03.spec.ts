import { describe, expect, it, vi } from 'vitest'
import { wave4D03DetailRoutes, wave4D03Inputs, wave4D03Routes, wave4D03SearchRoutes } from '../../src/platform-batches/wave4/d03.ts'

function search(source: string) {
  const route = wave4D03SearchRoutes.find(candidate => candidate.sourceName === source)
  if (!route) throw new Error('Missing native search route')
  return route
}

describe('Chinese publisher native search', () => {
  it('keeps WordPress post order and validates Qbitai article targets', () => {
    const route = search('量子位')
    const request = route.resolve('AI & 产品')
    expect(request.origin + request.pathname).toBe('https://www.qbitai.com/wp-json/wp/v2/search')
    expect(request.searchParams.get('search')).toBe('AI & 产品')
    expect(request.searchParams.get('subtype')).toBe('post')
    const post = { id: 11, title: '量子位文章', url: 'https://www.qbitai.com/2026/11/11.html', type: 'post', subtype: 'post' }
    expect(route.parse(JSON.stringify([post, post]))).toEqual([
      { id: '11', title: '量子位文章', url: 'https://www.qbitai.com/2026/11/11.html' },
    ])
    expect(() => route.parse(JSON.stringify([{ ...post, url: 'https://example.com/2026/11/11.html' }]))).toThrow('Invalid 量子位 search item')
  })

  it('uses the ASI canonical article ID across search and public article reading', () => {
    const route = search('新智元')
    const [item] = route.parse(JSON.stringify([
      { id: 123, title: '新智元文章', url: 'https://aiera.com.cn/2026/11/05/other/admin/123/post/', type: 'post', subtype: 'post' },
    ]))
    const detail = wave4D03DetailRoutes.find(candidate => candidate.sourceName === '新智元')
    if (!item || !detail) throw new Error('Missing detail route')
    expect(item.url).toBe('https://aiera.com.cn/asi-post.html?id=123')
    expect(detail.resolve(item, 'F5')?.href).toBe('https://aiera.com.cn/wp-json/wp/v2/posts/123?_fields=id%2Clink%2Ccontent')
    const post = { id: 123, link: item.url, content: { protected: false, rendered: '<p>正文</p>' } }
    expect(detail.parse(JSON.stringify(post), item)).toEqual({ format: 'html', text: '<p>正文</p>' })
    expect(detail.parse(JSON.stringify({ ...post, content: { ...post.content, protected: true } }), item)).toBeUndefined()
    expect(detail.parse(JSON.stringify({ ...post, id: 124 }), item)).toBeUndefined()
  })

  it('reads Qidian ranked works from its native search page without including suggested authors', () => {
    const route = search('起点中文网')
    expect(route.resolve('科幻 & 小说').href).toBe('https://m.qidian.com/so/%E7%A7%91%E5%B9%BB%20%26%20%E5%B0%8F%E8%AF%B4.html')
    const pageData = { bookInfo: { records: [{ bid: 1010868264, bName: '作品', desc: '作品介绍' }] }, author: [{ bid: 123, bName: '作者' }] }
    const state = JSON.stringify({ pageContext: { pageProps: { pageData } } })
    expect(route.parse(`<script id="vite-plugin-ssr_pageContext" type="application/json">${state}</script>`)).toEqual([
      { id: '1010868264', title: '作品', url: 'https://book.qidian.com/info/1010868264/', summary: '作品介绍' },
    ])
    expect(() => route.parse('<html>验证码</html>')).toThrow('Missing Qidian search data')
  })
})

describe('publisher article detail', () => {
  it('reads Qbitai articles retained by RSS identity and rejects mismatched or protected content', () => {
    const route = wave4D03DetailRoutes.find(candidate => candidate.sourceName === '量子位')
    if (!route) throw new Error('Missing Qbitai detail route')
    const url = 'https://www.qbitai.com/2026/11/123.html'
    const item = { id: 'https://www.qbitai.com/?p=123', url, title: '量子位文章' }
    expect(route.resolve(item, 'F5')?.pathname).toBe('/wp-json/wp/v2/posts/123')
    const post = { id: 123, link: url, content: { protected: false, rendered: '<p>正文</p>' } }
    expect(route.parse(JSON.stringify(post), item)).toEqual({ format: 'html', text: '<p>正文</p>' })
    expect(route.parse(JSON.stringify({ ...post, link: 'https://www.qbitai.com/2026/10/123.html' }), item)).toBeUndefined()
    expect(route.parse(JSON.stringify({ ...post, content: { ...post.content, protected: true } }), item)).toBeUndefined()
  })

  it('preserves nested body markup and excludes other content on a Sohu article page', () => {
    const route = wave4D03DetailRoutes.find(candidate => candidate.sourceName === '搜狐新闻')
    if (!route) throw new Error('Missing Sohu detail route')
    const item = { id: '12345678', url: 'https://www.sohu.com/a/12345678_123456', title: '文章' }
    expect(route.resolve(item, 'F4')?.href).toBe('https://m.sohu.com/a/12345678_123456/')
    const page = `<link rel="canonical" href="${item.url}"><section id="articleContent"><div><p>正文</p></div></section><p>推荐</p>`
    expect(route.parse(page, item)).toEqual({ format: 'html', text: '<div><p>正文</p></div>' })
    expect(route.parse(page.replace('_123456', '_111111'), item)).toBeUndefined()
  })

  it('reads Yicai full-text results with the original filters and nested body identity', () => {
    const route = search('第一财经')
    const request = route.resolve('利率')
    expect(request.searchParams.get('keys')).toBe(encodeURIComponent('利率'))
    expect(request.searchParams.get('type')).toBe('0')
    const row = { id: '12345678', url: '/news/12345678.html', title: '<em>利率</em>&amp;市场', desc: '简介' }
    const [item] = route.parse(JSON.stringify({ status: 1, results: { docs: [row] } }))
    const detail = wave4D03DetailRoutes.find(candidate => candidate.sourceName === '第一财经')
    if (!item || !detail) throw new Error('Missing Yicai result')
    expect(item.title).toBe('利率&市场')
    expect(detail.resolve(item, 'F5')?.href).toBe('https://www.yicai.com/news/12345678.html')
    expect(detail.parse('<div id="multi-text"><p>正文</p></div><comment id="12345678"></comment>', item))
      .toEqual({ format: 'html', text: '<p>正文</p>' })
    expect(detail.parse('<div id="multi-text"><p>正文</p></div><comment id="99999999"></comment>', item)).toBeUndefined()
  })

  it('retains the Sohu hot news order and rejects rows whose URL disagrees with their ID', () => {
    const route = search('搜狐新闻')
    expect(route.resolve('AI & 新闻').searchParams.get('q')).toBe('AI & 新闻')
    const rows = [
      { id: '12345678', url: 'https://www.sohu.com/a/12345678_123456?tracking=1', title: '文章' },
      { id: '87654321', url: 'https://www.sohu.com/a/87654321_123456', title: '新闻' },
    ]
    const body = (list: unknown[]) => JSON.stringify({ success: true, code: 0, data: { coze_ark_001: { list } } })
    expect(route.parse(body([...rows, ...rows])).map(item => item.id)).toEqual(['12345678', '87654321'])
    expect(() => route.parse(body([{ ...rows[0], id: '12345679' }]))).toThrow('Invalid Sohu hot news item')
  })
})

it('reads an unencoded free Qidian chapter with matching book and chapter identities', () => {
  const route = wave4D03DetailRoutes.find(candidate => candidate.sourceName === '起点中文网')
  if (!route) throw new Error('Missing Qidian chapter detail')
  const item = { id: '12345678:87654321', url: 'https://m.qidian.com/chapter/12345678/87654321/', title: '章节' }
  expect(route.resolve(item, 'F2')?.href).toBe(item.url)
  const chapter = { chapterId: 87654321, isBuy: 1, price: 0, fEnS: 0, content: '<p>正文</p>' }
  const page = (chapterInfo: typeof chapter, bookId = 12345678) => {
    const pageData = { bookInfo: { bookId }, chapterInfo }
    const state = JSON.stringify({ pageContext: { pageProps: { pageData } } })
    return `<script id="vite-plugin-ssr_pageContext" type="application/json">${state}</script>`
  }
  expect(route.parse(page(chapter), item)).toEqual({ format: 'html', text: '<p>正文</p>' })
  expect(route.parse(page({ ...chapter, price: 1 }), item)).toBeUndefined()
  expect(route.parse(page({ ...chapter, fEnS: 1 }), item)).toBeUndefined()
  expect(route.parse(page(chapter, 12345679), item)).toBeUndefined()
})

describe('public document modification reads', () => {
  function selected(name: string, input: string) {
    const adapter = wave4D03Inputs.find(([source]) => source === name)?.[1]
    const url = adapter?.resolve(input, 'F5')
    if (!adapter?.readFixed || !url) throw new Error('Missing document adapter')
    return { adapter, read: adapter.readFixed, url }
  }

  it('exposes public document subscription reads for both publishers with the same validated resource', () => {
    for (const [name, input] of [
      ['腾讯文档公开页', 'https://docs.qq.com/doc/DQUpZSWtBd0JLcWdT'],
      ['石墨文档公开页', 'https://shimo.im/docs/WlArzbzMabtOm2A2'],
    ] as const) {
      const { adapter, url } = selected(name, input)
      expect(adapter.flows).toContain('F2')
      expect(adapter.resolve(input, 'F2')?.href).toBe(url.href)
    }
  })

  it('requires the selected Tencent document identity and an explicit readable status', async () => {
    const input = 'https://docs.qq.com/doc/DQUpZSWtBd0JLcWdT?tracking=1'
    const { adapter, read, url } = selected('腾讯文档公开页', input)
    const base = {
      authInfo: { attribute: { canRead: true } },
      docInfo: {
        padInfo: { padId: 'AJYIkAwBKqgS', padTitle: '演示文档' },
        shareLink: '//docs.qq.com/doc/DQUpZSWtBd0JLcWdT',
        lastModifyTime: 1777957041000,
        docStatus: 0,
      },
    }
    const response = (payload: object) => new Response(`<script>window.basicClientVars=JSON.parse(decodeURIComponent(escape(atob('${Buffer.from(JSON.stringify(payload)).toString('base64')}'))))</script>`)
    const transport = async () => response(base)
    expect(url.href).toBe('https://docs.qq.com/doc/DQUpZSWtBd0JLcWdT')
    expect(adapter.resolve(input.replace('docs.qq.com', 'docs.qq.com.example.invalid'), 'F5')).toBeUndefined()
    await expect(read(url, transport)).resolves.toEqual([{
      id: 'AJYIkAwBKqgS', title: '演示文档', url: url.href, publishedAt: '2026-05-05T04:57:21.000Z',
    }])
    await expect(read(url, async () => response({ ...base, authInfo: { attribute: { canRead: false } } })))
      .rejects.toThrow('Invalid or inaccessible Tencent document')
  })

  it('distinguishes a public Shimo update from a successful permission-denied response', async () => {
    const { read, url } = selected('石墨文档公开页', 'https://shimo.im/docs/WlArzbzMabtOm2A2/')
    const item = {
      guid: 'WlArzbzMabtOm2A2', name: '更新日志', updatedAt: '2026-03-24T06:10:54.000Z',
      url: '/docs/WlArzbzMabtOm2A2', isDelete: 0, isFolder: false, passwordProtected: false, permissions: { readable: true },
    }
    expect(url.href).toBe('https://shimo.im/lizard-api/files/WlArzbzMabtOm2A2')
    await expect(read(url, async () => Response.json(item))).resolves.toEqual([{
      id: 'WlArzbzMabtOm2A2', title: '更新日志', url: 'https://shimo.im/docs/WlArzbzMabtOm2A2', publishedAt: item.updatedAt,
    }])
    await expect(read(url, async () => Response.json({ ...item, permissions: { readable: false } })))
      .rejects.toThrow('Invalid or inaccessible Shimo document')
  })
})

it('subscribes to a selected Douban serial and retains only its last published chapters', async () => {
  const route = wave4D03Inputs.find(([source]) => source === '豆瓣阅读')?.[1]
  const input = 'https://read.douban.com/column/71355494/'
  const url = route?.resolve(input, 'F2')
  if (!route?.readFixed || !url) throw new Error('Missing Douban Read subscription')
  expect(route.resolve('https://read.douban.com/ebook/71355494/', 'F2')).toBeUndefined()
  expect(route.resolve(input.replace('read.douban.com', 'read.douban.com.example'), 'F2')).toBeUndefined()
  const entry = {
    id: '684364982', title: '连载更新', onSaleTime: '2026-01-12T20:01:18+08:00',
    isOnSale: true, isWithdrawn: false, links: { reader: '/reader/column/71355494/chapter/684364982/' },
  }
  const first = () => Response.json({ total: 2, list: [entry] })
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(first())
    .mockResolvedValueOnce(Response.json({ total: 2, list: [entry, { isWithdrawn: true }] }))
    .mockResolvedValueOnce(first())
    .mockResolvedValueOnce(Response.json({
      total: 2, list: [{ ...entry, links: { reader: '/reader/column/99999999/chapter/684364982/' } }, { isWithdrawn: true }],
    }))
  await expect(route.readFixed(url, fetch)).resolves.toEqual([{
    id: '71355494:684364982', title: '连载更新', url: 'https://read.douban.com/reader/column/71355494/chapter/684364982/',
    publishedAt: '2026-01-12T12:01:18.000Z',
  }])
  expect(fetch.mock.calls.slice(0, 2).map(([target]) => new URL(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url).search)).toEqual(['?start=0&limit=1', '?start=0&limit=12'])
  await expect(route.readFixed(url, fetch)).rejects.toThrow('Invalid Douban Read chapter identity')
})

it('reads a selected Ximalaya album in reverse episode order and rejects tracks from another album', async () => {
  const route = wave4D03Inputs.find(([source]) => source === '喜马拉雅专栏')?.[1]
  const url = route?.resolve('40156708', 'F5')
  if (!route?.readFixed || !url) throw new Error('Missing Ximalaya album updates')
  expect(url.searchParams.get('isAsc')).toBe('false')
  const track = {
    albumId: 40156708, trackId: 333552656, title: '最近一集', createdAt: 1599214312000,
    isDraft: false, isPublic: true, status: 1, isPaid: true,
  }
  const response = (albumId: number) => Response.json({ ret: 0, data: { pageId: 1, pageSize: 20, list: [{ ...track, albumId }] } })
  await expect(route.readFixed(url, async () => response(40156708))).resolves.toEqual([{
    id: '333552656', title: '最近一集', url: 'https://www.ximalaya.com/sound/333552656',
    publishedAt: new Date(track.createdAt).toISOString(),
  }])
  await expect(route.readFixed(url, async () => response(51079830))).rejects.toThrow('Invalid Ximalaya album track identity')
  await expect(route.readFixed(url, async () => Response.json({ ret: 924 }))).rejects.toThrow('Ximalaya album tracks are unavailable')
})

it('reads published works from the selected Douban author page in the publisher order', async () => {
  const route = wave4D03Inputs.find(([source]) => source === '豆瓣阅读')?.[1]
  const url = route?.resolve('https://read.douban.com/author/63733296/', 'F5')
  if (!route?.readFixed || !url) throw new Error('Missing Douban Read author route')
  expect(url.href).toBe('https://read.douban.com/author/63733296/published')
  expect(route.resolve('https://read.douban.com/column/32548289/', 'F5')).toBeUndefined()
  const response = (identity: string, id = '32548289') => new Response(`
    <meta property="og:url" content="${identity}">
    <section class="published-items-pagebody"><section class="published-items">
      <div class="hd"><span class="total-number">2</span></div>
      <ul class="auhtor-published-items">
        <li class="item"><div class="info"><div class="title">
          <a href="/ebook/138246806/?icn=from-author-page">短篇</a>
        </div><div class="author-reco" data-item-id="138246806" data-item-is-column="false"></div></div></li>
        <li class="item"><div class="info"><div class="title">
          <a href="/column/32548289/?icn=from-author-page">连载</a>
        </div><div class="author-reco" data-item-id="${id}" data-item-is-column="true"></div></div></li>
      </ul>
    </section></section>`)
  await expect(route.readFixed(url, async () => response(url.href))).resolves.toEqual([
    { id: '138246806', title: '短篇', url: 'https://read.douban.com/ebook/138246806/' },
    { id: '32548289', title: '连载', url: 'https://read.douban.com/column/32548289/' },
  ])
  await expect(route.readFixed(url, async () => response(url.href.replace('63733296', '1202619'))))
    .rejects.toThrow('Invalid Douban Read author publications')
  await expect(route.readFixed(url, async () => response(url.href, '32123456')))
    .rejects.toThrow('Invalid Douban Read author work')
})

it('subscribes to the public notes of a selected Jianshu author and rejects another author’s notes', async () => {
  const route = wave4D03Inputs.find(([source]) => source === '简书')?.[1]
  const author = 'b2acb468a2cd'
  const url = route?.resolve(`https://www.jianshu.com/u/${author}`, 'F2')
  if (!route?.readFixed || !url) throw new Error('Missing Jianshu subscription')
  expect(route.resolve(author, 'F2')?.href).toBe(url.href)
  expect(route.resolve(`https://other.example/u/${author}`, 'F2')).toBeUndefined()
  const note = { id: 97182742, title: '作者新文章', slug: '0f08d1c8e432', first_shared_at: '2026-11-06T00:00:00.000Z' }
  const response = (slug: string) => Response.json([{ object: { data: { ...note, user: { slug } } } }])
  await expect(route.readFixed(url, async () => response(author))).resolves.toEqual([{
    id: '97182742', title: '作者新文章', url: 'https://www.jianshu.com/p/0f08d1c8e432', publishedAt: note.first_shared_at,
  }])
  await expect(route.readFixed(url, async () => response('abcdefabcdef'))).rejects.toThrow('Jianshu note belongs to another author')
})


it('keeps Ifanr’s native top search order and links each term to a search, with no article body', () => {
  const route = wave4D03Routes.find(candidate => candidate.sourceName === '爱范儿' && candidate.flow === 'F4')
  if (!route?.parse) throw new Error('Missing Ifanr top search route')
  expect(route.parse(JSON.stringify({ words: ['iPhone', '手机 测评', 'iPhone'] }))).toEqual([
    { id: 'search:iPhone', title: 'iPhone', url: 'https://www.ifanr.com/search?query=iPhone' },
    { id: 'search:手机 测评', title: '手机 测评', url: 'https://www.ifanr.com/search?query=%E6%89%8B%E6%9C%BA+%E6%B5%8B%E8%AF%84' },
  ])
  expect(() => route.parse?.(JSON.stringify({ objects: [{ post_title: '文章' }] }))).toThrow('Invalid Ifanr top search terms')
})
