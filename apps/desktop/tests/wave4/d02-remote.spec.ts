import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, type FeedCommand } from '../../src/feed-descriptor.ts'
import { d02ItpubAuthor } from '../../src/feed-sources/wave4/d02-itpub.ts'
import { wave4D02Feeds } from '../../src/feed-sources/wave4/d02.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function command(name: string, operation: FeedFlow | 'search' | 'detail'): Extract<FeedCommand, { driver: 'local' }> {
  const source = wave4D02Feeds.find(value => value.sourceName === name)
  const selected = operation === 'search' ? source?.search?.command
    : operation === 'detail' ? source?.detail?.command : source?.commands[operation]
  if (selected?.driver !== 'local') throw new Error('Missing d02 reader')
  return selected
}

function fetchResponses(...payloads: unknown[]) {
  const fetch = vi.fn<typeof globalThis.fetch>()
  for (const payload of payloads) fetch.mockResolvedValueOnce(Response.json(payload))
  return fetch
}

function direct(fetch: typeof globalThis.fetch, resource?: string) {
  return { page: null, args: { resource }, fetch }
}

function browser(sessionFetch: typeof fetch) {
  return { page: null, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
}

function ok(result: unknown) {
  return { code: 200, success: true, result }
}

const windows: JSDOM[] = []
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close()
})

function pageFixture(responses: { url?: string; body: string }[]) {
  const queue = [...responses]
  let dom: JSDOM | undefined
  const goto = vi.fn(async (url: string) => {
    const next = queue.shift()
    if (!next) throw new Error('Unexpected browser navigation')
    dom = new JSDOM(next.body, { url: next.url ?? url, runScripts: 'outside-only' })
    windows.push(dom)
  })
  const page = feedPageFixture({
    goto,
    evaluate: vi.fn((fn: () => unknown) => dom?.window.eval(`(${fn.toString()})()`)),
  })
  return { page, goto }
}

function capturedPage(responses: { url: string; body: unknown; status?: number }[]) {
  let current = ''
  const goto = vi.fn(async (url: string) => { current = url })
  const startNetworkCapture = vi.fn(async () => true)
  const queue = [...responses]
  const page = feedPageFixture({
    goto, startNetworkCapture, evaluate: vi.fn((_expression, expectedPage) => expectedPage ? true : current),
    sleep: vi.fn(async () => {}),
    readNetworkCapture: vi.fn(async () => {
      const next = queue.shift()
      if (!next) throw new Error('Unexpected browser response capture')
      return [{ url: next.url, method: 'GET', captureComplete: true, responseStatus: next.status ?? 200,
        responsePreview: JSON.stringify(next.body), responseBodyTruncated: false, responseContentType: 'application/json' }]
    }),
  })
  return { page, goto, startNetworkCapture }
}

describe('Douban groups', () => {
  it('aggregates native topics from the current owner’s joined groups without including recommendations', async () => {
    const membership = '<div class="nav-user-account"><a class="bn-more" href="/people/23/">Reader</a></div>'
      + '<main id="content"><h1>我加入的小组</h1><div class="article"><dl><dt><a href="/group/41/">Board</a></dt></dl>'
      + '<aside><a href="/group/42/">Unrelated recommendations</a></aside></div></main>'
    const { page, goto } = pageFixture([{ body: membership }, { body: '' }, { body: membership }])
    const topic = { id: '99', type: 'topic', title: 'Topic', url: 'https://www.douban.com/group/topic/99/?ref=source', create_time: '2026-11-06 10:42:19' }
    const sessionFetch = fetchResponses({ start: 0, topics: [topic, { ...topic, id: '100', is_ad: true }, topic] })
    const read = command('豆瓣小组', 'F2').read
    expect(await read({ ...browser(sessionFetch), page })).toEqual([
      { id: 'topic:99', title: 'Topic', url: 'https://www.douban.com/group/topic/99/', publishedAt: '2026-11-06T10:42:19+08:00', summary: 'Board' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      'https://m.douban.com/rexxar/api/v2/group/41/topics?start=0&count=10&sortby=new',
    ])
    expect(goto.mock.calls.map(([url]) => url)).toEqual([
      'https://www.douban.com/group/mine', 'https://m.douban.com/', 'https://www.douban.com/group/mine',
    ])
    const noActor = pageFixture([{ body: membership.replace('<a class="bn-more" href="/people/23/">Reader</a>', '<a href="/logout">退出</a>') }])
    await expect(read({ ...browser(fetchResponses()), page: noActor.page })).rejects.toThrow('account identity is unavailable')
  })

  it('reports the official login redirect before reading group content', async () => {
    const { page } = pageFixture([{ url: 'https://accounts.douban.com/passport/login', body: '' }])
    const sessionFetch = fetchResponses()
    await expect(command('豆瓣小组', 'F2').read({ ...browser(sessionFetch), page })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).not.toHaveBeenCalled()
  })

  it('reads an exact Douban author’s publications in the selected public group and follows the native offset', async () => {
    const group = { type: 'group', id: '41', url: 'https://www.douban.com/group/41/', name: 'Selected group', topics_list_hidden_reason: '' }
    const topic = (id: string, author: string) => ({ type: 'topic', id, author: { id: author },
      url: `https://www.douban.com/group/topic/${id}/`, title: `Post ${id}` })
    const first = { start: 0, count: 20, total: 31, topics: [topic('101', '23'), topic('102', '24')] }
    const second = { start: 20, count: 20, total: 31, topics: [topic('101', '23'), topic('103', '23')] }
    const fetch = fetchResponses(group, first, second)
    const read = command('豆瓣小组', 'F5').read
    await expect(read(direct(fetch, '41:23'))).resolves.toMatchObject([
      { id: 'topic:101', summary: 'Selected group' }, { id: 'topic:103', summary: 'Selected group' },
    ])
    expect(fetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      'https://m.douban.com/rexxar/api/v2/group/41',
      'https://m.douban.com/rexxar/api/v2/group/41/topics?start=0&count=20&sortby=new',
      'https://m.douban.com/rexxar/api/v2/group/41/topics?start=20&count=20&sortby=new',
    ])
    await expect(read(direct(fetchResponses({ ...group, topics_list_hidden_reason: 'Private group' }), '41:23')))
      .rejects.toThrow('topics are unavailable')
    await expect(read(direct(fetchResponses(group, first, { ...second, start: 0 }), '41:23')))
      .rejects.toThrow('Invalid Douban group publication page')
  })

  it('uses separate native group and discussion search results and resolves both kinds of detail', async () => {
    const readSearch = command('豆瓣小组', 'search').read
    const search = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(
      '<span class="search-results-modules-name">小组</span><ul class="search_results_subjects">'
      + '<li><a href="/group/41/"><span class="subject-title">Group &amp; Friends</span></a></li></ul>',
    )).mockResolvedValueOnce(new Response(
      '<h1>讨论搜索：组 &amp; Friends</h1><table class="olt"><tr><td class="td-subject"><a href="/group/topic/99/?ref=local">Topic</a></td>'
      + '<td class="td-time" title="2026-11-06 10:00:00">11-06</td><td><a href="https://www.douban.com/group/41/">Group &amp; Friends</a></td></tr></table>',
    ))
    await expect(readSearch(direct(search, '组 & Friends'))).resolves.toEqual([
      { id: 'group:41', title: 'Group & Friends', url: 'https://www.douban.com/group/41/' },
      { id: 'topic:99', title: 'Topic', url: 'https://www.douban.com/group/topic/99/', summary: 'Group & Friends', publishedAt: '2026-11-06T10:00:00+08:00' },
    ])
    expect(requestUrl(search.mock.calls[0]?.[0])).toBe('https://m.douban.com/search/?query=%E7%BB%84+%26+Friends&type=1019')
    expect(requestUrl(search.mock.calls[1]?.[0])).toBe('https://www.douban.com/group/search?q=%E7%BB%84+%26+Friends&cat=1013')
    search.mockResolvedValueOnce(new Response('<ul class="search-results"><span class="search-exception">没有搜索到，换个关键词吧。</span></ul>'))
      .mockResolvedValueOnce(new Response('<h1>讨论搜索：empty</h1><p class="no-result">没有找到与“empty”相关的内容，可以换个关键词试试</p>'))
    await expect(readSearch(direct(search, 'empty'))).resolves.toEqual([])
    const readDetail = command('豆瓣小组', 'detail').read
    await expect(readDetail(direct(fetchResponses({
      type: 'group', id: '41', url: 'https://www.douban.com/group/41/', name: 'Group', desc: 'Group description',
    }), 'https://www.douban.com/group/41/'))).resolves.toMatchObject([
      { id: 'group:41', content: { text: 'Group description', format: 'text' } },
    ])
    const topic = {
      type: 'topic', id: '99', url: 'https://www.douban.com/group/topic/99/', title: 'Topic', content: '<p>Body</p>', is_richtext: true,
    }
    await expect(readDetail(direct(fetchResponses(topic), topic.url))).resolves.toMatchObject([
      { id: 'topic:99', content: { text: '<p>Body</p>', format: 'html' } },
    ])
    await expect(readDetail(direct(fetchResponses({ ...topic, is_private: true }), topic.url))).rejects.toThrow('item is unavailable')
  })
})

describe('OSChina community', () => {
  it('reads an exact published tweet and rejects a different returned ID', async () => {
    const url = 'https://www.oschina.net/osc-tweet/30402012'
    const tweet = { id: 30402012, objType: 100, state: 1, content: 'Public tweet', userVo: { name: 'Author' } }
    const fetch = fetchResponses(ok(tweet), ok({ ...tweet, id: 30402013 }))
    const read = command('开源中国社区', 'detail').read
    await expect(read(direct(fetch, url))).resolves.toEqual([{
      id: 'tweet:30402012', title: 'Public tweet', url, summary: 'Author', content: { text: 'Public tweet', format: 'text' },
    }])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toBe('https://apiv1.oschina.net/oschinapi/tweet/content/get?id=30402012')
    await expect(read(direct(fetch, url))).rejects.toThrow('OSChina tweet is unavailable')
  })

  it('reads native followed tweets and paginated authors and circles from the same OSChina account', async () => {
    const post = { id: 23, objType: 100, state: 1, content: 'Followed post', createTime: '2026-11-06 11:40:11', userVo: { name: 'Writer' } }
    const publication = {
      id: 54, objType: 4, status: 1, title: 'Followed author news', createTime: '2026-11-06 13:00:00', userVo: { id: 30 },
    }
    const circlePost = {
      objId: 25, objType: 3, title: 'Followed circle blog', createTime: '2026-11-06 12:00:00',
      userId: 100, circleIdent: 'database', linkUrl: 'https://my.oschina.net/u/100/blog/25', userVo: { id: 100 },
    }
    const fixture = (options: { actor?: number; publisher?: number; circleIdent?: string } = {}) => {
      let accountReads = 0
      return vi.fn<typeof fetch>(async (input) => {
        const url = new URL(requestUrl(input))
        const query = url.searchParams
        const page = Number(query.get('pageNum'))
        switch (url.pathname) {
          case '/oschinapi/user/myDetails':
            return Response.json(ok({ id: accountReads++ === 0 ? 7 : options.actor ?? 7 }))
          case '/oschinapi/tweet/content/follow/tweet':
            return Response.json(ok({ current: page, pages: 2, records: [post, { ...post, id: 24, state: 0 }] }))
          case '/oschinapi/user/myFollow':
            expect(query.get('userId')).toBe('7')
            return Response.json(ok({
              current: page, pages: 2, records: page === 1
                ? Array.from({ length: 10 }, (_, index) => ({ id: index + 10 }))
                : [{ id: 30 }],
            }))
          case '/oschinapi/circle/follow':
            return Response.json(ok([{ id: 10, ident: 'database' }]))
          case '/oschinapi/circle/blogList':
            expect(query.get('circleIdent')).toBe('database')
            return Response.json(ok({ current: 1, records: [{ ...circlePost, circleIdent: options.circleIdent ?? 'database' }] }))
          case '/oschinapi/blog/otherUser/web':
            return Response.json(ok({ current: 1, records: [] }))
          case '/oschinapi/new/other/web':
            return Response.json(ok({ current: 1, records: query.get('userId') === '30'
              ? [{ ...publication, userVo: { id: options.publisher ?? 30 } }] : [] }))
          default:
            throw new Error('Unexpected OSChina fixture request')
        }
      })
    }
    const selected = command('开源中国社区', 'F2')
    const sessionFetch = fixture()
    await expect(selected.read(browser(sessionFetch))).resolves.toEqual([
      { id: 'new:54', title: 'Followed author news', url: 'https://www.oschina.net/news/54', publishedAt: '2026-11-06T13:00:00+08:00' },
      { id: 'blog:25', title: 'Followed circle blog', url: 'https://my.oschina.net/u/100/blog/25', publishedAt: '2026-11-06T12:00:00+08:00' },
      { id: 'tweet:23', title: 'Followed post', url: 'https://www.oschina.net/osc-tweet/23',
        content: 'Followed post', publishedAt: '2026-11-06T11:40:11+08:00', summary: 'Writer' },
    ])
    await expect(selected.read(browser(fixture({ publisher: 31 })))).rejects.toThrow('Mismatched OSChina author publication')
    await expect(selected.read(browser(fixture({ circleIdent: 'cloud' })))).rejects.toThrow('Mismatched OSChina circle publication')
    await expect(selected.read(browser(fixture({ actor: 8 })))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(selected.read(browser(fetchResponses({ success: false, code: 40001, result: null }))))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    const verifyActor = selected.authCookies?.verifyActor
    if (!verifyActor) throw new Error('Missing OSChina actor probe')
    await expect(verifyActor(fetchResponses(ok({ id: 7 })), 'https://apiv1.oschina.net')).resolves.toBe('7')
  })

  it('searches the native news and blog scopes and ignores cross-scope or mismatched rows', async () => {
    const row = (obj_type: number, obj_id: number, url: string) => ({ _source: { obj_type, obj_id, url, title: 'Match' } })
    const fetch = fetchResponses(
      { hits: { hits: [row(4, 11, 'https://www.oschina.net/news/11'), row(3, 55, 'https://my.oschina.net/u/7/blog/55')] } },
      { hits: { hits: [row(3, 55, 'https://my.oschina.net/u/7/blog/55'), row(3, 56, 'https://my.oschina.net/u/7/blog/57')] } },
    )
    await expect(command('开源中国社区', 'search').read(direct(fetch, 'Linux'))).resolves.toMatchObject([
      { id: 'new:11' }, { id: 'blog:55' },
    ])
    expect(fetch.mock.calls.map(([url]) => new URL(requestUrl(url)).searchParams.get('query'))).toEqual(['1108', '1107'])
  })

  it('validates the returned OSChina article kind and blog author', async () => {
    const read = command('开源中国社区', 'detail').read
    await expect(read(direct(fetchResponses(ok({
      id: 11, objType: 4, status: 1, title: 'News', detail: '<p>Full news</p>',
    })), 'https://www.oschina.net/news/11'))).resolves.toMatchObject([
      { id: 'new:11', content: { text: '<p>Full news</p>', format: 'html' } },
    ])
    const blog = { id: 55, objType: 3, title: 'Blog', content: '<p>Full blog</p>', contentType: 0, userVo: { id: 7 } }
    await expect(read(direct(fetchResponses(ok(blog)), 'https://my.oschina.net/u/7/blog/55'))).resolves.toMatchObject([
      { id: 'blog:55', content: { text: '<p>Full blog</p>', format: 'html' } },
    ])
    await expect(read(direct(fetchResponses(ok(blog)), 'https://my.oschina.net/u/8/blog/55'))).rejects.toThrow('article is unavailable')
  })
})

describe('ITPUB publisher blog', () => {
  it('reads only posts attributed to the selected ITPUB blog author across its own pages', async () => {
    const owner = '70042915'
    const author = (rows: string, id = owner) => `<div class="author-name"><a href="https://blog.itpub.net/${id}/">Author</a></div>
      <div class="top-title mt30"><span>全部博文</span></div><ul class="list-items" id="list">${rows}</ul>`
    const article = (id: number, uid = owner) => `<li class="list-item"><a href="https://blog.itpub.net/${uid}/viewspace-${id}/">
      <p class="title">Post ${id}</p></a><span class="fr colorbb">2026-10-26 18:06</span></li>`
    const next = `<a class="next" href="/${owner}/list/2/">下一页</a>`
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(author(article(3186728) + article(3186729, '70042916')) + next))
      .mockResolvedValueOnce(new Response(author(article(3186728) + article(3183641))))
      .mockResolvedValueOnce(new Response(author(article(3186729, '70042916'), '70042916')))
    if (d02ItpubAuthor.driver !== 'local') throw new Error('Missing ITPUB authored reader')
    await expect(d02ItpubAuthor.read(direct(fetch, owner))).resolves.toMatchObject([
      { id: 'blog:3186728', publishedAt: '2026-10-26T18:06:00+08:00' }, { id: 'blog:3183641' },
    ])
    expect(requestUrl(fetch.mock.calls[1]?.[0])).toBe(`https://blog.itpub.net/${owner}/list/2/`)
    await expect(d02ItpubAuthor.read(direct(fetch, owner))).rejects.toThrow('author publication list is unavailable')
  })

  it('paginates official blog search in source order and resolves the matching article body', async () => {
    const query = '<Oracle & tools>'
    const slug = '/70042915/viewspace-3174120/'
    const url = `https://blog.itpub.net${slug}`
    const echo = '<input type="text" class="search-input" value="&lt;Oracle &amp; tools&gt;">'
    const hit = (href: string, title: string) => `<li class="list-item"><a href="${href}"><p class="title">${title}</p></a>
      <p class="info">Excerpt</p><span class="fr colorbb">2026-11-05 10:26:04</span></li>`
    const page = (rows: string) => `${echo}<ul class="list-items" id="list">${rows}</ul>`
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(page(hit(url, '<span class="red">Oracle</span> post'))
        + '<a class="next" href="/search/blog/?page=2&amp;keyword=%3COracle+%26+tools%3E">下一页</a>'))
      .mockResolvedValueOnce(new Response(page(hit(url, 'Duplicate') + hit('/70042915/viewspace-3174121/', 'Second'))))
      .mockResolvedValueOnce(new Response(`${echo}<div class="blog-default"><p>未找到相关内容</p></div>`))
      .mockResolvedValueOnce(new Response(`<link rel="canonical" href="${url}"><h1 class="preview-title ">Oracle post</h1>
        <div id="doc-content" style="padding: 0px"><div><p>Complete content</p></div></div><p style="clear:both;"></p>`))
    const search = command('ITPUB', 'search').read
    await expect(search(direct(fetch, query))).resolves.toMatchObject([
      { id: 'blog:3174120', url, title: 'Oracle post', publishedAt: '2026-11-05T10:26:04+08:00' }, { id: 'blog:3174121' },
    ])
    const second = new URL(requestUrl(fetch.mock.calls[1]?.[0]))
    expect([second.pathname, second.searchParams.get('keyword'), second.searchParams.get('page')]).toEqual(['/search/blog/', query, '2'])
    await expect(search(direct(fetch, query))).resolves.toEqual([])
    await expect(command('ITPUB', 'detail').read(direct(fetch, url))).resolves.toMatchObject([
      { id: 'blog:3174120', content: { text: '<div><p>Complete content</p></div>', format: 'html' } },
    ])
    await expect(command('ITPUB', 'detail').read(direct(fetch, 'https://www.itpub.net/thread-2202392-1-1.html')))
      .rejects.toThrow('Invalid ITPUB blog article URL')
  })
})

describe('Zhihu Salt chapter search', () => {
  it('reads only the current actor’s saved Salt columns and verifies the actor after pagination', async () => {
    const selected = command('知乎盐选', 'F6')
    expect(selected.authentication).toBe('required')
    const origin = 'https://www.zhihu.com'
    const path = '/api/vip/pluton/shelves'
    const actor = { url_token: 'salt-reader' }
    const item = (id: string) => ({ business_id: id, title: `作品 ${id}`, property_type: 'paid_column', on_shelves: true })
    const first = item('1910478687360521114')
    const second = item('2040977284736233542')
    const envelope = (data: object[], offset: number, end: boolean) => ({
      data, pagination: { offset, limit: 10, totals: 2, is_end: end, next: `${origin}${path}?limit=10&offset=${offset + 10}&property_type=paid_column` },
    })
    const firstPage = envelope([first], 0, false)
    const secondPage = envelope([first, second], 10, true)
    const sessionFetch = fetchResponses(actor, firstPage, secondPage, actor)
    await expect(selected.read(browser(sessionFetch))).resolves.toEqual([
      { id: `well:${first.business_id}`, title: first.title, url: `${origin}/xen/market/remix/paid_column/${first.business_id}` },
      { id: `well:${second.business_id}`, title: second.title, url: `${origin}/xen/market/remix/paid_column/${second.business_id}` },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      `${origin}/api/v4/me?include=url_token`, `${origin}${path}?property_type=paid_column&limit=10&offset=0`,
      `${origin}${path}?property_type=paid_column&limit=10&offset=10`, `${origin}/api/v4/me?include=url_token`,
    ])
    const fallback = envelope([{ ...first, property_type: 'training', on_shelves: false }], 0, true)
    await expect(selected.read(browser(fetchResponses(actor, fallback)))).rejects.toThrow('Invalid Zhihu Salt saved work')
    const changed = fetchResponses(actor, envelope([first], 0, true), { url_token: 'another-account' })
    await expect(selected.read(browser(changed))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const foreign = { ...firstPage, pagination: { ...firstPage.pagination, next: firstPage.pagination.next.replace(origin, 'https://other.example') } }
    await expect(selected.read(browser(fetchResponses(actor, foreign)))).rejects.toThrow('Invalid Zhihu Salt shelf continuation')
    const empty = envelope([], 0, true)
    empty.pagination.totals = 0
    await expect(selected.read(browser(fetchResponses(actor, empty, actor)))).resolves.toEqual([])
    const signedOut = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response('', { status: 401 }))
    await expect(selected.read(browser(signedOut))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(signedOut).toHaveBeenCalledTimes(1)
  })

  it('uses the signed-in Salt search tab and projects only provider chapter cards', async () => {
    const search = command('知乎盐选', 'search')
    expect(search.authentication).toBe('required')
    expect(search.authCookies?.verifyActor).toBeTypeOf('function')
    const url = 'https://www.zhihu.com/api/v4/search_v3?q=%E6%82%AC%E7%96%91&t=km_general&offset=0'
    const query = { resource: '悬疑' }
    const chapter = {
      commodity_type: 'paid_column_chapter',
      body: { title: '一个<em>悬疑</em>故事', description: '章节介绍' },
      url: 'zhihu://market/manuscript?business_id=1910478687360521114&track_id=1915436124257644875&sku_type=paid_column',
    }
    const readerUrl = 'https://www.zhihu.com/market/paid_column/1910478687360521114/section/1915436124257644875'
    const body = { data: [
      { object: { ...chapter, commodity_type: 'training' } }, { object: chapter }, { object: { ...chapter, url: readerUrl } },
    ], paging: { is_end: true } }
    const { page, goto, startNetworkCapture } = capturedPage([{ url, body }])
    await expect(search.read({ ...direct(fetchResponses()), page, args: query })).resolves.toEqual([
      { id: '1915436124257644875', title: '一个悬疑故事', summary: '章节介绍',
        url: readerUrl },
    ])
    expect(startNetworkCapture).toHaveBeenCalledWith('/api/v4/search_v3')
    expect(goto).toHaveBeenCalledWith('https://www.zhihu.com/appview/search/km_general?q=%E6%82%AC%E7%96%91')
    const invalid = capturedPage([{ url, body: { ...body, data: [{ object: { ...chapter, url: chapter.url.replace('zhihu://market', 'https://other.example/market') } }] } }])
    await expect(search.read({ ...direct(fetchResponses()), page: invalid.page, args: query })).rejects.toThrow('Invalid Zhihu Salt search chapter')
    const denied = capturedPage([{ url, body: { error: { code: 40353 } }, status: 403 }])
    await expect(search.read({ ...direct(fetchResponses()), page: denied.page, args: query })).rejects.toThrow('Platform response failed')
  })
})

describe('Zhihu topic and circle membership', () => {
  it('reads selected topic contents and selects creator updates only within the chosen circle', async () => {
    const me = { url_token: 'reader' }
    const topic = capturedPage([{
      url: 'https://www.zhihu.com/api/v5.1/topics/77/feeds/timeline_activity/v2?offset=0',
      body: { paging: { is_end: true }, data: [{ target: { type: 'question', id: '88', title: 'Topic question' } }] },
    }])
    const f3 = command('知乎话题与圈子', 'F3')
    await expect(f3.read({ ...browser(fetchResponses(me, me)), args: { resource: 'https://www.zhihu.com/topic/77' }, page: topic.page }))
      .resolves.toEqual([{ id: 'question:88', title: 'Topic question', url: 'https://www.zhihu.com/question/88' }])
    expect(topic.goto).toHaveBeenCalledWith('https://www.zhihu.com/topic/77/newest')

    const f5 = command('知乎话题与圈子', 'F5')
    await expect(f5.read({ ...browser(fetchResponses()), args: { resource: 'author' }, page: topic.page }))
      .rejects.toThrow('Invalid Zhihu topic or circle selection')
  })

  it('finds a selected Zhihu author on later topic and circle pages', async () => {
    const me = { url_token: 'reader' }
    const post = (id: string, author: string) => ({ type: 'pin', id, excerpt: 'Selected publication', author: { url_token: author } })
    const circle = '2004585169638691605'
    const f5 = command('知乎话题与圈子', 'F5')
    for (const scope of [
      { resource: `circle:${circle}`, path: `/api/v4/rings/v1/${circle}/feeds/new/pc`, circle: true },
      { resource: 'topic:77', path: '/api/v5.1/topics/77/feeds/timeline_activity/v2', circle: false },
    ]) {
      const providerPage = (offset: number, author: string, next?: number) => ({
        url: `https://www.zhihu.com${scope.path}?limit=10&offset=${offset}`,
        body: {
          paging: next === undefined ? { is_end: true } : { is_end: false, next: `${scope.path}?limit=10&offset=${next}` },
          data: [scope.circle ? post(String(offset + 90), author) : { target: post(String(offset + 90), author) }],
        },
      })
      const args = { resource: `${scope.resource}@author` }
      const first = providerPage(0, 'elsewhere', 10)
      const later = providerPage(10, 'author')
      const selected = capturedPage([first, later])
      await expect(f5.read({ ...browser(fetchResponses(me, me)), args, page: selected.page })).resolves.toEqual([
        { id: 'pin:100', title: 'Selected publication', url: 'https://www.zhihu.com/pin/100', summary: 'Selected publication' },
      ])
      expect(selected.goto).toHaveBeenCalledTimes(1)
      expect(selected.startNetworkCapture).toHaveBeenCalledOnce()
      await expect(f5.read({ ...browser(fetchResponses(me, { url_token: 'other' })), args, page: capturedPage([first, later]).page }))
        .rejects.toBeInstanceOf(FeedAuthRequiredError)
      await expect(f5.read({ ...browser(fetchResponses(me)), args, page: capturedPage([first, providerPage(10, 'author', 10)]).page }))
        .rejects.toThrow('Invalid Zhihu newest feed continuation')
    }
  })

  it('reads the exact Zhihu topic and circle searches from requests issued by the platform', async () => {
    const id = '1918683325851238729'
    const query = 'Linux'
    const page = capturedPage([
      { url: 'https://www.zhihu.com/api/v4/search_v3?t=topic&q=Linux&offset=0', body: {
        paging: { is_end: true }, data: [{ object: { id: '77', name: '<em>Linux</em> topic' } }],
      } },
      { url: 'https://www.zhihu.com/api/v4/search_v3?t=ring&q=Linux&offset=0', body: {
        paging: { is_end: true }, data: [{ object: { ring: { id, name: 'Linux circle' }, pin: { id: '19', name: 'Related post' } } }],
      } },
    ])
    const read = command('知乎话题与圈子', 'search').read
    await expect(read({ ...direct(fetchResponses(), query), page: page.page })).resolves.toMatchObject([
      { id: 'topic:77', title: 'Linux topic', url: 'https://www.zhihu.com/topic/77' },
      { id: `circle:${id}`, title: 'Linux circle', url: `https://www.zhihu.com/ring/host/${id}` },
    ])
    expect(page.goto.mock.calls.map(([url]) => url)).toEqual([
      'https://www.zhihu.com/search?type=topic&q=Linux', 'https://www.zhihu.com/search?type=ring&q=Linux',
    ])
    const blocked = capturedPage([
      { url: 'https://www.zhihu.com/api/v4/search_v3?t=topic&q=Linux&offset=0', status: 401, body: {} },
    ])
    await expect(read({ ...direct(fetchResponses(), query), page: blocked.page })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads the exact public Zhihu circle description and rejects a gated circle', async () => {
    const id = '1918683325851238729'
    const circle = { id, ring_name: 'Circle', ring_desc: 'Circle rules and description', gated_info: { has_gate: false } }
    const url = `https://www.zhihu.com/ring/host/${id}`
    const read = command('知乎话题与圈子', 'detail').read
    const fetch = fetchResponses(circle, { ...circle, gated_info: { has_gate: true } })
    await expect(read(direct(fetch, url))).resolves.toEqual([{
      id: `circle:${id}`, url, title: 'Circle', content: { text: circle.ring_desc, format: 'text' },
    }])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toBe(`https://www.zhihu.com/api/v4/rings/v1/${id}?scene=pc`)
    await expect(read(direct(fetch, url))).rejects.toThrow('description is unavailable')
  })

  it('reads the exact public pin body and rejects members-only pin content', async () => {
    const id = '2066168388699807826'
    const url = `https://www.zhihu.com/pin/${id}`
    const pin = { id, type: 'pin', state: 'normal', view_permission: 'all', is_deleted: false,
      excerpt_title: 'Title', content_html: '<p>Complete original post</p>' }
    const fetch = fetchResponses(pin, { ...pin, view_permission: 'members' })
    const read = command('知乎话题与圈子', 'detail').read
    await expect(read(direct(fetch, url))).resolves.toMatchObject([{
      id: `pin:${id}`, url, title: 'Title', content: { text: pin.content_html, format: 'html' },
    }])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toBe(`https://api.zhihu.com/pins/${id}`)
    await expect(read(direct(fetch, url))).rejects.toThrow('Zhihu public pin is unavailable')
  })

  it('reads posts from later followed topic and joined-circle pages without emitting membership rows', async () => {
    const me = { url_token: 'reader' }
    const topicPath = '/api/v4/members/reader/following-topic-contributions'
    const circlePath = '/api/v4/rings/v1/my'
    const topicMembership = (id: string, next?: string) => ({
      paging: next ? { is_end: false, next } : { is_end: true },
      data: [{ topic: { id, name: `Topic ${id}`, type: 'topic' } }],
    })
    const circleMembership = (id: string, next?: string) => ({
      paging: next ? { is_end: false, next } : { is_end: true },
      data: {
        join_tab_name: '我加入的圈子',
        joined: [{ ring_id: id, ring_name: `Circle ${id}`, is_login_joined: true, last_pin_text: 'Roster preview' }],
        recommend: [{ ring_id: '19', ring_name: 'Recommended' }],
      },
    })
    const topicFeed = (id: string, data: unknown[]) => ({
      url: `https://www.zhihu.com/api/v5.1/topics/${id}/feeds/timeline_activity/v2?offset=0`,
      body: { paging: { is_end: true }, data },
    })
    const circleFeed = (id: string, data: unknown[]) => ({
      url: `https://www.zhihu.com/api/v4/rings/v1/${id}/feeds/new/pc?limit=10&offset=0`,
      body: { paging: { is_end: true }, data },
    })
    const question = { type: 'question', id: '90', title: 'Question', created_time: 1793934701 }
    const posts = [
      topicFeed('71', []), topicFeed('72', []), topicFeed('73', []), topicFeed('74', [{ target: question }]),
      circleFeed('11', []), circleFeed('12', []), circleFeed('13', []),
      circleFeed('14', [question, { type: 'pin', id: '88', excerpt: 'Circle post', created: 1793934702 }]),
    ]
    const topicPages = ['71', '72', '73', '74'].map((id, index) => topicMembership(
      id, index < 3 ? `http://www.zhihu.com${topicPath}?offset=${index + 1}&limit=20` : undefined,
    ))
    const circlePages = ['11', '12', '13', '14'].map((id, index) => circleMembership(
      id, index < 3 ? `${circlePath}?offset=${index + 1}` : undefined,
    ))
    const sessionFetch = fetchResponses(me, ...topicPages, ...circlePages, me)
    const selected = command('知乎话题与圈子', 'F2')
    const read = selected.read
    const { page, goto } = capturedPage(posts)
    await expect(read({ ...browser(sessionFetch), page })).resolves.toEqual([
      { id: 'pin:88', title: 'Circle post', url: 'https://www.zhihu.com/pin/88',
        publishedAt: new Date(1793934702000).toISOString(), summary: 'Circle 14 · Circle post' },
      { id: 'question:90', title: 'Question', url: 'https://www.zhihu.com/question/90',
        publishedAt: new Date(1793934701000).toISOString(), summary: 'Topic 74' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => new URL(requestUrl(url)).pathname)).toEqual([
      '/api/v4/me', ...topicPages.map(() => topicPath), ...circlePages.map(() => circlePath), '/api/v4/me',
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url)).slice(5, 9)).toEqual([
      `https://www.zhihu.com${circlePath}?scene=pc`,
      ...[1, 2, 3].map(offset => `https://www.zhihu.com${circlePath}?offset=${offset}&scene=pc`),
    ])
    expect(goto.mock.calls.map(([url]) => url)).toEqual([
      ...['71', '72', '73', '74'].map(id => `https://www.zhihu.com/topic/${id}/newest`),
      ...['11', '12', '13', '14'].map(id => `https://www.zhihu.com/ring/host/${id}?tab=latest`),
    ])
    const emptyFeeds = [topicFeed('71', []), circleFeed('11', [])]
    const nonemptyRoster = [me, topicMembership('71'), circleMembership('11')]
    await expect(read({ ...browser(fetchResponses(...nonemptyRoster, me)), page: capturedPage(emptyFeeds).page }))
      .resolves.toEqual([])
    const continuing = {
      ...emptyFeeds[0]!,
      body: { paging: { is_end: false }, data: [] },
    }
    await expect(read({ ...browser(fetchResponses(...nonemptyRoster)), page: capturedPage([continuing]).page }))
      .rejects.toThrow('Invalid Zhihu newest feed continuation')
    await expect(read({ ...browser(fetchResponses(...nonemptyRoster, { url_token: 'other' })), page: capturedPage(emptyFeeds).page }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    const replay = topicMembership('71', `${topicPath}?offset=0&limit=20`)
    await expect(read({ ...browser(fetchResponses(me, replay)), page: capturedPage([]).page }))
      .rejects.toThrow('Repeated Zhihu membership continuation')
    const earlyEnd = { ...topicMembership('71'), paging: { is_end: true, totals: 2 } }
    await expect(read({ ...browser(fetchResponses(me, earlyEnd)), page: capturedPage([]).page }))
      .rejects.toThrow('Incomplete Zhihu membership list')
    const verifyActor = selected.authCookies?.verifyActor
    if (!verifyActor) throw new Error('Missing Zhihu actor probe')
    await expect(verifyActor(fetchResponses(me), 'https://www.zhihu.com')).resolves.toBe('reader')
  })

})
