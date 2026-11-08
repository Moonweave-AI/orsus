import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, type FeedCommand } from '../../src/feed-descriptor.ts'
import { d02SiteFeeds } from '../../src/feed-sources/wave4/d02-public.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function command(name: string, operation: 'F2' | 'F4' | 'F5' | 'F6' | 'search' | 'detail'): Extract<FeedCommand, { driver: 'local' }> {
  const source = d02SiteFeeds.find(value => value.sourceName === name)
  const selected = operation === 'search' ? source?.search?.command
    : operation === 'detail' ? source?.detail?.command : source?.commands[operation]
  if (selected?.driver !== 'local') throw new Error('Missing site command')
  return selected
}

function nextData(page: string, initialState: object, query?: object): string {
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ page, query, props: { pageProps: { initialState } } })}</script>`
}

function publicContext(body: string, resource: string) {
  return { page: null, args: { resource }, fetch: vi.fn<typeof fetch>().mockResolvedValue(new Response(body)) }
}

const windows: JSDOM[] = []
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close()
})

function accountContext(responses: { url?: string; body: string }[]) {
  const queue = [...responses]
  let dom: JSDOM | undefined
  const goto = vi.fn(async (url: string) => {
    const response = queue.shift()
    if (!response) throw new Error('Unexpected account navigation')
    dom = new JSDOM(response.body, { url: response.url ?? url, runScripts: 'outside-only' })
    windows.push(dom)
  })
  const page = feedPageFixture({
    goto,
    evaluate: vi.fn((fn: () => unknown) => dom?.window.eval(`(${fn.toString()})()`)),
  })
  return { page, goto, args: {}, fetch: vi.fn<typeof fetch>() }
}

describe('Chinese forum article sources', () => {
  it('reads native CNBlogs account following pages and classifies a logged-out redirect', async () => {
    const posted = (id: string) => `<article class="post-item" data-post-id="${id}">
      <a class="post-item-title" href="/blog/p/${id}.html">Post ${id}</a></article>`
    const body = (posts: string) => `<header id="post_list_title">我关注的博客</header><main id="post_list">${posts}</main>`
    const run = accountContext([
      { body: body(posted('45')) + '<div id="pager_bottom"><a href="/following/page/2">&gt;</a></div>' },
      { body: body(posted('45') + posted('42')) },
    ])
    const selected = command('博客园', 'F2')
    const read = selected.read
    const actor = () => Response.json({ homeLink: 'https://home.cnblogs.com/u/reader/' })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(actor()).mockResolvedValueOnce(actor())
    await expect(read({ ...run, sessionFetch })).resolves.toEqual([
      { id: '45', title: 'Post 45', url: 'https://www.cnblogs.com/blog/p/45.html' },
      { id: '42', title: 'Post 42', url: 'https://www.cnblogs.com/blog/p/42.html' },
    ])
    sessionFetch.mockResolvedValueOnce(actor())
    await expect(read({ ...accountContext([{ url: 'https://account.cnblogs.com/signin?ReturnUrl=%2Ffollowing', body: '' }]), sessionFetch }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(actor())
    await expect(read({ ...accountContext([{ body: body(posted('45')).replace('我关注的博客', '全站推荐') }]), sessionFetch }))
      .rejects.toThrow('followed post list unavailable')
    const verifyActor = selected.authCookies?.verifyActor
    if (!verifyActor) throw new Error('Missing CNBlogs actor probe')
    sessionFetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(verifyActor(sessionFetch, 'https://account.cnblogs.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads Guokr article content from its rendered article store and rejects an unrelated ID', async () => {
    const body = '<script>window.INITIAL_STORE={"articleStore":{"article":{"id":"463648","title":"Article","content":"<p>Full text</p>"}}};</script>'
    const read = command('果壳', 'detail').read
    await expect(read(publicContext(body, 'https://www.guokr.com/article/463648/')))
      .resolves.toMatchObject([{ id: '463648', content: { text: '<p>Full text</p>', format: 'html' } }])
    await expect(read(publicContext(body, 'https://www.guokr.com/article/463649/')))
      .rejects.toThrow('article body is unavailable')
  })

  it('keeps the selected Guokr group’s native activity order and reads an activity prompt', async () => {
    const origin = 'https://guokrapp.guokr.com'
    const args = { group: '1' }
    const groups = [{ id: 1, name: '吃货研究院', status: 'show' }, { id: 2, name: '健康百科', status: 'show' }]
    const first = { id: 248, name: '避坑指南', participant_count: 441, activity_type: 'topic' }
    const second = { id: 236, name: '家乡咸菜', participant_count: 314, activity_type: 'topic' }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(groups))
      .mockResolvedValueOnce(Response.json([first, second]))
    const ranking = command('果壳', 'F4')
    expect(ranking.authentication).toBe('anonymous')
    const activityUrl = `${origin}/activity/topic/248`
    await expect(ranking.read({ page: null, args, fetch })).resolves.toEqual([
      { id: 'activity:248', title: '避坑指南', url: activityUrl, summary: '吃货研究院 · 热门活动第 1 位 · 441 人参与' },
      { id: 'activity:236', title: '家乡咸菜', url: `${origin}/activity/topic/236`, summary: '吃货研究院 · 热门活动第 2 位 · 314 人参与' },
    ])
    expect(fetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([`${origin}/apis/groups`, `${origin}/apis/hot_activities?group_id=1`])
    fetch.mockResolvedValueOnce(Response.json(groups))
    await expect(ranking.read({ page: null, args: { group: '99' }, fetch })).rejects.toThrow('app group is unavailable')
    expect(fetch).toHaveBeenCalledTimes(3)
    const detail = command('果壳', 'detail')
    fetch.mockResolvedValueOnce(Response.json({ ...first, introduction: '分享你吃过最难吃的食物。' }))
    await expect(detail.read({ page: null, args: { resource: activityUrl }, fetch })).resolves.toEqual([
      { id: 'activity:248', title: '避坑指南', url: activityUrl, content: { text: '分享你吃过最难吃的食物。', format: 'text' } },
    ])
    expect(requestUrl(fetch.mock.calls[3]?.[0])).toBe(`${origin}/apis/activity/248`)
    fetch.mockResolvedValueOnce(Response.json({ ...second, introduction: '另一个活动' }))
    await expect(detail.read({ page: null, args: { resource: activityUrl }, fetch })).rejects.toThrow('activity body is unavailable')
  })

  it('reads the selected SegmentFault question opening post and leaves answer bodies outside the result', async () => {
    const id = '1010000048380236'
    const question = { id, title: 'Question title', status_key: 'available' }
    const body = nextData('/Questions/Detail', { question: { questionDetail: { [id]: { question } } } })
      + '<article id="1010000048380237" class="article fmt article-content"><p>Answer</p></article>'
      + `<article id="${id}" class="article fmt article-content"><p>Opening question</p></article>`
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(body))
      .mockResolvedValueOnce(new Response('Provider verification', { status: 468 }))
    const fetch = vi.fn<typeof globalThis.fetch>()
    const args = { resource: `https://segmentfault.com/q/${id}` }
    const read = command('SegmentFault思否', 'detail').read
    await expect(read({ page: null, args, fetch, sessionFetch })).resolves.toMatchObject([
      { id, title: 'Question title', content: '<p>Opening question</p>' },
    ])
    expect(fetch).not.toHaveBeenCalled()
    await expect(read({ page: null, args, fetch, sessionFetch })).rejects.toThrow('HTTP 468')
  })

  it('searches the Guokr app index in native order and reads the publisher’s app article text', async () => {
    const internal = [{ id: 2, name: '果壳', is_third_party: false }]
    const external = [{ id: 7, name: 'External science blog', is_third_party: true }]
    const hit = (app_article_id: number, sources = internal) => ({ app_article_id, sources, alive: true, can_search: true, title: 'Science' })
    const result = (results: object[], total: number, sid: string) => Response.json({
      ok: true, sid, results: { 'guokr-app-articles-news': { ok: true, results, total } },
    })
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(result([hit(11895), hit(12, external)], 11, 'native-cursor'))
      .mockResolvedValueOnce(result([hit(11895), hit(2005)], 11, 'next-cursor'))
    const args = { resource: '减肥' }
    await expect(command('果壳', 'search').read({ page: null, args, fetch })).resolves.toEqual([
      { id: 'app:11895', title: 'Science', url: 'https://guokrapp.guokr.com/article/11895', summary: '果壳' },
      { id: 'app:2005', title: 'Science', url: 'https://guokrapp.guokr.com/article/2005', summary: '果壳' },
    ])
    const second = fetch.mock.calls[1]?.[1]
    expect(second?.method).toBe('POST')
    expect(second?.body).toBe(JSON.stringify({ wd: '减肥', size: 10, page: 2, index: ['guokr-app-articles-news'], sid: 'native-cursor' }))
    fetch.mockResolvedValueOnce(result([], 0, 'empty-cursor'))
    await expect(command('果壳', 'search').read({ page: null, args, fetch })).resolves.toEqual([])

    const detail = command('果壳', 'detail').read
    const appUrl = 'https://guokrapp.guokr.com/article/11895'
    const article = { id: 11895, title: 'Science', sources: internal, content_json_v2: [
      { type: 'image', attrs: { src: 'https://static.invalid/img' } },
      { type: 'text', children: [{ text: 'First ' }, { children: [{ text: 'paragraph.' }] }] },
      { type: 'text', children: [{ text: 'Second paragraph.' }] },
    ] }
    fetch.mockResolvedValueOnce(Response.json(article))
    await expect(detail({ page: null, args: { resource: appUrl }, fetch })).resolves.toMatchObject([
      { id: 'app:11895', url: appUrl, content: { text: 'First paragraph.\n\nSecond paragraph.', format: 'text' } },
    ])
    expect(requestUrl(fetch.mock.calls[3]?.[0])).toBe('https://guokrapp.guokr.com/apis/article/11895')
    fetch.mockResolvedValueOnce(Response.json({ ...article, sources: external }))
    await expect(detail({ page: null, args: { resource: appUrl }, fetch })).rejects.toThrow('app article is unavailable')
  })

  it('reads SegmentFault native article and question results in provider order', async () => {
    const query = 'JavaScript & 中文'
    const body = nextData('/Search', { search: { result: { q: query, page: 1, rows: [
      { type: 'question', contents: { title: '<strong>Question</strong>', url: '/q/1010000048250624' } },
      { type: 'article', contents: { title: 'Article', url: '/a/1190000048220580' } },
      { type: 'article', contents: { title: 'Unrelated', url: 'https://evil.invalid/a/1190000048220580' } },
    ] } } })
    const run = publicContext(body, query)
    expect(await command('SegmentFault思否', 'search').read(run)).toEqual([
      { id: '1010000048250624', title: 'Question', url: 'https://segmentfault.com/q/1010000048250624' },
      { id: '1190000048220580', title: 'Article', url: 'https://segmentfault.com/a/1190000048220580' },
    ])
    expect(requestUrl(run.fetch.mock.calls[0]?.[0])).toBe('https://segmentfault.com/search?q=JavaScript+%26+%E4%B8%AD%E6%96%87')
  })

  it('reads only the current SegmentFault account subscribed blogs and recognizes signed-out empty state', async () => {
    const article = { id: 1190000048220580, title: 'Subscribed article', url: '/a/1190000048220580' }
    const body = (owner: object | null, rows: object[], currentTab = 'subscribed') => nextData('/Blogs', {
      global: { sessionUser: owner }, blogs: { currentTab, articles: { rows, page: 1, error: false, loading: false } },
    }, { section: 'blogs', type: 'subscribed' })
    const sessionFetch = vi.fn<typeof fetch>()
    const run = { page: null, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
    const selected = command('SegmentFault思否', 'F2')
    const read = selected.read
    sessionFetch.mockResolvedValueOnce(new Response(body({ user: { id: 1 } }, [article, article])))
    await expect(read(run)).resolves.toMatchObject([{ id: '1190000048220580' }])
    expect(requestUrl(sessionFetch.mock.calls[0]?.[0])).toBe('https://segmentfault.com/blogs/subscribed')
    sessionFetch.mockResolvedValueOnce(new Response(body({ user: { id: 1 } }, [])))
    await expect(read(run)).resolves.toEqual([])
    sessionFetch.mockResolvedValueOnce(new Response(body(null, [])))
    await expect(read(run)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(new Response(body({ user: { id: 1 } }, [article], 'recommendation')))
    await expect(read(run)).rejects.toThrow('subscribed article list unavailable')
    const verifyActor = selected.authCookies?.verifyActor
    if (!verifyActor) throw new Error('Missing SegmentFault actor probe')
    sessionFetch.mockResolvedValueOnce(new Response(body({ user: { id: 1 } }, [])))
      .mockResolvedValueOnce(new Response(body(null, [])))
    await expect(verifyActor(sessionFetch, 'https://segmentfault.com')).resolves.toBe('1')
    await expect(verifyActor(sessionFetch, 'https://segmentfault.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads SegmentFault authored articles and questions while excluding unpublished entries', async () => {
    const body = (tab: string, rows: object[], slug = 'author_a', account = 2, publisher = 1) => nextData('/Personal', {
      global: { sessionUser: { user: { id: account } } },
      personal: { realTabName: tab, personalInfo: { id: publisher }, listInfo: { [tab]: { rows } } },
    }, { slug, tabName: tab })
    const article = { id: '1190000048220580', title: 'Article', url: '/a/1190000048220580', status_string: 'available', created: 1 }
    const question = { id: '1010000048250624', title: 'Question', url: '/q/1010000048250624', status_string: 'available', created: 2 }
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(body('articles', [article, { ...article, status_string: 'draft' }])))
      .mockResolvedValueOnce(new Response(body('questions', [question])))
    const run = { page: null, args: { resource: 'https://segmentfault.com/u/author_a' }, fetch: vi.fn<typeof fetch>(), sessionFetch }
    const read = command('SegmentFault思否', 'F5').read
    await expect(read(run)).resolves.toMatchObject([{ id: question.id }, { id: article.id }])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      'https://segmentfault.com/u/author_a/articles', 'https://segmentfault.com/u/author_a/questions',
    ])
    sessionFetch.mockResolvedValueOnce(new Response(body('articles', [article], 'other_author')))
    await expect(read(run)).rejects.toThrow('authored list unavailable')
    sessionFetch.mockResolvedValueOnce(new Response('challenge', { status: 468 }))
    await expect(read(run)).rejects.toThrow('HTTP 468')
    sessionFetch.mockResolvedValueOnce(new Response(body('articles', [article])))
      .mockResolvedValueOnce(new Response(body('questions', [question], 'author_a', 3)))
    await expect(read(run)).rejects.toThrow('account changed')
    sessionFetch.mockResolvedValueOnce(new Response(body('articles', [article])))
      .mockResolvedValueOnce(new Response(body('questions', [question], 'author_a', 2, 7)))
    await expect(read(run)).rejects.toThrow('author changed')
  })

  it('reads the actual rendered SegmentFault article body and verifies the item ID', async () => {
    const key = '1190000048220580'
    const article = { id: key, title: 'Original', status_key: 'available', parsed_text: '' }
    const body = nextData('/Blogs/Detail', { articleDetail: { artDetail: { [key]: { article } } } })
      + '<article class="article fmt article-content"><p>Full opening content</p></article><aside>Other content</aside>'
    const read = command('SegmentFault思否', 'detail').read
    await expect(read(publicContext(body, `https://segmentfault.com/a/${key}`)))
      .resolves.toMatchObject([{ id: key, content: '<p>Full opening content</p>' }])
    await expect(read(publicContext(body, 'https://segmentfault.com/a/1190000048220581')))
      .rejects.toThrow('item body is unavailable')
  })

  it('keeps the blog post body and excludes CNBlogs article chrome', async () => {
    const url = 'https://www.cnblogs.com/sdcb/p/23557088/20261105-simdcodecs-1-4'
    const body = '<a id="cb_post_title_url">Original</a><div id="cnblogs_post_body"><div>Full post</div></div>'
      + '<div class="clear"></div><div id="blog_post_info_block">Comments</div><script>var cb_entryId = 23557088;</script>'
    const read = command('博客园', 'detail').read
    await expect(read(publicContext(body, url))).resolves.toEqual([
      { id: '23557088', title: 'Original', url, content: '<div>Full post</div>' },
    ])
    await expect(read(publicContext(body, url.replace('23557088', '23557089')))).rejects.toThrow('body is unavailable')
  })

  it('reads the CNBlogs blog search result container and distinguishes provider verification from empty results', async () => {
    const hit = (url: string) => `<div class="searchItem"><div class="searchItemTitle"><a href="${url}">Linux post</a></div>
      <div class="searchCon">Provider excerpt</div></div>`
    const wrap = (body: string) => `<div id="searchResult"><div class="forflow">${body}</div></div>`
    const url = 'https://www.cnblogs.com/blog/p/45.html'
    const args = { resource: 'Linux & 工具' }
    const account = accountContext([{ body: wrap(hit(url) + hit('https://evil.invalid/blog/p/44.html') + hit(url)) }])
    const read = command('博客园', 'search').read
    await expect(read({ ...account, args })).resolves.toEqual([{ id: '45', url, title: 'Linux post', summary: 'Provider excerpt' }])
    expect(account.goto).toHaveBeenCalledWith('https://zzkx.cnblogs.com/s/blogpost?Keywords=Linux+%26+%E5%B7%A5%E5%85%B7')
    await expect(read({ ...accountContext([{ body: wrap('没有找到相关结果') }]), args })).resolves.toEqual([])
    await expect(read({ ...accountContext([{ body: wrap('请完成人机验证<button id="captcha-button"></button>') }]), args }))
      .rejects.toThrow('search verification required')
  })

  it('validates the SMZDM article identity and keeps its body separate from recommendations', async () => {
    const body = '<article id="articleId"><h1 class="item-name">Original</h1>'
      + '<p>Full post</p><input type="hidden" id="articleHashid" value="ae6q4oqz"></article><div>Other content</div>'
    const url = 'https://post.smzdm.com/p/ae6q4oqz/'
    await expect(command('什么值得买社区', 'detail').read(publicContext(body, url))).resolves.toEqual([
      { id: 'ae6q4oqz', title: 'Original', url, content: '<h1 class="item-name">Original</h1><p>Full post</p>' },
    ])
  })

  it('discovers and reads the signed-in SMZDM article favorites tab without substituting deal favorites', async () => {
    const entry = (id: string) => `<a href="https://post.smzdm.com/p/${id}/">${id}</a>`
    const selected = '<ul><li class="active">社区文章</li></ul>'
    const run = accountContext([
      { body: '<a href="/user/favorites/youhui/">好价</a><a href="/user/favorites/article/">社区文章</a>' },
      { body: selected + `<div class="favorite-list">${entry('ae6q4oqz')}<a href="https://www.smzdm.com/p/45/">Deal</a></div>`
        + '<a rel="next" href="/user/favorites/article/?page=2">下一页</a>' },
      { body: selected + `<div class="favorite-list">${entry('ae6q4oqz')}${entry('ae6q4oqa')}</div>` },
    ])
    const selectedCommand = command('什么值得买社区', 'F6')
    const read = selectedCommand.read
    const actor = () => Response.json({ smzdm_id: 71 })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(actor()).mockResolvedValueOnce(actor())
    await expect(read({ ...run, sessionFetch })).resolves.toMatchObject([{ id: 'ae6q4oqz' }, { id: 'ae6q4oqa' }])
    expect(run.goto.mock.calls.map(([url]) => url)).toEqual([
      'https://zhiyou.smzdm.com/user/favorites/youhui/',
      'https://zhiyou.smzdm.com/user/favorites/article/',
      'https://zhiyou.smzdm.com/user/favorites/article/?page=2',
    ])
    sessionFetch.mockResolvedValueOnce(actor())
    await expect(read({ ...accountContext([{ url: 'https://zhiyou.smzdm.com/user/login', body: '' }]), sessionFetch }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    const verifyActor = selectedCommand.authCookies?.verifyActor
    if (!verifyActor) throw new Error('Missing SMZDM actor probe')
    sessionFetch.mockResolvedValueOnce(Response.json({ smzdm_id: 0 }))
    await expect(verifyActor(sessionFetch, 'https://zhiyou.smzdm.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
