/** A chat bridge that is away, or a computer with several accounts, must not make agents answer old or foreign messages. */
import { describe, expect, it } from 'vitest'
import { createChatApps } from '../src/apps/chat-services.ts'
import { resolveLocalWechatAccount, type LocalMessageHost, type LocalWechatAccount } from '../src/apps/local-message-bridge.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const app = (id: string) => createChatApps().find(item => item.id === id)!
const second = 1_766_797_200

describe('WeChat Hook bridge that drops out', () => {
  const bridge = async () => {
    const state = { down: false, directory: true, messages: [{ msgId: 'h1', roomid: '9@chatroom', sender: 'u1', msgType: 1, content: 'old', timestamp: second }] }
    const server = await appServer((req) => {
      if (state.down) return { status: 503, json: { error: 'starting' } }
      if (req.path === '/GetRecentMsgs') return { json: { data: state.messages } }
      if (!state.directory && /List$/u.test(req.path)) return { status: 503, json: { error: 'starting' } }
      if (req.path === '/GetChatRoomList') return { json: { data: [{ chatroomId: '9@chatroom', nickName: 'Product' }] } }
      if (req.path === '/GetContactList') return { json: { data: [{ wxid: 'u1', nickName: 'Lina' }] } }
      return undefined
    })
    const wechat = app('wechat')
    return { state, wechat, context: appContext(wechat, { method: 'hook', baseUrl: server.url, values: { hookToken: 'made-up' } }) }
  }

  it('reports the outage and afterwards only what is new', async () => {
    const { state, wechat, context } = await bridge()
    state.down = true
    await expect(wechat.events!.poll!(context, undefined)).rejects.toThrow()
    await expect(run(wechat, 'groups.list', {}, context)).rejects.toThrow()
    state.down = false
    const first = await wechat.events!.poll!(context, undefined)
    expect(first.events).toEqual([])
    state.down = true
    await expect(wechat.events!.poll!(context, first.cursor)).rejects.toThrow()
    state.down = false
    state.messages.push({ msgId: 'h2', roomid: '9@chatroom', sender: 'u1', msgType: 1, content: 'new', timestamp: second + 60 })
    const next = await wechat.events!.poll!(context, first.cursor)
    expect(next.events.map(event => event.trigger)).toEqual(['message.received'])
    expect(JSON.stringify(next.events)).toContain('"new"')
  })

  it('does not take a missing directory for a changed one', async () => {
    const { state, wechat, context } = await bridge()
    const first = await wechat.events!.poll!(context, undefined)
    state.directory = false
    const second = await wechat.events!.poll!(context, first.cursor)
    expect(second.events).toEqual([])
    state.directory = true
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
