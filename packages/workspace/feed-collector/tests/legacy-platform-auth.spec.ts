/** Legacy passwords cannot substitute for browser authentication or account permission. */
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import { createUserMessage } from '@moonweaveai/cantilune-llm'
import { SessionId } from '@moonweaveai/cantilune-session'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import ApprovalService from '@moonweaveai/cantilune-user-approval'
import { expect, it, vi } from 'vitest'
import { registerConversationAuthorization } from '../../../api/space-controller/src/conversation-native.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '../../../test-support/agent-loop-testkit/src/index.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'
import type { DesktopFeedSource } from '../src/desktop-types.ts'
import FeedController from '../src/index.ts'

it('requires verified browser keys for private collection, search and retained detail despite saved passwords', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const revision = 'a'.repeat(64)
  let verifiedKey: string | null = null
  const catalog: DesktopFeedSource[] = []
  const snapshot = { status: 'ok' as const, fetchedAt: '2026-11-07',
    items: [{ id: 'private-item', title: 'Private browser item', summary: 'Private summary' }] }
  const read = vi.fn<DesktopFeedProvider['read']>().mockResolvedValue(snapshot)
  const search = vi.fn<DesktopFeedProvider['search']>().mockResolvedValue(snapshot)
  const readItem = vi.fn<DesktopFeedProvider['readItem']>().mockResolvedValue(snapshot)
  try {
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
    const domain = new DomainFacility(ctx, { backend: 'memory' })
    ctx.storage.mount('domain', domain)
    ctx.provide('storageDomain', domain)
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(MemoryCredentials)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)
    const approval = vi.fn(async () => 'rejected' as const)
    ctx.on('approval/request', approval)
    ctx.provide('desktopFeedProvider', { catalog: () => catalog, accountKey: async () => verifiedKey,
      read, search, readItem })
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
      service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
    const feeds = ctx.extend({ invocation }).feedController
    const source = feeds.catalog().find(value => value.name === 'Pixiv')!.id
    const flow = 'F2' as const
    catalog.push({ id: source, flows: [flow], loginFlows: [flow], autoFlows: [flow],
      nativeSearch: true, nativeSearchFlow: flow, nativeDetail: true })
    const legacyKey = credentialKey('feed-collector', 'platform-account')
    await ctx.credentials.modifyRecord(legacyKey, async () => ({ kind: 'grant', payload: { version: 1, grants: {
      [source]: { account: 'unverified-owner', password: 'arbitrary-password', revision },
    } } }))
    const query = { source, flow, mode: 'native' as const, query: 'private' }
    expect(await feeds.platformConnections()).toEqual([{ source, account: 'unverified-owner' }])
    expect(await feeds.connectPlatformAccount(source, 'other-owner', 'another-password')).toEqual({ ok: false, code: 'unavailable' })
    expect(await feeds.read(source, flow)).toEqual({ status: 'unavailable' })
    expect(await feeds.search(query)).toEqual({ status: 'unavailable' })
    await feeds.upsertSubscription({ source, flow, enabled: true })
    await expect.poll(async () => (await feeds.listSubscriptions()).items[0]?.lastStatus).toBe('unavailable')
    expect((await feeds.listSubscriptions()).items[0]?.snapshot).toBeUndefined()
    await feeds.removeSubscription({ source, flow, enabled: true })
    expect(read).not.toHaveBeenCalled()
    expect(search).not.toHaveBeenCalled()

    // Matching the legacy revision to a once-verified key detects accidental authentication fallbacks after logout.
    verifiedKey = revision
    const collected = await feeds.read(source, flow)
    const found = await feeds.search(query)
    if (collected.status !== 'ok' || !collected.items[0]?.ref || found.status !== 'ok' || !found.items[0]) {
      throw new Error('Expected retained private items from the verified provider')
    }
    expect(await feeds.readItem(found.items[0].ref)).toMatchObject({ status: 'ok' })
    read.mockClear()
    search.mockClear()
    readItem.mockClear()
    verifiedKey = null
    expect(await feeds.read(source, flow)).toEqual({ status: 'unavailable' })
    expect(await feeds.search(query)).toEqual({ status: 'unavailable' })
    expect(await feeds.readItem(found.items[0].ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.readItem(collected.items[0].ref)).toEqual({ status: 'unavailable' })
    expect(await feeds.search({ ...query, mode: 'collected' })).toMatchObject({ status: 'ok', items: [] })
    expect(read).not.toHaveBeenCalled()
    expect(search).not.toHaveBeenCalled()
    expect(readItem).not.toHaveBeenCalled()

    verifiedKey = revision
    const harness = await mountAgentLoopTestHarness(ctx)
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('search', 'canti_feed_search', query), textResponse('done'),
      toolCallResponse('read', 'canti_feed_read', { source, ref: found.items[0].ref }), textResponse('done'),
    ]))
    const agent = await harness.create(SessionId('legacy-platform-denied'), { provider: 'mock', model: 'fixture' })
    const results: string[] = []
    ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'tool/result') results.push(JSON.stringify(event.data.message.content))
    })
    for (const requestId of ['denied-search', 'denied-read']) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Find the private item.' }],
        source: { kind: 'user', rpcId: brandString<SessionRequestId>(requestId) } }))
      await agent.whenIdle()
    }
    expect(approval).toHaveBeenCalledTimes(2)
    expect(results).toEqual([expect.stringContaining('permission-required'), expect.stringContaining('permission-required')])
    expect(search).not.toHaveBeenCalled()
    expect(readItem).not.toHaveBeenCalled()
    expect(await feeds.platformConnections()).toEqual([{ source, account: 'unverified-owner' }])
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
