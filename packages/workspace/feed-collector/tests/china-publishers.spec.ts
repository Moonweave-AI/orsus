/** Publisher keyword routing and exact retained article reads. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/orsus-client-connection'
import type { RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../src/index.ts'
import { readPublicArticle } from '../src/public-article-reader.ts'
import { chinesePublisherDetail, chinesePublisherInputs, chinesePublisherSearch } from '../src/routes/china-publishers.ts'

const query = '无轨电车'
const articleText = '市立交通博物馆本周将开办一项关于无轨电车的展览。参观者可以看到不同年代的车辆和原始线路图。'.repeat(12)

it('retains the provider article selected by the SSPAI query and rejects a replacement ID or paid response', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  let articleId = 12345
  let free = true
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(new Request(input).url)
    expect(url.origin).toBe('https://sspai.com')
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('authorization')).toBeNull()
    if (url.pathname === '/api/v1/search') {
      expect(url.searchParams.get('type')).toBe('article')
      expect(url.searchParams.get('keyword')).toBe(query)
      return Response.json({ total: 1, list: [{ id: 12345, title: '<em>无轨电车</em>展览', summary: '展览预告' }] })
    }
    expect(url.pathname).toBe('/api/v1/article/info/get')
    expect(url.searchParams.get('id')).toBe('12345')
    return Response.json({ error: 0, data: { id: articleId, is_free: free, is_pay: !free, is_preview: false,
      body_extends: [], body: `<p>${articleText}</p>` } })
  })
  vi.stubGlobal('fetch', fetcher)
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(row => row.name === '少数派')!
    expect(source.nativeSearchFlows).toContain('F5')
    const result = await feeds.search({ mode: 'native', source: source.id, flow: 'F5', query })
    expect(result).toMatchObject({ status: 'ok', items: [{ item: { id: '12345', title: '无轨电车展览', url: 'https://sspai.com/post/12345' } }] })
    if (result.status !== 'ok' || !result.items[0]) throw new Error('Expected a retained SSPAI article')
    const { ref } = result.items[0]
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok',
      content: { kind: 'full', origin: 'native', text: `<p>${articleText}</p>` } })
    articleId = 12346
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'summary', text: '展览预告' } })
    articleId = 12345
    free = false
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'summary', text: '展览预告' } })
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('preserves news result order and excludes other kinds and external articles', () => {
  const paper = chinesePublisherSearch.find(route => route.sourceName === '澎湃新闻')!
  expect(JSON.parse(paper.postJson!(query))).toEqual({ word: query, orderType: 1, pageNum: 1, pageSize: 10, searchType: 1 })
  const article = { contId: '34000002', contType: 0, isOutForward: '0', link: '', name: '<font>无轨电车</font>展览' }
  const body = { code: 200, data: { list: [
    article,
    { ...article, contId: '34000003', isOutForward: '1', link: 'https://example.test' },
    { ...article, contId: '34000004', contType: 8 },
    { ...article, contId: '34000005', name: '<font> </font>' },
    { ...article, contId: '34000001' },
  ] } }
  expect(paper.parse(JSON.stringify(body), query)).toEqual([
    { id: '34000002', title: '无轨电车展览', url: 'https://www.thepaper.cn/newsDetail_forward_34000002' },
    { id: '34000001', title: '无轨电车展览', url: 'https://www.thepaper.cn/newsDetail_forward_34000001' },
  ])
  const huxiu = chinesePublisherSearch.find(route => route.sourceName === '虎嗅')!
  expect(huxiu.resolve(query).searchParams.get('s')).toBe(query)
  expect(huxiu.resolve('长于十个字符的精确关键词').searchParams.get('s')).toBe('长于十个字符的精确关')
  expect(huxiu.parse(JSON.stringify({ success: true, data: { s: '长于十个字符的精确关', datalist: [] } }), '长于十个字符的精确关键词')).toEqual([])
  expect(() => huxiu.parse(JSON.stringify({ success: true, data: { s: '火车', datalist: [] } }), query)).toThrow('Invalid Huxiu')
  for (const source of ['界面新闻', '雷峰网']) {
    expect(() => chinesePublisherSearch.find(route => route.sourceName === source)!.parse('<p>busy</p>', query)).toThrow('article search response')
  }
})

it('requires the Jiqizhixin article UUID even when another response has the same title', () => {
  const route = chinesePublisherDetail.find(value => value.sourceName === '机器之心')!
  const id = '8211c1d0-8fc8-4702-a83c-f099771be91b'
  const item = { id, title: '无轨电车展览', url: 'https://www.jiqizhixin.com/articles/2026-11-06-14' }
  expect(route.resolve(item, 'F5')?.href).toBe('https://www.jiqizhixin.com/api/article_library/articles/2026-11-06-14')
  const payload = { title: item.title, content: `<p>${articleText}</p>`,
    cover_image_url: `https://image.jiqizhixin.com/uploads/article/cover_image/${id}/cover.jpg` }
  expect(route.parse(JSON.stringify(payload), item)).toEqual({ format: 'html', text: payload.content })
  const wrongImage = payload.cover_image_url.replace(id, 'aaaac1d0-8fc8-4702-a83c-f099771be91b')
  expect(route.parse(JSON.stringify({ ...payload, cover_image_url: wrongImage }), item)).toBeUndefined()
})

it('matches Guancha article identity against its declared share URL and comment ID', async () => {
  const url = 'https://www.guancha.cn/CaiJing/2026_11_05_906921.shtml'
  const page = (id: string, sharePath: string) => `<title>无轨电车展览</title>
    <script>var share_options = {"url":"https://m.guancha.cn${sharePath}"};</script>
    <div class="content all-txt"><p>${articleText}</p></div>
    <div id="comments-container" data-from="cms" data-id="${id}"></div>`
  const read = (content: string) => readPublicArticle('观察者网', url, async () => ({
    url, statusCode: 200, truncated: false, body: { kind: 'html', content },
  }))
  const path = new URL(url).pathname
  await expect(read(page('906921', path))).resolves.toMatchObject({ format: 'text', text: articleText })
  await expect(read(page('906922', path))).resolves.toBeUndefined()
  await expect(read(page('906921', path.replace('2026_11_05', '2026_10_05')))).resolves.toBeUndefined()
})

it('reads CSDN public article text only when the provider marks both access checks as free', async () => {
  const url = 'https://blog.csdn.net/example/article/details/123456'
  const read = (access: string) => readPublicArticle('CSDN资讯', url, async () => ({
    url, statusCode: 200, truncated: false, body: { kind: 'html',
      content: `<title>无轨电车展览</title><link rel="canonical" href="${url}">
        <article id="article_content"><p>${articleText}</p></article><script>${access}</script>` },
  }))
  await expect(read('var payColumn = false; var isVipArticle = false;')).resolves.toMatchObject({ format: 'text', text: articleText })
  await expect(read('var payColumn = false; var isVipArticle = true;')).resolves.toBeUndefined()
  await expect(read('var payColumn = false;')).resolves.toBeUndefined()
})

it('checks the requested TMTPost article against the available public record in the rendered page', async () => {
  const url = 'https://www.tmtpost.com/8161596.html'
  const read = (postId: string, paid: boolean) => readPublicArticle('钛媒体', url, async () => ({
    url, statusCode: 200, truncated: false, body: { kind: 'html',
      content: `<title>无轨电车展览</title><article><p>${articleText}</p></article>
        <script type="application/json" id="__NUXT_DATA__">${JSON.stringify([
      ['ShallowReactive', 1], { data: 2, path: 3 }, { getPostInfo: 4 }, `/${postId}.html`,
      { result: 5, data: 6 }, 'ok',
      { status: 7, available: 8, access: 9, is_paid_special_column_post: 10, post_guid: 11, short_url: 12 },
      'published', true, null, paid, postId, `https://www.tmtpost.com/${postId}.html`,
    ])}</script>` },
  }))
  await expect(read('8161596', false)).resolves.toMatchObject({ format: 'text', text: articleText })
  await expect(read('8161597', false)).resolves.toBeUndefined()
  await expect(read('8161596', true)).resolves.toBeUndefined()
})

it('requires the selected SSPAI profile and keeps only its latest published posts', async () => {
  const adapter = chinesePublisherInputs.find(([name]) => name === '少数派')![1]
  const profile = 'https://sspai.com/u/editor/posts'
  const target = adapter.resolve(profile, 'F5')!
  expect(target.href).toBe('https://sspai.com/api/v1/user/slug/info/get?slug=editor')
  expect(adapter.resolve('https://sspai.com.example/u/editor/posts', 'F5')).toBeUndefined()
  const post = { id: 12345, title: '无轨电车展览', released_at: 1793924679, author: { id: 725653, slug: 'editor' } }
  let article = post
  let slug = 'editor'
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(new Request(input).url)
    if (url.pathname === '/api/v1/user/slug/info/get') return Response.json({ error: 0, data: { id: 725653, slug } })
    expect(url.href).toBe('https://sspai.com/api/v1/articles?offset=0&limit=20&author_ids=725653&include_total=false')
    return Response.json({ list: [article] })
  })
  await expect(adapter.readFixed!(target, fetcher)).resolves.toMatchObject([{ id: '12345', url: 'https://sspai.com/post/12345' }])
  expect(fetcher).toHaveBeenCalledTimes(2)
  article = { ...post, author: { id: 123456, slug: 'somebody-else' } }
  await expect(adapter.readFixed!(target, fetcher)).rejects.toThrow('outside the selected author')
  article = post
  slug = 'somebody-else'
  await expect(adapter.readFixed!(target, fetcher)).rejects.toThrow('author is unavailable')
})

it('reads the Leiphone category hot list in page order and rejects the latest list or another category', async () => {
  const adapter = chinesePublisherInputs.find(([name]) => name === '雷峰网')![1]
  const target = adapter.resolve('industrynews', 'F4')!
  expect(target.href).toBe('https://www.leiphone.com/category/industrynews')
  expect(adapter.resolve('https://www.leiphone.com/category/industrynews/ImOBQohDPl1jKYhR.html', 'F4')).toBeUndefined()
  const listed = (category: string, id: string, title: string) =>
    `<li><a href="https://www.leiphone.com/category/${category}/${id}.html">${title}</a></li>`
  const read = (heading: string, category: string, canonical = target.href) =>
    adapter.readFixed!(target, async () => new Response(`<link rel="cannoical" href="${canonical}">
      <div class="weekly-choice"><div class="rComTitle">每周精选</div><div class="list"><ul class="justTxt">
      ${listed('industrynews', 'RmOBQohDPl1jKYhR', '编辑推荐')}</ul></div></div>
      <div class="weekly-choice hotNew-article"><div class="rComTitle">${heading}</div><div class="list"><ul class="justTxt">
      ${listed(category, 'ImOBQohDPl1jKYhR', '展览')}${listed(category, 'LmOBQohDPl1jKYhR', '新线路')}</ul></div></div>`))
  await expect(read('热门文章', 'industrynews')).resolves.toMatchObject([
    { id: 'ImOBQohDPl1jKYhR', title: '展览' }, { id: 'LmOBQohDPl1jKYhR', title: '新线路' },
  ])
  await expect(read('最新文章', 'industrynews')).rejects.toThrow('no public hot list')
  await expect(read('热门文章', 'academic')).rejects.toThrow('Invalid Leiphone category hot article')
  await expect(read('热门文章', 'industrynews', 'https://www.leiphone.com/category/academic')).rejects.toThrow('no public hot list')
})
