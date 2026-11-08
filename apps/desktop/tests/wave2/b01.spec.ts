import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { feeds } from '../../src/feed-sources/wave2/b01.ts'

const command = (sourceName: string, flow: 'F1' | 'F3' | 'F4' | 'F5') => {
  const selected = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!selected || selected.driver !== 'local') throw new Error(`Missing ${sourceName} ${flow} reader`)
  return selected
}

describe('b01 desktop readers', () => {
  it('reads Jin10 flashes and drops locked, typed, and incomplete rows', async () => {
    const read = command('金十数据', 'F5').read
    const flash = {
      status: 200,
      data: [
        { id: '20261105173107507800', type: 0, time: '2026-11-05 17:31:07', data: { content: ' 快讯 ', link: 'https://www.jin10.com/detail/1' } },
        { id: '20261105173107507801', type: 1, time: '2026-11-05 17:31:08', data: { content: '广告' } },
        { id: '20261105173107507802', type: 2, time: '2026-11-05 17:32:00', data: { content: '锁定', lock: true } },
        { id: 'bad', type: 0, time: '2026-11-05 17:33:00', data: { content: '坏' } },
      ],
    }
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(flash))
    expect(await read({ page: null, args: {}, fetch })).toEqual([{
      id: '20261105173107507800', title: '快讯', url: 'https://www.jin10.com/detail/1', publishedAt: '2026-11-05 17:31:07',
    }])
    const headers = fetch.mock.calls[0]?.[1]?.headers
    expect(headers).toMatchObject({ 'x-app-id': 'bVBF4FyRTn5NJF5n', 'x-version': '1.0.0' })
    fetch.mockImplementationOnce(async () => Response.json({ status: 500, data: [] }))
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Jin10 flashes')
    fetch.mockImplementationOnce(async () => new Response('no', { status: 502 }))
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Jin10 flashes returned HTTP 502')
    fetch.mockImplementationOnce(async () => new Response('not-json', { status: 200 }))
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Jin10 flashes')
  })

  it('reads HOT articles in provider order from the active headlines tab', async () => {
    const hotTab = '<li class="active"><a href="/53" aria-current="page"><span track-category="资讯-热点头条">热点头条</span></a></li>'
    const origin = 'https://xnews.jin10.com'
    function card(id: number, hot: boolean, linkId = id) {
      return `<div class="jin10-news-list-item news" data-id="${id}"><div class="jin10-news-list-item-info">
        <a href="/details/${linkId}"><p class="jin10-news-list-item-title">标题 ${id}</p>
          <div class="jin10-news-list-item-introduction">摘要</div>
          <div class="jin10-news-list-item-footer">${hot ? '<span class="jin10-news-img-hot">HOT</span>' : ''}</div>
        </a></div></div>`
    }
    const feed = (rows: string, url = origin + '/53') => {
      const dom = new JSDOM(`${hotTab}<div class="jin10-news-index-list"><div class="jin10-news-list">${rows}</div></div>`, { url })
      vi.stubGlobal('document', dom.window.document)
      vi.stubGlobal('location', dom.window.location)
      return feedPageFixture({ evaluate: async <Input, Result>(evaluate: (input: Input) => Result, input: Input) => evaluate(input) })
    }
    const read = command('金十数据', 'F4').read
    try {
      const page = feed(card(4, true) + card(9, false) + card(2, true) + card(4, true))
      await expect(read({ page, args: {}, fetch })).resolves.toEqual([
        { id: '4', title: '标题 4', url: origin + '/details/4', summary: '摘要' },
        { id: '2', title: '标题 2', url: origin + '/details/2', summary: '摘要' },
      ])
      await expect(read({ page: feed(card(4, true, 5)), args: {}, fetch })).rejects.toThrow('Invalid Jin10 hot headline')
      await expect(read({ page: feed(card(4, true), origin + '/30'), args: {}, fetch })).rejects.toThrow('Jin10 hot headlines unavailable')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('searches the public headlines category and keeps matching article IDs', async () => {
    const search = feeds.find(source => source.sourceName === '金十数据')?.search?.command
    if (search?.driver !== 'local') throw new Error('Missing Jin10 search')
    const article = {
      type: 'news', id: 234524, title: '美国非农', introduction: '公开摘要',
      offset: 1793965654524, vip: 0, elite_vip: 0,
    }
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ status: 200, data: { total: 6, list: [
      article, article, { ...article, id: 3, vip: 1 }, { ...article, id: 4, type: 'flash' },
      { ...article, id: 5, web_redirect_url: 'https://example.org' }, { ...article, id: '/wrong' },
    ] } }))
    await expect(search.read({ page: null, args: { query: ' 非农 & 排序 ' }, fetch })).resolves.toEqual([{
      id: '234524', title: article.title, summary: article.introduction, publishedAt: '2026-11-06T11:47:34.524Z',
      url: 'https://xnews.jin10.com/details/234524',
    }])
    const request = new URL(new Request(fetch.mock.calls[0]![0]).url)
    expect(request.origin + request.pathname).toBe('https://search-open-api.jin10.com/offset/search')
    expect(Object.fromEntries(request.searchParams)).toEqual({ order: '1', type: 'news', keyword: '非农 & 排序', vip: '0', offset: '0' })
    fetch.mockResolvedValueOnce(Response.json({ status: 400, data: { total: 0, list: [] } }))
    await expect(search.read({ page: null, args: { query: '非农' }, fetch })).rejects.toThrow('Invalid Jin10 search response')
  })

  it('returns public image article references with partial coverage', async () => {
    const detail = feeds.find(source => source.sourceName === '金十数据')?.detail?.command
    if (detail?.driver !== 'local') throw new Error('Missing Jin10 detail')
    const image = 'https://img.jin10.com/news/public.jpg'
    const goto = vi.fn(async (url: string) => {
      const dom = new JSDOM(`<div class="jin10-news-details-body">
        <div class="jin10-news-cdetails-title"><div class="news-app_title">公开文章</div></div>
        <div class="jin10-news-cdetails-introduction">摘要</div>
        <div class="jin10-news-cdetails-article"><img src="${image}"><img src="https://offsite.test/media.jpg"></div>
      </div>`, { url })
      const doc = dom.window.document
      for (const element of doc.querySelectorAll('.jin10-news-cdetails-article, img')) {
        Object.defineProperty(element, 'checkVisibility', { value: () => true })
        Object.defineProperty(element, 'innerText', { value: '' })
      }
      vi.stubGlobal('document', doc)
      vi.stubGlobal('location', dom.window.location)
    })
    const page = feedPageFixture({ goto, evaluate: async <Input, Result>(evaluate: (input: Input) => Result,
      input: Input) => evaluate(input) })
    try {
      await expect(detail.read({ page, args: { id: '234524' }, fetch })).resolves.toEqual([{
        id: '234524', title: '公开文章', url: 'https://xnews.jin10.com/details/234524',
        content: { text: '摘要\n\n' + image, format: 'text', truncated: true },
      }])
      await expect(detail.read({ page, args: { id: '../../23' }, fetch })).rejects.toThrow('Invalid Jin10 article')
      expect(goto).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('decodes a 52pojie RSS document and rejects an HTML shell', async () => {
    const xml = `<?xml version="1.0" encoding="gbk"?><rss version="2.0"><channel>
      <item><title> Tool </title><link>https://www.52pojie.cn/thread-2135901-1-1.html</link><pubDate>Thu, 05 Nov 2026 05:23:58 +0000</pubDate></item>
      <item><title><![CDATA[Hot]]></title><link>https://www.52pojie.cn/forum.php?mod=viewthread&amp;tid=2135708</link></item>
      <item><title> </title><link>https://www.52pojie.cn/thread-1-1-1.html</link></item>
      <item><title>Moved</title><link>https://evil.test/thread-9-1-1.html</link></item>
    </channel></rss>`
    const bytes = new TextEncoder().encode(xml)
    const seen: string[] = []
    const fetch = async (input: RequestInfo | URL) => {
      seen.push(new URL(input instanceof Request ? input.url : input.toString()).href)
      return new Response(bytes)
    }
    expect(await command('52破解', 'F3').read({ page: null, args: {}, fetch })).toEqual([
      { id: '2135901', title: 'Tool', url: 'https://www.52pojie.cn/thread-2135901-1-1.html', publishedAt: 'Thu, 05 Nov 2026 05:23:58 +0000' },
      { id: '2135708', title: 'Hot', url: 'https://www.52pojie.cn/forum.php?mod=viewthread&tid=2135708' },
    ])
    expect(seen).toEqual(['https://www.52pojie.cn/forum.php?mod=rss&fid=16'])
    seen.length = 0
    await command('52破解', 'F4').read({ page: null, args: {}, fetch })
    await command('52破解', 'F5').read({ page: null, args: {}, fetch })
    expect(seen).toEqual([
      'https://www.52pojie.cn/forum.php?mod=guide&view=hot&rss=1',
      'https://www.52pojie.cn/forum.php?mod=rss',
    ])
    const html = async () => new Response('<!DOCTYPE html><html></html>')
    await expect(command('52破解', 'F3').read({ page: null, args: {}, fetch: html })).rejects.toThrow('Invalid 52pojie feed')
    await expect(command('52破解', 'F4').read({ page: null, args: {}, fetch: async () => new Response('', { status: 403 }) })).rejects.toThrow('52pojie returned HTTP 403')
  })

  it('reads AcFun recommendations and uploads and skips cards outside those sections', async () => {
    const home = '<div data-impr-config=\'{"id":"index-monkey-recommend"}\'><div data-title=" 推荐 "><a href="/v/ac48951655"></a></div><div data-title=" "><a href="/v/ac12"></a></div></div><div data-impr-config=\'{"id":"later"}\'><div data-title="Later"><a href="/v/ac99"></a></div>'
    const uploads = '<div id="ac-space-video-list"><a href="/v/ac48959799" title=" 投稿 "><p class="date">2026/11/04</p></a><a href="/v/ac8" title=""><p class="date">2026/11/04</p></a></div><div id="ac-space-album-list"><a href="/v/ac77" title="Album"><p class="date">2026/11/01</p></a></div>'
    const fetch = async (input: RequestInfo | URL) => new Response(new Request(input).url.includes('/u/') ? uploads : home)
    expect(await command('AcFun', 'F1').read({ page: null, args: {}, fetch })).toEqual([{ id: '48951655', title: '推荐', url: 'https://www.acfun.cn/v/ac48951655' }])
    expect(await command('AcFun', 'F5').read({ page: null, args: { uid: '6102' }, fetch })).toEqual([{
      id: '48959799', title: '投稿', url: 'https://www.acfun.cn/v/ac48959799', publishedAt: '2026/11/04',
    }])
    await expect(command('AcFun', 'F5').read({ page: null, args: { uid: '../6102' }, fetch })).rejects.toThrow('Invalid AcFun user')
    await expect(command('AcFun', 'F1').read({ page: null, args: {}, fetch: async () => new Response('<html></html>') })).rejects.toThrow('Invalid AcFun recommendations')
    await expect(command('AcFun', 'F5').read({ page: null, args: { uid: '6102' }, fetch: async () => new Response('', { status: 404 }) })).rejects.toThrow('AcFun uploads returned HTTP 404')
  })
})
