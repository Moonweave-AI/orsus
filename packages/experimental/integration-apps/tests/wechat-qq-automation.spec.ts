/**
 * Verification of WeChat desktop automation (`wechatauto-replica`, `wxauto-ocr-xiaoli`, `wechat-ai-companion`)
 * and QQ Official Bot v2 + OneBot auto-probe (`openclaw-qqbot`, `qqbot-nodejs`, `nanobot`).
 */

import { describe, expect, it, vi } from 'vitest'
import { createChatApps } from '../src/apps/chat-services.ts'
import {
  probeLocalOneBotUrl, QqBotGatewaySupervisor, QqBotTokenCache, signQqBotWebhookChallenge,
  verifyQqBotEd25519Webhook, type QqGatewaySocket,
} from '../src/apps/qqbot-v2.ts'
import {
  inspectDesktopWechat, resolveWechatTargetDisplayName, shouldReplyWechatMessage, splitWechatBubbles,
  WechatSendPolicyGuard,
} from '../src/apps/wechat-automation.ts'
import { appContext, appServer, run } from './support/app-server.ts'

class FakeGatewaySocket implements QqGatewaySocket {
  readyState = 1
  readonly sent: Record<string, unknown>[] = []
  private readonly listeners: Record<string, Array<(event: unknown) => void>> = {
    open: [],
    close: [],
    error: [],
    message: [],
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    for (const listener of this.listeners['close'] ?? []) listener({})
  }

  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (event: unknown) => void): void {
    this.listeners[type]?.push(listener)
  }

  receive(frame: Record<string, unknown>): void {
    const payload = { data: JSON.stringify(frame) }
    for (const listener of this.listeners['message'] ?? []) listener(payload)
  }
}

describe('WeChat desktop automation (wechatauto-replica / wxauto-ocr-xiaoli / wechat-ai-companion)', () => {
  it('resolves wxid and chatroom IDs to human display names and refuses raw wxid UI sends', () => {
    const contacts = [
      { id: 'wxid_alice01', name: 'Alice', nickname: 'Alice', remark: 'Alice PM' },
      { id: '10086@chatroom', name: 'Core Dev Group' },
    ]
    expect(resolveWechatTargetDisplayName('wxid_alice01', contacts)).toBe('Alice PM')
    expect(resolveWechatTargetDisplayName('10086@chatroom', contacts)).toBe('Core Dev Group')
    expect(resolveWechatTargetDisplayName('Bob', contacts)).toBe('Bob')
    expect(() => resolveWechatTargetDisplayName('wxid_unknown99', contacts)).toThrow(/raw internal WeChat ID/i)
    expect(() => resolveWechatTargetDisplayName('999@chatroom', contacts)).toThrow(/raw internal WeChat ID/i)
  })

  it('evaluates wxauto-ocr-xiaoli window width and minimized health diagnostics across OSes', async () => {
    const narrow = await inspectDesktopWechat({
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files', USERPROFILE: 'C:\\Users\\Alice' },
      homeDir: 'C:\\Users\\Alice',
      pathExists: p => p.endsWith('WeChat.exe') || p.endsWith('WeChat Files'),
      isProcessRunning: async () => true,
      probeHttp: async () => false,
      windowHealth: { visible: true, widthPx: 420, dpiScale: 1.5, ocrReady: true },
    })
    expect(narrow.appInstalled).toBe(true)
    expect(narrow.processRunning).toBe(true)
    expect(narrow.windowOk).toBe(false)
    expect(narrow.issues).toContain('window-too-narrow')
    expect(narrow.summary.zh).toContain('540')

    const healthy = await inspectDesktopWechat({
      platform: 'darwin',
      homeDir: '/Users/tester',
      pathExists: p => p === '/Applications/微信.app',
      isProcessRunning: async () => true,
      probeHttp: async url => url.includes('19088'),
      windowHealth: { visible: true, widthPx: 960, dpiScale: 2, ocrReady: true },
    })
    expect(healthy.appInstalled).toBe(true)
    expect(healthy.wxautoBridgeReachable).toBe(true)
    expect(healthy.windowOk).toBe(true)
  })

  it('applies always / wake / off reply routing, multi-bubble splitting, and anti-ban rate limits', () => {
    expect(shouldReplyWechatMessage({ mode: 'off', text: '@orsus hi', isGroup: true })).toBe(false)
    expect(shouldReplyWechatMessage({ mode: 'always', text: 'hello', isGroup: true })).toBe(true)
    expect(shouldReplyWechatMessage({ mode: 'wake', text: 'random chatter', isGroup: true, botNames: ['Orsus'] })).toBe(false)
    expect(shouldReplyWechatMessage({ mode: 'wake', text: 'hey @Orsus summarize this', isGroup: true, botNames: ['Orsus'] })).toBe(true)
    expect(shouldReplyWechatMessage({ mode: 'wake', text: '/ai check logs', isGroup: true })).toBe(true)

    expect(splitWechatBubbles('First point.\n\nSecond point.\n\nThird point.')).toEqual([
      'First point.',
      'Second point.',
      'Third point.',
    ])
    expect(splitWechatBubbles('```ts\nconst a = 1\n\nconst b = 2\n```')).toEqual([
      '```ts\nconst a = 1\n\nconst b = 2\n```',
    ])

    const guard = new WechatSendPolicyGuard({ dailySendLimit: 2, groupCooldownMs: 5_000 })
    guard.checkAndRecord('conn-1', '100@chatroom', true, 1_000)
    expect(() => { guard.checkAndRecord('conn-1', '100@chatroom', true, 2_000) }).toThrow(/cooldown/i)
    guard.checkAndRecord('conn-1', '100@chatroom', true, 7_000)
    expect(guard.todayCount('conn-1', 7_000)).toBe(2)
    expect(() => { guard.checkAndRecord('conn-1', 'wxid_friend', false, 8_000) }).toThrow(/daily outbound safety limit/i)
  })

  it('connects wxauto HTTP bridge, resolves wxid before verified multi-bubble send, and reads Moments', async () => {
    const sentPayloads: Record<string, unknown>[] = []
    const server = await appServer((req) => {
      if (req.path === '/doctor') return { json: { ok: true, data: { account: 'Alice Desktop' } } }
      if (req.path === '/sessions') {
        return {
          json: {
            items: [{ id: 'wxid_bob', remark: 'Bob Lead', name: 'Bob', lastMessage: 'See you at 3', timestamp: 1766800000 }],
          },
        }
      }
      if (req.path === '/moments') {
        return {
          json: {
            moments: [{ id: 'mom-1', author: 'Bob Lead', content: 'Released v2!', images: ['a.png', 'b.png'], likes: 5, comments: 2, timestamp: 1766800100 }],
          },
        }
      }
      if (req.path === '/send') {
        sentPayloads.push(JSON.parse(req.body.toString()) as Record<string, unknown>)
        return { json: { ok: true, id: `v-${sentPayloads.length}` } }
      }
      return undefined
    })

    const wechat = createChatApps().find(app => app.id === 'wechat')!
    const ctx = appContext(wechat, { method: 'wxauto', baseUrl: server.url, values: { wxautoMode: '1' } })

    expect(await wechat.check(ctx)).toEqual({ account: 'Alice Desktop' })
    expect((await run(wechat, 'moments.list', { limit: 10 }, ctx)).data).toMatchObject([
      { id: 'mom-1', author: 'Bob Lead', text: 'Released v2!', mediaCount: 2, likes: 5, comments: 2 },
    ])

    const sent = await run(wechat, 'messages.send', {
      chat: 'wxid_bob',
      text: 'Part one\n\nPart two',
      splitBubbles: true,
    }, ctx)
    expect(sent.data).toEqual({ chat: 'Bob Lead', bubbles: 2, receipt: 'v-2' })
    expect(sentPayloads).toEqual([
      { target: 'Bob Lead', text: 'Part one', verify: true },
      { target: 'Bob Lead', text: 'Part two', verify: true },
    ])
  })
})

describe('QQ Official Bot v2 (openclaw-qqbot / qqbot-nodejs / nanobot) & OneBot auto-probe', () => {
  it('caches and refreshes access tokens early, supervises persistent WebSocket Gateway with Resume & dedup, sends media, and recalls within 2 minutes', async () => {
    let tokenCalls = 0
    const sockets: FakeGatewaySocket[] = []
    const server = await appServer((req) => {
      if (req.path === '/app/getAppAccessToken') {
        tokenCalls += 1
        return { json: { access_token: `tok-${tokenCalls}`, expires_in: 600 } }
      }
      if (req.path === '/gateway') return { json: { url: 'wss://gateway.test/ws' } }
      if (req.path === '/users/@me/guilds') return { json: [{ id: 'g1', name: 'Orsus Guild', member_count: 14 }] }
      if (req.path === '/v2/groups/grp-1/files') return { json: { file_info: 'fi-img-1' } }
      if (req.path === '/v2/groups/grp-1/messages' && req.method === 'POST') return { json: { id: 'sent-qq-1' } }
      if (req.path === '/v2/groups/grp-1/messages/sent-qq-1' && req.method === 'DELETE') return { status: 204, body: '' }
      return undefined
    })

    const tokenCache = new QqBotTokenCache()
    const gateway = new QqBotGatewaySupervisor({
      socketFactory: () => {
        const sock = new FakeGatewaySocket()
        sockets.push(sock)
        return sock
      },
      initialBackoffMs: 15,
      maxBackoffMs: 50,
    })
    const qq = createChatApps(undefined, { qqTokenCache: tokenCache, qqGateway: gateway }).find(app => app.id === 'qq')!
    const ctx = appContext(qq, { method: 'bot', baseUrl: server.url, values: { appId: '102001', appSecret: 'sec-qq-secret' } })

    // 1. Token cache reuses token within lifetime and refreshes when < 5 min remain.
    const h1 = await tokenCache.getHeaders(ctx, 1_000_000)
    const h2 = await tokenCache.getHeaders(ctx, 1_000_000 + 200_000)
    expect(h1.authorization).toBe('QQBot tok-1')
    expect(h2.authorization).toBe('QQBot tok-1')
    expect(tokenCalls).toBe(1)

    const h3 = await tokenCache.getHeaders(ctx, 1_000_000 + 350_000)
    expect(h3.authorization).toBe('QQBot tok-2')
    expect(tokenCalls).toBe(2)

    // 2. Guild listing, media upload + send, and 2-minute recall.
    expect((await run(qq, 'groups.list', {}, ctx)).data).toEqual([
      { id: 'guild:g1', groupId: 'g1', name: 'Orsus Guild', memberCount: 14 },
    ])
    const mediaSent = await run(qq, 'messages.media', {
      chat: 'group:grp-1',
      mediaType: 'image',
      url: 'https://example.invalid/chart.png',
      caption: 'Daily chart',
    }, ctx)
    expect(mediaSent.data).toEqual({ chat: 'group:grp-1', mediaType: 'image', receipt: 'sent-qq-1' })
    const recalled = await run(qq, 'messages.recall', { chat: 'group:grp-1', messageId: 'sent-qq-1' }, ctx)
    expect(recalled.data).toEqual({ chat: 'group:grp-1', messageId: 'sent-qq-1', recalled: true })

    // 3. Persistent WebSocket Gateway: Hello -> Identify -> READY -> Group dispatch with quoted message + dedup -> Drop -> Resume.
    await qq.events!.poll!(ctx, undefined)
    expect(sockets).toHaveLength(1)
    sockets[0]!.receive({ op: 10, d: { heartbeat_interval: 5_000 } })
    expect(sockets[0]!.sent[0]).toMatchObject({ op: 2 })
    sockets[0]!.receive({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess-abc' } })

    const dispatch = {
      op: 0,
      s: 2,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: {
        id: 'm-dup-1',
        group_openid: 'grp-1',
        content: '<@!102001> summarize the PR',
        timestamp: '2026-12-28T06:00:00Z',
        author: { member_openid: 'mem-1', username: 'Lin' },
        message_reference: { message_id: 'prev-msg-42' },
      },
    }
    sockets[0]!.receive(dispatch)
    sockets[0]!.receive(dispatch) // duplicate delivery must be ignored

    const drained = await qq.events!.poll!(ctx, undefined)
    expect(drained.events).toHaveLength(1)
    expect(drained.events[0]).toMatchObject({
      trigger: 'message.received',
      subject: 'group:grp-1',
      data: { text: '[引用消息 #prev-msg-42] summarize the PR', chat: 'group:grp-1' },
    })

    // Buffered history readable by messages.list.
    const recent = await run(qq, 'messages.list', { chat: 'group:grp-1' }, ctx)
    expect(recent.data).toMatchObject([{ id: 'm-dup-1', quotedMessageId: 'prev-msg-42' }])

    // Simulate network drop -> reconnects with op: 6 Resume carrying session_id and seq.
    sockets[0]!.close()
    await vi.waitFor(() => { expect(sockets).toHaveLength(2) })
    sockets[1]!.receive({ op: 10, d: { heartbeat_interval: 5_000 } })
    expect(sockets[1]!.sent[0]).toMatchObject({
      op: 6,
      d: { session_id: 'sess-abc', seq: 2 },
    })
    gateway.disposeAll()
  })

  it('verifies QQ Bot v2 Ed25519 webhooks and auto-probes OneBot loopback ports', async () => {
    const secret = 'qq-secret-key'
    const ts = '1766800123'
    const body = Buffer.from(JSON.stringify({ t: 'C2C_MESSAGE_CREATE', d: { id: 'm1', content: 'hi', author: { user_openid: 'u1' } } }))
    const sig = signQqBotWebhookChallenge(body.toString('utf8'), ts, secret)
    expect(verifyQqBotEd25519Webhook({ headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts }, body }, secret)).toBe(true)
    expect(verifyQqBotEd25519Webhook({ headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts }, body }, 'wrong-secret')).toBe(false)

    const discovered = await probeLocalOneBotUrl(
      'http://127.0.0.1:3000',
      new AbortController().signal,
      async url => url === 'http://127.0.0.1:5700',
    )
    expect(discovered).toBe('http://127.0.0.1:5700')
  })
})
