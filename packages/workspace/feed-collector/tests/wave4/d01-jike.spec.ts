import { describe, expect, it, vi } from 'vitest'
import { jikeDailyRoutes, jikePublicDetailRoutes, jikePublicInputs } from '../../src/platform-batches/wave4/d01-jike.ts'

const topic = '553870e8e4b0cafb0a1bef68'
const creator = '5A16C034-3F91-4268-962E-105C01CF49B9'
const post = { id: '0123456789abcdef01234567', type: 'ORIGINAL_POST', status: 'NORMAL', content: 'Public post', topic: { id: topic }, user: { username: creator } }

function page(pageProps: object) {
  return '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify({ props: { pageProps } }) + '</script>'
}

describe('Jike public pages', () => {
  it('does not register an editorial digest as native hot posts and can still read retained original posts', () => {
    expect(jikeDailyRoutes).toEqual([])
    const detail = jikePublicDetailRoutes[0]
    if (!detail) throw new Error('Missing Jike retained post reader')
    const url = 'https://m.okjike.com/originalPosts/' + post.id
    const item = { id: post.id, title: 'Retained selection', url }
    expect(detail.resolve(item, 'F4')?.href).toBe(url)
    expect(detail.resolve(item, 'F5')).toBeUndefined()
    expect(detail.parse(page({ post }), item)).toEqual({ text: 'Public post', format: 'text' })
    expect(detail.parse(page({ post: { ...post, id: '0123456789abcdef01234568' } }), item)).toBeUndefined()
    expect(detail.parse(page({ post: { ...post, isSuppressed: true } }), item)).toBeUndefined()
  })

  it('keeps the selected circle and creator separate', async () => {
    const adapter = jikePublicInputs[0]?.[1]
    const circle = adapter?.resolve(topic, 'F3')
    const author = adapter?.resolve(creator, 'F5')
    if (!adapter?.readFixed || !circle || !author) throw new Error('Missing Jike public readers')
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(page({ topic: { id: topic }, posts: [post] })))
      .mockResolvedValueOnce(new Response(page({ user: { username: creator }, posts: [
        { ...post, type: 'REPOST', target: { status: 'DELETED', content: 'Unavailable post' } },
      ] })))
    const base = 'https://web.okjike.com'
    await expect(adapter.readFixed(circle, fetcher)).resolves.toMatchObject([
      { id: post.id, url: base + '/originalPost/' + post.id, content: { text: post.content, format: 'text' } },
    ])
    await expect(adapter.readFixed(author, fetcher)).resolves.toMatchObject([
      { id: post.id, url: base + '/repost/' + post.id, content: { text: post.content, format: 'text' } },
    ])
    expect(fetcher.mock.calls.map(([url]) => (url instanceof Request ? url.url : url.toString()))).toEqual([
      'https://m.okjike.com/topics/' + topic, 'https://m.okjike.com/users/' + creator,
    ])
    expect(adapter.resolve('../' + creator, 'F5')).toBeUndefined()
  })

  it('rejects a login page or a different circle even when it includes posts', async () => {
    const adapter = jikePublicInputs[0]?.[1]
    const circle = adapter?.resolve(topic, 'F3')
    if (!adapter?.readFixed || !circle) throw new Error('Missing Jike circle reader')
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('<html>Login</html>'))
      .mockResolvedValueOnce(new Response(page({ topic: { id: post.id }, posts: [post] })))
    await expect(adapter.readFixed(circle, fetcher)).rejects.toThrow('public page data is unavailable')
    await expect(adapter.readFixed(circle, fetcher)).rejects.toThrow('did not return the selected circle')
  })
})
