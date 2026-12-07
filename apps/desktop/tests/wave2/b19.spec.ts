import { describe, expect, it, vi } from 'vitest'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { feeds } from '../../src/feed-sources/wave2/b19.ts'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function local(sourceName: string, flow: FeedFlow) {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing local reader ${sourceName}/${flow}`)
  return command
}

function page(methods: Parameters<typeof feedPageFixture>[0]) {
  return feedPageFixture({ goto: async () => {}, evaluate: async () => '', fetchJson: async () => ({}), ...methods })
}

const thread = {
  success: 1,
  response: { items: [
    { thread_id: 4176719, title: ' 熱門 ', create_time: 1_793_863_638 },
    { thread_id: 8, title: 'Plain' },
    { thread_id: 1, title: ' ' },
    { title: 'Missing id' },
  ] },
}

describe('wave 2 b19 desktop feeds', () => {
  it('reads LIHKG public lists with the page referrer and drops blank titles', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => Response.json(thread))
    const publishedAt = new Date(1_793_863_638_000).toISOString()
    expect(await local('LIHKG连登', 'F1').read({ page: null, args: {}, fetch })).toEqual([
      { id: '4176719', title: '熱門', url: 'https://lihkg.com/thread/4176719', publishedAt },
      { id: '8', title: 'Plain', url: 'https://lihkg.com/thread/8' },
    ])
    expect(fetch.mock.calls[0]?.[0]).toBe('https://lihkg.com/api_v2/thread/latest?cat_id=1&page=1&count=30&type=now')
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('referer')).toBe('https://lihkg.com/')
    await local('LIHKG连登', 'F4').read({ page: null, args: {}, fetch })
    expect(fetch.mock.calls[1]?.[0]).toBe('https://lihkg.com/api_v2/thread/hot?cat_id=2&page=1&count=30&type=now')
    const unavailable = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('no', { status: 503 }))
    await expect(local('LIHKG连登', 'F1').read({ page: null, args: {}, fetch: unavailable })).rejects.toThrow('LIHKG returned HTTP 503')
    const malformed = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ success: 1, response: {} }))
    await expect(local('LIHKG连登', 'F4').read({ page: null, args: {}, fetch: malformed })).rejects.toThrow('Invalid LIHKG hot threads')
    const broken = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('nope'))
    await expect(local('LIHKG连登', 'F1').read({ page: null, args: {}, fetch: broken })).rejects.toThrow('Invalid LIHKG latest threads')
  })

  it('reads a signed-in LIHKG following list and selected category or user', async () => {
    const following = local('LIHKG连登', 'F2')
    await expect(following.read({ page: null, args: {}, fetch })).rejects.toThrow('Platform response capture is unavailable')
    const goto = vi.fn(async () => {})
    const capture = (value: unknown, signedOut = false) => feedPageFixture({
      goto,
      evaluate: vi.fn(async () => signedOut),
      startNetworkCapture: async () => true,
      readNetworkCapture: async () => [{
        method: 'GET', url: 'https://lihkg.com/api_v2/thread/following?page=1&count=60', captureComplete: true,
        responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
        responsePreview: JSON.stringify(value),
      }],
    })
    const connected = capture(thread)
    expect(await following.read({ page: connected, args: {}, fetch })).toEqual([
      { id: '4176719', title: '熱門', url: 'https://lihkg.com/thread/4176719', publishedAt: new Date(1_793_863_638_000).toISOString() },
      { id: '8', title: 'Plain', url: 'https://lihkg.com/thread/8' },
    ])
    expect(goto).toHaveBeenCalledWith('https://lihkg.com/following')
    await expect(following.read({ page: capture({ success: 0, error_code: 4 }), args: {}, fetch })).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
    await expect(following.read({ page: capture(thread, true), args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(following.read({ page: capture({ success: 0 }), args: {}, fetch })).rejects.toThrow('Invalid LIHKG following')

    const category = local('LIHKG连登', 'F3')
    await expect(category.read({ page: null, args: { category: '99' }, fetch })).rejects.toThrow('Invalid LIHKG category')
    const categoryFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json(thread))
    await category.read({ page: null, args: { category: '5' }, fetch: categoryFetch })
    expect(categoryFetch.mock.calls[0]?.[0]).toBe('https://lihkg.com/api_v2/thread/category?cat_id=5&page=1&count=30&type=now')

    const user = local('LIHKG连登', 'F5')
    await expect(user.read({ page: null, args: { user: '01' }, fetch })).rejects.toThrow('Invalid LIHKG user')
    const userFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ success: 1, response: { items: [] } }))
    expect(await user.read({ page: null, args: { user: '362827' }, fetch: userFetch })).toEqual([])
    expect(userFetch.mock.calls[0]?.[0]).toBe('https://lihkg.com/api_v2/user/362827/thread?page=1&count=30')
  })

  it('reads Lagou job anchors after the site window and rejects the verification page', async () => {
    const jobs = local('拉勾招聘', 'F1')
    await expect(jobs.read({ page: null, args: {}, fetch })).rejects.toThrow('Lagou jobs require the site window')
    const goto = vi.fn(async (_input: string) => {})
    const evaluate = vi.fn(async (_input: string) => ({ rows: [
      { id: '42', title: ' Engineer ', url: 'https://www.lagou.com/wn/jobs/42.html' },
      { id: 'bad', title: 'Skip', url: 'https://www.lagou.com/wn/jobs/bad.html' },
    ] }))
    expect(await jobs.read({ page: page({ goto, evaluate }), args: {}, fetch })).toEqual([
      { id: '42', title: 'Engineer', url: 'https://www.lagou.com/wn/jobs/42.html' },
    ])
    expect(String(evaluate.mock.calls[0]?.[0])).toContain('aliyun_waf_aa')
    const ranked = vi.fn(async (_input: string) => {})
    await local('拉勾招聘', 'F4').read({ page: page({ goto: ranked, evaluate }), args: {}, fetch })
    expect(ranked.mock.calls[0]?.[0]).toBe('https://www.lagou.com/wn/jobs?px=default')
    const newest = vi.fn(async (_input: string) => {})
    await local('拉勾招聘', 'F5').read({ page: page({ goto: newest, evaluate }), args: {}, fetch })
    expect(newest.mock.calls[0]?.[0]).toBe('https://www.lagou.com/wn/jobs?px=new')
    await expect(jobs.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'waf' })) }), args: {}, fetch })).rejects.toThrow('Lagou returned a browser verification page')
    await expect(jobs.read({ page: page({ evaluate: vi.fn(async () => ({ rows: [] })) }), args: {}, fetch })).rejects.toThrow('Invalid Lagou jobs')
    await expect(jobs.read({ page: page({ evaluate: vi.fn(async () => ({})) }), args: {}, fetch })).rejects.toThrow('Invalid Lagou jobs')
  })

  it('reads titled Maimai job pages from the public sitemap and drops a page without a posting', async () => {
    const posting = '<script type="application/ld+json">{"@type":"JobPosting","title":" Agent ","url":"https://maimai.cn/n/job/geo/GoodToken1","datePosted":"2026-09-24T11:52:10+08:00"}</script>'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<sitemapindex><loc>https://maimai.cn/seo/jobs/55826b580c927f98029f99ce27340096/1/sitemap.xml</loc></sitemapindex>'))
      .mockResolvedValueOnce(new Response('<urlset><loc>https://maimai.cn/n/job/geo/GoodToken1</loc><loc>https://maimai.cn/n/job/geo/BadToken00</loc></urlset>'))
      .mockResolvedValueOnce(new Response(posting))
      .mockResolvedValueOnce(new Response('<html></html>'))
    expect(await local('脉脉招聘', 'F5').read({ page: null, args: {}, fetch })).toEqual([
      { id: 'GoodToken1', title: 'Agent', url: 'https://maimai.cn/n/job/geo/GoodToken1', publishedAt: '2026-09-24T11:52:10+08:00' },
    ])
    const missing = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('<html></html>'))
    await expect(local('脉脉招聘', 'F5').read({ page: null, args: {}, fetch: missing })).rejects.toThrow('Invalid Maimai jobs index')
    const unavailable = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('no', { status: 503 }))
    await expect(local('脉脉招聘', 'F5').read({ page: null, args: {}, fetch: unavailable })).rejects.toThrow('Maimai jobs index returned HTTP 503')
    const emptyList = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<loc>https://maimai.cn/seo/jobs/55826b580c927f98029f99ce27340096/1/sitemap.xml</loc>'))
      .mockResolvedValueOnce(new Response('<html></html>'))
    await expect(local('脉脉招聘', 'F5').read({ page: null, args: {}, fetch: emptyList })).rejects.toThrow('Invalid Maimai jobs sitemap')
    const brokenPosting = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<loc>https://maimai.cn/seo/jobs/55826b580c927f98029f99ce27340096/1/sitemap.xml</loc>'))
      .mockResolvedValueOnce(new Response('<urlset><loc>https://maimai.cn/n/job/geo/GoodToken1</loc></urlset>'))
      .mockResolvedValueOnce(new Response('<script type="application/ld+json">{</script>'))
    await expect(local('脉脉招聘', 'F5').read({ page: null, args: {}, fetch: brokenPosting })).rejects.toThrow('Invalid Maimai job')
    const sitemapDown = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<loc>https://maimai.cn/seo/jobs/55826b580c927f98029f99ce27340096/1/sitemap.xml</loc>'))
      .mockResolvedValueOnce(new Response('no', { status: 404 }))
    await expect(local('脉脉招聘', 'F5').read({ page: null, args: {}, fetch: sitemapDown })).rejects.toThrow('Maimai jobs sitemap returned HTTP 404')
    const jobDown = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<loc>https://maimai.cn/seo/jobs/55826b580c927f98029f99ce27340096/1/sitemap.xml</loc>'))
      .mockResolvedValueOnce(new Response('<urlset><loc>https://maimai.cn/n/job/geo/GoodToken1</loc></urlset>'))
      .mockResolvedValueOnce(new Response('no', { status: 404 }))
    await expect(local('脉脉招聘', 'F5').read({ page: null, args: {}, fetch: jobDown })).rejects.toThrow('Invalid Maimai jobs')
    const untitled = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<loc>https://maimai.cn/seo/jobs/55826b580c927f98029f99ce27340096/1/sitemap.xml</loc>'))
      .mockResolvedValueOnce(new Response('<urlset><loc>https://maimai.cn/n/job/geo/GoodToken1</loc></urlset>'))
      .mockResolvedValueOnce(new Response('<script type="application/ld+json">{"@type":"Organization","title":"Nope","url":"https://maimai.cn/n/job/geo/GoodToken1"}</script>'))
    await expect(local('脉脉招聘', 'F5').read({ page: null, args: {}, fetch: untitled })).rejects.toThrow('Invalid Maimai jobs')
  })

  it('reads NetEase, Fastmail, QQ, Yahoo, and iCloud mail from the signed-in page', async () => {
    const inbox = local('163邮箱', 'F2')
    await expect(inbox.read({ page: null, args: {}, fetch })).rejects.toThrow('NetEase mail requires a signed-in page')
    const xml = '<object><string name="id">m1</string><string name="subject">Hello &amp; co</string><string name="receivedDate">2026-11-05 09:00:00</string><boolean name="read">false</boolean><boolean name="star">true</boolean></object><object><string name="id">m2</string><string name="subject">Read</string><boolean name="read">true</boolean></object>'
    const evaluate = vi.fn(async (_input: string) => ({ text: xml }))
    expect(await inbox.read({ page: page({ evaluate }), args: {}, fetch })).toEqual([
      { id: 'm1', title: 'Hello & co', url: 'https://mail.163.com/js6/main.jsp?mid=m1', publishedAt: '2026-11-05 09:00:00' },
      { id: 'm2', title: 'Read', url: 'https://mail.163.com/js6/main.jsp?mid=m2' },
    ])
    expect(String(evaluate.mock.calls[0]?.[0])).toContain('mbox:listMessages')
    expect(await local('163邮箱', 'F5').read({ page: page({ evaluate: vi.fn(async () => ({ text: xml })) }), args: {}, fetch })).toEqual([
      { id: 'm1', title: 'Hello & co', url: 'https://mail.163.com/js6/main.jsp?mid=m1', publishedAt: '2026-11-05 09:00:00' },
    ])
    expect(await local('163邮箱', 'F6').read({ page: page({ evaluate: vi.fn(async () => ({ text: xml })) }), args: {}, fetch })).toEqual([
      { id: 'm1', title: 'Hello & co', url: 'https://mail.163.com/js6/main.jsp?mid=m1', publishedAt: '2026-11-05 09:00:00' },
    ])
    await expect(inbox.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'missing sid' })) }), args: {}, fetch })).rejects.toThrow('NetEase mail session is missing')
    await expect(inbox.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'http', status: 401 })) }), args: {}, fetch })).rejects.toThrow('NetEase mail returned HTTP 401')
    await expect(inbox.read({ page: page({ evaluate: vi.fn(async () => ({ text: '<html></html>' })) }), args: {}, fetch })).rejects.toThrow('Invalid NetEase messages')
    const netease126 = vi.fn(async () => ({ text: xml }))
    const row = await local('126邮箱', 'F2').read({ page: page({ evaluate: netease126 }), args: {}, fetch })
    if (!Array.isArray(row)) throw new Error('Expected NetEase message rows')
    expect(row[0]).toMatchObject({ url: 'https://mail.126.com/js6/main.jsp?mid=m1' })

    const fastmail = local('Fastmail', 'F2')
    await expect(fastmail.read({ page: null, args: {}, fetch })).rejects.toThrow('Fastmail requires a signed-in page')
    const fastmailEvaluate = vi.fn(async (_input: string) => ({ emails: [{ id: 'abc_1', subject: ' Inbox ', receivedAt: '2026-11-05T00:00:00Z' }, { id: 'x' }, { id: 'bad id', subject: 'Bare' }] }))
    expect(await fastmail.read({ page: page({ evaluate: fastmailEvaluate }), args: {}, fetch })).toEqual([
      { id: 'abc_1', title: 'Inbox', url: 'https://app.fastmail.com/mail/Inbox/abc_1', publishedAt: '2026-11-05T00:00:00Z' },
      { id: 'bad id', title: 'Bare' },
    ])
    expect(String(fastmailEvaluate.mock.calls[0]?.[0])).toContain('https://api.fastmail.com/jmap/session')
    const unread = vi.fn(async (_input: string) => ({ emails: [] }))
    await local('Fastmail', 'F5').read({ page: page({ evaluate: unread }), args: {}, fetch })
    expect(String(unread.mock.calls[0]?.[0])).toContain("notKeyword: '$seen'")
    const flagged = vi.fn(async (_input: string) => ({ emails: [] }))
    await local('Fastmail', 'F6').read({ page: page({ evaluate: flagged }), args: {}, fetch })
    expect(String(flagged.mock.calls[0]?.[0])).toContain("hasKeyword: '$flagged'")
    await expect(fastmail.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'http', status: 401 })) }), args: {}, fetch })).rejects.toThrow('Fastmail returned HTTP 401')
    await expect(fastmail.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'session' })) }), args: {}, fetch })).rejects.toThrow('Fastmail session is missing')
    await expect(fastmail.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'malformed' })) }), args: {}, fetch })).rejects.toThrow('Invalid Fastmail messages')

    const qq = local('QQ邮箱', 'F2')
    await expect(qq.read({ page: null, args: {}, fetch })).rejects.toThrow('QQ Mail requires a signed-in page')
    const qqEvaluate = vi.fn(async (_input: string) => ({ text: '{"ml":[{"id":"q1","subj":" Bill ","date":"2026-11-05"},{"id":"q2"}]}' }))
    expect(await qq.read({ page: page({ evaluate: qqEvaluate }), args: {}, fetch })).toEqual([
      { id: 'q1', title: 'Bill', publishedAt: '2026-11-05' },
    ])
    expect(String(qqEvaluate.mock.calls[0]?.[0])).toContain('folderid=1&page=0')
    const qqNew = vi.fn(async (_input: string) => ({ text: '{"list":[{"id":"q3","subject":"New"}]}' }))
    expect(await local('QQ邮箱', 'F5').read({ page: page({ evaluate: qqNew }), args: {}, fetch })).toEqual([{ id: 'q3', title: 'New' }])
    expect(String(qqNew.mock.calls[0]?.[0])).toContain('flag=new')
    const qqStar = vi.fn(async (_input: string) => ({ text: 'prefix {"ml":[]}' }))
    await local('QQ邮箱', 'F6').read({ page: page({ evaluate: qqStar }), args: {}, fetch })
    expect(String(qqStar.mock.calls[0]?.[0])).toContain('flag=star')
    await expect(qq.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'missing sid' })) }), args: {}, fetch })).rejects.toThrow('QQ Mail session is missing')
    await expect(qq.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'http', status: 500 })) }), args: {}, fetch })).rejects.toThrow('QQ Mail returned HTTP 500')
    await expect(qq.read({ page: page({ evaluate: vi.fn(async () => ({ text: 'not json' })) }), args: {}, fetch })).rejects.toThrow('Invalid QQ Mail messages')

    const yahoo = local('Yahoo Mail', 'F2')
    await expect(yahoo.read({ page: null, args: {}, fetch })).rejects.toThrow('Yahoo Mail requires a signed-in page')
    const yahooEvaluate = vi.fn(async (_input: string) => ({ messageGroups: [{ messages: [{ id: 'y1', subject: ' Group ', date: '2026-11-05' }, { id: 'y2' }] }, { name: 'empty' }] }))
    expect(await yahoo.read({ page: page({ evaluate: yahooEvaluate }), args: {}, fetch })).toEqual([
      { id: 'y1', title: 'Group', publishedAt: '2026-11-05' },
    ])
    expect(String(yahooEvaluate.mock.calls[0]?.[0])).toContain('/ws/v3/mailboxes/')
    const yahooUnread = vi.fn(async (_input: string) => ({ messages: [{ message: { id: 'y3', subject: 'Unread', receivedDate: '2026-11-05T00:00:00Z' } }] }))
    expect(await local('Yahoo Mail', 'F5').read({ page: page({ evaluate: yahooUnread }), args: {}, fetch })).toEqual([
      { id: 'y3', title: 'Unread', publishedAt: '2026-11-05T00:00:00Z' },
    ])
    expect(String(yahooUnread.mock.calls[0]?.[0])).toContain('filter=unread')
    const yahooStar = vi.fn(async (_input: string) => ({ messages: [] }))
    await local('Yahoo Mail', 'F6').read({ page: page({ evaluate: yahooStar }), args: {}, fetch })
    expect(String(yahooStar.mock.calls[0]?.[0])).toContain('filter=starred')
    await expect(yahoo.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'missing session' })) }), args: {}, fetch })).rejects.toThrow('Yahoo Mail session is missing')
    await expect(yahoo.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'http', status: 403 })) }), args: {}, fetch })).rejects.toThrow('Yahoo Mail returned HTTP 403')
    await expect(yahoo.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'malformed' })) }), args: {}, fetch })).rejects.toThrow('Invalid Yahoo Mail messages')

    const icloud = local('iCloud Mail', 'F2')
    await expect(icloud.read({ page: null, args: {}, fetch })).rejects.toThrow('iCloud Mail requires a signed-in page')
    const icloudEvaluate = vi.fn(async (_input: string) => ({ result: [{ guid: 'c1', subject: ' Note ', date: '2026-11-05' }, { uid: 'c2' }] }))
    expect(await icloud.read({ page: page({ evaluate: icloudEvaluate }), args: {}, fetch })).toEqual([
      { id: 'c1', title: 'Note', publishedAt: '2026-11-05' },
    ])
    expect(String(icloudEvaluate.mock.calls[0]?.[0])).toContain('https://setup.icloud.com/setup/ws/1/validate')
    expect(String(icloudEvaluate.mock.calls[0]?.[0])).toContain("guid: 'inbox'")
    const icloudUnread = vi.fn(async (_input: string) => ({ result: [] }))
    await local('iCloud Mail', 'F5').read({ page: page({ evaluate: icloudUnread }), args: {}, fetch })
    expect(String(icloudUnread.mock.calls[0]?.[0])).toContain("guid: 'unread'")
    const icloudFlagged = vi.fn(async (_input: string) => ({ result: [] }))
    await local('iCloud Mail', 'F6').read({ page: page({ evaluate: icloudFlagged }), args: {}, fetch })
    expect(String(icloudFlagged.mock.calls[0]?.[0])).toContain("guid: 'flagged'")
    await expect(icloud.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'http', status: 421 })) }), args: {}, fetch })).rejects.toThrow('iCloud Mail returned HTTP 421')
    await expect(icloud.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'session' })) }), args: {}, fetch })).rejects.toThrow('iCloud Mail session is missing')
    await expect(icloud.read({ page: page({ evaluate: vi.fn(async () => ({ error: 'malformed' })) }), args: {}, fetch })).rejects.toThrow('Invalid iCloud Mail messages')
  })
})
