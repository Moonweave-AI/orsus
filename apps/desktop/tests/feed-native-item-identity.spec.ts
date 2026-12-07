/** Real descriptor and detail adapters behind the Host's native retained-reference path. */
import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { FeedFlow, FeedSourceId } from '@moonweaveai/cantilune-feed-collector/types'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import type { IPage } from '@jackwener/opencli/types'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { normalizeOpenCliRows, openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const xhsId = '68fbf9a60000000005002211'
const douyinId = '7553901243395566899'
const zhihuId = '1979729850713617684'
const zhihuUrl = `https://www.zhihu.com/question/5506033/answer/${zhihuId}`
const linkedId = '4190573311'
const linkedUrl = `https://www.linkedin.com/jobs/view/${linkedId}`
const linkedDetail = `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${linkedId}`
const bossId = 'Hn0_xLn7VFxF9v2s'
const bossUrl = `https://www.zhipin.com/job_detail/${bossId}.html`
const krId = '3200659473416070'
const krUrl = `https://www.36kr.com/p/${krId}`
const weiboId = 'QxFC32vu9'
const weiboUrl = `https://weibo.com/11110222/${weiboId}`
const verified = 'Exact body from the selected item.'
const linkedMarkup = (id: string) => `<code id="decoratedJobPostingId"><!--"${id}"--></code>
  <section class="top-card-layout"><h2>Job</h2><a href="${linkedUrl}">Job</a></section>
  <div class="show-more-less-html__markup">${verified}</div>`

function browser(html: string, redirect?: string): IPage {
  let url = 'https://example.com'
  return feedPageFixture({
    goto: async (target: string) => { url = redirect ?? target },
    wait: async () => {},
    sleep: async () => {},
    evaluate: async (script: Parameters<typeof buildEvaluateExpression>[0], ...args: unknown[]) => {
      const { window } = new JSDOM(html, { url })
      try {
        Object.defineProperty(window.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
        const result: unknown = runInNewContext(buildEvaluateExpression(script, args), {
          location: window.location, document: window.document, URL,
        })
        return result
      } finally {
        window.close()
      }
    },
  })
}

it('reads the exact opaque native search reference across provider URL and ID aliases', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  let wrong = false
  const readPage = (name: string) => {
    switch (name) {
      case '小红书':
        return browser(`<article id="noteContainer"><h1 id="detail-title">Note</h1><p id="detail-desc">${verified}</p></article>`,
          wrong ? 'https://www.xiaohongshu.com/explore/68fbf9a60000000005002212' : undefined)
      case '抖音':
        return feedPageFixture({ goto: async () => {}, wait: async () => {}, evaluate: async () =>
          ({ aweme_detail: { aweme_id: wrong ? '7553901243395566800' : douyinId, desc: verified } }) })
      case '知乎':
        return feedPageFixture({ goto: async () => {}, evaluate: async () => {} })
      case '微博':
        return feedPageFixture({ goto: async () => {}, wait: async () => {}, evaluate: async () =>
          ({ id: '5111040334318221', mblogid: wrong ? 'QxFC32vx1' : weiboId, text: verified }) })
      case '36氪':
        return browser(`<h1>Article</h1><div class="article-content"><p>${verified}</p></div>`,
          wrong ? 'https://www.36kr.com/p/3200659473416071' : `https://36kr.com/p/${krId}/`)
      case 'Boss直聘':
      case 'BOSS直聘职位流':
        return browser(`<div class="job-primary"><h1>Job</h1></div><div class="job-sec-text">${verified}</div>`,
          wrong ? 'https://www.zhipin.com/job_detail/UnrelatedJob123.html' : undefined)
      case 'LinkedIn Jobs':
        return browser(linkedMarkup(wrong ? '4190573312' : linkedId))
      default: throw new Error('Unknown source fixture')
    }
  }
  const cases = [
    ['小红书', xhsId, [{ title: 'Note', url: `https://www.xiaohongshu.com/search_result/${xhsId}?xsec_token=fixture&xsec_source=pc_search` }]],
    ['抖音', douyinId, [{ desc: 'Video', url: `https://www.douyin.com/video/${douyinId}` }]],
    ['知乎', zhihuId, [{ title: 'Answer', url: zhihuUrl }, { title: 'Question', url: 'https://www.zhihu.com/question/5506033' },
      { title: 'Article', url: 'https://zhuanlan.zhihu.com/p/5506033' }]],
    ['微博', weiboId, [{ id: weiboId, title: 'Post', url: weiboUrl }]],
    ['36氪', krId, [{ title: 'Article', url: krUrl }]],
    ['Boss直聘', bossId, [{ name: 'Job', security_id: bossId, url: bossUrl }]],
    ['BOSS直聘职位流', bossId, [{ name: 'Job', security_id: bossId, url: bossUrl }]],
    ['LinkedIn Jobs', linkedId, [{ title: 'Job', url: linkedUrl }]],
  ] as const
  const selected = new Map(cases.map(row => [row[0], row[2]]))
  const descriptors = openCliFeedDescriptors.filter(source => [...selected.keys()].some(name => name === source.sourceName))
  const byId = (id: FeedSourceId) => {
    const source = descriptors.find(row => row.id === id)
    if (!source?.detail || !source.search) throw new Error('Missing provider fixture')
    return { source, search: source.search, detail: source.detail }
  }
  const readItem = vi.fn(async (id: FeedSourceId, _flow: FeedFlow, item: { id: string; url?: string }) => {
    const { source, detail } = byId(id)
    try {
      if (source.sourceName === '知乎') {
        if (detail.command.driver !== 'local') throw new Error('Missing Zhihu identity verifier')
        const exact = wrong ? '1979729850713617685' : zhihuId
        const fetcher: typeof fetch = async (target) => {
          expect((typeof target === 'string' ? target : target instanceof URL ? target.href : target.url)).toContain('/api/v4/answers/' + zhihuId)
          return new Response(`{"id":${exact},"question":{"id":5506033,"title":"Answer"},"content":"${verified}"}`)
        }
        const rows = await detail.command.read({ page: readPage(source.sourceName), fetch, sessionFetch: fetcher,
          args: { answer: item.url } })
        return { status: 'ok' as const, fetchedAt: 'now', items: normalizeOpenCliRows(rows, 30, 65536) }
      }
      const rows = await runFeedCommand(source, detail.command, readPage(source.sourceName), 30, 65536, item[detail.input])
      return { status: 'ok' as const, fetchedAt: 'now', items: [...rows] }
    } catch (error) {
      if (!wrong) throw error
      return { status: 'failed' as const }
    }
  })
  const fetchFixture = vi.fn<typeof fetch>(async (target) => {
    expect((typeof target === 'string' ? target : target instanceof URL ? target.href : target.url)).toBe(linkedDetail)
    return new Response(linkedMarkup(wrong ? '4190573312' : linkedId), { headers: { 'content-type': 'text/html' } })
  })
  vi.stubGlobal('fetch', fetchFixture)
  ctx.provide('desktopFeedProvider', {
    catalog: () => descriptors.map((source) => {
      const { search, detail } = byId(source.id)
      return { id: source.id, flows: [search.flow], nativeSearch: true, nativeDetail: true, nativeSearchFlow: search.flow,
        nativeSearchPublic: search.command.authentication === 'anonymous', nativeDetailPublic: detail.command.authentication === 'anonymous' }
    }),
    accountKey: async () => 'fixture-current-account',
    read: async () => ({ status: 'unavailable' }),
    async search(id: FeedSourceId) {
      const { source, search } = byId(id)
      const rows = cases.find(row => row[0] === source.sourceName)?.[2]
      return { status: 'ok', fetchedAt: 'now', items: [...normalizeOpenCliRows(rows, 30, 65536, search.command.fields)] }
    },
    readItem,
  })
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    for (const [name, id, rows] of cases) {
      const source = feeds.catalog().find(row => row.name === name)
      if (!source) throw new Error('Unknown source ' + name)
      const flow = byId(source.id).search.flow
      const found = await feeds.search({ mode: 'native', source: source.id, flow, query: 'fixture query' })
      expect(found.status, name).toBe('ok')
      if (found.status !== 'ok' || !found.items[0]) throw new Error('Missing search result')
      expect(found.items).toHaveLength(rows.length)
      const { ref, item } = found.items[0]
      expect(item.id, name).toBe(id)
      wrong = false
      const read = await feeds.readItem(ref)
      if (read.status !== 'ok' || read.content.kind === 'unavailable') await readItem.mock.results.at(-1)?.value
      const expectedText1: unknown = expect.stringContaining(verified)
      expect(read, name).toMatchObject({ status: 'ok', hit: { ref },
        content: { kind: 'full', origin: 'native', text: expectedText1 } })
      if (name === 'LinkedIn Jobs') {
        expect(fetchFixture).toHaveBeenCalled()
        const { source: descriptor, detail } = byId(source.id)
        const desktop = await runFeedCommand(descriptor, detail.command, readPage(name), 30, 65536, linkedUrl)
        expect(desktop).toMatchObject([{ id, content: { text: verified } }])
      }
      wrong = true
      expect(await feeds.readItem(ref), name).toMatchObject({ status: 'ok', hit: { ref }, content: { kind: 'unavailable' } })
      if (name === 'LinkedIn Jobs') {
        const { source: descriptor, detail } = byId(source.id)
        await expect(runFeedCommand(descriptor, detail.command, readPage(name), 30, 65536, linkedUrl)).rejects.toThrow('identity')
      }
      wrong = false
      if (name === '知乎') {
        for (const other of found.items.slice(1)) {
          expect(other.item.id).toBe(other.item.url)
          expect(await feeds.readItem(other.ref)).toMatchObject({ status: 'ok', hit: { ref: other.ref }, content: { kind: 'unavailable' } })
        }
      }
    }
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
}, 25_000)

it('opens only matching Ctrip question answers and preserves destination links', async () => {
  const source = openCliFeedDescriptors.find(entry => entry.sourceName === '携程')
  if (!source?.search || !source.detail) throw new Error('Missing Ctrip native operations')
  const question = 'https://you.ctrip.com/asks/14/19212018.html'
  const place = 'https://you.ctrip.com/place/Hangzhou14.html'
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    expect((typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)).toBe('https://m.ctrip.com/restapi/soa2/20591/getGsOnlineResult')
    if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
    expect(JSON.parse(init.body)).toMatchObject({ keyword: '杭州', tab: 'all', pageIndex: 1 })
    return Response.json({ ResponseStatus: { Ack: 'Success' }, homeItems: [
      { tab: { type: 'district' }, items: [{ id: 14, word: '杭州', url: place }] },
      { tab: { type: 'gsask' }, items: [
        { id: 19212018, type: 'gsask', word: 'Fixture question', url: question },
        { id: 19212019, type: 'gsask', word: 'Mismatched result', url: question },
      ] },
    ] })
  })
  vi.stubGlobal('fetch', fetcher)
  try {
    const rows = await runFeedCommand(source, source.search.command, null, 20, 65536, '杭州')
    expect(rows).toMatchObject([{ id: 'ask:19212018', url: question }, { id: '14', url: place }])
    const html = (id: string) => `<link rel="canonical" href="http://you.ctrip.com/asks/detail?askId=${id}">
      <section><h1>Fixture question</h1></section><section><div><h2>全部回答 (2)</h2></div>
      <h3 class="whitespace-pre-line">Verified answer.</h3></section><section><h3 class="whitespace-pre-line">Unrelated post.</h3></section>`
    const detail = source.detail.command
    await expect(runFeedCommand(source, detail, browser(html('19212018')), 20, 65536, rows[0]?.url)).resolves.toEqual([{
      id: 'ask:19212018', url: question, title: 'Fixture question',
      content: { text: 'Fixture question\n\nVerified answer.', format: 'text', truncated: true },
    }])
    await expect(runFeedCommand(source, detail, browser(html('19212019')), 20, 65536, question)).rejects.toThrow('identity')
    await expect(runFeedCommand(source, detail, browser(''), 20, 65536, place)).rejects.toThrow('Invalid feed resource')
  } finally {
    vi.unstubAllGlobals()
  }
})
