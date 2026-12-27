/** Proxy-aware integration HTTP policy and bidirectional chat messages bridge tests. */
import { describe, expect, it, vi } from 'vitest'
import { isUrlProxied } from '../src/http.ts'
import { mountChatMessagesBridge } from '../src/messages-bridge.ts'
import { defineApp, noAuth, operation } from '../src/define.ts'
import { z } from 'zod'

describe('isUrlProxied', () => {
  it('respects HTTPS_PROXY / HTTP_PROXY, bypasses loopback, and honors NO_PROXY wildcards', () => {
    const env = {
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: '.internal.lan,example.org',
    }
    expect(isUrlProxied(new URL('https://api.github.com/user'), env)).toBe(true)
    expect(isUrlProxied(new URL('http://api.bot.qq.com/v2'), env)).toBe(true)
    expect(isUrlProxied(new URL('http://127.0.0.1:18761/api'), env)).toBe(false)
    expect(isUrlProxied(new URL('http://localhost:27125/api'), env)).toBe(false)
    expect(isUrlProxied(new URL('https://git.internal.lan/api'), env)).toBe(false)
    expect(isUrlProxied(new URL('https://sub.example.org/v1'), env)).toBe(false)
  })
})

describe('mountChatMessagesBridge', () => {
  it('bridges inbound message.received events into spaceChat and forwards outbound human replies without echo loops', async () => {
    const chatApp = defineApp({
      id: 'qq',
      name: 'QQ',
      family: 'messages',
      cost: 'own-account',
      summary: { en: 'QQ bot', zh: 'QQ 机器人' },
      server: { kind: 'fixed', url: 'http://127.0.0.1:19999', editable: true },
      auth: [noAuth()],
      operations: [
        operation({
          id: 'messages.reply',
          title: { en: 'Reply', zh: '回复' },
          description: 'Reply to an inbound QQ message.',
          effect: 'send',
          input: z.strictObject({ chat: z.string(), messageId: z.string(), text: z.string() }),
          preview: input => `${input.chat}: ${input.text}`,
          async run() { return { data: { ok: true } } },
        }),
      ],
      examples: [{ en: 'a', zh: '甲' }, { en: 'b', zh: '乙' }],
      tested: 'fixture',
      async check() { return { account: 'qq-bot' } },
    })

    const channels: { id: string; scope: { kind: string; ref: string }; topic?: string; members: readonly unknown[] }[] = []
    const domainListeners = new Set<(change: unknown) => void>()
    const eventListeners = new Set<(event: unknown) => Promise<void>>()
    const postMessage = vi.fn(async (author: unknown, req: { channelId: string; content: string; route?: readonly string[] }) => {
      const msg = { id: `m-${postMessage.mock.calls.length}`, channelId: req.channelId, author, content: req.content }
      for (const fn of domainListeners) {
        fn({ domain: 'chat_message', table: 'message', operation: 'put', value: msg })
      }
      return { message: msg }
    })

    const spaceChat = {
      channels: () => channels,
      channel: (id: string) => channels.find(c => c.id === id),
      createChannel: vi.fn(async (req: { scope: { kind: 'group'; ref: string }; topic?: string; members: readonly unknown[] }) => {
        const ch = { id: 'ch-1', ...req }
        channels.push(ch)
        return ch
      }),
      postMessage,
    }
    const residents = { list: () => [{ id: 'res-lead', name: 'Atlas', state: 'active' }] }
    const ctx = {
      get: (key: string) => key === 'spaceChat' ? spaceChat : key === 'residents' ? residents : undefined,
      on: (_name: string, fn: (change: unknown) => void) => { domainListeners.add(fn); return () => { domainListeners.delete(fn) } },
      logger: { warn: vi.fn() },
    }
    const callSpy = vi.fn(async () => ({ status: 'done' }))
    const service = {
      onEvent: (fn: (event: unknown) => Promise<void>) => { eventListeners.add(fn); return () => { eventListeners.delete(fn) } },
      connectionRow: () => ({ id: 'conn-qq', app: 'qq', spaceId: 'sp-1', ownerId: 'owner-1', access: 'space', status: 'ready' }),
      app: () => chatApp,
      selection: () => undefined,
      prepare: () => ({ rule: 'ask', digest: 'dig-1', preview: 'preview' }),
      call: callSpy,
    }
    const directory = {
      residentSpace: () => 'sp-1',
      residentOwner: () => 'owner-1',
      memberRole: () => 'owner',
      starter: () => 'owner-1',
      sessionSpace: () => 'sp-1',
      parentSession: () => undefined,
    }

    const stop = mountChatMessagesBridge(ctx as never, directory as never, service as never)

    // 1. Inbound QQ message opens bridged channel, posts message routed to lead agent, and does NOT echo back to service.call!
    for (const fn of eventListeners) {
      await fn({
        id: 'ev-1',
        connection: 'conn-qq',
        app: 'qq',
        trigger: 'message.received',
        title: 'Hello from QQ',
        subject: 'openid-alice',
        at: Date.now(),
        actor: 'openid-alice',
        data: { chat: 'openid-alice', author: 'openid-alice', text: 'Hello from QQ', messageId: 'qq-msg-42' },
      })
    }
    expect(channels).toHaveLength(1)
    expect(channels[0]?.topic).toBe('QQ · openid-alice')
    expect(postMessage).toHaveBeenCalledWith(
      { kind: 'human', principal: 'owner-1' },
      expect.objectContaining({ channelId: 'ch-1', content: '[QQ · openid-alice] Hello from QQ', route: ['res-lead'] }),
    )
    expect(callSpy).not.toHaveBeenCalled()

    // 2. Outbound reply posted in that Messages channel by owner-1 forwards to QQ `messages.reply` with the tracked messageId!
    for (const fn of domainListeners) {
      fn({
        domain: 'chat_message',
        table: 'message',
        operation: 'put',
        value: {
          id: 'm-outbound-1',
          channelId: 'ch-1',
          author: { kind: 'human', principal: 'owner-1' },
          content: 'Reply from Orsus Messages!',
        },
      })
    }
    await vi.waitFor(() => {
      expect(callSpy).toHaveBeenCalledWith(expect.objectContaining({
        connection: 'conn-qq',
        operation: 'messages.reply',
        input: { chat: 'openid-alice', messageId: 'qq-msg-42', text: 'Reply from Orsus Messages!' },
      }))
    })
    stop()
  })
})
