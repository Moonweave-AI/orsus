/** The WeChat sending limit and the QQ official bot: tokens, gateway, replies, media, recall, and the OneBot probe. */

import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChatApps } from '../src/apps/chat-services.ts'
import {
  createAutoLocalMessageBridge, detectResponsibleMacHostApp, queryQqBridgeSocket, unwrapRuntimeRows,
} from '../src/apps/local-message-bridge.ts'
import {
  buildCrossPlatformQqProbeScript, discoverStockQqInstall, findPreparedQqBridge, isStockQqRunningOnPlatform,
  isWindowsNamedPipe, prepareCrossPlatformQqBridge, quitStockQqGracefully, windowsQqBridgePipe,
} from '../src/apps/qq-silent-bridge.ts'
import {
  callDiscoveredLoopbackOneBot, COMMON_ONEBOT_PORTS, discoverLocalOneBotEndpoints, probeActiveLocalOneBot,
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
    const parsedBody: unknown = JSON.parse(req.body.toString())
    posted.push({ path: req.path, body: parsedBody })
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

  it('puts zero-key silent local QQ first, auto-reads local NapCat config tokens, and unwraps multi-account runtime rows', async () => {
    const qq = createChatApps().find(app => app.id === 'qq')!
    expect(qq.auth.map(method => method.id)).toEqual(['local-qq', 'onebot', 'bot'])
    expect(COMMON_ONEBOT_PORTS).toContain(3000)
    expect(COMMON_ONEBOT_PORTS).toContain(5700)
    expect(COMMON_ONEBOT_PORTS).toContain(30000)

    const found = await probeLocalOneBotUrl('http://127.0.0.1:3000', new AbortController().signal,
      async url => url === 'http://127.0.0.1:5700')
    expect(found).toBe('http://127.0.0.1:5700')

    const seen: { url: string; auth: string | null }[] = []
    const answer = await callDiscoveredLoopbackOneBot(
      'http://127.0.0.1:5700',
      'get_login_info',
      undefined,
      'napcat-secret',
      new AbortController().signal,
      async (input, init) => {
        const headers = new Headers(init?.headers)
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        seen.push({ url, auth: headers.get('authorization') })
        return new Response(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 10001, nickname: 'Tester' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
    )
    expect(seen).toEqual([{ url: 'http://127.0.0.1:5700/get_login_info', auth: 'Bearer napcat-secret' }])
    expect(answer).toMatchObject({ status: 'ok', data: { user_id: 10001, nickname: 'Tester' } })

    const fakeHome = mkdtempSync(join(tmpdir(), 'orsus-napcat-cfg-'))
    try {
      const napcatDir = join(fakeHome, 'Library', 'Application Support', 'QQ', 'NapCat', 'config')
      mkdirSync(napcatDir, { recursive: true })
      writeFileSync(join(napcatDir, 'onebot11_10001.json'), JSON.stringify({
        network: { httpServers: [{ enable: true, host: '127.0.0.1', port: 6095, token: 'auto-napcat-tok' }] },
      }))
      const discovered = await discoverLocalOneBotEndpoints(fakeHome, 'darwin')
      expect(discovered).toEqual([{ baseUrl: 'http://127.0.0.1:6095', token: 'auto-napcat-tok' }])

      const active = await probeActiveLocalOneBot({
        osHome: fakeHome,
        platform: 'darwin',
        fetchImpl: async (input, init) => {
          const headers = new Headers(init?.headers)
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
          if (url === 'http://127.0.0.1:6095/get_login_info' && headers.get('authorization') === 'Bearer auto-napcat-tok') {
            return new Response(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 10001, nickname: 'NapCat' } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          throw new Error('ECONNREFUSED')
        },
      })
      expect(active).toEqual({ baseUrl: 'http://127.0.0.1:6095', token: 'auto-napcat-tok', userId: '10001', nickname: 'NapCat' })
    } finally {
      rmSync(fakeHome, { recursive: true, force: true })
    }

    const wrapped = {
      accounts: [
        { accountId: '10001', items: [{ conversationId: 'qq:group:9001', conversationName: 'Alpha' }] },
        { accountId: '20002', items: [{ conversationId: 'qq:group:9002', conversationName: 'Beta' }] },
      ],
    }
    expect(unwrapRuntimeRows(wrapped)).toHaveLength(2)
    expect(unwrapRuntimeRows(wrapped, '10001')).toEqual([{ accountId: '10001', conversationId: 'qq:group:9001', conversationName: 'Alpha' }])

    await expect(callDiscoveredLoopbackOneBot(
      'http://example.invalid:5700',
      'get_login_info',
      undefined,
      undefined,
      new AbortController().signal,
    )).rejects.toThrow(/non-loopback/u)
  })

  it('fetches past leading QQ groups so local-qq contacts.list still returns friends under small maxItems', async () => {
    const requestedLimits: number[] = []
    const items = [
      ...Array.from({ length: 12 }, (_, idx) => ({
        conversationId: `qq:group:${String(9000 + idx)}`,
        conversationName: `Group ${String(idx + 1)}`,
      })),
      { conversationId: 'qq:private:2001', conversationName: 'Alice' },
      { conversationId: 'qq:private:2002', conversationName: 'Bob' },
    ]
    const qq = createChatApps(() => ({
      runtime: {
        wechatAccounts: () => Promise.resolve([]),
        wechatContacts: () => Promise.resolve({
          items: [], nextCursor: null, counts: { friend: 0, group: 0, official: 0, other: 0 }, version: null,
        }),
        wechatConversations: () => Promise.resolve({ items: [], nextCursor: null }),
        wechatGroup: () => Promise.resolve({ group: null, members: [], nextCursor: null }),
        wechatMessages: () => Promise.resolve({ items: [], nextCursor: null }),
        wechatChangeMarker: () => Promise.resolve({ messages: '0', contacts: null }),
        call: (req) => {
          const limit = typeof req.params['limit'] === 'number' ? req.params['limit'] : 0
          requestedLimits.push(limit)
          return Promise.resolve({ accounts: [{ accountId: '10001', items: items.slice(0, limit) }] })
        },
        health: () => Promise.resolve({ runtime: 'ready', sources: [{ id: 'qq-local', enabled: true, state: 'ready', error: null }] }),
      },
      discovered: () => ({ wechatAccounts: [], qqAccounts: ['10001'] }),
    })).find(app => app.id === 'qq')!

    const context = appContext(qq, { method: 'local-qq', baseUrl: 'https://local.qq.orsus', maxItems: 5 })
    const friends = await run(qq, 'contacts.list', {}, context)
    const groups = await run(qq, 'groups.list', {}, context)
    expect(requestedLimits.every(limit => limit >= 200)).toBe(true)
    expect(friends.data).toEqual([
      { id: 'qq:private:2001', userId: '2001', name: 'Alice', nickname: 'Alice', remark: '' },
      { id: 'qq:private:2002', userId: '2002', name: 'Bob', nickname: 'Bob', remark: '' },
    ])
    expect(Array.isArray(groups.data) ? groups.data : []).toHaveLength(5)
  })

  it('queries a private NTQQ bridge.sock Unix socket and rejects non-private socket directories', async () => {
    const dir = mkdtempSync('/tmp/orsus-qqb-')
    chmodSync(dir, 0o700)
    const sockPath = join(dir, 'bridge.sock')
    const server = createServer((socket) => {
      let buf = ''
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (!buf.includes('\n')) return
        const req = JSON.parse(buf.trim()) as { method: string; account: string }
        if (req.method === 'status') {
          socket.end(`${JSON.stringify({ result: { ready: true, account: req.account } })}\n`)
          return
        }
        if (req.method === 'contacts') {
          socket.end(`${JSON.stringify({
            result: { info: { changedList: [{ chatType: 2, peerUid: '55501', peerName: 'Live Group', msgTime: '1798470000' }] } },
          })}\n`)
          return
        }
        socket.end(`${JSON.stringify({ error: 'unsupported' })}\n`)
      })
    })
    await new Promise<void>((resolve) => { server.listen(sockPath, resolve) })
    try {
      const status = await queryQqBridgeSocket(sockPath, { method: 'status', account: '10001' })
      expect(status).toEqual({ ready: true, account: '10001' })
      const contacts = await queryQqBridgeSocket(sockPath, { method: 'contacts', account: '10001' })
      expect(contacts).toMatchObject({ info: { changedList: [{ peerUid: '55501', peerName: 'Live Group' }] } })

      chmodSync(dir, 0o755)
      await expect(queryQqBridgeSocket(sockPath, { method: 'status', account: '10001' }))
        .rejects.toThrow(/qq_bridge_private_directory_required/u)
    } finally {
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('detects the responsible macOS host .app bundle and routes WeChat/QQ live.sync guidance operations', async () => {
    const chain = new Map<string, string>([
      [String(process.pid), '9001 node'],
      ['9001', '9000 /Applications/Antigravity.app/Contents/Resources/bin/language_server'],
      ['9000', '1 /Applications/Antigravity.app/Contents/MacOS/Antigravity'],
    ])
    const hostApp = await detectResponsibleMacHostApp('darwin', async (_file, args) => {
      const targetPid = args[args.length - 1] ?? ''
      return { stdout: chain.get(targetPid) ?? '' }
    })
    expect(hostApp).toEqual({ name: 'Antigravity', appPath: '/Applications/Antigravity.app' })

    const wechatActions: string[] = []
    const qqActions: string[] = []
    const runtimeStub = {
      wechatAccounts: () => Promise.resolve([{
        accountId: 'wxid_demo',
        sourceId: 'wechat-local',
        health: { id: 'wechat-local', enabled: true, state: 'ready', error: null },
      }]),
      wechatContacts: () => Promise.resolve({
        items: [], nextCursor: null, counts: { friend: 0, group: 0, official: 0, other: 0 }, version: null,
      }),
      wechatConversations: () => Promise.resolve({ items: [], nextCursor: null }),
      wechatGroup: () => Promise.resolve({ group: null, members: [], nextCursor: null }),
      wechatMessages: () => Promise.resolve({ items: [], nextCursor: null }),
      wechatChangeMarker: () => Promise.resolve({ messages: '0', contacts: null }),
      call: () => Promise.resolve({ accounts: [{ accountId: '10001', items: [{ conversationId: 'qq:group:9001', conversationName: 'G1' }] }] }),
      health: () => Promise.resolve({ runtime: 'ready', sources: [] }),
    }
    const built = createChatApps(() => ({
      runtime: runtimeStub,
      discovered: () => ({
        wechatAccounts: ['wxid_demo'],
        qqAccounts: ['10001'],
        wechatLiveSync: 'fda-needed',
        wechatHostApp: 'Antigravity',
        qqLiveSync: 'stock-qq-conflict',
      }),
      diagnoseWechatLive: () => Promise.resolve({
        liveSync: 'fda-needed',
        hostAppName: 'Antigravity',
        hostAppPath: '/Applications/Antigravity.app',
      }),
      runWechatLiveAction: (action) => {
        wechatActions.push(action)
        return Promise.resolve({ liveSync: 'active', hostAppName: 'Antigravity' })
      },
      diagnoseQqLive: () => Promise.resolve({
        liveSync: 'stock-qq-conflict',
        stockQqRunning: true,
        bridgeAppPath: '/Users/demo/Applications/Orsus-QQ.app',
      }),
      runQqLiveAction: (action) => {
        qqActions.push(action)
        return Promise.resolve({ liveSync: 'active-bridge', stockQqRunning: false })
      },
    }))
    const wechat = built.find(a => a.id === 'wechat')!
    const qq = built.find(a => a.id === 'qq')!

    expect(wechat.auth[0]?.fields[0]?.placeholder).toBe('orsus-ready:wxid_demo|liveSync=fda-needed|hostApp=Antigravity')
    expect(qq.auth[0]?.fields[0]?.placeholder).toBe('orsus-ready:10001|liveSync=stock-qq-conflict')

    const wxCtx = appContext(wechat, { method: 'local-db', baseUrl: 'https://local.wechat.orsus' })
    const wxAcct = await run(wechat, 'account.get', {}, wxCtx)
    expect(wxAcct.data).toMatchObject([{ account: 'wxid_demo', mode: 'local-db', liveSync: 'fda-needed', hostAppName: 'Antigravity' }])
    const wxSync = await run(wechat, 'live.sync', { action: 'open-fda' }, wxCtx)
    expect(wechatActions).toEqual(['open-fda'])
    expect(wxSync.data).toMatchObject({ liveSync: 'active', hostAppName: 'Antigravity' })

    const qqCtx = appContext(qq, { method: 'local-qq', baseUrl: 'https://local.qq.orsus' })
    const qqAcct = await run(qq, 'account.get', {}, qqCtx)
    expect(qqAcct.data).toMatchObject([{ mode: 'local-qq', liveSync: 'stock-qq-conflict', stockQqRunning: true }])
    const qqSync = await run(qq, 'live.sync', { action: 'switch-qq-bridge' }, qqCtx)
    expect(qqActions).toEqual(['switch-qq-bridge'])
    expect(qqSync.data).toMatchObject({ liveSync: 'active-bridge', stockQqRunning: false })
  })

  it('prepares and discovers user-private silent Orsus-QQ bridges on Windows (versioned NTQQ + Named Pipe) and Linux (symlink shadow + Unix socket)', async () => {
    const root = mkdtempSync('/tmp/orsus-3os-')
    try {
      // 1. Windows versioned NTQQ layout (QQNT/QQ.exe + versions/9.9.16/resources/app)
      const winHome = join(root, 'win-home')
      const winLocalAppData = join(winHome, 'AppData', 'Local')
      const winStock = join(root, 'ProgramFiles', 'Tencent', 'QQNT')
      const winAppDir = join(winStock, 'versions', '9.9.16', 'resources', 'app')
      mkdirSync(winAppDir, { recursive: true })
      writeFileSync(join(winStock, 'QQ.exe'), 'fake-qq-exe')
      writeFileSync(join(winAppDir, 'package.json'), JSON.stringify({ name: 'qq', main: './application.asar/app_launcher/index.js' }))
      writeFileSync(join(winAppDir, 'application.asar'), 'fake-asar')
      writeFileSync(join(winAppDir, 'wrapper.node'), 'fake-wrapper')

      const winEnv = { LOCALAPPDATA: winLocalAppData, USERPROFILE: winHome }
      const discoveredWin = await discoverStockQqInstall({ platform: 'win32', env: winEnv, candidateRoots: [winStock] })
      expect(discoveredWin?.originalMain).toBe('./application.asar/app_launcher/index.js')
      expect(discoveredWin?.appDirRelative).toBe(join('versions', '9.9.16', 'resources', 'app'))

      const preparedWin = await prepareCrossPlatformQqBridge({
        ownerHome: winHome,
        account: '123456789',
        platform: 'win32',
        env: winEnv,
        stockInstall: discoveredWin,
      })
      expect(preparedWin).toBeDefined()
      expect(isWindowsNamedPipe(preparedWin!.ipcEndpoint)).toBe(true)
      expect(preparedWin!.ipcEndpoint).toBe(windowsQqBridgePipe(preparedWin!.stateDirectory))
      const winPatchedPkg = JSON.parse(readFileSync(join(preparedWin!.appPath, 'versions', '9.9.16', 'resources', 'app', 'package.json'), 'utf8')) as { main: string }
      expect(winPatchedPkg.main).toBe('./orsus-probe.cjs')
      const winProbeSrc = readFileSync(join(preparedWin!.appPath, 'versions', '9.9.16', 'resources', 'app', 'orsus-probe.cjs'), 'utf8')
      expect(winProbeSrc).toContain('require("./application.asar/app_launcher/index.js")')
      expect(winProbeSrc).toContain('wrapper.node')
      const foundWin = await findPreparedQqBridge({ osHomes: [winHome], platform: 'win32', env: winEnv })
      expect(foundWin?.ipcEndpoint).toBe(preparedWin!.ipcEndpoint)
      expect(foundWin?.account).toBe('123456789')

      // 2. Linux NTQQ layout (/opt/QQ/qq + resources/app)
      const linuxHome = join(root, 'linux-home')
      const linuxStock = join(root, 'opt-QQ')
      const linuxAppDir = join(linuxStock, 'resources', 'app')
      mkdirSync(linuxAppDir, { recursive: true })
      writeFileSync(join(linuxStock, 'qq'), 'fake-linux-qq')
      writeFileSync(join(linuxAppDir, 'package.json'), JSON.stringify({ name: 'qq', main: './app_launcher/index.js' }))
      writeFileSync(join(linuxAppDir, 'application.asar'), 'fake-asar')
      const linuxEnv = { XDG_DATA_HOME: join(linuxHome, '.local', 'share') }
      const discoveredLinux = await discoverStockQqInstall({ platform: 'linux', env: linuxEnv, candidateRoots: [linuxStock] })
      expect(discoveredLinux?.originalMain).toBe('./app_launcher/index.js')

      const preparedLinux = await prepareCrossPlatformQqBridge({
        ownerHome: linuxHome,
        account: '*',
        platform: 'linux',
        env: linuxEnv,
        stockInstall: discoveredLinux,
      })
      expect(preparedLinux).toBeDefined()
      expect(preparedLinux!.ipcEndpoint.endsWith('bridge.sock')).toBe(true)
      expect(existsSync(join(preparedLinux!.appPath, 'resources', 'app', 'orsus-probe.cjs'))).toBe(true)
      const foundLinux = await findPreparedQqBridge({ osHomes: [linuxHome], platform: 'linux', env: linuxEnv })
      expect(foundLinux?.account).toBe('*')
      expect(foundLinux?.ipcEndpoint).toBe(preparedLinux!.ipcEndpoint)

      // 3. Cross-platform process detection & graceful quit commands (never confusing Orsus-QQ with stock QQ).
      expect(await isStockQqRunningOnPlatform('win32', async () => ({ stdout: '4120\r\n' }))).toBe(true)
      expect(await isStockQqRunningOnPlatform('win32', async () => ({ stdout: '\r\n' }))).toBe(false)
      expect(await isStockQqRunningOnPlatform('linux', async () => ({ stdout: '/opt/QQ/qq --enable-crashpad\n' }))).toBe(true)
      expect(await isStockQqRunningOnPlatform('linux', async () => ({ stdout: '/home/u/.local/share/Orsus/Orsus-QQ/qq --user-data-dir=/home/u/.local/share/Orsus/qq-bridge-probe\n' }))).toBe(false)
      const quitCalls: string[] = []
      await quitStockQqGracefully('win32', async (file) => { quitCalls.push(file); return { stdout: '' } })
      await quitStockQqGracefully('linux', async (file) => { quitCalls.push(file); return { stdout: '' } })
      await quitStockQqGracefully('darwin', async (file) => { quitCalls.push(file); return { stdout: '' } })
      expect(quitCalls).toEqual(['powershell.exe', '/usr/bin/pkill', '/usr/bin/osascript'])

      // 4. Probe script generation validates cross-platform Named Pipe + Unix socket support.
      const script = buildCrossPlatformQqProbeScript('./application.asar/app_launcher/index.js')
      expect(script).toContain('orsus-qq-bridge-')
      expect(script).toContain('onRecvMsg')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('streams live QQ conversations and real-time buffered messages directly from a Linux silent bridge even without SQLCipher history', async () => {
    const home = mkdtempSync('/tmp/orsus-lxb-')
    const stateDir = join(home, '.local', 'share', 'Orsus', 'qq-bridge-probe')
    mkdirSync(stateDir, { recursive: true })
    chmodSync(stateDir, 0o700)
    const sockPath = join(stateDir, 'bridge.sock')
    const server = createServer((socket) => {
      let buf = ''
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (!buf.includes('\n')) return
        const req = JSON.parse(buf.trim()) as { method: string }
        if (req.method === 'status') {
          socket.end(`${JSON.stringify({ result: { ready: true, account: '888999', loginReady: true } })}\n`)
          return
        }
        if (req.method === 'contacts') {
          socket.end(`${JSON.stringify({
            result: {
              info: {
                changedList: [
                  { chatType: 2, peerUid: '77001', peerName: 'Linux Silent Group', msgTime: '1798470000' },
                  { chatType: 1, peerUid: 'u_alice', peerName: 'Alice', msgTime: '1798469900' },
                ],
              },
            },
          })}\n`)
          return
        }
        if (req.method === 'events') {
          socket.end(`${JSON.stringify({
            result: [{
              id: 1,
              message: {
                chatType: 2, peerUid: '77001', senderUin: '10002', sendNickName: 'Bob',
                msgId: 'm_live_1', msgSeq: '901', msgTime: '1798470123',
                elements: [{ elementType: 1, textElement: { content: 'Real-time Linux silent msg' } }],
              },
            }],
          })}\n`)
          return
        }
        if (req.method === 'history') {
          socket.end(`${JSON.stringify({ result: { result: 0, msgList: [] } })}\n`)
          return
        }
        socket.end(`${JSON.stringify({ error: 'unsupported' })}\n`)
      })
    })
    await new Promise<void>((resolve) => { server.listen(sockPath, resolve) })
    const bridge = createAutoLocalMessageBridge({
      osHome: home,
      platform: 'linux',
      env: { XDG_DATA_HOME: join(home, '.local', 'share') },
      stockQqRoots: [],
    })
    try {
      await bridge.warmup()
      expect(bridge.discovered().qqAccounts).toEqual(['888999'])
      expect(bridge.discovered().qqLiveSync).toBe('active-bridge')
      const rt = bridge.runtime()!
      expect((await rt.health()).runtime).toBe('ready')
      const convs = unwrapRuntimeRows(await rt.call({ method: 'list_conversations', role: 'query', params: { limit: 50 } }))
      expect(convs).toMatchObject([
        { conversationId: 'qq:group:77001', conversationName: 'Linux Silent Group' },
        { conversationId: 'qq:private:u_alice', conversationName: 'Alice' },
      ])
      const msgs = unwrapRuntimeRows(await rt.call({
        method: 'get_messages', role: 'query', params: { conversationId: 'qq:group:77001', limit: 20 },
      }))
      expect(msgs).toMatchObject([{ senderName: 'Bob', content: 'Real-time Linux silent msg' }])
    } finally {
      bridge.dispose()
      await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      rmSync(home, { recursive: true, force: true })
    }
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
