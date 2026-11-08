import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { FeedAuthRequiredError, type LocalFeedReader } from '../../src/feed-descriptor.ts'
import { wave4D03Feeds } from '../../src/feed-sources/wave4/d03.ts'

function reader(flow: 'F1' | 'F2' | 'F5' | 'F6' | 'search' | 'detail', sourceName = '喜马拉雅专栏'): LocalFeedReader {
  const source = wave4D03Feeds.find(item => item.sourceName === sourceName)
  const command = flow === 'search' ? source?.search?.command : flow === 'detail' ? source?.detail?.command : source?.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing local reader')
  return command.read
}

function context(transport: typeof fetch, args: Record<string, string> = {}): Parameters<LocalFeedReader>[0] {
  return { sessionFetch: transport, fetch: transport, page: null, args }
}

describe('Ximalaya account feeds', () => {
  it('returns the platform-linked latest sound per subscribed album in account order', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      ret: 200,
      data: { albumsInfo: [
        { id: 1, title: '专辑', lastUptrackTitle: '新一期', lastUptrackUrl: '/sound/901?from=subscribed', lastUptrackAt: 1793930000000 },
        { id: 2, title: '空专辑', lastUptrackTitle: '', lastUptrackUrl: '' },
      ], page: 1, totalCount: 2 },
    }))
    const ctx = { ...context(sessionFetch), fetch: vi.fn<typeof fetch>() }
    await expect(reader('F2')(ctx)).resolves.toEqual([
      { id: '901', title: '新一期', url: 'https://www.ximalaya.com/sound/901', publishedAt: '2026-11-06T01:53:20.000Z' },
    ])
    expect(ctx.fetch).not.toHaveBeenCalled()
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      'https://www.ximalaya.com/revision/my/getSubscriptionSynthesize?pageNum=1&pageSize=30',
    ])
  })

  it('pages and deduplicates liked sounds, preserving upstream order', async () => {
    const track = { trackId: 100, trackTitle: '收藏一' }
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ret: 200, data: { tracksList: [track], pageNum: 1, hasMore: true } }))
      .mockResolvedValueOnce(Response.json({ ret: 200, data: {
        tracksList: [track, { trackId: 99, trackTitle: '收藏二' }], pageNum: 2, hasMore: false,
      } }))
    await expect(reader('F6')(context(sessionFetch))).resolves.toEqual([
      { id: '100', title: '收藏一', url: 'https://www.ximalaya.com/sound/100' },
      { id: '99', title: '收藏二', url: 'https://www.ximalaya.com/sound/99' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      'https://www.ximalaya.com/revision/my/getLikeTracks?pageNum=1&pageSize=30',
      'https://www.ximalaya.com/revision/my/getLikeTracks?pageNum=2&pageSize=30',
    ])
  })

  it('bounds pagination and distinguishes sign-in expiry, malformed payloads, and empty collections', async () => {
    const looping = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(Response.json({
      ret: 200, data: { tracksList: [{ trackId: 123, trackTitle: '收藏' }], hasMore: true },
    })))
    await expect(reader('F6')(context(looping))).resolves.toHaveLength(1)
    expect(looping).toHaveBeenCalledTimes(4)

    const rejected = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ret: 401, isNeedLogin: true }))
      .mockResolvedValueOnce(Response.json({ ret: 200, data: {} }))
      .mockResolvedValueOnce(Response.json({ ret: 200, data: { tracksList: [], hasMore: false } }))
    await expect(reader('F6')(context(rejected))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader('F6')(context(rejected))).rejects.toThrow('Invalid Ximalaya likes list')
    await expect(reader('F6')(context(rejected))).resolves.toEqual([])
  })

  it('rejects a subscribed update link on a foreign origin', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      ret: 200, data: { albumsInfo: [{ id: 1, lastUptrackTitle: '一期', lastUptrackUrl: 'https://other.example/sound/901' }] },
    }))
    await expect(reader('F2')(context(sessionFetch))).rejects.toThrow('Invalid Ximalaya subscription update')
  })
})

describe('Ximalaya native item operations', () => {
  it('searches sounds with a bounded query and canonical URLs', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      ret: 200, data: { result: { response: { docs: [{ id: 123, title: '下雨' }] } } },
    }))
    await expect(reader('search')(context(fetch, { query: '雨 & 风' }))).resolves.toEqual([
      { id: '123', title: '下雨', url: 'https://www.ximalaya.com/sound/123' },
    ])
    const url = new URL(requestUrl(fetch.mock.calls[0]?.[0]))
    expect(url.pathname).toBe('/revision/search')
    expect(url.searchParams.get('kw')).toBe('雨 & 风')
    expect(url.searchParams.get('core')).toBe('track')
  })

  it('returns publisher descriptions and rejects mismatched resource identities', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({
        ret: 200, data: { trackInfo: { trackId: 123, title: '下雨', shortIntro: '<p>第一段</p><p>第二段</p>' } },
      }))
      .mockResolvedValueOnce(Response.json({
        ret: 200, data: { trackInfo: { trackId: 124, title: '别的声音' } },
      }))
    const ctx = context(fetch, { url: 'https://www.ximalaya.com/sound/123' })
    await expect(reader('detail')(ctx)).resolves.toEqual([
      { id: '123', title: '下雨', url: 'https://www.ximalaya.com/sound/123', summary: '第一段 第二段' },
    ])
    await expect(reader('detail')(ctx)).rejects.toThrow('Invalid or inaccessible Ximalaya item')
  })
})

describe('Douban Read bookshelf and native item operations', () => {
  it('opens the publisher bookshelf sign-in and probes the current actor before retaining private items', async () => {
    const source = wave4D03Feeds.find(item => item.sourceName === '豆瓣阅读')
    expect(source?.loginUrl).toBe('https://read.douban.com/bookshelf/')
    expect(source?.search?.command).toMatchObject({ browser: false })
    expect(source?.detail?.command).toMatchObject({ browser: true, authentication: 'anonymous' })
    expect(source?.commands.F6).toMatchObject({ browser: true, authentication: 'required', origin: source?.loginUrl })
    const verify = source?.commands.F6?.authCookies?.verifyActor
    if (!verify) throw new Error('Missing Douban Read actor verifier')
    const html = (user: object) => new Response(`<script>window.Ark = window.Ark || {}
Ark.user = ${JSON.stringify(user)}
Ark.CDN_PUBLIC_PATH = 'https://static.arkread.com/ark/'</script>`)
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(html({ isAnonymous: true }))
      .mockResolvedValueOnce(html({ id: '12345', isAnonymous: false }))
    await expect(verify(fetch, 'https://read.douban.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(verify(fetch, 'https://read.douban.com')).resolves.toBe('12345')
    expect(fetch).toHaveBeenCalledWith('https://read.douban.com/', { headers: { accept: 'text/html' } })
  })

  it('reads only visible saved books from the current shelf and rejects an account change', async () => {
    const url = 'https://read.douban.com/bookshelf/'
    const card = (id: string, href: string, title: string, state: string) => `
      <div class="works-item" data-works-id="${id}">
        <h4><a class="title-container" itemprop="name" title="${title}" href="${href}">${title}</a></h4>
        ${state}
      </div>`
    const saved = '<a data-action="bookshelf" class="btn-bookshelf is-in-library" aria-label="已在书架"></a>'
    const modern = '<button data-action="bookshelf" disabled>已在书架</button>'
    const dom = new JSDOM([
      card('120', '/ebook/120/?dcs=bookshelf', '收藏电子书', saved),
      card('121', '/column/124/?dcs=bookshelf', '收藏连载', modern),
      card('130', '/ebook/130/?dcs=bookshelf', '未收藏', '<button data-action="bookshelf">加入书架</button>'),
      card('131', '/ebook/131/?dcs=recommendation', '非书架卡片', saved),
    ].join(''), { url, runScripts: 'outside-only' })
    try {
      let reads = 0
      let changed = false
      Reflect.set(dom.window, 'Ark', { user: { id: '12345' } })
      Object.defineProperty(dom.window.Element.prototype, 'getClientRects', { value: () => clientRects(dom) })
      const page = feedPageFixture({
        wait: async ({ selector }: { selector: string }) => {
          if (!dom.window.document.querySelector(selector)) throw new Error('Shelf card missing')
        },
        evaluate: async (fn: (...args: unknown[]) => unknown, arg: unknown) => {
          if (++reads === 3 && changed) Reflect.set(dom.window, 'Ark', { user: { id: '67890' } })
          return dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`)
        },
      })
      const ctx = { ...context(vi.fn<typeof fetch>()), page }
      await expect(reader('F6', '豆瓣阅读')(ctx)).resolves.toEqual([
        { id: '120', title: '收藏电子书', url: 'https://read.douban.com/ebook/120/' },
        { id: '121', title: '收藏连载', url: 'https://read.douban.com/column/124/' },
      ])
      reads = 0
      changed = true
      await expect(reader('F6', '豆瓣阅读')(ctx)).rejects.toThrow('Douban Read bookshelf account changed while reading')
      Reflect.set(dom.window, 'Ark', { user: { isAnonymous: true } })
      await expect(reader('F6', '豆瓣阅读')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })

  it('follows only the publisher’s sequential bookshelf pagination under the same account', async () => {
    const url = 'https://read.douban.com/bookshelf/'
    const card = (id: string) => `<div class="works-item" data-works-id="${id}">
      <a class="title-container" itemprop="name" title="收藏${id}" href="/ebook/${id}/?dcs=bookshelf"></a>
      <button data-action="bookshelf" disabled>已在书架</button></div>`
    const pager = (active: number, next?: string) => `<div class="paginator-full"><ul>
      <li><a class="page active">${active}</a></li>
      <li><a class="page-next${next ? '' : ' disabled'}"${next ? ` href="${next}"` : ''}></a></li>
    </ul></div>`
    const dom = new JSDOM(card('120') + pager(1, '?page=2&amp;dcm=paginator-full'), { url, runScripts: 'outside-only' })
    try {
      Reflect.set(dom.window, 'Ark', { user: { id: '12345' } })
      Object.defineProperty(dom.window.Element.prototype, 'getClientRects', { value: () => clientRects(dom) })
      const goto = vi.fn(async (href: string) => {
        dom.reconfigure({ url: href })
        dom.window.document.body.innerHTML = card('120') + card('121') + pager(2)
      })
      const page = feedPageFixture({
        goto,
        wait: async ({ selector }: { selector: string }) => {
          if (!dom.window.document.querySelector(selector)) throw new Error('Shelf card missing')
        },
        evaluate: async (fn: (...args: unknown[]) => unknown, arg: unknown) =>
          dom.window.eval(`(${fn.toString()})(${JSON.stringify(arg)})`),
      })
      const ctx = { ...context(vi.fn<typeof fetch>()), page }
      await expect(reader('F6', '豆瓣阅读')(ctx)).resolves.toEqual([
        { id: '120', title: '收藏120', url: 'https://read.douban.com/ebook/120/' },
        { id: '121', title: '收藏121', url: 'https://read.douban.com/ebook/121/' },
      ])
      expect(goto).toHaveBeenCalledExactlyOnceWith(`${url}?page=2`)
      dom.reconfigure({ url })
      dom.window.document.body.innerHTML = card('120') + pager(1, '/account/wishlist?page=2&amp;dcm=paginator-full')
      await expect(reader('F6', '豆瓣阅读')(ctx)).rejects.toThrow('Invalid Douban Read bookshelf next page')
      expect(goto).toHaveBeenCalledTimes(1)
    } finally {
      dom.window.close()
    }
  })

  it('searches books by native relevance and preserves the column URL independently of the work ID', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      list: [{ id: '11', url: '/column/123/?source=search', title: '小说', abstract: '小说简介' }],
    }))
    await expect(reader('search', '豆瓣阅读')(context(fetch, { query: '故事' }))).resolves.toEqual([
      { id: '11', title: '小说', url: 'https://read.douban.com/column/123/', summary: '小说简介' },
    ])
    const [url, options] = fetch.mock.calls[0] ?? []
    expect(url).toBe('https://read.douban.com/j/search_v2')
    expect(options?.method).toBe('POST')
    expect(JSON.parse(requestBody(options?.body))).toMatchObject({ q: '故事', page: 1, extensions: { persistedQuery: { version: 1 } } })
  })

  it('returns the canonical publisher synopsis and rejects a different canonical item', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<meta property="og:title" content="故事"/><meta property="og:description" content="简介 &amp; 注释"/><meta property="og:url" content="https://read.douban.com/column/123/"/>'))
      .mockResolvedValueOnce(new Response('<meta property="og:title" content="另一本"/><meta property="og:description" content="简介"/><meta property="og:url" content="https://read.douban.com/column/345/"/>'))
    const ctx = context(fetch, { url: 'https://read.douban.com/column/123/' })
    await expect(reader('detail', '豆瓣阅读')(ctx)).resolves.toEqual([
      { id: '/column/123/', title: '故事', url: 'https://read.douban.com/column/123/', summary: '简介 & 注释' },
    ])
    await expect(reader('detail', '豆瓣阅读')(ctx)).rejects.toThrow('Invalid Douban Read item metadata')
  })
})

describe('Account history and bookshelf', () => {
  afterEach(() => vi.unstubAllGlobals())

  function browser(origin: string, cookie: string, fetch: typeof globalThis.fetch): Parameters<LocalFeedReader>[0] {
    const page = feedPageFixture({
      goto: async () => undefined,
      wait: async () => undefined,
      evaluate: (evaluate: (input?: unknown) => unknown, input?: unknown) => Promise.resolve(evaluate(input)),
    })
    vi.stubGlobal('location', { origin })
    vi.stubGlobal('document', { cookie })
    vi.stubGlobal('fetch', fetch)
    return { page, fetch: vi.fn<typeof globalThis.fetch>(), sessionFetch: null, args: {} }
  }

  it('reads the default tab of Dedao’s public homepage featured courses', async () => {
    const enid = 'ranking:category'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ h: { c: 0 }, c: { list: [
        { nav_type: 4, enid, name: '热门' }, { nav_type: 4, enid: 'other', name: '科技' },
      ] } }))
      .mockResolvedValueOnce(Response.json({ h: { c: 0 }, c: {
        current_enid: enid, product_list: [{ product_type: 66, product_enid: 'lesson-id', title: '精选课' }],
      } }))
    const ctx = browser('https://www.dedao.cn', 'csrfToken=fixture', fetch)
    await expect(reader('F1', '得到')(ctx)).resolves.toEqual([
      { id: '66:lesson-id', title: '精选课', url: 'https://www.dedao.cn/course/detail?id=lesson-id' },
    ])
    expect(fetch.mock.calls.map(([, request]) => parseBody(request?.body))).toEqual([
      { label_count: -1, nav_type: 4 },
      { enid, nav_type: 4, page: 0, page_size: 4, result_type: '66' },
    ])
  })

  it('searches the Dedao public course catalog using the opaque ID in the publisher share link', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      h: { c: 0 }, c: { list: [{ detail: {
        ProductType: 66, Name: '得到课程', ShareSummary: '课程简介',
        share_url: 'https://m.igetget.com/share/course/pay/detail?id=opaque-id',
      } }] },
    }))
    const ctx = browser('https://www.dedao.cn', 'csrfToken=fixture', fetch)
    await expect(reader('search', '得到')({ ...ctx, args: { query: '人工智能' } })).resolves.toEqual([
      { id: '66:opaque-id', title: '得到课程', url: 'https://www.dedao.cn/course/detail?id=opaque-id', summary: '课程简介' },
    ])
    const [url, request] = fetch.mock.calls[0] ?? []
    expect(requestUrl(url)).toBe('https://www.dedao.cn/api/search/v2/pc/searchclass')
    expect(parseBody(request?.body)).toMatchObject({ content: '人工智能', page: 1, size: 20 })
    expect(new Headers(request?.headers).get('Xi-Csrf-Token')).toBe('fixture')
  })

  it('keeps Dedao course highlights in the summary and rejects a mismatched course', async () => {
    const response = (enid: string) => Response.json({ h: { c: 0 }, c: { class_info: {
      enid, product_type: 22, name: '课程', highlight: '课程亮点',
    } } })
    const transport = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response('course-id')).mockResolvedValueOnce(response('different-course'))
    const url = 'https://www.dedao.cn/course/detail?id=course-id'
    const ctx = { ...browser('https://www.dedao.cn', 'csrfToken=fixture', transport), args: { url } }
    await expect(reader('detail', '得到')(ctx)).resolves.toEqual([
      { id: '22:course-id', title: '课程', url, summary: '课程亮点' },
    ])
    await expect(reader('detail', '得到')(ctx)).rejects.toThrow('Invalid Dedao course detail')
  })

  it('reads a visible Dedao lecture preview and reports the provider access gate', async () => {
    class VisibleText {
      constructor(readonly innerText: string) {}
      getClientRects() { return [1] }
    }
    const url = 'https://www.dedao.cn/share/packet?packetId=public-packet'
    const ctx = browser('https://www.dedao.cn', '', vi.fn<typeof globalThis.fetch>())
    vi.stubGlobal('location', { href: url })
    vi.stubGlobal('HTMLElement', VisibleText)
    vi.stubGlobal('document', { querySelector: (selector: string) => {
      if (selector.endsWith('.article-title')) return new VisibleText('公开课程试读')
      if (selector.endsWith('.editor-show')) return new VisibleText('讲义正文')
      if (selector.endsWith('.open-lock')) return new VisibleText('本篇内容剩余80%，继续学习')
      return null
    } })
    await expect(reader('detail', '得到')({ ...ctx, args: { url } })).resolves.toEqual([
      { id: 'packet:public-packet', title: '公开课程试读', url, content: { format: 'text', text: '讲义正文', truncated: true } },
    ])
    vi.stubGlobal('location', { href: 'https://www.dedao.cn/share/packet?packetId=another-packet' })
    await expect(reader('detail', '得到')({ ...ctx, args: { url } })).rejects.toThrow('Dedao opened a different lecture')
  })

  it('keeps only explicitly subscribed Dedao courses and their latest lesson publication', async () => {
    const wrap = (data: object) => Response.json({ h: { c: 0 }, c: data })
    const transport = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(wrap({ list: [{ enid: 'subscribed' }, { enid: 'owned-only' }], is_more: false }))
      .mockResolvedValueOnce(wrap({ class_info: {
        enid: 'subscribed', is_subscribe: 1, name: '已订课程', article_time: 1793894400, article_title: '最近一课',
      } }))
      .mockResolvedValueOnce(wrap({ class_info: { enid: 'owned-only', is_subscribe: 0 } }))
    const ctx = browser('https://www.dedao.cn', 'csrfToken=fixture', transport)
    await expect(reader('F2', '得到')(ctx)).resolves.toEqual([{
      id: '66:subscribed', title: '已订课程', url: 'https://www.dedao.cn/course/detail?id=subscribed',
      publishedAt: new Date(1793894400 * 1000).toISOString(), summary: '最近一课',
    }])
    const [url, request] = transport.mock.calls[0] ?? []
    expect(requestUrl(url)).toBe('https://www.dedao.cn/api/hades/v2/product/list')
    expect(parseBody(request?.body)).toMatchObject({ category: 'bauhinia', page: 1, display_group: false })
    expect(transport.mock.calls.slice(1).map(([, request]) => parseBody(request?.body))).toEqual([
      { detail_id: 'subscribed', is_login: 1 }, { detail_id: 'owned-only', is_login: 1 },
    ])
  })

  it('reads the Dedao learning-history cursor and echoes its CSRF cookie only in the browser header', async () => {
    const envelope = (c: unknown) => Response.json({ h: { c: 0 }, c })
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(envelope({ uid_hazy: 'opaque' }))
      .mockResolvedValueOnce(envelope({
        list: [{ product_type: 66, product_id_hazy: 'prod-1', title: '课程一' }], has_more: true, timestamp: 100,
      }))
      .mockResolvedValueOnce(envelope({
        list: [
          { product_type: 66, product_id_hazy: 'prod-1', title: '课程一' },
          { product_type: 2, product_id_hazy: 'prod-2', title: '电子书' },
        ], has_more: false,
      }))
    vi.stubGlobal('window', { __INITIAL_STATE__: { isLogin: true, uid: 123 } })
    const ctx = browser('https://www.dedao.cn', 'unrelated=do-not-forward; csrfToken=csrf-fixture', fetch)
    await expect(reader('F6', '得到')(ctx)).resolves.toEqual([
      { id: '66:prod-1', title: '课程一', url: 'https://www.dedao.cn/course/detail?id=prod-1' },
      { id: '2:prod-2', title: '电子书', url: 'https://www.dedao.cn/ebook/detail?id=prod-2' },
    ])
    expect(ctx.fetch).not.toHaveBeenCalled()
    expect(fetch.mock.calls.map(([url, init]) => ({
      path: new URL(requestUrl(url)).pathname, csrf: new Headers(init?.headers).get('Xi-Csrf-Token'),
      method: init?.method, cursor: init?.body && maxId(init.body),
    }))).toEqual([
      { path: '/api/pc/user/info', csrf: 'csrf-fixture', method: 'GET', cursor: undefined },
      { path: '/api/pc/blade/v2/recent', csrf: 'csrf-fixture', method: 'POST', cursor: 0 },
      { path: '/api/pc/blade/v2/recent', csrf: 'csrf-fixture', method: 'POST', cursor: 100 },
    ])
    vi.stubGlobal('window', { __INITIAL_STATE__: { isLogin: false } })
    await expect(reader('F6', '得到')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('reads Qidian native bookshelf groups, deduplicates titles, and stops on a sign-in redirect', async () => {
    const book = { bid: 1010868264, bName: '一号作品' }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({
        code: 0, data: { list: [book], groups: [{ groupId: 42 }], page: { totalPage: 2 } },
      }))
      .mockResolvedValueOnce(Response.json({
        code: 0, data: { list: [book, { bid: 1010868265, bName: '二号作品' }], page: { totalPage: 2 } },
      }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { list: [book], page: { totalPage: 1 } } }))
    const ctx = browser('https://m.qidian.com', '_csrfToken=csrf-fixture', fetch)
    await expect(reader('F6', '起点中文网')(ctx)).resolves.toEqual([
      { id: '1010868264', title: '一号作品', url: 'https://book.qidian.com/info/1010868264/' },
      { id: '1010868265', title: '二号作品', url: 'https://book.qidian.com/info/1010868265/' },
    ])
    expect(fetch.mock.calls.map(([url, init]) => {
      const parsed = new URL(requestUrl(url))
      return [parsed.pathname, parsed.searchParams.get('gid'), parsed.searchParams.get('pageNum'), parsed.searchParams.get('_csrfToken'), init?.redirect]
    })).toEqual([
      ['/webcommon/bookshelf/mlist', '-100', '1', 'csrf-fixture', 'error'],
      ['/webcommon/bookshelf/mlist', '-100', '2', 'csrf-fixture', 'error'],
      ['/webcommon/bookshelf/mlist', '42', '1', 'csrf-fixture', 'error'],
    ])
    vi.stubGlobal('location', { origin: 'https://passport.qidian.com' })
    await expect(reader('F6', '起点中文网')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('resolves native Qidian bookshelf titles to the latest chapters within the session', async () => {
    const requestShelf = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      code: 0, data: { list: [{ bid: 1010868264, bName: '书架作品' }], page: { totalPage: 1 } },
    }))
    const pageData = { recentChapters: [{ id: 111, cN: '最新章节' }, { id: 110, cN: '前一章节' }] }
    const ssr = JSON.stringify({ pageContext: { pageProps: { pageData } } })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response(`<script id="vite-plugin-ssr_pageContext" type="application/json">${ssr}</script>`))
    const ctx = { ...browser('https://m.qidian.com', '_csrfToken=csrf-fixture', requestShelf), sessionFetch }
    await expect(reader('F2', '起点中文网')(ctx)).resolves.toEqual([
      { id: '1010868264:111', title: '最新章节', url: 'https://m.qidian.com/chapter/1010868264/111/' },
    ])
    expect(requestUrl(sessionFetch.mock.calls[0]?.[0])).toBe('https://m.qidian.com/book/1010868264/')
    expect(ctx.fetch).not.toHaveBeenCalled()
  })
})

describe('Ifanr native search', () => {
  it('uses the public site configuration only on the expected search origin', async () => {
    const homepage = (endpoint: string) => new Response(`<script type="application/json" id="ifanr-search-config">${JSON.stringify({
      endpoint, key: 'public_test_search_key', collection: 'articles',
    })}</script>`)
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(homepage('https://search.ifanrusercontent.com'))
      .mockResolvedValueOnce(Response.json({
        found: 1, hits: [{ document: { ID: 123456, title: '爱范儿文章', link: 'https://www.ifanr.com/123456' } }],
      }))
      .mockResolvedValueOnce(homepage('https://example.invalid'))
    const ctx = context(fetch, { query: ' ＡＩ  手机 ' })
    await expect(reader('search', '爱范儿')(ctx)).resolves.toEqual([
      { id: '123456', title: '爱范儿文章', url: 'https://www.ifanr.com/123456' },
    ])
    expect(fetch.mock.calls[0]).toEqual(['https://www.ifanr.com'])
    const request = new URL(requestUrl(fetch.mock.calls[1]?.[0]))
    expect(request.origin).toBe('https://search.ifanrusercontent.com')
    expect(request.searchParams.get('q')).toBe('AI 手机')
    expect(fetch.mock.calls[1]?.[1]?.headers).toEqual({ 'X-TYPESENSE-API-KEY': 'public_test_search_key' })
    await expect(reader('search', '爱范儿')(ctx)).rejects.toThrow('Invalid Ifanr public search configuration')
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})

describe('Flomo owner memo operations', () => {
  afterEach(() => vi.unstubAllGlobals())

  function browser(transport: typeof globalThis.fetch, signedIn = true): Parameters<LocalFeedReader>[0] {
    const page = feedPageFixture({
      goto: (target: string) => { vi.stubGlobal('location', new URL(target)); return Promise.resolve() },
      evaluate: (evaluate: (input?: unknown) => unknown, input?: unknown) => Promise.resolve(evaluate(input)),
      wait: () => Promise.resolve(),
    })
    vi.stubGlobal('location', new URL('https://v.flomoapp.com/mine/'))
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'me' && signedIn ? '{"access_token":"fixture-token"}' : null })
    vi.stubGlobal('fetch', transport)
    return { page, fetch: vi.fn<typeof globalThis.fetch>(), args: {} }
  }

  it('reads the latest changed owner memos rather than the per-memo revision list', async () => {
    const transport = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      code: 0,
      data: [
        { slug: 'note1', updated_at_long: 1793930100, content: '<p>旧版本</p>' },
        { slug: 'note2', updated_at_long: 1793930200, content: '<p>第二条</p>' },
        { slug: 'note3', deleted_at_long: 1793930300, content: '<p>已删除</p>' },
        { slug: 'note1', updated_at_long: 1793930500, content: '<p>最新修改</p>' },
      ],
    }))
    const ctx = browser(transport)
    const result = await reader('F5', 'Flomo')(ctx)
    expect(result).toMatchObject([
      { id: 'note1', title: '最新修改', content: { format: 'html', text: '<p>最新修改</p>' } },
      { id: 'note2', title: '第二条', content: { format: 'html', text: '<p>第二条</p>' } },
    ])
    const target = new URL(requestUrl(transport.mock.calls[0]?.[0]))
    expect(target.origin + target.pathname).toBe('https://flomoapp.com/api/v1/memo/latest_updated_desc')
    expect(target.searchParams.get('tz')).toBe('8:0')
  })

  it('returns provider versions with stable revision identities and withholds restricted version text', async () => {
    const transport = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      code: 0,
      data: [
        { revision_id: 10, snapshot_at: '2026-11-05 12:00:00', old_value: '<p>可读版本</p>', can_restore: true },
        { revision_id: 11, snapshot_at: '2026-11-06T04:00:00.000Z', old_value: '<p>不可读版本</p>', can_restore: false },
      ],
    }))
    const url = 'https://v.flomoapp.com/mine/?memo_id=note123'
    const ctx = browser(transport)
    await expect(reader('F6', 'Flomo')({ ...ctx, args: { url } })).resolves.toEqual([
      { id: 'note123:revision:11', title: '2026-11-06T04:00:00.000Z', url, publishedAt: '2026-11-06T04:00:00.000Z' },
      {
        id: 'note123:revision:10', title: '可读版本', url, publishedAt: '2026-11-05T04:00:00.000Z',
        content: { format: 'html', text: '<p>可读版本</p>' },
      },
    ])
    const [target, request] = transport.mock.calls[0] ?? []
    const endpoint = new URL(requestUrl(target))
    expect(endpoint.origin + endpoint.pathname).toBe('https://flomoapp.com/api/v2/memo/note123/versions')
    expect(endpoint.searchParams.get('sign')).toMatch(/^[0-9a-f]{32}$/)
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer fixture-token')
    expect(request?.credentials).toBe('omit')
    expect(ctx.fetch).not.toHaveBeenCalled()
  })

  it('does not read private Flomo data when the browser session has expired', async () => {
    const transport = vi.fn<typeof globalThis.fetch>()
    await expect(reader('detail', 'Flomo')({ ...browser(transport, false), args: { id: 'note123' } }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(transport).not.toHaveBeenCalled()
    const expired = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ code: -10 }))
    await expect(reader('detail', 'Flomo')({ ...browser(expired), args: { id: 'note123' } }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('looks up native search results through the active account before exposing their contents', async () => {
    const transport = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 0, data: { id: 123 } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { slug: 'note123', content: '<p>真实笔记</p>' } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { id: 123 } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { slug: 'different', content: '<p>错误笔记</p>' } }))
    const ctx = browser(transport)
    vi.stubGlobal('document', { querySelectorAll: () => [{ getAttribute: () => 'note123' }, { getAttribute: () => 'note123' }] })
    const command = reader('search', 'Flomo')
    const query = { ...ctx, args: { query: '笔记' } }
    await expect(command(query)).resolves.toEqual([{
      id: 'note123', title: '真实笔记', url: 'https://v.flomoapp.com/mine/?memo_id=note123', content: { format: 'html', text: '<p>真实笔记</p>' },
    }])
    expect(transport.mock.calls.map(([target]) => new URL(requestUrl(target)).pathname)).toEqual(['/api/v1/user/me', '/api/v1/memo/note123'])
    await expect(command(query)).rejects.toThrow('Invalid or inaccessible Flomo memo')
  })
})

describe('Feishu public wiki guest', () => {
  afterEach(() => vi.unstubAllGlobals())
  const source = '飞书知识库公开页'
  const token = 'Docx12345678'
  const node = 'Wiki12345678'
  const url = `https://tenant.feishu.cn/wiki/${node}`

  function browser(transport: typeof globalThis.fetch, canRead = true, canCopy = true): Parameters<LocalFeedReader>[0] {
    const page = feedPageFixture({
      goto: (target: string) => { vi.stubGlobal('location', new URL(target)); return Promise.resolve() },
      evaluate: (evaluate: (input?: unknown) => unknown, input?: unknown) => Promise.resolve(evaluate(input)),
      wait: () => Promise.resolve(),
    })
    vi.stubGlobal('window', {
      anonymousAccess: { isAnonymousAccess: true },
      current_space_wiki: { wiki_token: node, obj_token: token, obj_type: 22 },
      SERVER_DATA: {
        meta: { token, title: '知识库页面', isPermitted: canRead, isDeleted: false },
        anonymousLoginCheckInfo: { exemptScrollLoginPopup: true, exemptCopyLoginPopup: canCopy },
      },
    })
    vi.stubGlobal('fetch', transport)
    return { page, fetch: vi.fn<typeof globalThis.fetch>(), args: { url } }
  }

  function pageBody(doc = token, hasMore = false): string {
    const raw = JSON.stringify({ token: doc, edit_timestamp: 1731592673 })
    const model = {
      code: 0,
      data: {
        id: doc, has_more: hasMore,
        block_map: {
          [doc]: { id: doc, data: { type: 'page', children: ['first', 'hidden', 'second'] } },
          first: { id: 'first', data: { children: [], text: { initialAttributedTexts: { text: { 0: '第一段' } } } } },
          second: { id: 'second', data: { children: [], text: { initialAttributedTexts: { text: { 0: '第二段' } } } } },
          hidden: { id: 'hidden', data: { children: [], hidden: true, text: { initialAttributedTexts: { text: { 0: '隐藏段' } } } } },
        },
      },
    }
    return `<script>window.__SSR_DOC_INFO__ = JSON.parse(decodeURIComponent('${encodeURIComponent(raw)}'));</script>
      <script>window.DATA = Object.assign({}, window.DATA, { clientVars: Object(${JSON.stringify(model)}) }); window.docxSSREditable = Boolean(false);</script>`
  }

  it('uses the public wiki document identity and edit timestamp for the selected subscription', async () => {
    const transport = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(pageBody()))
    const ctx = browser(transport)
    await expect(reader('F2', source)(ctx)).resolves.toEqual([
      { id: node, title: '知识库页面', url, publishedAt: '2024-11-14T13:57:53.000Z' },
    ])
  })

  it('reports the provider modification time and reads the visible document blocks in order', async () => {
    const transport = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(pageBody()))
      .mockResolvedValueOnce(new Response(pageBody(token, true)))
    const ctx = browser(transport)
    const entry = { id: node, title: '知识库页面', url, publishedAt: '2024-11-14T13:57:53.000Z' }
    await expect(reader('F5', source)(ctx)).resolves.toEqual([entry])
    await expect(reader('detail', source)(ctx)).resolves.toEqual([{
      ...entry, content: { format: 'text', text: '第一段\n\n第二段', truncated: true },
    }])
    expect(transport.mock.calls.map(([target]) => requestUrl(target))).toEqual([url, url])
  })

  it('rejects private pages, guest copy restrictions, and another document identity', async () => {
    const unauthorized = vi.fn<typeof globalThis.fetch>()
    await expect(reader('F5', source)(browser(unauthorized, false))).rejects.toThrow('Feishu did not grant public access')
    expect(unauthorized).not.toHaveBeenCalled()
    const restricted = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(pageBody()))
    await expect(reader('detail', source)(browser(restricted, true, false))).rejects.toThrow('Feishu requires sign-in')
    const mismatched = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(pageBody('Wrong12345')))
    await expect(reader('F5', source)(browser(mismatched))).rejects.toThrow('Invalid Feishu document modification time')
  })
})

describe('public collaborative document text', () => {
  afterEach(() => vi.unstubAllGlobals())

  function browser(transport: typeof globalThis.fetch): Parameters<LocalFeedReader>[0] {
    const page = feedPageFixture({
      goto: (target: string) => { vi.stubGlobal('location', new URL(target)); return Promise.resolve() },
      evaluate: (evaluate: (input?: unknown) => unknown, input?: unknown) => Promise.resolve(evaluate(input)),
      wait: () => Promise.resolve(),
    })
    class Editor {
      innerText = '正文第一段\n正文第二段'
    }
    vi.stubGlobal('HTMLElement', Editor)
    vi.stubGlobal('document', { querySelector: () => new Editor() })
    return { page, fetch: transport, args: {} }
  }

  it('reads Shimo guest text only when the matching file is readable and copyable', async () => {
    const file = {
      guid: 'document01', url: '/docs/document01', name: '石墨文档',
      passwordProtected: false, isDelete: 0, isFolder: false, permissions: { readable: true, copyable: true },
    }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(file))
      .mockResolvedValueOnce(Response.json({ ...file, permissions: { readable: true, copyable: false } }))
    const url = 'https://shimo.im/docs/document01'
    const ctx = { ...browser(fetch), args: { url } }
    await expect(reader('detail', '石墨文档公开页')(ctx)).resolves.toEqual([
      { id: 'document01', title: '石墨文档', url, content: { format: 'text', text: '正文第一段\n正文第二段' } },
    ])
    await expect(reader('detail', '石墨文档公开页')(ctx)).rejects.toThrow('Shimo did not grant public text access')
  })

  it('reads the Tencent smart document editor and requires the canonical share identity', async () => {
    const ctx = browser(vi.fn<typeof globalThis.fetch>())
    const url = 'https://docs.qq.com/aio/document01'
    const state = {
      authInfo: { attribute: { canRead: true, canCopy: true, canCopyOut: true } },
      docInfo: { padInfo: { padId: 'pad-id', padType: 'smartcanvas', padTitle: '腾讯智能文档' }, docStatus: 0, shareLink: '//docs.qq.com/aio/document01' },
    }
    vi.stubGlobal('window', { basicClientVars: state })
    await expect(reader('detail', '腾讯文档公开页')({ ...ctx, args: { url } })).resolves.toEqual([
      { id: 'pad-id', title: '腾讯智能文档', url, content: { format: 'text', text: '正文第一段\n正文第二段' } },
    ])
    vi.stubGlobal('window', { basicClientVars: { ...state, docInfo: { ...state.docInfo, shareLink: 'https://docs.qq.com/aio/other-document' } } })
    await expect(reader('detail', '腾讯文档公开页')({ ...ctx, args: { url } })).rejects.toThrow('Tencent did not grant public text access')
  })

  it('reads a bounded Tencent canvas copy and refuses the editor copy restriction', async () => {
    const url = 'https://docs.qq.com/doc/document01'
    const ctx = { ...browser(vi.fn<typeof globalThis.fetch>()), args: { url } }
    const selection = { len: 32_000 }
    const shrink = vi.fn(() => selection)
    const range = { len: 50_000, clone: () => ({ backwardExpand: shrink }) }
    const getCopyContent = vi.fn(() => ({ plain: '可复制的正文', html: '<p>另一表示</p>' }))
    const isCopyable = vi.fn(() => true)
    const editor = {
      getRenderFinishAllPromise: () => Promise.resolve(),
      isCopyable,
      state: { dataEngine: { getDataStream: () => ({ getStoryStream: () => ({ getMainStoryInfo: () => ({ range }) }) }) } },
      getCopyContent,
    }
    vi.stubGlobal('window', {
      basicClientVars: {
        authInfo: { attribute: { canRead: true, canCopy: true, canCopyOut: true } },
        docInfo: { padInfo: { padId: 'pad-id', padType: 'doc', padTitle: '腾讯文档' }, docStatus: 0, shareLink: url },
      },
      pad: { editor },
    })
    await expect(reader('detail', '腾讯文档公开页')(ctx)).resolves.toEqual([
      { id: 'pad-id', title: '腾讯文档', url, content: { format: 'text', text: '可复制的正文', truncated: true } },
    ])
    expect(shrink).toHaveBeenCalledWith(-18_000)
    expect(getCopyContent).toHaveBeenCalledWith(selection)
    isCopyable.mockReturnValueOnce(false)
    await expect(reader('detail', '腾讯文档公开页')(ctx)).rejects.toThrow('Tencent did not grant public text access')
    expect(getCopyContent).toHaveBeenCalledTimes(1)
  })
})

describe('Jianshu anonymous note search', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('uses the current browser CSRF request and retains snippets separately from the article body', async () => {
    const note = { id: 123, slug: '123456789abc', title: '<em>写作</em>练习', content: '<p>摘要</p>' }
    const transport = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ q: '写作', type: 'note', page: 1, entries: [note] }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
    const page = feedPageFixture({ evaluate: (fn: (input: unknown) => unknown, input: unknown) => Promise.resolve(fn(input)) })
    vi.stubGlobal('location', new URL('https://www.jianshu.com/'))
    vi.stubGlobal('document', {
      querySelector: () => ({ getAttribute: () => 'csrf-fixture' }),
      createElement: () => ({
        html: '',
        set innerHTML(value: string) { this.html = value },
        get content() { return { textContent: this.html.replace(/<[^>]+>/g, '') } },
      }),
    })
    vi.stubGlobal('fetch', transport)
    const ctx = { page, fetch: vi.fn<typeof globalThis.fetch>(), args: { query: '写作' } }
    const read = reader('search', '简书')
    await expect(read(ctx)).resolves.toEqual([
      { id: '123', title: '写作练习', summary: '摘要', url: 'https://www.jianshu.com/p/123456789abc' },
    ])
    const [target, request] = transport.mock.calls[0] ?? []
    const url = new URL(requestUrl(target))
    expect(url.pathname).toBe('/search/do')
    expect(url.searchParams.get('q')).toBe('写作')
    expect(request?.method).toBe('POST')
    expect(new Headers(request?.headers).get('X-CSRF-Token')).toBe('csrf-fixture')
    await expect(read(ctx)).rejects.toThrow('Jianshu search returned HTTP 429')
  })
})

describe('Douban Read public chapter text', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('returns visible chapter text as a preview and requires the canonical chapter', async () => {
    const url = 'https://read.douban.com/reader/column/71355494/chapter/648288101/'
    const page = feedPageFixture({
      goto: (target: string) => { vi.stubGlobal('location', new URL(target)); return Promise.resolve() },
      wait: () => Promise.resolve(),
      evaluate: (fn: (args: unknown) => unknown, args: unknown) => Promise.resolve(fn(args)),
    })
    class PageBlock {
      constructor(readonly innerText: string) {}
    }
    const mockDocument = (canonical: string) => ({
      querySelector(selector: string) {
        if (selector === '#ark-reader') return { getClientRects: () => [1] }
        return { getAttribute: () => selector.includes('og:url') ? canonical : '第一章' }
      },
      querySelectorAll: () => [new PageBlock('正文页一'), new PageBlock('正文页二')],
    })
    vi.stubGlobal('HTMLElement', PageBlock)
    vi.stubGlobal('document', mockDocument(url))
    const ctx = { page, args: { url }, fetch: vi.fn<typeof globalThis.fetch>() }
    await expect(reader('detail', '豆瓣阅读')(ctx)).resolves.toEqual([{
      id: '71355494:648288101', title: '第一章', url, content: { format: 'text', text: '正文页一\n\n正文页二', truncated: true },
    }])
    vi.stubGlobal('document', mockDocument(url.replace('648288101', '648288100')))
    await expect(reader('detail', '豆瓣阅读')(ctx)).rejects.toThrow('Douban Read did not open the selected public chapter reader')
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a text request body')
  return body
}

function parseBody(body: RequestInit['body']): unknown {
  return JSON.parse(requestBody(body))
}

function maxId(body: RequestInit['body']): unknown {
  const parsed = parseBody(body)
  if (!parsed || typeof parsed !== 'object' || !('max_id' in parsed)) throw new Error('Expected a pagination cursor')
  return parsed.max_id
}

function clientRects(dom: JSDOM): unknown[] {
  const constructor: unknown = dom.window.DOMRect
  if (typeof constructor !== 'function') throw new Error('Expected a DOM rectangle constructor')
  const rectangle: unknown = Reflect.construct(constructor, [0, 0, 100, 20])
  return [rectangle]
}
