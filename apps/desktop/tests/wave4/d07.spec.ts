import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, type LocalFeedReader } from '../../src/feed-descriptor.ts'
import { wave4D07Feeds } from '../../src/feed-sources/wave4/d07.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object')
  return value as Record<string, unknown>
}

function parsedObject(text: string): Record<string, unknown> {
  return object(JSON.parse(text))
}

function requestBody(body: BodyInit | null | undefined): string {
  if (typeof body !== 'string') throw new Error('Expected a string request body')
  return body
}

function formBody(body: BodyInit | null | undefined): string {
  return body instanceof URLSearchParams ? body.toString() : requestBody(body)
}

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function reader(sourceName: string, operation: 'search' | 'detail' | 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6'): LocalFeedReader {
  const source = wave4D07Feeds.find(candidate => candidate.sourceName === sourceName)
  const command = operation === 'search' ? source?.search?.command
    : operation === 'detail' ? source?.detail?.command : source?.commands[operation]
  if (command?.driver !== 'local') throw new Error('Missing local feed reader')
  return command.read
}

function context(fetch: typeof globalThis.fetch, input?: string): Parameters<LocalFeedReader>[0] {
  return { page: null, args: input ? { input } : {}, fetch, sessionFetch: null }
}

describe('Haoyou account follows', () => {
  it('requests the current actor’s authors, games and forums through the session', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 100, result: { data: [{ uid: '12', nickname: '作者' }] } }))
      .mockResolvedValueOnce(Response.json({ code: 100, result: { data: { list: [{ gid: '12', appname: '游戏' }] } } }))
      .mockResolvedValueOnce(Response.json({ code: 100, result: { data: [{ id: '12', title: '论坛' }] } }))
    await expect(reader('好游快爆', 'F2')({ ...context(fetch), sessionFetch })).resolves.toMatchObject([
      { id: 'author:12', url: 'https://www.3839.com/zone/user/12' },
      { id: 'game:12', url: 'https://www.3839.com/a/12.htm' },
      { id: 'forum:12', url: 'https://bbs.3839.com/forum-12.htm' },
    ])
    expect(fetch).not.toHaveBeenCalled()
    expect(sessionFetch.mock.calls.map(([, init]) => formBody(init?.body))).toEqual([
      'ac=home_kifollowother2&vuid=&page=1', 'ac=gamesubscribe2&vuid=&last=0',
      'ac=kisection_list2&view_uid=&list_type=my_focus&last_id=&cursor=',
    ])
    sessionFetch.mockImplementation(async () => Response.json({ code: 0, msg: '登录错误,请重新登录' }))
    await expect(reader('好游快爆', 'F2')({ ...context(fetch), sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Moegirlpedia categories and revisions', () => {
  it('retains selected category articles and excludes non-article namespaces', async () => {
    const goto = vi.fn()
    const page = feedPageFixture({ goto, wait: vi.fn(), evaluate: vi.fn().mockResolvedValue([
      { url: 'https://zh.moegirl.org.cn/Article', title: '词条' },
      { url: 'https://zh.moegirl.org.cn/User:Owner', title: '用户' },
      { url: 'https://zh.moegirl.org.cn/User%3aOwner', title: '用户' },
    ]) })
    await expect(reader('萌娘百科', 'F3')({ ...context(vi.fn(), '分类:明日方舟'), page })).resolves.toEqual([
      { id: 'https://zh.moegirl.org.cn/Article', title: '词条', url: 'https://zh.moegirl.org.cn/Article', summary: '分类:明日方舟' },
    ])
    expect(goto).toHaveBeenCalledWith('https://zh.moegirl.org.cn/Category:%E6%98%8E%E6%97%A5%E6%96%B9%E8%88%9F')
  })

  it('preserves the individual revision identity and UTC timestamp', async () => {
    const evaluate = vi.fn().mockResolvedValueOnce([
      { id: '8744301', timestamp: '20261106022711', url: 'https://zh.moegirl.org.cn/Article', title: '词条', summary: '（排版）' },
    ]).mockResolvedValueOnce(null)
    const page = feedPageFixture({ goto: vi.fn(), wait: vi.fn(), evaluate })
    const args = { ...context(vi.fn(), '最近更改'), page }
    await expect(reader('萌娘百科', 'F3')(args)).resolves.toEqual([
      { id: '8744301', title: '词条', url: 'https://zh.moegirl.org.cn/Article', summary: '词条编辑 （排版）', publishedAt: '2026-11-06T02:27:11.000Z' },
    ])
    await expect(reader('萌娘百科', 'F3')(args)).rejects.toThrow('selected collection')
  })
})

describe('Moegirlpedia popularity charts', () => {
  function chart(titles: string, status = 0) {
    const payload = Buffer.from(titles)
    const message = Buffer.concat([Buffer.from([10, payload.length]), payload])
    const trailers = Buffer.from(`grpc-status:${status}\r\n`)
    return new Response(Buffer.concat([
      Buffer.from([0, 0, 0, 0, message.length]), message, Buffer.from([0x80, 0, 0, 0, trailers.length]), trailers,
    ]), { headers: { 'content-type': 'application/grpc-web+proto' } })
  }

  it('keeps the provider chart order and opens canonical article links', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(chart('第一条\n第二条'))
    const items = await reader('萌娘百科', 'F4')(context(fetch))
    expect(items).toMatchObject([
      { title: '第一条', url: `https://zh.moegirl.org.cn/${encodeURIComponent('第一条')}`, summary: '热门条目 · 第 1 名' },
      { title: '第二条', summary: '热门条目 · 第 2 名' },
    ])
    expect(fetch.mock.calls[0]?.[1]?.body).toEqual(Uint8Array.of(0, 0, 0, 0, 0))
  })

  it('rejects a gRPC failure even when HTTP reports success', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(chart('失败', 7))
    await expect(reader('萌娘百科', 'F4')(context(fetch))).rejects.toThrow('rejected the chart read')
  })
})

describe('TapTap followed-user posts', () => {
  it('retains provider order and continues only within the followed-user feed', async () => {
    const moment = (id: string, title: string) => ({
      type: 'moment', identification: `moment:${id}`, moment: { id_str: id, publish_time: 1700000000, topic: { title, summary: '正文摘要' } },
    })
    const first = moment('850654805117374318', '第一条')
    const next = '/webapiv2/feed/v7/list-with-user?type=follow&sub_type=follow_from_user&from=10&limit=10'
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, data: { list: [first], next_page: next } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { list: [first, moment('855226247846821978', '第二条')] } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { list: [first], next_page: next.replace('follow_from_user', 'follow_from_app') } }))
    const fetch = vi.fn<typeof globalThis.fetch>()
    const args = { ...context(fetch), sessionFetch }
    await expect(reader('TapTap', 'F2')(args)).resolves.toEqual([
      { id: '850654805117374318', url: 'https://www.taptap.cn/moment/850654805117374318', title: '第一条',
        summary: '正文摘要', publishedAt: '2023-11-14T22:13:20.000Z' },
      { id: '855226247846821978', url: 'https://www.taptap.cn/moment/855226247846821978', title: '第二条',
        summary: '正文摘要', publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
    expect(fetch).not.toHaveBeenCalled()
    const target = new URL(requestUrl(sessionFetch.mock.calls[0]?.[0]))
    expect(target.searchParams.get('sub_type')).toBe('follow_from_user')
    expect(new URL(requestUrl(sessionFetch.mock.calls[1]?.[0])).searchParams.get('from')).toBe('10')
    await expect(reader('TapTap', 'F2')(args)).rejects.toThrow('invalid account list continuation')
    expect(sessionFetch).toHaveBeenCalledTimes(3)
  })

  it('distinguishes a signed-in empty timeline from the anonymous response', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, data: { list: [], next_page: '' } }))
      .mockResolvedValueOnce(Response.json({ success: false, data: { error: 'access_denied' } }, { status: 401 }))
    const args = { ...context(fetch), sessionFetch }
    await expect(reader('TapTap', 'F2')(args)).resolves.toEqual([])
    await expect(reader('TapTap', 'F2')(args)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader('TapTap', 'F2')(context(fetch))).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads each saved-content tab and both browsing history tabs under the same account', async () => {
    const game = { app: { id: 456, title: '已收藏游戏' } }
    const moment = { moment: { id_str: '855226247846821978', topic: { title: '一个帖子' } } }
    const sessionFetch = vi.fn<typeof globalThis.fetch>(async (request) => {
      const url = new URL(requestUrl(request))
      const type = url.searchParams.get('type')
      if (url.pathname === '/webapiv2/account-profile/v1/me') return Response.json({ success: true, data: { id: 42 } })
      if (url.pathname === '/webapiv2/history/v2/list-with-user') {
        expect(url.searchParams.get('from_cursor')).toBe('0')
        const row = type === 'app' ? game : moment
        return Response.json({ success: true, data: { list: [{ ...row, time: 1700000000 }] } })
      }
      expect(url.pathname).toBe('/webapiv2/favorite/v2/by-me')
      if (type === 'app' && url.searchParams.get('from') === '0') {
        return Response.json({ success: true, data: {
          list: [game], next_page: '/webapiv2/favorite/v2/by-me?from=10&type=app&limit=10',
        } })
      }
      const rows: Readonly<Record<string, unknown>> = {
        app: { offline: { id_str: '123', title: '该游戏已下架', params: { app_id: '123' } } },
        moment,
        collection: { collection: { id_str: '456', user_id: 12, name: '收藏合集' } },
        hashtag: { hashtag: { id_str: '456', title: '一个话题' } },
        event: { event: { id: 456, title: '收藏活动', web_url: '/event/some-event' } },
      }
      return Response.json({ success: true, data: { list: [rows[type ?? '']] } })
    })
    const fetch = vi.fn<typeof globalThis.fetch>()
    const args = { ...context(fetch), sessionFetch }
    await expect(reader('TapTap', 'F6')(args)).resolves.toMatchObject([
      { id: '456', title: '已收藏游戏', url: 'https://www.taptap.cn/app/456' },
      { id: 'saved:moment:855226247846821978', title: '一个帖子', url: 'https://www.taptap.cn/moment/855226247846821978' },
      { id: 'saved:collection:456', url: 'https://www.taptap.cn/user/12/collections/456' },
      { id: 'saved:hashtag:456', url: `https://www.taptap.cn/hashtag/${encodeURIComponent('一个话题')}` },
      { id: 'saved:event:456', url: 'https://www.taptap.cn/event/some-event' },
      { id: 'view:app:456:1700000000', publishedAt: '2023-11-14T22:13:20.000Z' },
      { id: 'view:moment:855226247846821978:1700000000', publishedAt: '2023-11-14T22:13:20.000Z' },
      { id: '123', title: '该游戏已下架', summary: '已下架的收藏游戏' },
    ])
    expect(sessionFetch).toHaveBeenCalledTimes(10)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects a missing or changed TapTap actor during a library read', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    let actor = 42
    const sessionFetch = vi.fn<typeof globalThis.fetch>(async (request) => {
      const url = new URL(requestUrl(request))
      if (url.pathname === '/webapiv2/account-profile/v1/me') {
        return Response.json({ success: true, data: { id: actor++ } })
      }
      return Response.json({ success: true, data: { list: [] } })
    }).mockResolvedValueOnce(Response.json({ success: false, data: { error: 'access_denied' } }))
    const args = { ...context(fetch), sessionFetch }
    await expect(reader('TapTap', 'F6')(args)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledTimes(1)
    await expect(reader('TapTap', 'F6')(args)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})

describe('Kugou browser cloud favorites', () => {
  it('reads account folders and their tracks inside the retained official session', async () => {
    const getCookies = vi.fn().mockResolvedValue([{ name: 'KuGoo', value: 'KugooID=123&t=fixture-token' }])
    const goto = vi.fn().mockResolvedValue(undefined)
    const page = feedPageFixture({ getCookies, goto })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ totalSize: '100', list: [{ listID: 'folder:1', listName: '收藏音乐' }] }))
      .mockResolvedValueOnce(Response.json([{ fileName: '歌手 - 歌曲', fileHash: 'hash', playUrl: 'https://invalid.example/private' }]))
    const fetch = vi.fn<typeof globalThis.fetch>()
    await expect(reader('酷狗音乐', 'F6')({ ...context(fetch), page, sessionFetch })).resolves.toEqual([{
      id: `cloud:${Buffer.from('folder:1').toString('base64url')}`, title: '收藏音乐', url: 'https://www.kugou.com/uc/view/ikugou.html',
      summary: '我的酷狗 · 云收藏 · 1 首', content: '歌手 - 歌曲',
    }])
    expect(goto).toHaveBeenCalledWith('https://www.kugou.com/uc/view/ikugou.html')
    expect(fetch).not.toHaveBeenCalled()
    expect(getCookies).toHaveBeenCalledTimes(2)
    const folderRequest = new URL(requestUrl(sessionFetch.mock.calls[1]?.[0]))
    expect(folderRequest.searchParams.get('type')).toBe('17')
    expect(folderRequest.searchParams.get('listid')).toBe('folder:1')
    expect(sessionFetch.mock.calls[1]?.[1]?.method).toBe('POST')
  })

  it('reads later cloud folders and marks a bounded track preview', async () => {
    const page = feedPageFixture({
      getCookies: vi.fn().mockResolvedValue([{ name: 'KuGoo', value: 'KugooID=123&t=fixture-token' }]),
      goto: vi.fn().mockResolvedValue(undefined),
    })
    const sessionFetch = vi.fn<typeof globalThis.fetch>(async (request) => {
      const url = new URL(requestUrl(request))
      if (url.searchParams.get('type') === '16') {
        return Response.json({ totalSize: 3, list: ['1', '2', '3'].map(listID => ({ listID, listName: `收藏 ${listID}` })) })
      }
      const id = url.searchParams.get('listid')
      const tracks = id === '3' ? 101 : 1
      return Response.json(Array.from({ length: tracks }, (_, i) => ({ fileHash: `hash-${i}`, fileName: `歌曲 ${i + 1}` })))
    })
    const rows = await reader('酷狗音乐', 'F6')({ ...context(vi.fn()), page, sessionFetch })
    expect(rows).toMatchObject([
      { title: '收藏 1', content: '歌曲 1' },
      { title: '收藏 2', content: '歌曲 1' },
      { title: '收藏 3', summary: '我的酷狗 · 云收藏 · 101 首', content: { truncated: true, format: 'text' } },
    ])
    expect(JSON.stringify(rows)).toContain('歌曲 100')
    expect(JSON.stringify(rows)).not.toContain('歌曲 101')
    expect(sessionFetch).toHaveBeenCalledTimes(4)
  })

  it('rejects guest credentials, an account change, and a provider failure envelope', async () => {
    const cookie = (id: string) => [{ name: 'KuGoo', value: `KugooID=${id}&t=fixture-token` }]
    const getCookies = vi.fn().mockResolvedValueOnce([{ name: 'KuGoo', value: 'KugooID=123' }])
      .mockResolvedValueOnce(cookie('123')).mockResolvedValueOnce(cookie('456')).mockResolvedValueOnce(cookie('123'))
    const page = feedPageFixture({ getCookies, goto: vi.fn().mockResolvedValue(undefined) })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ totalSize: 0, list: [] }))
      .mockResolvedValueOnce(Response.json({ totalSize: 0, list: [], errno: 105 }))
    const ctx = { ...context(vi.fn()), page, sessionFetch }
    await expect(reader('酷狗音乐', 'F6')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader('酷狗音乐', 'F6')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader('酷狗音乐', 'F6')(ctx)).rejects.toThrow('invalid cloud favorites directory')
    expect(sessionFetch).toHaveBeenCalledTimes(2)
  })
})

describe('Keylol account feeds', () => {
  it('reads latest topics from the current account’s bookmarked boards and keeps one copy', async () => {
    const post = { id: '1054485', title: '游戏帖子' }
    const evaluate = vi.fn()
      .mockResolvedValueOnce({ state: 'ok', user: '123', rows: [{ id: '129', title: '游戏互鉴' }, { id: '1', title: '其他' }] })
      .mockResolvedValueOnce({ state: 'ok', user: '123', rows: [post] })
      .mockResolvedValueOnce({ state: 'ok', user: '123', rows: [post] })
    const goto = vi.fn().mockResolvedValue(undefined)
    const page = feedPageFixture({ goto, evaluate })
    await expect(reader('SteamCN社区', 'F2')({ ...context(vi.fn()), page })).resolves.toEqual([{
      ...post, url: 'https://keylol.com/t1054485-1-1', summary: '收藏版块：游戏互鉴',
    }])
    expect(goto.mock.calls.map(args => String(args[0]))).toEqual([
      'https://keylol.com/home.php?mod=space&do=favorite&type=forum',
      'https://keylol.com/forum.php?mod=forumdisplay&fid=129&filter=author&orderby=dateline',
      'https://keylol.com/forum.php?mod=forumdisplay&fid=1&filter=author&orderby=dateline',
    ])
  })

  it('opens the selected author and canonical post only in the signed-in session', async () => {
    const post = { id: '1054485', title: '游戏帖子', url: 'https://keylol.com/t1054485-1-1' }
    const evaluate = vi.fn().mockResolvedValueOnce({ state: 'guest' })
      .mockResolvedValueOnce({ state: 'ok', user: '123', rows: [{ id: post.id, title: post.title }] })
      .mockResolvedValueOnce({ state: 'ok', title: post.title, content: '<p>首帖正文</p>' })
    const goto = vi.fn().mockResolvedValue(undefined)
    const page = feedPageFixture({ goto, evaluate })
    const ctx = { ...context(vi.fn(), '44'), page }
    await expect(reader('SteamCN社区', 'F5')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader('SteamCN社区', 'F5')(ctx)).resolves.toEqual([post])
    expect(goto).toHaveBeenCalledWith('https://keylol.com/home.php?mod=space&uid=44&do=thread&view=me&type=thread&from=space')
    await expect(reader('SteamCN社区', 'detail')({ ...ctx, args: { input: post.url } })).resolves.toEqual([
      { ...post, content: '<p>首帖正文</p>' },
    ])
  })
})

describe('Skland browser-native reads', () => {
  const entry = { item: { id: '6449730', userId: '544842', title: '明日方舟讨论', publishedAtTs: '1700000000' }, user: { id: '3072338653712' } }
  const expected = { id: '6449730', title: '明日方舟讨论', url: 'https://www.skland.com/article?id=6449730',
    publishedAt: '2023-11-14T22:13:20.000Z' }
  const response = (path: string, data: object, status = 200) => ({
    captureComplete: true, method: 'GET', url: `https://zonai.skland.com${path}`, responseStatus: status,
    responseBodyTruncated: false, responseContentType: 'application/json', responsePreview: JSON.stringify({ code: 0, data }),
  })
  function pageFor(responses: readonly object[], result?: string) {
    const startNetworkCapture = vi.fn().mockResolvedValue(true)
    const evaluate = vi.fn().mockResolvedValue(result)
    const goto = vi.fn().mockResolvedValue(undefined)
    return {
      page: feedPageFixture({ startNetworkCapture, evaluate, goto, wait: vi.fn().mockResolvedValue(undefined),
        readNetworkCapture: vi.fn().mockResolvedValue(responses) }),
      startNetworkCapture, evaluate, goto,
    }
  }

  it('collects only the official selected topic and creator posts', async () => {
    const topic = pageFor([
      response('/web/v2/tag/index?tagId=999', { tag: { id: 999 }, list: [] }),
      response('/web/v2/tag/index?tagId=474', {}, 401),
      response('/web/v2/tag/index?tagId=474', { tag: { id: 474 }, list: [entry, entry] }),
    ])
    await expect(reader('森空岛', 'F3')({ ...context(vi.fn(), '474'), page: topic.page })).resolves.toEqual([expected])
    expect(topic.goto).toHaveBeenCalledWith('https://www.skland.com/tag?id=474')
    const creator = pageFor([response('/web/v2/user/items?userId=3072338653712&sortType=2', { list: [entry] })])
    await expect(reader('森空岛', 'F5')({ ...context(vi.fn(), '3072338653712'), page: creator.page })).resolves.toEqual([expected])
    const wrong = pageFor([response('/web/v2/user/items?userId=5&sortType=2', { list: [entry] })])
    await expect(reader('森空岛', 'F5')({ ...context(vi.fn(), '5'), page: wrong.page })).rejects.toThrow('different author')
  })

  it('selects the account’s exact recommendation and following tabs', async () => {
    for (const [flow, path, label] of [['F1', '/web/v2/rec/index?gameId=0', '推荐'], ['F2', '/web/v2/feed/index', '关注']] as const) {
      const { page, evaluate, startNetworkCapture } = pageFor([response(path, { list: [entry] })], 'selected')
      await expect(reader('森空岛', flow)({ ...context(vi.fn()), page })).resolves.toEqual([expected])
      expect(evaluate.mock.calls[0]?.[1]).toMatchObject({ key: 'SK_OAUTH_CRED_KEY', label })
      expect(startNetworkCapture).toHaveBeenCalledWith(path.split('?')[0])
    }
    const { page } = pageFor([], 'guest')
    await expect(reader('森空岛', 'F2')({ ...context(vi.fn()), page })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('maps genuine browser search results to article IDs and reads the article document', async () => {
    const search = pageFor([response('/web/v2/search/item?keyword=明日方舟', { list: [entry] })])
    await expect(reader('森空岛', 'search')({ ...context(vi.fn(), '明日方舟'), page: search.page })).resolves.toEqual([expected])
    const detail = pageFor([response('/web/v2/item?id=6449730', { item: { ...entry.item, document: { id: 'document' } } })], '<p>文章正文</p>')
    await expect(reader('森空岛', 'detail')({ ...context(vi.fn(), expected.url), page: detail.page })).resolves.toEqual([
      { ...expected, content: { text: '<p>文章正文</p>', format: 'html' } },
    ])
  })
})

describe('QQ Music native reads', () => {
  it('uses the provider search envelope and retains the first occurrence of each song', async () => {
    const module = 'music.search.SearchCgiService'
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      code: 0, [module]: { code: 0, data: { body: { song: { list: [
        { mid: 'abc1', name: '歌曲', singer: [{ name: '歌手' }] }, { mid: 'abc1', name: '重复项' },
      ] } } } },
    }))
    await expect(reader('QQ音乐', 'search')(context(fetch, '歌名'))).resolves.toEqual([
      { id: 'abc1', title: '歌曲', summary: '歌手', url: 'https://y.qq.com/n/ryqq/songDetail/abc1' },
    ])
    expect(fetch).toHaveBeenCalledWith('https://u.y.qq.com/cgi-bin/musicu.fcg', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ [module]: {
        module, method: 'DoSearchForQQMusicDesktop', param: { query: '歌名', search_type: 0, page_num: 1, num_per_page: 20 },
      } }),
    }))
  })

  it('reads the song introduction and rejects a different MID', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
      code: 0, songinfo: { code: 0, data: { track_info: { mid: 'abc1', name: '歌曲' },
        info: { intro: { content: [{ value: '作品介绍' }] } } } },
    }))
    await expect(reader('QQ音乐', 'detail')(context(fetch, 'https://y.qq.com/n/ryqq/songDetail/abc1'))).resolves.toEqual([
      { id: 'abc1', title: '歌曲', url: 'https://y.qq.com/n/ryqq/songDetail/abc1', content: '作品介绍' },
    ])
    await expect(reader('QQ音乐', 'detail')(context(fetch, 'https://y.qq.com/n/ryqq/songDetail/other'))).rejects.toThrow('different song')
  })

  it('requests recent albums for the selected singer and validates the echoed singer MID', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json({
      code: 0, albums: { code: 0, data: { singerMid: 'singer1', albumList: [
        { albumMid: 'album1', albumName: '新专辑', publishDate: '2026-11-05' },
      ] } },
    }))
    await expect(reader('QQ音乐', 'F5')(context(fetch, 'singer1'))).resolves.toMatchObject([
      { id: 'album1', title: '新专辑', publishedAt: '2026-11-05T00:00:00.000Z' },
    ])
    await expect(reader('QQ音乐', 'F5')(context(fetch, 'other'))).rejects.toThrow('different singer')
    expect(object(parsedObject(requestBody(fetch.mock.calls[0]?.[1]?.body)).albums).param).toMatchObject({ singerMid: 'singer1', order: 0 })
  })

  it('reads the current account’s followed singers and their newest album releases', async () => {
    const page = feedPageFixture({ getCookies: vi.fn().mockResolvedValue([
      { name: 'uin', value: '12345', domain: '.qq.com' }, { name: 'qm_keyst', value: 'fixture-token', domain: '.qq.com' },
    ]) })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 0, singers: { code: 0, data: {
        List: [{ singerMid: 'singer1', singerName: '歌手甲' }, { MID: 'singer2', Name: '歌手乙' }],
      } } }))
      .mockResolvedValueOnce(Response.json({ code: 0, albums: { code: 0, data: { singerMid: 'singer1', albumList: [
        { albumMid: 'album1', albumName: '新专辑', publishDate: '2026-11-05' },
      ] } } }))
      .mockResolvedValueOnce(Response.json({ code: 0, albums: { code: 0, data: { singerMid: 'singer2', albumList: [] } } }))
      .mockResolvedValueOnce(Response.json({ code: 0, singers: { code: 1000 } }))
    const fetch = vi.fn<typeof globalThis.fetch>()
    const args = { ...context(fetch), page, sessionFetch }
    await expect(reader('QQ音乐', 'F2')(args)).resolves.toMatchObject([
      { id: 'album1', url: 'https://y.qq.com/n/ryqq/albumDetail/album1', summary: '关注歌手 · 歌手甲' },
      { id: 'singer:singer1', url: 'https://y.qq.com/n/ryqq/singer/singer1' },
      { id: 'singer:singer2', url: 'https://y.qq.com/n/ryqq/singer/singer2' },
    ])
    const query = parsedObject(requestBody(sessionFetch.mock.calls[0]?.[1]?.body))
    expect(query.singers).toEqual({ module: 'music.concern.RelationList', method: 'GetFollowSingerList', param: { From: 0, Size: 12, HostUin: '' } })
    expect(object(query.comm).uin).toBe('12345')
    expect(object(parsedObject(requestBody(sessionFetch.mock.calls[1]?.[1]?.body)).albums).param).toMatchObject({ singerMid: 'singer1', order: 0, num: 1 })
    await expect(reader('QQ音乐', 'F2')(args)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reads only the current account’s dated daily playlist', async () => {
    const now = Date.parse('2026-11-05T07:00:00Z')
    const getCookies = vi.fn().mockResolvedValue([
      { name: 'uin', value: '12345', domain: '.qq.com' },
      { name: 'qm_keyst', value: 'fixture-token', domain: '.qq.com' },
    ])
    const page = feedPageFixture({ getCookies })
    const fetch = vi.fn<typeof globalThis.fetch>()
    const cards = (time: number) => Response.json({ code: 0, recommend: { code: 0, data: {
      retcode: 0, v_shelf: [{ v_niche: [{ v_card: [{ subtype: 510, id: 1234, time }] }] }],
    } } })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(cards(now / 1000))
      .mockResolvedValueOnce(Response.json({ code: 0, playlist: { code: 0, data: {
        dirinfo: { id: 1234 }, total_song_num: 1, songlist: [{ mid: 'daily1', name: '每日推荐' }],
      } } }))
      .mockResolvedValueOnce(cards(now / 1000 - 86400))
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      await expect(reader('QQ音乐', 'F1')({ page, fetch, sessionFetch, args: {} })).resolves.toMatchObject([
        { id: 'daily1', title: '每日推荐' },
      ])
      await expect(reader('QQ音乐', 'F1')({ page, fetch, sessionFetch, args: {} })).rejects.toThrow('no current personal daily playlist')
    } finally {
      clock.mockRestore()
    }
    expect(fetch).not.toHaveBeenCalled()
    expect(sessionFetch).toHaveBeenCalledTimes(3)
  })

  it('uses the retained browser session for listening history and distinguishes expiry from an empty list', async () => {
    const getCookies = vi.fn().mockResolvedValue([
      { name: 'login_type', value: '2', domain: '.qq.com' },
      { name: 'wxuin', value: '12345', domain: '.qq.com' },
      { name: 'qm_keyst', value: 'fixture-token', domain: '.qq.com' },
    ])
    const page = feedPageFixture({ getCookies })
    const fetch = vi.fn<typeof globalThis.fetch>()
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 0, recent: { code: 0, data: {
        code: 0, data: { songList: [{ track: { mid: 'recent1', name: '上次收听' }, lastTime: 1700000000 }] },
      } } }))
      .mockResolvedValueOnce(Response.json({ code: 0, liked: { code: 0, data: { songlist: [{ mid: 'like1', name: '喜欢的歌' }] } } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { cdlist: [{ dissid: '123', dissname: '收藏列表' }] } }))
      .mockResolvedValueOnce(Response.json({ code: 0, recent: { code: 1000 } }))
      .mockResolvedValueOnce(Response.json({ code: 0, recent: { code: 0, data: { code: 0, data: { songList: [] } } } }))
      .mockResolvedValueOnce(Response.json({ code: 0, liked: { code: 0, data: { songlist: [] } } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { cdlist: [] } }))
    const ctx = { page, fetch, sessionFetch, args: {} }
    await expect(reader('QQ音乐', 'F6')(ctx)).resolves.toEqual([
      { id: 'played:recent1', title: '上次收听', url: 'https://y.qq.com/n/ryqq/songDetail/recent1', publishedAt: '2023-11-14T22:13:20.000Z', summary: '最近播放' },
      { id: 'liked:like1', title: '喜欢的歌', url: 'https://y.qq.com/n/ryqq/songDetail/like1', summary: '我喜欢' },
      { id: 'playlist:123', title: '收藏列表', url: 'https://y.qq.com/n/ryqq/playlist/123', summary: '收藏歌单' },
    ])
    await expect(reader('QQ音乐', 'F6')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader('QQ音乐', 'F6')(ctx)).resolves.toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    expect(getCookies).toHaveBeenCalledWith({ url: 'https://y.qq.com' })
  })
})

describe('public podcast data', () => {
  it('searches the Chinese Apple Podcasts storefront and reads provider show notes', async () => {
    const href = 'https://podcasts.apple.com/cn/podcast/example/id123?uo=4'
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      resultCount: 1, results: [{ kind: 'podcast', trackId: 123, trackName: '播客', trackViewUrl: href, feedUrl: 'https://publisher.example/feed.xml' }],
    })).mockResolvedValueOnce(new Response(
      `<script id=schema:show type="application/ld+json">${JSON.stringify({
        '@type': 'CreativeWorkSeries', name: '播客', description: '节目简介', url: href,
      })}</script>`,
    ))
    await expect(reader('Apple Podcasts中文内容', 'search')(context(fetch, '播客'))).resolves.toEqual([
      { id: '123', title: '播客', url: 'https://podcasts.apple.com/cn/podcast/example/id123', summary: '发行者 RSS：https://publisher.example/feed.xml' },
    ])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toContain('country=CN&media=podcast&entity=podcast')
    await expect(reader('Apple Podcasts中文内容', 'detail')(context(fetch, href))).resolves.toEqual([
      { id: '123', title: '播客', url: href, content: '节目简介' },
    ])
  })

  it('reads Xiaoyuzhou episode descriptions only when the canonical episode ID matches', async () => {
    const id = '12ab34cd56ef12ab34cd56ef'
    const url = `https://www.xiaoyuzhoufm.com/episode/${id}`
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => new Response(
      `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { pageProps: { episode: { eid: id, title: '单集', description: '单集说明' } } },
      })}</script>`,
    ))
    await expect(reader('小宇宙', 'detail')(context(fetch, url))).resolves.toEqual([
      { id, title: '单集', url, content: '单集说明' },
    ])
    await expect(reader('小宇宙', 'detail')(context(fetch, url.replace(/.$/, 'a')))).rejects.toThrow('invalid resource')
    await expect(reader('小宇宙', 'detail')(context(fetch, url.replace('xiaoyuzhoufm.com', 'other.example')))).rejects.toThrow('Invalid feed resource')
  })

  it('matches Qingting album search to the requested keyword and validates episode parent identity', async () => {
    const page = (data: unknown) => new Response(`<script>window.__initStores=${JSON.stringify(data)};</script>`)
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(page({ SearchStore: { keyword: '新闻', isLoaded: true, numFound: 1,
        channelList: [{ id: 10, title: '新闻节目', type: 'channel_ondemand', description: '摘要' }],
      } }))
      .mockResolvedValueOnce(page({ SearchStore: { keyword: '', isLoaded: true, numFound: 0, channelList: [] } }))
      .mockResolvedValueOnce(page({ ProgramStore: { program: { id: 20, channel_id: 10, title: '节目', desc: '详情' } } }))
      .mockResolvedValueOnce(page({ ProgramStore: { program: { id: 20, channel_id: 99, title: '另一节目' } } }))
    await expect(reader('蜻蜓FM', 'search')(context(fetch, '新闻'))).resolves.toEqual([
      { id: '10', title: '新闻节目', url: 'https://www.qtfm.cn/channels/10/', summary: '摘要' },
    ])
    await expect(reader('蜻蜓FM', 'search')(context(fetch, '其他'))).rejects.toThrow('invalid search response')
    const url = 'https://www.qtfm.cn/channels/10/programs/20/'
    await expect(reader('蜻蜓FM', 'detail')(context(fetch, url))).resolves.toEqual([{ id: '20', title: '节目', url, content: '详情' }])
    await expect(reader('蜻蜓FM', 'detail')(context(fetch, url))).rejects.toThrow('invalid resource')
  })
})

describe('Qingting library', () => {
  it('reads cloud listening history and saved albums and radios in the retained account', async () => {
    const page = feedPageFixture({ evaluate: vi.fn().mockResolvedValue({ qingting_id: 'fixture-account', access_token: 'fixture-token' }) })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json([
        { cid: 42, ctype: 1, cname: '专辑', pid: 56, pname: '已听节目' },
        { cid: 42, ctype: 0, cname: '电台' },
      ]))
      .mockResolvedValueOnce(Response.json({ favProgram: [{ id: 42, name: '专辑' }], favRadio: [{ id: 42, name: '电台' }] }))
      .mockResolvedValueOnce(Response.json({ errcode: 401 }))
    const fetch = vi.fn<typeof globalThis.fetch>()
    const ctx = { ...context(fetch), page, sessionFetch, actor: 'fixture-account' }
    await expect(reader('蜻蜓FM', 'F6')(ctx)).resolves.toEqual([
      { id: 'history:channels:42:56', title: '已听节目', url: 'https://www.qtfm.cn/channels/42/programs/56/', summary: '收听历史 · 专辑' },
      { id: 'history:radios:42', title: '电台', url: 'https://www.qtfm.cn/radios/42/', summary: '收听历史' },
      { id: 'channels:42', title: '专辑', url: 'https://www.qtfm.cn/channels/42/' },
      { id: 'radios:42', title: '电台', url: 'https://www.qtfm.cn/radios/42/' },
    ])
    await expect(reader('蜻蜓FM', 'F6')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).not.toHaveBeenCalled()
    expect(sessionFetch.mock.calls.map(([input]) => new URL(requestUrl(input)).pathname)).toEqual([
      '/www/listenhistory', '/www/favchannel', '/www/listenhistory',
    ])
    for (const [input] of sessionFetch.mock.calls) {
      const url = new URL(requestUrl(input))
      expect(url.origin).toBe('https://webbff.qtfm.cn')
      expect(url.searchParams.get('qingting_id')).toBe('fixture-account')
      expect(url.searchParams.get('access_token')).toBe('fixture-token')
    }
  })

  it('discards both reads when the retained account changes or history is malformed', async () => {
    const account = { qingting_id: 'fixture-account', access_token: 'fixture-token' }
    const page = feedPageFixture({ evaluate: vi.fn()
      .mockResolvedValueOnce(account)
      .mockResolvedValueOnce({ ...account, qingting_id: 'other-account' })
      .mockResolvedValueOnce(account) })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({ favProgram: [] }))
      .mockResolvedValueOnce(Response.json([{ cid: 42, ctype: 2, cname: 'unknown type' }]))
    const ctx = { ...context(vi.fn<typeof globalThis.fetch>()), page, sessionFetch, actor: 'fixture-account' }
    await expect(reader('蜻蜓FM', 'F6')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(reader('蜻蜓FM', 'F6')(ctx)).rejects.toThrow('invalid listening history entry')
  })
})

describe('Xiaoyuzhou retained sessions', () => {
  const first = { pid: '1'.repeat(24), title: '第一档节目' }
  const second = { pid: '2'.repeat(24), title: '第二档节目' }

  it('collects only the account recommendation module and classifies expired login', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ type: 'DISCOVERY_COLLECTION', data: [
        { moduleType: 'EDITOR_PICKED', targetType: 'PODCAST', target: [{ podcast: second }] },
        { moduleType: 'HPR_MULTI_RECALL', targetType: 'PODCAST', target: [{ podcast: first }] },
      ] }] }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    const fetch = vi.fn<typeof globalThis.fetch>()
    const ctx = { ...context(fetch), sessionFetch }
    await expect(reader('小宇宙', 'F1')(ctx)).resolves.toEqual([
      { id: first.pid, title: first.title, url: `https://www.xiaoyuzhoufm.com/podcast/${first.pid}` },
    ])
    await expect(reader('小宇宙', 'F1')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const headers: unknown = expect.objectContaining({ 'x-jike-allow-app-token-in-cookie': 'true' })
    expect(sessionFetch).toHaveBeenCalledWith('https://api.xiaoyuzhoufm.com/v1/discovery-feed/list', expect.objectContaining({ headers }))
    expect(fetch).not.toHaveBeenCalled()
  })

  it('replays the exact subscription continuation object and keeps the first occurrence', async () => {
    const cursor = { skip: 20, opaque: 'test-opaque-cursor' }
    const eid = '4'.repeat(24)
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: [first], loadMoreKey: cursor }))
      .mockResolvedValueOnce(Response.json({ data: [{ ...first, title: '重复记录' }, second] }))
      .mockResolvedValueOnce(Response.json({ data: [{ pid: first.pid, eid, title: '订阅节目新一集' }] }))
      .mockResolvedValueOnce(Response.json({ data: [] }))
    const ctx = { ...context(vi.fn<typeof globalThis.fetch>()), sessionFetch }
    await expect(reader('小宇宙', 'F2')(ctx)).resolves.toMatchObject([{ id: eid, title: '订阅节目新一集', summary: first.title }])
    expect(sessionFetch.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({
      limit: '20', sortOrder: 'desc', sortBy: 'subscribedAt', loadMoreKey: cursor,
    }))
    expect(sessionFetch.mock.calls[2]?.[1]?.body).toBe(JSON.stringify({ pid: first.pid, order: 'desc', limit: '3' }))
  })

  it('keeps the same episode in separate platform charts', async () => {
    const eid = '3'.repeat(24)
    const sessionFetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input) => {
      const category = new URL(requestUrl(input)).searchParams.get('category')
      return Response.json({ data: { category, publishDate: '2026-11-06T00:00:00Z', items: [{ item: { eid, title: '单集' } }] } })
    })
    const ctx = { ...context(vi.fn<typeof globalThis.fetch>()), sessionFetch }
    await expect(reader('小宇宙', 'F4')(ctx)).resolves.toMatchObject([
      { id: `HOT_EPISODES_IN_24_HOURS:${eid}`, summary: '最热榜 #1 · 2026-11-06' },
      { id: `SKYROCKET_EPISODES:${eid}`, summary: '锋芒榜 #1 · 2026-11-06' },
      { id: `NEW_STAR_EPISODES:${eid}`, summary: '新星榜 #1 · 2026-11-06' },
    ])
  })

  it('reads selected podcast episodes and both library subsets from the same retained session', async () => {
    const episode = { pid: first.pid, eid: '5'.repeat(24), title: '节目单集', pubDate: '2024-03-01T00:00:00Z' }
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: [episode] }))
      .mockResolvedValueOnce(Response.json({ data: [{ episode }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ eid: episode.eid, playedAt: '2026-11-05T00:00:00Z' }] }))
      .mockResolvedValueOnce(Response.json({ data: [episode] }))
    const fetch = vi.fn<typeof globalThis.fetch>()
    await expect(reader('小宇宙', 'F5')({ ...context(fetch, first.pid), sessionFetch })).resolves.toMatchObject([
      { id: episode.eid, title: episode.title },
    ])
    await expect(reader('小宇宙', 'F6')({ ...context(fetch), sessionFetch })).resolves.toMatchObject([
      { id: `played:${episode.eid}`, summary: '收听历史', publishedAt: '2026-11-05T00:00:00.000Z' },
      { id: `favorite:${episode.eid}`, summary: '收藏', publishedAt: '2024-03-01T00:00:00.000Z' },
    ])
    expect(fetch).not.toHaveBeenCalled()
    expect(sessionFetch.mock.calls.map(([url]) => new URL(requestUrl(url)).pathname)).toEqual([
      '/v1/episode/list', '/v1/episode-played/list-history', '/v1/playback-progress/list', '/v1/favorite/list',
    ])
  })
})

describe('community and music discovery', () => {
  it('reads Haoyou game search results and the selected game introduction', async () => {
    const url = 'https://www.3839.com/a/55.htm'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ result: '<li><a href="//www.3839.com/a/55.htm"><span class="sp-name">游戏 &amp; 续作</span></a></li>' }))
      .mockResolvedValueOnce(new Response('<title>游戏下载_好游快爆</title><script>var p={\'game_id\':55,};</script>' +
        '<div class="game-intro js_text"><div>介绍</div></div><div class="game-dev"></div>'))
    await expect(reader('好游快爆', 'search')(context(fetch, '游戏'))).resolves.toEqual([{ id: '55', title: '游戏 & 续作', url }])
    expect(formBody(fetch.mock.calls[0]?.[1]?.body)).toContain('word=')
    await expect(reader('好游快爆', 'detail')(context(fetch, url))).resolves.toEqual([{ id: '55', title: '游戏', url, content: '<div>介绍</div>' }])
  })

  it('reads Kuro topics, searches posts, and opens the exact public detail', async () => {
    const row = { gameId: 3, topicId: '42', topicName: '热门话题', remark: '话题简介' }
    const postId = '1498489556994420736'
    const post = { id: postId, title: '帖子标题', summary: '帖子摘要', url: `https://www.kurobbs.com/mc/post/${postId}` }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 200, data: [row] }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: [row] }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { post: { postList: [
        { gameId: 3, postId, postTitle: post.title, postContent: '<em>帖子</em>摘要' },
      ] } } }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: row }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { postDetail: {
        id: postId, gameId: 3, postTitle: post.title, postNewH5Content: '<p>帖子正文</p>',
      } } }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { postDetail: {
        id: postId, gameId: 2, postTitle: post.title, postNewH5Content: '<p>错误版块</p>',
      } } }))
    const item = { id: '42', title: '热门话题', summary: '话题简介', url: 'https://www.kurobbs.com/mc/topic/42' }
    await expect(reader('库街区', 'F4')(context(fetch))).resolves.toEqual([item])
    await expect(reader('库街区', 'search')(context(fetch, '热门'))).resolves.toEqual([item, post])
    await expect(reader('库街区', 'detail')(context(fetch, item.url))).resolves.toEqual([{ ...item, content: '话题简介' }])
    await expect(reader('库街区', 'detail')(context(fetch, post.url))).resolves.toEqual([
      { id: postId, title: post.title, url: post.url, content: '<p>帖子正文</p>' },
    ])
    await expect(reader('库街区', 'detail')(context(fetch, post.url))).rejects.toThrow('different post')
    expect(fetch.mock.calls.map(([url]) => new URL(requestUrl(url)).pathname)).toEqual([
      '/forum/app/topic/hotlist', '/forum/app/topic/searchTopic', '/forum/search/v2/join', '/forum/app/topic/detail',
      '/forum/getPostDetail', '/forum/getPostDetail',
    ])
    expect(new Headers(fetch.mock.calls[2]?.[1]?.headers).get('devcode')).toMatch(/^[a-f0-9]{32}$/)
  })

  it('reads Kuro’s signed-in following stream and recognizes invalid login', async () => {
    const device = 'a'.repeat(32)
    const page = feedPageFixture({ evaluate: vi.fn().mockResolvedValue({ token: 'fixture-token', device, distinct: device }) })
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 200, data: { dynamic: [
        { gameId: 3, postId: '1498489556994420736', postTitle: '关注动态', postContent: '文章摘要' },
      ] } }))
      .mockResolvedValueOnce(Response.json({ code: 220 }))
    const fetch = vi.fn<typeof globalThis.fetch>()
    const ctx = { ...context(fetch), page, sessionFetch }
    await expect(reader('库街区', 'F2')(ctx)).resolves.toMatchObject([
      { id: '1498489556994420736', title: '关注动态', url: 'https://www.kurobbs.com/mc/post/1498489556994420736' },
    ])
    await expect(reader('库街区', 'F2')(ctx)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(fetch).not.toHaveBeenCalled()
    expect(new Headers(sessionFetch.mock.calls[0]?.[1]?.headers).get('devcode')).toBe(device)
  })

  it('reads the default Kuro recommendation boards and keeps their games separate', async () => {
    const first = { postId: '1498489556994420736', gameId: 3, postTitle: '鸣潮推荐' }
    const second = { postId: '1498489556994420737', gameId: 2, postTitle: '战双推荐' }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ code: 200, data: { postList: [first, second], topList: [] } }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { postList: [second], topList: [] } }))
    await expect(reader('库街区', 'F1')(context(fetch))).resolves.toEqual([
      { id: first.postId, title: first.postTitle, url: `https://www.kurobbs.com/mc/post/${first.postId}` },
      { id: second.postId, title: second.postTitle, url: `https://www.kurobbs.com/pns/post/${second.postId}` },
    ])
    expect(fetch.mock.calls.map(([, init]) => new URLSearchParams(formBody(init?.body)).get('forumId'))).toEqual(['9', '2'])
  })

  it('collects Bangumi blogs and user timeline events in date order without mixing their IDs', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: 1, title: '日志', createdAt: 1680000000 }] }))
      .mockResolvedValueOnce(Response.json([{ id: 1, cat: 5, type: 1, memo: { status: { tsukkomi: '吐槽' } }, createdAt: 1700000000 }]))
    const result = await reader('Bangumi番组计划', 'F5')(context(fetch, 'account'))
    expect(result).toMatchObject([{ id: 'timeline:1', content: '吐槽' }, { id: 'blog:1', title: '日志' }])
    expect(fetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      'https://next.bgm.tv/p1/users/account/blogs?limit=20',
      'https://next.bgm.tv/p1/users/account/timeline?limit=20',
    ])
  })

  it('limits Bangumi following updates to the account’s outward friend relationships', async () => {
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ total: 1, data: [{ user: { id: 4, username: 'friend' } }] }))
      .mockResolvedValueOnce(Response.json([
        { id: 5, uid: 4, cat: 5, type: 1, memo: { status: { tsukkomi: '好友动态' } }, createdAt: 1700000000 },
        { id: 6, uid: 3, cat: 5, type: 1, memo: { status: { tsukkomi: '无关用户' } }, createdAt: 1700000000 },
      ]))
      .mockResolvedValueOnce(Response.json({ total: 0, data: [] }))
    const ctx = { ...context(vi.fn<typeof globalThis.fetch>()), sessionFetch }
    await expect(reader('Bangumi番组计划', 'F2')(ctx)).resolves.toMatchObject([
      { id: 'timeline:5', title: '好友动态', url: 'https://bangumi.tv/user/friend/timeline/status/5' },
    ])
    await expect(reader('Bangumi番组计划', 'F2')(ctx)).resolves.toEqual([])
    expect(sessionFetch).toHaveBeenCalledTimes(3)
    expect(requestUrl(sessionFetch.mock.calls[1]?.[0])).toContain('mode=friends')
  })

  it('keeps provider-scoped updates by older friends and excludes the account’s own events', async () => {
    const friends = { total: 301, data: Array.from({ length: 100 }, (_, index) => ({
      user: { id: index + 1, username: `friend${index + 1}` },
    })) }
    const event = { cat: 5, type: 1, memo: { status: { tsukkomi: '好友动态' } }, createdAt: 1700000000 }
    const timeline = [
      { ...event, id: 7, uid: 400, user: { id: 400, username: 'earlierfriend' } },
      { ...event, id: 6, uid: 401, user: { id: 401, username: 'me' } },
    ]
    const sessionFetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(friends)).mockResolvedValueOnce(Response.json({ id: 401 }))
      .mockResolvedValueOnce(Response.json(timeline)).mockResolvedValueOnce(Response.json({ total: 301, data: friends.data.slice(0, 1) }))
      .mockResolvedValueOnce(Response.json(friends)).mockResolvedValueOnce(Response.json({ id: 401 }))
      .mockResolvedValueOnce(Response.json(timeline)).mockResolvedValueOnce(Response.json({ total: 0, data: [] }))
    const args = { ...context(vi.fn<typeof globalThis.fetch>()), sessionFetch }
    await expect(reader('Bangumi番组计划', 'F2')(args)).resolves.toMatchObject([
      { id: 'timeline:7', url: 'https://bangumi.tv/user/earlierfriend/timeline/status/7' },
    ])
    expect(sessionFetch.mock.calls.slice(0, 4).map(([url]) => requestUrl(url))).toEqual([
      'https://next.bgm.tv/p1/friends?limit=100&offset=0', 'https://next.bgm.tv/p1/me',
      'https://next.bgm.tv/p1/timeline?mode=friends&limit=20', 'https://next.bgm.tv/p1/friends?limit=1&offset=0',
    ])
    await expect(reader('Bangumi番组计划', 'F2')(args)).rejects.toThrow('friends changed during the timeline read')
  })

  it('parses TapTap game search and detail without turning service failures into empty results', async () => {
    const app = { id: 42, title: '游戏', description: { text: '介绍<br/>继续' } }
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, data: { list: [app] } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { app } }))
      .mockResolvedValueOnce(Response.json({ success: false, data: { error: 'invalid_xua' } }))
    const item = { id: '42', title: '游戏', url: 'https://www.taptap.cn/app/42' }
    await expect(reader('TapTap', 'search')(context(fetch, '游戏'))).resolves.toEqual([item])
    await expect(reader('TapTap', 'detail')(context(fetch, '42'))).resolves.toEqual([{ ...item, content: '介绍<br/>继续' }])
    await expect(reader('TapTap', 'search')(context(fetch, '游戏'))).rejects.toThrow('TapTap rejected the request')
  })

  it('keeps the Kugou ID when opening the exact search track metadata', async () => {
    const hash = 'A'.repeat(32)
    const track = { mixsongid: 123, encode_album_audio_id: '1ab8q', song_name: '歌曲', author_name: '歌手',
      timelength: 102900, play_url: 'https://test.invalid/private-audio' }
    const trackPage = (data: object) => new Response(`<script>var dataFromSmarty = [${JSON.stringify(data)}],// current track
      playType = "search_single";</script><p class="albumName fl"><a>专辑 A &amp; B</a></p>`)
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      status: 1, error_code: 0, data: { lists: [{ MixSongID: '123', EMixSongID: '1ab8q', SongName: '歌曲', FileHash: hash, AlbumID: '33',
        SingerName: '歌手', AudioCdn: 'https://test.invalid/private-audio', PublishDate: '2025-01-01' }] },
    })).mockResolvedValueOnce(trackPage(track)).mockResolvedValueOnce(trackPage({ ...track, encode_album_audio_id: 'other' }))
    const item = { id: '123', title: '歌曲', url: 'https://www.kugou.com/mixsong/1ab8q.html' }
    await expect(reader('酷狗音乐', 'search')(context(fetch, '歌手'))).resolves.toEqual([
      { ...item, summary: '歌手', publishedAt: '2025-01-01T00:00:00.000Z' },
    ])
    expect(new URL(requestUrl(fetch.mock.calls[0]?.[0])).searchParams.get('appid')).toBe('1014')
    await expect(reader('酷狗音乐', 'detail')(context(fetch, item.url))).resolves.toEqual([
      { ...item, summary: '歌手：歌手\n专辑：专辑 A & B\n时长：103 秒' },
    ])
    await expect(reader('酷狗音乐', 'detail')(context(fetch, item.url))).rejects.toThrow('different track')
  })

  it('reads the public artist metadata for earlier Kugou hash links', async () => {
    const hash = 'A'.repeat(32)
    const metadata = { hash, album_audio_id: 123, albumid: 33, songName: '歌曲', author_name: '歌手', status: 0,
      url: 'https://test.invalid/private-audio' }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(metadata))
      .mockResolvedValueOnce(Response.json({ ...metadata, albumid: 34 }))
    const url = `https://www.kugou.com/song/#hash=${hash}&album_id=33`
    await expect(reader('酷狗音乐', 'detail')(context(fetch, url))).resolves.toEqual([
      { id: '123', title: '歌曲', url, summary: '歌手：歌手' },
    ])
    await expect(reader('酷狗音乐', 'detail')(context(fetch, url))).rejects.toThrow('different track')
  })
})
