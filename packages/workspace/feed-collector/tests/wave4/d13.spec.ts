import { describe, expect, it, vi } from 'vitest'
import { wave4D13DetailRoutes, wave4D13Inputs, wave4D13SearchRoutes } from '../../src/platform-batches/wave4/d13.ts'

const AUTHOR = '942524012'

function discussion(id: string, authorId = AUTHOR) {
  return { contentType: 250, contentId: id, contentData: { id, authorId, title: `Post ${id}`, content: '<p>Body</p>' } }
}

describe('wave 4 selected feeds', () => {
  it('accepts only known official changelogs for the user-selected product flow', () => {
    const changelog = wave4D13Inputs.get('官方产品Changelog')!
    expect(changelog.resolve('github', 'F2')?.href).toBe('https://github.blog/changelog/feed/')
    expect(changelog.resolve('vscode', 'F2')?.href).toBe('https://code.visualstudio.com/feed.xml')
    expect(changelog.resolve('https://github.com/nodejs/node/releases.atom', 'F2')?.href).toBe('https://github.com/nodejs/node/releases.atom')
    expect(changelog.resolve('nodejs', 'F5')?.href).toBe('https://github.com/nodejs/node/releases.atom')
    expect(changelog.resolve('github', 'F3')).toBeUndefined()
    expect(changelog.resolve('https://github.blog/changelog/feed/?product=unknown', 'F2')).toBeUndefined()
  })

  it('pages one Nowcoder author’s public discussions without mixing in their moments', async () => {
    const adapter = wave4D13Inputs.get('牛客求职讨论流')!
    const url = adapter.resolve(`https://www.nowcoder.com/users/${AUTHOR}`, 'F5')!
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ success: true, code: 0, data: {
        current: 1, totalPage: 2, records: [discussion('1'), discussion('2', '11111'), { contentType: 74 }],
      } }))
      .mockResolvedValueOnce(Response.json({ success: true, code: 0, data: {
        current: 2, totalPage: 2, records: [discussion('1'), discussion('3')],
      } }))
    expect(await adapter.readFixed!(url, fetch)).toEqual([
      { id: '1', title: 'Post 1', url: 'https://www.nowcoder.com/discuss/1', content: { format: 'text', text: 'Body' } },
      { id: '3', title: 'Post 3', url: 'https://www.nowcoder.com/discuss/3', content: { format: 'text', text: 'Body' } },
    ])
    const request = fetch.mock.calls[1]?.[0]
    expect((request instanceof Request ? request.url : request?.toString())).toContain('pageNo=2')
  })

  it('returns a verified empty author listing and rejects stalled or failed pages', async () => {
    const adapter = wave4D13Inputs.get('牛客求职讨论流')!
    const url = adapter.resolve(AUTHOR, 'F5')!
    const empty = async () => Response.json({ success: true, code: 0, data: { current: 0, totalPage: 0, records: [] } })
    expect(await adapter.readFixed!(url, empty)).toEqual([])
    const stalled = async () => Response.json({ success: true, code: 0, data: { current: 1, totalPage: 2, records: [discussion('1')] } })
    await expect(adapter.readFixed!(url, stalled)).rejects.toThrow('Invalid Nowcoder discussions')
    await expect(adapter.readFixed!(url, async () => new Response('', { status: 429 }))).rejects.toThrow('HTTP 429')
  })

  it('uses the provider search and reads details only for its public discussion identity', () => {
    const [search] = wave4D13SearchRoutes
    const [detail] = wave4D13DetailRoutes
    expect(search!.resolve('后端').href).toBe('https://gw-c.nowcoder.com/api/sparta/pc/search')
    expect(JSON.parse(search!.postJson!('后端'))).toEqual({ query: '后端', type: 'post', page: 1, pageSize: 20 })
    const result = { id: '876543210987654321', title: '后端', entityType: 8, richText: '<p>正文</p>' }
    const items = search!.parse(JSON.stringify({ success: true, code: 0, data: { records: [
      { contentType: 250, contentData: result },
      { contentType: 74, contentData: result },
      { contentType: 250, contentData: { ...result, id: '12', beMyOnly: true } },
    ] } }))
    const [item] = items
    expect(items).toEqual([{ id: result.id, title: result.title, url: `https://www.nowcoder.com/discuss/${result.id}` }])
    expect(detail!.resolve({ ...item!, url: 'https://unrelated.example/' }, 'F3')).toBeUndefined()
    expect(detail!.resolve(item!, 'F3')?.href).toBe(`https://gw-c.nowcoder.com/api/sparta/detail/content-data/detail/${result.id}`)
    expect(detail!.parse(JSON.stringify({ success: true, code: 0, data: result }), item!)).toBeUndefined()
    expect(detail!.parse(JSON.stringify({ success: true, code: 0, data: { ...result, showMessage: { showContent: true } } }), item!))
      .toEqual({ text: '<p>正文</p>', format: 'html' })
  })
})
