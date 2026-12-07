/** Owner-only local account onboarding reaches the normal collection and retained-account fences. */
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../src/index.ts'
import type { WechatSetupCandidateId, WechatSetupState } from '../src/wechat-onboarding-types.ts'

it('keeps discovery separate from authorization and fences all retained articles to the connected local account', async () => {
  const ctx = new Context()
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const first = brandString<WechatSetupCandidateId>('fixture-wechat-a')
  const second = brandString<WechatSetupCandidateId>('fixture-wechat-b')
  const candidates = [{ id: first, label: 'Local account A' }, { id: second, label: 'Local account B' }]
  let selected: WechatSetupCandidateId | undefined
  let authorizeSecond = false
  const discover = vi.fn(async (): Promise<WechatSetupState> => ({ status: 'ready', candidates, ...(selected && { connected: selected }) }))
  const connect = vi.fn(async (id: WechatSetupCandidateId, active: AbortSignal): Promise<WechatSetupState> => {
    active.throwIfAborted()
    if (id === second && !authorizeSecond) return { status: 'unavailable', reason: 'needs-supported-authorization' }
    selected = id
    return { status: 'ready', candidates, connected: id }
  })
  const read = vi.fn(async (_limit: number, active: AbortSignal, expected: string) => {
    active.throwIfAborted()
    return expected === selected ? [{ id: 'article', title: `Article for ${selected}`, summary: 'A delivered subscription summary' }] : undefined
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain)
    ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = { peer: owner, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal, uplink: async function* () {} }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(value => value.name === '微信公众号订阅')!
    expect(source.localWechatSetup).toBe(true)
    expect(await feeds.discoverWechatFeedAccounts(signal)).toEqual({ status: 'unavailable', reason: 'provider-disabled' })
    ctx.provide('wechatFeedOnboarding', { discover, connect })
    ctx.provide('wechatMessageFeedProvider', { available: () => selected !== undefined,
      accountKey: async (active: AbortSignal) => { active.throwIfAborted(); return selected ?? null }, read })
    expect(await ctx.feedController.discoverWechatFeedAccounts(signal)).toEqual({ status: 'unavailable', reason: 'permission-required' })
    expect(await ctx.feedController.connectWechatFeedAccount(first, signal)).toEqual({ status: 'unavailable', reason: 'permission-required' })
    expect(discover).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
    expect(await feeds.discoverWechatFeedAccounts(signal)).toEqual({ status: 'ready', candidates })
    expect(await feeds.read(source.id, 'F2')).toEqual({ status: 'unavailable' })
    expect(read).not.toHaveBeenCalled()
    expect(await feeds.connectWechatFeedAccount(first, signal)).toEqual({ status: 'ready', candidates, connected: first })
    expect(connect).toHaveBeenLastCalledWith(first, signal)
    expect(feeds.catalog().find(value => value.id === source.id)?.available).toContain('F2')
    const received = await feeds.read(source.id, 'F2')
    if (received.status !== 'ok' || !received.items[0]?.ref) throw new Error('Expected a retained authorized article')
    const ref = received.items[0].ref
    expect(await feeds.readItem(ref)).toMatchObject({ status: 'ok', content: { text: 'A delivered subscription summary' } })
    const matches = await feeds.search({ source: source.id, mode: 'collected', query: 'delivered' })
    if (matches.status !== 'ok') throw new Error('Expected authorized retained search')
    expect(matches.items[0]?.ref).toBe(ref)
    await feeds.upsertSubscription({ source: source.id, flow: 'F2', enabled: true })
    await expect.poll(async () => (await feeds.listSubscriptions()).items[0]?.snapshot?.items[0]?.ref).toBe(ref)
    expect(await feeds.connectWechatFeedAccount(second, signal)).toEqual({ status: 'unavailable', reason: 'needs-supported-authorization' })
    expect(selected).toBe(first)
    expect(await feeds.readItem(ref)).toMatchObject({ status: 'ok' })
    authorizeSecond = true
    expect(await feeds.connectWechatFeedAccount(second, signal)).toEqual({ status: 'ready', candidates, connected: second })
    expect(await feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect((await feeds.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
  } finally { await owner.dispose(); await ctx.fiber.dispose() }
})
