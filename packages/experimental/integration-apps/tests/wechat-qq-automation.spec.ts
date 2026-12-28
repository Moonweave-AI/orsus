/** The WeChat sending limit and the QQ official bot: tokens, gateway, replies, media, recall, and the OneBot probe. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChatApps } from '../src/apps/chat-services.ts'
import {
  probeLocalOneBotUrl, QQ_BOT_INTENT_SETS, QqBotGatewaySupervisor, QqBotTokenCache, type QqGatewaySocket,
} from '../src/apps/qqbot-v2.ts'
import { WECHAT_DAILY_SEND_LIMIT, WechatSendLimit } from '../src/apps/send-limit.ts'
import { appContext, appServer, run } from './support/app-server.ts'

class FakeGatewaySocket implements QqGatewaySocket {
  readyState = 1
  readonly sent: Record<string, unknown>[] = []
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>()

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(code = 1000): void {
    if (this.readyState === 3) return
    this.readyState = 3
    for (const listener of this.listeners.get('close') ?? []) listener({ code })
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener])
  }

  receive(frame: Record<string, unknown>): void {
    for (const listener of this.listeners.get('message') ?? []) listener({ data: JSON.stringify(frame) })
  }
}

const supervisors: QqBotGatewaySupervisor[] = []
afterEach(() => {
  for (const supervisor of supervisors.splice(0)) supervisor.disposeAll()
})

/** A bot connection against a stand-in server, with gateway sockets the test drives. */
async function bot(options: { readonly token?: () => Record<string, unknown>; readonly minIdleStopMs?: number } = {}) {
  const posted: { path: string; body: unknown }[] = []
  let tokens = 0
  const server = await appServer((req) => {
    if (req.path === '/app/getAppAccessToken') {
      tokens += 1
      return { json: options.token?.() ?? { access_token: `tok-${tokens}`, expires_in: '600' } }
    }
    if (req.path === '/gateway') return { json: { url: 'wss://gateway.test/ws' } }
    if (req.method === 'DELETE') return { status: 204, body: '' }
    posted.push({ path: req.path, body: JSON.parse(req.body.toString()) as unknown })
    return { json: req.path.endsWith('/files') ? { file_info: 'file-1' } : { id: `sent-${posted.length}` } }
  })
  const sockets: FakeGatewaySocket[] = []
  const gateway = new QqBotGatewaySupervisor({
    socketFactory: () => {
      const socket = new FakeGatewaySocket()
      sockets.push(socket)
      return socket
    },
    initialBackoffMs: 10,
    maxBackoffMs: 20,
    ...options.minIdleStopMs === undefined ? {} : { minIdleStopMs: options.minIdleStopMs },
  })
  supervisors.push(gateway)
  const tokenCache = new QqBotTokenCache()
  const qq = createChatApps(undefined, { qqTokenCache: tokenCache, qqGateway: gateway }).find(app => app.id === 'qq')!
  const context = appContext(qq, { method: 'bot', baseUrl: server.url, values: { appId: '102001', appSecret: 'secret-value' } })
  const poll = () => qq.events!.poll!(context, undefined)
  return { qq, context, poll, gateway, tokenCache, sockets, posted, tokens: () => tokens }
}

const groupMessage = {
  op: 0,
  s: 2,
  t: 'GROUP_AT_MESSAGE_CREATE',
  d: {
    id: 'm-1', group_openid: 'grp-1', content: '<@!102001> summarize', timestamp: '2026-12-28T06:00:00Z',
    author: { member_openid: 'mem-1' }, message_reference: { message_id: 'prev-42' },
  },
}

describe('QQ official bot', () => {
  it('keeps a token until its last minute and names a refused secret without a parse error', async () => {
    const { tokenCache, context, tokens } = await bot()
    await tokenCache.getHeaders(context, 1_000_000)
    await tokenCache.getHeaders(context, 1_000_000 + 500_000)
    expect(tokens()).toBe(1)
    await tokenCache.getHeaders(context, 1_000_000 + 545_000)
    expect(tokens()).toBe(2)

    // Tencent answers a wrong secret with HTTP 200 and a code.
    const refused = await bot({ token: () => ({ code: 100016, message: 'invalid appid or secret' }) })
    await expect(refused.tokenCache.getHeaders(refused.context)).rejects.toMatchObject({ problem: 'signed-out' })
  })

  it('identifies, delivers each message once, and resumes after a dropped line', async () => {
    const { qq, context, poll, sockets } = await bot()
    await expect(run(qq, 'messages.list', { chat: 'group:grp-1' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED' })
    await poll()
    sockets[0]!.receive({ op: 10, d: { heartbeat_interval: 60_000 } })
    await vi.waitFor(() => { expect(sockets[0]!.sent[0]).toMatchObject({ op: 2, d: { token: 'QQBot tok-1', intents: QQ_BOT_INTENT_SETS[0] } }) })
    sockets[0]!.receive({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess' } })
    sockets[0]!.receive(groupMessage)
    sockets[0]!.receive(groupMessage)
    expect((await poll()).events).toMatchObject([{ subject: 'group:grp-1', data: { text: '[引用消息 #prev-42] summarize' } }])
    expect((await poll()).events).toEqual([])

    sockets[0]!.close(4009)
    await vi.waitFor(() => { expect(sockets).toHaveLength(2) })
    sockets[1]!.receive({ op: 10, d: { heartbeat_interval: 60_000 } })
    await vi.waitFor(() => { expect(sockets[1]!.sent[0]).toMatchObject({ op: 6, d: { session_id: 'sess', seq: 2 } }) })
  })

  it('starts a new session after 4006, narrows the intents after 4014, and gives up when the bot is banned', async () => {
    const { poll, sockets } = await bot()
    await poll()
    sockets[0]!.receive({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess' } })
    sockets[0]!.close(4006)
    await vi.waitFor(() => { expect(sockets).toHaveLength(2) })
    sockets[1]!.close(4014)
    await vi.waitFor(() => { expect(sockets).toHaveLength(3) })
    sockets[2]!.receive({ op: 10, d: { heartbeat_interval: 60_000 } })
    await vi.waitFor(() => { expect(sockets[2]!.sent[0]).toMatchObject({ op: 2, d: { intents: QQ_BOT_INTENT_SETS[1] } }) })
    sockets[2]!.close(4915)
    await expect(poll()).rejects.toMatchObject({ problem: 'rejected' })
    expect(sockets).toHaveLength(3)
  })

  it('reconnects when a heartbeat is not acknowledged', async () => {
    const { poll, sockets } = await bot()
    await poll()
    sockets[0]!.receive({ op: 10, d: { heartbeat_interval: 50 } })
    await vi.waitFor(() => { expect(sockets.length).toBeGreaterThan(1) })
    expect(sockets[0]!.readyState).toBe(3)
  })

  it('closes the gateway of a connection that is no longer polled', async () => {
    const { poll, sockets, gateway, context } = await bot({ minIdleStopMs: 40 })
    await poll()
    await vi.waitFor(() => { expect(gateway.status(context.connection.id)).toBeUndefined() })
    expect(sockets[0]!.readyState).toBe(3)
  })

  it('sends to the path of each chat kind, numbers repeated replies, and recalls', async () => {
    const { qq, context, posted } = await bot()
    await run(qq, 'messages.send', { chat: 'group:g1', text: 'a', messageId: 'm-9' }, context)
    await run(qq, 'messages.group', { chat: 'g1', text: 'b', messageId: 'm-9' }, context)
    await run(qq, 'messages.send', { chat: 'channel:c1', text: 'c' }, context)
    await run(qq, 'messages.send', { chat: 'dm:d1', text: 'd' }, context)
    await run(qq, 'messages.media', { chat: 'private:u1', mediaType: 'image', url: 'https://example.invalid/a.png' }, context)
    await run(qq, 'messages.recall', { chat: 'group:g1', messageId: 'sent-1' }, context)
    expect(posted).toMatchObject([
      { path: '/v2/groups/g1/messages', body: { content: 'a', msg_type: 0, msg_seq: 1 } },
      { path: '/v2/groups/g1/messages', body: { content: 'b', msg_seq: 2 } },
      { path: '/channels/c1/messages', body: { content: 'c' } },
      { path: '/dms/d1/messages', body: { content: 'd' } },
      { path: '/v2/users/u1/files', body: { file_type: 1 } },
      { path: '/v2/users/u1/messages', body: { msg_type: 7, media: { file_info: 'file-1' } } },
    ])
  })

  it('finds a OneBot bridge on another local port', async () => {
    const found = await probeLocalOneBotUrl('http://127.0.0.1:3000', new AbortController().signal,
      async url => url === 'http://127.0.0.1:5700')
    expect(found).toBe('http://127.0.0.1:5700')
  })
})

describe('WeChat sending limit', () => {
  it('pauses a group and stops at the daily number until the next day', () => {
    const limit = new WechatSendLimit()
    limit.take('c', 'room@chatroom', 'text', 1_000)
    expect(() => { limit.take('c', 'room@chatroom', 'text', 2_000) }).toThrow(/pause/u)
    limit.take('c', 'room@chatroom', 'other', 2_000)
    for (let sent = 2; sent < WECHAT_DAILY_SEND_LIMIT; sent += 1) limit.take('c', 'friend', 'text', 2_000)
    expect(() => { limit.take('c', 'friend', 'other', 3_000) }).toThrow(/limit for today/u)
    limit.take('c', 'friend', 'text', 86_400_000 + 1_000)
  })
})
