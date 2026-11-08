import { expect, it, vi } from 'vitest'
import type { IPage } from '@jackwener/opencli/types'
import { autohomeForumFeeds } from '../src/feed-sources/wave4/d18-autohome-forum.ts'

function fixturePage(methods: { goto: IPage['goto']; evaluate: (script: string) => Promise<unknown> }): IPage {
  return new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get(methods, key) })
}

it('reads posts from a selected forum and rejects unrelated or duplicate links', async () => {
  const command = autohomeForumFeeds[0]?.commands.F3
  if (command?.driver !== 'local') throw new Error('Missing forum reader')
  const goto = vi.fn()
  const evaluate = vi.fn().mockResolvedValue({ pageIndex: 1, pageCount: 1, rows: [
    { id: '123', title: 'First post', author: 'Alice', href: 'https://club.m.autohome.com.cn/bbs/thread/0123456789abcdef/123-1.html?tracking=1' },
    { id: '123', title: 'Duplicate', href: 'https://club.m.autohome.com.cn/bbs/thread/0123456789abcdef/123-1.html' },
    { id: '999', title: 'Wrong ID', href: 'https://club.m.autohome.com.cn/bbs/thread/0123456789abcdef/124-1.html' },
    { id: '125', title: 'Wrong host', href: 'https://example.com/bbs/thread/0123456789abcdef/125-1.html' },
  ] })
  const page = fixturePage({ goto, evaluate })
  await expect(command.read({ page, fetch, args: { forum: '110', limit: 20 } })).resolves.toEqual([
    { id: '123', title: 'First post', summary: 'Alice', url: 'https://club.autohome.com.cn/bbs/thread/0123456789abcdef/123-1.html' },
  ])
  expect(goto).toHaveBeenCalledWith('https://club.m.autohome.com.cn/bbs/forum-c-110-1.html?sort=Lastest')
  await expect(command.read({ page, fetch, args: { forum: '110/../../' } })).rejects.toThrow('forum ID')
  evaluate.mockResolvedValue(null)
  await expect(command.read({ page, fetch, args: { forum: '110' } })).rejects.toThrow('selected forum')
})

it('extracts cards only when the page identifies the requested forum', async () => {
  const { JSDOM } = await import('jsdom')
  const command = autohomeForumFeeds[0]?.commands.F3
  if (command?.driver !== 'local') throw new Error('Missing forum reader')
  const dom = new JSDOM(`<ul class="module-list-post">
    <li data-topicid="123"><div class="post-user"><dt><a>Alice</a></dt></div><div class="athm-card">
    <a href="/bbs/thread/0123456789abcdef/123-1.html"><div class="athm-card-textmold__caption">A post</div></a></div></li>
  </ul>`, { url: 'https://club.m.autohome.com.cn/bbs/forum-c-110-1.html?sort=Lastest', runScripts: 'outside-only' })
  Object.defineProperty(dom.window, 'tz', { value: { bbs: { Bbs: 'c', BbsId: 110 }, topic: { pageIndex: 1, pageCount: 1 } }, configurable: true })
  const page = fixturePage({ goto: vi.fn(), evaluate: async script => dom.window.eval(script) })
  await expect(command.read({ page, fetch, args: { forum: '110' } })).resolves.toMatchObject([{ id: '123', title: 'A post' }])
  Object.defineProperty(dom.window, 'tz', { value: { bbs: { Bbs: 'c', BbsId: 111 }, topic: { pageIndex: 1, pageCount: 1 } }, configurable: true })
  await expect(command.read({ page, fetch, args: { forum: '110' } })).rejects.toThrow('selected forum')
})

it('loads the next native page of a selected community forum', async () => {
  const command = autohomeForumFeeds[0]?.commands.F3
  if (command?.driver !== 'local') throw new Error('Missing forum reader')
  const goto = vi.fn()
  const article = (id: string) => ({ id, title: '社区帖子', href: `https://club.m.autohome.com.cn/bbs/thread/0123456789abcdef/${id}-1.html` })
  const evaluate = vi.fn().mockResolvedValueOnce({ pageIndex: 1, pageCount: 3, rows: [article('42')] })
    .mockResolvedValueOnce(undefined).mockResolvedValueOnce({ pageIndex: 2, pageCount: 3, rows: [article('42'), article('43')] })
  const page = new Proxy({} as IPage, { get: (_target, key): unknown => Reflect.get({ goto, evaluate, wait: vi.fn() }, key) })
  await expect(command.read({ page, fetch, args: { forum: 'https://club.autohome.com.cn/bbs/forum-o-200010-1.html', limit: 2 } }))
    .resolves.toMatchObject([{ id: '42' }, { id: '43' }])
  expect(goto).toHaveBeenCalledWith('https://club.m.autohome.com.cn/bbs/forum-o-200010-1.html?sort=Lastest')
  expect(evaluate).toHaveBeenCalledWith('window.scrollTo(0, document.documentElement.scrollHeight)')
})
