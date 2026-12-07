import { runInNewContext } from 'node:vm'
import type { IPage } from '@jackwener/opencli/types'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { describe, expect, it, vi } from 'vitest'
import { runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { batch01Feeds } from '../../src/feed-sources/batch-01.ts'
import { wave4D01Feeds } from '../../src/feed-sources/wave4/d01.ts'
import { wave4D01DetailRoutes, wave4D01SearchRoutes } from '../../../../packages/workspace/feed-collector/src/platform-batches/wave4/d01.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function requestBody(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected a text request body')
  return value
}

function reader(sourceName: string, flow: 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6') {
  const command = wave4D01Feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (command?.driver !== 'local') throw new Error('Missing source reader')
  return command.read
}

function capturedPage(value: unknown, url: string, method = 'POST', contentType = 'application/json'): IPage {
  const evaluate = vi.fn().mockResolvedValue(false) as IPage['evaluate']
  const page: Partial<IPage> = {
    goto: vi.fn(async () => {}),
    evaluate,
    startNetworkCapture: async () => true,
    readNetworkCapture: async () => [{
      captureComplete: true, method, url, responseStatus: 200,
      responseContentType: contentType, responseBodyTruncated: false, responsePreview: JSON.stringify(value),
    }],
    sleep: async () => {},
  }
  return page as IPage
}

function evaluatedPage(value: unknown): IPage {
  const page: Partial<IPage> = {
    goto: vi.fn(async () => {}),
    wait: vi.fn(async () => {}),
    evaluate: vi.fn().mockResolvedValue(value) as IPage['evaluate'],
  }
  return page as IPage
}

const account = { result: 0, info: { userId: 1000 } }
const video = { caption: 'Sample video', resourceId: 172, videoId: '771', resourceType: 2, createTime: 1618723279102 }

describe('Chinese web feed adapters', () => {
  it('keeps the Baijiahao articles from Baidu’s recommendation tab in site order', async () => {
    const page = evaluatedPage(undefined)
    page.sleep = vi.fn(async () => {})
    const evaluate = vi.fn()
    for (let attempt = 0; attempt < 8; attempt++) evaluate.mockResolvedValueOnce({ status: 'pending' })
    page.evaluate = evaluate.mockResolvedValueOnce({
      status: 'ready',
      cards: [
        { url: 'https://mbd.baidu.com/newspage/data/landingshare', title: 'External news' },
        { url: 'http://baijiahao.baidu.com/s?id=1880477981871933381', title: ' First   title ' },
        { url: 'https://baijiahao.baidu.com/s?id=1880477981871933381&track=guest', title: 'Duplicate' },
        { url: 'https://baijiahao.baidu.com/s?id=123&id=456', title: 'Ambiguous article' },
        { url: 'https://baijiahao.baidu.com.evil.example/s?id=123', title: 'Lookalike' },
        { url: 'https://baijiahao.baidu.com/u?app_id=123', title: 'Publisher profile' },
        { url: 'https://baijiahao.baidu.com/s?id=1880558853464311444', title: 'Second title' },
      ],
    }) as IPage['evaluate']
    const read = reader('百度百家号', 'F1')
    await expect(read({ page, args: {}, fetch })).resolves.toEqual([
      { id: '1880477981871933381', title: 'First title', url: 'https://baijiahao.baidu.com/s?id=1880477981871933381' },
      { id: '1880558853464311444', title: 'Second title', url: 'https://baijiahao.baidu.com/s?id=1880558853464311444' },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledExactlyOnceWith('https://m.baidu.com/')
    await expect(read({ page: evaluatedPage({ status: 'different-page' }), args: {}, fetch }))
      .rejects.toThrow('Baidu did not open the recommendation homepage')
    await expect(read({ page: evaluatedPage({ status: 'ready', cards: [] }), args: {}, fetch }))
      .rejects.toThrow('no verified Baijiahao articles')
  })

  it('preserves Bilibili’s anonymous popular-video order and rejects anti-abuse results', async () => {
    const command = batch01Feeds.find(source => source.sourceName === 'Bilibili')?.commands.F4
    if (command?.driver !== 'local') throw new Error('Missing Bilibili reader')
    expect(command.authentication).toBe('anonymous')
    const url = 'https://api.bilibili.com/x/web-interface/popular?ps=20&pn=1'
    const page = capturedPage({ code: 0, data: { list: [
      { bvid: 'BV19b411D7FA', title: 'First', pubdate: 1717000000 }, { bvid: 'BV19b411D7FB', title: 'Second' },
    ] } }, url, 'GET')
    await expect(command.read({ page, args: {}, fetch })).resolves.toMatchObject([
      { id: 'BV19b411D7FA', title: 'First', url: 'https://www.bilibili.com/video/BV19b411D7FA', publishedAt: '2024-05-29T16:26:40.000Z' },
      { id: 'BV19b411D7FB', title: 'Second' },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://www.bilibili.com/v/popular/all')
    const blocked = capturedPage({ code: -352, data: { list: [] } }, url, 'GET')
    await expect(command.read({ page: blocked, args: {}, fetch })).rejects.toThrow('rejected the popular videos request')
  })

  it('reads actual Weibo favorites for the connected account and rejects an account change', async () => {
    const command = batch01Feeds.find(source => source.sourceName === '微博')?.commands.F6
    if (command?.driver !== 'local') throw new Error('Missing Weibo reader')
    const actor = { ok: 1, data: { uid: '501' } }
    const favorites = { ok: 1, data: [{
      mblogid: 'Sample5', user: { idstr: '502' }, text_raw: 'Saved post', created_at: 'Wed May 29 16:26:40 +0000 2024',
    }] }
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(actor)).mockResolvedValueOnce(Response.json(favorites)).mockResolvedValueOnce(Response
        .json(actor))
    await expect(command.read({ page: null, args: {}, fetch, sessionFetch })).resolves.toEqual([{
      id: 'Sample5', title: 'Saved post', url: 'https://weibo.com/502/Sample5', summary: 'Saved post',
      publishedAt: '2024-05-29T16:26:40.000Z',
    }])
    expect(requestUrl(sessionFetch.mock.calls[1]![0])).toBe('https://weibo.com/ajax/favorites/all_fav?uid=501&page=1')
    sessionFetch.mockResolvedValueOnce(Response.json(actor)).mockResolvedValueOnce(Response.json(favorites))
      .mockResolvedValueOnce(Response.json({ ok: 1, data: { uid: '503' } }))
    await expect(command.read({ page: null, args: {}, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads Zhihu following moments without treating recommendations or sign-in as a feed', async () => {
    const url = 'https://www.zhihu.com/api/v3/moments?desktop=true'
    const answer = { type: 'answer', id: 54, question: { id: 53, title: 'Followed answer' }, excerpt: 'Summary' }
    const moment = { type: 'feed', updated_time: 1717000000, target: answer }
    const page = capturedPage({ data: [
      { type: 'feed_group', feeds: [moment] }, { type: 'feed_advert', target: answer }, moment,
    ], paging: { is_end: false } }, url, 'GET')
    const read = reader('知乎', 'F2')
    await expect(read({ page, args: {}, fetch })).resolves.toEqual([{
      id: 'answer:54', title: 'Followed answer', url: 'https://www.zhihu.com/question/53/answer/54',
      publishedAt: '2024-05-29T16:26:40.000Z', summary: 'Summary',
    }])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://www.zhihu.com/follow')
    const recommendation = capturedPage({ data: [moment], paging: { is_end: true } },
      'https://www.zhihu.com/api/v4/web_moments?feed_type=recommend', 'GET')
    await expect(read({ page: recommendation, args: {}, fetch })).rejects.toThrow('did not return the requested feed')
    const broken = capturedPage({ data: [], paging: { is_end: false } }, url, 'GET')
    await expect(read({ page: broken, args: {}, fetch })).rejects.toThrow('Invalid Zhihu following page')
    const guest = capturedPage({ data: [], paging: { is_end: true } }, url, 'GET')
    guest.evaluate = vi.fn().mockResolvedValue(true) as IPage['evaluate']
    await expect(read({ page: guest, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('keeps the order and exact large IDs of Zhihu hot questions', async () => {
    const sessionFetch = vi.fn<typeof fetch>(async () => new Response(
      '{"data":[{"target":{"id":10000000000000001,"title":"First"},"detail_text":"123 万热度"},{"target":{"id":53,"title":"Second"}}]}',
    ))
    const read = reader('知乎', 'F4')
    await expect(read({ page: null, args: {}, fetch, sessionFetch })).resolves.toMatchObject([
      { id: '10000000000000001', url: 'https://www.zhihu.com/question/10000000000000001', summary: '123 万热度' },
      { id: '53', title: 'Second' },
    ])
    sessionFetch.mockResolvedValueOnce(Response.json({ error: { code: 101 } }, { status: 401 }))
    await expect(read({ page: null, args: {}, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('merges the connected Zhihu account’s reading history and actual saved entries', async () => {
    const actor = Response.json({ url_token: 'my-user' })
    const list = (data: readonly object[]) => Response.json({ data, paging: { is_end: true } })
    const viewed = (content_type: string, content_token: string, title: string, url: string) => ({
      data: { header: { title }, action: { url }, extra: { content_type, content_token, read_time: 1717000000 } },
    })
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(actor.clone())
      .mockResolvedValueOnce(list([
        viewed('answer', '301', 'Viewed answer', 'https://www.zhihu.com/question/300/answer/301'),
        viewed('article', '501', 'Also saved', 'https://zhuanlan.zhihu.com/p/501'),
        viewed('profile', '700', 'Profile', 'https://www.zhihu.com/people/my-user'),
      ]))
      .mockResolvedValueOnce(list([{ id: 100 }, { id: 101 }, { id: 102 }]))
      .mockResolvedValueOnce(list([{ content: { type: 'article', id: 501, title: 'Saved article' } }]))
      .mockResolvedValueOnce(list([{ content: { type: 'question', id: 502, title: 'Saved question' } }]))
      .mockResolvedValueOnce(list([]))
      .mockResolvedValueOnce(actor.clone())
    const read = reader('知乎', 'F6')
    await expect(read({ page: null, args: {}, fetch, sessionFetch })).resolves.toMatchObject([
      { id: 'answer:301', url: 'https://www.zhihu.com/question/300/answer/301' },
      { id: 'article:501', title: 'Saved article', url: 'https://zhuanlan.zhihu.com/p/501' },
      { id: 'question:502', url: 'https://www.zhihu.com/question/502' },
    ])
    expect(requestUrl(sessionFetch.mock.calls[1]![0])).toBe('https://www.zhihu.com/api/v4/unify-consumption/read_history?offset=0&limit=10')
    expect(requestUrl(sessionFetch.mock.calls[2]![0])).toContain('/people/my-user/collections?')
    expect(requestUrl(sessionFetch.mock.calls[3]![0])).toContain('/collections/100/items?')
    expect(requestUrl(sessionFetch.mock.calls[4]![0])).toContain('/collections/101/items?')
    expect(sessionFetch).toHaveBeenCalledTimes(wave4D01Feeds.find(source => source.sourceName === '知乎')?.commands.F6?.maxRequests ?? 0)
    sessionFetch.mockResolvedValueOnce(actor.clone()).mockResolvedValueOnce(list([]))
      .mockResolvedValueOnce(list([]))
      .mockResolvedValueOnce(Response.json({ url_token: 'changed-user' }))
    await expect(read({ page: null, args: {}, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(actor.clone()).mockResolvedValueOnce(list([
      viewed('answer', '301', 'Other link', 'https://www.zhihu.com/question/300/answer/302'),
    ]))
    await expect(read({ page: null, args: {}, fetch, sessionFetch })).rejects.toThrow('Invalid Zhihu reading history entries')
  })

  it('reads the selected Douyin creator and emits canonical posts newest first', async () => {
    const id = 'MS4wLjABAAAAfixture9'
    const url = 'https://www.douyin.com/aweme/v1/web/aweme/post/?max_cursor=0&sec_user_id=' + id
    const video = { aweme_id: '7360000000000000001', create_time: 1717000000, desc: 'Creator video', author: { sec_uid: id } }
    const note = { ...video, aweme_id: '7360000000000000002', create_time: 1717000001, aweme_type: 68, desc: 'Creator note' }
    const page = capturedPage({ status_code: 0, aweme_list: [video, note] }, url, 'GET')
    const read = reader('抖音', 'F5')
    await expect(read({ page, args: { sec_uid: id }, fetch })).resolves.toMatchObject([
      { id: note.aweme_id, url: 'https://www.douyin.com/note/' + note.aweme_id },
      { id: video.aweme_id, url: 'https://www.douyin.com/video/' + video.aweme_id, publishedAt: '2024-05-29T16:26:40.000Z' },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://www.douyin.com/user/' + id)
    const different = capturedPage({ status_code: 0, aweme_list: [{ ...video, author: { sec_uid: id + '_' } }] }, url, 'GET')
    await expect(read({ page: different, args: { sec_uid: id }, fetch })).rejects.toThrow('different creator')
    const empty = capturedPage({ status_code: 0, aweme_list: [] }, url, 'GET')
    await expect(read({ page: empty, args: { sec_uid: id }, fetch })).rejects.toThrow('did not return readable creator posts')
  })

  it('matches the selected Kuaishou creator request and reads the exact video caption', async () => {
    const photo = { id: '3xfixture12345', caption: 'Kuaishou caption', timestamp: 1717000000000 }
    const body = (creator: string) => ({
      method: 'POST', url: 'https://www.kuaishou.com/rest/v/profile/feed', captureComplete: true,
      requestBodyTruncated: false, requestBodyPreview: JSON.stringify({ user_id: creator, pcursor: '', page: 'profile' }),
      responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
      responsePreview: JSON.stringify({ result: 1, feeds: [{ photo }] }),
    })
    const page = capturedPage({}, 'https://www.kuaishou.com/rest/v/profile/feed')
    page.readNetworkCapture = vi.fn().mockResolvedValueOnce([body('another-user'), body('creator-01')])
    await expect(reader('快手', 'F5')({ page, args: { creator: 'creator-01' }, fetch })).resolves.toMatchObject([
      { id: photo.id, url: 'https://www.kuaishou.com/short-video/' + photo.id },
    ])
    const wrong = capturedPage({}, 'https://www.kuaishou.com/rest/v/profile/feed')
    wrong.readNetworkCapture = vi.fn().mockResolvedValue([body('another-user')])
    await expect(reader('快手', 'F5')({ page: wrong, args: { creator: 'creator-01' }, fetch })).rejects.toThrow('did not return the requested feed')

    const detail = wave4D01Feeds.find(source => source.sourceName === '快手')?.detail?.command
    if (detail?.driver !== 'local') throw new Error('Missing Kuaishou detail')
    const payload = (value: object | null) => Response.json({ data: { visionVideoDetail: { photo: value } } })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(payload(photo))
      .mockResolvedValueOnce(payload({ ...photo, id: 'another-video' })).mockResolvedValueOnce(payload(null))
    const read = () => detail.read({ page: null, args: { photo: photo.id }, fetch, sessionFetch })
    await expect(read()).resolves.toMatchObject([{ id: photo.id, content: photo.caption, publishedAt: '2024-05-29T16:26:40.000Z' }])
    const [url, init] = sessionFetch.mock.calls[0]!
    expect(url).toBe('https://www.kuaishou.com/graphql')
    expect(JSON.parse(requestBody(init?.body))).toMatchObject({ operationName: 'visionVideoDetail', variables: { photoId: photo.id, page: 'search' } })
    await expect(read()).rejects.toThrow('selected video caption')
    await expect(read()).rejects.toThrow('selected video caption')
  })

  it('requires a current AcFun account even when the anonymous following route returns an empty list', async () => {
    const sessionFetch = vi.fn<typeof fetch>(async () => Response.json({ result: -401 }))
    await expect(reader('AcFun', 'F2')({ page: null, args: {}, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledOnce()
    expect(requestUrl(sessionFetch.mock.calls[0]![0])).toContain('/user/personalInfo')
  })

  it('combines Xiaohongshu saved and viewed notes only for the verified account', async () => {
    const userId = '0123456789abcdef01234567'
    const noteId = '0123456789abcdef01234568'
    const viewedId = '0123456789abcdef01234569'
    const api = 'https://edith.xiaohongshu.com'
    const identity = api + '/api/sns/web/v2/user/me'
    const collection = api + '/api/sns/web/v2/note/collect/page?user_id=' + userId + '&cursor='
    const history = api + '/api/sns/web/v1/common/dual_feed?scene=browse_history&cursor_score=&note_index=0'
    const response = (url: string, data: object) => ({
      url, method: 'GET', captureComplete: true, responseStatus: 200,
      responseContentType: 'application/json', responseBodyTruncated: false,
      responsePreview: JSON.stringify({ success: true, code: 0, data }),
    })
    const profile = response(identity, { user_id: userId, guest: false })
    const saved = response(collection, { has_more: false, notes: [
      { note_id: noteId, display_title: 'Saved note', xsec_token: 'fixture-token' },
    ] })
    const viewed = response(history, { has_no_more: true, data: [
      { id: noteId, xsec_token: 'history-token', title: 'Also saved' },
      { id: viewedId, xsec_token: 'viewed-token', note_card: { display_title: 'Viewed note' } },
    ] })
    const page = capturedPage({}, identity)
    page.readNetworkCapture = vi.fn().mockResolvedValueOnce([profile]).mockResolvedValueOnce([saved])
      .mockResolvedValueOnce([response(history.replace('browse_history', 'browse_history_search'), { data: [] }), viewed])
      .mockResolvedValueOnce([profile])
    const read = reader('小红书', 'F6')
    await expect(read({ page, args: {}, fetch })).resolves.toEqual([
      { id: noteId, title: 'Saved note', url: 'https://www.xiaohongshu.com/explore/' + noteId + '?xsec_token=fixture-token&xsec_source=pc_user' },
      { id: viewedId, title: 'Viewed note', url: 'https://www.xiaohongshu.com/explore/' + viewedId + '?xsec_token=viewed-token&xsec_source=pc_history' },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenNthCalledWith(2, 'https://www.xiaohongshu.com/user/profile/' + userId + '?tab=fav&subTab=note')
    expect(vi.spyOn(page, 'goto')).toHaveBeenNthCalledWith(3, 'https://www.xiaohongshu.com/user/profile/' + userId + '?tab=browseHistory')
    const changed = capturedPage({}, identity)
    changed.readNetworkCapture = vi.fn().mockResolvedValueOnce([profile]).mockResolvedValueOnce([saved]).mockResolvedValueOnce([viewed])
      .mockResolvedValueOnce([response(identity, { user_id: noteId, guest: false })])
    await expect(read({ page: changed, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const unavailable = (missingTab: boolean) => {
      const page = capturedPage({}, identity)
      page.evaluate = vi.fn().mockResolvedValue(missingTab) as IPage['evaluate']
      const batches = [[profile], [saved], ...Array.from({ length: 40 }, () => []), [profile]]
      page.readNetworkCapture = vi.fn(async () => batches.shift() ?? [])
      return page
    }
    await expect(read({ page: unavailable(true), args: {}, fetch })).resolves.toMatchObject([{ id: noteId }])
    await expect(read({ page: unavailable(false), args: {}, fetch })).rejects.toThrow('did not return the requested feed')
    const guest = capturedPage({}, identity)
    guest.readNetworkCapture = vi.fn().mockResolvedValueOnce([response(identity, { user_id: userId, guest: true })])
    await expect(read({ page: guest, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)

    const detail = wave4D01Feeds.find(source => source.sourceName === '小红书')?.detail?.command
    if (detail?.driver !== 'local') throw new Error('Missing Xiaohongshu note reader')
    const detailPage = evaluatedPage(false)
    detailPage.evaluate = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce({
      title: 'Viewed note', content: 'Note text',
    }) as IPage['evaluate']
    const note = 'https://www.xiaohongshu.com/explore/' + viewedId + '?xsec_token=viewed-token&xsec_source=pc_history'
    await expect(detail.read({ page: detailPage, args: { note }, fetch })).resolves.toMatchObject([{ id: viewedId, content: 'Note text' }])
    expect(vi.spyOn(detailPage, 'goto')).toHaveBeenCalledWith(note)
  })

  it('retains Xiaohongshu published notes only for the requested creator', async () => {
    const id = '0123456789abcdef01234567'
    const noteId = '0123456789abcdef01234568'
    const url = 'https://edith.xiaohongshu.com/api/sns/web/v1/user_posted?cursor=&user_id=' + id
    const note = { note_id: noteId, display_title: 'Published note', xsec_token: 'fixture-token', user: { user_id: id } }
    const payload = (notes: readonly object[]) => ({ success: true, code: 0, data: { notes, has_more: false } })
    const read = reader('小红书', 'F5')
    const page = capturedPage(payload([note]), url, 'GET')
    await expect(read({ page, args: { id }, fetch })).resolves.toEqual([{
      id: noteId, title: 'Published note',
      url: 'https://www.xiaohongshu.com/explore/' + noteId + '?xsec_token=fixture-token&xsec_source=pc_user',
    }])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://www.xiaohongshu.com/user/profile/' + id)
    const different = capturedPage(payload([{ ...note, user: { user_id: noteId } }]), url, 'GET')
    await expect(read({ page: different, args: { id }, fetch })).rejects.toThrow('different creator')
    const anonymous = capturedPage({ success: false, code: -101 }, url, 'GET')
    await expect(read({ page: anonymous, args: { id }, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('retains recommendations only while Xiaohongshu verifies the same signed-in account', async () => {
    const id = '0123456789abcdef01234567'
    const noteId = '0123456789abcdef01234568'
    const payload = (guest: boolean) => ({ success: true, code: 0, data: { user_id: id, guest } })
    const makePage = (guest: boolean) => {
      const page = capturedPage(payload(guest), 'https://edith.xiaohongshu.com/api/sns/web/v2/user/me', 'GET')
      page.wait = vi.fn(async () => {})
      page.evaluate = vi.fn().mockResolvedValue([{ note_id: noteId, xsec_token: 'fixture', display_title: 'Recommendation' }]) as IPage['evaluate']
      return page
    }
    const read = reader('小红书', 'F1')
    const page = makePage(false)
    await expect(read({ page, args: {}, fetch })).resolves.toEqual([{
      id: noteId, title: 'Recommendation', url: 'https://www.xiaohongshu.com/explore/' + noteId + '?xsec_token=fixture&xsec_source=',
    }])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledTimes(2)
    const guest = makePage(true)
    await expect(read({ page: guest, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(vi.spyOn(guest, 'evaluate')).not.toHaveBeenCalled()
  })

  it('reads recent notes from the verified Xiaohongshu account’s mutual follows', async () => {
    const actor = '0123456789abcdef01234567'
    const creators = ['68', '69', '70', '71', '72', '73', '74'].map(suffix => '0123456789abcdef012345' + suffix)
    const notes = ['80', '81', '82', '83', '84', '85', '86'].map(suffix => '0123456789abcdef012345' + suffix)
    const api = 'https://edith.xiaohongshu.com'
    const response = (path: string, data: object) => ({
      url: api + path, method: 'GET', captureComplete: true, responseStatus: 200,
      responseContentType: 'application/json', responseBodyTruncated: false,
      responsePreview: JSON.stringify({ success: true, code: 0, data }),
    })
    const identity = (user_id = actor) => response('/api/sns/web/v2/user/me', { user_id, guest: false })
    const firstPage = response('/api/im/web/users/following/all?page=1&size=200', {
      followUserDTOList: [
        ...Array.from({ length: 193 }, (_, index) => ({ status: 0, userId: index.toString(16).padStart(24, '0') })),
        { status: 1, userId: creators[0] },
        ...creators.slice(0, 6).map(userId => ({ status: 1, userId })),
      ],
    })
    const secondPage = response('/api/im/web/users/following/all?page=2&size=200', {
      followUserDTOList: [{ status: 1, userId: creators[6] }],
    })
    const works = creators.map((user_id, index) =>
      response('/api/sns/web/v1/user_posted?cursor=&user_id=' + user_id, {
        has_more: false,
        notes: [{ note_id: notes[index], xsec_token: 'token', time: 1717000000000 + index * 1000, user: { user_id } }],
      }))
    const makePage = (lastActor?: string, nextPage = secondPage) => {
      const page = capturedPage({}, api + '/api/sns/web/v2/user/me', 'GET')
      const responses = vi.fn().mockResolvedValueOnce([identity()]).mockResolvedValueOnce([firstPage]).mockResolvedValueOnce([nextPage])
      for (const work of works) responses.mockResolvedValueOnce([work])
      page.readNetworkCapture = responses.mockResolvedValueOnce([identity(lastActor)])
      return page
    }
    const read = reader('小红书', 'F2')
    const page = makePage()
    await expect(read({ page, args: {}, fetch })).resolves.toMatchObject(notes.map((id, index) => ({
      id, publishedAt: new Date(1717000000000 + index * 1000).toISOString(),
    })).reverse())
    expect(vi.spyOn(page, 'goto')).toHaveBeenNthCalledWith(2, 'https://www.xiaohongshu.com/chat')
    expect(vi.spyOn(page, 'goto')).toHaveBeenNthCalledWith(3, 'https://www.xiaohongshu.com/user/profile/' + creators[0]!)
    expect(vi.spyOn(page, 'goto')).toHaveBeenNthCalledWith(9, 'https://www.xiaohongshu.com/user/profile/' + creators[6]!)
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledTimes(10)
    await expect(read({ page: makePage(creators[0]), args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read({ page: makePage(actor, firstPage), args: {}, fetch })).rejects.toThrow('Incomplete Xiaohongshu mutual follow pages')

  })

  it('reads AcFun follow cursors, identifies videos by resource ID, and deduplicates overlap', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(account))
      .mockResolvedValueOnce(Response.json({ result: 0, feedList: [video], pcursor: '1618723279102' }))
      .mockResolvedValueOnce(Response.json({ result: 0, feedList: [video, { ...video, resourceId: 173 }], pcursor: 'no_more' }))
    const items = await reader('AcFun', 'F2')({ page: null, args: {}, fetch, sessionFetch })
    expect(items).toEqual([
      { id: '172', title: 'Sample video', url: 'https://www.acfun.cn/v/ac172', publishedAt: '2021-04-18T05:21:19.102Z' },
      { id: '173', title: 'Sample video', url: 'https://www.acfun.cn/v/ac173', publishedAt: '2021-04-18T05:21:19.102Z' },
    ])
    expect(new URL(requestUrl(sessionFetch.mock.calls[2]![0])).searchParams.get('pcursor')).toBe('1618723279102')
  })

  it('accepts verified empty AcFun follows and rejects malformed responses and repeated cursors', async () => {
    const run = async (...responses: Response[]) => {
      const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(account))
      for (const response of responses) sessionFetch.mockResolvedValueOnce(response)
      return reader('AcFun', 'F2')({ page: null, args: {}, fetch, sessionFetch })
    }
    await expect(run(Response.json({ result: 0, feedList: [], pcursor: 'no_more' }))).resolves.toEqual([])
    await expect(run(Response.json({ result: 0 }))).rejects.toThrow('Invalid AcFun following list')
    await expect(run(new Response('<html>Unauthorized</html>'))).rejects.toBeInstanceOf(SyntaxError)
    await expect(run(Response.json({ result: 0, feedList: [], pcursor: '100' }),
      Response.json({ result: 0, feedList: [], pcursor: '100' }))).rejects.toThrow('Invalid AcFun feed cursor')
  })

  it('keeps Jike explore distinct from following and accepts only the platform response', async () => {
    const url = 'https://api.ruguoapp.com/1.0/recommendFeed/list'
    const post = { id: '0123456789abcdef01234567', type: 'ORIGINAL_POST', content: 'Explore result' }
    const page = capturedPage({ success: true, data: [post, post] }, url)
    await expect(reader('即刻', 'F1')({ page, args: {}, fetch })).resolves.toMatchObject([
      { id: post.id, title: 'Explore result', url: 'https://web.okjike.com/originalPost/' + post.id },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://web.okjike.com/explore')
    const failed = capturedPage({ success: false, data: [] }, url)
    await expect(reader('即刻', 'F1')({ page: failed, args: {}, fetch })).rejects.toThrow('Jike rejected the feed request')
    const html = capturedPage('<html>Login</html>', url, 'POST', 'text/html')
    await expect(reader('即刻', 'F1')({ page: html, args: {}, fetch })).rejects.toThrow('Invalid captured JSON response')
  })

  it('waits for the Jike site to retry a collection request after refreshing authorization', async () => {
    const url = 'https://api.ruguoapp.com/1.0/collections/list'
    const collection = '/u/sample-account/collection'
    const post = { id: '0123456789abcdef01234567', type: 'ORIGINAL_POST', content: 'Saved post' }
    const makePage = () => {
      const page = capturedPage({ success: true, data: [post] }, url)
      page.evaluate = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(collection) as IPage['evaluate']
      page.wait = vi.fn(async () => {})
      return page
    }
    const page = makePage()
    const successful = await page.readNetworkCapture?.()
    const rejected = [{ captureComplete: true, method: 'POST', url, responseStatus: 401 }]
    page.readNetworkCapture = vi.fn().mockResolvedValueOnce(rejected).mockResolvedValueOnce(successful)
    const read = reader('即刻', 'F6')
    await expect(read({ page, args: {}, fetch })).resolves.toMatchObject([{ id: post.id, title: post.content }])
    expect(vi.spyOn(page, 'goto')).toHaveBeenNthCalledWith(2, 'https://web.okjike.com' + collection)
    const signedOut = makePage()
    signedOut.readNetworkCapture = vi.fn().mockResolvedValueOnce(rejected).mockResolvedValue([])
    await expect(read({ page: signedOut, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads the personal Jike following route and requires sign-in', async () => {
    const url = 'https://api.ruguoapp.com/1.0/personalUpdate/followingUpdates'
    const post = { id: '0123456789abcdef01234567', type: 'REPOST', content: 'Followed repost' }
    const page = capturedPage({ success: true, data: [post] }, url)
    const read = reader('即刻', 'F2')
    await expect(read({ page, args: {}, fetch })).resolves.toMatchObject([
      { id: post.id, url: 'https://web.okjike.com/repost/' + post.id },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://web.okjike.com/following')
    const signedOut = capturedPage({ success: true, data: [] }, url)
    signedOut.evaluate = vi.fn().mockResolvedValue(true) as IPage['evaluate']
    await expect(read({ page: signedOut, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('filters Knowledge Planet topics by the selected member inside one group', async () => {
    const sessionFetch = vi.fn<typeof fetch>(async () => Response.json({
      succeeded: true, resp_data: { topics: [
        { topic_id: '112', talk: { owner: { user_id: '52' }, text: 'Matching topic' } },
        { topic_id: '113', talk: { owner: { user_id: '53' }, text: 'Other author' } },
      ] },
    }))
    const read = reader('知识星球', 'F5')
    await expect(read({ page: null, args: { resource: '123:52' }, fetch, sessionFetch })).resolves.toMatchObject([
      { id: '112', title: 'Matching topic', url: 'https://wx.zsxq.com/topic/112' },
    ])
    expect(requestUrl(sessionFetch.mock.calls[0]![0])).toBe('https://api.zsxq.com/v2/groups/123/topics?count=20')
    await expect(read({ page: null, args: { resource: '123:../52' }, fetch, sessionFetch })).rejects.toThrow('Invalid platform resource')
  })

  it('projects only new Knowledge Planet topics from joined-group dynamics and validates selected groups', async () => {
    const group = { group_id: '123' }
    const topic = { topic_id: '112', group, talk: { text: 'New topic' } }
    const payload = (data: object) => Response.json({ succeeded: true, resp_data: data })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(payload({ dynamics: [
      { action: 'like', topic }, { action: 'create_note' }, { action: 'create_topic', topic },
    ] })).mockResolvedValueOnce(payload({ topics: [topic] })).mockResolvedValueOnce(payload({ topics: [
      { ...topic, group: { group_id: '456' } },
    ] }))
    const row = [{ id: '112', title: 'New topic', url: 'https://wx.zsxq.com/topic/112' }]
    await expect(reader('知识星球', 'F2')({ page: null, args: {}, fetch, sessionFetch })).resolves.toMatchObject(row)
    const read = reader('知识星球', 'F3')
    const args = { group: '123' }
    await expect(read({ page: null, args, fetch, sessionFetch })).resolves.toMatchObject(row)
    await expect(read({ page: null, args, fetch, sessionFetch })).rejects.toThrow('topic from another group')
  })

  it('reads only public published videos from the selected WeChat Channels creator', async () => {
    const origin = 'https://channels.weixin.qq.com'
    const page = evaluatedPage(origin + '/platform/post/list')
    const args = { creator: 'sphExample' }
    const actor = { finderUser: { uniqId: args.creator, finderUsername: 'fixture@finder' } }
    const post = { objectId: '7718448321912034710', createTime: 1728705749, visibleType: 1,
      desc: { mediaType: 4, description: 'Public video caption' } }
    const signed = (data: object) => Response.json({ errCode: 0, data: { baseResp: { errcode: 0 }, ...data } })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(signed(actor))
      .mockResolvedValueOnce(signed({ list: [
        post, { ...post, visibleType: 3 }, { ...post, handleStatus: 1 }, { ...post, effectiveTime: 1783722769 },
        { ...post, desc: { mediaType: 2, description: 'Photo post' } },
      ] })).mockResolvedValueOnce(signed(actor))
    const read = reader('微信视频号', 'F5')
    await expect(read({ page, args, fetch, sessionFetch })).resolves.toMatchObject([
      { id: post.objectId, title: 'Public video caption', content: 'Public video caption' },
    ])
    expect(sessionFetch.mock.calls.map(call => call[0])).toEqual([
      origin + '/cgi-bin/mmfinderassistant-bin/auth/auth_data',
      origin + '/micro/content/cgi-bin/mmfinderassistant-bin/post/post_list',
      origin + '/cgi-bin/mmfinderassistant-bin/auth/auth_data',
    ])
    const wrongCreator = vi.fn<typeof fetch>().mockResolvedValueOnce(signed(actor))
      .mockResolvedValueOnce(signed({ list: [post] }))
      .mockResolvedValueOnce(signed({ finderUser: { ...actor.finderUser, finderUsername: 'changed@finder' } }))
    await expect(read({ page, args, fetch, sessionFetch: wrongCreator })).rejects.toThrow('selected WeChat Channels creator changed')
    const signedOut = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ errCode: 300330 }))
    await expect(read({ page, args, fetch, sessionFetch: signedOut })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('searches and retains the connected WeChat Channels creator’s public video captions', async () => {
    const origin = 'https://channels.weixin.qq.com'
    const actorUrl = origin + '/cgi-bin/mmfinderassistant-bin/auth/auth_data'
    const searchUrl = origin + '/micro/content/cgi-bin/mmfinderassistant-bin/post/post_search_user_page'
    const location = { origin, pathname: '/platform/post/list' }
    let pageActor = 'fixture@finder'
    let expired = false
    const sessionFetch = vi.fn<typeof fetch>()
    const page = evaluatedPage(undefined)
    page.evaluate = vi.fn((fn: string | ((...args: never[]) => unknown), data?: unknown) => {
      const localStorage = { getItem: (key: string) => key === 'finder_username' ? pageActor : null }
      const window = { location, _store: { userStore: { isExpired: expired, finder: { finderUsername: pageActor } } } }
      return Promise.resolve<unknown>(runInNewContext(`(${String(fn)})(data)`, {
        data, location, localStorage, window, fetch: sessionFetch, AbortController, AbortSignal, Uint8Array,
      }))
    })
    const source = wave4D01Feeds.find(source => source.sourceName === '微信视频号')
    const command = source?.search?.command
    if (!source || source.search?.flow !== 'F5' || command?.driver !== 'local' || !command.authPage) {
      throw new Error('Missing WeChat Channels creator search')
    }
    expect(command.authentication).toBe('required')
    const actor = { finderUser: { uniqId: 'sphExample', finderUsername: 'fixture@finder' } }
    const signed = (data: object) => Response.json({ errCode: 0, data: { baseResp: { errcode: 0 }, ...data } })
    const caption = '海岸观察\n潮汐记录'
    const post = { objectId: '7718448321912034710', createTime: 1728705749, visibleType: 1,
      desc: { mediaType: 4, description: caption } }
    sessionFetch.mockResolvedValueOnce(signed(actor)).mockResolvedValueOnce(signed({ list: [
      { ...post, objectId: '7718448321912034711', visibleType: 3 }, post,
    ] })).mockResolvedValueOnce(signed(actor))
    const args = { query: '潮汐' }
    const accountKey = await feedPageActorKey(source.id, command.authPage, page)
    if (!accountKey) throw new Error('Missing WeChat Channels creator')
    const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 1000 }
    const items = await runFeedCommand(source, command, page, 20, 16_384, args.query, timing)
    expect(sessionFetch.mock.calls.map(call => call[0])).toEqual([actorUrl, searchUrl, actorUrl])
    expect(sessionFetch.mock.calls[1]?.[1]).toMatchObject({ method: 'POST' })
    const body = sessionFetch.mock.calls[1]?.[1]?.body
    if (!(body instanceof Uint8Array)) throw new Error('Missing WeChat Channels search request')
    expect(JSON.parse(new TextDecoder().decode(body))).toMatchObject({
      wording: args.query, lastBuffer: '', continueFlag: false, scene: 7, reqScene: 7,
    })
    const collection = new FeedCollection(16_384)
    collection.retain(source.id, 'F5', undefined,
      { status: 'ok', fetchedAt: '2026-11-06T13:00:00.000Z', items: [...items] }, accountKey, args.query)
    const visible = collection.snapshots().filter(entry => entry.accountKey === accountKey)
    const result = collection.search({ mode: 'native', source: source.id, flow: 'F5', query: args.query }, visible)
    const ref = result.status === 'ok' && result.items[0]?.ref
    if (!ref) throw new Error('Missing retained video')
    const sameCreator = collection.readItem(ref, visible)

    pageActor = 'different@finder'
    const differentKey = await feedPageActorKey(source.id, command.authPage, page)
    expect(differentKey).not.toBe(accountKey)
    const differentCreator = collection.readItem(ref, collection.snapshots().filter(entry => entry.accountKey === differentKey))
    await expect(runFeedCommand(source, command, page, 20, 16_384, args.query, timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledTimes(3)
    await expect(JSON.stringify({ result, sameCreator, differentCreator }, null, 2) + '\n')
      .toMatchFileSnapshot('../expected/wechat-channels-native-search.json')

    pageActor = 'fixture@finder'
    const replacement = { finderUser: { uniqId: 'sphOther', finderUsername: 'different@finder' } }
    const replaced = vi.fn<typeof fetch>().mockResolvedValueOnce(signed(actor)).mockResolvedValueOnce(signed({ list: [post] }))
      .mockResolvedValueOnce(signed(replacement))
    await expect(command.read({ page, args, fetch, sessionFetch: replaced })).rejects.toThrow('selected WeChat Channels creator changed')
    const differentPageActor = vi.fn<typeof fetch>().mockResolvedValueOnce(signed(replacement))
    await expect(command.read({ page, args, fetch, sessionFetch: differentPageActor })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(differentPageActor).toHaveBeenCalledTimes(1)
    await expect(command.authPage.verifyActor(page)).resolves.toBe(pageActor)
    expired = true
    await expect(command.read({ page, args, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expired = false
    location.origin = 'https://wrong.example'
    await expect(command.authPage.verifyActor(page)).resolves.toBeNull()
  })

  it('uses the current Sohu comment chart and rejects an unlabelled substitute', async () => {
    const payload = {
      status: 200,
      data: {
        customRankPageVo: { rankFeildId: 694261105, tabInfoVos: [{ rankFileId: 694261105, rankFileName: '评论日榜' }] },
        rankContext: [
          { contentId: '123', name: 'Video', contentType: 1, actionUrl: 'http://my.tv.sohu.com/us/0/123.shtml?tracking=1' },
          { contentId: '124', name: 'Other', contentType: 1, actionUrl: 'https://sohu.example/us/0/124.shtml' },
        ],
      },
    }
    const upstream = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(Response.json({ ...payload, data: { ...payload.data, customRankPageVo: { tabInfoVos: [] } } }))
    const read = reader('搜狐视频', 'F4')
    await expect(read({ page: null, args: {}, fetch: upstream })).resolves.toEqual([
      { id: '123', title: 'Video', url: 'https://my.tv.sohu.com/us/0/123.shtml' },
    ])
    await expect(read({ page: null, args: {}, fetch: upstream })).rejects.toThrow('Sohu daily comment chart is unavailable')
  })

  it('reads native Yangshipin search results and rejects an unavailable result page', async () => {
    const command = wave4D01Feeds.find(source => source.sourceName === '央视频')?.search?.command
    if (command?.driver !== 'local') throw new Error('Missing Yangshipin search')
    const video = { action: '1', target: 'z000085wyjz', title: '长征', summary: '节目介绍' }
    const page = evaluatedPage([video, video])
    const args = { query: '长征 & 剪纸' }
    const url = 'https://www.yangshipin.cn/video/home?vid=z000085wyjz'
    await expect(command.read({ page, args, fetch })).resolves.toEqual([
      { id: url, url, title: video.title, summary: video.summary },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://www.yangshipin.cn/search/result?query=%E9%95%BF%E5%BE%81+%26+%E5%89%AA%E7%BA%B8')
    await expect(command.read({ page: evaluatedPage(null), args, fetch })).rejects.toThrow('Invalid Yangshipin search')
  })

  it('reads iQiyi works only when the displayed creator and the request match', async () => {
    const creator = '1712126236'
    const endpoint = 'https://mesh.if.iqiyi.com/tvg/my/home/video_works_dynamic?uploader_id=' + creator + '&page=1'
    const video = { video_status: 5, title: 'Public work', page_url: 'https://www.iqiyi.com/v_fd7vtg753o.html' }
    const payload = { status_code: 0, data: { has_more: 0, total_num: 1, videos: [video] } }
    const makePage = (displayedId: string) => {
      const page = capturedPage(payload, endpoint, 'GET')
      page.wait = vi.fn(async () => {})
      page.evaluate = vi.fn().mockResolvedValue(displayedId) as IPage['evaluate']
      return page
    }
    const read = reader('爱奇艺', 'F5')
    await expect(read({ page: makePage(creator), args: { creator }, fetch })).resolves.toEqual([
      { id: 'fd7vtg753o', title: video.title, url: video.page_url },
    ])
    await expect(read({ page: makePage('1338288191308725'), args: { creator }, fetch })).rejects.toThrow('selected creator')
  })

  it('reads published Tencent Video episodes newest first for the exact series', async () => {
    const series = 'mzc00200zsqz54y'
    const route = 'https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage'
    const episode = (number: string, vid: string, trailer = '0', cid = series) => ({ cards: [{ params: {
      vid, cid, title: number, is_trailer: trailer, union_title: 'Episode ' + number,
    } }] })
    const payload = { ret: 0, data: { CardList: [{
      type: 'pc_web_episode_list', params: { desk_module_type: 'episode_list', is_all_data: 'true' },
      children_list: { 0: episode('1', 'v4102cvlyfo'), 1: episode('2', 'h4102t8tezj'),
        2: episode('3', 'r4102r974w2', '1'), 3: episode('4', 'z41024cy54n', '0', 'mzc0020029jna20') },
    }] } }
    const page = capturedPage(payload, route)
    const complete = {
      captureComplete: true, method: 'POST', url: route, responseStatus: 200,
      responseContentType: 'application/json', responseBodyTruncated: false, responsePreview: JSON.stringify(payload),
      requestBodyTruncated: false,
    }
    const request = { page_params: { cid: series, req_from: 'web_vsite' }, page_context: {} }
    page.readNetworkCapture = vi.fn().mockResolvedValueOnce([
      { ...complete, responseStatus: 403, requestBodyPreview: JSON.stringify({ ...request, page_context: { page_index: 2 } }) },
      { ...complete, requestBodyPreview: JSON.stringify(request) },
    ])
    await expect(reader('腾讯视频', 'F5')({ page, args: { resource: series }, fetch })).resolves.toMatchObject([
      { id: 'h4102t8tezj', title: 'Episode 2' }, { id: 'v4102cvlyfo', title: 'Episode 1' },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://v.qq.com/x/cover/' + series + '.html')
  })

  it('reads public short videos from the selected Tencent creator and ignores unrelated cards', async () => {
    const creator = '9000510139'
    const path = '/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData'
    const url = 'https://pbaccess.video.qq.com' + path
    const params = {
      vcuid: creator, page_id: 'creator_personal_page_cid_card_waterfall', rtype: 'vcuid',
      tag_id: 'creator_sv_video_nums', req_tag_list: 'creator_sv_video_nums',
    }
    const video = { vcuid: creator, vid: 'c33730fqipl', is_public: '1', video_status: '2', title_new: 'Creator video' }
    const response = (request: object, works: object[]) => ({
      url, method: 'POST', captureComplete: true, requestBodyTruncated: false, requestBodyPreview: JSON.stringify(request),
      responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
      responsePreview: JSON.stringify({ ret: 0, data: { has_next_page: true, module_list_datas: [{
        module_datas: [{ item_data_lists: { item_datas: works.map(item_params => ({ item_params })) } }],
      }] } }),
    })
    const page = capturedPage({}, url)
    page.wait = vi.fn(async () => {})
    page.evaluate = vi.fn().mockResolvedValue(true) as IPage['evaluate']
    page.readNetworkCapture = vi.fn().mockResolvedValueOnce([
      response({ page_params: { ...params, rtype: 'cid' } }, [video]),
      response({ page_params: params }, [video, { ...video, vid: 'c33730fqipz', vcuid: '9000006351' }]),
    ])
    const read = reader('腾讯视频', 'F5')
    await expect(read({ page, args: { resource: creator }, fetch })).resolves.toEqual([
      { id: video.vid, title: video.title_new, url: 'https://v.qq.com/x/page/' + video.vid + '.html' },
    ])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://v.qq.com/s/videoplus/' + creator + '/2')
    page.readNetworkCapture = vi.fn().mockResolvedValueOnce([
      response({ page_params: params }, [{ ...video, is_public: '0' }]),
    ])
    await expect(read({ page, args: { resource: creator }, fetch })).rejects.toThrow('did not return public works')
  })

  it('reads Yangshipin detail for the matching album and rejects another resource', async () => {
    const command = wave4D01Feeds.find(source => source.sourceName === '央视频')?.detail?.command
    if (command?.driver !== 'local') throw new Error('Missing Yangshipin detail')
    const resource = 'hfcnl759yy8coj1'
    const url = 'https://www.yangshipin.cn/video/home?cid=' + resource
    const response = { location: url, resource, title: '长征', summary: '节目介绍' }
    const args = { video: url }
    await expect(command.read({ page: evaluatedPage(response), args, fetch })).resolves.toEqual([
      { id: url, url, title: response.title, summary: response.summary },
    ])
    const wrongItem = evaluatedPage({ ...response, resource: 'other' })
    await expect(command.read({ page: wrongItem, args, fetch })).rejects.toThrow('Yangshipin synopsis did not match')
  })

  it('rejects Sohu anonymous discovery rows from the subscription endpoint', async () => {
    const url = 'https://hd-pc.my.tv.sohu.com/feed/public/pc/v1/subscription/list'
    const page = capturedPage({ status: 200, data: { feeds: [video] } }, url, 'GET')
    const sessionFetch = vi.fn<typeof fetch>(async () => Response.json({ status: -1, data: {} }))
    await expect(reader('搜狐视频', 'F2')({ page, args: {}, fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(requestUrl(sessionFetch.mock.calls[0]![0])).toContain('/user/a/profile/currinfo.do')
  })

  it('uses the native Youku query and excludes external destinations from search results', () => {
    const route = wave4D01SearchRoutes[0]
    if (!route) throw new Error('Missing Youku search route')
    const request = route.resolve('天工 & 电影')
    expect(request.origin).toBe('https://search.youku.com')
    expect(request.searchParams.get('keyword')).toBe('天工 & 电影')
    expect(route.parse(JSON.stringify({ message: 'success', pageComponentList: [{
      componentMap: { search: { data: [
        { titleDTO: { displayName: '天工' }, videoId: 'XMTIzNDU2Nw==' },
        { titleDTO: { displayName: '外部结果' }, leftButtonDTO: { action: { value: 'https://external.example/v_show/id_XMTIzNDU2OA==.html' } } },
      ] } },
    }] }))).toEqual([{ id: 'XMTIzNDU2Nw==', title: '天工', url: 'https://v.youku.com/v_show/id_XMTIzNDU2Nw==.html' }])
    expect(() => route.parse('{"message":"failed","pageComponentList":[]}')).toThrow('Invalid Youku search response')
  })

  it('reads the Knowledge Planet topic directly and rejects an article placeholder', async () => {
    const command = wave4D01Feeds.find(source => source.sourceName === '知识星球')?.detail?.command
    if (command?.driver !== 'local') throw new Error('Missing ZSXQ detail')
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ succeeded: true, resp_data: {
        topic: { topic_id: '112', title: '主题', talk: { text: '正文' } },
      } }))
      .mockResolvedValueOnce(Response.json({ succeeded: true, resp_data: {
        topic: { topic_id: '112', talk: { text: '摘要', article: { inline_article_url: 'https://example.test/long' } } },
      } }))
    const context = { page: null, args: { topic: '112' }, fetch, sessionFetch }
    await expect(command.read(context)).resolves.toEqual([{
      id: '112', title: '主题', content: '正文', url: 'https://wx.zsxq.com/topic/112',
    }])
    expect(requestUrl(sessionFetch.mock.calls[0]![0])).toBe('https://api.zsxq.com/v2/topics/112/info')
    await expect(command.read(context)).rejects.toThrow('ZSXQ topic body is unavailable')
  })

  it('reads Knowledge Planet saved topics and surfaces the signed-out response', async () => {
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ succeeded: true, resp_data: {
        favorites: [{ favor_time: '2026-11-01T08:00:00.000+0800', topic: {
          topic_id: '112', create_time: '2026-10-01T08:00:00.000+0800', talk: { text: '已收藏的正文' },
        } }],
      } }))
      .mockResolvedValueOnce(Response.json({ code: 401, succeeded: false }, { status: 401 }))
    const read = reader('知识星球', 'F6')
    const context = { page: null, args: {}, fetch, sessionFetch }
    await expect(read(context)).resolves.toMatchObject([{
      id: '112', title: '已收藏的正文', url: 'https://wx.zsxq.com/topic/112', publishedAt: '2026-10-01T08:00:00.000+0800',
    }])
    expect(requestUrl(sessionFetch.mock.calls[0]![0])).toBe('https://api.zsxq.com/v2/users/self/favorites?count=30')
    await expect(read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('reads LOFTER account updates from the signed-in dashboard', async () => {
    const read = reader('LOFTER', 'F2')
    const item = { url: 'https://exampleblog.lofter.com/post/1234_2a?track=1', title: '关注更新', summary: '文章摘要' }
    const page = evaluatedPage([item, item, { ...item, url: 'https://notlofter.example/post/1234_2a' }])
    vi.spyOn(page, 'evaluate').mockResolvedValueOnce(false)
    await expect(read({ page, args: {}, fetch })).resolves.toMatchObject([{
      id: '42', title: '关注更新', summary: '文章摘要', url: 'https://exampleblog.lofter.com/post/1234_2a',
    }])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://www.lofter.com/')
    await expect(read({ page: evaluatedPage(true), args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    const empty = evaluatedPage([])
    vi.spyOn(empty, 'evaluate').mockResolvedValueOnce(false)
    await expect(read({ page: empty, args: {}, fetch })).rejects.toThrow('LOFTER following updates are unavailable')
  })

  it('uses Tencent Video’s direct search list without related cards', async () => {
    const command = wave4D01Feeds.find(source => source.sourceName === '腾讯视频')?.search?.command
    if (command?.driver !== 'local') throw new Error('Missing Tencent Video search')
    const route = 'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch'
    const item = { doc: { id: 'mzc00200zsqz54y' }, videoInfo: { title: '<em>走马上任</em>', coverDoc: {}, descrip: '剧集简介' } }
    const payload = { ret: 0, data: { errcode: 0, normalList: { errcode: 0, itemList: [item] }, areaBoxList: [{ itemList: [item] }] } }
    const page = capturedPage(payload, route)
    await expect(command.read({ page, args: { query: '走马上任' }, fetch })).resolves.toMatchObject([{
      id: 'mzc00200zsqz54y', title: '走马上任', url: 'https://v.qq.com/x/cover/mzc00200zsqz54y.html', summary: '剧集简介',
    }])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://v.qq.com/x/search/?q=%E8%B5%B0%E9%A9%AC%E4%B8%8A%E4%BB%BB')
    const failed = capturedPage({ ...payload, ret: 403 }, route)
    await expect(command.read({ page: failed, args: { query: '走马上任' }, fetch })).rejects.toThrow('rejected the search')
  })

  it('verifies the Tencent Video series when its page opens an episode', async () => {
    const command = wave4D01Feeds.find(source => source.sourceName === '腾讯视频')?.detail?.command
    if (command?.driver !== 'local') throw new Error('Missing Tencent Video detail')
    const id = 'mzc00200zsqz54y'
    const url = 'https://v.qq.com/x/cover/' + id + '.html'
    const episode = 'https://v.qq.com/x/cover/' + id + '/v4102cvlyfo.html'
    const video = { '@type': 'VideoObject', name: '走马上任_01', contentUrl: episode, description: '剧集简介',
      partOfSeries: { name: '走马上任', url } }
    const evaluate = (node: unknown) => evaluatedPage({ location: episode, metadata: JSON.stringify({ '@graph': [node] }) })
    await expect(command.read({ page: evaluate(video), args: { video: url }, fetch })).resolves.toEqual([{
      id, title: '走马上任', url, summary: '剧集简介',
    }])
    await expect(command.read({ page: evaluate({ ...video, partOfSeries: { url: 'https://v.qq.com/x/cover/another.html' } }),
      args: { video: url }, fetch })).rejects.toThrow('did not match the selected item')
  })

  it('checks the selected iQiyi player response before returning its synopsis', async () => {
    const command = wave4D01Feeds.find(source => source.sourceName === '爱奇艺')?.detail?.command
    if (command?.driver !== 'local') throw new Error('Missing iQiyi detail')
    const id = '15vn2dfvqd0'
    const url = 'https://www.iqiyi.com/v_' + id + '.html'
    const route = 'https://mesh.if.iqiyi.com/player/pcw/video/playervideoinfo?id=4337812094279000'
    const payload = { code: 'A00000', data: { vn: '三体与刘慈欣', vu: url.replace('https:', 'http:') } }
    const page = capturedPage(payload, route, 'GET')
    page.wait = vi.fn(async () => {})
    vi.spyOn(page, 'evaluate').mockResolvedValue({ location: url, synopsis: '作品简介' })
    await expect(command.read({ page, args: { video: id }, fetch })).resolves.toEqual([{
      id, title: '三体与刘慈欣', url, summary: '作品简介',
    }])
    await expect(command.read({ page: capturedPage({ ...payload, data: { ...payload.data, vu: url + '/other' } }, route, 'GET'),
      args: { video: id }, fetch })).rejects.toThrow('did not match the selected video')
  })

  it('reads the retained WeChat public article and rejects a verification document', async () => {
    const command = wave4D01Feeds.find(source => source.sourceName === '微信公众号文章')?.detail?.command
    if (command?.driver !== 'local') throw new Error('Missing WeChat article detail')
    const url = 'https://mp.weixin.qq.com/s/tn9VeSfPAhfXam6qmQZIgA'
    const article = url + '?scene=27'
    const page = evaluatedPage({ url, title: '原文标题', body: '正文' })
    await expect(command.read({ page, args: { article }, fetch })).resolves.toEqual([{
      id: article, title: '原文标题', url, content: { text: '正文', format: 'text' },
    }])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith(url)
    await expect(command.read({ page: evaluatedPage({ url: 'https://mp.weixin.qq.com/mp/wappoc_appmsgcaptcha', title: '验证' }),
      args: { article }, fetch })).rejects.toThrow('did not return the selected article body')
  })

  it('returns Youku’s ranked search items in publisher order', async () => {
    const id = 'aedc393daa324207acea'
    const item = { url: '//v.youku.com/v_nextstage/id_' + id + '.html', title: '谷雨', rank: '1' }
    const read = reader('优酷', 'F4')
    const page = evaluatedPage([item])
    await expect(read({ page, args: {}, fetch })).resolves.toEqual([{
      id, title: '谷雨', url: 'https://v.youku.com/v_nextstage/id_' + id + '.html',
    }])
    expect(vi.spyOn(page, 'goto')).toHaveBeenCalledWith('https://t.youku.com/yep/page/s/hot_search_rank')
    await expect(read({ page: evaluatedPage([{ ...item, rank: '2' }]), args: {}, fetch })).rejects.toThrow('Invalid Youku hot-search chart entry')
  })

  it('keeps the selected Youku series and its description together after the provider redirects to an episode', async () => {
    const command = wave4D01Feeds.find(source => source.sourceName === '优酷')?.detail?.command
    if (command?.driver !== 'local') throw new Error('Missing Youku detail')
    const id = 'aedc393daa324207acea'
    const episode = 'https://v.youku.com/v_show/id_XNjU4NDA0NjMwNA==.html'
    const video = 'https://v.youku.com/v_nextstage/id_' + id + '.html'
    const metadata = JSON.stringify({ '@graph': [
      { '@type': 'VideoObject', contentUrl: episode + '?s=' + id, description: '分集剧情' },
      { '@type': 'TVSeries', name: '谷雨', description: '全剧介绍' },
    ] })
    const args = { video }
    await expect(command.read({ page: evaluatedPage({ page: episode, show: id, metadata }), args, fetch }))
      .resolves.toEqual([{ id, title: '谷雨', url: video, content: '全剧介绍' }])
    await expect(command.read({ page: evaluatedPage({ page: episode, show: 'wrong', metadata }), args, fetch }))
      .rejects.toThrow('did not match the selected item')
  })

  it('reads only the AcFun video description with the exact retained identity', () => {
    const route = wave4D01DetailRoutes.find(route => route.sourceName === 'AcFun')
    if (!route) throw new Error('Missing AcFun detail')
    const item = { id: '172', title: 'Sample', url: 'https://www.acfun.cn/v/ac172?tracking=1' }
    expect(route.resolve(item, 'F2')?.href).toBe('https://www.acfun.cn/v/ac172')
    expect(route.resolve({ ...item, id: '171' }, 'F2')).toBeUndefined()
    expect(route.parse('\n window.pageInfo = window.videoInfo = {"dougaId":172,"description":"Creator text","mkey":"private"};\n', item))
      .toEqual({ text: 'Creator text', format: 'text' })
    expect(route.parse('\n window.pageInfo = window.videoInfo = {"dougaId":173,"description":"Other video"};\n', item)).toBeUndefined()
  })
})
