import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b02.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function local(sourceName: string, flow: 'F1' | 'F4' | 'F5') {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing ${sourceName} ${flow}`)
  return command
}

const qidianPage = (pageData: unknown) => `<script id="vite-plugin-ssr_pageContext" type="application/json">${JSON.stringify({ pageContext: { pageProps: { pageData } } })}</script>`

describe('b02 desktop readers', () => {
  it('reads Jiemian hot flashes and drops a flash without a title', async () => {
    const command = local('界面新闻', 'F4')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      code: '0',
      result: { list: [
        { id: 15299327, title: ' Flash ', publishtime: '1700000000' },
        { id: 2, title: ' ' },
      ] },
    }))
    expect(await command.read({ page: null, args: {}, fetch })).toEqual([{
      id: '15299327', title: 'Flash', url: 'https://www.jiemian.com/article/15299327.html', publishedAt: new Date(1700000000 * 1000).toISOString(),
    }])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toContain('cid=1324kb')
    fetch.mockResolvedValueOnce(Response.json({ code: '0', result: {} }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Jiemian flashes')
    fetch.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Jiemian flashes returned HTTP 500')
  })

  it('reads Qidian free books and the monthly-ticket rank from the embedded page', async () => {
    const free = local('起点中文网', 'F1')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(qidianPage({
      curFree: [{ bid: 1010868264, bName: ' Free ' }, { bid: 2, bName: '' }],
    }), { status: 200 }))
    expect(await free.read({ page: null, args: {}, fetch })).toEqual([{ id: '1010868264', title: 'Free', url: 'https://book.qidian.com/info/1010868264/' }])
    fetch.mockResolvedValueOnce(new Response('<html></html>', { status: 200 }))
    await expect(free.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Qidian page')
    fetch.mockResolvedValueOnce(new Response(qidianPage({ curFree: {} }), { status: 200 }))
    await expect(free.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Qidian free books')
    const rank = local('起点中文网', 'F4')
    fetch.mockResolvedValueOnce(new Response(qidianPage({ records: [{ bid: 1035420986, bName: ' Rank ' }, { bName: 'No id' }] }), { status: 200 }))
    expect(await rank.read({ page: null, args: {}, fetch })).toEqual([{ id: '1035420986', title: 'Rank', url: 'https://book.qidian.com/info/1035420986/' }])
    fetch.mockResolvedValueOnce(new Response('no', { status: 403 }))
    await expect(rank.read({ page: null, args: {}, fetch })).rejects.toThrow('Qidian rank returned HTTP 403')
  })

  it('reads recent chapters for one Qidian book and rejects a short book id', async () => {
    const command = local('起点中文网', 'F5')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(qidianPage({
      recentChapters: [{ id: 736925757, cN: ' Chapter ', uT: '2022-11-25 16:27:26' }, { id: 3, cN: '' }],
    }), { status: 200 }))
    expect(await command.read({ page: null, args: { bookId: '1010868264' }, fetch })).toEqual([{
      id: '736925757', title: 'Chapter', url: 'https://m.qidian.com/chapter/1010868264/736925757/', publishedAt: '2022-11-25 16:27:26',
    }])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toBe('https://m.qidian.com/book/1010868264/')
    await expect(command.read({ page: null, args: { bookId: '12' }, fetch })).rejects.toThrow('Invalid Qidian book')
    fetch.mockResolvedValueOnce(new Response(qidianPage({ recentChapters: {} }), { status: 200 }))
    await expect(command.read({ page: null, args: { bookId: '1010868264' }, fetch })).rejects.toThrow('Invalid Qidian chapters')
  })

  it('reads the 21jingji hot rank and the homepage article lists', async () => {
    const hot = '1036adae26b8ed3157ce73c691105467'
    const news = 'f3c3bbedcd4feb4854a573369c5547dc'
    const html = `
      <ul class="hot-list">
        <a href="https://m.21jingji.com/article/20261104/herald/${hot}.html" title=" Hot &amp; News "></a>
        <a href="https://evil.test/a" title="Bad"></a>
      </ul>
      <div class="news-list"><ul>
        <a href="https://m.21jingji.com/article/20261105/herald/${news}.html" title=" Story "></a>
      </ul></div>
      <div class="news-list"><ul>
        <a href="https://m.21jingji.com/article/20261105/herald/${news}.html" title="Duplicate"></a>
      </ul></div>`
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(html, { status: 200 }))
    expect(await local('21世纪经济报道', 'F4').read({ page: null, args: {}, fetch })).toEqual([{
      id: hot, title: 'Hot & News', url: `https://m.21jingji.com/article/20261104/herald/${hot}.html`,
    }])
    expect(await local('21世纪经济报道', 'F5').read({ page: null, args: {}, fetch })).toEqual([{
      id: news, title: 'Story', url: `https://m.21jingji.com/article/20261105/herald/${news}.html`,
    }])
    fetch.mockResolvedValueOnce(new Response('<html></html>', { status: 200 }))
    await expect(local('21世纪经济报道', 'F4').read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid 21jingji rank')
    fetch.mockResolvedValueOnce(new Response('<html></html>', { status: 200 }))
    await expect(local('21世纪经济报道', 'F5').read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid 21jingji news')
    fetch.mockResolvedValueOnce(new Response('no', { status: 502 }))
    await expect(local('21世纪经济报道', 'F5').read({ page: null, args: {}, fetch })).rejects.toThrow('21jingji news returned HTTP 502')
  })
})
