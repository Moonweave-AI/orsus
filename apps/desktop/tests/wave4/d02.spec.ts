import { describe, expect, it, vi } from 'vitest'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../src/feed-descriptor.ts'
import { d02LinuxAuth, d02TiebaAuth, wave4D02Feeds } from '../../src/feed-sources/wave4/d02.ts'
import { d02DoubanMovieAuth } from '../../src/feed-sources/wave4/d02-douban.ts'

function source(name: string) {
  const descriptor = wave4D02Feeds.find(value => value.sourceName === name)
  if (!descriptor) throw new Error(`Missing source ${name}`)
  return descriptor
}

function reader(command: FeedCommand | undefined): LocalFeedReader {
  if (command?.driver !== 'local') throw new Error('Missing local reader')
  return command.read
}

function flow(name: string, key: FeedFlow): LocalFeedReader {
  return reader(source(name).commands[key])
}

const user = () => Response.json({ current_user: { username: 'reader' } })
const jsonFetch = (...responses: Response[]) => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  for (const response of responses) fetch.mockResolvedValueOnce(response)
  return fetch
}
const context = (sessionFetch: typeof fetch | null, fetcher = vi.fn<typeof fetch>(), resource?: string) => ({
  page: null, args: { resource }, sessionFetch, fetch: fetcher,
})
const topic = (id: number) => ({ id, title: `Topic ${id}` })
const watchFilter = {
  filter: 'filter',
  filter_option_info: ['in:watching', 'in:tracking', 'in:watching-first-post'].map(name => ({ name })),
}

describe('China forum accounts', () => {
  it('verifies the active Baidu and Discourse identities before native browser reads', async () => {
    const baidu = jsonFetch(Response.json({ data: { user_portrait: 'tb.1.example.profile' } }), Response.json(null))
    await expect(d02TiebaAuth.verifyActor(baidu)).resolves.toBe('tb.1.example.profile')
    await expect(d02TiebaAuth.verifyActor(baidu)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(requestUrl(baidu.mock.calls[0]?.[0])).toBe('https://tieba.baidu.com/f/user/json_userinfo')
    const linux = jsonFetch(Response.json({ current_user: { id: 89, username: 'reader' } }), new Response('', { status: 401 }))
    await expect(d02LinuxAuth.verifyActor(linux)).resolves.toBe('89')
    await expect(d02LinuxAuth.verifyActor(linux)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(requestUrl(linux.mock.calls[0]?.[0])).toBe('https://linux.do/session/current.json')
  })

  it('uses the current Douban movie account menu for watch-history retention', async () => {
    const profiles = jsonFetch(
      new Response('<div class="top-nav-info"><a class="bn-more" href="https://www.douban.com/people/film-reader/">帐号</a></div>'),
      new Response('<div class="top-nav-info"><a href="https://accounts.douban.com/passport/login?source=movie" class="nav-login">登录/注册</a></div>'),
      new Response('<div class="top-nav-info"><a href="https://other.test/people/film-reader/">帐户</a></div>'),
    )
    await expect(d02DoubanMovieAuth.verifyActor(profiles)).resolves.toBe('film-reader')
    await expect(d02DoubanMovieAuth.verifyActor(profiles)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(d02DoubanMovieAuth.verifyActor(profiles)).rejects.toThrow('account identity')
  })

  it('uses Tieba account membership to aggregate only fresh topics in followed boards', async () => {
    const thread = (fid: number, tid: number, date: string) => ({
      layout: 'feed', feed: { business_info_map: { forum_id: String(fid), thread_id: String(tid), title: `Topic ${tid}`, create_time: date } },
    })
    const page = (...cards: unknown[]) => Response.json({ error_code: 0, page_data: { feed_list: cards } })
    const sessionFetch = jsonFetch(
      Response.json({ is_login: 1, error_code: 0, like_forum: [
        { forum_id: 1, forum_name: '跟随' }, { forum_id: 2, forum_name: '社区' }, { forum_id: 1, forum_name: '重复' },
      ], hot_search: [{ forum_id: 3, forum_name: '热门' }] }),
      page(thread(1, 41, '1793934750'), thread(3, 43, '1793934752'), { layout: 'frs_top_thread_card' }),
      page(thread(2, 42, '1793934751'), thread(1, 41, '1793934750')),
    )
    const result = await flow('百度贴吧', 'F2')(context(sessionFetch))
    expect(result).toMatchObject([{ id: '42', summary: '社区吧' }, { id: '41', summary: '跟随吧' }])
    expect(sessionFetch).toHaveBeenCalledTimes(3)
    expect(sessionFetch.mock.calls[0]?.[1]?.body).toBe('sort_type=3&call_from=3')
    const firstBoard = new URLSearchParams(requestBody(sessionFetch.mock.calls[1]?.[1]?.body))
    expect(firstBoard.get('sort_type')).toBe('1')
    expect(decodeURIComponent(firstBoard.get('kw') ?? '')).toBe('跟随')
  })

  it('distinguishes a signed-out Tieba response from an empty followed-board list', async () => {
    const read = flow('百度贴吧', 'F2')
    const response = (is_login: number) => jsonFetch(Response.json({ is_login, error_code: 0, like_forum: [] }))
    await expect(read(context(response(0)))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read(context(response(1)))).resolves.toEqual([])
  })

  it('retains the native Discourse notification-level filter across pages and deduplicates topics', async () => {
    const next = '/filter?no_definitions=true&page=1&q=in%3Awatching%2Ctracking%2Cwatching-first-post'
    const sessionFetch = jsonFetch(
      user(),
      Response.json({ topic_list: { ...watchFilter, topics: [topic(9), topic(8)], more_topics_url: next } }),
      Response.json({ topic_list: { topics: [topic(8), topic(7)] } }),
    )
    const run = context(sessionFetch)
    expect(await flow('Linux.do', 'F2')(run)).toEqual([
      { id: '9', title: 'Topic 9', url: 'https://linux.do/t/9' },
      { id: '8', title: 'Topic 8', url: 'https://linux.do/t/8' },
      { id: '7', title: 'Topic 7', url: 'https://linux.do/t/7' },
    ])
    const requests = sessionFetch.mock.calls.map(([input]) => requestUrl(input))
    expect(requests).toEqual([
      'https://linux.do/session/current.json',
      'https://linux.do/filter.json?q=in%3Awatching%2Ctracking%2Cwatching-first-post',
      'https://linux.do/filter.json?q=in%3Awatching%2Ctracking%2Cwatching-first-post&page=1',
    ])
    expect(run.fetch).not.toHaveBeenCalled()
  })

  it('rejects a cursor that replaces the account filter or origin', async () => {
    const read = flow('Linux.do', 'F2')
    for (const more_topics_url of ['/filter?page=1&q=in%3Aall', 'https://example.com/filter?page=1']) {
      const sessionFetch = jsonFetch(user(), Response.json({ topic_list: { ...watchFilter, topics: [topic(9)], more_topics_url } }))
      await expect(read(context(sessionFetch))).rejects.toThrow('Invalid Discourse next page')
      expect(sessionFetch).toHaveBeenCalledTimes(2)
    }
  })

  it('fails closed if a Discourse instance omits notification filter capabilities', async () => {
    const sessionFetch = jsonFetch(user(), Response.json({ topic_list: { filter: 'latest', topics: [topic(9)] } }))
    await expect(flow('Linux.do', 'F2')(context(sessionFetch))).rejects.toThrow('notification filters are unavailable')
  })

  it('retains distinct saved replies and stops at the native empty bookmarks response', async () => {
    const bookmark = (id: number, linked_post_number: number) => ({
      id, linked_post_number, topic_id: 42, slug: 'notice', title: 'Notice',
      bookmarkable_type: linked_post_number === 1 ? 'Topic' : 'Post',
    })
    const sessionFetch = jsonFetch(
      user(),
      Response.json({ user_bookmark_list: {
        bookmarks: [bookmark(9, 1), bookmark(8, 2), { ...bookmark(7, 3), deleted: true }],
        more_bookmarks_url: '/u/reader/bookmarks.json?page=1',
      } }),
      Response.json({ bookmarks: [] }),
    )
    expect(await flow('Linux.do', 'F6')(context(sessionFetch))).toEqual([
      { id: '9', title: 'Notice', url: 'https://linux.do/t/42' },
      { id: '8', title: 'Notice', url: 'https://linux.do/t/notice/42/2' },
    ])
    expect(sessionFetch.mock.calls.map(([input]) => requestUrl(input))).toEqual([
      'https://linux.do/session/current.json',
      'https://linux.do/u/reader/bookmarks.json',
      'https://linux.do/u/reader/bookmarks.json?page=1',
    ])
  })

  it('classifies a missing Discourse login separately from a forbidden verification page', async () => {
    const read = flow('Linux.do', 'F6')
    const expired = jsonFetch(new Response(null, { status: 404 }))
    await expect(read(context(expired))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(expired).toHaveBeenCalledTimes(1)
    await expect(read(context(jsonFetch(new Response('Verify browser', { status: 403 }))))).rejects.toThrow('HTTP 403')
  })

  it('walks the V2EX favorites pages without returning unrelated or duplicate topics', async () => {
    const card = (id: number) => `<span class="item_title"><a href="/t/${id}#reply2" class="topic-link">Topic &amp; ${id}</a></span>`
    const page = (body: string) => new Response(`<div id="Main">${body}</div><div id="Bottom"></div>`)
    const sessionFetch = jsonFetch(
      new Response('<div id="Top"></div>'),
      page(`<a href="/t/999">Unrelated</a>${Array.from({ length: 20 }, (_, index) => card(index + 1)).join('')}`),
      page(card(20) + card(21)),
    )
    const items = await flow('V2EX', 'F6')(context(sessionFetch))
    expect(items).toHaveLength(21)
    expect(items).toMatchObject(expect.arrayContaining([{ id: '21', title: 'Topic & 21', url: 'https://www.v2ex.com/t/21' }]))
    expect(sessionFetch.mock.calls.map(([input]) => requestUrl(input))).toEqual([
      'https://www.v2ex.com', 'https://www.v2ex.com/my/topics', 'https://www.v2ex.com/my/topics?p=2',
    ])
  })

  it('recognizes signed-out V2EX before an account-only request and rejects unknown empty pages', async () => {
    const read = flow('V2EX', 'F6')
    const signedOut = jsonFetch(new Response('<a href="https://edge.v2ex.com/signin" class="top">Sign In</a>'))
    await expect(read(context(signedOut))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(signedOut).toHaveBeenCalledTimes(1)
    const favorites = (title: string) => new Response(`<div id="Main">${title}</div><div id="Bottom"></div>`)
    await expect(read(context(jsonFetch(new Response('<div id="Top">'), favorites('我收藏的主题'))))).resolves.toEqual([])
    await expect(read(context(jsonFetch(new Response('<div id="Top">'), favorites('Something changed'))))).rejects.toThrow('Unrecognized empty V2EX favorites')
  })
})

describe('China forum native content', () => {
  it('collects only the selected Tieba portrait’s original topics and follows the native paging flag', async () => {
    const portrait = 'tb.1.a1b2c3.Token_Example'
    const thread = (tid: number, privateFlag = 0) => ({
      type: 1, private: privateFlag,
      thread_info: { tid, title: `Thread ${tid}`, is_deleted: 0, author: { portrait: `${portrait}?t=1648416328` } },
    })
    const fetch = jsonFetch(
      Response.json({ error_code: 0, data: { has_more: 1, list: [thread(4), thread(3, 1)] } }),
      Response.json({ error_code: 0, data: { has_more: 1, list: [thread(4), thread(2)] } }),
      Response.json({ error_code: 0, data: { has_more: 1 } }),
    )
    const read = flow('百度贴吧', 'F5')
    expect(await read(context(null, fetch, portrait))).toEqual([
      { id: '4', title: 'Thread 4', url: 'https://tieba.baidu.com/p/4' },
      { id: '2', title: 'Thread 2', url: 'https://tieba.baidu.com/p/2' },
    ])
    const urls = fetch.mock.calls.map(([input]) => new URL(requestUrl(input)))
    expect(urls.map(url => url.searchParams.get('pn'))).toEqual(['1', '2', '3'])
    expect(urls.every(url => url.pathname === '/c/u/feed/myThread' && url.searchParams.get('type') === '1'
      && /^[a-f0-9]{32}$/.test(url.searchParams.get('sign') ?? ''))).toBe(true)
  })

  it('rejects a Tieba reply payload presented as author topics', async () => {
    const fetch = jsonFetch(Response.json({ error_code: 0, data: { has_more: 0, list: [{ type: 2 }] } }))
    await expect(flow('百度贴吧', 'F5')(context(null, fetch, 'tb.1.a1b2c3.Token_Example')))
      .rejects.toThrow('different content type')
  })

  it('returns Discourse hits in native post relevance order and handles an empty search', async () => {
    const read = reader(source('Linux.do').search?.command)
    const sessionFetch = jsonFetch(
      Response.json({
        topics: [topic(1), topic(2)],
        posts: [{ id: 71, topic_id: 2, blurb: 'Reply match' }, { id: 70, topic_id: 1 }, { id: 72, topic_id: 2 }],
        grouped_search_result: { post_ids: [71, 72, 70] },
      }),
      Response.json({ posts: [], grouped_search_result: { post_ids: [] } }),
    )
    expect(await read(context(sessionFetch, undefined, '图像 & 文本'))).toEqual([
      { id: '2', title: 'Topic 2', summary: 'Reply match', url: 'https://linux.do/t/2' },
      { id: '1', title: 'Topic 1', url: 'https://linux.do/t/1' },
    ])
    expect(requestUrl(sessionFetch.mock.calls[0]?.[0])).toBe('https://linux.do/search.json?q=%E5%9B%BE%E5%83%8F+%26+%E6%96%87%E6%9C%AC')
    await expect(read(context(sessionFetch, undefined, 'nothing'))).resolves.toEqual([])
  })

  it('validates the Discourse detail origin and returns the exact linked post body', async () => {
    const read = reader(source('Linux.do').detail?.command)
    const url = 'https://linux.do/t/notice/42/2'
    const sessionFetch = jsonFetch(Response.json({
      ...topic(42),
      post_stream: { posts: [
        { topic_id: 42, post_number: 1, cooked: '<p>Opening post</p>' },
        { topic_id: 42, post_number: 2, cooked: '<p>Saved reply</p>' },
      ] },
    }))
    expect(await read(context(sessionFetch, undefined, url))).toEqual([
      { id: '42', title: 'Topic 42', url, content: '<p>Saved reply</p>' },
    ])
    expect(requestUrl(sessionFetch.mock.calls[0]?.[0])).toBe(`${url}.json`)
    await expect(read(context(sessionFetch, undefined, 'https://other.test/t/42'))).rejects.toThrow('Invalid Discourse topic URL')
    expect(sessionFetch).toHaveBeenCalledTimes(1)
  })

  it('checks that the public V2EX topic body belongs to the requested topic', async () => {
    const read = reader(source('V2EX').detail?.command)
    const fetch = jsonFetch(
      Response.json([{ ...topic(30), deleted: 0, content: 'Text' }]),
      Response.json([{ ...topic(31), deleted: 0, content: 'Text' }]),
    )
    expect(await read(context(null, fetch, '30'))).toEqual([
      { id: '30', title: 'Topic 30', url: 'https://www.v2ex.com/t/30', content: 'Text' },
    ])
    await expect(read(context(null, fetch, '30'))).rejects.toThrow('V2EX topic is unavailable')
  })

  it('distinguishes the GBK ITPUB empty hot guide from a missing or substituted list', async () => {
    const hot = Buffer.from('d7eed0c2c8c8c3c5', 'hex')
    const empty = Buffer.from('d4ddcab1bbb9c3bbd3d0ccfbd7d3', 'hex')
    const start = '<li class="xw1 a"><a href="forum.php?mod=guide&amp;view=hot">'
    const list = '</a></li><div id="threadlist">'
    const end = '<div class="bm bw0 pgs cl">'
    const response = (...chunks: (Buffer | string)[]) => new Response(Buffer.concat(chunks.map(chunk => typeof chunk === 'string' ? Buffer.from(chunk) : chunk)))
    const fetch = jsonFetch(
      response(start, hot, list, '<p class="emp">', empty, '</p>', end),
      response(start, hot, list, '<a class="xst" href="thread-31-1-1.html">First</a>', end, '<a class="xst" href="thread-999-1-1.html">Elsewhere</a>'),
      response(start.replace('view=hot', 'view=new'), hot, list, '<p class="emp">', empty, '</p>', end),
    )
    const read = flow('ITPUB', 'F4')
    await expect(read(context(null, fetch))).resolves.toEqual([])
    await expect(read(context(null, fetch))).resolves.toEqual([
      { id: '31', title: 'First', url: 'https://www.itpub.net/thread-31-1-1.html' },
    ])
    await expect(read(context(null, fetch))).rejects.toThrow('Invalid ITPUB hot guide')
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a captured text request body')
  return body
}
