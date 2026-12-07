/** Actual Desktop normalization and Host retention keep native Fliggy official identity and account isolation. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../../../../../apps/desktop/src/feed-adapters.ts'
import { feedPageActorKey, type FeedCommand } from '../../../../../apps/desktop/src/feed-descriptor.ts'
import { fliggyFollowFixture } from '../../../../../apps/desktop/tests/wave7/local-follow-fixture.ts'
import { feedPageFixture } from '../../../../../apps/desktop/tests/feed-page-fixture.ts'
import type { DesktopFeedProvider } from '../../src/desktop-provider.ts'
import FeedController from '../../src/index.ts'

it('retains verified followed-shop official works, opens the same native full caption and hides it after an account switch', async () => {
  const descriptor = openCliFeedDescriptors.find(source => source.sourceName === '飞猪')
  const command = descriptor?.commands.F2
  if (!descriptor || !command?.authPage || !descriptor.detail) throw new Error('Missing registered Fliggy official following/detail reader')
  const actorPage = command.authPage
  const nativeDetail = descriptor.detail
  const accounts = ['123456789']
  const h = fliggyFollowFixture({ accounts })
  const key = () => feedPageActorKey(descriptor.id, actorPage, h.page)
  const run = async (selected: FeedCommand, input?: string, expected?: string) => {
    const accountKey = selected.authPage ? await key() : null
    if (selected.authPage && (!accountKey || expected !== undefined && expected !== accountKey)) return { status: 'auth-required' as const }
    const items = await runFeedCommand(descriptor, selected, h.page, 20, 2_097_152, input, selected.authPage && accountKey
      ? { signal: new AbortController().signal, timeoutMs: 1000, accountKey } : undefined)
    return { status: 'ok' as const, items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
  }
  const provider: DesktopFeedProvider = {
    catalog: () => [{ id: descriptor.id, flows: ['F2'], inputFlows: { F2: 'account' }, loginFlows: ['F2'], autoFlows: ['F2'],
      nativeDetail: true, nativeDetailPublic: true, canConnect: true }],
    accountKey: key,
    read: async (_source, _flow, input, _signal, expected) => run(command, input, expected),
    search: async () => ({ status: 'unavailable' }),
    readItem: async (_source, _flow, item) => run(nativeDetail.command, item.url),
  }
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  ctx.provide('desktopFeedProvider', provider)
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {} }
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(h.fetcher)
  try {
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = await feeds.readInput(descriptor.id, 'F2', '3504342744')
    if (result.status !== 'ok') throw new Error(`Fliggy collection failed: ${result.status}`)
    const item = result.items[0]
    if (!item?.ref) throw new Error('Missing retained Fliggy official publication')
    expect(result.items).toHaveLength(20)
    const search = await feeds.search({ mode: 'collected', source: descriptor.id, flow: 'F2', query: item.title })
    if (search.status !== 'ok') throw new Error('Fliggy retained search failed')
    expect(search.items[0]?.ref).toBe(item.ref)
    const opened = await feeds.readItem(item.ref)
    if (opened.status !== 'ok' || opened.content.kind !== 'full') throw new Error('Fliggy retained native full caption unavailable')
    expect(opened.hit.item.id).toBe('official:3504342744:70263587443577')
    expect(opened.content.format).toBe('html')
    expect(opened.content.text).toContain('JW MARRIOTT. STAY IN THE MOMENT.')
    await expect(JSON.stringify({ source: '飞猪', flow: 'F2', resource: '3504342744', item: opened.hit.item, content: opened.content }, null, 2) + '\n')
      .toMatchFileSnapshot('./expected/fliggy-official-retained.json')
    accounts[0] = '987654321'
    const switched = await feeds.search({ mode: 'collected', source: descriptor.id, flow: 'F2', query: item.title })
    expect(switched.status === 'ok' ? switched.items : []).toEqual([])
    expect((await feeds.readItem(item.ref)).status).not.toBe('ok')
  } finally {
    fetcher.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('keeps the registered product reader text format and truncation after composing official publication details', async () => {
  const descriptor = openCliFeedDescriptors.find(source => source.sourceName === '飞猪')
  if (!descriptor?.detail) throw new Error('Missing registered Fliggy product detail')
  const goto = vi.fn(async (_url: string) => {})
  const page = feedPageFixture({ goto, evaluate: async () => ({ title: '原商品', seller: '原商家', blocks: ['原预订规则'] }) })
  const rows = await runFeedCommand(descriptor, descriptor.detail.command, page, 1, 65536, 'https://traveldetail.fliggy.com/item.htm?id=12345')
  expect(rows).toEqual([{ id: '12345', title: '原商品', url: 'https://outfliggys.m.taobao.com/app/trip/rx-travel-detail/pages/index?id=12345',
    content: { text: '商家 · 原商家\n\n原预订规则', format: 'text', truncated: true } }])
  expect(goto).toHaveBeenCalledWith('https://outfliggys.m.taobao.com/app/trip/rx-travel-detail/pages/index?id=12345')
})
