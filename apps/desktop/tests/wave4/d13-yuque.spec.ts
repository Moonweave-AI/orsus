/** Signed-in Yuque collection and browsing reads. */
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { yuqueLibraryFeeds } from '../../src/feed-sources/wave4/d13-yuque.ts'

const command = yuqueLibraryFeeds[0]?.commands.F6
if (command?.driver !== 'local') throw new Error('Missing Yuque F6 reader')
const reader = command.read
const actor = { id: 17, login: 'reader' }
const book = { slug: 'knowledge-base', user: { login: 'team' } }
const envelope = (data: object) => Response.json({ data })

function read(sessionFetch: typeof fetch) {
  return reader({ page: null, sessionFetch, args: {}, fetch: vi.fn() })
}

it('reads the signed-in marks and View history with distinct row identifiers', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(envelope(actor))
    .mockResolvedValueOnce(envelope({ actions: [
      { id: 40, target_type: 'Book', target: { slug: book.slug, name: 'Knowledge base' }, target_group: book.user },
      { id: 41, target_type: 'Doc', target: { slug: 'intro', title: 'Introduction' }, target_group: book.user, target_book: book },
      { id: 42, target_type: 'User', target: { slug: 'member', title: 'Member' } },
    ] }))
    .mockResolvedValueOnce(envelope({ list: [{ id: 52, slug: 'intro', title: 'Introduction', book }], end: true }))
    .mockResolvedValueOnce(envelope(actor))
  await expect(read(sessionFetch)).resolves.toEqual([
    { id: 'favorite:40', title: 'Knowledge base', url: 'https://www.yuque.com/team/knowledge-base' },
    { id: 'favorite:41', title: 'Introduction', url: 'https://www.yuque.com/team/knowledge-base/intro' },
    { id: 'recent:52', title: 'Introduction', url: 'https://www.yuque.com/team/knowledge-base/intro' },
  ])
  expect(sessionFetch.mock.calls.map(([input, init]) => [(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url), init?.method ?? 'GET'])).toEqual([
    ['https://www.yuque.com/api/mine', 'GET'],
    ['https://www.yuque.com/api/mine/marks?offset=0&limit=20&type=all', 'GET'],
    ['https://www.yuque.com/api/recent/list?offset=0&limit=20&type=Doc&action=View', 'GET'],
    ['https://www.yuque.com/api/mine', 'GET'],
  ])
})

it('returns the provider’s empty lists only while the same signed-in actor is present', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(envelope(actor))
    .mockResolvedValueOnce(envelope({ actions: [] }))
    .mockResolvedValueOnce(envelope({ list: [], end: true }))
    .mockResolvedValueOnce(envelope(actor))
  await expect(read(sessionFetch)).resolves.toEqual([])

  sessionFetch
    .mockResolvedValueOnce(envelope(actor))
    .mockResolvedValueOnce(envelope({ actions: [] }))
    .mockResolvedValueOnce(envelope({ list: [], end: true }))
    .mockResolvedValueOnce(envelope({ id: 99, login: 'different' }))
  await expect(read(sessionFetch)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('does not use a guest response, an unknown list, or a missing endpoint as an empty collection', async () => {
  const guest = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ status: 401 }, { status: 401 }))
  await expect(read(guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(guest).toHaveBeenCalledOnce()

  const missing = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(envelope(actor))
    .mockResolvedValueOnce(Response.json({ status: 404 }, { status: 404 }))
  await expect(read(missing)).rejects.toThrow('HTTP 404')

  const unknownList = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(envelope(actor))
    .mockResolvedValueOnce(envelope({ actions: [] }))
    .mockResolvedValueOnce(envelope({ edited: [] }))
  await expect(read(unknownList)).rejects.toThrow('Invalid Yuque collection list')
})
