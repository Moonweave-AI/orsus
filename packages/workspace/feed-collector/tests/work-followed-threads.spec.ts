import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { feedCatalog } from '../src/catalog.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'
import FeedController from '../src/index.ts'
import type { FeedSourceId } from '../src/types.ts'

it('uses Desktop account threads for default F2 and the issuer for explicitly selected channels', async () => {
  const ctx = new Context()
  const broker = 'https://broker.example'
  const resources = [
    ['Slack公开工作区公告', 'slack', 'C0123456789'],
    ['Microsoft Teams频道公告', 'teams', '87b89735-937d-477a-9cfb-1bf1a9cce662/19:exampleChannel12345@thread.tacv2'],
  ] as const
  const sources = resources.map(([name]) => brandString<FeedSourceId>(feedCatalog.find(source => source.name === name)!.id))
  let actor: string | null = 'browser-actor-a'
  const desktopRead = vi.fn<DesktopFeedProvider['read']>(async source => ({
    status: 'ok', fetchedAt: '2026-11-06T00:00:00Z', items: [{ id: source, title: 'Followed browser thread' }],
  }))
  const unavailable = async () => ({ status: 'unavailable' as const })
  const desktop: DesktopFeedProvider = {
    catalog: () => sources.map(id => ({ id, flows: ['F2'], loginFlows: ['F2'], autoFlows: ['F2'] })),
    accountKey: async () => actor, read: desktopRead, search: unavailable, readItem: unavailable,
  }
  const issuerFetch = vi.fn<typeof fetch>(async (target, init) => {
    expect(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url).toBe(`${broker}/oauth/feeds/read`)
    if (typeof init?.body !== 'string') throw new Error('Expected a textual issuer request body')
    const body: unknown = JSON.parse(init.body)
    if (!body || typeof body !== 'object' || !('source' in body) || !('resource' in body) || !('flow' in body)) {
      throw new Error('Invalid issuer feed request')
    }
    expect(resources.some(([, source, resource]) => source === body.source && resource === body.resource)).toBe(true)
    expect(body.flow).toBe('F2')
    return Response.json({ items: [{ id: 'selected', title: 'Selected channel announcement' }] })
  })
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain)
    ctx.provide('storageDomain', domain)
    ctx.provide('desktopFeedProvider', desktop)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    const state = 'A'.repeat(43)
    await ctx.credentials.modifyRecord(credentialKey('feed-collector', 'issuer'), async () => ({
      kind: 'grant', payload: { version: 1, grants: Object.fromEntries(['slack', 'microsoft'].map(issuer => [
        issuer, { state: `${issuer}.${state}`, account: issuer, proof: state, broker },
      ])) },
    }))
    vi.stubGlobal('fetch', issuerFetch)
    try { await ctx.plugin(FeedController, FeedController.Config({ authorizationBroker: broker })) }
    finally { vi.unstubAllGlobals() }
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    try {
      const invocation: RemoteInvocation = {
        peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
        signal: new AbortController().signal,
        uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
      }
      const feeds = ctx.extend({ invocation }).feedController
      for (const [index, source] of sources.entries()) {
        const snapshot = await feeds.read(source, 'F2')
        const ref: unknown = expect.any(String)
        expect(snapshot).toMatchObject({ status: 'ok', items: [{ title: 'Followed browser thread', ref }] })
        const resource = resources[index]![2]
        expect(await feeds.readInput(source, 'F2', resource)).toMatchObject({
          status: 'ok', items: [{ title: 'Selected channel announcement' }],
        })
        await feeds.upsertSubscription({ source, flow: 'F2', enabled: true })
      }
      expect(issuerFetch).toHaveBeenCalledTimes(2)
      await vi.waitFor(async () => {
        expect((await feeds.listSubscriptions()).items).toHaveLength(2)
        for (const item of (await feeds.listSubscriptions()).items) {
          expect(item.snapshot).toMatchObject({ items: [{ title: 'Followed browser thread' }] })
        }
      })
      expect(desktopRead).toHaveBeenCalledTimes(4)
      actor = null
      for (const source of sources) expect(await feeds.read(source, 'F2')).toEqual({ status: 'unavailable' })
      expect((await feeds.listSubscriptions()).items.every(item => item.snapshot === undefined)).toBe(true)
    } finally {
      await peer.dispose()
    }
  } finally {
    await ctx.fiber.dispose()
  }
})
