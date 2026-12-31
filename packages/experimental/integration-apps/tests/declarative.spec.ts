/**
 * Declarative apps, VS Code local bridge, chat webhooks, polling triggers, and full end-to-end local 127.0.0.1 stand-in
 * verification for all 11 featured products (QQ, WeChat, Feishu, WeCom, Slack, Notion, Obsidian, NetBird, Tailscale, VS Code, GitHub).
 */
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { AgentLoop } from '@moonweaveai/orsus-agent-loop'
import { MemoryStorageMedia, mountAgentLoopTestDependencies, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { LocalCredentialProvider } from '@moonweaveai/orsus-credentials-local'
import * as Integrations from '@moonweaveai/orsus-experimental-integrations'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import { describe, expect, it, vi } from 'vitest'
import { MockAdapter } from '../../../core/agent-loop/tests/mock-adapter.ts'
import * as IntegrationApps from '../src/index.ts'
import type { WechatautoEventEntry } from '../src/apps/wechatauto-bridge.ts'
import { chatApps } from '../src/apps/chat-services.ts'
import { compileDeclarativeApp, declarativeApps } from '../src/apps/declarative.ts'
import { knowledgeApps } from '../src/apps/knowledge-services.ts'
import { networkApps } from '../src/apps/networks.ts'
import { obsidian } from '../src/apps/obsidian.ts'
import { appContext, appServer, run } from './support/app-server.ts'

function sign(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

describe('declarative adapter compiler & VS Code bridge', () => {
  const vscode = declarativeApps.find(item => item.id === 'vscode')!

  it('connects to VS Code bridge, reads diagnostics/editors, proposes reviewed diffs, and verifies signed webhooks', async () => {
    const server = await appServer((req) => {
      if (req.path === '/api/diagnostics') {
        return { json: { diagnostics: [{ id: 'd1', file: 'src/app.ts', message: 'Unused import', severity: 'warning' }] } }
      }
      if (req.path === '/api/editors') {
        return { json: { editors: [{ path: 'src/app.ts', language: 'typescript' }] } }
      }
      if (req.path === '/api/diffs' && req.method === 'POST') {
        return { json: { id: 'diff-1' } }
      }
      return undefined
    })
    const ctx = appContext(vscode, { baseUrl: server.url, values: { token: 'vs-secret' } })
    expect((await vscode.check(ctx)).account).toBe(new URL(server.url).host)
    expect((await run(vscode, 'diagnostics.list', {}, ctx)).data).toMatchObject([{ title: 'Unused import', detail: 'src/app.ts' }])
    expect((await run(vscode, 'editors.list', {}, ctx)).data).toMatchObject([{ title: 'src/app.ts', detail: 'typescript' }])
    const diffRes = await run(vscode, 'diff.propose', { path: 'src/app.ts', replacement: 'export const x = 1\n' }, ctx)
    expect(diffRes.preview).toContain('src/app.ts')
    expect(diffRes.data).toEqual({ ok: true, receipt: 'diff-1' })

    const poll = vscode.events!.poll!
    const seed = await poll(ctx, undefined)
    expect(seed.events).toEqual([])

    const payload = JSON.stringify({ id: 'diag-2', title: 'Type mismatch in index.ts', detail: 'src/index.ts' })
    const bytes = new TextEncoder().encode(payload)
    expect(vscode.events!.webhook!.verify({ headers: { 'x-orsus-signature': sign('hook-sec', payload) }, body: bytes }, 'hook-sec')).toBe(true)
    expect(vscode.events!.webhook!.verify({ headers: { 'x-orsus-signature': sign('wrong', payload) }, body: bytes }, 'hook-sec')).toBe(false)
    expect(vscode.events!.webhook!.read({ headers: {}, body: bytes })).toMatchObject([{ id: 'diag-2', trigger: 'diagnostic.opened' }])
  })

  it('compiles declarative Atom/RSS feed specs cleanly', async () => {
    const customFeed = compileDeclarativeApp({
      id: 'sample-feed',
      name: 'Sample Feed',
      family: 'feeds',
      cost: 'free',
      accent: '#123456',
      mark: 'rss',
      summary: { en: 'Read sample entries.', zh: '读取示例订阅。' },
      server: { kind: 'fixed', url: 'https://example.org', editable: true },
      auth: { kind: 'none' },
      tested: 'RSS 2.0',
      operations: [{
        kind: 'feed',
        id: 'entries.list',
        title: { en: 'Entries', zh: '条目' },
        description: 'Read entries from the configured RSS feed.',
        path: 'feed.xml',
      }],
    })
    const server = await appServer(() => ({
      headers: { 'content-type': 'application/rss+xml' },
      body: '<?xml version="1.0"?><rss version="2.0"><channel><title>Sample</title><item><guid>1</guid><title>Hello RSS</title><link>https://example.org/1</link></item></channel></rss>',
    }))
    const ctx = appContext(customFeed, { baseUrl: server.url })
    expect((await run(customFeed, 'entries.list', {}, ctx)).data).toMatchObject([{ title: 'Hello RSS', url: 'https://example.org/1' }])
  })
})

describe('chat inbound webhooks & featured polling triggers', () => {
  it('verifies and parses QQ Official Bot JSON, Feishu v2 JSON, and Slack event_callback deliveries', () => {
    const secret = 'chat-hook-secret'
    const qq = chatApps.find(a => a.id === 'qq')!
    const qqBody = JSON.stringify({
      id: 'evt-qq-1',
      t: 'C2C_MESSAGE_CREATE',
      d: { id: 'msg-99', content: '你好 Orsus', author: { user_openid: 'openid-u1' }, timestamp: '2026-12-26T00:00:00Z' },
    })
    const qqBytes = new TextEncoder().encode(qqBody)
    expect(qq.events!.webhook!.verify({ headers: { 'x-orsus-signature': sign(secret, qqBody) }, body: qqBytes }, secret)).toBe(true)
    expect(qq.events!.webhook!.read({ headers: {}, body: qqBytes })).toMatchObject([{
      trigger: 'message.received',
      subject: 'openid-u1',
      data: { chat: 'openid-u1', text: '你好 Orsus', messageId: 'msg-99' },
    }])

    const feishu = chatApps.find(a => a.id === 'feishu')!
    const fsBody = JSON.stringify({
      header: { event_id: 'ev-fs-1', event_type: 'im.message.receive_v1' },
      event: {
        sender: { sender_id: { open_id: 'ou_alice' } },
        message: { message_id: 'om_1', chat_id: 'oc_team', chat_type: 'group', content: JSON.stringify({ text: '飞书群消息' }) },
      },
    })
    expect(feishu.events!.webhook!.read({ headers: {}, body: new TextEncoder().encode(fsBody) })).toMatchObject([{
      data: { chat: 'oc_team', author: 'ou_alice', text: '飞书群消息', group: true },
    }])

    const slack = chatApps.find(a => a.id === 'slack')!
    const slBody = JSON.stringify({
      type: 'event_callback',
      event_id: 'Ev01',
      event: { type: 'message', channel: 'C123', user: 'U456', text: 'Ship it!', ts: '1735171200.0001' },
    })
    const ts = '1735171200'
    const slMac = `v0=${createHmac('sha256', secret).update(`v0:${ts}:${slBody}`).digest('hex')}`
    const slBytes = new TextEncoder().encode(slBody)
    expect(slack.events!.webhook!.verify({ headers: { 'x-slack-signature': slMac, 'x-slack-request-timestamp': ts }, body: slBytes }, secret)).toBe(true)
    expect(slack.events!.webhook!.read({ headers: {}, body: slBytes })).toMatchObject([{
      data: { chat: 'C123', author: 'U456', text: 'Ship it!' },
    }])
  })

  it('polls Notion, Obsidian, NetBird, and Tailscale with seed-then-delta cursor semantics', async () => {
    const notion = knowledgeApps.find(a => a.id === 'notion')!
    let notionPages = [{ id: 'f1013955-b446-4d3b-b9b4-c22f40611e21', last_edited_time: '2026-01-01T00:00:00Z', properties: { Name: { title: [{ plain_text: 'Spec v1' }] } } }]
    const notionSrv = await appServer(() => ({ json: { results: notionPages, has_more: false, next_cursor: null } }))
    const notionCtx = appContext(notion, { baseUrl: notionSrv.url, values: { token: 'ntn' } })
    const nSeed = await notion.events!.poll!(notionCtx, undefined)
    expect(nSeed.events).toEqual([])
    notionPages = [...notionPages, { id: 'a1013955-b446-4d3b-b9b4-c22f40611e22', last_edited_time: '2026-01-02T00:00:00Z', properties: { Name: { title: [{ plain_text: 'Spec v2' }] } } }]
    const nDelta = await notion.events!.poll!(notionCtx, nSeed.cursor)
    expect(nDelta.events).toMatchObject([{ trigger: 'page.updated', title: 'Spec v2' }])

    let vaultFiles = ['A.md']
    const obsSrv = await appServer(() => ({ json: { files: vaultFiles } }))
    const obsCtx = appContext(obsidian, { baseUrl: obsSrv.url, values: { token: 'obs' } })
    const oSeed = await obsidian.events!.poll!(obsCtx, undefined)
    expect(oSeed.events).toEqual([])
    vaultFiles = ['A.md', 'B.md']
    expect((await obsidian.events!.poll!(obsCtx, oSeed.cursor)).events).toMatchObject([{ trigger: 'note.added', title: 'B.md' }])

    const netbird = networkApps.find(a => a.id === 'netbird')!
    let nbConnected = true
    const nbSrv = await appServer(() => ({ json: [{ id: 'p1', name: 'mbp', ip: '100.70.1.2', os: 'macOS', connected: nbConnected }] }))
    const nbCtx = appContext(netbird, { baseUrl: nbSrv.url, values: { token: 'nb' } })
    const nbSeed = await netbird.events!.poll!(nbCtx, undefined)
    nbConnected = false
    expect((await netbird.events!.poll!(nbCtx, nbSeed.cursor)).events).toMatchObject([{ trigger: 'peer.status-changed', data: { status: 'offline' } }])

    const tailscale = networkApps.find(a => a.id === 'tailscale')!
    let tsDevices = [{ id: 'd1', name: 'mini', addresses: ['100.64.0.1'], os: 'macOS' }]
    const tsSrv = await appServer(() => ({ json: { devices: tsDevices } }))
    const tsCtx = appContext(tailscale, { baseUrl: tsSrv.url, values: { token: 'ts' } })
    const tsSeed = await tailscale.events!.poll!(tsCtx, undefined)
    tsDevices = [...tsDevices, { id: 'd2', name: 'nas', addresses: ['100.64.0.2'], os: 'linux' }]
    expect((await tailscale.events!.poll!(tsCtx, tsSeed.cursor)).events).toMatchObject([{ trigger: 'device.joined', title: 'nas' }])
  })
})

describe('full N2.2 end-to-end stand-in verification across all 11 featured apps', () => {
  it('verifies connect -> stored -> agent tools -> inbound events -> Messages in/out -> disconnect against a local 127.0.0.1 stand-in', async () => {
    const outboundChat: { app: string; path: string; body: string }[] = []
    const notionId = 'f1013955-b446-4d3b-b9b4-c22f40611e21'

    // Real local 127.0.0.1 stand-in HTTP server speaking all 11 documented protocols
    const httpServer = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => { chunks.push(c) })
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
        const reply = (obj: unknown, status = 200, extra: Record<string, string> = {}) => {
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...extra })
          res.end(JSON.stringify(obj))
        }
        if (path === '/qq/app/getAppAccessToken') {  reply({ access_token: 'qq-tok' }); return }
        if (path.startsWith('/qq/v2/users/')) { outboundChat.push({ app: 'qq', path, body: raw });  reply({ id: 'qq-out-1' }); return }
        if (path === '/wechat/getcallbackip') {  reply({ ip_list: ['127.0.0.1'] }); return }
        if (path === '/wechat/message/custom/send') { outboundChat.push({ app: 'wechat', path, body: raw });  reply({ errcode: 0 }); return }
        if (path === '/feishu/authen/v1/user_info') {  reply({ code: 0, data: { open_id: 'ou_bot' } }); return }
        if (path === '/feishu/im/v1/chats') {  reply({ code: 0, data: { items: [{ chat_id: 'oc_team', name: 'Team' }] } }); return }
        if (path === '/feishu/im/v1/messages' && req.method === 'POST') { outboundChat.push({ app: 'feishu', path, body: raw });  reply({ code: 0, data: { message_id: 'om_out' } }); return }
        if (path === '/wecom/agent/get') {  reply({ errcode: 0, name: 'OrsusBot' }); return }
        if (path === '/wecom/message/send') { outboundChat.push({ app: 'wecom', path, body: raw });  reply({ errcode: 0, msgid: 'wc_out' }); return }
        if (path === '/slack/auth.test') {  reply({ ok: true, user_id: 'U_BOT' }); return }
        if (path === '/slack/users.conversations') {  reply({ ok: true, channels: [{ id: 'C_ENG', name: 'engineering' }] }); return }
        if (path === '/slack/chat.postMessage') { outboundChat.push({ app: 'slack', path, body: raw });  reply({ ok: true, ts: '1735171201.0001' }); return }
        if (path === '/notion/v1/users/me') {  reply({ id: notionId, name: 'NotionBot' }); return }
        if (path === '/notion/v1/search') {  reply({ results: [{ id: notionId, properties: { Name: { title: [{ plain_text: 'Roadmap' }] } } }], has_more: false, next_cursor: null }); return }
        if (path === '/obsidian/vault/') {  reply({ files: ['Notes.md'] }); return }
        if (path === '/netbird/api/peers') {  reply([{ id: 'nb1', name: 'workstation', ip: '100.70.1.2', os: 'Windows', connected: true }]); return }
        if (path === '/tailscale/api/v2/tailnet/-/devices') {  reply({ devices: [{ id: 'ts1', name: 'laptop', addresses: ['100.64.0.2'], os: 'windows' }] }); return }
        if (path === '/vscode/api/diagnostics') {  reply({ diagnostics: [{ id: 'd1', file: 'src/index.ts', message: 'Clean', severity: 'info' }] }); return }
        if (path === '/github/user') {  reply({ login: 'orsus-bot', id: 1 }, 200, { 'x-github-api-version': '2022-11-28' }); return }
        if (path === '/github/user/repos') {  reply([{ id: 1, name: 'orsus', full_name: 'acme/orsus', private: false, html_url: 'https://github.com/acme/orsus', description: 'Harness', default_branch: 'main', open_issues_count: 1, updated_at: '2026-12-26T00:00:00Z' }]); return }
        res.writeHead(404).end()
      })
    })
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', () => { resolve() }))
    const port = (httpServer.address() as { port: number }).port
    const standIn = `http://127.0.0.1:${port}`

    // Boot real Cordis Host with Integrations, IntegrationApps, LocalCredentialProvider, AgentLoop, WebRoute capture, and SpaceChat
    const ctx = new Context()
    const tempDir = mkdtempSync(join(tmpdir(), 'orsus-11-standin-'))
    const routes = new Map<string, (req: unknown, res: unknown) => Promise<void> | void>()
    const channels: { id: string; scope: { kind: string; ref: string }; topic?: string; members: readonly unknown[] }[] = []
    const inboundMessages: { channelId: string; content: string }[] = []

    try {
      await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
      await mountAgentLoopTestDependencies(ctx)
      await ctx.plugin(AgentLoop, { agents: [] })
      await ctx.plugin(LocalCredentialProvider, { path: join(tempDir, '.credentials.yaml'), watch: false })
      ctx.provide('webServer', {
        getOrigin: () => 'http://127.0.0.1:18761',
        register: (spec: { readonly path: string; readonly handler: (req: unknown, res: unknown) => Promise<void> | void }) => {
          routes.set(spec.path, spec.handler)
          return () => { routes.delete(spec.path) }
        },
      } as never)
      ctx.provide('spaceRegistry', {
        listMembers: () => [{ principalId: 'owner-1', role: 'owner', status: 'active' }],
        getPrincipal: () => ({ kind: 'local-user' }),
        getSessionWorkSet: () => undefined,
      } as never)
      ctx.provide('spaceRoot', {
        starterOfSession: () => 'owner-1',
        spaceOfSession: () => 'sp-1',
      } as never)
      ctx.provide('residents', {
        list: () => [{ id: 'res-1', name: 'Atlas', state: 'active' }],
        get: (id: string) => (id === 'res-1' ? { id: 'res-1', name: 'Atlas', state: 'active', charter: { personaPage: { spaceId: 'sp-1' } } } : undefined),
      } as never)
      ctx.provide('spaceChat', {
        channels: () => channels,
        channel: (id: string) => channels.find(c => c.id === id),
        createChannel: async (req: { scope: { kind: 'group'; ref: string }; topic?: string; members: readonly unknown[] }) => {
          const ch = { id: `ch-${channels.length + 1}`, ...req }
          channels.push(ch)
          return ch
        },
        postMessage: async (author: unknown, req: { channelId: string; content: string }) => {
          const msg = { id: `msg-${inboundMessages.length + 1}`, channelId: req.channelId, author, content: req.content }
          inboundMessages.push({ channelId: req.channelId, content: req.content })
          ctx.emit('domain/changed', {
            domain: 'chat_message', table: 'message', operation: 'put', value: msg,
          } as never)
          return { message: msg }
        },
      } as never)

      let wxSeq = 0
      const wxEvents: WechatautoEventEntry[] = []
      const wxObservers = new Set<() => void>()
      let wxPolledSeed = false
      const mockWechatauto: IntegrationApps.WechatautoClient = {
        discover: async () => ({
          dbDir: null, accounts: ['wxid_self_fbcf'], activeAccount: 'wxid_self_fbcf', selfInfo: {},
          weixinRunning: true, weixinPids: [100], keysLoaded: 20, dbTotal: 20,
        }),
        status: async () => ({
          account: 'OrsusOwner (wxid_self)', accountDir: 'wxid_self_fbcf', wxid: 'wxid_self', nickname: 'OrsusOwner',
          keysLoaded: 20, dbTotal: 20, unkeyed: [], weixinRunning: true, listening: true, latestMessageAt: '2026-12-26T00:00:00Z',
        }),
        listChats: async () => [],
        listGroups: async () => [],
        listContacts: async () => [],
        readGroup: async () => [],
        listMessages: async chat => ({ chat, items: [] }),
        downloadMedia: async () => ({ path: null, exists: false, bytes: 0 }),
        listRecalled: async () => [],
        listMoments: async () => [],
        listLabels: async () => ({ items: [] }),
        sendMessage: async ({ chat, text }) => {
          outboundChat.push({ app: 'wechat', path: 'wechatauto:messages.send', body: text })
          return { chat, target: chat, receipt: 'wx-sent-1' }
        },
        sendMedia: async ({ chat, paths }) => ({ chat, target: chat, files: paths, receipt: 'wx-media-1' }),
        forwardMessage: async ({ to }) => ({ to, receipt: 'forwarded' }),
        pat: async ({ chat }) => ({ chat, target: chat, receipt: 'patted' }),
        recallLast: async ({ chat }) => ({ chat, target: chat, receipt: 'recalled' }),
        interactMoment: async ({ action }) => ({ action, receipt: 'ok' }),
        renameContact: async ({ who, remark }) => ({ who, remark, receipt: 'updated' }),
        pollEvents: async ({ sinceSeq } = {}) => {
          if (sinceSeq === undefined) wxPolledSeed = true
          return {
            seq: wxSeq,
            events: sinceSeq === undefined ? [] : wxEvents.filter(e => e.seq > sinceSeq),
            directory: { digest: 'd1', groupCount: 0, friendCount: 0 },
          }
        },
        observe: (_account, onChanged) => {
          wxObservers.add(onChanged)
          return () => { wxObservers.delete(onChanged) }
        },
        discoveredAccounts: () => ['wxid_self_fbcf'],
        warmup: async () => undefined,
        dispose: () => undefined,
      }
      ctx.provide('wechatautoClient' as never, mockWechatauto as never)
      ctx.provide('qqautoClient' as never, {
        isSupportedPlatform: () => false,
        discover: async () => ({ accounts: [], activeAccount: null, qqRunning: false, qqPids: [], keysLoaded: 0, dbTotal: 0 }),
        status: async () => ({ account: '', uin: '', uid: '', nickname: '', display: '', qqRunning: false, keysLoaded: 0, dbTotal: 0, listening: false, liveSync: 'locked', latestMessageAt: null }),
        listChats: async () => [],
        listGroups: async () => [],
        listContacts: async () => [],
        listGroupMembers: async () => [],
        listMessages: async (chat: string) => ({ chat, items: [] }),
        startListening: async () => ({ listening: false, seq: 0 }),
        pollEvents: async () => ({ seq: 0, events: [], directory: { digest: '', groupCount: 0, friendCount: 0 } }),
        observe: () => () => undefined,
        discovered: () => undefined,
        discoveredAccounts: () => [],
        warmup: async () => undefined,
        dispose: () => undefined,
      } as never)

      await ctx.plugin(Integrations, { startDelayMs: 10 })
      await ctx.plugin(IntegrationApps)

      ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
      const agent = await ctx.agentLoop.create(SessionId('sess-standin-1'), { provider: 'mock', model: 'mock' })
      const owner = { kind: 'human' as const, id: 'owner-1', spaceId: 'sp-1' }
      const sig = () => new AbortController().signal

      const specs = [
        { app: 'qq', method: 'bot', baseUrl: `${standIn}/qq`, values: { appId: '101', appSecret: 'qq-sec' }, readOp: 'account.get', webhook: JSON.stringify({ id: 'ev-qq', t: 'C2C_MESSAGE_CREATE', d: { id: 'm-qq', content: 'QQ inbound hi', author: { user_openid: 'u_qq' } } }), chat: 'u_qq' },
        { app: 'wechat', method: 'wechatauto', baseUrl: 'https://local.wechat.orsus', values: { account: '' }, readOp: 'account.get', pollWechat: true, chat: 'u_wx' },
        { app: 'feishu', method: 'token', baseUrl: `${standIn}/feishu`, values: { token: 'fs-tok' }, readOp: 'chats.list', webhook: JSON.stringify({ header: { event_id: 'ev-fs', event_type: 'im.message.receive_v1' }, event: { sender: { sender_id: { open_id: 'ou_1' } }, message: { message_id: 'om_1', chat_id: 'oc_team', chat_type: 'group', content: JSON.stringify({ text: 'Feishu inbound hi' }) } } }), chat: 'oc_team' },
        { app: 'wecom', method: 'token', baseUrl: `${standIn}/wecom`, values: { token: 'wc-tok', agentId: '10002' }, readOp: 'account.get', webhook: '<xml><ToUserName>ww</ToUserName><FromUserName>u_wc</FromUserName><MsgType>text</MsgType><Content>WeCom inbound hi</Content><MsgId>92</MsgId></xml>', chat: 'u_wc' },
        { app: 'slack', method: 'token', baseUrl: `${standIn}/slack`, values: { token: 'xoxb-1' }, readOp: 'chats.list', webhook: JSON.stringify({ id: 'ev-sl', chat: 'C_ENG', author: 'U1', text: 'Slack inbound hi' }), chat: 'C_ENG' },
        { app: 'notion', method: 'token', baseUrl: `${standIn}/notion`, values: { token: 'ntn-1' }, readOp: 'pages.list' },
        { app: 'obsidian', method: 'token', baseUrl: `${standIn}/obsidian`, values: { token: 'obs-1' }, readOp: 'vault.list' },
        { app: 'netbird', method: 'token', baseUrl: `${standIn}/netbird`, values: { token: 'nb-1' }, readOp: 'peers.list' },
        { app: 'tailscale', method: 'token', baseUrl: `${standIn}/tailscale`, values: { token: 'ts-1' }, readOp: 'devices.list' },
        { app: 'vscode', method: 'token', baseUrl: `${standIn}/vscode`, values: { token: 'vs-1' }, readOp: 'diagnostics.list', webhook: JSON.stringify({ id: 'ev-vs', title: 'Lint clean', detail: 'src/index.ts' }) },
        { app: 'github', method: 'token', baseUrl: `${standIn}/github`, values: { token: 'ghp-1' }, readOp: 'repositories.search' },
      ] as const

      const observedEvents: string[] = []
      ctx.integrations.onEvent(async (ev) => { observedEvents.push(`${ev.app}:${ev.trigger}`) })

      const deliveryHandler = routes.get('/api/integrations/events')
      expect(deliveryHandler).toBeDefined()

      let callSeq = 0
      for (const item of specs) {
        // 1 & 2: Connect -> Stored in SQLite & vault without exposing secrets
        const conn = await ctx.integrations.connect(owner, {
          app: item.app,
          method: item.method,
          baseUrl: item.baseUrl,
          values: item.values,
          access: 'space',
        }, sig())
        expect(conn.status).toBe('ready')
        const secretValue = 'appSecret' in item.values ? item.values.appSecret : ('token' in item.values ? item.values.token : undefined)
        if (secretValue !== undefined) expect(JSON.stringify(conn)).not.toContain(secretValue)

        // 3: Agent tools (`connector_find` + `connector_call`) execute against local stand-in and update `lastUsedAt`
        const found = await ctx.tools.execute({
          callId: ToolCallId(`find-${++callSeq}`),
          name: 'connector_find',
          arguments: { query: item.app },
          signal: sig(),
          agent,
        })
        expect(found.isError).toBe(false)
        const called = await ctx.tools.execute({
          callId: ToolCallId(`call-${++callSeq}`),
          name: 'connector_call',
          arguments: { connection: conn.id, operation: item.readOp, input: {} },
          signal: sig(),
          agent,
        })
        expect(called.isError).toBe(false)
        const refreshed = ctx.integrations.connections(owner).find(c => c.id === conn.id)
        expect(refreshed?.lastUsedAt).toBeTypeOf('number')

        // 4: Signed webhook or live observer push starts event processing (and 5: bridges in & out of Messages for all 5 chat apps!)
        if ('pollWechat' in item && item.pollWechat) {
          await vi.waitFor(() => { expect(wxPolledSeed).toBe(true) })
          wxSeq += 1
          wxEvents.push({
            seq: wxSeq,
            kind: 'message',
            data: {
              id: 'wx-in-91',
              localId: 91,
              shard: 'message_0.db',
              chat: 'u_wx',
              chatName: 'WeChat Peer',
              group: false,
              senderId: 'u_wx',
              senderName: 'WeChat Peer',
              fromSelf: false,
              text: 'WeChat inbound hi',
              rawType: '文本',
              messageType: 'text',
              occurredAt: new Date().toISOString(),
              sortSeq: 91,
            },
          })
          for (const notify of wxObservers) notify()
        }
        if ('webhook' in item && item.webhook !== undefined) {
          const { integrations } = ctx
          if (!('webhook' in integrations) || typeof integrations.webhook !== 'function') throw new Error('no webhook set-up on the service')
          const added = Reflect.apply(
            integrations.webhook, integrations, [owner, conn.id, true]) as Promise<{ url: string; secret?: string }>
          const hook = await added
          expect(hook.secret).toBeTruthy()
          const bodyBytes = Buffer.from(item.webhook, 'utf8')
          let statusCode = 0
          await deliveryHandler!(
            {
              method: 'POST',
              url: `/api/integrations/events/${conn.id}`,
              headers: {
                'content-type': item.webhook.startsWith('<') ? 'application/xml' : 'application/json',
                'x-orsus-signature': sign(hook.secret!, item.webhook),
              },
              [Symbol.asyncIterator]: async function* () { yield bodyBytes },
            },
            {
              writeHead(code: number) { statusCode = code; return this },
              end() {},
            },
          )
          expect(statusCode).toBe(202)
        }

        if ('chat' in item && item.chat !== undefined) {
          await vi.waitFor(() => {
            expect(observedEvents).toContain(`${item.app}:message.received`)
          })
          // Inbound messaging events must NEVER auto-create Space group channels.
          expect(channels).toEqual([])
          const sendOp = ctx.integrations.apps().find(a => a.id === item.app)?.operations.some(op => op.id === 'messages.send')
            ? 'messages.send'
            : 'messages.reply'
          const sendInput = sendOp === 'messages.send'
            ? { chat: item.chat, text: `Outbound reply for ${item.app}` }
            : { chat: item.chat, messageId: 'inbound-1', text: `Outbound reply for ${item.app}` }
          const prepared = ctx.integrations.prepare({ actor: owner, connection: conn.id, operation: sendOp, input: sendInput })
          await ctx.integrations.call({
            actor: owner,
            connection: conn.id,
            operation: sendOp,
            input: sendInput,
            approval: { digest: prepared.digest, by: owner.id },
            signal: sig(),
          })
          expect(outboundChat.some(d => d.app === item.app && d.body.includes(`Outbound reply for ${item.app}`))).toBe(true)
        }

        // 6: Disconnect removes connection and stored credentials
        await ctx.integrations.disconnect(owner, conn.id)
        expect(ctx.integrations.connections(owner).find(c => c.id === conn.id)).toBeUndefined()
      }

      expect(outboundChat.map(item => item.app)).toEqual(['qq', 'wechat', 'feishu', 'wecom', 'slack'])
      expect(observedEvents).toEqual(expect.arrayContaining([
        'qq:message.received',
        'wechat:message.received',
        'feishu:message.received',
        'wecom:message.received',
        'slack:message.received',
        'vscode:diagnostic.opened',
      ]))
    } finally {
      await ctx.fiber.dispose()
      await new Promise<void>(resolve => httpServer.close(() => { resolve() }))
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
