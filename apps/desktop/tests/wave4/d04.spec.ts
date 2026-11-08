import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { wave4D04Feeds } from '../../src/feed-sources/wave4/d04.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

it('gives the OSChina catalog alias the exact signed-in following reader with its own identity', () => {
  const original = openCliFeedDescriptors.find(source => source.sourceName === '开源中国社区')
  const alias = openCliFeedDescriptors.find(source => source.sourceName === '开源中国OSChina')
  expect(original?.commands.F2?.authentication).toBe('required')
  expect(alias?.commands.F2).toBe(original?.commands.F2)
  expect(alias?.loginUrl).toBe(original?.loginUrl)
  expect(alias?.id).not.toBe(original?.id)
})

const endpoint = 'https://bizapi.csdn.net/silkroad-api/api/v2/assemble/list/channel/pc_follow_feed_v2'
const blog = (id: number) => ({ extend: {
  product_type: 'blog', title: `Article ${id}`, desc: 'Intro',
  url: `https://blog.csdn.net/author/article/details/${id}?ref=follow`,
} })
const capture = (offset: string, data: unknown, status = 200) => ({
  method: 'GET', url: `${endpoint}?size=20&offset_id=${offset}`, captureComplete: true,
  responseStatus: status, responsePreview: JSON.stringify({ code: status, data }),
})

describe('d04 desktop operations', () => {
  it('reads 51CTO articles from the official Following tab and verifies the browser account', async () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === '51CTO')
    const selected = source?.commands.F2
    if (!source || selected?.driver !== 'local' || !selected.authPage) throw new Error('Missing 51CTO Following tab')
    const blog = 'https://blog.51cto.com'
    const following = `${blog}/nav/following`
    const row = `<div class="article-item"><div class="titlebox"><a class="item_a" href="${blog}/author/15064241"><h3>Post</h3></a></div>
      <div class="content">Summary</div></div>`
    let html = `<article class="aList">${row}${row}</article><aside>${row.replace('15064241', '15064242')}</aside>`
    let actualUrl = blog
    let declaredUrl = following
    const dom = new JSDOM('', { url: blog, runScripts: 'outside-only' })
    const goto = vi.fn(async (target: string) => { actualUrl = target })
    const page = feedPageFixture({
      goto,
      evaluate: vi.fn((fn: () => unknown) => {
        dom.reconfigure({ url: actualUrl })
        dom.window.document.body.innerHTML = html
        dom.window.eval(`var isLogin=1; var userId="87"; var cururl=${JSON.stringify(declaredUrl)}`)
        return dom.window.eval(`(${fn.toString()})()`)
      }),
    })
    const context = { args: {}, page, fetch: vi.fn<typeof globalThis.fetch>() }
    try {
      await expect(selected.authPage.verifyActor(page)).resolves.toBe('87')
      await expect(selected.read(context)).resolves.toEqual([{
        id: '15064241', title: 'Post', summary: 'Summary', url: `${blog}/author/15064241`,
      }])
      expect(goto).toHaveBeenCalledWith(following)
      declaredUrl = blog
      await expect(selected.read(context)).rejects.toThrow('51CTO followed blog posts are unavailable')
      declaredUrl = following
      html = '<article class="aList"><div class="noList"><p>暂无文章</p></div></article>'
      await expect(selected.read(context)).resolves.toEqual([])
      html = '<h1>Security Verification</h1>'
      await expect(selected.read(context)).rejects.toThrow('51CTO followed blog posts are unavailable')
    } finally {
      dom.window.close()
    }
  })

  it('searches the anonymous Liepin results for the selected keyword and isolates unrelated links', async () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === '猎聘')
    const command = source?.search?.command
    if (!source || !command) throw new Error('Missing Liepin search')
    expect(source.search?.flow).toBe('F5')
    expect(command.authentication).toBe('anonymous')
    let actualUrl = ''
    let html = ''
    const query = 'Java & Go'
    const origin = 'https://www.liepin.com'
    const job = (href: string, hidden = false) => `<div class="jobCardPcContainer"${hidden ? ' style="display:none"' : ''}><a data-nick="job-detail-job-info" href="${href}"><div class="jobTitleBox"><span title="Java role">Java role</span></div></a></div>`
    const results = (contents: string) => `<input placeholder="搜索职位、公司" value="Java &amp; Go"><section class="content-left-section">${contents}</section>${job('/job/99999999.shtml')}`
    const page = Object.assign({} as IPage, {
      goto: vi.fn(async (target: string) => { actualUrl ||= target }),
      evaluate: vi.fn((fn: (arg: object) => unknown, input: object) => {
        const { window } = new JSDOM(html, { url: actualUrl, runScripts: 'outside-only' })
        try {
          const result: unknown = window.eval(`(${fn.toString()})(${JSON.stringify(input)})`)
          return result
        } finally {
          window.close()
        }
      }),
    })
    html = results(`<div class="job-list-box">${job('https://outside.invalid/job/99999999.shtml')}${job('/job/88888888.shtml', true)}${job('/job/12345678.shtml?tracking=1')}${job('/job/12345678.shtml')}${job('/lptjob/12345678?tracking=2')}${job('/a/12345678.shtml?tracking=3')}</div>`)
    const run = () => runFeedCommand(source, command, page, 5, 4096, query)
    await expect(run()).resolves.toEqual([
      { id: '12345678', title: 'Java role', url: `${origin}/job/12345678.shtml` },
      { id: 'parttime:12345678', title: 'Java role', url: `${origin}/lptjob/12345678` },
      { id: 'headhunter:12345678', title: 'Java role', url: `${origin}/a/12345678.shtml` },
    ])
    expect(actualUrl).toBe(`${origin}/zhaopin/?key=Java+%26+Go`)
    html = results('<div class="ant-empty-description">非常抱歉！暂时没有合适的职位</div>')
    await expect(run()).resolves.toEqual([])
    actualUrl = `${origin}/zhaopin/?key=other`
    await expect(run()).rejects.toThrow('different search page')
    actualUrl = ''
    html = results(`<div class="job-list-box">${job('/company/99999999/')}</div>`)
    await expect(run()).rejects.toThrow('supported job results')
  })

  it.each(['Boss直聘', 'BOSS直聘职位流'])('captures only %s seeker recommendations and follows the native second page', async (sourceName) => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === sourceName)
    const command = source?.commands.F1
    if (!source || !command || command.driver !== 'local') throw new Error('Missing BOSS recommendations')
    const origin = 'https://www.zhipin.com'
    const path = '/wapi/zpgeek/pc/recommend/job/list.json'
    const recommendation = (encryptJobId: string, jobName: string) => ({ encryptJobId, jobName, cityName: '上海', brandName: 'Example', salaryDesc: '15-20K' })
    const captured = (page: number, payload: unknown, endpoint = path) => ({
      method: 'GET', url: `${origin}${endpoint}?page=${page}&pageSize=15`, captureComplete: true,
      responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false, responsePreview: JSON.stringify(payload),
    })
    const first = recommendation('exampleJob1', 'First role')
    const second = recommendation('exampleJob2', 'Second role')
    const success = (hasMore: boolean, ...jobList: unknown[]) => ({ code: 0, zpData: { jobList, hasMore } })
    const page = Object.assign({} as IPage, {
      getCookies: vi.fn().mockResolvedValue([{ name: 'wt2' }]),
      startNetworkCapture: vi.fn().mockResolvedValue(true),
      readNetworkCapture: vi.fn().mockResolvedValueOnce([
        captured(1, success(true, second), '/wapi/zpgeek/search/joblist.json'), captured(1, success(true, first)),
      ]).mockResolvedValueOnce([captured(2, success(false, first, second))]),
      goto: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue(true),
    })
    await expect(runFeedCommand(source, command, page, 10, 4096)).resolves.toEqual([
      { id: first.encryptJobId, title: first.jobName, url: `${origin}/job_detail/${first.encryptJobId}.html`, summary: 'Example · 上海 · 15-20K' },
      { id: second.encryptJobId, title: second.jobName, url: `${origin}/job_detail/${second.encryptJobId}.html`, summary: 'Example · 上海 · 15-20K' },
    ])
    expect(page.goto).toHaveBeenCalledWith(`${origin}/web/geek/job-recommend`)
    expect(page.startNetworkCapture.mock.calls).toEqual([[path], [path]])
    expect(page.evaluate).toHaveBeenCalledOnce()
    page.getCookies.mockResolvedValueOnce([])
    await expect(runFeedCommand(source, command, page, 10, 4096)).rejects.toThrow(FeedAuthRequiredError)
    page.readNetworkCapture.mockResolvedValueOnce([captured(1, { code: 37, message: '您的环境存在异常.' })])
    await expect(runFeedCommand(source, command, page, 10, 4096)).rejects.toThrow('BOSS rejected the browser environment')
  })

  it.each(['Boss直聘', 'BOSS直聘职位流'])('reads the selected company openings on %s', async (sourceName) => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === sourceName)
    const command = source?.commands.F5
    if (!source || command?.driver !== 'local') throw new Error('Missing BOSS employer openings')
    const origin = 'https://www.zhipin.com'
    const employer = 'aab883b688eb811803Vy2tS-E1A~'
    const job = '30eebf82696952db03J52926FlFT'
    const company = `${origin}/companys/${employer}.html`
    const exactJob = `${origin}/job_detail/${job}.html`
    const markup = `<h1>福建新梓芽科技有限公司</h1><h3>在招职位</h3><ul>
      <li><a href="/job_detail/${job}.html?source=company"><span>人事经理/绩效</span><span>莆田</span></a></li>
      <li><a href="/job_detail/${job}.html">Duplicate</a></li>
      <li><a href="https://example.org/job_detail/foreign0000.html">Foreign job</a></li>
      </ul><a href="/gongsi/job/9aad85440a6521da1HF40ty7E1c~.html">查看更多</a>
      <h3>推荐职位</h3><ul><li><a href="/job_detail/otherEmployer123.html">Other employer</a></li></ul>`
    const dom = new JSDOM(markup, { url: origin, runScripts: 'outside-only' })
    let redirect: string | undefined
    const navigate = vi.fn((target: string) => { dom.reconfigure({ url: redirect ?? target }) })
    const page = feedPageFixture({
      goto: navigate,
      evaluate: (fn: (...args: never[]) => unknown, ...args: unknown[]) => {
        dom.window.Reflect.set(dom.window, 'fixtureArgs', args)
        return dom.window.eval(`(${fn.toString()})(...fixtureArgs)`)
      },
    })
    const run = (input?: string) => runFeedCommand(source, command, page, 10, 4096, input)
    try {
      await expect(run(company)).resolves.toEqual([{ id: job, title: '人事经理/绩效', url: exactJob }])
      await expect(run(employer)).resolves.toHaveLength(1)
      await expect(run()).rejects.toThrow('Invalid feed resource')
      await expect(run('https://example.org/companys/aab883b688eb811803Vy2tS-E1A~.html')).rejects.toThrow('Invalid feed resource')
      expect(navigate.mock.calls).toEqual([[company], [company]])
      redirect = `${origin}/companys/16279fe233f9741d1nZ_3du9FFc~.html`
      await expect(run(company)).rejects.toThrow('BOSS did not return the requested employer openings')
      redirect = `${origin}/web/passport/zp/verify.html`
      await expect(run(company)).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
      redirect = 'https://login.zhipin.com/'
      await expect(run(company)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      redirect = undefined
      dom.window.document.querySelector('ul')?.remove()
      await expect(run(company)).rejects.toThrow('BOSS did not return the requested employer openings')
    } finally {
      dom.window.close()
    }
  })

  it('reads the signed-in Tencent community following tab and rejects the cloud-only session', async () => {
    const command = wave4D04Feeds.find(entry => entry.sourceName === '腾讯云开发者社区')?.commands.F2
    if (!command || command.driver !== 'local') throw new Error('Missing Tencent following')
    const origin = 'https://developer.cloud.tencent.com'
    const page = Object.assign({} as IPage, { evaluate: vi.fn().mockResolvedValue(origin) })
    const article = { articleId: 101, title: 'A followed article', status: 2, createTime: 1599548535, summary: 'Excerpt' }
    const second = { ...article, articleId: 102, title: 'Another followed article' }
    const account = () => Response.json({ isLogined: true, isQCommunityLogined: true, isDifferentUin: false })
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(account())
      .mockResolvedValueOnce(Response.json({ list: [article], total: 11 }))
      .mockResolvedValueOnce(Response.json({ list: [article, second], total: 11 }))
    const context = { page, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
    const items = await command.read(context)
    expect(items).toEqual([
      { id: '101', title: article.title, url: 'https://cloud.tencent.com/developer/article/101', summary: 'Excerpt', publishedAt: '2020-09-08T07:02:15.000Z' },
      { id: '102', title: second.title, url: 'https://cloud.tencent.com/developer/article/102', summary: 'Excerpt', publishedAt: '2020-09-08T07:02:15.000Z' },
    ])
    expect(sessionFetch.mock.calls.map(([url, init]) => [requestUrl(url), jsonValue(init?.body)])).toEqual([
      [`${origin}/api/user/session`, {}],
      [`${origin}/api/home/article-list`, { page: 1, pagesize: 10, classifyId: 0, type: 'follow' }],
      [`${origin}/api/home/article-list`, { page: 2, pagesize: 10, classifyId: 0, type: 'follow' }],
    ])
    expect(context.fetch).not.toHaveBeenCalled()
    sessionFetch.mockClear().mockResolvedValueOnce(Response.json({ isLogined: true, isQCommunityLogined: false }))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledOnce()
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(Response.json({ list: [article], total: 11 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
  })

  it('collects Huawei followed authors and tags for the same verified community account', async () => {
    const command = wave4D04Feeds.find(entry => entry.sourceName === '华为云开发者联盟')?.commands.F2
    if (!command || command.driver !== 'local') throw new Error('Missing Huawei following')
    const origin = 'https://bbs.huaweicloud.com'
    const page = Object.assign({} as IPage, { evaluate: vi.fn().mockResolvedValue(origin) })
    const account = (id: number) => Response.json({ id })
    const row = (id: number, title: string) =>
      `<div class="blogs-item"><a id="ydcomm_blog_title_0" class="blogs-title two-line" title="${title}" href="/blogs/${id}">${title}</a>
      <span class="blogs-create-time">2026/10/26</span></div>`
    const fragment = (last: number, ...rows: string[]) =>
      new Response(`<div class="norecommend-blog-block blog-page-block" data-islastPage="${last}">${rows.join('')}</div>`)
    const empty = () => new Response('<div class="no-data-box no-blogs-data  no-focus-data"><div class="text">暂无数据</div></div>')
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(account(1234567)).mockResolvedValueOnce(fragment(0, row(3456, 'Author &amp; post')))
      .mockResolvedValueOnce(fragment(1, row(4567, 'Older author post')))
      .mockResolvedValueOnce(fragment(1, row(4567, 'Overlap'), row(5678, 'Tag post'))).mockResolvedValueOnce(account(1234567))
    const context = { page, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
    expect((await command.read(context) as { id: string; title: string }[]).map(row => [row.id, row.title])).toEqual([
      ['3456', 'Author & post'], ['4567', 'Older author post'], ['5678', 'Tag post'],
    ])
    expect(sessionFetch.mock.calls.slice(1, 4).map(([input]) => requestUrl(input))).toEqual([
      `${origin}/rest/cbc/ecocommunity/community/get-my-follower-blog-list?page_no=1&page_size=15&user_id=`,
      `${origin}/rest/cbc/ecocommunity/community/get-my-follower-blog-list?page_no=2&page_size=15&user_id=`,
      `${origin}/rest/cbc/ecocommunity/community/get-my-attend-tag-blogs?page_no=1&page_size=15&tag_id=`,
    ])
    expect(context.fetch).not.toHaveBeenCalled()
    sessionFetch.mockResolvedValueOnce(account(1234567)).mockResolvedValueOnce(empty()).mockResolvedValueOnce(empty())
      .mockResolvedValueOnce(account(7654321))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(account(1234567))
      .mockResolvedValueOnce(new Response(`<div class="recommend-blog-block blog-page-block" data-islastPage="1">${row(3456, 'Recommended')}</div>`))
    await expect(command.read(context)).rejects.toThrow('Invalid Huawei Cloud following list')
  })

  it('reads the published Datawhale document through an approved asset host', async () => {
    const detail = wave4D04Feeds.find(entry => entry.sourceName === 'Datawhale社区')?.detail?.command
    if (!detail || detail.driver !== 'local') throw new Error('Missing Datawhale article command')
    const target = 'https://www.datawhale.cn/article/757'
    const asset = 'https://assets.datawhale.cn/dipwap/6a53e7bd-4c80-4b12-be80-afab2fa0b845.json'
    const article = { id: 757, title: 'An article', onShelve: true, editorType: 'DIPWAP', contentUrl: asset }
    const metadata = (data: unknown) => Response.json({ code: 0, data })
    const paragraph = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] })
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(metadata(article))
      .mockResolvedValueOnce(Response.json({ type: 'doc', content: [
        paragraph('Opening paragraph.'), { type: 'callout', content: [paragraph('Body text.')] },
      ] }))
    const context = { page: null, args: { target }, fetch, sessionFetch: null }
    await expect(detail.read(context)).resolves.toEqual([{
      id: '757', title: 'An article', url: target, content: { text: 'Opening paragraph.\nBody text.', format: 'text' },
    }])
    expect(fetch.mock.calls.map(([url]) => requestUrl(url))).toEqual(['https://backend.datawhale.cn/api/article/v2/query?id=757', asset])
    fetch.mockClear().mockResolvedValueOnce(metadata({ ...article, contentUrl: 'https://evil.test/dipwap/6a53e7bd-4c80-4b12-be80-afab2fa0b845.json' }))
    await expect(detail.read(context)).rejects.toThrow('Invalid Datawhale article')
    expect(fetch).toHaveBeenCalledTimes(1)
    fetch.mockResolvedValueOnce(metadata({ ...article, id: 756 }))
    await expect(detail.read(context)).rejects.toThrow('Invalid Datawhale article')
  })

  it('reads project activities for the connected Datawhale account membership only', async () => {
    const command = openCliFeedDescriptors.find(entry => entry.sourceName === 'Datawhale社区')?.commands.F2
    if (!command || command.driver !== 'local') throw new Error('Missing Datawhale following command')
    const origin = 'https://contributor.datawhale.cn'
    expect(command.authStorage).toEqual({ origin, names: ['access_token'] })
    expect(command.networkOrigins).toEqual([origin])
    expect(command.maxRequests).toBe(3)
    const page = Object.assign({} as IPage, { evaluate: vi.fn().mockResolvedValue('fixture.token') })
    const account = (id: number) => Response.json({ id })
    const activity = (id: number, followed: boolean, joined: boolean) => ({
      id: `published-${id}`, title: `Activity ${id}`, detail: 'Visible event detail', created_at: `2026-11-0${id}T08:00:00Z`,
      project: { id, is_followed: followed, is_joined: joined, project_status: 'prepublished' },
    })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account(25))
      .mockResolvedValueOnce(Response.json([activity(1, true, false), activity(2, false, false), activity(3, false, true),
        activity(3, false, true)]))
      .mockResolvedValueOnce(account(25))
    const context = { page, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
    await expect(command.read(context)).resolves.toEqual([
      { id: 'project:3:published-3', title: 'Activity 3', url: `${origin}/arena/builds/3`, publishedAt: '2026-11-03T08:00:00.000Z', summary: 'Visible event detail' },
      { id: 'project:1:published-1', title: 'Activity 1', url: `${origin}/arena?project=1`, publishedAt: '2026-11-01T08:00:00.000Z', summary: 'Visible event detail' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      `${origin}/api/v1/users/me`, `${origin}/api/v1/arena/feed`, `${origin}/api/v1/users/me`,
    ])
    expect(sessionFetch.mock.calls[1]?.[1]?.headers).toMatchObject({ authorization: 'Bearer fixture.token' })
    expect(context.fetch).not.toHaveBeenCalled()
    sessionFetch.mockResolvedValueOnce(account(25)).mockResolvedValueOnce(Response.json([])).mockResolvedValueOnce(account(37))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(account(25)).mockResolvedValueOnce(Response.json([{ project: { id: 1 } }]))
    await expect(command.read(context)).rejects.toThrow('Invalid Datawhale project activity membership')
  })

  it('reads published articles from the connected Aliyun account’s actual followed authors', async () => {
    const command = openCliFeedDescriptors.find(entry => entry.sourceName === '阿里云开发者社区')?.commands.F2
    if (!command || command.driver !== 'local') throw new Error('Missing Aliyun following command')
    const origin = 'https://developer.aliyun.com'
    expect(command.authCookies).toEqual({
      url: `${origin}/developer/api/my/user/getUser`, names: [['login_aliyunid_pk', 'login_apsaraid_pk']], verifyActor: anyFunction,
    })
    const payload = (data: unknown) => Response.json({ success: true, data })
    const account = (uccId = 'currentuser1') => payload({ uccId })
    const authors = (total: number, ...ids: string[]) => payload({ total, list: ids.map(uccId => ({ uccId })) })
    const firstAuthor = 'firstauthor1'
    const firstPage = [firstAuthor, ...Array.from({ length: 19 }, (_, index) => `authorfixture${index}`)]
    const article = (uccId: string, articleId: string, day: number, status = 0) => ({
      uccId, articleId, title: `Article ${articleId}`, createTime: `2026-11-0${day} 10:00:00`, status: { value: status },
      link: `${origin}/article/${articleId}`, intro: 'Published introduction',
    })
    const discussion = (id: string, developerAnswer: object | null) => ({
      id, source: 'ask', title: 'Public discussion', link: `${origin}/ask/${id}`,
      gmtCreated: '2026-11-03 11:00:00', developerAnswer,
    })
    const group = (...list: unknown[]) => payload([{ time: '2026年11月', list }])
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(account()).mockResolvedValueOnce(authors(21, ...firstPage)).mockResolvedValueOnce(authors(21, 'secondauthor1'))
      .mockResolvedValueOnce(payload([article('firstauthor1', '1111', 1), article('firstauthor1', '3333', 3, 1)]))
      .mockResolvedValueOnce(group(discussion('4444', null)))
    for (let index = 1; index < firstPage.length; index++) sessionFetch.mockResolvedValueOnce(payload([])).mockResolvedValueOnce(group())
    sessionFetch.mockResolvedValueOnce(payload([article('secondauthor1', '2222', 2)]))
      .mockResolvedValueOnce(group(discussion('4444', { id: 5555, questionId: 4444, uccId: 'secondauthor1' })))
      .mockResolvedValueOnce(account())
    const context = { page: null, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
    await expect(command.read(context)).resolves.toEqual([
      { id: 'ask:4444', title: 'Public discussion', url: `${origin}/ask/4444`, publishedAt: '2026-11-03T03:00:00.000Z' },
      { id: 'answer:4444:5555', title: 'Public discussion', url: `${origin}/ask/4444`, publishedAt: '2026-11-03T03:00:00.000Z' },
      { id: 'article:2222', title: 'Article 2222', url: `${origin}/article/2222`, publishedAt: '2026-11-02T02:00:00.000Z', summary: 'Published introduction' },
      { id: 'article:1111', title: 'Article 1111', url: `${origin}/article/1111`, publishedAt: '2026-11-01T02:00:00.000Z', summary: 'Published introduction' },
    ])
    const urls = sessionFetch.mock.calls.map(([url]) => requestUrl(url))
    expect(urls.slice(0, 5)).toEqual([
      `${origin}/developer/api/my/user/getUser`,
      `${origin}/developer/api/profile/expert/getfollowList?uccId=currentuser1&pageNum=1&pageSize=20`,
      `${origin}/developer/api/profile/expert/getfollowList?uccId=currentuser1&pageNum=2&pageSize=20`,
      `${origin}/developer/api/article/listProfileArticles?uccId=firstauthor1&pageNum=1&pageSize=20`,
      `${origin}/developer/api/profile/listProfileDynamic?uccId=firstauthor1&pageNum=1&pageSize=20`,
    ])
    expect(urls.slice(-3)).toEqual([
      `${origin}/developer/api/article/listProfileArticles?uccId=secondauthor1&pageNum=1&pageSize=20`,
      `${origin}/developer/api/profile/listProfileDynamic?uccId=secondauthor1&pageNum=1&pageSize=20`,
      `${origin}/developer/api/my/user/getUser`,
    ])
    expect(context.fetch).not.toHaveBeenCalled()
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(authors(0)).mockResolvedValueOnce(account('otheraccount1'))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(Response.json({ code: '40001', success: false }))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(authors(1, 'firstauthor1'))
      .mockResolvedValueOnce(payload([article('secondauthor1', '4444', 3)])).mockResolvedValueOnce(group())
    await expect(command.read(context)).rejects.toThrow('Mismatched Aliyun author article')
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(authors(1, 'firstauthor1')).mockResolvedValueOnce(payload([]))
      .mockResolvedValueOnce(group(discussion('4444', { id: 5555, questionId: 4444, uccId: 'secondauthor1' })))
    await expect(command.read(context)).rejects.toThrow('Mismatched Aliyun author answer')
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(authors(21, ...firstPage))
      .mockResolvedValueOnce(authors(21, firstAuthor))
    await expect(command.read(context)).rejects.toThrow('Invalid Aliyun followed author')

  })

  it('reads articles only from the selected Aliyun group with an exact native followed state', async () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === '阿里云开发者社区')
    const command = source?.commands.F2
    if (!source || command?.driver !== 'local') throw new Error('Missing Aliyun following command')
    const url = 'https://developer.aliyun.com/group/aios/'
    const dom = new JSDOM('', { url, runScripts: 'outside-only' })
    let marker = 'followed'
    let icon = 'colorPic'
    let nativeId = '29'
    let currentAccount = 'currentuser1'
    let currentGroup = 'aios'
    let signedIn = true
    const identity = (uccId: string) => Response.json({ success: true, data: { uccId } })
    const sessionFetch = vi.fn<typeof fetch>().mockImplementation(async () => identity(currentAccount))
    const goto = vi.fn(async (target: string) => { expect([`${source.origin}/`, url]).toContain(target) })
    const page = feedPageFixture({
      goto,
      wait: vi.fn(async ({ selector }) => { expect(selector).toContain('developer-external-community-domain') }),
      evaluate: vi.fn((fn: (data: object) => unknown, data: object) => {
        if ('key' in data && 'url' in data && typeof data.url === 'string') {
          const endpoint = new URL(data.url)
          expect(endpoint.origin).toBe(source.origin)
          const payload = endpoint.pathname === '/developer/api/my/user/getUser' ? { uccId: currentAccount }
            : endpoint.pathname === '/developer/api/profile/expert/getfollowList' ? { total: 0, list: [] } : undefined
          if (!payload) throw new Error('Unexpected Aliyun browser request')
          return { status: 200, headers: [['content-type', 'application/json']], bytes: [...Buffer.from(JSON.stringify({ success: true, data: payload }))] }
        }
        dom.window.document.head.innerHTML = `<link rel="canonical" href="${url}">`
        dom.window.document.body.innerHTML = `<main id="community-detail">
          <div class="community-folow-btn ${marker}">${marker ? '已关注' : '+关注'}</div>
          <div id="action-btns"><div class="btn-collect" data-action-code="aliyun-public-favorite" data-bizcategory="developer-external-community-domain" data-object-id="${nativeId}">
            <div class="action-pic action-collection-${icon}"></div>
          </div></div><section class="community-detail-content">
            <a class="community-tabs-item active" href="/group/aios/">最新</a>
            <div class="community-list"><div class="feed-item" data-id="1687818">
              <a class="feed-item-content-title" href="/article/1687818?ex=bigdata"><h3>OpenSearch 向量检索</h3></a>
              <div class="feed-item-content-desc">向量检索实践</div>
            </div><div class="feed-item" data-id="11"><a class="feed-item-content-title" href="/live/11"><h3>Video</h3></a></div></div>
          </section></main><aside><a class="feed-item-content-title" href="/article/99"><h3>Unrelated</h3></a></aside>`
        dom.window.eval(`var GLOBAL_CONFIG = ${JSON.stringify({ domainId: 29, exDomainCode: currentGroup, feedType: 'all', isLogin: signedIn })}`)
        return dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)
      }),
    })
    const read = (group = url) => command.read({ args: { group }, page, fetch, sessionFetch })
    try {
      const timing = { signal: new AbortController().signal, timeoutMs: 1000 }
      await expect(runFeedCommand(source, command, page, 20, 16384, undefined, timing)).resolves.toEqual([])
      expect(goto).toHaveBeenCalledExactlyOnceWith(`${source.origin}/`)
      const selectedItems = [{
        id: 'article:1687818', title: 'OpenSearch 向量检索', summary: '向量检索实践', url: 'https://developer.aliyun.com/article/1687818',
      }]
      await expect(runFeedCommand(source, command, page, 20, 16384, url, timing)).resolves.toEqual(selectedItems)
      await expect(runFeedCommand(source, command, page, 20, 16384, 'https://example.com/group/aios/', timing))
        .rejects.toThrow('Invalid feed resource')
      await expect(read()).resolves.toEqual(selectedItems)
      expect(sessionFetch).toHaveBeenCalledTimes(2)
      await expect(read('https://example.com/group/aios/')).rejects.toThrow('Invalid Aliyun group')
      await expect(read('aios')).resolves.toHaveLength(1)
      marker = ''
      icon = 'normalPic'
      await expect(read()).rejects.toThrow('is not followed')
      marker = 'followed'
      await expect(read()).rejects.toThrow('did not return the selected followed group')
      icon = 'colorPic'
      nativeId = '30'
      await expect(read()).rejects.toThrow('did not return the selected followed group')
      nativeId = '29'
      currentGroup = 'another_group'
      await expect(read()).rejects.toThrow('did not return the selected followed group')
      currentGroup = 'aios'
      signedIn = false
      await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
      signedIn = true
      currentAccount = 'otheraccount1'
      sessionFetch.mockResolvedValueOnce(identity('currentuser1'))
      await expect(read()).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      dom.window.close()
    }
  })

  it('waits for the exact Aliyun article’s native Lark body', async () => {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === '阿里云开发者社区')
    if (!source?.detail) throw new Error('Missing Aliyun detail command')
    const url = 'https://developer.aliyun.com/article/1687818'
    const metadata = { url, title: 'OpenSearch 向量检索', awaitingLark: true }
    const evaluate = vi.fn().mockResolvedValueOnce(metadata).mockResolvedValueOnce({ ...metadata, content: 'Native hydrated text' })
    const wait = vi.fn(async () => {})
    const page = feedPageFixture({ goto: vi.fn(async () => {}), wait, evaluate })
    await expect(runFeedCommand(source, source.detail.command, page, 1, 16384, url)).resolves.toEqual([{
      id: 'article:1687818', url, title: metadata.title, content: { format: 'text', text: 'Native hydrated text' },
    }])
    expect(wait).toHaveBeenCalledExactlyOnceWith({ selector: '#lark-content :is(p,h1,h2,h3,pre,li,table)' })
    evaluate.mockResolvedValueOnce(metadata).mockResolvedValueOnce({ ...metadata, url: 'https://developer.aliyun.com/article/1687819', content: 'Other article' })
    await expect(runFeedCommand(source, source.detail.command, page, 1, 16384, url)).rejects.toThrow('Invalid Aliyun item')

    const dom = new JSDOM('<h1 class="article-title">Title</h1><div class="article-content"><div class="article-inner" id="lark-content"></div></div>',
      { url, runScripts: 'outside-only' })
    try {
      const body = dom.window.document.getElementById('lark-content')
      if (!body) throw new Error('Missing Lark fixture body')
      Object.defineProperty(body, 'innerText', { value: 'Hydrated foreign article' })
      dom.window.eval('var GLOBAL_CONFIG = { articleId: "1687819", needLarkJs: true }')
      const wrongArticle = feedPageFixture({ goto: vi.fn(async () => {}), evaluate: (fn: (data: object) => unknown, data: object) =>
        dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`) })
      await expect(runFeedCommand(source, source.detail.command, wrongArticle, 1, 16384, url)).rejects.toThrow('Invalid Aliyun item')
    } finally { dom.window.close() }
  })

  it('collects Baidu AI Cloud author articles and the provider’s followed activity notices', async () => {
    const command = openCliFeedDescriptors.find(entry => entry.sourceName === '百度智能云社区')?.commands.F2
    if (!command || command.driver !== 'local') throw new Error('Missing Baidu AI Cloud following command')
    const origin = 'https://developer.baidu.com'
    expect(command.authCookies).toEqual({
      url: `${origin}/api/bce_developer/user_center/userinfo`, names: [['BDUSS', 'BAIDUID']], verifyActor: anyFunction,
    })
    const account = (id = 810) => Response.json({ success: true, status: 200, result: { id } })
    const rows = (...result: unknown[]) => Response.json({ success: true, status: 200, page: { result } })
    const page = (pageNo: number, pageSize: number, totalCount: number, ...result: unknown[]) =>
      Response.json({ success: true, status: 200, page: { pageNo, pageSize, totalCount, result } })
    const denied = () => Response.json({ success: false, status: 302, error: { code: 'Not Authorized' } })
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account())
      .mockResolvedValueOnce(page(1, 10, 11, ...Array.from({ length: 10 }, (_, index) => ({ userId: index + 1 }))))
      .mockResolvedValueOnce(page(2, 10, 11, { userId: 123 }))
    for (let index = 0; index < 10; index++) sessionFetch.mockResolvedValueOnce(rows())
    sessionFetch.mockResolvedValueOnce(rows(
      { authorId: 123, id: 311, title: 'Current article', status: 'PUBLISHED', updatedAt: '2026-11-05T08:30:00Z' },
      { authorId: 123, id: 312, title: 'Draft', status: 'DRAFT', updatedAt: '2026-11-05T08:35:00Z' },
    )).mockResolvedValueOnce(page(1, 20, 24,
      ...Array.from({ length: 19 }, (_, index) => ({ id: index + 1, type: 'COLLECTED_ARTICLE_UPDATED' })),
      { id: 905, type: 'QUESTION_ANSWERED' },
    )).mockResolvedValueOnce(page(2, 20, 24,
      { id: 900, type: 'TAG_ARTICLE_PUBLISHED', articleId: 701, articleTitle: 'Followed tag', createdAt: '2026-11-05T08:40:00Z' },
      { id: 901, type: 'AUTHOR_ARTICLE_PUBLISHED', articleId: 311, articleTitle: 'Duplicate', createdAt: '2026-11-05T08:39:00Z' },
      { id: 902, type: 'AUTHOR_QUESTION_PUBLISHED', questionId: 313, questionTitle: 'New question', createdAt: '2026-11-05T08:42:00Z' },
      { id: 903, type: 'FOLLOWED_QUESTION_ANSWERED', questionId: 313, questionTitle: 'New question', createdAt: '2026-11-05T08:41:00Z' },
    )).mockResolvedValueOnce(account())
    const context = { page: null, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
    await expect(command.read(context)).resolves.toEqual([
      { id: 'question:313', title: 'New question', url: `${origin}/question/detail.html?id=313`, publishedAt: '2026-11-05T08:42:00.000Z' },
      { id: 'answer-notice:903', title: 'New question', url: `${origin}/question/detail.html?p=answer&id=313`, publishedAt: '2026-11-05T08:41:00.000Z' },
      { id: '701', title: 'Followed tag', url: `${origin}/article/detail.html?id=701`, publishedAt: '2026-11-05T08:40:00.000Z' },
      { id: '311', title: 'Current article', url: `${origin}/article/detail.html?id=311`, publishedAt: '2026-11-05T08:30:00.000Z' },
    ])
    const urls = sessionFetch.mock.calls.map(([url]) => requestUrl(url))
    expect(urls.slice(0, 3)).toEqual([
      `${origin}/api/bce_developer/user_center/userinfo`,
      `${origin}/api/bce_developer/user_center/follow?type=FOLLOW&pageNo=1&pageSize=10`,
      `${origin}/api/bce_developer/user_center/follow?type=FOLLOW&pageNo=2&pageSize=10`,
    ])
    expect(urls.slice(-4)).toEqual([
      `${origin}/api/bce_developer/article/list?authorId=123&pageNo=1&pageSize=20`,
      `${origin}/api/bce_developer/user_center/message?status=ALL&pageNo=1&pageSize=20`,
      `${origin}/api/bce_developer/user_center/message?status=ALL&pageNo=2&pageSize=20`,
      `${origin}/api/bce_developer/user_center/userinfo`,
    ])
    expect(context.fetch).not.toHaveBeenCalled()
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(denied())
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(page(1, 10, 0)).mockResolvedValueOnce(page(1, 20, 0))
      .mockResolvedValueOnce(account(811))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(page(1, 10, 1, { userId: 123 }))
      .mockResolvedValueOnce(rows({ authorId: 124 }))
    await expect(command.read(context)).rejects.toThrow('Mismatched Baidu AI Cloud author article')
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(page(2, 10, 1, { userId: 123 }))
    await expect(command.read(context)).rejects.toThrow('Incomplete Baidu AI Cloud following page')

  })

  it('reads only DeepShare subscribed columns with a visible latest update', async () => {
    const command = openCliFeedDescriptors.find(entry => entry.sourceName === '深度之眼')?.commands.F2
    if (!command || command.driver !== 'local') throw new Error('Missing DeepShare subscriptions command')
    const origin = 'https://ai.deepshare.net'
    const tenant = 'appuaAoe86p4947'
    expect(command.authCookies).toEqual({ url: `${origin}/auth/get_user_info`, names: ['pc_user_key'], verifyActor: anyFunction })
    expect(command.maxRequests).toBe(4)
    const payload = (data: unknown) => Response.json({ code: 0, data })
    const account = (id = 'u_fixture') => payload({ app_id: tenant, user_info: { user_id: id } })
    const column = (id: string, latest: string, resource_type = 6) => ({
      app_id: tenant, resource_type, resource_id: id, purchase_name: 'Course name', recent_info: { title: latest },
    })
    const first = [column('p_course_1', 'First lesson'), column('p_solo_video', 'Not a column', 3), column('p_no_update', ''),
      ...Array.from({ length: 27 }, () => ({ resource_type: 1 }))]
    const second = [column('p_course_1', 'Duplicate'), column('p_course_2', 'Second lesson', 8)]
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(payload({ count: 32, list: first }))
      .mockResolvedValueOnce(payload({ count: 32, list: second })).mockResolvedValueOnce(account())
    const context = { page: null, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
    await expect(command.read(context)).resolves.toEqual([
      { id: 'course:p_course_1', title: 'Course name · First lesson', url: `${origin}/detail/p_course_1/6` },
      { id: 'course:p_course_2', title: 'Course name · Second lesson', url: `${origin}/detail/p_course_2/8` },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      `${origin}/auth/get_user_info?app_id=${tenant}`,
      `${origin}/api/xe.shop.purchased.get/1.0.0?page_index=1&page_size=30&app_id=${tenant}`,
      `${origin}/api/xe.shop.purchased.get/1.0.0?page_index=2&page_size=30&app_id=${tenant}`,
      `${origin}/auth/get_user_info?app_id=${tenant}`,
    ])
    expect(context.fetch).not.toHaveBeenCalled()
    sessionFetch.mockResolvedValueOnce(Response.json({ code: 8504, data: {} }))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(payload({ count: 0, list: [] })).mockResolvedValueOnce(account('u_other'))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
  })

  it('reads the native ModelScope follow tab and keeps only supported resource updates', async () => {
    const command = openCliFeedDescriptors.find(entry => entry.sourceName === '魔搭ModelScope')?.commands.F2
    if (!command || command.driver !== 'local') throw new Error('Missing ModelScope following command')
    const origin = 'https://modelscope.cn'
    expect(command.authCookies).toEqual({ url: `${origin}/api/v1/users/login/info`, names: ['csrf_session'], verifyActor: anyFunction })
    const payload = (Data: unknown) => Response.json({ Code: 200, Message: 'success', Data })
    const account = (Name = 'myAccount') => payload({ Name })
    const model = { OpObjType: 'model', TimeId: 1_700_000_000_000,
      ObjInfo: { Path: 'Qwen', Name: 'Model-1', ChineseName: 'New model', Description: 'Model summary' }, FeedActions: [{ OpType: 'publish' }] }
    const dataset = { OpObjType: 'dataset', TimeId: 'newer-event',
      ObjInfo: { Namespace: 'Qwen', Name: 'Data-1' }, FeedActions: [{ OpType: 'update' }] }
    const download = { ...model, TimeId: 'download-event', FeedActions: [{ OpType: 'download' }] }
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(account()).mockResolvedValueOnce(payload({
      TotalCount: 11, Feeds: [model, ...Array.from({ length: 9 }, () => download)],
    })).mockResolvedValueOnce(payload({ TotalCount: 11, Feeds: [model, dataset] })).mockResolvedValueOnce(account())
    const context = { page: null, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch }
    await expect(command.read(context)).resolves.toEqual([
      { id: 'model:Qwen/Model-1:1700000000000', title: 'New model', url: `${origin}/models/Qwen/Model-1`, summary: 'Model summary', publishedAt: '2023-11-14T22:13:20.000Z' },
      { id: 'dataset:Qwen/Data-1:newer-event', title: 'Data-1', url: `${origin}/datasets/Qwen/Data-1` },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => requestUrl(url))).toEqual([
      `${origin}/api/v1/users/login/info`, `${origin}/api/v1/feeds?PageNumber=1&PageSize=10&FeedType=follow`,
      `${origin}/api/v1/feeds?PageNumber=2&PageSize=10&FeedType=follow`, `${origin}/api/v1/users/login/info`,
    ])
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(payload({ TotalCount: 0 })).mockResolvedValueOnce(account('otherAccount'))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    sessionFetch.mockResolvedValueOnce(account()).mockResolvedValueOnce(payload({ Feeds: [{ ...model, TimeId: undefined }] }))
    await expect(command.read(context)).rejects.toThrow('Invalid ModelScope update identity')
  })

  it('reads two native CSDN follow pages without keeping recommendation or request headers', async () => {
    const source = wave4D04Feeds.find(entry => entry.sourceName === 'CSDN博客')
    const command = source?.commands.F2
    if (!command || command.driver !== 'local') throw new Error('Missing CSDN following command')
    const page = Object.assign({} as IPage, {
      getCookies: vi.fn().mockResolvedValue([{ name: 'UserName' }]),
      startNetworkCapture: vi.fn().mockResolvedValue(true),
      readNetworkCapture: vi.fn().mockResolvedValueOnce([
        { ...capture('0', { items: [blog(777777)] }), url: 'https://example.test/follow?offset_id=0' },
        { ...capture('0', { items: [blog(123456)], offset: 42 }), requestHeaders: { cookie: 'unretained-fixture' } },
      ]).mockResolvedValueOnce([capture('42', { items: [blog(123456), blog(123457)] })]),
      goto: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValue(true),
      sleep: vi.fn().mockResolvedValue(undefined),
    })
    const context = { page, args: {}, fetch: vi.fn<typeof fetch>(), sessionFetch: null }
    await expect(command.read(context)).resolves.toEqual([
      { id: '123456', title: 'Article 123456', url: 'https://blog.csdn.net/author/article/details/123456', summary: 'Intro' },
      { id: '123457', title: 'Article 123457', url: 'https://blog.csdn.net/author/article/details/123457', summary: 'Intro' },
    ])
    expect(page.startNetworkCapture).toHaveBeenCalledWith(endpoint)
    expect(page.goto).toHaveBeenCalledWith('https://www.csdn.net/i/follow')
    expect(context.fetch).not.toHaveBeenCalled()
    page.readNetworkCapture.mockResolvedValueOnce([capture('0', { is_bottoming: true, items: [blog(777777)] })])
    await expect(command.read(context)).resolves.toEqual([])
    page.readNetworkCapture.mockResolvedValueOnce([capture('0', {}, 401)])
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    page.getCookies.mockResolvedValueOnce([])
    await expect(command.read(context)).rejects.toThrow(FeedAuthRequiredError)
    page.readNetworkCapture.mockResolvedValueOnce([capture('0', { items: [blog(123456)], offset: 42 })])
      .mockResolvedValueOnce([capture('42', { items: [blog(123456)] }, 500)])
    await expect(command.read(context)).rejects.toThrow('CSDN following response is unavailable')
  })

  it('searches CSDN blog articles and reads only the visible article body', async () => {
    const source = wave4D04Feeds.find(entry => entry.sourceName === 'CSDN博客')
    const search = source?.search?.command
    const detail = source?.detail?.command
    if (!search || search.driver !== 'local' || !detail || detail.driver !== 'local') throw new Error('Missing CSDN operations')
    const target = 'https://blog.csdn.net/author/article/details/123456'
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ result_vos: [
      { type: 'blog', articleid: '123456', title: 'A <em>result</em>', description: 'An <em>excerpt</em>', url: `${target}?ref=search` },
      { type: 'ask', url: 'https://ask.csdn.net/questions/12' },
    ] }))
    const result = await search.read({ page: null, args: { query: 'a result' }, fetch: fetcher, sessionFetch: null })
    expect(result).toEqual([{ id: '123456', title: 'A result', summary: 'An excerpt', url: target }])
    expect(new URL(requestUrl(fetcher.mock.calls[0]?.[0])).searchParams.get('t')).toBe('blog')
    const page = Object.assign({} as IPage, {
      goto: vi.fn().mockResolvedValue(undefined),
      evaluate: vi.fn().mockResolvedValueOnce({ url: target, title: 'A result', content: 'A full article' })
        .mockResolvedValueOnce({ url: target, title: 'A result' }),
    })
    const context = { page, args: { target }, fetch: fetcher, sessionFetch: null }
    await expect(detail.read(context)).resolves.toEqual([
      { id: '123456', title: 'A result', url: target, content: { text: 'A full article', format: 'text' } },
    ])
    await expect(detail.read(context)).rejects.toThrow('CSDN article body is unavailable')
  })

  it('uses Gitee repository search results and independently validates a comment identity', async () => {
    const source = wave4D04Feeds.find(entry => entry.sourceName === 'Gitee')
    const search = source?.search?.command
    const detail = source?.detail?.command
    if (!search || search.driver !== 'local' || !detail || detail.driver !== 'local') throw new Error('Missing Gitee operations')
    const repository = 'https://gitee.com/example/library'
    const target = `${repository}/issues/ABC#note_1234`
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ hits: { hits: [
      { fields: { title: ['Example/library'], url: [repository], description: ['Sample project'] } },
    ] } }))
    await expect(search.read({ page: null, args: { query: 'A & B' }, fetch: fetcher, sessionFetch: null })).resolves.toEqual([
      { id: repository, title: 'Example/library', url: repository, summary: 'Sample project' },
    ])
    expect(new URL(requestUrl(fetcher.mock.calls[0]?.[0])).searchParams.get('q')).toBe('A & B')
    fetcher.mockResolvedValueOnce(Response.json({ id: 1234, body: 'Confirmed', target: { issue: { number: 'ABC', title: 'Bug report' } } }))
    const context = { page: null, args: { target }, fetch: fetcher, sessionFetch: null }
    await expect(detail.read(context)).resolves.toEqual([
      { id: '1234', title: 'Bug report', url: target, content: { format: 'text', text: 'Confirmed' } },
    ])
    expect(fetcher.mock.calls[1]?.[0]).toBe('https://gitee.com/api/v5/repos/example/library/issues/comments/1234')
    fetcher.mockResolvedValueOnce(Response.json({ id: 1234, body: 'Confirmed', target: { issue: { number: 'WRONG', title: 'Bug report' } } }))
    await expect(detail.read(context)).rejects.toThrow('Invalid Gitee issue comment')
  })

  it.each(['Gitee', 'Gitee国际与中国'])('%s reads the full README and falls back to metadata for a missing README', async (name) => {
    const detail = openCliFeedDescriptors.find(source => source.sourceName === name)?.detail?.command
    if (!detail || detail.driver !== 'local') throw new Error('Missing Gitee repository detail')
    const target = 'https://gitee.com/example/library'
    const endpoint = 'https://gitee.com/api/v5/repos/example/library'
    const readme = '# 中文 README\n\nUsage'
    const metadata = {
      name: 'README.md', path: 'README.md', type: 'file', encoding: 'base64', size: Buffer.byteLength(readme),
      content: Buffer.from(readme).toString('base64'), url: `${endpoint}/contents/README.md`,
    }
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json(metadata))
    const context = { page: null, args: { target }, fetch, sessionFetch: null }
    await expect(detail.read(context)).resolves.toEqual([
      { id: target, title: 'example/library', url: target, content: { format: 'text', text: readme } },
    ])
    expect(fetch.mock.calls[0]?.[0]).toBe(`${endpoint}/readme`)
    fetch.mockResolvedValueOnce(Response.json({ ...metadata, url: 'https://gitee.com/api/v5/repos/example/other/contents/README.md' }))
    await expect(detail.read(context)).rejects.toThrow('Invalid Gitee repository README')
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ full_name: 'example/library', description: 'Repository description' }))
    await expect(detail.read(context)).resolves.toEqual([
      { id: target, title: 'example/library', url: target, summary: 'Repository description' },
    ])
  })
})

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Expected a captured fetch URL')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function jsonValue(body: RequestInit['body']): unknown {
  return JSON.parse(requestBody(body))
}

function requestBody(body: RequestInit['body']): string {
  if (typeof body !== 'string') throw new Error('Expected a captured text request body')
  return body
}

const anyFunction: unknown = expect.any(Function)
