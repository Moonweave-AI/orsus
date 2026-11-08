import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/dsh-brand'
import { Peer } from '@moonweaveai/dsh-client-connection'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import { SessionId } from '@moonweaveai/dsh-session'
import Storage from '@moonweaveai/dsh-storage'
import { DomainFacility } from '@moonweaveai/dsh-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/dsh-typert-protocol'
import TypertRegistry from '@moonweaveai/dsh-typert-registry'
import ApprovalService from '@moonweaveai/dsh-user-approval'
import type { SessionRequestId } from '@moonweaveai/dsh-api-session-controller'
import { expect, it, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { registerConversationAuthorization } from '../../../api/space-controller/src/conversation-native.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import {
  mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
} from '../../../test-support/agent-loop-testkit/src/index.ts'
import FeedController from '../src/index.ts'
import { installFeedTools } from '../src/model-tools.ts'
import type { FeedSearchResult } from '../src/types.ts'
import type { WechatPublisherId } from '../src/wechat-message-provider.ts'

it('records owner-authorized feed results and withholds them from unattributed prompts', async () => {
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)
    const search = vi.fn(async (): Promise<FeedSearchResult> => ({
      status: 'ok', mode: 'collected', items: [], truncated: false,
    }))
    const approval = vi.fn(async () => 'allowed-once' as const)
    ctx.on('approval/request', approval)
    installFeedTools(ctx, { search, read: async () => ({ status: 'unavailable' }),
      access: async () => ({ protected: true, fence: 'live-connection' }) })
    const harness = await mountAgentLoopTestHarness(ctx)
    const args = { source: 'Hacker News', query: 'news' }
    const adapter = new MockAdapter([
      toolCallResponse('owner-call', 'canti_feed_search', args), textResponse('done'),
      toolCallResponse('unattributed-call', 'canti_feed_search', args), textResponse('done'),
      toolCallResponse('spotify-call', 'canti_feed_search', { source: 'Spotify', query: 'news' }), textResponse('done'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await harness.create(SessionId('feed-model'), { provider: 'mock', model: 'fixture' })
    const results: object[] = []
    ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'tool/result') results.push({
        isError: event.data.message.isError ?? false, content: event.data.message.content,
      })
    })
    const owner = { kind: 'user', rpcId: brandString<SessionRequestId>('owner-request') } as const
    for (const source of [owner, { kind: 'user' } as const, owner]) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Search the feed.' }], source }))
      await agent.whenIdle()
    }
    expect(search).toHaveBeenCalledTimes(1)
    expect(approval).toHaveBeenCalledTimes(1)
    expect(results).toMatchInlineSnapshot(`
      [
        {
          "content": [
            {
              "text": "{\"status\":\"ok\",\"mode\":\"collected\",\"items\":[],\"truncated\":false}",
              "type": "text",
            },
          ],
          "isError": false,
        },
        {
          "content": [
            {
              "text": "{\"status\":\"permission-required\"}",
              "type": "text",
            },
          ],
          "isError": false,
        },
        {
          "content": [
            {
              "text": "{\"status\":\"unavailable\"}",
              "type": "text",
            },
          ],
          "isError": false,
        },
      ]
    `)
  } finally { await ctx.fiber.dispose() }
})

it.each([
  { name: '微信公众号订阅', flow: 'F2' },
  { name: '微信公众号文章', flow: 'F5', publisher: 'gh_fixture' },
] as const)('excludes another account from model access to $name $flow after an account change', async (selection) => {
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
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)
    const approval = vi.fn(async () => 'allowed-once' as const)
    ctx.on('approval/request', approval)
    const accountKey = vi.fn(async () => 'account-b')
    const article = { id: 'article-b', title: 'Account B article' }
    ctx.provide('wechatMessageFeedProvider', {
      available: () => true, accountKey,
      read: async () => [article],
      readPublisher: async (publisher: WechatPublisherId) => publisher === 'gh_fixture' ? [article] : undefined,
    })
    await ctx.plugin(FeedController, FeedController.Config({}))
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal,
      uplink: async function* () {},
    }
    const { feedController } = ctx.extend({ invocation })
    const source = feedController.catalog().find(entry => entry.name === selection.name)!
    const collected = selection.flow === 'F5' ? await feedController.readInput(source.id, selection.flow, selection.publisher)
      : await feedController.read(source.id, selection.flow)
    expect(collected).toMatchObject({ status: 'ok', items: [{ id: 'article-b' }] })
    if (collected.status !== 'ok' || !collected.items[0]?.ref) throw new Error('Expected a retained article')
    const { ref } = collected.items[0]

    const harness = await mountAgentLoopTestHarness(ctx)
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('feed-aba', 'canti_feed_search', { source: source.id, query: '' }), textResponse('done'),
      toolCallResponse('feed-aba-read', 'canti_feed_read', { source: source.id, ref }), textResponse('done'),
      toolCallResponse('feed-b-read', 'canti_feed_read', { source: source.id, ref }), textResponse('done'),
    ]))
    const agent = await harness.create(SessionId('feed-model-account-switch'), { provider: 'mock', model: 'fixture' })
    const results: unknown[] = []
    ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'tool/result') results.push(event.data.message.content)
    })
    const ownerRequest = async (id: string) => {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Check the feed.' }],
        source: { kind: 'user', rpcId: brandString<SessionRequestId>(id) } }))
      await agent.whenIdle()
    }
    for (const id of ['switch-search', 'switch-read']) {
      accountKey.mockClear().mockResolvedValue('account-a')
        .mockResolvedValueOnce('account-a').mockResolvedValueOnce('account-a').mockResolvedValueOnce('account-b')
      await ownerRequest(id)
      expect(await Promise.all(accountKey.mock.results.map((call) => {
        if (call.type !== 'return') throw new Error('Expected a completed account probe')
        return call.value
      }))).toEqual([
        'account-a', 'account-a', 'account-b', 'account-a',
      ])
    }
    accountKey.mockResolvedValue('account-b')
    await ownerRequest('same-account-read')
    expect(approval).toHaveBeenCalledTimes(3)
    const accountArticle: unknown = expect.stringContaining('Account B article')
    expect(results).toEqual([
      [{ type: 'text', text: JSON.stringify({ status: 'ok', mode: 'collected', items: [], truncated: false }) }],
      [{ type: 'text', text: JSON.stringify({ status: 'unavailable' }) }],
      [{ type: 'text', text: accountArticle }],
    ])
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
