import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import { FeedAuthRequiredError, feedPageActorKey, type FeedCommand } from '../../src/feed-descriptor.ts'
import { d02DiscuzFeeds } from '../../src/feed-sources/wave4/d02-discuz.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

type ResponseFixture = { url?: string; body: string; discuzUid?: string }

function command(name: string, operation: FeedFlow | 'search' | 'detail'): Extract<FeedCommand, { driver: 'local' }> {
  const source = d02DiscuzFeeds.find(value => value.sourceName === name)
  const selected = operation === 'search' ? source?.search?.command
    : operation === 'detail' ? source?.detail?.command : source?.commands[operation]
  if (selected?.driver !== 'local') throw new Error('Missing Discuz fixture command')
  return selected
}

const windows: JSDOM[] = []
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close()
})

function context(responses: ResponseFixture[], resource?: string) {
  let dom: JSDOM | undefined
  const queue = [...responses]
  const goto = vi.fn(async (url: string) => {
    const response = queue.shift()
    if (!response) throw new Error('Unexpected Discuz navigation')
    dom = new JSDOM(response.body, { url: response.url ?? url, runScripts: 'outside-only' })
    if (response.discuzUid !== undefined) Reflect.set(dom.window, 'discuz_uid', response.discuzUid)
    windows.push(dom)
  })
  const page = feedPageFixture({
    goto,
    evaluate: vi.fn((fn: (mode: never) => unknown, data: unknown) =>
      dom?.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
  })
  return { page, goto, args: { resource }, fetch: vi.fn<typeof fetch>() }
}

const hot = '<ul id="thread_types"><li class="a"><a href="forum.php?mod=guide&amp;view=hot">最新热门</a></li></ul>'
const account = '<div id="um"><a title="访问我的空间" href="home.php?mod=space&amp;uid=88">用户</a><a href="member.php?mod=logging&amp;action=logout">退出</a></div>'
const thread = (id: number, title: string) => `<a class="xst" href="thread-${id}-1-1.html">${title}</a>`
const next = (href: string) => `<div class="pg"><a class="nxt" href="${href}">下一页</a></div>`
const favoriteBoards = { body: account + '<h1 class="mt">收藏的版块</h1>' }

async function signedContext(selected: ReturnType<typeof command>, responses: ResponseFixture[], resource?: string) {
  if (!selected.authPage) throw new Error('Missing Discuz account probe')
  const run = context([favoriteBoards, ...responses, favoriteBoards], resource)
  await run.page.goto(selected.authPage.url)
  return run
}

describe('Discuz feed reads', () => {
  it('reads only the selected PCBETA board and follows only its native page sequence', async () => {
    const list = (rows: string) => `<div id="threadlist"><table id="threadlisttableid"><tr><th>${rows}</th></tr></table></div>`
    const selected = command('远景论坛', 'F3')
    const run = await signedContext(selected, [
      { body: account + list(thread(40, 'First')) + next('forum-61-2.html') },
      { body: account + list(thread(40, 'Duplicate') + thread(41, 'Second')) },
    ], '61')
    expect(await selected.read(run)).toEqual([
      { id: '40', title: 'First', url: 'https://bbs.pcbeta.com/forum.php?mod=viewthread&tid=40' },
      { id: '41', title: 'Second', url: 'https://bbs.pcbeta.com/forum.php?mod=viewthread&tid=41' },
    ])
    expect(run.goto.mock.calls.map(([url]) => url)).toEqual([
      selected.authPage?.url,
      'https://bbs.pcbeta.com/forum.php?mod=forumdisplay&fid=61',
      'https://bbs.pcbeta.com/forum.php?mod=forumdisplay&fid=61&page=2',
      selected.authPage?.url,
    ])
  })

  it('distinguishes a native empty PCBETA hot guide from a different guide tab', async () => {
    const empty = '<div id="threadlist"><p class="emp">暂时还没有帖子</p></div>'
    const selected = command('远景论坛', 'F4')
    await expect(selected.read(await signedContext(selected, [{ body: account + hot + empty }]))).resolves.toEqual([])
    await expect(selected.read(await signedContext(selected, [{ body: account + hot.replace('view=hot', 'view=new') + empty }])))
      .rejects.toThrow('Discuz list unavailable')
  })

  it('reads only authored topics from the requested Enshan profile', async () => {
    const body = `<a href="home.php?mod=space&amp;do=thread&amp;view=me">主题</a>
      <form id="delform" action="home.php?mod=space&amp;do=thread"><table><tr><th>
      ${thread(40, 'Own thread')}<a href="forum.php?mod=redirect&amp;goto=findpost&amp;ptid=41&amp;pid=1">Reply</a>
      </th></tr></table></form>`
    const selected = command('恩山无线论坛', 'F5')
    await expect(selected.read(await signedContext(selected, [{ body: account + body }], '104')))
      .resolves.toMatchObject([{ id: '40', title: 'Own thread' }])
    await expect(selected.read(await signedContext(selected, [{
      url: 'https://www.right.com.cn/forum/home.php?mod=space&uid=105&do=thread&view=me', body: account + body,
    }], '104')))
      .rejects.toThrow('Discuz list unavailable')
  })

  it('reads authored topics for an exact 1Point3Acres profile without using the global latest feed', async () => {
    const body = `<a href="home.php?mod=space&amp;uid=104&amp;do=thread&amp;view=me">主题</a>
      <form id="delform" action="home.php?mod=space&amp;do=thread"><table><tr><th>${thread(40, 'Own thread')}</th></tr></table></form>`
    const selected = command('一亩三分地', 'F5')
    const run = await signedContext(selected, [{ body: account + body }], '104')
    await expect(selected.read(run)).resolves.toMatchObject([{ id: '40', title: 'Own thread' }])
    expect(run.goto).toHaveBeenCalledWith('https://www.1point3acres.com/bbs/home.php?mod=space&uid=104&do=thread&view=me')
  })

  it('reads private saved threads only after verifying the account and ignores other favorites', async () => {
    const favorites = `<h1 class="mt">收藏的帖子</h1><ul id="favorite_ul">
      <li id="fav_5"><a href="home.php?mod=spacecp&amp;ac=favorite&amp;op=delete" target="_blank">删除</a>
      <a href="forum.php?mod=viewthread&amp;tid=40" target="_blank">Saved</a></li></ul>`
    const selected = command('一亩三分地', 'F6')
    await expect(selected.read(await signedContext(selected, [{ body: account + favorites }]))).resolves.toEqual([
      { id: '40', title: 'Saved', url: 'https://www.1point3acres.com/bbs/forum.php?mod=viewthread&tid=40' },
    ])
    await expect(selected.read(await signedContext(selected, [{ body: favorites }]))).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(selected.read(await signedContext(selected, [{ body: '<p>Verify you are human</p>' }])))
      .rejects.toThrow('verification required')
  })

  it('reads only the saved Chiphell boards and labels their thread rows', async () => {
    const favorites = account + '<h1 class="mt">收藏的版块</h1><ul id="favorite_ul"><li id="fav_1"><a href="forum-7-1.html" target="_blank">板块 A</a></li></ul>'
    const rows = account + `<div id="threadlist"><table id="threadlisttableid"><tr><th>${thread(40, 'Latest')}</th></tr></table></div>`
    const read = command('Chiphell', 'F2').read
    await expect(read(context([{ body: favorites }, { body: rows }, { body: favorites }])))
      .resolves.toMatchObject([{ id: '40', summary: '收藏版块 · 板块 A' }])
    await expect(read(context([{ body: favorites }, { body: rows.replace('uid=88', 'uid=89') }])))
      .rejects.toThrow('account changed')
    await expect(read(context([{ body: favorites }, { body: rows.replace(account, ''), discuzUid: '0' }])))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(read(context([{ body: favorites }, { body: rows }, { body: favorites.replace('uid=88', 'uid=89') }])))
      .rejects.toThrow('account changed')
  })

  it('scopes Chiphell snapshots to the current Discuz actor and withholds a guest or unverified session', async () => {
    const source = d02DiscuzFeeds.find(value => value.sourceName === 'Chiphell')
    const probe = source?.commands.F2?.authPage
    if (!source || !probe) throw new Error('Missing Chiphell account probe')
    expect(probe.url).toBe('https://www.chiphell.com/home.php?mod=space&do=favorite&type=forum')
    const heading = '<h1 class="mt">收藏的版块</h1>'
    const run = context([
      { body: account + heading, discuzUid: '88' },
      { body: account.replace('uid=88', 'uid=89') + heading, discuzUid: '89' },
      { body: heading, discuzUid: '0' },
      { body: '<p>Verify you are human</p>' },
      { body: account + heading, discuzUid: '89' },
      { body: account + heading, discuzUid: '0' },
      { url: 'https://www.chiphell.com/member.php?mod=logging&action=login', body: '' },
      { url: 'https://example.com/home.php?mod=space&do=favorite&type=forum', body: account + heading },
    ])
    const current = async () => {
      await run.page.goto(probe.url)
      return feedPageActorKey(source.id, probe, run.page)
    }
    const initial = await current()
    expect(initial).toMatch(/^[0-9a-f]{64}$/)
    const switched = await current()
    expect(switched).toMatch(/^[0-9a-f]{64}$/)
    expect(switched).not.toBe(initial)
    await expect(current()).resolves.toBeNull()
    await expect(current()).rejects.toThrow('account verification unavailable')
    await expect(current()).rejects.toThrow('account verification unavailable')
    await expect(current()).rejects.toThrow('account verification unavailable')
    await expect(current()).resolves.toBeNull()
    await expect(current()).rejects.toThrow(/origin/)
  })

  it('uses native Discuz search results and refuses a redirect to another site', async () => {
    const url = 'https://www.1point3acres.com/bbs/search.php?mod=forum&searchid=123&searchsubmit=yes'
    const body = `<div class="sttl"><h2>搜索结果</h2></div><div class="slst" id="threadlist">
      <ul><li class="pbw"><h3>${thread(40, 'Hit')}</h3></li></ul></div>`
    const selected = command('一亩三分地', 'search')
    const run = await signedContext(selected, [{ url, body: account + body }], 'linux & mac')
    await expect(selected.read(run)).resolves.toMatchObject([{ id: '40', title: 'Hit' }])
    expect(run.goto.mock.calls[1]?.[0]).toContain('srchtxt=linux+%26+mac')
    await expect(selected.read(await signedContext(selected, [{
      url: url.replace('www.1point3acres.com', 'example.com'), body: account + body,
    }], 'linux')))
      .rejects.toThrow('Discuz list unavailable')
  })

  it('uses one 1Point3Acres account scope for saved topics, search, and detail', async () => {
    const source = d02DiscuzFeeds.find(value => value.sourceName === '一亩三分地')
    if (!source) throw new Error('Missing 1Point3Acres source')
    const keys = await Promise.all((['F6', 'search', 'detail'] as const).map(async (operation) => {
      const selected = command(source.sourceName, operation)
      const run = await signedContext(selected, [])
      if (!selected.authPage) throw new Error('Missing 1Point3Acres account probe')
      return feedPageActorKey(source.id, selected.authPage, run.page)
    }))
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/)
    expect(new Set(keys).size).toBe(1)
  })

  it('reads only the opening floor and checks the requested thread identity', async () => {
    const body = '<h1 id="thread_subject">Thread title</h1><div id="postlist">'
      + '<div id="post_1"><table><tr><td id="postmessage_1" class="t_f">Opening body</td></tr></table></div>'
      + '<div id="post_2"><table><tr><td id="postmessage_2" class="t_f">Second floor</td></tr></table></div></div>'
    const selected = command('Chiphell', 'detail')
    const probe = selected.authPage
    if (!probe) throw new Error('Missing Chiphell detail account probe')
    const url = 'https://www.chiphell.com/thread-40-1-1.html'
    const favorites = { body: account + '<h1 class="mt">收藏的版块</h1>' }
    const run = context([favorites, { url, body: account + body }, favorites], url)
    await run.page.goto(probe.url)
    await expect(selected.read(run)).resolves.toMatchObject([{ id: '40', content: 'Opening body' }])
    expect(run.goto.mock.lastCall?.[0]).toBe(probe.url)
    const wrong = context([favorites, { url: url.replace('40', '41'), body: account + body }], url)
    await wrong.page.goto(probe.url)
    await expect(selected.read(wrong)).rejects.toThrow('opening post unavailable')
    const switched = context([favorites, { url, body: account.replace('uid=88', 'uid=89') + body }], url)
    await switched.page.goto(probe.url)
    await expect(selected.read(switched)).rejects.toThrow('account changed')
  })
})
