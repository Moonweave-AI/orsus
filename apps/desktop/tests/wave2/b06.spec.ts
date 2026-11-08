import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { feeds } from '../../src/feed-sources/wave2/b06.ts'

const source = feeds.find(item => item.sourceName === '看雪论坛')!

function command(flow: 'F3' | 'F4' | 'F5') {
  const selected = source.commands[flow]
  if (!selected || selected.driver !== 'local') throw new Error(`Missing Kanxue ${flow}`)
  return selected
}

const html = `
<a href="thread-290227.htm" title="新窗口打开"> <span class="icon"></span> </a>
<a href="thread-290227.htm"> 登录参数 </a>
<a href="https://bbs.kanxue.com/thread-293385.htm">内核注入</a>
<a href="thread-1.htm">deleted</a>
<a href="thread-290227.htm">重复</a>
`

describe('Kanxue forum readers', () => {
  it('reads a section, the view ranking, and the homepage, and drops repeated rows', async () => {
    const section = command('F3')
    const hot = command('F4')
    const home = command('F5')
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(html, { status: 200 }))
    expect(await section.read({ page: null, args: { forum: '161' }, fetch })).toEqual([
      { id: '290227', title: '登录参数', url: 'https://bbs.kanxue.com/thread-290227.htm' },
      { id: '293385', title: '内核注入', url: 'https://bbs.kanxue.com/thread-293385.htm' },
    ])
    expect(fetch.mock.calls[0]?.[0]).toBe('https://bbs.kanxue.com/forum-161.htm?orderby=tid')
    fetch.mockClear()
    expect(await hot.read({ page: null, args: {}, fetch })).toEqual([
      { id: '290227', title: '登录参数', url: 'https://bbs.kanxue.com/thread-290227.htm' },
      { id: '293385', title: '内核注入', url: 'https://bbs.kanxue.com/thread-293385.htm' },
    ])
    expect(fetch.mock.calls[0]?.[0]).toBe('https://bbs.kanxue.com/forum-161.htm?orderby=views')
    expect(await home.read({ page: null, args: {}, fetch })).toHaveLength(2)
    await expect(section.read({ page: null, args: { forum: '../161' }, fetch })).rejects.toThrow('Invalid Kanxue forum')
    fetch.mockResolvedValueOnce(new Response('<html></html>', { status: 200 }))
    await expect(hot.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Kanxue threads')
    fetch.mockResolvedValueOnce(new Response('no', { status: 403 }))
    await expect(home.read({ page: null, args: {}, fetch })).rejects.toThrow('Kanxue returned HTTP 403')
  })
})

it('checks the Kanxue page actor and keeps only native results from the requested search', async () => {
  const search = source.search?.command
  if (search?.driver !== 'local' || !search.authPage) throw new Error('Missing Kanxue search')
  const origin = 'https://bbs.kanxue.com'
  const dom = new JSDOM('', { url: origin, runScripts: 'outside-only' })
  const win = dom.window
  Object.defineProperty(win.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
  const goto = vi.fn(async (url: string) => { dom.reconfigure({ url }) })
  const page = feedPageFixture({
    goto,
    evaluate: async (fn: (...args: never[]) => unknown, args: unknown) => win.eval(`(${fn.toString()})(${JSON.stringify(args)})`),
  })
  const state = (uid: number) => {
    win.document.body.innerHTML = `<form id="search_form" action="search.htm"></form>
      <div class="nav_user_item"><a class="${uid ? 'logout' : 'login_btn'}"></a></div>
      <script>var fid = 0; var uid = ${uid}; var gid = 0;</script>
      <aside><a href="/thread-12.htm">Unrelated</a></aside>
      <main id="body">${uid ? '<a href="/thread-123.htm">Query result</a><a href="https://elsewhere.example/thread-1.htm">Foreign</a>'
        : '<h4 class="card-title"><i class="icon-warning-sign"></i>请先登录</h4>'}</main>`
  }
  try {
    state(0)
    await expect(search.authPage.verifyActor(page)).resolves.toBeNull()
    await expect(search.read({ page, args: { query: 'a-b c' }, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(goto).toHaveBeenCalledWith(origin + '/search-a_2db_20c.htm')
    state(12345)
    await expect(search.authPage.verifyActor(page)).resolves.toBe('12345')
    await expect(search.read({ page, args: { query: 'a-b c' }, fetch })).resolves.toEqual([
      { id: '123', title: 'Query result', url: origin + '/thread-123.htm' },
    ])
  } finally {
    win.close()
  }
})

describe('Sohu homepage reader', () => {
  it('keeps homepage cards and rejects a page without them', async () => {
    const command = feeds.find(item => item.sourceName === '搜狐新闻')?.commands.F1
    if (!command || command.driver !== 'local') throw new Error('Missing Sohu reader')
    const html = '<a href="//m.sohu.com/a/1096896611_598290?scm=1" class="focus"><footer class="title"> 庆生 </footer></a><a href="//m.sohu.com/a/1096896611_598290"><footer class="title">重复</footer></a>'
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(html, { status: 200 }))
    expect(await command.read({ page: null, args: {}, fetch })).toEqual([
      { id: '1096896611', title: '庆生', url: 'https://m.sohu.com/a/1096896611_598290' },
    ])
    fetch.mockResolvedValueOnce(new Response('<html></html>', { status: 200 }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Sohu homepage')
    fetch.mockResolvedValueOnce(new Response('no', { status: 503 }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Sohu homepage returned HTTP 503')
  })
})
