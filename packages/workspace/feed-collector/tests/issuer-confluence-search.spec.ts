/** Native Confluence search with exact site, owner approval, and issuer account isolation. */
import { Context } from '@moonweaveai/cordis'
import type { SessionRequestId } from '@moonweaveai/cantilune-api-session-controller'
import { brandString } from '@moonweaveai/cantilune-brand'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import { credentialKey } from '@moonweaveai/cantilune-credentials'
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
import FeedController from '../src/index.ts'

it('sends the exact Confluence cloud to the broker and asks model permission for the requested cloud', async () => {
  const ctx = new Context()
  const broker = 'https://broker.example'
  const state = 'confluence.' + 'S'.repeat(43)
  const proof = 'P'.repeat(43)
  const siteA = 'aaaaaaaa-1234-5678-9876-aaaaaaaaaaaa'
  const siteB = 'bbbbbbbb-1234-5678-9876-bbbbbbbbbbbb'
  const term = 'release plan'
  const summary = 'A matching Confluence page.'
  const fetcher = vi.fn<typeof fetch>(async (target, init) => {
    expect(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url).toBe(broker + '/oauth/feeds/search')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${proof}`)
    if (typeof init?.body !== 'string') throw new Error('Expected Confluence JSON request body')
    const body: unknown = JSON.parse(init.body)
    const resource: unknown = expect.stringMatching(/^[ab]{8}-1234-5678-9876-[ab]{12}$/)
    expect(body).toEqual({ state, query: term, source: 'confluence', resource })
    return Response.json({ items: [{ id: '101', title: 'Release plan', summary }] })
  })
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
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
    const reasons: string[] = []
    ctx.on('approval/request', async ({ reason }) => {
      reasons.push(reason ?? '')
      return reasons.length === 1 ? 'rejected' : 'allowed-once'
    })
    vi.stubGlobal('fetch', fetcher)
    try { await ctx.plugin(FeedController, FeedController.Config({ authorizationBroker: broker })) }
    finally { vi.unstubAllGlobals() }
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'search', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = ctx.extend({ invocation }).feedController
    const confluence = feeds.catalog().find(value => value.name === 'Confluence页面动态')
    if (!confluence) throw new Error('Missing Confluence source')
    const source = confluence.id
    expect(confluence).toMatchObject({ nativeSearchFlows: ['F2'], nativeSearchInputByFlow: { F2: 'channel' } })
    const request = { source, mode: 'native', flow: 'F2', query: term } as const
    const installGrant = (value: string) => ctx.credentials.modifyRecord(credentialKey('feed-collector', 'issuer'), async () => ({
      kind: 'grant', payload: { version: 1, grants: { confluence: { state, proof: value, broker, account: 'Workspace owner' } } },
    }))
    await expect(feeds.search({ ...request, resource: siteA })).resolves.toEqual({ status: 'unavailable' })
    await installGrant(proof)
    await expect(feeds.search(request)).resolves.toEqual({ status: 'unavailable' })
    await expect(feeds.search({ ...request, resource: 'wrong-site' })).resolves.toEqual({ status: 'failed' })
    await expect(ctx.feedController.search({ ...request, resource: siteA })).resolves.toEqual({ status: 'unavailable' })
    expect(fetcher).not.toHaveBeenCalled()
    const searchA = await feeds.search({ ...request, resource: siteA })
    const searchB = await feeds.search({ ...request, resource: siteB })
    if (searchA.status !== 'ok' || !searchA.items[0] || searchB.status !== 'ok' || !searchB.items[0]) throw new Error('Missing retained Confluence result')
    const ref = searchA.items[0].ref
    expect(ref).not.toBe(searchB.items[0].ref)
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'summary', text: summary } })

    const harness = await mountAgentLoopTestHarness(ctx)
    const modelRequest = { source, mode: 'native', flow: 'F2', query: term, resource: siteB }
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('denied-search', 'canti_feed_search', modelRequest), textResponse('done'),
      toolCallResponse('allowed-search', 'canti_feed_search', modelRequest), textResponse('done'),
      toolCallResponse('read', 'canti_feed_read', { source, ref }), textResponse('done'),
    ]))
    const agent = await harness.create(SessionId('issuer-confluence-search'), { provider: 'mock', model: 'fixture' })
    const results: string[] = []
    ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'tool/result') results.push(JSON.stringify(event.data.message.content))
    })
    for (const requestId of ['deny', 'search', 'read']) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Find the release plan.' }],
        source: { kind: 'user', rpcId: brandString<SessionRequestId>(requestId) } }))
      await agent.whenIdle()
      if (requestId === 'deny') expect(fetcher).toHaveBeenCalledTimes(2)
    }
    expect(results).toEqual([expect.stringContaining('permission-required'), expect.stringContaining('Release plan'), expect.stringContaining(summary)])
    expect(reasons).toEqual([expect.stringContaining(siteB), expect.stringContaining(siteB), expect.stringContaining(siteA)])
    expect(fetcher).toHaveBeenCalledTimes(3)
    await installGrant('Q'.repeat(43))
    await expect(feeds.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
    expect(fetcher).toHaveBeenCalledTimes(3)
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
