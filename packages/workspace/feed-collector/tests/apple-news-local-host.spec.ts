/** Fixture-only local News consent reaches Host manual/scheduled collection and survives restart. */
import { readFile } from 'node:fs/promises'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { CredentialRecord } from '@moonweaveai/cantilune-credentials'
import type { FeedItemRef } from '../src/types.ts'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { AppleNewsNativeSavedProvider, type AppleNewsNativeSystem } from '../src/apple-news-native-provider.ts'
import FeedController from '../src/index.ts'

const bytes = await readFile(new URL('./fixtures/apple-news-native/reading-list.bin', import.meta.url))
const xml = await readFile(new URL('./fixtures/apple-news-native/saved.xml', import.meta.url), 'utf8')
const limits = { maxBytes: 16_384, maxItems: 10, timeoutMs: 5000 }

function fixtures() {
  const records = new Map<string, CredentialRecord>()
  const store = {
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, update: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const value = await update(records.get(key))
      if (value !== undefined) records.set(key, value)
      return records.get(key)
    },
  }
  const system: AppleNewsNativeSystem = {
    available: vi.fn(() => true), scope: vi.fn(async () => 'synthetic-os-user-and-store'),
    read: vi.fn(async () => bytes), decodePlist: vi.fn(async () => xml),
  }
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    return new Response(`<meta property="og:type" content="article"><meta property="og:title" content="Saved publisher headline">
      <meta property="og:description" content="Available publisher synopsis">
      <meta name="apple-itunes-app" content="app-id=1066498020, app-argument=${url.href}">`)
  })
  return { store, system, fetcher, media: new MemoryMediaPool() }
}

async function open(fixture: ReturnType<typeof fixtures>) {
  const ctx = new Context()
  const lifetime = new AbortController()
  const provider = new AppleNewsNativeSavedProvider(fixture.store, lifetime.signal, limits, fixture.system, fixture.fetcher)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend(fixture.media))
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain)
    ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    ctx.provide('appleNewsNativeFeedProvider', provider)
    ctx.effect(() => () => { lifetime.abort() })
    await ctx.plugin(FeedController, FeedController.Config({ ...limits, refreshIntervalMs: 60000 }))
    const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(row => row.name === 'Apple News')
    if (!source) throw new Error('Missing Apple News catalog source')
    return { ctx, feeds, provider, source, close: async () => { await peer.dispose(); await ctx.fiber.dispose() } }
  } catch (error) { lifetime.abort(); await peer.dispose(); await ctx.fiber.dispose(); throw error }
}

it('requires explicit owner consent, collects same-ID metadata manually and on schedule, and restores its grant after restart', async () => {
  const fixture = fixtures()
  const first = await open(fixture)
  let ref: FeedItemRef | undefined
  let key: string | null | undefined
  try {
    expect(first.source).toMatchObject({ nativeAccount: 'apple-news-local' })
    expect(first.source.accountFlows).toContain('F6')
    expect(await first.feeds.appleNewsLocalConnection()).toEqual({ ok: true, value: 'disconnected' })
    expect(await first.feeds.read(first.source.id, 'F6')).toEqual({ status: 'unavailable' })
    expect(fixture.system.scope).not.toHaveBeenCalled()
    expect(fixture.system.read).not.toHaveBeenCalled()
    expect(await first.ctx.feedController.connectAppleNewsLocal()).toEqual({ ok: false, code: 'unavailable' })
    expect(await first.ctx.feedController.read(first.source.id, 'F6')).toEqual({ status: 'unavailable' })
    expect(fixture.system.scope).not.toHaveBeenCalled()
    expect(await first.feeds.connectAppleNewsLocal()).toEqual({ ok: true, value: 'connected' })
    key = await first.provider.accountKey(new AbortController().signal)
    const result = await first.feeds.read(first.source.id, 'F6')
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Saved story was not retained')
    ref = result.items[0].ref
    expect(result.items[0]).toMatchObject({ id: 'AdFMWrpVxQk2Qp0AP_Is3OA', title: 'Saved publisher headline', url: 'https://apple.news/AdFMWrpVxQk2Qp0AP_Is3OA' })
    expect(result.items[0]).not.toHaveProperty('publishedAt')
    expect({ source: first.source.name, flow: 'F6', items: result.items.map(({ ref: _ref, ...item }) => item) })
      .toMatchSnapshot('authorized local saved-story metadata')
    const detail = await first.feeds.readItem(ref)
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: 'AdFMWrpVxQk2Qp0AP_Is3OA' } }, content: { kind: 'summary' } })
    if (detail.status === 'ok' && detail.content.kind !== 'unavailable') expect(detail.content.text).toContain('Available publisher synopsis')
    const found = await first.feeds.search({ source: first.source.id, flow: 'F6', mode: 'collected', query: 'publisher' })
    expect(found.status).toBe('ok')
    if (found.status === 'ok') expect(found.items.some(hit => hit.ref === ref && hit.item.id === result.items[0]?.id)).toBe(true)
    await first.feeds.upsertSubscription({ source: first.source.id, flow: 'F6', enabled: true })
    await expect.poll(async () => (await first.feeds.listSubscriptions()).items[0]?.snapshot?.items.length).toBe(2)
    expect(await first.feeds.connectAppleNewsLocal()).toEqual({ ok: true, value: 'connected' })
    expect(await first.provider.accountKey(new AbortController().signal)).toBe(key)
  } finally { await first.close() }
  const second = await open(fixture)
  try {
    expect(await second.feeds.appleNewsLocalConnection()).toEqual({ ok: true, value: 'connected' })
    expect(await second.provider.accountKey(new AbortController().signal)).toBe(key)
    await expect.poll(async () => (await second.feeds.listSubscriptions()).items[0]?.snapshot?.items.length).toBe(2)
    if (!ref) throw new Error('Missing saved-story reference')
    expect(await second.feeds.readItem(ref)).toMatchObject({ status: 'ok', content: { kind: 'summary' } })
    expect(await second.feeds.disconnectAppleNewsLocal()).toEqual({ ok: true, value: true })
    expect(await second.feeds.readItem(ref)).toEqual({ status: 'unavailable' })
    expect(await second.feeds.search({ source: second.source.id, flow: 'F6', mode: 'collected', query: 'publisher' })).toMatchObject({ status: 'ok', items: [] })
    expect((await second.feeds.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
    expect(await second.feeds.read(second.source.id, 'F6')).toEqual({ status: 'unavailable' })
  } finally { await second.close() }
})

it('returns an explicit permission state and advertises no unsupported-platform saved-story read', async () => {
  const fixture = fixtures()
  vi.mocked(fixture.system.scope).mockRejectedValue(Object.assign(new Error('Fixture permission denied'), { code: 'EPERM' }))
  const denied = await open(fixture)
  try {
    expect(await denied.feeds.connectAppleNewsLocal()).toEqual({ ok: true, value: 'permission-required' })
    expect(await denied.feeds.read(denied.source.id, 'F6')).toEqual({ status: 'unavailable' })
    expect(fixture.fetcher).not.toHaveBeenCalled()
  } finally { await denied.close() }
  vi.mocked(fixture.system.available).mockReturnValue(false)
  const unsupported = await open(fixture)
  try {
    expect(unsupported.source.accountFlows).not.toContain('F6')
    expect(await unsupported.feeds.appleNewsLocalConnection()).toEqual({ ok: true, value: 'unsupported' })
    expect(await unsupported.feeds.connectAppleNewsLocal()).toEqual({ ok: true, value: 'unsupported' })
    expect(await unsupported.feeds.read(unsupported.source.id, 'F6')).toEqual({ status: 'unavailable' })
  } finally { await unsupported.close() }
})
