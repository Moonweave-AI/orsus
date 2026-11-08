import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../src/feed-descriptor.ts'
import { wave4D18Feeds } from '../src/feed-sources/wave4/d18.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a recorded fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function reader(name: string, kind: 'F1' | 'F2' | 'F4' | 'F5' | 'F6' | 'detail' | 'search') {
  const source = wave4D18Feeds.find(item => item.sourceName === name)
  const command = kind === 'detail' ? source?.detail?.command : kind === 'search' ? source?.search?.command : source?.commands[kind]
  if (command?.driver !== 'local') throw new Error('Expected local reader')
  return command.read
}

function fixture(pages: Record<string, { html: string; redirect?: string; globals?: Record<string, unknown> }>, responses: unknown[] = []) {
  let document: JSDOM | undefined
  const goto = vi.fn(async (target: string) => {
    document?.window.close()
    const spec = pages[target]
    if (!spec) throw new Error('Unexpected page')
    document = new JSDOM(spec.html, { url: spec.redirect ?? target, runScripts: 'outside-only' })
    if (spec.globals) Object.assign(document.window, spec.globals)
  })
  const evaluate = vi.fn(async (script: string): Promise<unknown> => document?.window.eval(script))
  const methods = { goto, evaluate, wait: async () => {}, startNetworkCapture: async () => true, readNetworkCapture: async () => responses }
  const page = new Proxy({} as IPage, {
    get(_target, method) {
      if (!(method in methods)) throw new Error(`Unexpected browser method: ${String(method)}`)
      const value: unknown = Reflect.get(methods, method)
      return value
    },
  })
  return { page, goto, close: () => document?.window.close() }
}

function favorite(id: number, title: string, host = 'item.taobao.com', extra = ''): string {
  return `<li data-id="${id}" class="J_FavListItem ${extra}"><a class="img-item-title-link" href="https://${host}/item.htm?id=${id}&spm=tracking">${title}</a></li>`
}

it('reads Autohome article text only when the page reports the matching article', async () => {
  const url = 'https://www.autohome.com.cn/news/202611/1318189.html'
  const markup = (idString: string) => `<script type="application/json" id="__NEXT_DATA__">${JSON.stringify({
    props: { pageProps: { typeString: 'news', yearString: '202611', idString,
      articleContent: { title: 'Road test', content: '<p>First paragraph</p><p>Second paragraph</p>', publishDate: '2026-11-05 17:26:00' },
    } },
  })}</script>`
  const pages = { [url]: { html: markup('1318189') } }
  const { page, goto, close } = fixture(pages)
  const read = reader('汽车之家', 'detail')
  try {
    await expect(read({ page, fetch, args: { url: url + '?source=tracking' } })).resolves.toEqual([{
      id: '1318189', url, title: 'Road test', publishedAt: '2026-11-05 17:26:00',
      content: { text: 'First paragraph\n\nSecond paragraph', format: 'text' },
    }])
    expect(goto).toHaveBeenCalledWith(url)
    pages[url].html = markup('1318190')
    await expect(read({ page, fetch, args: { url } })).rejects.toThrow('Matching article content')
  } finally { close() }
})

it('reads the canonical Yiche article body on its official author website', async () => {
  const url = 'https://news.yiche.com/hao/wenzhang/114144449/'
  const authorPage = 'https://hao.yiche.com/wenzhang/114144449/'
  const markup = (canonical: string) => `<link rel="canonical" href="${canonical}"><h1 class="news-detail-header">Road test</h1>
    <ul class="news-detail-profile"><li>Author</li><li>2026-10-25 12:15</li></ul>
    <div class="news-detail-main">Article body</div><aside>Recommendations</aside>`
  const pages = { [authorPage]: { html: markup(url) } }
  const { page, goto, close } = fixture(pages)
  const read = reader('易车', 'detail')
  try {
    await expect(read({ page, fetch, args: { url } })).resolves.toEqual([{
      id: '114144449', url, title: 'Road test', publishedAt: '2026-10-25 12:15',
      content: { text: 'Article body', format: 'text' },
    }])
    expect(goto).toHaveBeenCalledWith(authorPage)
    pages[authorPage].html = markup('https://news.yiche.com/hao/wenzhang/123/')
    await expect(read({ page, fetch, args: { url } })).rejects.toThrow('Matching article content')
  } finally { close() }
})

it('returns articles and videos from the requested Yiche search, including confirmed empty searches', async () => {
  const query = 'Model Y'
  const url = 'https://so.yiche.com/qiche/Model%20Y/'
  const html = '<meta name="Keywords" content="Model Y">'
  const pages = { [url]: { html: html + `
    <a href="https://news.yiche.com/hao/wenzhang/2/">Header promotion</a>
    <h3 class="link-set"><a href="https://example.com/vplay/4.html">Third-party result</a></h3>
    <h3 class="link-set"><a href="//news.yiche.com/hao/wenzhang/42/?source=tracking" title="Article">Article excerpt</a></h3>
    <h3 class="link-set"><a href="//vc.yiche.com/vplay/56.html">Video</a></h3>`,
  } }
  const { page, close } = fixture(pages)
  const read = reader('易车', 'search')
  try {
    await expect(read({ page, fetch, args: { query } })).resolves.toEqual([
      { id: '42', title: 'Article', url: 'https://news.yiche.com/hao/wenzhang/42/' },
      { id: '56', title: 'Video', url: 'https://vc.yiche.com/vplay/56.html' },
    ])
    pages[url].html = html + '<div class="no-result-box"><p class="p-tit"><em>Model Y</em></p></div>'
    await expect(read({ page, fetch, args: { query } })).resolves.toEqual([])
    pages[url].html = html + '<div class="no-result-box"><p class="p-tit"><em>Model 3</em></p></div>'
    await expect(read({ page, fetch, args: { query } })).rejects.toThrow('recognizable article or video search results')
  } finally { close() }
})

it('preserves the displayed board and explicit product positions from JD rankings', async () => {
  const url = 'https://www.jd.com/phb/key_5025fe348a2e54cc86ef.html'
  const markup = (positions: number[]) => `<header class="brand-header"><h1 class="icon-center">京东商城产品排行榜</h1></header>
    <div class="brand-content-wrapper">${positions.map((position, index) => `
      <div class="content-item"><div class="rank">TOP<br><span>${position}</span></div>
        <div class="hot-product"><div class="product-details"><div class="detail">
          <a href="https://item.jd.com/${index + 42}.html?tracking=1">Product ${index + 1}</a>
        </div></div></div>
      </div>`).join('')}</div>`
  const { page, goto, close } = fixture({ 'about:blank': { html: '' } })
  await goto('about:blank')
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(markup([1, 2])))
    .mockResolvedValueOnce(new Response(markup([1, 3])))
  const read = reader('京东', 'F4')
  try {
    await expect(read({ page, fetch: request, args: { url } })).resolves.toEqual([
      { id: '42', title: 'Product 1', url: 'https://item.jd.com/42.html', summary: '京东商城产品排行榜 · 第 1 名' },
      { id: '43', title: 'Product 2', url: 'https://item.jd.com/43.html', summary: '京东商城产品排行榜 · 第 2 名' },
    ])
    await expect(read({ page, fetch: request, args: { url } })).rejects.toThrow('JD did not show the requested product ranking')
    await expect(read({ page, fetch: request, args: { url: 'https://search.jd.com/Search?keyword=rank' } })).rejects.toThrow('Invalid JD page URL')
    expect(goto).toHaveBeenCalledTimes(1)
  } finally { close() }
})

it('returns only Fliggy’s explicit domestic ticket bestseller ranks', async () => {
  const url = 'https://www.fliggy.com/piao/'
  const card = (rank: number, id: number) => `<dd class="hot-item"><a href="//s.fliggy.com/scenic/detail.htm?sid=${id}">
    <i class="index-wrap">${rank}</i><span class="hot-title">Attraction ${id}</span>
  </a></dd>`
  const markup = (second: number) => `<h2 class="domesticTickets">国内门票</h2>
    <dl><dt>推荐</dt>${card(1, 111)}</dl>
    <div class="J_hotWrap"><div class="hot-sall-wrap"><dl><dt>热卖排行榜</dt>${card(1, 42)}${card(second, 77)}</dl></div></div>`
  const pages = { [url]: { html: markup(2) } }
  const { page, close } = fixture(pages)
  const read = reader('飞猪', 'F4')
  try {
    await expect(read({ page, fetch, args: {} })).resolves.toEqual([
      { id: '42', title: 'Attraction 42', url: 'https://s.fliggy.com/scenic/detail.htm?sid=42', summary: '国内门票 · 热卖排行榜 · 第 1 名' },
      { id: '77', title: 'Attraction 77', url: 'https://s.fliggy.com/scenic/detail.htm?sid=77', summary: '国内门票 · 热卖排行榜 · 第 2 名' },
    ])
    pages[url].html = markup(3)
    await expect(read({ page, fetch, args: {} })).rejects.toThrow('domestic ticket ranking')
  } finally { close() }
})

it('reads the first page of Fliggy’s native recommendation scene only in the signed-in session', async () => {
  const home = 'https://www.fliggy.com/'
  const pages = { [home]: { html: '<div class="flg-site-login"><div class="login-info-bar"><span class="nickname">User</span></div></div>' } }
  const response = (rids: string, value: unknown) => ({
    url: 'https://fcecore.fliggy.com/mget?' + new URLSearchParams({
      rids, extParams: JSON.stringify({ tabType: 'PCGUL', appId: '16051', sceneId: '307667', pageNo: 1 }),
    }).toString(),
    captureComplete: true, responseStatus: 200, responsePreview: '/**/__jp1(' + JSON.stringify(value) + ');',
  })
  const { page, close } = fixture(pages, [
    response('111111', { success: false }),
    response('850162', { success: true, data: { 850162: { rid: '850162', data: [{ dataList: [
      { id: 42, title: 'Selected trip', templateType: 'ITEM', clickUrl: 'https://traveldetail.fliggy.com/item.htm?id=42&scm=tracking' },
      { id: 77, title: 'Wrong trip', templateType: 'ITEM', clickUrl: 'https://traveldetail.fliggy.com/item.htm?id=78' },
    ] }] } } }),
  ])
  const read = reader('飞猪', 'F1')
  try {
    await expect(read({ page, fetch, args: {} })).resolves.toEqual([
      { id: '42', title: 'Selected trip', url: 'https://traveldetail.fliggy.com/item.htm?id=42' },
    ])
    pages[home].html = '<div class="flg-site-login"><a href="https://login.taobao.com/member/login.jhtml">登录</a></div>'
    await expect(read({ page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { close() }
})

it('limits JD storefront results to the selected shop’s explicit new arrivals section', async () => {
  const url = 'https://mall.jd.com/index-1000487958.html'
  const module = (heading: string, id: number) => `<div class="j-module">
    <div class="jTitle"><span class="jTitleName">${heading}</span></div>
    <ul><li><div class="jItem"><div class="jDesc"><a href="//item.jd.com/${id}.html">Product ${id}</a></div></div></li></ul>
  </div>`
  const markup = (shop: string) => `<title>Store - 京东</title><input type="hidden" id="shop_id" value="${shop}">
    ${module('畅销推荐', 1)}${module('新品上架', 2)}`
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(markup('1000487958')))
    .mockResolvedValueOnce(new Response(markup('1000487959')))
  const { page, goto, close } = fixture({ 'about:blank': { html: '' } })
  await goto('about:blank')
  const read = reader('京东', 'F5')
  try {
    await expect(read({ page, fetch: request, args: { url } })).resolves.toEqual([
      { id: '2', title: 'Product 2', url: 'https://item.jd.com/2.html', summary: 'Store · 新品上架' },
    ])
    await expect(read({ page, fetch: request, args: { url } })).rejects.toThrow('new arrivals section')
  } finally { close() }
})

it('reads Qyer forum results and distinguishes an empty response from malformed or foreign results', async () => {
  const url = 'https://bbs.qyer.com/thread-3503263-1.html'
  const thread = { tid: 3503263, t_title: 'Trip journal', t_url: '//bbs.qyer.com/thread-3503263-1.html', c_time: '2020-12-20', content: 'Trip excerpt' }
  const payload = (list: unknown[], total: number) => ({ error_code: 0, result: 'ok', data: { type: 'bbs', data: { total, list } } })
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(payload([thread, thread], 2)))
    .mockResolvedValueOnce(Response.json(payload([], 0)))
    .mockResolvedValueOnce(Response.json(payload([{ ...thread, t_url: 'https://example.com/thread-3503263-1.html' }], 1)))
  const read = reader('穷游', 'search')
  const args = { query: '成都' }
  await expect(read({ page: null, fetch: request, args })).resolves.toEqual([
    { id: '3503263', url, title: 'Trip journal', publishedAt: '2020-12-20', summary: 'Trip excerpt' },
  ])
  expect(requestUrl(request.mock.calls[0]?.[0])).toBe('https://search.qyer.com/newBbs?ajaxID=5be149fd7b20e5c1476b7117&keyword=%E6%88%90%E9%83%BD&tab=bbs&page=1&post_time_mode=1&post_time_start=&post_time_end=&post_order=1&post_type=0')
  await expect(read({ page: null, fetch: request, args })).resolves.toEqual([])
  await expect(read({ page: null, fetch: request, args })).rejects.toThrow('no recognizable forum threads')
})

it('returns matching Autohome article-tab results with HTTPS links and recognizes a confirmed empty search', async () => {
  const show = { title: 'Road test', jump_url: 'http://www.autohome.com.cn/advice/202501/1303437.html', publish_time: '2025-01-10 09:21:50', index_detail: 'Excerpt' }
  const card = { type: 'card', iteminfo: { biz_type: 1, biz_id: 1303437, data: { show } } }
  const payload = (itemlist: unknown, rowcount: number, q = 'MODEL Y') => ({ returncode: 0, result: { itemlist, matchinfo: { q }, other: { rowcount } } })
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(payload([card, card], 2)))
    .mockResolvedValueOnce(Response.json(payload(null, 0)))
    .mockResolvedValueOnce(Response.json(payload([card], 1, 'Model 3')))
  const read = reader('汽车之家', 'search')
  const args = { query: 'Model Y' }
  await expect(read({ page: null, fetch: request, args })).resolves.toEqual([{
    id: '1303437', title: 'Road test', url: 'https://www.autohome.com.cn/advice/202501/1303437.html',
    publishedAt: '2025-01-10 09:21:50', summary: 'Excerpt',
  }])
  const url = new URL(requestUrl(request.mock.calls[0]?.[0]))
  expect(url.origin + url.pathname).toBe('https://sou.api.autohome.com.cn/v1/search')
  expect(url.searchParams.get('pid')).toBe('90300025')
  expect(url.searchParams.get('q')).toBe('Model Y')
  await expect(read({ page: null, fetch: request, args })).resolves.toEqual([])
  await expect(read({ page: null, fetch: request, args })).rejects.toThrow('matching article search results')
})

it('reads Yiche authored articles and videos from verified follows and excludes recommended authors', async () => {
  const following = 'https://hao.yiche.com/following/'
  const profile = 'https://i.yiche.com/u237870543/!all/'
  const card = (id: string, state: string) => `<a href="https://i.yiche.com/u${id}/" class="ych-list-item-wrap">
    <li class="ych-list-item" data-uid="${id}"><button class="${state}" data-uid="${id}">关注</button></li></a>`
  const roster = (count: string, cards: string) => `<em data-count="${count}" id="attention_num"></em>
    <div class="atttention-ych-tab"><ul class="list ych-list-con">${cards}</ul></div>`
  const work = (kind: string, url: string, title: string, date: string) => `<div class="${kind}-item">
    <h2 class="title"><a href="${url}">${title}</a></h2><div class="bottom-right"><span>${date}</span></div>
  </div>`
  const article = 'https://news.yiche.com/hao/wenzhang/114144449/'
  const video = 'https://vc.yiche.com/vplay/13946025.html'
  const pages = {
    [following]: { html: roster('1', card('237870543', 'cancel-follow-btn') + card('123', 'follow-btn')),
      globals: { myUid: 999, isMySubscribe: true } },
    [profile]: { html: `<h1 class="user-info-showName">Author</h1><div class="quanbu-list"><div class="list">
      ${work('article', article, 'Article', '2026-10-25')}${work('video', video, 'Video', '2026-10-29')}</div></div>` },
  }
  const { page, goto, close } = fixture(pages)
  try {
    await expect(reader('易车', 'F2')({ page, fetch, args: {} })).resolves.toEqual([
      { id: 'video-13946025', url: video, title: 'Video', publishedAt: '2026-10-29', summary: 'Author · 视频' },
      { id: 'article-114144449', url: article, title: 'Article', publishedAt: '2026-10-25', summary: 'Author · 文章' },
    ])
    expect(goto.mock.calls).toEqual([[following], [profile], [following]])
    pages[following].globals.myUid = 0
    await expect(reader('易车', 'F2')({ page, fetch, args: {} })).rejects.toThrow('signed-in following roster')
  } finally { close() }
})

it('classifies the official Yiche sign-in redirect without returning recommendations', async () => {
  const following = 'https://hao.yiche.com/following/'
  const { page, close } = fixture({
    [following]: { html: '<title>登录</title>', redirect: 'https://i.yiche.com/authenservice/login.html?returnurl=following' },
  })
  try {
    await expect(reader('易车', 'F2')({ page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  } finally { close() }
})

it('reads the Taobao favorites page and follows only its own next-page link', async () => {
  const base = 'https://shoucang.taobao.com/item_collect_n.htm'
  const { page, goto, close } = fixture({
    [base]: { html: `<a href="https://item.taobao.com/item.htm?id=999">Advertisement</a>${favorite(42, 'First')}
      <a class="J_NextPage" href="?startRow=30">下一页</a>` },
    [base + '?startRow=30']: { html: `${favorite(42, 'First again')}${favorite(77, 'Second')}` },
  })
  try {
    await expect(reader('淘宝', 'F6')({ page, fetch, args: {} })).resolves.toEqual([
      { id: '42', title: 'First', url: 'https://item.taobao.com/item.htm?id=42' },
      { id: '77', title: 'Second', url: 'https://item.taobao.com/item.htm?id=77' },
    ])
    expect(goto).toHaveBeenCalledTimes(2)
  } finally { close() }
})

it('preserves Tmall attribution when filtering the shared favorite list', async () => {
  const base = 'https://shoucang.taobao.com/item_collect_n.htm'
  const { page, close } = fixture({
    [base]: { html: favorite(42, 'Taobao') + favorite(43, 'Tmall', 'detail.tmall.com') + favorite(44, 'Marked Tmall', 'item.taobao.com', 'istmall') },
  })
  try {
    await expect(reader('天猫', 'F6')({ page, fetch, args: {} })).resolves.toMatchObject([{ id: '43' }, { id: '44' }])
  } finally { close() }
})

it('reads the seller roster from Taobao’s shop collection', async () => {
  const base = 'https://shoucang.taobao.com/shop_collect_list_n.htm'
  const { page, close } = fixture({
    [base]: { html: '<div class="shop-card"><a class="shop-name-link" href="https://store.taobao.com/?shop_id=42&spm=tracking">Shop A</a></div>' },
  })
  try {
    await expect(reader('淘宝', 'F2')({ page, fetch, args: {} })).resolves.toEqual([
      { id: '42', title: 'Shop A', url: 'https://store.taobao.com/?shop_id=42' },
    ])
  } finally { close() }
})

it('reads weekly arrivals only for the selected followed Tmall storefront', async () => {
  const url = 'https://shoucang.taobao.com/shop_collect_list_n.htm'
  const shop = (id: number, tmall: boolean, count: number) => `<li class="fav-shop ${tmall ? 'fav-shop-tmall' : ''}" data-id="${id}">
    <div class="J_ItemListBox ${count ? 'latestUp-select' : ''}">
      <div class="J_SideTab latestUp" data-item-count="${count}">本周上新</div>
      <ul class="item-list-latestUp-ul"><li class="item-box"><div class="item">
        <a title="New product ${id}" href="//item.taobao.com/item.htm?id=${id}"></a>
      </div></li></ul>
    </div>
  </li>`
  const pages = { [url]: { html: shop(42, true, 1) + shop(77, false, 1) } }
  const { page, close } = fixture(pages)
  const read = reader('天猫', 'F5')
  try {
    await expect(read({ page, fetch, args: { shop: '42' } })).resolves.toEqual([
      { id: '42', title: 'New product 42', url: 'https://item.taobao.com/item.htm?id=42' },
    ])
    await expect(read({ page, fetch, args: { shop: '77' } })).rejects.toThrow('did not show this shop')
    pages[url].html = shop(42, true, 0)
    await expect(read({ page, fetch, args: { shop: '42' } })).resolves.toEqual([])
  } finally { close() }
})

it('reads the selected followed Taobao shop’s weekly arrivals and ignores the sale tab', async () => {
  const base = 'https://shoucang.taobao.com/shop_collect_list_n.htm'
  const markup = (id: number, item: number) => `<li class="fav-shop" data-id="${id}">
    <div class="J_ItemListBox latestUp-select">
      <div class="J_SideTab latestUp" data-item-count="1">本周上新</div>
      <ul class="item-list-latestUp-ul"><li class="item-box"><div class="item">
        <a title="New product" href="//item.taobao.com/item.htm?id=${item}"></a>
      </div></li></ul>
      <ul class="item-list-discount-ul"><li class="item-box"><div class="item">
        <a title="Sale only" href="//item.taobao.com/item.htm?id=99"></a>
      </div></li></ul>
    </div></li>`
  const { page, close } = fixture({ [base]: { html: markup(1, 42) + markup(2, 77) } })
  try {
    await expect(reader('淘宝', 'F5')({ page, fetch, args: { shop: '2' } })).resolves.toEqual([
      { id: '77', title: 'New product', url: 'https://item.taobao.com/item.htm?id=77' },
    ])
    await expect(reader('淘宝', 'F5')({ page, fetch, args: { shop: '3' } })).rejects.toThrow('scanned followed stores')
  } finally { close() }
})

it('reads JD product bookmarks and distinguishes a provider login from an unexpected empty page', async () => {
  const base = 'https://t.jd.com/follow/product'
  const signedIn = fixture({
    [base]: { html: '<div class="item-inner"><a href="https://item.jd.com/123.html?tracking=true"><img alt="Saved product"></a></div>' },
  })
  const signedOut = fixture({ [base]: { html: '', redirect: 'https://passport.jd.com/new/login.aspx' } })
  const broken = fixture({ [base]: { html: '<h1>京东商品收藏</h1>' } })
  try {
    const read = reader('京东', 'F6')
    await expect(read({ page: signedIn.page, fetch, args: {} })).resolves.toEqual([
      { id: '123', title: 'Saved product', url: 'https://item.jd.com/123.html' },
    ])
    await expect(read({ page: signedOut.page, fetch, args: {} })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read({ page: broken.page, fetch, args: {} })).rejects.toThrow('identifiable collection')
  } finally { signedIn.close(); signedOut.close(); broken.close() }
})

it('reads JD specifications only after verifying the selected product', async () => {
  const url = 'https://item.jd.com/123.html'
  const success = fixture({ [url]: { html: '<h1 class="product-title">Product</h1><ul id="spec-list"><li>Visible specifications</li></ul>' } })
  const redirected = fixture({ [url]: { redirect: 'https://item.jd.com/345.html', html: '<h1 class="product-title">Other product</h1><ul id="spec-list"><li>Wrong specifications</li></ul>' } })
  try {
    const read = reader('京东', 'detail')
    await expect(read({ page: success.page, fetch, args: { item: '123' } })).resolves.toEqual([
      { id: '123', title: 'Product', url, content: 'Visible specifications' },
    ])
    await expect(read({ page: redirected.page, fetch, args: { item: '123' } })).rejects.toThrow('Matching product')
  } finally { success.close(); redirected.close() }
})

it('queries the first-party Tmall tab and rejects a redirect to general shopping results', async () => {
  const url = 'https://s.taobao.com/search?fromTmallRedirect=true&tab=mall&q=keyboard'
  const html = '<div data-spm-act-id="123"><div class="doubleCard--example"><div class="title--example">Mechanical keyboard</div></div></div>'
  const native = fixture({ [url]: { html } })
  const general = fixture({ [url]: { html, redirect: 'https://s.taobao.com/search?q=keyboard' } })
  const selected = wave4D18Feeds.find(source => source.sourceName === '天猫')?.search?.command
  if (selected?.driver !== 'local') throw new Error('Expected local Tmall search')
  try {
    await expect(selected.read({ page: native.page, fetch, args: { query: 'keyboard' } })).resolves.toEqual([
      { id: '123', title: 'Mechanical keyboard', url: 'https://detail.tmall.com/item.htm?id=123' },
    ])
    await expect(selected.read({ page: general.page, fetch, args: { query: 'keyboard' } })).rejects.toThrow('different category')
  } finally { native.close(); general.close() }
})

it.each([
  ['淘宝', 'item.taobao.com'],
  ['天猫', 'detail.tmall.com'],
  ['天猫', 'item.taobao.com'],
])('reads a %s product URL and rejects the same ID on a followed shop', async (source, host) => {
  const product = `https://${host}/item.htm?id=42`
  const { page, goto, close } = fixture({ [product]: {
    html: '<h1 class="mainTitle--example">Product 42</h1><div id="imageTextInfo-content">Product specifications</div>',
  } })
  const read = reader(source, 'detail')
  try {
    await expect(read({ page, fetch, args: { url: product + '&spm=tracking' } })).resolves.toEqual([
      { id: '42', url: product, title: 'Product 42', content: 'Product specifications' },
    ])
    await expect(read({ page, fetch, args: { url: 'https://shop42.taobao.com/' } })).rejects.toThrow('Invalid marketplace product URL')
    await expect(read({ page, fetch, args: { url: product + '&id=43' } })).rejects.toThrow('Invalid marketplace product URL')
    await expect(read({ page, fetch, args: { item: '42' } })).rejects.toThrow('Invalid marketplace product URL')
    expect(goto.mock.calls).toEqual([[product]])
  } finally { close() }
})

it('fences the Yiche following page to its current roster owner', async () => {
  const url = 'https://hao.yiche.com/following/'
  const pages = { [url]: { html: '', globals: { isMySubscribe: true, myUid: '42' } } }
  const { page, goto, close } = fixture(pages)
  const probe = wave4D18Feeds.find(source => source.sourceName === '易车')?.commands.F2?.authPage
  if (!probe) throw new Error('Missing Yiche actor probe')
  try {
    await goto(probe.url)
    await expect(probe.verifyActor(page)).resolves.toBe('42')
    pages[url].globals.isMySubscribe = false
    await goto(probe.url)
    await expect(probe.verifyActor(page)).resolves.toBeNull()
    pages[url].globals = { isMySubscribe: true, myUid: 'foreign-user' }
    await goto(probe.url)
    await expect(probe.verifyActor(page)).rejects.toThrow('did not verify the current account')
  } finally { close() }
})

it('reads current public 1688 feature attributes only for the matching offer', async () => {
  const url = 'https://detail.1688.com/offer/42.html'
  const offerDetail = { offerId: 42, subject: 'Brass bell', featureAttributes: [
    { name: '材质', value: '铜' }, { name: '直径（毫米）', value: 14 }, { name: 'Ignore', value: { nested: true } },
  ] }
  const tradeModel = { offerId: 42, offerIDatacenterSellInfo: { 材质: '铜' } }
  const context = { result: { global: { globalData: { model: { offerDetail, tradeModel } } } } }
  const { page, close } = fixture({ [url]: { html: '', globals: { context } } })
  const read = reader('1688', 'detail')
  try {
    await expect(read({ page, fetch, args: { item: '42' } })).resolves.toEqual([
      { id: '42', title: 'Brass bell', url, content: '材质：铜\n直径（毫米）：14' },
    ])
    tradeModel.offerId = 43
    await expect(read({ page, fetch, args: { item: '42' } })).rejects.toThrow('Matching 1688 offer attributes')
  } finally { close() }
})
