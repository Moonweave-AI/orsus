import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b05.ts'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'

function local(sourceName: string, flow: FeedFlow) {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing ${sourceName} ${flow}`)
  return command
}

describe('b05 desktop readers', () => {
  it('reads Ameba posts and blogger ranks', async () => {
    const entries = local('Ameba Blog', 'F1')
    const ranking = local('Ameba Blog', 'F4')
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<div class="BloggerEntryItem_Link__x"><a href="https://ameblo.jp/staff/entry-12983430634.html"><img alt="援助金の画像"></a><a href="https://ameblo.jp/staff/entry-2.html"><img alt=""></a></div>'))
      .mockResolvedValueOnce(new Response('<html>no entries</html>'))
      .mockResolvedValueOnce(new Response('<a class="RankingItem_Link__x" href="https://ameblo.jp/chunta-2011/">1</a><span class="Nickname__x">オギャ子</span><a class="RankingItem_Link__x" href="https://ameblo.jp/-bad/">2</a><span class="Nickname__x">Skip</span>'))
      .mockResolvedValueOnce(new Response('no ranking'))
    expect(await entries.read({ page: null, args: {}, fetch })).toEqual([
      { id: '12983430634', title: '援助金', url: 'https://ameblo.jp/staff/entry-12983430634.html' },
    ])
    await expect(entries.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Ameba entries')
    expect(await ranking.read({ page: null, args: {}, fetch })).toEqual([
      { id: 'chunta-2011', title: 'オギャ子', url: 'https://ameblo.jp/chunta-2011/' },
    ])
    await expect(ranking.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Ameba ranking')
  })

  it('reads Goodreads lists and rejects a bare author id', async () => {
    const releases = local('Goodreads', 'F1')
    const author = local('Goodreads', 'F5')
    const html = '<html>goodreads.com<a title="The Hunger Games" href="/book/show/2767052-the-hunger-games"></a><a title="" href="/book/show/3"></a></html>'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(html))
      .mockResolvedValueOnce(new Response('<html>empty</html>'))
      .mockResolvedValueOnce(new Response(html))
    expect(await releases.read({ page: null, args: {}, fetch })).toEqual([
      { id: '2767052', title: 'The Hunger Games', url: 'https://www.goodreads.com/book/show/2767052-the-hunger-games' },
    ])
    await expect(releases.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Goodreads books')
    expect(await author.read({ page: null, args: { id: '3389' }, fetch })).toEqual([
      { id: '2767052', title: 'The Hunger Games', url: 'https://www.goodreads.com/book/show/2767052-the-hunger-games' },
    ])
    await expect(author.read({ page: null, args: { id: 'no' }, fetch })).rejects.toThrow('Invalid Goodreads author')
    expect(fetch).toHaveBeenCalledWith('https://www.goodreads.com/author/list/3389', undefined)
  })

  it('reads PTT hot boards and author posts', async () => {
    const boards = local('PTT', 'F4')
    const posts = local('PTT', 'F5')
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('<div class="board-name">Stock</div><a href="/bbs/Stock/index.html"><div class="board-title">&#9678;[股</div></a>'))
      .mockResolvedValueOnce(new Response('<p>missing</p>'))
      .mockResolvedValueOnce(new Response('<div class="r-ent"><a href="/bbs/NBA/M.1623923019.A.C40.html">Re: Nash</a><a href="/bbs/NBA/M.1.A.C40.html">Old</a></div>'))
      .mockResolvedValueOnce(new Response('down', { status: 503 }))
    expect(await boards.read({ page: null, args: {}, fetch })).toEqual([
      { id: 'Stock', title: '◎[股', url: 'https://www.ptt.cc/bbs/Stock/index.html' },
    ])
    await expect(boards.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid PTT boards')
    expect(await posts.read({ page: null, args: { target: 'NBA/gosset' }, fetch })).toEqual([
      { id: 'M.1623923019.A.C40', title: 'Re: Nash', url: 'https://www.ptt.cc/bbs/NBA/M.1623923019.A.C40.html' },
    ])
    await expect(posts.read({ page: null, args: { target: 'NBA/gosset' }, fetch })).rejects.toThrow('Feed request failed')
    expect(fetch).toHaveBeenCalledWith('https://www.ptt.cc/bbs/NBA/search?q=author%3Agosset', { headers: { cookie: 'over18=1' } })
    await expect(posts.read({ page: null, args: { target: 'bad' }, fetch })).rejects.toThrow('Invalid PTT author')
  })

  it('reads Enshan threads and skips chrome links', async () => {
    const hot = local('恩山无线论坛', 'F4')
    const board = local('恩山无线论坛', 'F3')
    const html = '<a href="thread-8495951-1-1.html" class="xst" >星河电视</a><a href="thread-8495951-1-1.html">星河电视</a><a href="thread-8287728-1-1.html">举报不良信息</a><a href="https://www.right.com.cn/forum/thread-8496320-1-1.html">贝尔固件</a>'
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(html))
      .mockResolvedValueOnce(new Response('<title>提示信息</title>'))
      .mockResolvedValueOnce(new Response(html))
    expect(await hot.read({ page: null, args: {}, fetch })).toEqual([
      { id: '8495951', title: '星河电视', url: 'https://www.right.com.cn/forum/thread-8495951-1-1.html' },
      { id: '8496320', title: '贝尔固件', url: 'https://www.right.com.cn/forum/thread-8496320-1-1.html' },
    ])
    await expect(hot.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Enshan threads')
    expect(await board.read({ page: null, args: { fid: '78' }, fetch })).toEqual([
      { id: '8495951', title: '星河电视', url: 'https://www.right.com.cn/forum/thread-8495951-1-1.html' },
      { id: '8496320', title: '贝尔固件', url: 'https://www.right.com.cn/forum/thread-8496320-1-1.html' },
    ])
    await expect(board.read({ page: null, args: { fid: '0' }, fetch })).rejects.toThrow('Invalid Enshan board')
  })

  it('reads Sohu videos from a GBK homepage and ITPUB threads', async () => {
    const sohu = local('搜狐视频', 'F1')
    const latest = local('ITPUB', 'F5')
    const section = local('ITPUB', 'F3')
    const sohuBytes = new TextEncoder().encode('<meta charset=GBK><a href="//tv.sohu.com/v/MjAyNTEyMjk=.html">Show</a><a href="//tv.sohu.com/v/MjAyNTEyMjk=.html">Again</a><a href="//tv.sohu.com/v/short.html"> </a>')
    const itpubBytes = new Uint8Array([
      ...new TextEncoder().encode('<rss><channel><item><title>'),
      0xd6, 0xdc,
      ...new TextEncoder().encode('</title><link>http://www.itpub.net/thread-2202392-1-1.html</link><author>newkid</author><pubDate>Mon, 02 Nov 2026 16:04:50 +0000</pubDate></item><item><title>Skip</title><link>https://example.com/nope</link></item></channel></rss>'),
    ])
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(sohuBytes))
      .mockResolvedValueOnce(new Response('<html>empty</html>'))
      .mockResolvedValueOnce(new Response(itpubBytes))
      .mockResolvedValueOnce(new Response(itpubBytes))
    expect(await sohu.read({ page: null, args: {}, fetch })).toEqual([
      { id: 'MjAyNTEyMjk=', title: 'Show', url: 'https://tv.sohu.com/v/MjAyNTEyMjk=.html' },
    ])
    await expect(sohu.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Sohu videos')
    const itpubRow = {
      id: '2202392', title: '周', url: 'https://www.itpub.net/thread-2202392-1-1.html',
      publishedAt: 'Mon, 02 Nov 2026 16:04:50 +0000', summary: 'newkid',
    }
    expect(await latest.read({ page: null, args: {}, fetch })).toEqual([itpubRow])
    expect(await section.read({ page: null, args: { fid: '44' }, fetch })).toEqual([itpubRow])
    await expect(section.read({ page: null, args: { fid: 'x' }, fetch })).rejects.toThrow('Invalid ITPUB board')
    expect(fetch).toHaveBeenCalledWith('https://www.itpub.net/forum.php?mod=rss&fid=44', undefined)
    await expect(latest.read({ page: null, args: {}, fetch: vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('<rss></rss>')) })).rejects.toThrow('Invalid ITPUB feed')
  })
})
