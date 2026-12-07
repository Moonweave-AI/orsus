import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { expect, it, vi } from 'vitest'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { feedCatalog } from '../src/catalog.ts'
import { openFeedSubscriptions } from '../src/subscriptions.ts'
import type { FeedSourceId } from '../src/types.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'
import { remoteMethods, type RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import FeedController from '../src/index.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fetch request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

declare module '@moonweaveai/cantilune-typert-protocol' {
  interface PrincipalMap {
    'feed-test-guest': { kind: 'feed-test-guest' }
  }
}

it('prefers the registered anonymous browser for a public feed with site verification', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const http = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected direct HTTP request'))
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(entry => entry.name === 'Associated Press AP')!.id
    const read = vi.fn<DesktopFeedProvider['read']>().mockResolvedValueOnce({ status: 'verification-required' })
      .mockResolvedValueOnce({ status: 'ok', fetchedAt: '2026-11-06T00:00:00Z', items: [{ id: 'ap-one', title: 'Verified article' }] })
    const accountKey = vi.fn<DesktopFeedProvider['accountKey']>().mockResolvedValue(null)
    const unavailable = async () => ({ status: 'unavailable' as const })
    ctx.provide('desktopFeedProvider', {
      catalog: () => [{ id: source, flows: ['F4'], publicFlows: ['F4'], autoFlows: ['F4'], canConnect: false, canVerifyPublic: true }],
      read, accountKey, search: unavailable, readItem: unavailable,
    })
    await expect(feeds.read(source, 'F4')).resolves.toEqual({ status: 'unavailable' })
    await expect(feeds.search({ source, flow: 'F4', mode: 'collected', query: '' })).resolves.toMatchObject({ status: 'ok', items: [] })
    await expect(feeds.read(source, 'F4')).resolves.toMatchObject({ status: 'ok', items: [{ id: 'ap-one' }] })
    expect(read).toHaveBeenNthCalledWith(1, source, 'F4', undefined, expect.any(AbortSignal))
    expect(read).toHaveBeenNthCalledWith(2, source, 'F4', undefined, expect.any(AbortSignal))
    expect(accountKey).not.toHaveBeenCalled()
    expect(http).not.toHaveBeenCalled()
  } finally {
    http.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('keeps separate saved views for the same verified Desktop account', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(entry => entry.name === 'Bilibili')!.id
    let account = 'account-a'
    const unavailable = async () => ({ status: 'unavailable' as const })
    const read = vi.fn<DesktopFeedProvider['read']>(async (_source, _flow, resource, _signal, key) => {
      if (key !== account) return { status: 'auth-required' }
      const title = resource === 'history' ? 'Viewed video' : 'Saved video'
      return { status: 'ok', fetchedAt: 'now', items: [{ id: 'same-video', title }] }
    })
    ctx.provide('desktopFeedProvider', {
      catalog: () => [{ id: source, flows: ['F6'], inputChoices: { F6: ['favorites', 'history'] }, autoFlows: ['F6'], loginFlows: ['F6'] }],
      accountKey: async () => account, read, search: unavailable, readItem: unavailable,
    })
    const defaultView = { source, flow: 'F6' as const, enabled: true }
    const history = { ...defaultView, resource: 'history' }
    await expect(feeds.upsertSubscription({ ...defaultView, resource: 'favorites' })).rejects.toThrow('Unsupported')
    await expect(feeds.readInput(source, 'F6', 'unknown')).resolves.toEqual({ status: 'unavailable' })
    await feeds.upsertSubscription(defaultView)
    await feeds.upsertSubscription(history)
    await expect.poll(async () => (await feeds.listSubscriptions()).items).toMatchObject([
      { snapshot: { items: [{ title: 'Saved video' }] } },
      { resource: 'history', snapshot: { items: [{ title: 'Viewed video' }] } },
    ])
    expect(read).toHaveBeenCalledWith(source, 'F6', undefined, expect.any(AbortSignal), 'account-a')
    expect(read).toHaveBeenCalledWith(source, 'F6', 'history', expect.any(AbortSignal), 'account-a')
    const result = await feeds.search({ source, flow: 'F6', mode: 'collected', query: 'Viewed' })
    expect(result).toMatchObject({ status: 'ok', items: [{ item: { title: 'Viewed video' } }] })
    if (result.status !== 'ok' || !result.items[0]) throw new Error('Expected retained history')
    const ref = result.items[0].ref
    account = 'account-b'
    await expect(feeds.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
    await expect(feeds.search({ source, flow: 'F6', mode: 'collected', query: '' })).resolves.toMatchObject({ status: 'ok', items: [] })
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('keeps the legacy Aliyun author subscription and a selected group on separate collection keys', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const source = brandString<FeedSourceId>(feedCatalog.find(entry => entry.name === '阿里云开发者社区')!.id)
  const otherSource = brandString<FeedSourceId>(feedCatalog.find(entry => entry.name === '百度智能云社区')!.id)
  const author = { source, flow: 'F2' as const, enabled: true }
  const group = { ...author, resource: 'https://developer.aliyun.com/group/aios/' }
  const fetchedAt = '2026-11-06T00:00:00Z'
  const url = 'https://developer.aliyun.com/article/1687818'
  const otherUrl = 'https://developer.baidu.com/article/detail.html?id=9123'
  const snapshot = (title: string) => ({ status: 'ok' as const, fetchedAt, items: [{ id: 'article:1687818', title, url }] })
  let account = 'account-a'
  let detailId = 'article:1687818'
  let switchOnDetail = false
  let nativeBody = '<div id="lark-content" class="article-inner"></div>'
  const http = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target) => {
    if (requestUrl(target) === otherUrl) return new Response('<main>Missing article body</main>')
    expect(requestUrl(target)).toBe(url)
    return new Response(`<link rel="canonical" href="${url}">${nativeBody}`)
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    const previous = await openFeedSubscriptions(facility, { intervalMs: 60000, maxItems: 10,
      now: () => fetchedAt, accountKey: async () => account, collect: async () => snapshot('Author article'), onResult() {}, onError() {} })
    try {
      await previous.upsert(author)
      await previous.refresh(author)
      await previous.upsert({ ...author, enabled: false })
    } finally { await previous.close() }
    const read = vi.fn<DesktopFeedProvider['read']>(async (_source, _flow, resource, _signal, key) => {
      if (key !== account) return { status: 'auth-required' }
      if (_source === otherSource) return { status: 'ok', fetchedAt, items: [{ id: '9123', title: 'Another provider article', url: otherUrl }] }
      if (resource === undefined) return snapshot('Author article')
      return resource === group.resource ? snapshot('Group article') : { status: 'failed' }
    })
    const unavailable = async () => ({ status: 'unavailable' as const })
    const readItem = vi.fn<DesktopFeedProvider['readItem']>(async () => {
      if (switchOnDetail) account = 'account-b'
      return { status: 'ok', fetchedAt, items: [{
        id: detailId, title: 'Group article', url, content: { format: 'text', text: 'Hydrated Lark article body' },
      }] }
    })
    ctx.provide('desktopFeedProvider', {
      catalog: () => [{ id: source, flows: ['F2'], inputFlows: { F2: 'community' }, optionalInputFlows: ['F2'], autoFlows: ['F2'], loginFlows: ['F2'],
        nativeDetail: true, nativeDetailPublic: true }, { id: otherSource, flows: ['F2'], loginFlows: ['F2'], nativeDetail: true, nativeDetailPublic: true }],
      accountKey: async () => account, read, search: unavailable, readItem,
    })
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = ctx.extend({ invocation }).feedController
    const old = (await feeds.listSubscriptions()).items[0]
    expect(old?.resource).toBeUndefined()
    expect(old?.snapshot?.items[0]?.ref).toBeDefined()
    await expect(feeds.read(source, 'F2')).resolves.toMatchObject({ items: [{ title: 'Author article' }] })
    await expect(feeds.readInput(source, 'F2', group.resource)).resolves.toMatchObject({ items: [{ title: 'Group article' }] })
    await expect(feeds.readInput(source, 'F2', 'https://example.com/group/aios/')).resolves.toEqual({ status: 'failed' })
    await feeds.upsertSubscription(author)
    await feeds.upsertSubscription(group)
    await expect.poll(async () => (await feeds.listSubscriptions()).items).toMatchObject([
      { snapshot: { items: [{ title: 'Author article' }] } },
      { resource: group.resource, snapshot: { items: [{ title: 'Group article' }] } },
    ])
    const saved = (await feeds.listSubscriptions()).items
    expect(saved[0]?.resource).toBeUndefined()
    expect(saved[0]?.snapshot?.items[0]?.ref).toBe(old?.snapshot?.items[0]?.ref)
    const groupRef = saved[1]?.snapshot?.items[0]?.ref
    if (!groupRef) throw new Error('Missing retained Aliyun group article')
    expect(groupRef).not.toBe(saved[0]?.snapshot?.items[0]?.ref)
    await expect(feeds.readItem(groupRef)).resolves.toMatchObject({ status: 'ok', content: { kind: 'full', text: 'Hydrated Lark article body' } })
    expect(readItem).toHaveBeenCalledWith(source, 'F2', { id: detailId, url }, expect.any(AbortSignal))
    detailId = 'article:1687819'
    await expect(feeds.readItem(groupRef)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
    nativeBody = '<div class="article-inner markdown-body"><p>Existing Markdown body</p></div>'
    await expect(feeds.readItem(groupRef)).resolves.toMatchObject({ status: 'ok', content: { kind: 'full', text: '<p>Existing Markdown body</p>' } })
    const other = await feeds.read(otherSource, 'F2')
    const otherRef = other.status === 'ok' && other.items[0]?.ref
    if (!otherRef) throw new Error('Missing other provider’s retained article')
    await expect(feeds.readItem(otherRef)).resolves.toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
    expect(readItem).toHaveBeenCalledTimes(2)
    nativeBody = '<div id="lark-content" class="article-inner"></div>'
    detailId = 'article:1687818'
    switchOnDetail = true
    await expect(feeds.readItem(groupRef)).resolves.toEqual({ status: 'unavailable' })
    expect(readItem).toHaveBeenCalledTimes(3)
    switchOnDetail = false
    account = 'account-a'
    expect(read).toHaveBeenCalledWith(source, 'F2', undefined, expect.any(AbortSignal), 'account-a')
    expect(read).toHaveBeenCalledWith(source, 'F2', group.resource, expect.any(AbortSignal), 'account-a')
    await expect(feeds.removeSubscription({ source, flow: 'F2', enabled: true })).resolves.toBe(true)
    expect((await feeds.listSubscriptions()).items.map(entry => entry.resource)).toEqual([group.resource])
    account = 'account-b'
    await expect(feeds.readItem(groupRef)).resolves.toEqual({ status: 'unavailable' })
    expect(readItem).toHaveBeenCalledTimes(3)
  } finally {
    http.mockRestore()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it.each(['new', 'explicit', 'both'] as const)('keeps WhatsApp update aliases on their existing collection keys (%s)', async (scenario) => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const source = brandString<FeedSourceId>(feedCatalog.find(entry => entry.name === 'WhatsApp Channels')!.id)
  const account = 'verified-neighbor'
  const snapshot = { status: 'ok' as const, fetchedAt: '2026-11-06T00:00:00Z',
    items: [{ id: 'channel-post', title: 'Channel update', content: { text: 'Exact native body', format: 'text' as const } }] }
  const defaultView = { source, flow: 'F2' as const, enabled: true }
  const explicitView = { ...defaultView, resource: 'followedUpdates' }
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const facility = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    if (scenario !== 'new') {
      const previous = await openFeedSubscriptions(facility, { intervalMs: 60000, maxItems: 10,
        now: () => snapshot.fetchedAt, accountKey: async () => account, collect: async () => snapshot, onResult() {}, onError() {} })
      try {
        const views = scenario === 'both' ? [defaultView, explicitView] : [explicitView]
        for (const view of views) {
          await previous.upsert(view)
          await previous.refresh(view)
          await previous.upsert({ ...view, enabled: false })
        }
      } finally {
        await previous.close()
      }
    }
    const unavailable = async () => ({ status: 'unavailable' as const })
    ctx.provide('desktopFeedProvider', {
      catalog: () => [{ id: source, flows: ['F2'], inputChoices: { F2: ['followedUpdates', 'followedChannels'] },
        autoFlows: ['F2'], loginFlows: ['F2'] }],
      accountKey: async () => account, read: async () => snapshot, search: unavailable, readItem: unavailable,
    })
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = ctx.extend({ invocation }).feedController
    const oldRefs = (await feeds.listSubscriptions()).items.map(value => value.snapshot?.items[0]?.ref)
    expect(oldRefs.every(Boolean)).toBe(true)
    await Promise.all([feeds.upsertSubscription(defaultView), feeds.upsertSubscription(explicitView)])
    const expected = scenario === 'both' ? [undefined, 'followedUpdates'] : [scenario === 'explicit' ? 'followedUpdates' : undefined]
    expect((await feeds.listSubscriptions()).items.map(value => value.resource)).toEqual(expected)
    const [omitted, explicit] = await Promise.all([feeds.read(source, 'F2'), feeds.readInput(source, 'F2', 'followedUpdates')])
    if (omitted.status !== 'ok' || explicit.status !== 'ok') throw new Error('Expected both aliases to read channel updates')
    expect(omitted.items[0]?.ref === explicit.items[0]?.ref).toBe(scenario !== 'both')
    for (const ref of oldRefs) {
      if (!ref) throw new Error('Expected old retained item reference')
      await expect(feeds.readItem(ref)).resolves.toMatchObject({ content: { text: 'Exact native body' } })
    }
    await expect(feeds.removeSubscription(scenario === 'explicit' ? defaultView : explicitView)).resolves.toBe(true)
    expect((await feeds.listSubscriptions()).items.map(value => value.resource)).toEqual(scenario === 'both' ? [undefined] : [])
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('restores enabled subscriptions and preserves a bounded snapshot across reopen', async () => {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  const value = { source: brandString<FeedSourceId>('source'), flow: 'F1' as const, enabled: true }
  const collect = vi.fn().mockResolvedValue({ status: 'ok', fetchedAt: 'now', items: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] })
  const options = { intervalMs: 60_000, maxItems: 1, collect, onError: vi.fn(), onResult: vi.fn(), now: () => 'now' }
  const first = await openFeedSubscriptions(facility, options)
  await first.upsert(value)
  await first.refresh(value)
  expect(first.list()[0]?.snapshot?.items).toHaveLength(1)
  await first.close()
  const second = await openFeedSubscriptions(facility, options)
  expect(second.list()[0]?.snapshot?.items).toHaveLength(1)
  await second.refresh(value)
  expect(collect).toHaveBeenCalledTimes(2)
  await second.close()
  await ctx.fiber.dispose()
})

it('coalesces refresh and aborts in-flight work on close', async () => {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  const value = { source: brandString<FeedSourceId>('source'), flow: 'F1' as const, enabled: true }
  const collect = vi.fn((_value, signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
  }))
  const onError = vi.fn()
  const manager = await openFeedSubscriptions(facility, { intervalMs: 60_000, maxItems: 1, collect, onError, onResult: vi.fn(), now: () => 'now' })
  await manager.upsert(value)
  void manager.refresh(value)
  expect(collect).toHaveBeenCalledTimes(1)
  await manager.close()
  expect(onError).not.toHaveBeenCalled()
  await ctx.fiber.dispose()
})

it('keeps the last successful snapshot and exposes a failed attempt', async () => {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  const value = { source: brandString<FeedSourceId>('source'), flow: 'F1' as const, enabled: true }
  const collect = vi.fn().mockResolvedValueOnce({ status: 'ok', fetchedAt: 'first', items: [{ id: 'a', title: 'A' }] })
    .mockResolvedValueOnce({ status: 'unavailable' })
  const onError = vi.fn(), onResult = vi.fn()
  const manager = await openFeedSubscriptions(facility, { intervalMs: 60_000, maxItems: 1, collect, onError, onResult, now: () => 'attempt' })
  await manager.upsert(value)
  await manager.refresh(value)
  await manager.refresh(value)
  expect(manager.list()[0]).toMatchObject({ lastStatus: 'unavailable', lastAttempt: 'attempt', snapshot: { fetchedAt: 'first' } })
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ lastStatus: 'unavailable' }), 'collect')
  expect(onResult).toHaveBeenCalledTimes(2)
  await manager.close()
  await ctx.fiber.dispose()
})

it('does not restore a removed subscription when its pending read finishes', async () => {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  const value = { source: brandString<FeedSourceId>('source'), flow: 'F1' as const, enabled: true }
  let finish!: (value: { status: 'ok'; fetchedAt: string; items: never[] }) => void
  const collect = vi.fn(() => new Promise<{ status: 'ok'; fetchedAt: string; items: never[] }>((resolve) => { finish = resolve }))
  const manager = await openFeedSubscriptions(facility, {
    intervalMs: 60_000, maxItems: 1, collect, onError: vi.fn(), onResult: vi.fn(), now: () => 'attempt',
  })
  await manager.upsert(value)
  const pending = manager.refresh(value)
  await manager.remove(value)
  finish({ status: 'ok', fetchedAt: 'late', items: [] })
  await pending
  expect(manager.list()).toEqual([])
  await manager.close()
  await ctx.fiber.dispose()
})

it('waits for an accepted write during shutdown and rejects new operations', async () => {
  const ctx = new Context()
  await ctx.plugin(Storage)
  const backend = new MemoryStorageBackend()
  const open = backend.kv.open.bind(backend.kv)
  let release!: () => void
  let entered!: () => void
  const blocked = new Promise<void>((resolve) => { release = resolve })
  const started = new Promise<void>((resolve) => { entered = resolve })
  vi.spyOn(backend.kv, 'open').mockImplementation(async (descriptor) => {
    const unit = await open(descriptor)
    const put = unit.putRecord.bind(unit)
    vi.spyOn(unit, 'putRecord').mockImplementation(async (table, key, record) => {
      entered()
      await blocked
      await put(table, key, record)
    })
    return unit
  })
  ctx.storage.backend.register('memory', backend)
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  const value = { source: brandString<FeedSourceId>('source'), flow: 'F1' as const, enabled: true }
  const collect = vi.fn().mockResolvedValue({ status: 'failed' })
  const manager = await openFeedSubscriptions(facility, {
    intervalMs: 60_000, maxItems: 1, collect, onError: vi.fn(), onResult: vi.fn(), now: () => 'attempt',
  })
  const write = manager.upsert(value)
  await started
  const closing = manager.close()
  await expect(manager.upsert(value)).rejects.toThrow('closed')
  release()
  await write
  await closing
  expect(collect).not.toHaveBeenCalled()
  const restored = await openFeedSubscriptions(facility, {
    intervalMs: 60_000, maxItems: 1, collect, onError: vi.fn(), onResult: vi.fn(), now: () => 'attempt',
  })
  expect(restored.list()).toHaveLength(1)
  await restored.close()
  await ctx.fiber.dispose()
})

it('cancels a removed subscription without cancelling another subscription', async () => {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  const first = { source: brandString<FeedSourceId>('one'), flow: 'F1' as const, enabled: true }
  const second = { source: brandString<FeedSourceId>('two'), flow: 'F1' as const, enabled: true }
  let started!: () => void
  const ready = new Promise<void>((resolve) => { started = resolve })
  const collect = vi.fn((value: typeof first, signal: AbortSignal) => {
    if (value.source === first.source) return new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
      started()
    })
    return Promise.resolve({ status: 'ok' as const, fetchedAt: 'now', items: [] })
  })
  const manager = await openFeedSubscriptions(facility, {
    intervalMs: 60_000, maxItems: 1, collect, onError: vi.fn(), onResult: vi.fn(), now: () => 'now',
  })
  await manager.upsert(first)
  await ready
  await manager.upsert(second)
  const pending = manager.refresh(second)
  await manager.remove(first)
  await pending
  expect(manager.list()).toMatchObject([{ source: second.source, lastStatus: 'ok' }])
  await manager.close()
  await ctx.fiber.dispose()
})

it('mounts the Host service, enforces owner access, and restores a saved subscription', async () => {
  const backend = new MemoryStorageBackend()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', backend)
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(MemoryCredentials)
  const config = { timeoutMs: 1000, maxBytes: 1024, maxItems: 1, refreshIntervalMs: 60000,
    maxInputReads: 1, maxInputRedirects: 0, mastodonAuthorizationTimeoutMs: 300000, authorizationBroker: 'https://auth.moonweaveai.org' }
  const fiber = await ctx.plugin(FeedController, config)
  const owner = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = {
    peer: owner,
    request: { namespace: 'feeds', method: 'upsertSubscription', args: {} },
    service: 'feedController',
    signal: new AbortController().signal,
    uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
  }
  const bound = ctx.extend({ invocation }).feedController
  const source = bound.catalog().find(entry => entry.available.length > 0)!
  const request = { source: source.id, flow: source.available[0]!, enabled: false }
  expect(remoteMethods(bound).map(method => method.method)).toContain('listSubscriptions')
  await bound.upsertSubscription(request)
  expect(await bound.listSubscriptions()).toMatchObject({ refreshIntervalMs: 60000, items: [request] })
  const guest = new Peer(ctx, { principal: { kind: 'feed-test-guest' } })
  const guestInvocation: RemoteInvocation = { ...invocation, peer: guest }
  await expect(ctx.extend({ invocation: guestInvocation }).feedController.listSubscriptions()).rejects.toThrow('owner')
  await expect(ctx.extend({ invocation: guestInvocation }).feedController.upsertSubscription(request)).rejects.toThrow('owner')
  const browserSource = bound.catalog().find(entry => entry.name === 'Pixiv')!
  const browserFlow = browserSource.flows[0]!
  const search = vi.fn(async () => ({ status: 'ok' as const, fetchedAt: 'now', items: [{ id: '777', title: 'Search hit' }] }))
  const readItem = vi.fn(async () => ({ status: 'ok' as const, fetchedAt: 'now',
    items: [{ id: '777', title: 'Search hit', content: { text: 'Full browser detail', format: 'text' as const } }] }))
  let account: string | null = 'account-a'
  let nativeDetailPublic = false
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: browserSource.id, flows: [browserFlow], nativeSearchFlow: browserFlow,
      nativeSearch: true, nativeDetail: true, nativeDetailPublic }],
    accountKey: async () => account, read: async () => ({ status: 'unavailable' }), search, readItem,
  })
  const query = { source: browserSource.id, flow: browserFlow, mode: 'native' as const, query: 'provider match' }
  expect(await ctx.extend({ invocation: guestInvocation }).feedController.search(query)).toEqual({ status: 'unavailable' })
  expect(search).not.toHaveBeenCalled()
  const found = await bound.search(query)
  expect(found).toMatchObject({ status: 'ok', mode: 'native', items: [{ item: { id: '777' } }] })
  if (found.status !== 'ok') throw new Error('Expected a native result')
  const ref = found.items[0]!.ref
  expect(await bound.search({ ...query, mode: 'collected', query: 'Search hit' }))
    .toMatchObject({ status: 'ok', items: [] })
  expect(await bound.readItem(ref)).toMatchObject({ status: 'ok',
    content: { kind: 'full', origin: 'native', text: 'Full browser detail' } })
  expect(search).toHaveBeenCalledWith(browserSource.id, query.query, expect.any(AbortSignal), 'account-a')
  expect(readItem).toHaveBeenLastCalledWith(browserSource.id, browserFlow, { id: '777' }, expect.any(AbortSignal), 'account-a')
  nativeDetailPublic = true
  expect(await bound.readItem(ref)).toMatchObject({ status: 'ok',
    content: { kind: 'full', origin: 'native', text: 'Full browser detail' } })
  expect(readItem).toHaveBeenLastCalledWith(browserSource.id, browserFlow, { id: '777' }, expect.any(AbortSignal))
  readItem.mockResolvedValueOnce({ status: 'ok', fetchedAt: 'now', items: [
    { id: '777', title: 'Search hit', content: { text: 'Ambiguous response', format: 'text' } },
    { id: '778', title: 'Another item', content: { text: 'Unrelated body', format: 'text' } },
  ] })
  expect(await bound.readItem(ref)).toMatchObject({ status: 'ok', content: { kind: 'unavailable' } })
  readItem.mockImplementationOnce(async () => {
    account = 'account-b'
    return { status: 'ok', fetchedAt: 'now',
      items: [{ id: '777', title: 'Search hit', content: { text: 'Public detail after account switch', format: 'text' } }] }
  })
  expect(await bound.readItem(ref)).toEqual({ status: 'unavailable' })
  expect(readItem).toHaveBeenCalledTimes(4)
  account = 'account-b'
  expect(await bound.readItem(ref)).toEqual({ status: 'unavailable' })
  expect(readItem).toHaveBeenCalledTimes(4)
  await guest.dispose()
  await fiber.dispose()
  const resumed = await ctx.plugin(FeedController, config)
  expect((await ctx.extend({ invocation }).feedController.listSubscriptions()).items).toMatchObject([request])
  await resumed.dispose()
  await owner.dispose()
  await ctx.fiber.dispose()
})

it('restores the full retained body only for the same connected account', async () => {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend())
  const facility = new DomainFacility(ctx, { backend: 'memory' })
  const value = { source: brandString<FeedSourceId>('source'), flow: 'F6' as const, enabled: true }
  let key: string | null = 'account-a'
  const item = { id: 'a', title: 'Private', content: { text: 'Full body', format: 'text' } }
  const collect = vi.fn().mockResolvedValueOnce({ status: 'ok', fetchedAt: 'now', items: [item] })
    .mockResolvedValue({ status: 'unavailable' })
  const options = { intervalMs: 60_000, maxItems: 1, collect, onError: vi.fn(), onResult: vi.fn(),
    now: () => 'now', accountKey: async () => key }
  const first = await openFeedSubscriptions(facility, options)
  try {
    await first.upsert(value)
    await first.refresh(value)
    expect(await first.visible()).toMatchObject([{ snapshot: { items: [item] } }])
  } finally { await first.close() }
  const restored = await openFeedSubscriptions(facility, options)
  try {
    await restored.refresh(value)
    expect(await restored.visible()).toMatchObject([{ snapshot: { items: [item] } }])
    key = 'account-b'
    expect((await restored.visible())[0]).not.toHaveProperty('snapshot')
    key = null
    expect((await restored.visible())[0]).not.toHaveProperty('snapshot')
    await restored.clearSnapshots(value.source, [value.flow])
    expect(restored.list()[0]).toMatchObject(value)
    expect(restored.list()[0]).not.toHaveProperty('snapshot')
  } finally {
    await restored.close()
    await ctx.fiber.dispose()
  }
})
