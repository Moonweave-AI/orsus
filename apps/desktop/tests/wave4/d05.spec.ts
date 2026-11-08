import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { financeFeeds } from '../../src/feed-sources/finance.ts'
import { wave4D05Feeds } from '../../src/feed-sources/wave4/d05.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fixture request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const account = 'https://i.eastmoney.com'
const uid = '1630366537040474'
const noNetwork: typeof fetch = () => { throw new Error('Unexpected network call') }

function documentPage(url: string, markup: string, globals: Readonly<Record<string, unknown>> = {}): IPage {
  const dom = new JSDOM(markup, { url })
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('DOMParser', dom.window.DOMParser)
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value)
  function evaluate<T>(code: string): Promise<T>
  function evaluate<Args extends unknown[], T>(callback: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(callback: string | ((...args: Args) => T | Promise<T>),
    ...args: Args): Promise<Awaited<T>> {
    if (typeof callback !== 'function') throw new Error('Expected page callback')
    return await callback(...args)
  }
  return { evaluate } as IPage
}

function reader(sourceName: string, flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6') {
  const command = wave4D05Feeds.find(source => source.sourceName === sourceName && source.commands[flow])?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error('Missing desktop feed reader')
  return command.read
}

function json(result: unknown): Response {
  return Response.json({ re: true, result })
}

afterEach(() => vi.unstubAllGlobals())

describe('Chinese finance desktop feeds', () => {
  it('keeps followed author identities and their public Guba posts, then rechecks the account', async () => {
    const page = documentPage(account, '')
    const author = '9327385877399574'
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ user_id: uid }))
      .mockResolvedValueOnce(json({ count: 1, list: [{ user_id: author, user_nickname: '阿心玩恒科', user_following_time: '2026-09-02 00:24:57' }] }))
      .mockResolvedValueOnce(json({ user_id: uid }))
    const post = { post_id: 1793249866, post_title: '关注作者的公开帖子', post_type: 0, post_state: 0, post_status: 0, post_checkState: 0,
      post_user: { user_id: author }, post_guba: { stockbar_code: '002384' }, post_publish_time: '2026-11-06 15:23:14' }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(json([post,
      { ...post, post_id: 1793234261, post_user: { user_id: '9041097592101198' } },
      { ...post, post_id: 1793216226, post_state: 1 },
    ]))
    await expect(reader('东方财富股吧', 'F2')({ page, args: {}, fetch, sessionFetch })).resolves.toEqual([
      { id: author, title: '阿心玩恒科', url: `${account}/${author}` },
      { id: '1793249866', title: '关注作者的公开帖子', url: 'https://guba.eastmoney.com/news,002384,1793249866.html', publishedAt: '2026-11-06T07:23:14.000Z' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      `${account}/api/guba/userinfo`, `${account}/api/guba/myfollowperson?pageindex=1`, `${account}/api/guba/userinfo`,
    ])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toBe(`${account}/api/guba/userdynamiclistv2?uid=${author}&pagenum=1&pagesize=10&type=0`)
  })

  it('reads saved Caifuhao articles from the current account and excludes saved stock forum posts', async () => {
    const page = documentPage(account, '')
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ user_id: uid }))
      .mockResolvedValueOnce(json([
        { post_type: 20, post_title: '我的文章收藏', post_state: 0, extend: { ArtCode: '20261105095703030716270' } },
        { post_type: 55, post_title: '股吧帖子', post_id: '1143440801', post_guba: { stockbar_code: '600000' } },
      ]))
      .mockResolvedValueOnce(json({ user_id: uid }))
    await expect(reader('东方财富', 'F6')({ page, args: {}, fetch: noNetwork, sessionFetch })).resolves.toEqual([
      { id: '20261105095703030716270', title: '我的文章收藏', url: 'https://caifuhao.eastmoney.com/news/20261105095703030716270' },
    ])
    expect(requestUrl(sessionFetch.mock.calls[1]?.[0])).toBe(`${account}/api/guba/collectList?pagenum=1&pagesize=10&uid=${uid}`)
  })

  it('rejects an anonymous or switched account even when the anonymous list would be empty', async () => {
    const page = documentPage(account, '')
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ user_id: null, nickname: '' }))
    const read = reader('东方财富', 'F6')
    await expect(read({ page, args: {}, fetch: noNetwork, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledTimes(1)
    sessionFetch.mockResolvedValueOnce(json({ user_id: uid })).mockResolvedValueOnce(json([])).mockResolvedValueOnce(json({ user_id: '42' }))
    await expect(read({ page, args: {}, fetch: noNetwork, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads only stock rows within the account watchlist and ignores linked headlines', async () => {
    const page = documentPage('https://quote.eastmoney.com/zixuan/', `
      <div id="logind"><span id="loginnick">会话用户</span></div>
      <ul id="zxggrouplist"><li class="on"><a>自选股</a></li></ul>
      <div id="allstock"><table id="table_m"><tr data-quotecode="1.600000"><td>浦发银行</td></tr>
      <tr data-quotecode="0.000001"><td>平安银行</td></tr></table></div>
      <div id="bottomzixungb"><a href="https://finance.eastmoney.com/a/123456.html">资讯</a></div>`)
    await expect(reader('东方财富', 'F2')({ page, args: {}, fetch: noNetwork, sessionFetch: null })).resolves.toEqual([
      { id: '1.600000', title: '自选股 · 1.600000', url: 'https://quote.eastmoney.com/unify/r/1.600000' },
      { id: '0.000001', title: '自选股 · 0.000001', url: 'https://quote.eastmoney.com/unify/r/0.000001' },
    ])
  })

  it('reads quotes from the current Tencent group and discards an account switch during explicit group selection', async () => {
    let group = '1'
    let switched = false
    const loginData = { loginType: 'qq', qq_openid: 'fixture-account', qq_fskey: 'fixture-session', QQuin: 9 }
    const listeners = new Set<() => void>()
    const fields: Record<string, Record<string, string | number>> = {
      '1': { ftsymbol: 'sh600000', name: '浦发银行', latestPrice: 10, updownLimit: 1, updownExtent: 0.1 },
      '2': { ftsymbol: 'hk00700', name: '腾讯控股', latestPrice: 500, updownLimit: 5, updownExtent: 0.01 },
    }
    const model = {
      get(key: string) {
        if (key === 'groupid') return group
        if (key === 'StockList') return fields[group] ? { item: { get: (field: string) => fields[group]?.[field] } } : {}
      },
      on(_name: string, listener: () => void) { listeners.add(listener) },
      off(_name: string, listener: () => void) { listeners.delete(listener) },
    }
    const page = documentPage('https://gu.qq.com/i/', `
      <ul class="zxg-group">
        <li class="active g_li" data-gid="1"><div class="g_name">我的自选</div></li>
        <li class="tab g_li" data-gid="2"><div class="g_name">港股</div></li>
        <li class="tab g_li" data-gid="3"><div class="g_name">空组合</div></li>
      </ul>
      <div class="zxg-stocklist" style="min-height: 0px"></div>
      <a href="https://gu.qq.com/sz000001">公开推荐</a>`, {
      loginData, app: { page: { views: { stock: { models: { group: model } } } } },
    })
    page.wait = async () => undefined
    for (const tab of document.querySelectorAll('.zxg-group .tab')) {
      tab.addEventListener('click', () => { queueMicrotask(() => {
        group = tab.getAttribute('data-gid') ?? ''
        document.querySelector('.zxg-group .active')?.classList.remove('active')
        tab.classList.add('active')
        if (switched) loginData.QQuin = 10
        for (const listener of listeners) listener()
      }) })
    }
    const context = { page, actor: '9', args: {}, fetch: noNetwork, sessionFetch: null }
    const read = reader('腾讯自选股', 'F2')
    await expect(read(context)).resolves.toEqual([
      { id: 'stock:1:sh600000', title: '我的自选 · 浦发银行', url: 'https://gu.qq.com/sh600000',
        summary: '最新价：10 · 涨跌额：1 · 涨跌幅：10.00%',
        content: '分组：我的自选\n证券：浦发银行 (sh600000)\n最新价：10\n涨跌额：1\n涨跌幅：10.00%' },
    ])
    expect(listeners.size).toBe(0)
    group = '1'
    switched = true
    await expect(read({ ...context, args: { group: '2' } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(listeners.size).toBe(0)
  })

  it('requires Tencent Web Watchlist sign-in before reading any groups', async () => {
    const page = documentPage('https://gu.qq.com/i/index.html', '<div id="ptlogin-node"></div>', { loginData: {} })
    await expect(reader('腾讯自选股', 'F2')({ page, args: {}, fetch: noNetwork, sessionFetch: null }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads rendered public Tencent news body and refuses paid, stale or substituted articles', async () => {
    const command = wave4D05Feeds.find(source => source.sourceName === '腾讯自选股')?.detail?.command
    if (!command || command.driver !== 'local') throw new Error('Missing Tencent native detail')
    const id = 'nesSN20261106074942a6efd7d5'
    const url = `https://gu.qq.com/resources/shy/news/detail-v2/index.html#/index?id=${id}&s=b`
    const page = {
      ...documentPage(url, `<div id="news-body"><div id="news_title">市场午评</div>
        <div class="ai-container">AI 摘要</div><div id="news-text"><p class="speech-readable">第一段<span>正文</span></p>
        <div class="news-image-openaccount">开户广告</div><p class="speech-readable">第二段</p></div><div>相关资讯</div></div>`),
      goto: vi.fn<IPage['goto']>().mockResolvedValue(undefined),
      wait: vi.fn<IPage['wait']>().mockResolvedValue(undefined),
    }
    const native = { id: id.slice(3), publish_status: 1, charge_type: 0 }
    Object.defineProperty(document.querySelector('#news-body'), '__vue__', { value: { showError: false, isRestricted: false, rssItem: native } })
    const read = (article: string) => command.read({ page, args: { article }, fetch: noNetwork, sessionFetch: null })
    await expect(read(url)).resolves.toEqual([{ id, title: '市场午评', url, content: '第一段正文\n\n第二段' }])
    expect(page.goto).toHaveBeenCalledWith(url)
    await expect(read(url.replace('gu.qq.com', 'gu.qq.com.example'))).rejects.toThrow('Invalid Tencent news link')
    native.charge_type = 1
    await expect(read(url)).rejects.toThrow('Tencent public news body unavailable')
    native.charge_type = 0
    native.publish_status = 0
    await expect(read(url)).rejects.toThrow('Tencent public news body unavailable')
    native.publish_status = 1
    native.id = 'SN20261106074942a6efd7d0'
    await expect(read(url)).rejects.toThrow('Tencent public news body unavailable')
  })

  it('reads two followed-question pages, deduplicates overlapping activities and rejects a session expiry', async () => {
    const page = documentPage('https://www.jisilu.cn/home/mine/', '', { G_USER_ID: 12345 })
    const first = '<div class="aw-item" data-id="5662"><div class="aw-mod-head"><p class="aw-text-color-999">回复 2026-11-05 20:34</p></div><h4><a href="/question/526349?show_all_answer-TRUE__answer_id-5439319">基金问题</a></h4><div class="markitup-box">跟帖摘要</div></div>'
    const next = '<div class="aw-item" data-id="5663"><h4><a href="https://www.jisilu.cn/question/524164">可转债讨论</a></h4></div>'
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(first))
      .mockResolvedValueOnce(new Response(first + next)).mockResolvedValueOnce(new Response(''))
    const read = reader('集思录', 'F2')
    await expect(read({ page, args: {}, fetch: noNetwork, sessionFetch })).resolves.toEqual([
      { id: 'activity:5662', title: '基金问题', url: 'https://www.jisilu.cn/question/526349#answer_5439319', publishedAt: '2026-11-05T12:34:00.000Z', summary: '跟帖摘要' },
      { id: 'activity:5663', title: '可转债讨论', url: 'https://www.jisilu.cn/question/524164' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([0, 1, 2].map(index =>
      `https://www.jisilu.cn/home/ajax/index_actions/page-${index}__filter-focus`))
    sessionFetch.mockResolvedValueOnce(new Response(first)).mockResolvedValueOnce(new Response('<script>var G_USER_ID = 0;</script>'))
    await expect(read({ page, args: {}, fetch: noNetwork, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('projects only recognized article rows from Jiuyan followed people', async () => {
    const page = documentPage('https://www.jiuyangongshe.com/focus', '<div class="jc-home-main"><div class="jc-main"></div></div>', {
      $nuxt: { $store: { state: { admin: { user_id: 'local-fixture' } } } },
    })
    Object.defineProperty(document.querySelector('.jc-main'), '__vue__', { value: {
      activeName: 'follow', systemList: { value: 0 }, loading: false, totalCount: 1,
      articles: [{ article_id: '2zbgzsmqryu', title: '11月6日盘前纪要', create_time: '2026-11-06 06:49:22', user: { user_id: 'local-author' } }],
    } })
    await expect(reader('韭研公社', 'F2')({ page, args: {}, fetch: noNetwork, sessionFetch: null })).resolves.toEqual([
      { id: '2zbgzsmqryu', title: '11月6日盘前纪要', publishedAt: '2026-11-06 06:49:22', url: 'https://www.jiuyangongshe.com/a/2zbgzsmqryu' },
    ])
  })

  it('reads the authenticated Jisilu favorites and checks the account on additional native pages', async () => {
    const url = 'https://www.jisilu.cn/favorite/'
    const favorite = (link: string, title: string, next = '') =>
      `<div class="mod-favorite"><h2>我的收藏 <span class="badge">1</span></h2>
      <div class="aw-feed-list"><div class="aw-item"><h4><a href="${link}">${title}</a></h4></div></div>
      ${next ? `<ul class="pagination"><li class="active"></li><li><a href="${next}">2</a></li></ul>` : ''}</div>`
    const page = documentPage(url, favorite('/question/526349', '问题收藏', '/favorite/tag-__page-2'), { G_USER_ID: 12345 })
    const next = favorite('/question/522307?show_all_answer-TRUE__answer_id-5439319', '回答收藏')
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('<script>var G_USER_ID = 12345;</script>' + next))
      .mockResolvedValueOnce(new Response('<script>var G_USER_ID = 99;</script>' + next))
    const read = reader('集思录', 'F6')
    const context = { page, args: {}, fetch: noNetwork, sessionFetch }
    await expect(read(context)).resolves.toEqual([
      { id: 'question:526349', title: '问题收藏', url: 'https://www.jisilu.cn/question/526349' },
      { id: 'answer:5439319', title: '回答收藏', url: 'https://www.jisilu.cn/question/522307#answer_5439319' },
    ])
    expect(requestUrl(sessionFetch.mock.calls[0]?.[0])).toBe(url + 'tag-__page-2')
    await expect(read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const signedOut = documentPage('https://www.jisilu.cn/account/login/url-L2Zhdm9yaXRlLw==', '', { G_USER_ID: 0 })
    await expect(read({ ...context, page: signedOut })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('uses the authenticated Jisilu question search and refuses anonymous redirects', async () => {
    const url = 'https://www.jisilu.cn/home/mine/'
    const command = wave4D05Feeds.find(source => source.sourceName === '集思录')?.search?.command
    if (command?.driver !== 'local') throw new Error('Missing Jisilu search')
    const page = documentPage(url, '', { G_USER_ID: 12345 })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([
      { type: 1, url: 'question/526349', name: '可转债讨论' },
      { type: 3, url: 'people/example', name: '作者' },
    ])).mockResolvedValueOnce(new Response('<script>var G_USER_ID = 0;</script>'))
    const context = { page, args: { query: ' 可转债 ' }, fetch: noNetwork, sessionFetch }
    await expect(command.read(context)).resolves.toEqual([
      { id: '526349', title: '可转债讨论', url: 'https://www.jisilu.cn/question/526349' },
    ])
    const query = new URL(requestUrl(sessionFetch.mock.calls[0]?.[0]))
    expect(query.pathname).toBe('/search/ajax/search/')
    expect(query.searchParams.get('q')).toBe('可转债')
    expect(query.searchParams.get('type')).toBe('question')
    await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

it('separates Lixinger account follows, native attention rank and selected author articles', async () => {
  const origin = 'https://www.lixinger.com'
  const page = documentPage(origin, '')
  const account = () => Response.json({ _id: '659000000000000000000001' })
  const securities = [{ _id: 600519, stockCode: '600519', exchange: 'sh', name: '贵州茅台' }]
  const author = '659000000000000000000002'
  const id = '659000000000000000000003'
  const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(Response.json(securities))
    .mockResolvedValueOnce(account()).mockResolvedValueOnce(account()).mockResolvedValueOnce(Response.json({ stocks: securities,
      count: 1 }))
    .mockResolvedValueOnce(account()).mockResolvedValueOnce(account()).mockResolvedValueOnce(Response.json({ postList: [
      { _id: id, title: '专栏更新', user: { _id: author }, type: 'article', visibility: 'public', publishDate: '2026-11-05T23:00:00Z' },
      { _id: '659000000000000000000004', title: '其他作者', user: { _id: id }, type: 'article', visibility: 'public' },
    ] })).mockResolvedValueOnce(account())
  const context = { page, args: {}, fetch: noNetwork, sessionFetch }
  const expected = [{ id: '600519', title: '贵州茅台 · 600519', url: origin + '/equity/company/detail/sh/600519/600519' }]
  await expect(reader('理杏仁', 'F2')(context)).resolves.toEqual(expected)
  await expect(reader('理杏仁', 'F4')(context)).resolves.toEqual(expected)
  await expect(reader('理杏仁', 'F5')({ ...context, args: { user: author } })).resolves.toEqual([
    { id, title: '专栏更新', url: `${origin}/profile/center/post-detail/${id}`, publishedAt: '2026-11-05T23:00:00.000Z' },
  ])
  expect(sessionFetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => requestUrl(url))).toEqual([
    origin + '/api/stock/stocks/followed', origin + '/api/company/price-metrics/followed-dashboard', origin + '/api/user-post/posts/discussions',
  ])
  sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(Response.json(securities))
    .mockResolvedValueOnce(Response.json({ _id: author }))
  await expect(reader('理杏仁', 'F2')(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads a Lixinger public article under the same account and refuses group-only content', async () => {
  const origin = 'https://www.lixinger.com'
  const page = documentPage(origin, '')
  const command = wave4D05Feeds.find(source => source.sourceName === '理杏仁')?.detail?.command
  if (!command || command.driver !== 'local') throw new Error('Missing Lixinger detail command')
  const id = '659000000000000000000003'
  const account = () => Response.json({ _id: '659000000000000000000001' })
  const article = (visibility: string) => Response.json({
    _id: id, title: '理杏仁文章', type: 'article', status: 'published', visibility, content: '<p>专栏正文</p>', brief: '摘要',
  })
  const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(article('public')).mockResolvedValueOnce(account())
  const url = `${origin}/profile/center/post-detail/${id}`
  const context = { page, args: { article: url }, fetch: noNetwork, sessionFetch }
  await expect(command.read(context)).resolves.toEqual([{ id, title: '理杏仁文章', content: '<p>专栏正文</p>', url }])
  expect(sessionFetch.mock.calls.map(([target]) => requestUrl(target))).toEqual([
    `${origin}/api/user/users/current`, `${origin}/api/user-post/posts/${id}`, `${origin}/api/user/users/current`,
  ])
  sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(article('group')).mockResolvedValueOnce(account())
  await expect(command.read(context)).rejects.toThrow('Lixinger public article body unavailable')
  sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(article('public'))
    .mockResolvedValueOnce(Response.json({ _id: '659000000000000000000002' }))
  await expect(command.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads followed Futunn authors and their matched public posts before rechecking the signed-in account', async () => {
  const origin = 'https://q.futunn.com'
  const profile = origin + '/profile/999996?lang=zh-cn'
  const state = (account: string) => ({
    isLogin: true, contentAccountUid: account, loginUserInfo: { userInfo: { userId: account } },
  })
  const account = '17500189298'
  const page = documentPage(profile, '', { __INITIAL_STATE__: state(account) })
  const native = (next: string) => new Response(`<script>window.__INITIAL_STATE__=${JSON.stringify(state(next))};</script>`)
  const response = (userDetail: object[], hasMore = false) => Response.json({ code: 0, userDetail, hasMore })
  const article = (feed_id: string, user_id: number, timestamp: string, feed_title: string) => ({
    author_info: { user_id }, feed_title, feed_comm: { feed_id, timestamp, feed_status: 3, view_permission: { permission_type: 0 } },
  })
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(response([{ uid: 999996, nickname: '牛牛安全管家' }], true))
    .mockResolvedValueOnce(response([{ uid: 999996, nickname: '牛牛安全管家' }, { uid: '948888', nickname: '牛牛名人追踪' }]))
    .mockResolvedValueOnce(Response.json({ result: 0, feed: [
      article('117545765830660', 999996, '1793606046', '反诈提醒'),
      article('117545765830661', 948888, '1793606047', '非指定作者'),
    ] }))
    .mockResolvedValueOnce(Response.json({ result: 0, feed: [
      article('115626388488196', 948888, '1793606048', '社区更新'),
    ] }))
    .mockResolvedValueOnce(native(account))
  const read = reader('富途牛牛社区', 'F2')
  const context = { page, args: {}, fetch: noNetwork, sessionFetch }
  await expect(read(context)).resolves.toEqual([
    { id: '115626388488196', title: '社区更新', url: origin + '/feed/115626388488196', publishedAt: '2026-11-02T07:54:08.000Z' },
    { id: '117545765830660', title: '反诈提醒', url: origin + '/feed/117545765830660', publishedAt: '2026-11-02T07:54:06.000Z' },
    { id: 'author:999996', title: '牛牛安全管家', url: origin + '/profile/999996' },
    { id: 'author:948888', title: '牛牛名人追踪', url: origin + '/profile/948888' },
  ])
  expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
    `${origin}/friends/get-follow-user?target_uid=${account}&type=0&count=20`,
    `${origin}/friends/get-follow-user?target_uid=${account}&type=0&count=10&offset=1`,
    origin + '/nnq/personal-list?target_uid=999996&type=301&num=10&load_list_type=2',
    origin + '/nnq/personal-list?target_uid=948888&type=301&num=10&load_list_type=2',
    profile,
  ])
  sessionFetch.mockResolvedValueOnce(response([])).mockResolvedValueOnce(native('17500189299'))
  await expect(read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  sessionFetch.mockResolvedValueOnce(Response.json({ code: 10888 }))
  await expect(read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const command = wave4D05Feeds.find(source => source.sourceName === '富途牛牛社区')?.commands.F2
  expect(command?.authCookies).toEqual({ url: profile, names: ['uid', 'web_sig'] })
})

it('uses Futunn’s native topic and author state and excludes unrelated or restricted posts', async () => {
  const origin = 'https://q.futunn.com'
  const timestamp = '1786527328'
  const feed = (id: string, author: string, topic: string, permission: number) => ({
    feed_comm: { feed_id: id, feed_status: 3, timestamp, view_permission: { permission_type: permission } },
    author_info: { user_id: author }, discussion_items: [{ base: { discussion_id: topic } }], feed_title: '牛牛圈文章',
  })
  const rows = [feed('117081854968212', '999987', '2123', 0), feed('117081854968213', '888888', '42', 0), feed('117081854968214', '999987', '2123', 1)]
  const expected = [{ id: '117081854968212', title: '牛牛圈文章', url: `${origin}/feed/117081854968212`, publishedAt: new Date(Number(timestamp) * 1000).toISOString() }]
  const pageFor = (path: string, state: unknown) => ({
    ...documentPage(origin + path, '', { __INITIAL_STATE__: state }),
    goto: vi.fn<IPage['goto']>().mockResolvedValue(undefined),
  })
  const context = { fetch: noNetwork, sessionFetch: null }
  const discussion = pageFor('/discussion/2123?lang=zh-cn', { discussionId: '2123', newInfo: { result: 0, feed: rows } })
  await expect(reader('富途牛牛社区', 'F3')({ ...context, page: discussion, args: { resource: `${origin}/discussion/2123?lang=zh-cn` } })).resolves.toEqual(expected)
  expect(discussion.goto).toHaveBeenCalledWith(`${origin}/discussion/2123?lang=zh-cn`)
  const author = pageFor('/profile/999987?lang=zh-cn', { targetUid: '999987', feedData: { result: 0, feed: rows } })
  await expect(reader('富途牛牛社区', 'F5')({ ...context, page: author, args: { resource: '999987' } })).resolves.toEqual(expected)
  await expect(reader('富途牛牛社区', 'F5')({ ...context, page: author, args: { resource: 'https://other.example/profile/999987' } }))
    .rejects.toThrow('Invalid Futunn community selection')
})

it('keeps Futunn’s market-hot topic order and verifies recommendation sign-in separately', async () => {
  const origin = 'https://q.futunn.com'
  const wait = vi.fn<IPage['wait']>().mockResolvedValue(undefined)
  const context = { args: {}, fetch: noNetwork, sessionFetch: null }
  const hot = documentPage(`${origin}/nnq/topic-square?lang=zh-cn`, `<div id="app">
    <a class="tabs-scroll__link active"><span class="tabname">市场热点</span></a>
    <div class="list-item-main-title">市场话题<a href="${origin}/discussion/2263351312?chain_id=tracking"></a></div>
    <div class="list-item-main-title">其他平台<a href="https://outside.example/discussion/2263351312"></a></div></div>`)
  await expect(reader('富途牛牛社区', 'F4')({ ...context, page: { ...hot, wait } })).resolves.toEqual([
    { id: '2263351312', title: '市场话题', url: `${origin}/discussion/2263351312` },
  ])
  const account = { isLogin: 'true', uid: '125' }
  const recommend = documentPage(`${origin}/nnq/recommend`, `<div class="nnq-list-item" fid="117081854968212">
    <div class="feed-title"><a href="${origin}/feed/117081854968212">推荐帖子</a></div></div>`, { __COMMON: account })
  const read = reader('富途牛牛社区', 'F1')
  await expect(read({ ...context, page: { ...recommend, wait } })).resolves.toEqual([
    { id: '117081854968212', title: '推荐帖子', url: `${origin}/feed/117081854968212` },
  ])
  account.isLogin = 'false'
  await expect(read({ ...context, page: { ...recommend, wait } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  const passport = documentPage('https://passport.futunn.com/', '')
  await expect(read({ ...context, page: { ...passport, wait } })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads only public Panzhongbao titles from the native ranking and latest sections', async () => {
  const url = 'https://www.cls.cn/vip?column=20015'
  const markup = `
    <div class="column-detail-box"><div class="column-detail"><img src="https://cdnjs.cls.cn/www/20200601/image/column-detail-image-20015.png"></div></div>
    <div><a href="/detail/1">栏目广告</a></div>
    <div><div><div><div class="column-article-list-title-active">最新文章</div></div></div></div>
    <div><div><div>2026-11-05星期四</div>
      <div class="vip-article-list-box"><div class="vip-article-list">
        <div><a href="/detail/2526997"><span>18:40</span>【盘中宝】栏目更新</a></div>
        <a href="/detail/2526997">文章摘要</a><span>所属专栏：盘中宝</span>
      </div></div>
      <div class="vip-article-list-box"><div class="vip-article-list">
        <div><a href="/detail/2526998"><span>18:50</span>其他专栏</a></div><span>所属专栏：风口研报</span>
      </div></div>
    </div></div>
    <div><div>热门解锁榜</div><div>默认</div></div>
    <div class="vip-unlock-list-box">
      <a href="/detail/2526056">【盘中宝·记者一线】第一名</a>
      <a href="/detail/2525887">【盘中宝·记者一线】第二名</a>
    </div>`
  const page = documentPage(url, markup)
  const context = { page, args: {}, fetch: noNetwork, sessionFetch: null }
  await expect(reader('财联社盘中宝', 'F4')(context)).resolves.toEqual([
    { id: '2526056', title: '【盘中宝·记者一线】第一名', url: 'https://www.cls.cn/detail/2526056', summary: '热门解锁榜 · 默认排序（解锁金额）' },
    { id: '2525887', title: '【盘中宝·记者一线】第二名', url: 'https://www.cls.cn/detail/2525887', summary: '热门解锁榜 · 默认排序（解锁金额）' },
  ])
  await expect(reader('财联社盘中宝', 'F5')(context)).resolves.toEqual([
    { id: '2526997', title: '【盘中宝】栏目更新', url: 'https://www.cls.cn/detail/2526997', publishedAt: '2026-11-05T10:40:00.000Z' },
  ])
  const anotherColumn = documentPage('https://www.cls.cn/vip?column=20021', markup)
  await expect(reader('财联社盘中宝', 'F5')({ ...context, page: anotherColumn })).rejects.toThrow('Panzhongbao list unavailable')
})

it('uses the Tiger following payload and classifies the anonymous fallback to Hot as signed out', async () => {
  const login = '<div class="site-navbar-side"><a class="btn-login" href="/auth/login">登录</a></div>'
  const url = 'https://www.laohu8.com/community/following'
  const read = reader('老虎社区', 'F2')
  const rows = [{ cardType: 'TWEET', cardData: [{
    tweetId: '626023746662536', title: '关注作者的动态', gmtCreate: 1793923035000,
  }] }]
  const data = (defaultTab: string) => `<textarea id="__APP_DATA__">${JSON.stringify({ defaultTab, followedTweetData: { list: rows } })}</textarea>`
  await expect(read({ page: documentPage(url, data('following')), args: {}, fetch: noNetwork, sessionFetch: null })).resolves.toEqual([
    { id: '626023746662536', title: '关注作者的动态', url: 'https://www.laohu8.com/post/626023746662536', publishedAt: '2026-11-05T23:57:15.000Z' },
  ])
  await expect(read({ page: documentPage(url, login + data('hot')), args: {}, fetch: noNetwork, sessionFetch: null })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(read({ page: documentPage(url, data('hot')), args: {}, fetch: noNetwork, sessionFetch: null })).rejects.toThrow('Tiger following unavailable')
})

it('reads the current Gelonghui follows and updates only from those authors and themes', async () => {
  const origin = 'https://www.gelonghui.com'
  const ok = (result: unknown) => ({ statusCode: 200, result })
  const http = vi.fn()
    .mockResolvedValueOnce([null, ok({ id: 127 })])
    .mockResolvedValueOnce([null, ok([{ id: 293186, nick: 'ETF进化论', account: { privateField: 'ignored' } }])])
    .mockResolvedValueOnce([null, ok([{ id: 16, name: '云计算' }])])
    .mockResolvedValueOnce([null, ok({ id: 127 })])
  const page = documentPage(origin, '<aside class="theme-hot-sidebar">热题材</aside>', { $nuxt: { $http: http } })
  const article = { id: 7311233, type: 2, user: { id: 293186 }, route: `${origin}/p/7311233`, title: '专栏文章',
    createTimestamp: 1793870290, status: 1, reviewStatus: 'approved', statistic: { isPay: false } }
  const post = { id: 7439280, type: 1, themeInfo: { id: 16 }, route: 'https://m.gelonghui.com/community/post/7439280',
    title: '', content: '<p>云计算讨论</p>', createTimestamp: 1793942629, status: 1, reviewStatus: 'approved' }
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(ok([article, { ...article, id: 7311234, user: { id: 42 }, route: `${origin}/p/7311234` }])))
    .mockResolvedValueOnce(Response.json(ok({ list: [post, { ...post, id: 7439281, themeInfo: { id: 42 } }] })))
  const context = { page, args: {}, fetch: fetcher, sessionFetch: null }
  const read = reader('格隆汇', 'F2')
  await expect(read(context)).resolves.toEqual([
    { id: 'author:293186', title: 'ETF进化论', url: `${origin}/user/293186` },
    { id: '16', title: '云计算', url: `${origin}/theme/16` },
    { id: 'discussion:7439280', title: '云计算讨论', url: `${origin}/community/post/7439280`, publishedAt: new Date(1793942629 * 1000).toISOString() },
    { id: '7311233', title: '专栏文章', url: `${origin}/p/7311233`, publishedAt: new Date(1793870290 * 1000).toISOString() },
  ])
  expect(http.mock.calls[1]?.[0]).toMatchObject({ url: '/api/friendships/followings/v2', params: { userId: '127', page: 1, count: 12 } })
  expect(fetcher.mock.calls.map(([url]) => requestUrl(url))).toEqual([
    `${origin}/api/community/dynamic/my-dynamics/v2?article=true&userId=293186&count=6`, `${origin}/api/theme/16/discussion/list?page=1&pageSize=10`,
  ])
  http.mockResolvedValueOnce([null, ok({ id: 127 })]).mockResolvedValueOnce([null, ok([])]).mockResolvedValueOnce([null, ok([])])
    .mockResolvedValueOnce([null, ok({ id: 127 })])
  await expect(read(context)).resolves.toEqual([])
  http.mockResolvedValueOnce([null, ok({ id: 127 })]).mockResolvedValueOnce([null, ok([])]).mockResolvedValueOnce([null, ok([])])
    .mockResolvedValueOnce([null, ok({ id: 129 })])
  await expect(read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  http.mockResolvedValueOnce([null, { statusCode: 403, result: null }])
  await expect(read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads only the selected Xueqiu author and classifies the observed 400016 response', async () => {
  const page = documentPage('https://www.xueqiu.com/', '')
  const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ statuses: [
    { id: 415718511, user_id: 2705899565, title: '', description: '<a>$中际旭创(SZ300308)$</a> 正文', created_at: 1793881428000, retweet_status_id: 44 },
    { id: 8, user_id: 1, description: '别人的帖子' },
  ] }))
  const context = { page, args: { user: '2705899565' }, fetch: noNetwork, sessionFetch }
  const read = reader('雪球', 'F5')
  await expect(read(context)).resolves.toEqual([{
    id: '415718511', title: '$中际旭创(SZ300308)$ 正文', url: 'https://xueqiu.com/2705899565/415718511',
    publishedAt: new Date(1793881428000).toISOString(), summary: '转发 44',
  }])
  expect(requestUrl(sessionFetch.mock.calls[0]?.[0])).toBe('https://www.xueqiu.com/v4/statuses/user_timeline.json?user_id=2705899565&type=0&count=20&page=1')
  sessionFetch.mockResolvedValueOnce(Response.json({ error_code: '400016' }, { status: 400 }))
  await expect(read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('declares publisher-specific identity evidence for the Host scheduler', () => {
  const command = (sourceName: string, flow: 'F2' | 'F5') =>
    wave4D05Feeds.find(source => source.sourceName === sourceName && source.commands[flow])?.commands[flow]
  expect(command('集思录', 'F2')).toMatchObject({
    authentication: 'required', authCookies: { url: 'https://www.jisilu.cn/home/mine/', names: ['kbzw__user_login'] },
  })
  expect(command('韭研公社', 'F2')).toMatchObject({
    authentication: 'required', authCookies: { url: 'https://www.jiuyangongshe.com/focus', names: ['SESSION', 'admin'] },
  })
  expect(financeFeeds.find(source => source.sourceName === '雪球')?.commands.F2).toMatchObject({
    authentication: 'required', authCookies: { url: 'https://xueqiu.com/v4/statuses/home_timeline.json', names: ['xq_a_token', 'u'] },
  })
  expect(command('雪球', 'F5')).toMatchObject({
    authentication: 'required', authCookies: { url: 'https://www.xueqiu.com/v4/statuses/user_timeline.json', names: ['xq_a_token', 'u'] },
  })
  expect(command('老虎社区', 'F2')).toMatchObject({
    authentication: 'required', authStorage: { origin: 'https://www.laohu8.com', names: ['lscache-TIGER.SSO.TOKEN'] },
  })
  expect(command('格隆汇', 'F2')).toMatchObject({
    authentication: 'required', authStorage: { origin: 'https://www.gelonghui.com', names: ['accessToken'] },
  })
})
