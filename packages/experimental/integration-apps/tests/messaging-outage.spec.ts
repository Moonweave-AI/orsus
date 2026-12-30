/** A chat bridge that is away, or a computer with several accounts, must not make agents answer old or foreign messages. */
import { describe, expect, it } from 'vitest'
import { createChatApps } from '../src/apps/chat-services.ts'
import { resolveLocalWechatAccount, type LocalMessageHost, type LocalWechatAccount } from '../src/apps/local-message-bridge.ts'
import type { WechatautoClient, WechatautoEventEntry } from '../src/apps/wechatauto-bridge.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const app = (id: string) => createChatApps().find(item => item.id === id)!

describe('WeChat wechatauto worker that drops out', () => {
  const bridge = () => {
    const state = {
      down: false,
      directoryDigest: 'd1',
      seq: 1,
      events: [{
        seq: 1,
        kind: 'message' as const,
        data: {
          id: 'h1', localId: 1, shard: 'message_0.db', chat: '9@chatroom', chatName: 'Product', group: true,
          senderId: 'u1', senderName: 'Lina', fromSelf: false, text: 'old', rawType: '文本', messageType: 'text',
          occurredAt: '2026-12-27T01:00:00Z', sortSeq: 1,
        },
      }] as WechatautoEventEntry[],
    }
    const failIfDown = () => {
      if (state.down) throw new Error('WeChat worker unavailable')
    }
    const client: WechatautoClient = {
      discover: async () => {
        failIfDown()
        return {
          dbDir: null, accounts: [], activeAccount: null, selfInfo: {},
          weixinRunning: true, weixinPids: [1], keysLoaded: 1, dbTotal: 1,
        }
      },
      status: async () => {
        failIfDown()
        return {
          account: 'Me (wxid_me)', accountDir: 'wxid_me', wxid: 'wxid_me', nickname: 'Me',
          keysLoaded: 1, dbTotal: 1, unkeyed: [], weixinRunning: true, listening: true, latestMessageAt: null,
        }
      },
      listChats: async () => { failIfDown(); return [] },
      listGroups: async () => { failIfDown(); return [{ id: '9@chatroom', name: 'Product', owner: 'u1', memberCount: 2, kind: 'group' }] },
      listContacts: async () => { failIfDown(); return [] },
      readGroup: async () => { failIfDown(); return [] },
      listMessages: async (chat) => { failIfDown(); return { chat, items: [] } },
      downloadMedia: async () => { failIfDown(); return { path: null, exists: false, bytes: 0 } },
      listRecalled: async () => { failIfDown(); return [] },
      listMoments: async () => { failIfDown(); return [] },
      listLabels: async () => { failIfDown(); return { items: [] } },
      sendMessage: async ({ chat }) => { failIfDown(); return { chat, target: chat, receipt: 'sent' } },
      sendMedia: async ({ chat, paths }) => { failIfDown(); return { chat, target: chat, files: paths, receipt: 'sent' } },
      forwardMessage: async ({ to }) => { failIfDown(); return { to, receipt: 'forwarded' } },
      pat: async ({ chat }) => { failIfDown(); return { chat, target: chat, receipt: 'patted' } },
      recallLast: async ({ chat }) => { failIfDown(); return { chat, target: chat, receipt: 'recalled' } },
      interactMoment: async ({ action }) => { failIfDown(); return { action, receipt: 'ok' } },
      renameContact: async ({ who, remark }) => { failIfDown(); return { who, remark, receipt: 'updated' } },
      pollEvents: async ({ sinceSeq } = {}) => {
        failIfDown()
        return {
          seq: state.seq,
          events: sinceSeq === undefined ? [] : state.events.filter(entry => entry.seq > sinceSeq),
          directory: { digest: state.directoryDigest, groupCount: 1, friendCount: 1 },
        }
      },
      observe: () => () => undefined,
      discoveredAccounts: () => [],
      warmup: async () => undefined,
      dispose: () => undefined,
    }
    const wechat = createChatApps(undefined, { wechatauto: client }).find(item => item.id === 'wechat')!
    return { state, wechat, context: appContext(wechat, { method: 'wechatauto', baseUrl: 'https://local.wechat.orsus', values: {} }) }
  }

  it('reports the outage and afterwards only what is new', async () => {
    const { state, wechat, context } = bridge()
    state.down = true
    await expect(wechat.events!.poll!(context, undefined)).rejects.toThrow()
    await expect(run(wechat, 'groups.list', {}, context)).rejects.toThrow()
    state.down = false
    const first = await wechat.events!.poll!(context, undefined)
    expect(first.events).toEqual([])
    state.down = true
    await expect(wechat.events!.poll!(context, first.cursor)).rejects.toThrow()
    state.down = false
    state.seq = 2
    state.events.push({
      seq: 2,
      kind: 'message',
      data: {
        id: 'h2', localId: 2, shard: 'message_0.db', chat: '9@chatroom', chatName: 'Product', group: true,
        senderId: 'u1', senderName: 'Lina', fromSelf: false, text: 'new', rawType: '文本', messageType: 'text',
        occurredAt: '2026-12-27T01:01:00Z', sortSeq: 2,
      },
    })
    const next = await wechat.events!.poll!(context, first.cursor)
    expect(next.events.map(event => event.trigger)).toEqual(['message.received'])
    expect(JSON.stringify(next.events)).toContain('"new"')
  })

  it('does not treat an empty directory digest as a directory change', async () => {
    const { state, wechat, context } = bridge()
    const first = await wechat.events!.poll!(context, undefined)
    state.directoryDigest = ''
    const second = await wechat.events!.poll!(context, first.cursor)
    expect(second.events).toEqual([])
    state.directoryDigest = 'd1'
    expect((await wechat.events!.poll!(context, second.cursor)).events).toEqual([])
  })
})

describe('QQ bridge that drops out', () => {
  it('reports an unreachable bridge instead of an empty list', async () => {
    const server = await appServer(() => ({ status: 503, json: {} }))
    const qq = app('qq')
    const context = appContext(qq, { method: 'onebot', baseUrl: server.url, values: { onebotToken: 'made-up' } })
    await expect(qq.events!.poll!(context, undefined)).rejects.toThrow()
    await expect(run(qq, 'groups.list', {}, context)).rejects.toThrow()
  })
})

describe('a computer with two WeChat accounts', () => {
  const account = (accountId: string, state = 'ready'): LocalWechatAccount => ({ accountId, sourceId: `feed-${accountId}`, health: { id: accountId, enabled: true, state, error: null } })
  const host = (accounts: readonly LocalWechatAccount[]): LocalMessageHost => {
    const unused = async (): Promise<never> => { throw new Error('not part of the account choice') }
    return {
      runtime: {
        wechatAccounts: async () => accounts, wechatContacts: unused, wechatConversations: unused, wechatMessages: unused,
        wechatGroup: unused, wechatChangeMarker: unused, call: unused, health: unused,
      },
    }
  }
  const { signal } = new AbortController()

  it('asks which one is meant', async () => {
    await expect(resolveLocalWechatAccount(host([account('one'), account('two')]), undefined, signal)).rejects.toThrow(/one, two/u)
    expect((await resolveLocalWechatAccount(host([account('one'), account('two')]), 'two', signal)).account.accountId).toBe('two')
  })

  it('stays with the chosen one while it has a problem', async () => {
    expect((await resolveLocalWechatAccount(host([account('one', 'error'), account('two')]), 'one', signal)).account.accountId).toBe('one')
  })
})
