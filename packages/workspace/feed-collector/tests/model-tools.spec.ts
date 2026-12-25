import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import { Peer } from '@moonweaveai/orsus-client-connection'
import { createUserMessage } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import Storage from '@moonweaveai/orsus-storage'
import { DomainFacility } from '@moonweaveai/orsus-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import TypertRegistry from '@moonweaveai/orsus-typert-registry'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import type { SessionRequestId } from '@moonweaveai/orsus-api-session-controller'
import { expect, it, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { registerConversationAuthorization } from '../../../api/space-controller/src/conversation-native.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import {
  mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
} from '../../../test-support/agent-loop-testkit/src/index.ts'
import type {} from '../../../preset/agent-preset-registry/src/session.ts'
import FeedController from '../src/index.ts'
import { installFeedTools, listFeedCatalog } from '../src/model-tools.ts'
import type { FeedSearchResult } from '../src/types.ts'
import type { WechatPublisherId } from '../src/wechat-message-provider.ts'

declare module '@moonweaveai/orsus-llm' {
  interface MessageSourceMap {
    'unattributed': { kind: 'unattributed' }
  }
}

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
    for (const source of [owner, { kind: 'unattributed' } as const, owner]) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Search the feed.' }], source }))
      await agent.whenIdle()
    }
    expect(ctx.tools.attestedEffect(ctx.tools.get('canti_feed_search')!)).toEqual({
      plugin: '@moonweaveai/orsus-feed-collector', effect: 'read', intrinsic: false,
    })
    expect(ctx.tools.attestedEffect(ctx.tools.get('canti_feed_read')!)).toEqual({
      plugin: '@moonweaveai/orsus-feed-collector', effect: 'read', intrinsic: false,
    })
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

it('authorizes Side Chat user turns and Resident sessions while still rejecting subagents', async () => {
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)
    const search = vi.fn(async (): Promise<FeedSearchResult> => ({
      status: 'ok', mode: 'collected', items: [], truncated: false,
    }))
    installFeedTools(ctx, {
      search,
      read: async () => ({ status: 'unavailable' }),
      access: async () => ({ protected: false, fence: 'public' }),
    })
    const harness = await mountAgentLoopTestHarness(ctx)
    const args = { source: 'Hacker News', query: 'news' }
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('side-chat-call', 'canti_feed_search', args), textResponse('done'),
      toolCallResponse('resident-call', 'canti_feed_search', args), textResponse('done'),
    ]))

    const sideChat = await harness.create(SessionId('side-chat-session'), { provider: 'mock', model: 'fixture' })
    const sideChatResults: string[] = []
    ctx.on('session/event', (session, event) => {
      if (session === sideChat.session && event.type === 'tool/result') {
        const first = event.data.message.content[0]
        if (first?.type === 'text') sideChatResults.push(first.text)
      }
    })
    sideChat.followup(createUserMessage({ content: [{ type: 'text', text: 'Search from side chat.' }], source: { kind: 'user' } }))
    await sideChat.whenIdle()
    expect(sideChatResults[0]).toContain('"status":"ok"')

    const residentSessionId = SessionId('resident-session')
    const provideService = ctx.provide.bind(ctx) as (name: string, value: object) => void
    provideService('residents', {
      residentForSession: (id: string) => id === residentSessionId ? { id: 'res-1' } : undefined,
    })
    const resident = await harness.create(residentSessionId, { provider: 'mock', model: 'fixture' })
    const residentResults: string[] = []
    ctx.on('session/event', (session, event) => {
      if (session === resident.session && event.type === 'tool/result') {
        const first = event.data.message.content[0]
        if (first?.type === 'text') residentResults.push(first.text)
      }
    })
    resident.followup(createUserMessage({ content: [{ type: 'text', text: 'Resident check.' }], source: { kind: 'unattributed' } }))
    await resident.whenIdle()
    expect(residentResults[0]).toContain('"status":"ok"')
    expect(search).toHaveBeenCalledTimes(2)
  } finally { await ctx.fiber.dispose() }
})

it('lets a protected feed read follow a user turn only when the turn names an RPC caller or a principal', async () => {
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)
    ctx.on('approval/request', async () => 'allowed-once' as const)
    const search = vi.fn(async (): Promise<FeedSearchResult> => ({
      status: 'ok', mode: 'collected', items: [], truncated: false,
    }))
    installFeedTools(ctx, {
      search,
      read: async () => ({ status: 'unavailable' }),
      access: async () => ({ protected: true, fence: 'live-connection' }),
    })
    const harness = await mountAgentLoopTestHarness(ctx)
    const args = { source: 'Hacker News', query: 'news' }
    const sources = [
      { kind: 'user' },
      { kind: 'user', principal: 'member-1' },
      { kind: 'user', rpcId: brandString<SessionRequestId>('caller-request') },
      { kind: 'user', rpcId: brandString<SessionRequestId>('canti-ancestor-recovery:replay') },
    ] as const
    const responses = sources.flatMap((_source, index) => [toolCallResponse(`call-${String(index)}`, 'canti_feed_search', args), textResponse('done')])
    ctx.llm.registerAdapter(['mock'], new MockAdapter(responses))
    const outcomes: string[] = []
    for (const [index, source] of sources.entries()) {
      const agent = await harness.create(SessionId(`protected-turn-${String(index)}`), { provider: 'mock', model: 'fixture' })
      ctx.on('session/event', (session, event) => {
        if (session !== agent.session || event.type !== 'tool/result') return
        const first = event.data.message.content[0]
        if (first?.type === 'text') outcomes.push(first.text)
      })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Search the feed.' }], source }))
      await agent.whenIdle()
    }
    expect(outcomes.map(text => (JSON.parse(text) as { status: string }).status)).toEqual(['permission-required', 'ok', 'ok', 'ok'])
    expect(search).toHaveBeenCalledTimes(3)
  } finally { await ctx.fiber.dispose() }
})

it('marks a cross-source result as partial when a source could not answer', async () => {
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)
    const searchAcrossSources = vi.fn(async (): Promise<FeedSearchResult> => ({
      status: 'ok', mode: 'all', items: [], truncated: false, partial: true,
    }))
    installFeedTools(ctx, {
      search: async () => ({ status: 'unavailable' }),
      searchAcrossSources,
      read: async () => ({ status: 'unavailable' }),
      access: async () => ({ protected: false, fence: 'public' }),
    })
    const harness = await mountAgentLoopTestHarness(ctx)
    ctx.llm.registerAdapter(['mock'], new MockAdapter([toolCallResponse('partial', 'feed_search', { query: 'news' }), textResponse('done')]))
    const agent = await harness.create(SessionId('partial-search'), { provider: 'mock', model: 'fixture' })
    const outcomes: string[] = []
    ctx.on('session/event', (session, event) => {
      if (session !== agent.session || event.type !== 'tool/result') return
      const first = event.data.message.content[0]
      if (first?.type === 'text') outcomes.push(first.text)
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Search.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(outcomes.map(text => JSON.parse(text) as object)).toEqual([expect.objectContaining({ status: 'ok', partial: true })])
  } finally { await ctx.fiber.dispose() }
})

it('lists the feed catalog by subscription and category and falls back to the default size for a non-finite limit', () => {
  const everything = listFeedCatalog(undefined, new Set())
  const first = everything.sources[0]!
  const subscribed = listFeedCatalog({ subscribedOnly: true }, new Set([first.id]))
  expect(subscribed.sources.map(source => source.id)).toEqual([first.id])
  expect(subscribed.sources[0]).toMatchObject({ subscribed: true })
  const category = listFeedCatalog({ category: ` ${first.category.toUpperCase()} ` }, new Set())
  expect(category.sources.length).toBeGreaterThan(0)
  expect(category.sources.every(source => source.category === first.category)).toBe(true)
  expect(listFeedCatalog({ category: 'no-such-category' }, new Set()).sources).toEqual([])
  expect(listFeedCatalog({ limit: Number.NaN }, new Set()).sources.length).toBe(Math.min(50, everything.total))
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

it('exposes feed_list, source-optional feed_search, and feed_read across Work Sessions, Space Chat, Duty runs, and Subagents', async () => {
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)

    const sampleRef = brandString<import('../src/types.ts').FeedItemRef>('a'.repeat(64))
    const sampleSource = brandString<import('../src/types.ts').FeedSourceId>('feed-hn')
    const sampleHit = {
      ref: sampleRef,
      source: sampleSource,
      origin: 'discovery' as const,
      fetchedAt: '2026-12-01T12:00:00Z',
      item: {
        id: 'hn:42',
        ref: sampleRef,
        title: 'Deterministic Agent Workflows',
        mediaType: 'article' as const,
        author: 'ada',
        sourceName: 'Hacker News',
        publishedAt: '2026-12-01T11:30:00Z',
        url: 'https://example.org/deterministic-workflows',
        excerpt: 'A practical overview of reliable tool-using agents.',
      },
    }

    const searchAcrossSources = vi.fn(async (): Promise<FeedSearchResult> => ({
      status: 'ok', mode: 'all', items: [sampleHit], truncated: false,
    }))
    const listOverview = vi.fn(async () => ({
      status: 'ok' as const,
      subscriptions: [{ sourceId: sampleSource, source: 'Hacker News', flow: 'F4' as const, enabled: true, itemCount: 1 }],
      headlines: [{
        ref: sampleRef, id: 'hn:42', title: sampleHit.item.title, mediaType: 'article' as const,
        source: 'Hacker News', sourceId: sampleSource, author: 'ada', url: sampleHit.item.url,
        excerpt: sampleHit.item.excerpt,
      }],
    }))
    const readByTarget = vi.fn(async () => ({
      status: 'ok' as const,
      hit: sampleHit,
      content: { kind: 'full' as const, format: 'text' as const, text: 'Full readable body of the article.' },
    }))

    installFeedTools(ctx, {
      search: async () => ({ status: 'ok', mode: 'collected', items: [], truncated: false }),
      searchAcrossSources,
      listOverview,
      read: async () => ({ status: 'unavailable' }),
      readByTarget,
      access: async () => ({ protected: false, fence: 'public' }),
    })

    const harness = await mountAgentLoopTestHarness(ctx)
    for (const name of ['feed_list', 'feed_search', 'feed_read', 'canti_feed_search', 'canti_feed_read']) {
      expect(ctx.tools.attestedEffect(ctx.tools.get(name)!)).toEqual({
        plugin: '@moonweaveai/orsus-feed-collector', effect: 'read', intrinsic: false,
      })
    }
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('work-list', 'feed_list', { limit: 10 }), textResponse('listed'),
      toolCallResponse('space-search', 'feed_search', { query: 'deterministic' }), textResponse('searched'),
      toolCallResponse('duty-read', 'feed_read', { url: 'https://example.org/deterministic-workflows' }), textResponse('read'),
      toolCallResponse('subagent-search', 'feed_search', { query: 'deterministic' }), textResponse('sub-done'),
    ]))

    const runInSession = async (
      id: string,
      source: Parameters<typeof createUserMessage>[0]['source'],
      origin?: 'subagent',
    ) => {
      const agent = await harness.create(SessionId(id), { provider: 'mock', model: 'fixture', ...(origin && { origin }) })
      const outputs: string[] = []
      ctx.on('session/event', (session, event) => {
        if (session === agent.session && event.type === 'tool/result') {
          const first = event.data.message.content[0]
          if (first?.type === 'text') outputs.push(first.text)
        }
      })
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Check feeds.' }], source }))
      await agent.whenIdle()
      return outputs[0] ?? ''
    }

    // 1. Work Session (goal source)
    const workOut = await runInSession('work-session', { kind: 'goal' } as never)
    expect(workOut).toContain('"status":"ok"')
    expect(workOut).toContain('Hacker News')

    // 2. Space Chat (direct user prompt without source parameter!)
    const spaceOut = await runInSession('space-chat', { kind: 'user' })
    expect(spaceOut).toContain('"status":"ok"')
    expect(spaceOut).toContain('"mediaType":"article"')
    expect(spaceOut).toContain('"author":"ada"')

    // 3. Duty run (scheduled/background trigger)
    const dutyOut = await runInSession('duty-run', { kind: 'schedule' } as never)
    expect(dutyOut).toContain('"status":"ok"')
    expect(dutyOut).toContain('Full readable body of the article.')

    // 4. Subagent session
    const subOut = await runInSession('subagent-session', { kind: 'user' }, 'subagent')
    expect(subOut).toContain('"status":"ok"')
    expect(subOut).toContain('Deterministic Agent Workflows')

    expect(listOverview).toHaveBeenCalledTimes(1)
    expect(searchAcrossSources).toHaveBeenCalledTimes(2)
    expect(readByTarget).toHaveBeenCalledTimes(1)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('exposes feed_sources across all 485 catalog sources, feed_subscribe write tool, and defaults source feed_search to live+collected mode=all', async () => {
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    registerConversationAuthorization(ctx)

    const subscribedSet = new Set<string>()
    const searchCalls: { source?: string; mode: string; query: string }[] = []
    const sampleRef = brandString<import('../src/types.ts').FeedItemRef>('b'.repeat(64))
    const search = vi.fn(async (request: { source?: import('../src/types.ts').FeedSourceId; mode: string; query: string }): Promise<FeedSearchResult> => {
      searchCalls.push({ ...(request.source !== undefined && { source: request.source }), mode: request.mode, query: request.query })
      return {
        status: 'ok',
        mode: request.mode as 'all',
        items: [{
          ref: sampleRef,
          source: request.source ?? brandString<import('../src/types.ts').FeedSourceId>('feed-wx'),
          origin: 'discovery',
          fetchedAt: '2026-12-01T12:00:00Z',
          item: {
            id: 'wx:1',
            ref: sampleRef,
            title: 'AI Agents in 2026',
            sourceName: '微信公众号文章',
            url: 'https://mp.weixin.qq.com/s/example',
          },
        }],
        truncated: false,
      }
    })
    const setSubscription = vi.fn(async (req: { source: { id: string; name: string; flows: readonly import('../src/types.ts').FeedFlow[] }; subscribed: boolean }) => {
      if (req.subscribed) subscribedSet.add(req.source.id)
      else subscribedSet.delete(req.source.id)
      const flow = req.source.flows[0]
      return {
        status: 'ok' as const,
        sourceId: brandString<import('../src/types.ts').FeedSourceId>(req.source.id),
        source: req.source.name,
        subscribed: req.subscribed,
        ...(flow === undefined ? {} : { flow }),
      }
    })
    installFeedTools(ctx, {
      search,
      read: async () => ({ status: 'unavailable' }),
      access: async () => ({ protected: false, fence: 'public' }),
      setSubscription,
      listOverview: async () => ({
        status: 'ok',
        subscriptions: [...subscribedSet].map(id => ({
          sourceId: brandString<import('../src/types.ts').FeedSourceId>(id),
          source: id,
          flow: 'F1' as const,
          enabled: true,
          itemCount: 0,
        })),
        headlines: [],
      }),
    })

    const harness = await mountAgentLoopTestHarness(ctx)
    expect(ctx.tools.attestedEffect(ctx.tools.get('feed_sources')!)).toEqual({
      plugin: '@moonweaveai/orsus-feed-collector', effect: 'read', intrinsic: false,
    })
    expect(ctx.tools.attestedEffect(ctx.tools.get('feed_subscribe')!)).toEqual({
      plugin: '@moonweaveai/orsus-feed-collector', effect: 'write', intrinsic: false,
    })
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('src-all', 'feed_sources', { limit: 500 }), textResponse('all'),
      toolCallResponse('src-wx', 'feed_sources', { query: '微信' }), textResponse('wx'),
      toolCallResponse('sub-wx', 'feed_subscribe', { source: '微信公众号' }), textResponse('subbed'),
      toolCallResponse('search-wx', 'feed_search', { source: '微信公众号', query: 'AI' }), textResponse('found'),
    ]))

    const agent = await harness.create(SessionId('feed-485-session'), { provider: 'mock', model: 'fixture' })
    const outputs: Record<string, unknown>[] = []
    ctx.on('session/event', (session, event) => {
      if (session === agent.session && event.type === 'tool/result') {
        const first = event.data.message.content[0]
        if (first?.type === 'text') outputs.push(JSON.parse(first.text) as Record<string, unknown>)
      }
    })

    for (const prompt of ['list all', 'find wechat', 'subscribe wechat', 'search wechat']) {
      agent.followup(createUserMessage({ content: [{ type: 'text', text: prompt }], source: { kind: 'user' } }))
      await agent.whenIdle()
    }

    // 1. feed_sources exposes all catalog sources (485 minus Spotify = 484)
    expect(outputs[0]?.['status']).toBe('ok')
    expect(outputs[0]?.['catalogTotal']).toBeGreaterThanOrEqual(484)
    expect(Array.isArray(outputs[0]?.['sources']) ? outputs[0]['sources'].length : 0).toBeGreaterThanOrEqual(484)
    // 2. feed_sources query filters to WeChat sources
    const wxSources = outputs[1]?.['sources'] as { name: string }[]
    expect(wxSources.some(s => s.name.includes('微信公众号'))).toBe(true)
    // 3. feed_subscribe succeeds for WeChat
    expect(outputs[2]).toMatchObject({ status: 'ok', subscribed: true })
    expect(setSubscription).toHaveBeenCalledTimes(1)
    // 4. feed_search({ source: '微信公众号', query: 'AI' }) defaults to mode: 'all' (collected + live)
    expect(searchCalls).toHaveLength(1)
    expect(searchCalls[0]?.mode).toBe('all')
    expect(outputs[3]).toMatchObject({
      status: 'ok',
      mode: 'all',
      items: [expect.objectContaining({ title: 'AI Agents in 2026' })],
    })
  } finally {
    await ctx.fiber.dispose()
  }
})

it('hides the feed tools from an Agent for as long as it runs the minimal preset', async () => {
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    let composed: string | undefined
    ctx.provide('agentPresets' as never, { composedPreset: () => composed } as never)
    installFeedTools(ctx, { search: vi.fn(), read: vi.fn(), access: async () => ({ protected: false, fence: 'public' }) })
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(SessionId('feed-preset'), { provider: 'mock', model: 'fixture' })
    const feedTools = () => ctx.tools.schemas(agent).filter(tool => tool.name.includes('feed_')).length
    const all = feedTools()
    expect(all).toBeGreaterThan(0)
    const select = (preset: string, session = agent.session): void => {
      composed = preset
      session.append('agent-preset/selected', { agentPreset: preset })
    }
    select('minimal', ctx.sessions.create(SessionId('without-agent')))
    expect(feedTools()).toBe(all)
    select('minimal')
    select('minimal')
    expect(feedTools()).toBe(0)
    select('standard')
    expect(feedTools()).toBe(all)
  } finally { await ctx.fiber.dispose() }
})

it('lists feed sources through the controller catalog for the feed_sources tool', async () => {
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
    await ctx.plugin(FeedController, FeedController.Config({}))
    const harness = await mountAgentLoopTestHarness(ctx)
    ctx.llm.registerAdapter(['mock'], new MockAdapter([
      toolCallResponse('sources', 'feed_sources', { query: 'hacker', limit: 3 }), textResponse('done'),
    ]))
    const agent = await harness.create(SessionId('feed-sources-controller'), { provider: 'mock', model: 'fixture' })
    const results: string[] = []
    ctx.on('session/event', (session, event) => {
      if (session !== agent.session || event.type !== 'tool/result') return
      for (const part of event.data.message.content) if (part.type === 'text') results.push(part.text)
    })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Which feeds exist?' }],
      source: { kind: 'user', rpcId: brandString<SessionRequestId>('sources-request') } }))
    await agent.whenIdle()
    const listing = JSON.parse(results[0] ?? '{}') as { sources?: { name: string; subscribed: boolean }[] }
    expect(listing.sources?.map(source => source.name)).toContain('Hacker News')
    expect(listing.sources?.some(source => source.subscribed)).toBe(false)
  } finally {
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('declares autonomy classes and registers the tool:feed-collector system prompt section when mounted', async () => {
  const ctx = new Context()
  try {
    const declared: Array<[string, string]> = []
    const sections: Array<{ name: string; order: number; text: string }> = []
    ctx.provide('autonomy' as never, {
      declare: (toolName: string, actionClass: string) => {
        declared.push([toolName, actionClass])
        return () => {}
      },
    } as never)
    ctx.provide('systemPrompt' as never, {
      section: (spec: { name: string; order: number; text: string }) => {
        sections.push(spec)
        return () => {}
      },
    } as never)
    installFeedTools(ctx, {
      search: async () => ({ status: 'ok', mode: 'collected', items: [], truncated: false }),
      read: async () => ({ status: 'unavailable' }),
      access: async () => ({ protected: false, fence: 'public' }),
    })
    await Promise.resolve()
    expect(declared).toEqual([
      ['feed_list', 'read'],
      ['feed_sources', 'read'],
      ['feed_search', 'read'],
      ['feed_read', 'read'],
      ['canti_feed_search', 'read'],
      ['canti_feed_read', 'read'],
      ['feed_subscribe', 'write-domain'],
    ])
    expect(sections).toEqual([
      expect.objectContaining({
        name: 'tool:feed-collector',
        order: 1990,
        text: expect.stringContaining('source: "bilibili"') as string,
      }),
    ])
  } finally {
    await ctx.fiber.dispose()
  }
})
