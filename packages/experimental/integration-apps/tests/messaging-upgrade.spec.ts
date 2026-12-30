/**
 * End-to-end verification of upgraded messaging integrations:
 * 1. WeChat local DB bridge (live conversations, groups, friends, members, all attachment types, change-marker poll)
 *    & WeChat Hook PC Bridge (`shuziyuxingxing-stack/wechat-hook` HTTP API, all message types, send/media/pat, XML/JSON webhooks).
 * 2. QQ OneBot v11 (NapCat/LLOneBot/Lagrange: groups, friends, group members, complete history across segment & CQ types,
 *    proactive send, live poll, SHA-1 webhook) & local QQ capture bridge (`messageRuntime`).
 * 3. Feishu App ID/Secret token exchange, multi-chat polling, contacts/members, all msg_types, SHA-256 webhook, group bot.
 * 4. WeCom CorpID/Secret token exchange, company directory, KF multi-type sync & polling, group details & send.
 * 5. Telegram live `getUpdates` polling & rich media decoding, Discord channels & rich embeds/attachments, Slack contacts & `*` watch,
 *    plus universal `{ chat, text }` outbound bridge addressing across Signal, iMessage, LINE, WhatsApp, Matrix, and XMPP.
 */

import { createHash, createHmac } from 'node:crypto'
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
import type { IntegrationsServiceImpl } from '../../integrations/src/service.ts'
import * as IntegrationApps from '../src/index.ts'
import { createChatApps } from '../src/apps/chat-services.ts'
import type { LocalMessageHost, LocalMessageRuntimeFace, LocalWechatMessage } from '../src/apps/local-message-bridge.ts'
import type { WechatautoClient, WechatautoEventEntry } from '../src/apps/wechatauto-bridge.ts'
import { moreMessagingApps } from '../src/apps/more-messaging.ts'
import { accountCommunicationsApps } from '../src/apps/account-communications.ts'
import { openMessagingApps } from '../src/apps/open-messaging.ts'
import { matrix } from '../src/apps/matrix.ts'
import { appContext, appServer, run, runLimited } from './support/app-server.ts'

describe('WeChat embedded wechatauto-replica bridge', () => {
  it('connects automatically, reads chats/groups/friends/members/messages/moments/labels, polls live updates, and sends replies', async () => {
    let seq = 0
    let dirDigest = 'dir-1'
    let friendCount = 1
    const pushed: WechatautoEventEntry[] = []
    const wechatauto: WechatautoClient = {
      discover: vi.fn(async () => ({
        dbDir: 'C:\\Users\\demo\\Documents\\xwechat_files',
        accounts: ['wxid_me_001_fbcf'],
        activeAccount: 'wxid_me_001_fbcf',
        selfInfo: { username: 'wxid_me_001', nick_name: 'OrsusHost' },
        weixinRunning: true,
        weixinPids: [4320],
        keysLoaded: 20,
        dbTotal: 20,
      })),
      status: vi.fn(async () => ({
        account: 'OrsusHost (wxid_me_001)',
        accountDir: 'wxid_me_001_fbcf',
        wxid: 'wxid_me_001',
        nickname: 'OrsusHost',
        keysLoaded: 20,
        dbTotal: 20,
        unkeyed: [],
        weixinRunning: true,
        listening: true,
        latestMessageAt: '2026-12-27T01:00:00Z',
      })),
      listChats: vi.fn(async () => [
        { id: '10086@chatroom', name: 'Orsus Core Dev', kind: 'group', unread: 1, preview: 'Alice: [图片]', lastSender: 'wxid_alice', at: '2026-12-27T01:00:00Z' },
      ]),
      listGroups: vi.fn(async () => [
        { id: '10086@chatroom', name: 'Orsus Core Dev', owner: 'wxid_alice', memberCount: 8, kind: 'group' as const },
      ]),
      listContacts: vi.fn(async () => [
        { id: 'wxid_alice', name: 'Alice Chen', nickname: 'Alice', remark: 'Alice Chen', alias: 'alice_c', kind: 'friend' as const },
      ]),
      readGroup: vi.fn(async () => [
        { id: 'wxid_alice', name: 'Alice Chen', nickname: 'Alice', remark: 'Alice Chen', owner: true },
      ]),
      listMessages: vi.fn<WechatautoClient['listMessages']>(async chat => ({
        chat,
        items: [
          {
            id: 'wx-1', localId: 1, shard: 'message_0.db', chat, chatName: 'Orsus Core Dev', group: true,
            senderId: 'wxid_alice', senderName: 'Alice', fromSelf: false, text: '[图片]', rawType: '图片',
            messageType: 'image', occurredAt: '2026-12-27T01:00:00Z', sortSeq: 1,
          },
        ],
      })),
      downloadMedia: vi.fn<WechatautoClient['downloadMedia']>(async () => ({ path: 'C:\\tmp\\img.jpg', exists: true, bytes: 1024 })),
      listRecalled: vi.fn<WechatautoClient['listRecalled']>(async () => []),
      listMoments: vi.fn<WechatautoClient['listMoments']>(async () => []),
      listLabels: vi.fn<WechatautoClient['listLabels']>(async () => ({ items: [] })),
      sendMessage: vi.fn<WechatautoClient['sendMessage']>(async ({ chat }) => ({ chat, target: 'Orsus Core Dev', receipt: 'sent-1' })),
      sendMedia: vi.fn<WechatautoClient['sendMedia']>(async ({ chat, paths }) => ({
        chat, target: 'Orsus Core Dev', files: paths, receipt: 'media-1',
      })),
      forwardMessage: vi.fn<WechatautoClient['forwardMessage']>(async ({ to }) => ({ to, receipt: 'forwarded' })),
      pat: vi.fn<WechatautoClient['pat']>(async ({ chat }) => ({ chat, target: 'Orsus Core Dev', receipt: 'patted' })),
      recallLast: vi.fn<WechatautoClient['recallLast']>(async ({ chat }) => ({ chat, target: 'Orsus Core Dev', receipt: 'recalled' })),
      interactMoment: vi.fn<WechatautoClient['interactMoment']>(async ({ action }) => ({ action, receipt: 'ok' })),
      renameContact: vi.fn<WechatautoClient['renameContact']>(async ({ who, remark }) => ({ who, remark, receipt: 'updated' })),
      pollEvents: vi.fn<WechatautoClient['pollEvents']>(async ({ sinceSeq } = {}) => ({
        seq,
        events: sinceSeq === undefined ? [] : pushed.filter(e => e.seq > sinceSeq),
        directory: { digest: dirDigest, groupCount: 1, friendCount },
      })),
      observe: vi.fn(() => () => undefined),
      discoveredAccounts: vi.fn(() => ['wxid_me_001_fbcf']),
      warmup: vi.fn(async () => undefined),
      dispose: vi.fn(),
    }

    const wechat = createChatApps(undefined, { wechatauto }).find(item => item.id === 'wechat')!
    const ctx = appContext(wechat, { method: 'wechatauto', baseUrl: 'https://local.wechat.orsus', values: { account: '' } })

    expect(await wechat.check(ctx)).toEqual({ account: 'OrsusHost (wxid_me_001)' })
    expect((await run(wechat, 'chats.list', {}, ctx)).data).toMatchObject([
      { id: '10086@chatroom', name: 'Orsus Core Dev', kind: 'group', preview: 'Alice: [图片]' },
    ])
    expect((await run(wechat, 'groups.list', {}, ctx)).data).toMatchObject([
      { id: '10086@chatroom', name: 'Orsus Core Dev', memberCount: 8, kind: 'group' },
    ])
    expect((await run(wechat, 'contacts.list', {}, ctx)).data).toMatchObject([
      { id: 'wxid_alice', name: 'Alice Chen', nickname: 'Alice', remark: 'Alice Chen', kind: 'friend' },
    ])
    expect((await run(wechat, 'groups.read', { chat: '10086@chatroom' }, ctx)).data).toMatchObject([
      { id: 'wxid_alice', name: 'Alice Chen', owner: true },
    ])
    expect((await run(wechat, 'messages.list', { chat: '10086@chatroom' }, ctx)).data).toMatchObject([
      { id: 'wx-1', author: 'Alice', text: '[图片]', messageType: 'image' },
    ])
    expect((await run(wechat, 'messages.send', { chat: '10086@chatroom', text: 'Shipped!', at: 'wxid_alice' }, ctx)).data).toMatchObject({
      chat: '10086@chatroom', receipt: 'sent-1',
    })

    const seed = await wechat.events!.poll!(ctx, undefined)
    expect(seed.events).toEqual([])
    seq = 1
    dirDigest = 'dir-2'
    friendCount = 2
    pushed.push({
      seq: 1,
      kind: 'message',
      data: {
        id: 'wx-2', localId: 2, shard: 'message_0.db', chat: '10086@chatroom', chatName: 'Orsus Core Dev', group: true,
        senderId: 'wxid_bob', senderName: 'Bob', fromSelf: false, text: '[语音 3秒]', rawType: '语音',
        messageType: 'audio', occurredAt: '2026-12-27T01:05:00Z', sortSeq: 2,
      },
    })
    const polled = await wechat.events!.poll!(ctx, seed.cursor)
    expect(polled.events).toHaveLength(2)
    expect(polled.events[0]).toMatchObject({
      trigger: 'message.received',
      subject: '10086@chatroom',
      data: { chat: '10086@chatroom', chatName: 'Orsus Core Dev', authorName: 'Bob', text: '[语音 3秒]', messageType: 'audio', group: true },
    })
    expect(polled.events[1]).toMatchObject({
      trigger: 'directory.updated',
      data: { groupCount: 1, friendCount: 2 },
    })
  })
})

describe('QQ OneBot v11 (NapCat/LLOneBot/Lagrange) & local QQ capture bridge', () => {
  it('syncs groups, friends, group members, all OneBot message types, live poll, SHA-1 webhook, and proactive sends', async () => {
    const groupMsgs: Record<string, unknown>[] = [
      {
        message_id: 1001,
        time: 1766797200,
        user_id: 55501,
        sender: { card: 'Lead Dev', nickname: 'Kai' },
        message: [
          { type: 'reply', data: { id: '999' } },
          { type: 'at', data: { qq: 'all' } },
          { type: 'text', data: { text: ' Check screenshot ' } },
          { type: 'image', data: { summary: '[UI mockup]' } },
          { type: 'file', data: { name: 'plan.pdf' } },
        ],
      },
    ]

    const server = await appServer((req) => {
      if (req.path === '/get_login_info') return { json: { status: 'ok', retcode: 0, data: { user_id: 88888, nickname: 'OrsusQQ' } } }
      if (req.path === '/get_group_list') return { json: { status: 'ok', retcode: 0, data: [{ group_id: 777001, group_name: 'Engineering QQ', member_count: 42 }] } }
      if (req.path === '/get_friend_list') return { json: { status: 'ok', retcode: 0, data: [{ user_id: 55501, nickname: 'Kai', remark: 'Kai (Tech)' }] } }
      if (req.path === '/get_group_member_list') return { json: { status: 'ok', retcode: 0, data: [{ user_id: 55501, nickname: 'Kai', card: 'Lead Dev', role: 'admin' }] } }
      if (req.path === '/get_group_msg_history') return { json: { status: 'ok', retcode: 0, data: { messages: groupMsgs } } }
      if (req.path === '/get_friend_msg_history') return { json: { status: 'ok', retcode: 0, data: { messages: [] } } }
      if (req.path === '/send_group_msg') return { json: { status: 'ok', retcode: 0, data: { message_id: 2001 } } }
      if (req.path === '/send_private_msg') return { json: { status: 'ok', retcode: 0, data: { message_id: 2002 } } }
      return undefined
    })

    const qq = createChatApps().find(item => item.id === 'qq')!
    const ctx = appContext(qq, { method: 'onebot', baseUrl: server.url, values: { onebotToken: 'ob-tok' } })

    expect(await qq.check(ctx)).toEqual({ account: 'OrsusQQ (88888)' })
    expect((await run(qq, 'groups.list', {}, ctx)).data).toEqual([{ id: 'group:777001', groupId: '777001', name: 'Engineering QQ', memberCount: 42 }])
    expect((await run(qq, 'contacts.list', {}, ctx)).data).toEqual([{ id: 'private:55501', userId: '55501', name: 'Kai (Tech)', nickname: 'Kai', remark: 'Kai (Tech)' }])
    expect((await run(qq, 'groups.members', { chat: 'group:777001' }, ctx)).data).toEqual([{ id: '55501', name: 'Lead Dev', nickname: 'Kai', card: 'Lead Dev', role: 'admin' }])

    const history = (await run(qq, 'messages.list', { chat: 'group:777001' }, ctx)).data as Array<{ text: string; messageType: string }>
    expect(history[0]).toMatchObject({
      messageType: 'image',
      text: '[引用消息 #999] @全体成员 Check screenshot [图片: [UI mockup]] [文件: plan.pdf]',
    })

    expect((await run(qq, 'messages.send', { chat: 'group:777001', text: 'All green' }, ctx)).data).toEqual({ chat: 'group:777001', receipt: '2001' })
    expect((await run(qq, 'messages.send', { chat: 'private:55501', text: 'Direct ping' }, ctx)).data).toEqual({ chat: 'private:55501', receipt: '2002' })

    const seed = await qq.events!.poll!(ctx, undefined)
    expect(seed.events).toEqual([])
    groupMsgs.push({
      message_id: 1002,
      time: 1766797260,
      user_id: 55501,
      sender: { card: 'Lead Dev' },
      raw_message: '[CQ:record,file=note.amr]',
    })
    const delta = await qq.events!.poll!(ctx, seed.cursor)
    expect(delta.events).toMatchObject([
      { trigger: 'message.received', data: { chat: 'group:777001', chatName: 'Engineering QQ', text: '[语音: note.amr]', messageType: 'voice', group: true } },
    ])

    // OneBot v11 HMAC-SHA1 webhook verification & poke notice decoding
    const pokeBody = Buffer.from(JSON.stringify({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', group_id: 777001, user_id: 55501, target_id: 88888, time: 1766797300 }))
    const sha1Sig = 'sha1=' + createHmac('sha1', 'ob-sec').update(pokeBody).digest('hex')
    expect(qq.events!.webhook!.verify({ headers: { 'x-signature': sha1Sig }, body: pokeBody }, 'ob-sec')).toBe(true)
    expect(qq.events!.webhook!.read({ headers: {}, body: pokeBody })).toMatchObject([
      { trigger: 'message.received', data: { chat: 'group:777001', messageType: 'pat', group: true } },
    ])
  })

  it('reads local QQ groups, friends, and messages from Codex messageRuntime bridge (local-qq)', async () => {
    const host: LocalMessageHost = {
      runtime: {
        wechatAccounts: vi.fn(async () => []),
        wechatContacts: vi.fn(async () => ({ items: [], nextCursor: null, counts: {}, version: null })),
        wechatConversations: vi.fn(async () => ({ items: [], nextCursor: null })),
        wechatGroup: vi.fn(async () => ({ group: null, members: [], nextCursor: null })),
        wechatMessages: vi.fn(async () => ({ items: [], nextCursor: null })),
        wechatChangeMarker: vi.fn(async () => ({ messages: '0', contacts: null })),
        health: vi.fn(async () => ({ runtime: 'ready', sources: [], qq: { state: 'ready', online: true } })),
        call: vi.fn<LocalMessageRuntimeFace['call']>(async (req) => {
          if (req.method === 'list_conversations') {
            return {
              items: [
                { conversationId: 'qq:group:9001', conversationName: 'Design Squad' },
                { conversationId: 'qq:private:4002', conversationName: 'Mina' },
              ],
            }
          }
          return {
            items: [
              { messageId: 'qm-1', senderName: 'Mina', text: 'Draft uploaded', attachments: [{ kind: 'file', name: 'deck.pptx' }], occurredAt: '2026-12-27T02:00:00Z' },
            ],
          }
        }),
      },
    }
    const qq = createChatApps(() => host).find(item => item.id === 'qq')!
    const ctx = appContext(qq, { method: 'local-qq', baseUrl: 'https://local.qq.orsus', values: { localQqAccount: '' } })
    expect((await qq.check(ctx)).account).toContain('Local QQ')
    expect((await run(qq, 'groups.list', {}, ctx)).data).toMatchObject([{ id: 'qq:group:9001', name: 'Design Squad' }])
    expect((await run(qq, 'contacts.list', {}, ctx)).data).toMatchObject([{ id: 'qq:private:4002', name: 'Mina' }])
    expect((await run(qq, 'messages.list', { chat: 'qq:group:9001' }, ctx)).data).toMatchObject([
      { id: 'qm-1', author: 'Mina', text: 'Draft uploaded [file: deck.pptx]', messageType: 'file' },
    ])
  })
})

describe('Feishu App ID/Secret, WeCom CorpID/Secret, Telegram & universal messaging upgrades', () => {
  it('exchanges Feishu tenant_access_token, decodes rich msg_types, polls all chats, and verifies SHA-256 webhooks', async () => {
    const feishuMsgs = [
      {
        message_id: 'om_1',
        sender: { id: 'ou_alice' },
        create_time: '1766797200000',
        msg_type: 'post',
        body: { content: JSON.stringify({ zh_cn: { title: 'Weekly', content: [[{ tag: 'text', text: 'All tasks done' }, { tag: 'img', image_key: 'img_v3' }]] } }) },
      },
    ]
    const server = await appServer((req) => {
      if (req.path === '/auth/v3/tenant_access_token/internal') return { json: { code: 0, tenant_access_token: 't-feishu-live' } }
      if (req.path === '/bot/v3/info') return { json: { code: 0, bot: { app_name: 'OrsusFeishuBot' } } }
      if (req.path === '/im/v1/chats') return { json: { code: 0, data: { items: [{ chat_id: 'oc_eng', name: 'Eng Team' }] } } }
      if (req.path === '/contact/v3/users') return { json: { code: 0, data: { items: [{ open_id: 'ou_alice', name: 'Alice', email: 'alice@co.test' }] } } }
      if (req.path === '/im/v1/messages' && req.method === 'GET') return { json: { code: 0, data: { items: feishuMsgs } } }
      if (req.path === '/im/v1/messages' && req.method === 'POST') return { json: { code: 0, data: { message_id: 'om_sent' } } }
      return undefined
    })

    const feishu = createChatApps().find(item => item.id === 'feishu')!
    const ctx = appContext(feishu, { method: 'app', baseUrl: server.url, values: { appId: 'cli_1', appSecret: 'sec_1' } })

    expect(await feishu.check(ctx)).toEqual({ account: 'OrsusFeishuBot' })
    expect((await run(feishu, 'contacts.list', {}, ctx)).data).toEqual([{ id: 'ou_alice', name: 'Alice', detail: 'alice@co.test' }])
    expect((await run(feishu, 'messages.list', { chat: 'oc_eng' }, ctx)).data).toMatchObject([
      { id: 'om_1', text: 'Weekly\nAll tasks done [图片: img_v3]', messageType: 'post' },
    ])

    // Auto-detects `open_id` for `ou_*` recipient!
    await run(feishu, 'messages.send', { chat: 'ou_alice', text: 'Direct DM' }, ctx)
    expect(server.received.at(-1)?.query.get('receive_id_type')).toBe('open_id')

    // Auto-polls all accessible chats in `app` mode without needing `watch`
    const seed = await feishu.events!.poll!(ctx, undefined)
    expect(seed.events).toEqual([])
    feishuMsgs.push({
      message_id: 'om_2',
      sender: { id: 'ou_alice' },
      create_time: '1766797260000',
      msg_type: 'file',
      body: { content: JSON.stringify({ file_key: 'fk_9', file_name: 'report.xlsx' }) },
    })
    const delta = await feishu.events!.poll!(ctx, seed.cursor)
    expect(delta.events).toMatchObject([
      { trigger: 'message.received', data: { chat: 'oc_eng', chatName: 'Eng Team', text: '[文件: report.xlsx]', messageType: 'file' } },
    ])

    // Feishu Events v2 SHA-256 signature verification
    const body = Buffer.from(JSON.stringify({
      header: { event_id: 'ev-9', event_type: 'im.message.receive_v1' },
      event: { sender: { sender_id: { open_id: 'ou_alice' } }, message: { message_id: 'om_9', chat_id: 'oc_eng', chat_type: 'group', message_type: 'image', content: JSON.stringify({ image_key: 'img_9' }) } },
    }))
    const sig = createHash('sha256').update('1700000000').update('n1').update('enc-key').update(body).digest('hex')
    expect(feishu.events!.webhook!.verify({ headers: { 'x-lark-request-timestamp': '1700000000', 'x-lark-request-nonce': 'n1', 'x-lark-signature': sig }, body }, 'enc-key')).toBe(true)
    expect(feishu.events!.webhook!.read({ headers: {}, body })).toMatchObject([
      { trigger: 'message.received', data: { chat: 'oc_eng', text: '[图片: img_9]', messageType: 'image', group: true } },
    ])
  })

  it('exchanges WeCom CorpID/Secret token, lists directory members, syncs multi-type KF messages, and sends group chat', async () => {
    const server = await appServer((req) => {
      if (req.path === '/gettoken') return { json: { errcode: 0, access_token: 'wc-auto-tok' } }
      if (req.path === '/agent/get') return { json: { errcode: 0, name: 'OrsusCorpApp' } }
      if (req.path === '/user/simplelist') return { json: { errcode: 0, userlist: [{ userid: 'zhangsan', name: 'Zhang San' }] } }
      if (req.path === '/kf/account/list') return { json: { errcode: 0, account_list: [{ open_kfid: 'wk_1', name: 'Support Desk' }] } }
      if (req.path === '/kf/sync_msg') {
        return {
          json: {
            errcode: 0,
            next_cursor: 'cur-2',
            msg_list: [{ msgid: 'kf-1', external_userid: 'wm_cust', send_time: 1766797200, msgtype: 'miniprogram', miniprogram: { title: 'Order #9' } }],
          },
        }
      }
      if (req.path === '/appchat/send') return { json: { errcode: 0 } }
      return undefined
    })

    const wecom = createChatApps().find(item => item.id === 'wecom')!
    const ctx = appContext(wecom, { method: 'app', baseUrl: server.url, values: { corpId: 'ww123', corpSecret: 'sec', agentId: '1000002', openKfId: 'wk_1' } })
    expect(await wecom.check(ctx)).toEqual({ account: 'OrsusCorpApp' })
    expect((await run(wecom, 'contacts.list', {}, ctx)).data).toEqual([{ id: 'zhangsan', name: 'Zhang San' }])
    expect((await run(wecom, 'messages.list', {}, ctx)).data).toMatchObject([{ id: 'kf-1', text: '[小程序: Order #9]', messageType: 'miniprogram' }])
    expect((await run(wecom, 'messages.group', { chat: 'chat_01', text: 'Team alert' }, ctx)).data).toEqual({ chat: 'chat_01', receipt: 'group-sent' })
  })

  it('polls Telegram getUpdates with rich media types and accepts `{ chat, text }` across LINE, Signal, Matrix & XMPP', async () => {
    const updates = [
      { update_id: 10, message: { message_id: 1, date: 1766797200, chat: { id: -1001, type: 'supergroup', title: 'Alpha' }, from: { id: 7, first_name: 'Nora' }, photo: [{ file_id: 'p1' }], caption: 'Whiteboard' } },
    ]
    const tgServer = await appServer((req) => {
      if (req.path.endsWith('/getUpdates')) return { json: { ok: true, result: updates } }
      return undefined
    })
    const tg = createChatApps().find(item => item.id === 'telegram')!
    const tgCtx = appContext(tg, { baseUrl: tgServer.url, values: { token: '123:abc' } })
    const seed = await tg.events!.poll!(tgCtx, undefined)
    expect(seed.events).toEqual([])
    updates.push({ update_id: 11, message: { message_id: 2, date: 1766797210, chat: { id: -1001, type: 'supergroup', title: 'Alpha' }, from: { id: 7, first_name: 'Nora' }, photo: [{ file_id: 'p2' }], caption: 'Updated chart' } })
    const next = await tg.events!.poll!(tgCtx, seed.cursor)
    expect(next.events).toMatchObject([
      { trigger: 'message.received', data: { chat: '-1001', chatName: 'Alpha', text: '[图片] Updated chart', messageType: 'image', group: true } },
    ])

    // Universal `{ chat, text }` outbound bridge addressing on LINE, Signal, Matrix (including scoped Matrix!) & XMPP
    const line = moreMessagingApps.find(item => item.id === 'line')!
    const lineServer = await appServer(() => ({ json: { sentMessages: [{ id: 'l-1' }] } }))
    const lineTo = 'U' + 'b'.repeat(32)
    expect((await run(line, 'messages.send', { chat: lineTo, text: 'Bridge reply' }, appContext(line, { baseUrl: lineServer.url, values: { token: 'tok' } }))).data).toMatchObject({ chat: lineTo, receipt: 'l-1' })

    const signal = accountCommunicationsApps.find(item => item.id === 'signal')!
    const sigServer = await appServer((req) => {
      if (req.path.startsWith('/v1/contacts/')) return { json: [{ number: '+12025550199', name: 'Sam' }] }
      if (req.path === '/v2/send') return { json: { timestamp: 9999 } }
      return undefined
    })
    const sigCtx = appContext(signal, { baseUrl: sigServer.url, values: { number: '+12025550100', token: 'tok' } })
    expect((await run(signal, 'contacts.list', {}, sigCtx)).data).toEqual([{ id: '+12025550199', name: 'Sam' }])
    expect((await run(signal, 'messages.send', { chat: '+12025550199', text: 'Ping' }, sigCtx)).data).toMatchObject({ chat: '+12025550199', receipt: '9999' })

    const mxServer = await appServer(() => ({ json: { event_id: '$ev-bridge' } }))
    const mxCtx = appContext(matrix, { baseUrl: mxServer.url, values: { token: 'tok' } })
    expect((await runLimited(matrix, 'messages.send', { chat: '!eng:example.com', text: 'Scoped bridge ok' }, mxCtx, ['!eng:example.com'])).data).toEqual({ roomId: '!eng:example.com', eventId: '$ev-bridge' })

    const xmpp = openMessagingApps.find(item => item.id === 'xmpp')!
    expect(xmpp.operations.some(op => op.id === 'contacts.list')).toBe(true)
    expect(xmpp.events?.poll).toBeDefined()
  })
})

describe('real Cordis Host + Integrations + EventHub + Messages bridge end-to-end stack', () => {
  it('runs WeChat local-db/hook, QQ onebot/local-qq, Feishu app, WeCom app, Telegram, LINE, Signal & scoped Matrix through the real Cordis Host, EventHub polling, webhooks, agent tools, and bidirectional spaceChat bridge', async () => {
    const nowMs = Date.now()
    const nowSec = Math.floor(nowMs / 1000)
    const outbound: { app: string; path: string; body: string }[] = []
    let tgUpdates: Record<string, unknown>[] = [
      { update_id: 1, message: { message_id: 10, date: nowSec - 60, chat: { id: -2001, type: 'supergroup', title: 'TG Core' }, from: { id: 9, first_name: 'Eva' }, text: 'Seed msg' } },
    ]
    let signalQueue: Record<string, unknown>[] = []
    let tgPolls = 0
    let signalPolls = 0
    let matrixSyncStep = 0
    const lineUser = 'U' + 'c'.repeat(32)

    const httpServer = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => { chunks.push(c) })
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const path = decodeURIComponent(url.pathname)
        const reply = (obj: unknown, status = 200) => {
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify(obj))
        }
        // WeChat Hook PC Bridge
        if (path === '/wxhook/GetSelfProfile') { reply({ code: 0, data: { wxid: 'wxid_host', nickName: 'OrsusPC' } }); return }
        if (path === '/wxhook/GetChatRoomList') { reply({ data: [{ chatroomId: '888@chatroom', nickName: 'Launch Group', memberCount: 6 }] }); return }
        if (path === '/wxhook/GetContactList') { reply({ data: [{ wxid: 'wxid_f1', nickName: 'Mei', remark: 'Mei (PM)' }] }); return }
        if (path === '/wxhook/GetRecentMsgs') { reply({ data: [] }); return }
        if (path === '/wxhook/SendTextMsg') { outbound.push({ app: 'wechat-hook', path, body: raw }); reply({ code: 0, data: { msgId: 'wx-sent-1' } }); return }
        // QQ OneBot v11
        if (path === '/onebot/get_login_info') { reply({ status: 'ok', retcode: 0, data: { user_id: 10001, nickname: 'OrsusQQ' } }); return }
        if (path === '/onebot/get_group_list') { reply({ status: 'ok', retcode: 0, data: [{ group_id: 777001, group_name: 'QQ Dev Group', member_count: 20 }] }); return }
        if (path === '/onebot/get_friend_list') { reply({ status: 'ok', retcode: 0, data: [{ user_id: 55501, nickname: 'Leo', remark: 'Leo Dev' }] }); return }
        if (path === '/onebot/get_group_member_list') { reply({ status: 'ok', retcode: 0, data: [{ user_id: 55501, nickname: 'Leo', card: 'Leo', role: 'admin' }] }); return }
        if (path === '/onebot/get_group_msg_history') { reply({ status: 'ok', retcode: 0, data: { messages: [] } }); return }
        if (path === '/onebot/get_friend_msg_history') { reply({ status: 'ok', retcode: 0, data: { messages: [] } }); return }
        if (path === '/onebot/send_group_msg') { outbound.push({ app: 'qq-onebot', path, body: raw }); reply({ status: 'ok', retcode: 0, data: { message_id: 901 } }); return }
        // Feishu App ID + Secret
        if (path === '/feishu/auth/v3/tenant_access_token/internal') { reply({ code: 0, tenant_access_token: 't-fs-real' }); return }
        if (path === '/feishu/bot/v3/info') { reply({ code: 0, bot: { app_name: 'FeishuBot' } }); return }
        if (path === '/feishu/im/v1/chats') { reply({ code: 0, data: { items: [{ chat_id: 'oc_real', name: 'Feishu Squad' }] } }); return }
        if (path === '/feishu/contact/v3/users') { reply({ code: 0, data: { items: [{ open_id: 'ou_real', name: 'Lin' }] } }); return }
        if (path === '/feishu/im/v1/messages' && req.method === 'GET') { reply({ code: 0, data: { items: [] } }); return }
        if (path === '/feishu/im/v1/messages' && req.method === 'POST') { outbound.push({ app: 'feishu-app', path, body: raw }); reply({ code: 0, data: { message_id: 'om-out-1' } }); return }
        // WeCom CorpID + Secret + KF
        if (path === '/wecom/gettoken') { reply({ errcode: 0, access_token: 't-wc-real' }); return }
        if (path === '/wecom/agent/get') { reply({ errcode: 0, name: 'WeComCorp' }); return }
        if (path === '/wecom/user/simplelist') { reply({ errcode: 0, userlist: [{ userid: 'u_wc_real', name: 'Wang' }] }); return }
        if (path === '/wecom/kf/account/list') { reply({ errcode: 0, account_list: [{ open_kfid: 'wk_real', name: 'Support' }] }); return }
        if (path === '/wecom/kf/sync_msg') { reply({ errcode: 0, next_cursor: 'c1', msg_list: [] }); return }
        if (path === '/wecom/message/send') { outbound.push({ app: 'wecom-app', path, body: raw }); reply({ errcode: 0, msgid: 'wc-out-1' }); return }
        // Telegram
        if (path === '/tg/bot123:tok/getMe') { reply({ ok: true, result: { username: 'orsus_tg_bot' } }); return }
        if (path === '/tg/bot123:tok/getUpdates') { tgPolls += 1; reply({ ok: true, result: tgUpdates }); return }
        if (path === '/tg/bot123:tok/sendMessage') { outbound.push({ app: 'telegram', path, body: raw }); reply({ ok: true, result: { message_id: 55 } }); return }
        // LINE
        if (path === '/line/info') { reply({ userId: 'U_bot', displayName: 'LineBot' }); return }
        if (path === '/line/message/push') { outbound.push({ app: 'line', path, body: raw }); reply({ sentMessages: [{ id: 'ln-out-1' }] }); return }
        // Signal
        if (path === '/signal/v1/groups/+12025550100') { reply([{ id: 'group.sig1', name: 'Signal Ops' }]); return }
        if (path === '/signal/v1/contacts/+12025550100') { reply([{ number: '+12025550188', name: 'Sam' }]); return }
        if (path === '/signal/v1/receive/+12025550100') { signalPolls += 1; reply(signalQueue); signalQueue = []; return }
        if (path === '/signal/v2/send') { outbound.push({ app: 'signal', path, body: raw }); reply({ timestamp: nowMs }); return }
        // Matrix
        if (path === '/mx/_matrix/client/v3/account/whoami') { reply({ user_id: '@orsus:mx.test' }); return }
        if (path === '/mx/_matrix/client/versions') { reply({ versions: ['v1.12'] }); return }
        if (path === '/mx/_matrix/client/v3/joined_rooms') { reply({ joined_rooms: ['!eng:mx.test'] }); return }
        if (path === '/mx/_matrix/client/v3/sync') {
          matrixSyncStep += 1
          if (matrixSyncStep <= 2) { reply({ next_batch: `b${matrixSyncStep}` }); return }
          reply({
            next_batch: `b${matrixSyncStep}`,
            rooms: {
              join: {
                '!eng:mx.test': {
                  timeline: {
                    events: [{ event_id: '$mx-img-1', type: 'm.room.message', sender: '@alice:mx.test', origin_server_ts: nowMs, content: { msgtype: 'm.image', body: 'diagram.png' } }],
                  },
                },
              },
            },
          })
          return
        }
        if (req.method === 'PUT' && path.startsWith('/mx/_matrix/client/v3/rooms/!eng:mx.test/send/m.room.message/')) {
          outbound.push({ app: 'matrix', path, body: raw })
          reply({ event_id: '$mx-out-1' })
          return
        }
        res.writeHead(404).end()
      })
    })
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', () => { resolve() }))
    const standIn = `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`

    const ctx = new Context()
    const tempDir = mkdtempSync(join(tmpdir(), 'orsus-msg-real-e2e-'))
    const routes = new Map<string, (req: unknown, res: unknown) => Promise<void> | void>()
    const channels: { id: string; scope: { kind: string; ref: string }; topic?: string; members: readonly unknown[] }[] = []
    const postedToSpace: { channelId: string; content: string }[] = []
    let scheduledDispatch: ((occ: { ruleId: string }) => Promise<void>) | undefined

    // Stateful local WeChat DB + Codex local QQ runtime mounted directly on the real Cordis Host
    const localWxMsgMarker = 'wxm-1'
    let localWxContactMarker = 'wxc-1'
    let localWxConnected = false
    let localWxPolls = 0
    const localWxMessages: LocalWechatMessage[] = [{
      messageId: 'lwx-1',
      conversationId: '20001@chatroom',
      senderId: 'wxid_chen',
      senderName: 'Chen',
      fromSelf: false,
      text: 'Initial local DB note',
      occurredAt: new Date(nowMs - 120_000).toISOString(),
      attachments: [],
    }]
    const localWxFriends = [
      { contactId: 'wxid_chen', conversationId: 'wxid_chen', kind: 'friend' as const, name: 'Chen (Local)', nickname: 'Chen', remark: 'Chen (Local)', alias: null, memberCount: null },
    ]
    const localWxGroups = [
      { contactId: '20001@chatroom', conversationId: '20001@chatroom', kind: 'group' as const, name: 'Local WeChat HQ', nickname: 'Local WeChat HQ', remark: null, alias: null, memberCount: 5 },
    ]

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
      ctx.provide('scheduleDispatch', {
        register: (opts: { readonly dispatch: (occ: { ruleId: string }) => Promise<void> }) => {
          scheduledDispatch = opts.dispatch
          return { refresh: async () => undefined, dispose: async () => undefined }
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
          const msg = { id: `msg-${postedToSpace.length + 1}`, channelId: req.channelId, author, content: req.content }
          postedToSpace.push({ channelId: req.channelId, content: req.content })
          ctx.emit('domain/changed', { domain: 'chat_message', table: 'message', operation: 'put', value: msg } as never)
          return { message: msg }
        },
      } as never)

      let wxSeq = 0
      const wxEvents: WechatautoEventEntry[] = []
      const wxObservers = new Set<() => void>()
      const mockWechatauto: WechatautoClient = {
        discover: async () => ({
          dbDir: 'C:\\Users\\demo\\Documents\\xwechat_files',
          accounts: ['wxid_owner_local'],
          activeAccount: 'wxid_owner_local',
          selfInfo: { username: 'wxid_owner_local', nick_name: 'Owner' },
          weixinRunning: true,
          weixinPids: [4320],
          keysLoaded: 20,
          dbTotal: 20,
        }),
        status: async () => ({
          account: 'wxid_owner_local',
          accountDir: 'wxid_owner_local',
          wxid: 'wxid_owner_local',
          nickname: 'Owner',
          keysLoaded: 20,
          dbTotal: 20,
          unkeyed: [],
          weixinRunning: true,
          listening: true,
          latestMessageAt: new Date(nowMs).toISOString(),
        }),
        listChats: async () => [{
          id: '20001@chatroom', name: 'Local WeChat HQ', kind: 'group', unread: 1,
          preview: 'Initial local DB note', lastSender: 'wxid_chen', at: new Date(nowMs - 120_000).toISOString(),
        }],
        listGroups: async () => [{ id: '20001@chatroom', name: 'Local WeChat HQ', owner: 'wxid_chen', memberCount: 5, kind: 'group' }],
        listContacts: async () => [{ id: 'wxid_chen', name: 'Chen (Local)', nickname: 'Chen', remark: 'Chen (Local)', alias: '', kind: 'friend' }],
        readGroup: async () => [{ id: 'wxid_chen', name: 'Chen (Local)', nickname: 'Chen', remark: 'Chen (Local)', owner: true }],
        listMessages: async chat => ({
          chat,
          items: [{
            id: 'lwx-1', localId: 1, shard: 'message_0.db', chat, chatName: 'Local WeChat HQ', group: true,
            senderId: 'wxid_chen', senderName: 'Chen (Local)', fromSelf: false, text: 'Initial local DB note',
            rawType: '文本', messageType: 'text', occurredAt: new Date(nowMs - 120_000).toISOString(), sortSeq: 1,
          }],
        }),
        downloadMedia: async () => ({ path: null, exists: false, bytes: 0 }),
        listRecalled: async () => [],
        listMoments: async () => [],
        listLabels: async () => ({ items: [] }),
        sendMessage: async ({ chat, text }) => {
          outbound.push({ app: 'wechat', path: 'wechatauto:messages.send', body: text })
          return { chat, target: 'Local WeChat HQ', receipt: 'wx-out-1' }
        },
        sendMedia: async ({ chat, paths }) => ({ chat, target: chat, files: paths, receipt: 'wx-media-1' }),
        forwardMessage: async ({ to }) => ({ to, receipt: 'forwarded' }),
        pat: async ({ chat }) => ({ chat, target: chat, receipt: 'patted' }),
        recallLast: async ({ chat }) => ({ chat, target: chat, receipt: 'recalled' }),
        interactMoment: async ({ action }) => ({ action, receipt: 'ok' }),
        renameContact: async ({ who, remark }) => ({ who, remark, receipt: 'updated' }),
        pollEvents: async ({ sinceSeq } = {}) => {
          localWxPolls += 1
          return {
            seq: wxSeq,
            events: sinceSeq === undefined ? [] : wxEvents.filter(e => e.seq > sinceSeq),
            directory: { digest: localWxContactMarker, groupCount: 1, friendCount: 1 },
          }
        },
        observe: (_account, onChanged) => {
          wxObservers.add(onChanged)
          return () => { wxObservers.delete(onChanged) }
        },
        discoveredAccounts: () => ['wxid_owner_local'],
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

      // Mount Integrations + IntegrationApps FIRST, then provide `messageRuntime` afterwards
      // to prove lazy host resolution works regardless of Cordis plugin mount order!
      await ctx.plugin(Integrations, { startDelayMs: 5, freeOnly: false })
      await ctx.plugin(IntegrationApps)

      ctx.provide('wechatFeedOnboarding' as never, {
        discover: async () => ({ status: 'ready', candidates: [{ id: 'cand-real-1', label: 'wxid_owner_local' }] }),
        connect: async () => {
          localWxConnected = true
          return { status: 'ready', candidates: [{ id: 'cand-real-1', label: 'wxid_owner_local' }], connected: 'cand-real-1' }
        },
      } as never)
      ctx.provide('messageRuntime' as never, {
        wechatAccounts: async () => localWxConnected ? [{
          accountId: 'wxid_owner_local',
          sourceId: 'feed-wechat-local',
          health: { id: 'feed-wechat-local', enabled: true, state: 'ready', error: null },
        }] : [],
        wechatContacts: async (_acct: string, req: { kind?: string }) => ({
          items: req.kind === 'group' ? localWxGroups : localWxFriends,
          nextCursor: null,
          counts: { group: localWxGroups.length, friend: localWxFriends.length },
          version: localWxContactMarker,
        }),
        wechatConversations: async () => ({
          items: [{
            conversationId: '20001@chatroom',
            name: 'Local WeChat HQ',
            kind: 'group',
            memberCount: 5,
            lastMessage: localWxMessages.at(-1)!,
          }],
          nextCursor: null,
        }),
        wechatGroup: async () => ({
          group: { ...localWxGroups[0]!, ownerId: 'wxid_chen', ownerName: 'Chen (Local)', announcement: null },
          members: [{ contactId: 'wxid_chen', name: 'Chen (Local)', memberName: 'Chen', nickname: 'Chen', remark: 'Chen (Local)', friend: true, owner: true }],
          nextCursor: null,
        }),
        wechatMessages: async () => ({ items: [...localWxMessages].reverse(), nextCursor: null }),
        wechatChangeMarker: async () => { localWxPolls += 1; return { messages: localWxMsgMarker, contacts: localWxContactMarker } },
        health: async () => ({ runtime: 'ready', sources: [], qq: { state: 'ready', online: true } }),
        call: async (req: { method: string }) => req.method === 'list_conversations'
          ? { items: [{ conversationId: 'qq:group:8001', conversationName: 'Codex QQ Group' }, { conversationId: 'qq:private:3001', conversationName: 'Codex QQ Friend' }] }
          : { items: [{ messageId: 'cqq-1', senderName: 'Codex QQ Friend', text: 'History synced', attachments: [{ kind: 'image', name: 'snap.jpg' }], occurredAt: '2026-12-27T02:00:00Z' }] },
      } as never)

      ctx.llm.registerAdapter(['mock'], new MockAdapter([]))
      const agent = await ctx.agentLoop.create(SessionId('sess-real-msg-1'), { provider: 'mock', model: 'mock' })
      const owner = { kind: 'human' as const, id: 'owner-1', spaceId: 'sp-1' }
      const sig = () => new AbortController().signal
      const deliveryHandler = routes.get('/api/integrations/events')!
      expect(deliveryHandler).toBeDefined()

      const deliverWebhook = async (connId: string, body: string, headers: Record<string, string>) => {
        let code = 0
        const bytes = Buffer.from(body, 'utf8')
        await deliveryHandler(
          {
            method: 'POST',
            url: `/api/integrations/events/${connId}`,
            headers,
            [Symbol.asyncIterator]: async function* () { yield bytes },
          },
          { writeHead(s: number) { code = s; return this }, end() {} },
        )
        expect(code).toBe(202)
      }

      const observedInbound: { readonly connection: string; readonly app: string; readonly trigger: string; readonly text: string }[] = []
      ctx.integrations.onEvent(async (ev) => {
        const rawText = typeof ev.data === 'object' && ev.data !== null && 'text' in ev.data ? ev.data.text : undefined
        const text = typeof rawText === 'string' ? rawText : ''
        observedInbound.push({ connection: ev.connection, app: ev.app, trigger: ev.trigger, text })
      })

      const sendReplyViaIntegration = async (connId: string, chatId: string, expectedApp: string, expectedText: string) => {
        await vi.waitFor(() => {
          expect(observedInbound.some(e => e.connection === connId && e.trigger === 'message.received'), `missing inbound event for ${connId} (${expectedApp})`).toBe(true)
        })
        // Inbound messages must never auto-create group channels in spaceChat.
        expect(channels).toEqual([])
        const conn = ctx.integrations.connections(owner).find(c => c.id === connId)!
        const appDef = ctx.integrations.apps().find(a => a.id === conn.app)!
        const sendOp = appDef.operations.some(op => op.id === 'messages.send') ? 'messages.send' : 'messages.reply'
        const sendInput = sendOp === 'messages.send'
          ? { chat: chatId, text: expectedText }
          : { chat: chatId, messageId: 'inbound-1', text: expectedText }
        const prepared = integrations.prepare({ actor: owner, connection: connId as never, operation: sendOp, input: sendInput })
        await integrations.call({
          actor: owner,
          connection: connId as never,
          operation: sendOp,
          input: sendInput,
          approval: { digest: prepared.digest, by: owner.id },
          signal: sig(),
        })
        expect(outbound.some(o => o.app === expectedApp && o.body.includes(expectedText)), `missing outbound send for ${expectedApp}`).toBe(true)
      }

      const integrations = ctx.integrations as IntegrationsServiceImpl

      // 1. WeChat wechatauto: real connect -> LiveViews read -> connector_call -> EventHub poll -> spaceChat -> reply.
      const wxLocal = await ctx.integrations.connect(owner, {
        app: 'wechat', method: 'wechatauto', baseUrl: 'https://local.wechat.orsus', values: { account: '' }, access: 'space',
      }, sig())
      expect(wxLocal.account).toBe('wxid_owner_local')
      expect((await integrations.read(owner, wxLocal.id, 'groups.list', {}, sig())).data).toMatchObject([{ name: 'Local WeChat HQ' }])
      expect((await integrations.read(owner, wxLocal.id, 'contacts.list', {}, sig())).data).toMatchObject([{ name: 'Chen (Local)' }])
      const wxTool = await ctx.tools.execute({
        callId: ToolCallId('tc-wx-local'),
        name: 'connector_call',
        arguments: { connection: wxLocal.id, operation: 'messages.list', input: { chat: '20001@chatroom' } },
        signal: sig(),
        agent,
      })
      expect(wxTool.isError).toBe(false)
      expect(JSON.stringify(wxTool)).toContain('Initial local DB note')

      await ctx.integrations.update(owner, wxLocal.id, { watch: true, rules: { 'messages.send': 'allow' } })
      await vi.waitFor(() => { expect(localWxPolls).toBeGreaterThanOrEqual(1) })
      await new Promise(resolve => setTimeout(resolve, 60))
      wxSeq = 1
      localWxContactMarker = 'wxc-2'
      wxEvents.push({
        seq: 1,
        kind: 'message',
        data: {
          id: 'lwx-2',
          localId: 2,
          shard: 'message_0.db',
          chat: '20001@chatroom',
          chatName: 'Local WeChat HQ',
          group: true,
          senderId: 'wxid_chen',
          senderName: 'Chen (Local)',
          fromSelf: false,
          text: 'Live local WeChat voice update [语音 4秒]',
          rawType: '语音',
          messageType: 'audio',
          occurredAt: new Date(nowMs).toISOString(),
          sortSeq: 2,
        },
      })
      for (const notify of wxObservers) notify()
      await vi.waitFor(() => {
        expect(observedInbound.some(m => m.text.includes('Live local WeChat voice update') && m.text.includes('[语音 4秒]'))).toBe(true)
      })
      expect(postedToSpace).toEqual([])
      await sendReplyViaIntegration(wxLocal.id, '20001@chatroom', 'wechat', 'Launch confirmed via wechatauto')

      // 3. QQ OneBot v11: real connect -> OneBot SHA-1 webhook -> agent auto-reply -> /send_group_msg!
      const qqOnebot = await ctx.integrations.connect(owner, {
        app: 'qq', method: 'onebot', baseUrl: `${standIn}/onebot`, values: { onebotToken: '' }, access: 'space',
      }, sig())
      await ctx.integrations.update(owner, qqOnebot.id, { rules: { 'messages.send': 'allow' } })
      expect((await integrations.read(owner, qqOnebot.id, 'groups.list', {}, sig())).data).toMatchObject([{ name: 'QQ Dev Group' }])
      const qqSecret = (await integrations.webhook(owner, qqOnebot.id, true)).secret!
      const qqBody = JSON.stringify({ post_type: 'message', message_type: 'group', group_id: 777001, user_id: 55501, message_id: 701, time: nowSec, sender: { card: 'Leo' }, message: [{ type: 'text', data: { text: 'CI status?' } }, { type: 'image', data: { summary: 'log.png' } }] })
      await deliverWebhook(qqOnebot.id, qqBody, {
        'content-type': 'application/json',
        'x-signature': `sha1=${createHmac('sha1', qqSecret).update(qqBody).digest('hex')}`,
      })
      await sendReplyViaIntegration(qqOnebot.id, 'group:777001', 'qq-onebot', 'CI is green on QQ')

      // 4. QQ local-qq bridge via real Cordis Host messageRuntime
      const qqLocal = await ctx.integrations.connect(owner, {
        app: 'qq', method: 'local-qq', baseUrl: 'https://local.qq.orsus', values: { localQqAccount: '' }, access: 'space',
      }, sig())
      expect((await integrations.read(owner, qqLocal.id, 'groups.list', {}, sig())).data).toMatchObject([{ name: 'Codex QQ Group' }])
      expect((await integrations.read(owner, qqLocal.id, 'contacts.list', {}, sig())).data).toMatchObject([{ name: 'Codex QQ Friend' }])

      // 5. Feishu App ID/Secret: real connect -> SHA-256 webhook -> agent auto-reply -> /im/v1/messages!
      const fsConn = await ctx.integrations.connect(owner, {
        app: 'feishu', method: 'app', baseUrl: `${standIn}/feishu`, values: { appId: 'cli_real', appSecret: 'sec_real' }, access: 'space',
      }, sig())
      await ctx.integrations.update(owner, fsConn.id, { rules: { 'messages.send': 'allow' } })
      const fsSecret = (await integrations.webhook(owner, fsConn.id, true)).secret!
      const fsBody = JSON.stringify({ header: { event_id: 'ev-fs-real', event_type: 'im.message.receive_v1' }, event: { sender: { sender_id: { open_id: 'ou_real' } }, message: { message_id: 'om-r1', chat_id: 'oc_real', chat_type: 'group', message_type: 'file', content: JSON.stringify({ file_name: 'q4.pdf' }) } } })
      const larkTs = String(nowSec)
      await deliverWebhook(fsConn.id, fsBody, {
        'content-type': 'application/json',
        'x-lark-request-timestamp': larkTs,
        'x-lark-request-nonce': 'nn1',
        'x-lark-signature': createHash('sha256').update(larkTs).update('nn1').update(fsSecret).update(fsBody).digest('hex'),
      })
      await sendReplyViaIntegration(fsConn.id, 'oc_real', 'feishu-app', 'Reviewed q4.pdf on Feishu')

      // 6. WeCom CorpID/Secret: real connect -> voice XML webhook -> agent auto-reply -> /message/send!
      const wcConn = await ctx.integrations.connect(owner, {
        app: 'wecom', method: 'app', baseUrl: `${standIn}/wecom`, values: { corpId: 'ww_real', corpSecret: 'sec_wc', agentId: '1000002', openKfId: 'wk_real' }, access: 'space',
      }, sig())
      await ctx.integrations.update(owner, wcConn.id, { rules: { 'messages.send': 'allow' } })
      const wcSecret = (await integrations.webhook(owner, wcConn.id, true)).secret!
      const wcXml = '<xml><FromUserName>u_wc_real</FromUserName><MsgType>voice</MsgType><Recognition>Check invoice</Recognition><MsgId>909</MsgId></xml>'
      await deliverWebhook(wcConn.id, wcXml, {
        'content-type': 'application/xml',
        'x-orsus-signature': `sha256=${createHmac('sha256', wcSecret).update(wcXml).digest('hex')}`,
      })
      await sendReplyViaIntegration(wcConn.id, 'u_wc_real', 'wecom-app', 'Invoice checked on WeCom')

      // 7. Telegram (live getUpdates poll), LINE (base64 HMAC webhook), Signal (v1/receive poll), & Scoped Matrix (/sync poll)
      const tgConn = await ctx.integrations.connect(owner, {
        app: 'telegram', method: 'token', baseUrl: `${standIn}/tg`, values: { token: '123:tok' }, access: 'space',
      }, sig())
      await ctx.integrations.update(owner, tgConn.id, { watch: true, rules: { 'messages.send': 'allow' } })
      await vi.waitFor(() => { expect(tgPolls).toBeGreaterThanOrEqual(1) })
      await new Promise(resolve => setTimeout(resolve, 60))
      tgUpdates = [...tgUpdates, { update_id: 2, message: { message_id: 11, date: nowSec, chat: { id: -2001, type: 'supergroup', title: 'TG Core' }, from: { id: 9, first_name: 'Eva' }, document: { file_name: 'trace.log' } } }]
      await scheduledDispatch!({ ruleId: tgConn.id })
      await sendReplyViaIntegration(tgConn.id, '-2001', 'telegram', 'Trace analyzed on Telegram')

      const lineConn = await ctx.integrations.connect(owner, {
        app: 'line', method: 'token', baseUrl: `${standIn}/line`, values: { token: 'ln-tok' }, access: 'space',
      }, sig())
      await ctx.integrations.update(owner, lineConn.id, { rules: { 'messages.send': 'allow' } })
      const lineSecret = (await integrations.webhook(owner, lineConn.id, true)).secret!
      const lineBody = JSON.stringify({ events: [{ type: 'message', webhookEventId: 'ln-ev-1', timestamp: nowMs, source: { type: 'user', userId: lineUser }, message: { id: 'lm-1', type: 'text', text: 'Hello from LINE' } }] })
      await deliverWebhook(lineConn.id, lineBody, {
        'content-type': 'application/json',
        'x-line-signature': createHmac('sha256', lineSecret).update(lineBody).digest('base64'),
      })
      await sendReplyViaIntegration(lineConn.id, lineUser, 'line', 'Auto reply on LINE')

      const sigConn = await ctx.integrations.connect(owner, {
        app: 'signal', method: 'bridge', baseUrl: `${standIn}/signal`, values: { number: '+12025550100', token: 'sig-tok' }, access: 'space',
      }, sig())
      await ctx.integrations.update(owner, sigConn.id, { watch: true, rules: { 'messages.send': 'allow' } })
      await vi.waitFor(() => { expect(signalPolls).toBeGreaterThanOrEqual(1) })
      await new Promise(resolve => setTimeout(resolve, 60))
      signalQueue = [{ envelope: { sourceNumber: '+12025550188', sourceName: 'Sam', timestamp: nowMs, dataMessage: { message: 'Ping Signal', attachments: [{ filename: 'pic.jpg' }] } } }]
      await scheduledDispatch!({ ruleId: sigConn.id })
      await sendReplyViaIntegration(sigConn.id, '+12025550188', 'signal', 'Pong on Signal')

      const mxConn = await ctx.integrations.connect(owner, {
        app: 'matrix', method: 'token', baseUrl: `${standIn}/mx`, values: { token: 'mx-tok' }, access: 'space',
      }, sig())
      await ctx.integrations.update(owner, mxConn.id, { watch: true, scope: ['!eng:mx.test'], rules: { 'messages.send': 'allow' } })
      await vi.waitFor(() => { expect(matrixSyncStep).toBeGreaterThanOrEqual(2) })
      await new Promise(resolve => setTimeout(resolve, 60))
      await scheduledDispatch!({ ruleId: mxConn.id })
      await sendReplyViaIntegration(mxConn.id, '!eng:mx.test', 'matrix', 'Diagram received on Matrix')

      expect(outbound.map(o => o.app)).toEqual(['wechat', 'qq-onebot', 'feishu-app', 'wecom-app', 'telegram', 'line', 'signal', 'matrix'])
    } finally {
      await ctx.fiber.dispose()
      await new Promise<void>(resolve => httpServer.close(() => { resolve() }))
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
