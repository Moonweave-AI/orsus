/** Feishu Drive's favorites and recently opened items in one verified session. */
import { expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { feishuLibraryFeeds } from '../../src/feed-sources/wave4/d13-feishu.ts'

const command = feishuLibraryFeeds[0]?.commands.F6
if (command?.driver !== 'local') throw new Error('Missing Feishu F6 reader')
const reader = command.read
const actor = '7700000000000000017'
const profile = (id = actor) => Response.json({ code: 0, data: { user: { id } } })

function drive(nodes: Record<string, unknown>) {
  return Response.json({ code: 0, data: { node_list: Object.keys(nodes), entities: { nodes } } })
}

function read(sessionFetch: typeof fetch) {
  return reader({ page: null, sessionFetch, args: {}, fetch: vi.fn() })
}

it('reads starred documents and recently opened Base files without using edit timestamps', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(profile())
    .mockResolvedValueOnce(drive({
      nodeA: { obj_token: 'docA', type: 22, name: 'Starred document', url: 'https://team.feishu.cn/docx/docA?from=drive', star_time: '1760000000' },
      folder: { type: 0 },
    }))
    .mockResolvedValueOnce(drive({
      nodeB: { obj_token: 'baseB', type: 8, name: 'Opened base', url: 'https://team.feishu.cn/base/baseB', open_time: 1750000000, edit_time: 1760000000 },
      nodeC: { obj_token: 'docC', type: 22, name: 'Opened document', url: '/docx/docC', edit_time: 1760000000 },
    }))
    .mockResolvedValueOnce(profile())
  await expect(read(sessionFetch)).resolves.toEqual([
    { id: 'favorite:nodeA', title: 'Starred document', url: 'https://team.feishu.cn/docx/docA', publishedAt: new Date(1760000000000).toISOString() },
    { id: 'recent:nodeB', title: 'Opened base', url: 'https://team.feishu.cn/base/baseB', publishedAt: new Date(1750000000000).toISOString() },
    { id: 'recent:nodeC', title: 'Opened document', url: 'https://www.feishu.cn/docx/docC' },
  ])
  expect(sessionFetch.mock.calls.map(([input, init]) => [(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url), init?.method ?? 'GET'])).toEqual([
    ['https://www.feishu.cn/accounts/web/user?app_id=12', 'GET'],
    ['https://www.feishu.cn/space/api/explorer/v2/star/list/?length=20', 'GET'],
    ['https://www.feishu.cn/space/api/explorer/recent/list/?length=20&rank=6', 'GET'],
    ['https://www.feishu.cn/accounts/web/user?app_id=12', 'GET'],
  ])
  expect(new Headers(sessionFetch.mock.calls[0]?.[1]?.headers).get('x-app-id')).toBe('12')
})

it('accepts valid empty lists but discards them on an actor change', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(profile()).mockResolvedValueOnce(drive({})).mockResolvedValueOnce(drive({})).mockResolvedValueOnce(profile())
    .mockResolvedValueOnce(profile()).mockResolvedValueOnce(drive({})).mockResolvedValueOnce(drive({})).mockResolvedValueOnce(profile('7700000000000000099'))
  await expect(read(sessionFetch)).resolves.toEqual([])
  await expect(read(sessionFetch)).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('rejects guest responses and unknown lists', async () => {
  const guest = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 4002 }, { status: 401 }))
  await expect(read(guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  expect(guest).toHaveBeenCalledOnce()

  const expired = vi.fn<typeof fetch>().mockResolvedValueOnce(profile())
    .mockResolvedValueOnce(Response.json({ code: 5, msg: 'Login Required', data: {} }))
  await expect(read(expired)).rejects.toBeInstanceOf(FeedAuthRequiredError)

  const missing = vi.fn<typeof fetch>().mockResolvedValueOnce(profile()).mockResolvedValueOnce(new Response(null, { status: 404 }))
  await expect(read(missing)).rejects.toThrow('HTTP 404')

  const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(profile()).mockResolvedValueOnce(Response.json({ code: 0, data: {} }))
  await expect(read(unknown)).rejects.toThrow('Invalid Feishu Drive list')
})

it('rejects a mismatched document URL even when the provider hostname is allowed', async () => {
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(profile())
    .mockResolvedValueOnce(drive({ node: { obj_token: 'docA', type: 22, name: 'Starred', url: 'https://team.feishu.cn/docx/different' } }))
  await expect(read(sessionFetch)).rejects.toThrow('Invalid Feishu document URL')
})
