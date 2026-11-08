import { describe, expect, it, vi } from 'vitest'
import { feeds } from '../../src/feed-sources/wave1/a14.ts'

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined) throw new Error('Expected fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function localRead(sourceName: string, flow: 'F4' | 'F5') {
  const command = feeds.find(source => source.sourceName === sourceName)?.commands[flow]
  if (!command || command.driver !== 'local') throw new Error(`Missing reader: ${sourceName}/${flow}`)
  return command.read
}

describe('wave 1 group a14 desktop readers', () => {
  it('registers public Gitee commands without repeating host flows', () => {
    const gitee = feeds.find(source => source.sourceName === 'Gitee国际与中国')
    expect(gitee?.origin).toBe('https://gitee.com')
    expect(gitee?.commands.F3).toMatchObject({ site: 'gitee', name: 'search' })
    expect(gitee?.commands.F4).toMatchObject({ site: 'gitee', name: 'trending' })
    expect(gitee?.commands.F2).toBeUndefined()
    expect(feeds.find(source => source.sourceName === 'PubMed')?.commands.F2).toMatchObject({ site: 'pubmed', name: 'author' })
  })

  it('reads IEEE Xplore article lists and drops malformed rows', async () => {
    const read = localRead('IEEE Xplore', 'F4')
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ records: [
      { articleNumber: 7780459, articleTitle: ' Deep Residual Learning ', publicationYear: 2016 },
      { articleNumber: 'nope', articleTitle: 'Skipped' },
    ] }))
    expect(await read({ page: null, args: { sort: 'popular' }, fetch })).toEqual([
      { articleNumber: '7780459', articleTitle: 'Deep Residual Learning', url: 'https://ieeexplore.ieee.org/document/7780459/', publicationYear: '2016' },
    ])
    expect(fetch).toHaveBeenCalledWith('https://ieeexplore.ieee.org/rest/search', expect.objectContaining({
      method: 'POST',
    }))
    expect(fetch.mock.calls[0]?.[1]?.headers).toEqual(expect.objectContaining({ referer: 'https://ieeexplore.ieee.org/' }))
    const body = fetch.mock.calls[0]?.[1]?.body
    if (typeof body !== 'string') throw new Error('Expected JSON request body')
    const payload: unknown = JSON.parse(body)
    expect(payload).toHaveProperty('sortType', 'popular')
    fetch.mockResolvedValueOnce(Response.json({}))
    await expect(read({ page: null, args: { sort: 'newest' }, fetch })).rejects.toThrow('Invalid IEEE Xplore search')
    fetch.mockResolvedValueOnce(new Response('no', { status: 418 }))
    await expect(read({ page: null, args: { sort: 'newest' }, fetch })).rejects.toThrow('IEEE Xplore returned HTTP 418')
    await expect(read({ page: null, args: { sort: 'cited' }, fetch })).rejects.toThrow('Invalid IEEE Xplore sort')
  })

  it('reads the PubMed date ranking and rejects a bad identifier list', async () => {
    const read = localRead('PubMed', 'F4')
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ esearchresult: { idlist: ['123', '456'] } }))
      .mockResolvedValueOnce(Response.json({ result: { uids: ['123', '456'], 123: { title: ' First ', pubdate: '2026' }, 456: { error: 'missing' } } }))
    expect(await read({ page: null, args: {}, fetch })).toEqual([
      { pmid: '123', title: 'First', url: 'https://pubmed.ncbi.nlm.nih.gov/123/', publishedAt: '2026' },
    ])
    expect(requestUrl(fetch.mock.calls[1]?.[0])).toContain('id=123%2C456')
    fetch.mockResolvedValueOnce(Response.json({ esearchresult: { idlist: [] } }))
    expect(await read({ page: null, args: {}, fetch })).toEqual([])
    fetch.mockResolvedValueOnce(Response.json({ esearchresult: { idlist: ['abc'] } }))
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid PubMed identifiers')
    fetch.mockResolvedValueOnce(Response.json({ error: 'down' }))
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid PubMed search result')
    fetch.mockResolvedValueOnce(Response.json({ esearchresult: { idlist: ['7'] } }))
    fetch.mockResolvedValueOnce(Response.json({ result: {} }))
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('Invalid PubMed summary')
    fetch.mockResolvedValueOnce(new Response('no', { status: 500 }))
    await expect(read({ page: null, args: {}, fetch })).rejects.toThrow('PubMed returned HTTP 500')
  })
})
