import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { d11MubuFeed } from '../../src/feed-sources/wave4/d11-mubu.ts'
import { d11WereadFeed } from '../../src/feed-sources/wave4/d11-weread.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

afterEach(() => vi.unstubAllGlobals())

function mubuPage(token = 'session-only') {
  const sessionFetch = vi.fn<typeof fetch>()
  const projected: unknown[] = []
  vi.stubGlobal('fetch', sessionFetch)
  vi.stubGlobal('location', { origin: 'https://mubu.com' })
  const getItem = vi.fn(() => token)
  vi.stubGlobal('localStorage', { getItem })
  const page = feedPageFixture({
    evaluate: async (read: (arg: unknown) => Promise<unknown>, arg: unknown) => {
      const result = await read(arg)
      projected.push(result)
      return result
    },
  })
  return { sessionFetch, getItem, projected, page }
}

describe('Mubu account document feeds', () => {
  it('returns only the verified profile ID to the host and rejects a changed session', async () => {
    const command = d11MubuFeed.commands.F5
    if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing Mubu actor verifier')
    const { sessionFetch, getItem, projected, page } = mubuPage()
    const profile = { code: 0, data: { id: 8734, token: 'server-secret', email: 'private@example.test' } }
    sessionFetch.mockResolvedValueOnce(Response.json(profile)).mockResolvedValueOnce(Response.json(profile))
    await expect(command.authPage.verifyActor(page)).resolves.toBe('8734')
    expect(projected).toEqual([{ status: 200, value: { code: 0, data: { id: 8734 } } }])
    getItem.mockReturnValueOnce('old-session').mockReturnValueOnce('new-session')
    await expect(command.authPage.verifyActor(page)).resolves.toBeNull()
    expect(d11MubuFeed.loginUrl).toBe('https://mubu.com/login?next=/app')
  })

  it('collects the account document pages in update order and ignores folders', async () => {
    const command = d11MubuFeed.commands.F5
    if (command?.driver !== 'local') throw new Error('Missing Mubu updates reader')
    const { sessionFetch, projected, page } = mubuPage()
    const first = { id: 'd_1', name: 'Older', updateTime: 1793930111000, content: 'not part of this list' }
    const second = { id: 'd_2', name: 'Newer', updateTime: 1793930112000 }
    sessionFetch.mockResolvedValueOnce(Response.json({ code: 0, data: {
      documents: [first], folders: [{ id: 'folder' }], next_start: 'continue',
    } })).mockResolvedValueOnce(Response.json({ code: 0, data: { documents: [second, first], next_start: '' } }))
    await expect(command.read({ args: {}, fetch: sessionFetch, page })).resolves.toEqual([
      { id: 'd_2', title: 'Newer', url: 'https://mubu.com/app/edit/home/d_2', publishedAt: new Date(second.updateTime).toISOString() },
      { id: 'd_1', title: 'Older', url: 'https://mubu.com/app/edit/home/d_1', publishedAt: new Date(first.updateTime).toISOString() },
    ])
    expect(projected).toEqual([
      { status: 200, value: { code: 0, data: { documents: [{ id: first.id, name: first.name, updateTime: first.updateTime }], next_start: 'continue' } } },
      { status: 200, value: { code: 0, data: { documents: [second, { id: first.id, name: first.name, updateTime: first.updateTime }], next_start: '' } } },
    ])
    expect(sessionFetch.mock.calls.map(([url, init]) => [url, init?.body, new Headers(init?.headers).get('version')])).toEqual([
      ['https://api2.mubu.com/v3/api/list/get_all_documents_page', '{"start":""}', '3.0.0'],
      ['https://api2.mubu.com/v3/api/list/get_all_documents_page', '{"start":"continue"}', '3.0.0'],
    ])
  })

  it('queries only the native recent scope and reports expired credentials', async () => {
    const command = d11MubuFeed.commands.F6
    if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing Mubu recent reader')
    const { sessionFetch, page } = mubuPage()
    sessionFetch.mockResolvedValueOnce(Response.json({ code: 2, msg: 'Login Expired' }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { documents: [] } }))
    await expect(command.read({ args: {}, fetch: sessionFetch, page })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(command.read({ args: {}, fetch: sessionFetch, page })).resolves.toEqual([])
    expect(sessionFetch.mock.calls.map(([url, init]) => [url, init?.body])).toEqual([
      ['https://api2.mubu.com/v3/api/list/get', '{"folderId":"recent"}'],
      ['https://api2.mubu.com/v3/api/list/get', '{"folderId":"recent"}'],
    ])
  })
})

describe('WeRead account book lists', () => {
  it('requires a positive account identity from the same-origin profile', async () => {
    const verify = d11WereadFeed.commands.F2?.authCookies?.verifyActor
    if (!verify) throw new Error('Missing WeRead actor verifier')
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ errCode: -2010, errMsg: '用户不存在' }))
      .mockResolvedValueOnce(Response.json({ userVid: 12345 }))
    await expect(verify(sessionFetch, 'https://weread.qq.com')).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(verify(sessionFetch, 'https://weread.qq.com')).resolves.toBe('12345')
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('https://weread.qq.com/web/user'))
  })

  it.each([
    ['F2', 'https://weread.qq.com/web/shelf/sync?synckey=0&lectureSynckey=0', { bookInfo: { bookId: '3300045871', title: 'Shelf book' } }],
    ['F6', 'https://weread.qq.com/api/user/notebook', { book: { bookId: '3300045871', title: 'Notebook book' } }],
  ] as const)('reads %s from the current session and fails on unknown results', async (flow, url, book) => {
    const command = d11WereadFeed.commands[flow]
    if (command?.driver !== 'local') throw new Error('Missing WeRead reader')
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ books: [{ bookId: '3300045871', ...book }] }))
      .mockResolvedValueOnce(Response.json({ books: [{ bookId: 'another-book', ...book }] }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    const args = { args: {}, fetch: vi.fn<typeof fetch>(), page: null, sessionFetch }
    await expect(command.read(args)).resolves.toEqual([{ id: '3300045871', title: 'book' in book ? book.book.title : book.bookInfo.title }])
    await expect(command.read(args)).rejects.toThrow('Invalid WeRead book identity')
    await expect(command.read(args)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch.mock.calls.map(([target]) => target)).toEqual(Array(3).fill(url))
    expect(args.fetch).not.toHaveBeenCalled()
  })
})
