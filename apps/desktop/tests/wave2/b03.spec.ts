import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave2/b03.ts'

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex')
}

function ctoSign(timestamp: number, token: string): string {
  const keys = ['limit_time', 'name_en', 'page', 'page_size', 'timestamp', 'token'].join(',')
  return md5(md5('index/index/recommend') + md5(keys + md5(token) + String(timestamp)))
}

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Missing captured provider request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const cto = feeds.find(source => source.sourceName === '51CTO')!
const guba = feeds.find(source => source.sourceName === '东方财富股吧')!

describe('b03 desktop readers', () => {
  it('signs a 51CTO topic request and drops rows whose URL does not match the article id', async () => {
    const news = cto.commands.F5
    const topic = cto.commands.F3
    if (!news || news.driver !== 'local' || !topic || topic.driver !== 'local') throw new Error('Missing 51CTO reader')
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = requestUrl(input)
      if (url.endsWith('/api/token-get')) return Response.json({ code: 200, data: { data: { token: 'tokentok' } } })
      return Response.json({ code: 200, data: { status: 'success', data: { list: [
        { article_id: 860337, title: ' 进化 ', url: 'https://www.51cto.com/article/860337.html', pubdate: '2026-11-05 09:08:00' },
        { article_id: 860338, title: '错链', url: 'https://evil.test/article/860338.html', pubdate: '2026-11-05 09:08:00' },
        { article_id: 860339, title: ' ', url: 'https://www.51cto.com/article/860339.html' },
      ] } } })
    })
    expect(await news.read({ page: null, args: { topic: 'news' }, fetch })).toEqual([
      { id: '860337', title: '进化', url: 'https://www.51cto.com/article/860337.html', publishedAt: '2026-11-05 09:08:00' },
    ])
    const signed = new URL(requestUrl(fetch.mock.calls[1]?.[0]))
    const timestamp = Number(signed.searchParams.get('timestamp'))
    expect(signed.origin).toBe('https://api-media.51cto.com')
    expect(signed.searchParams.get('name_en')).toBe('news')
    expect(signed.searchParams.get('token')).toBe('tokentok')
    expect(signed.searchParams.get('sign')).toBe(ctoSign(timestamp, 'tokentok'))
    fetch.mockClear()
    expect(await topic.read({ page: null, args: { topic: 'ai' }, fetch })).toEqual([
      { id: '860337', title: '进化', url: 'https://www.51cto.com/article/860337.html', publishedAt: '2026-11-05 09:08:00' },
    ])
    expect(new URL(requestUrl(fetch.mock.calls[1]?.[0])).searchParams.get('name_en')).toBe('ai')
    await expect(topic.read({ page: null, args: { topic: 'AI' }, fetch })).rejects.toThrow('Invalid 51CTO articles')
    fetch.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(news.read({ page: null, args: { topic: 'news' }, fetch })).rejects.toThrow('Invalid 51CTO articles')
    fetch.mockResolvedValueOnce(Response.json({ code: 200, data: { data: { token: 'tokentok' } } }))
    fetch.mockResolvedValueOnce(Response.json({ code: 200, data: { status: 'error', data: [], msg: '该话题不存在' } }))
    await expect(topic.read({ page: null, args: { topic: 'missing' }, fetch })).rejects.toThrow('Invalid 51CTO articles')
  })

  it('reads one Eastmoney guba user and drops posts without a bar code', async () => {
    const command = guba.commands.F5
    if (!command || command.driver !== 'local') throw new Error('Missing guba reader')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      re: true,
      result: [
        { post_id: 1272165824, post_title: ' 帖子 ', post_publish_time: '2023-01-29 21:53:34', post_guba: { stockbar_code: 'spcgds' } },
        { post_id: 1272165825, post_title: '无吧' },
        { post_id: 12, post_title: '短', post_guba: { stockbar_code: 'spcgds' } },
      ],
    }))
    expect(await command.read({ page: null, args: { uid: '2922094262312522' }, fetch })).toEqual([
      { id: '1272165824', title: '帖子', url: 'https://guba.eastmoney.com/news,spcgds,1272165824.html', publishedAt: '2023-01-29 21:53:34' },
    ])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toContain('uid=2922094262312522')
    await expect(command.read({ page: null, args: { uid: '600519' }, fetch })).rejects.toThrow('Invalid Eastmoney guba user')
    fetch.mockResolvedValueOnce(Response.json({ re: false, result: [] }))
    await expect(command.read({ page: null, args: { uid: '2922094262312522' }, fetch })).rejects.toThrow('Invalid Eastmoney guba user')
    fetch.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(command.read({ page: null, args: { uid: '2922094262312522' }, fetch })).rejects.toThrow('Invalid Eastmoney guba user')
    expect(guba.origin).toBe('https://guba.eastmoney.com')
    expect(cto.origin).toBe('https://www.51cto.com')
  })
})
