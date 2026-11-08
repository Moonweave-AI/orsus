import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b17.ts'

const yiche = feeds.find(source => source.sourceName === '易车')!

describe('b17 desktop readers', () => {
  it('keeps Yiche homepage articles and drops rows without a news path', async () => {
    const command = yiche.commands.F1
    if (!command || command.driver !== 'local') throw new Error('Missing Yiche articles')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      status: '1',
      data: [
        { id: '114412005', title: ' 兼得 ', type: 21, newsUrl: '/hao/wenzhang/114412005/', publishTime: '2026-11-05 09:21:03' },
        { id: '114386264', title: '申报图', type: 20, newsUrl: '/xinchexiaoxi/20261104/09114386264.html' },
        { id: '9', title: 'Video', type: 4 },
        { id: '8', title: 'Escape', type: 21, newsUrl: '/../secret' },
      ],
    }))
    expect(await command.read({ page: null, args: {}, fetch })).toEqual([
      { id: '114412005', title: '兼得', url: 'https://news.yiche.com/hao/wenzhang/114412005/', publishedAt: '2026-11-05 09:21:03' },
      { id: '114386264', title: '申报图', url: 'https://news.yiche.com/xinchexiaoxi/20261104/09114386264.html' },
      { id: '9', title: 'Video', url: 'https://vc.yiche.com/vplay/9.html' },
    ])
    const input = fetch.mock.calls[0]?.[0]
    if (input === undefined) throw new Error('Missing captured Yiche request')
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    expect(target).toContain('https://mapi.yiche.com/web_api/information_api/api/v1/news_article/index_articles')
    expect(target).not.toContain('rsshub.app')
    fetch.mockResolvedValueOnce(Response.json({ status: '0', data: [] }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Yiche feed')
    fetch.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Yiche feed')
    fetch.mockResolvedValueOnce(Response.json({ status: '1', data: {} }))
    await expect(command.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Yiche articles')
  })

  it('keeps Yiche forum threads and ranking articles', async () => {
    const forum = yiche.commands.F3
    const rank = yiche.commands.F4
    if (!forum || forum.driver !== 'local' || !rank || rank.driver !== 'local') throw new Error('Missing Yiche readers')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      status: 1,
      data: { list: [
        { id: '53624131', title: ' 轩逸 ', forumApp: 'xuanyi', postType: 1, publishTime: '2026-03-14 12:33:35' },
        { id: '2', title: 'Ask', forumApp: 'xuanyi', postType: 2 },
        { id: '3', title: 'Bad', forumApp: '../x', postType: 1 },
      ] },
    }))
    expect(await forum.read({ page: null, args: {}, fetch })).toEqual([
      { id: '53624131', title: '轩逸', url: 'https://baa.yiche.com/xuanyi/thread-53624131.html', publishedAt: '2026-03-14 12:33:35' },
      { id: '2', title: 'Ask', url: 'https://baa.yiche.com/xuanyi/ask-2.html' },
    ])
    fetch.mockResolvedValueOnce(Response.json({ status: '1', data: {} }))
    await expect(forum.read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid Yiche forum')
    fetch.mockResolvedValueOnce(Response.json({ status: '1', data: [
      { id: '114386264', title: '榜', type: 20, newsUrl: '/xinchexiaoxi/20261104/09114386264.html' },
    ] }))
    expect(await rank.read({ page: null, args: {}, fetch })).toEqual([
      { id: '114386264', title: '榜', url: 'https://news.yiche.com/xinchexiaoxi/20261104/09114386264.html' },
    ])
  })

  it('wires Dongchedi owner reviews as a logged-in read', () => {
    const command = feeds.find(source => source.sourceName === '懂车帝')?.commands.F5
    if (!command || command.driver === 'local') throw new Error('Missing Dongchedi reviews')
    expect(command.site).toBe('dongchedi')
    expect(command.name).toBe('koubei')
    expect(command.input).toEqual({ kind: 'channel', argument: 'series_id', pattern: '[1-9][0-9]{0,8}' })
    expect(command.fields).toEqual({ id: 'rank', title: 'content', url: 'url' })
  })
})
