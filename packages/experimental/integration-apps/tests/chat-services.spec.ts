import { describe, expect, it } from 'vitest'
import { chatApps } from '../src/apps/chat-services.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const values = { token: '123:sample', appId: '123', agentId: '5', robotCode: 'robot', appKey: 'key', appSecret: 'secret' }
const fixtures = [
  ['qq', '/app/getAppAccessToken', { access_token: '123:sample' }, '/v2/users/123/messages', { id: 'receipt' }, 'QQBot 123:sample'],
  ['wechat', '/getcallbackip', { ip_list: ['127.0.0.1'] }, '/message/custom/send', { errcode: 0 }, undefined],
  ['wecom', '/agent/get', { errcode: 0, name: 'bot' }, '/message/send', { errcode: 0, msgid: 'receipt' }, undefined],
  ['telegram', '/bot123:sample/getMe', { ok: true, result: { username: 'bot' } }, '/bot123:sample/sendMessage', { ok: true, result: { message_id: 1 } }, undefined],
  ['dingtalk', '/oauth2/accessToken', { accessToken: 'dingToken' }, '/robot/oToMessages/batchSend', { processQueryKey: 'receipt' }, undefined],
  ['slack', '/auth.test', { ok: true, user_id: 'bot' }, '/chat.postMessage', { ok: true, ts: '123' }, 'Bearer 123:sample'],
  ['discord', '/users/@me', { id: 'bot' }, '/channels/123/messages', { id: 'receipt' }, 'Bot 123:sample'],
  ['feishu', '/authen/v1/user_info', { code: 0, data: { open_id: 'user' } }, '/im/v1/messages', { code: 0, data: { message_id: 'receipt' } }, 'Bearer 123:sample'],
  ['teams', '/me', { id: 'user' }, '/chats/123/messages', { id: 'receipt' }, 'Bearer 123:sample'],
] as const

function appOf(name: string) {
  const app = chatApps.find(item => item.id === name)
  if (!app) throw new Error(name)
  return app
}

for (const [name, path, identity, sendPath, receipt, auth] of fixtures) {
  describe(name, () => {
    it('checks the connection and previews the approved text and destination', async () => {
      const app = appOf(name)
      const server = await appServer((request) => {
        if (request.path === path) return { json: identity }
        if (request.path === sendPath) return { json: receipt }
        return undefined
      })
      const context = appContext(app, { baseUrl: server.url, values })
      expect((await app.check(context)).account).toBeTruthy()
      expect((await run(app, 'account.get', {}, context)).data).toHaveLength(1)
      const result = await run(app, name === 'qq' ? 'messages.reply' : 'messages.send',
        { chat: '123', text: 'hello', ...name === 'qq' ? { messageId: 'original' } : {} }, context)
      expect(result.preview).toContain('hello')
      expect(result.preview).toContain('123')
      expect(JSON.stringify(result)).not.toContain(values.token)
      const sent = server.received.at(-1)
      expect(sent?.method).toBe('POST')
      expect(sent?.headers['authorization']).toBe(auth)
      expect(sent?.body.toString()).toContain('hello')
      if (name === 'wechat' || name === 'wecom') expect(sent?.query.get('access_token')).toBe(values.token)
      if (name === 'dingtalk') expect(sent?.headers['x-acs-dingtalk-access-token']).toBe('dingToken')
      if (name === 'qq') {
        expect(sent?.headers['x-union-appid']).toBe('123')
        expect(JSON.parse(server.received[0]?.body.toString() ?? '{}')).toEqual({ appId: '123', clientSecret: values.appSecret })
        expect(sent?.body.toString()).not.toContain(values.appSecret)
      }
    })
    it('rejects a provider error in a successful HTTP response', async () => {
      const app = appOf(name)
      const server = await appServer(() => ({ json: { ok: false, code: 42, errcode: 42 } }))
      const context = appContext(app, { baseUrl: server.url, values })
      await expect(app.check(context)).rejects.toThrow()
      await expect(run(app, name === 'qq' ? 'messages.reply' : 'messages.send',
        { chat: '123', text: 'hello', ...name === 'qq' ? { messageId: 'original' } : {} }, context)).rejects.toThrow()
    })
  })
}

it.each(['qq', 'dingtalk'])('addresses %s groups separately', async (name) => {
  const app = appOf(name)
  const server = await appServer(request => request.path === '/app/getAppAccessToken' ? { json: { access_token: '123:sample' } } : request.path === '/oauth2/accessToken'
    ? { json: { accessToken: 'dingToken' } } : { json: { id: 'receipt', processQueryKey: 'key' } })
  const context = appContext(app, { baseUrl: server.url, values })
  await run(app, 'messages.group', { chat: 'group', text: 'hello', ...name === 'qq' ? { messageId: 'original' } : {} }, context)
  expect(server.received.at(-1)?.path).toBe(name === 'qq' ? '/v2/groups/group/messages' : '/robot/groupMessages/send')
})

it('blocks WeCom broadcasts and multi-recipient addressing', async () => {
  const app = appOf('wecom')
  const op = app.operations.find(item => item.id === 'messages.send')
  for (const chat of ['@all', 'a|b']) expect(op?.input.safeParse({ chat, text: 'hi' }).success).toBe(false)
})

const time = '2026-01-01T00:00:00Z'
const histories = [
  ['slack', (id: string) => ({ ok: true, messages: [{ ts: id + '.0001', text: 'hello', user: 'person' }] })],
  ['teams', (id: string) => ({ value: [{ id, from: { user: { id: 'person' } }, body: { content: 'hello' }, createdDateTime: time }] })],
  ['discord', (id: string) => [{ id, author: { id: 'person' }, content: 'hello', timestamp: time }]],
  ['feishu', (id: string) => ({ code: 0, data: { items: [{ message_id: id, sender: { id: 'person' }, create_time: '1000', msg_type: 'text', body: { content: JSON.stringify({ text: 'hello' }) } }] } })],
] as const

for (const [name, history] of histories) {
  it('seeds ' + name + ' history and delivers each new watched message once', async () => {
    const app = appOf(name)
    let latest = '1'
    const server = await appServer(() => ({ json: history(latest) }))
    const options = { baseUrl: server.url, values }
    const context = appContext(app, { ...options, values: { ...values, watch: 'chat' } })
    const poll = app.events?.poll
    if (!poll) throw new Error('Missing poll')
    expect((await poll(appContext(app, options), undefined)).events).toEqual([])
    expect(server.received).toHaveLength(0)
    const seed = await poll(context, undefined)
    expect(seed.events).toEqual([])
    latest = '2'
    const other = appContext(app, { ...options, values: { ...values, watch: 'other' } })
    expect((await poll(other, seed.cursor)).events).toEqual([])
    const change = await poll(context, seed.cursor)
    expect(change.events).toMatchObject([{ actor: 'person', data: { chat: 'chat', text: 'hello' } }])
    expect((await poll(context, change.cursor)).events).toEqual([])
    expect((await run(app, 'messages.list', { chat: 'chat' }, context)).data).toMatchObject([{ text: 'hello' }])
  })
}

const conversationLists = [
  ['slack', '/users.conversations', { ok: true, channels: [{ id: 'room', name: 'Team' }] }],
  ['teams', '/me/chats', { value: [{ id: 'room', topic: 'Team', chatType: 'group' }] }],
  ['feishu', '/im/v1/chats', { code: 0, data: { items: [{ chat_id: 'room', name: 'Team' }] } }],
] as const

for (const [name, path, json] of conversationLists) {
  it('lists authorized conversation IDs on ' + name, async () => {
    const app = appOf(name)
    const server = await appServer(request => request.path === path ? { json } : undefined)
    const context = appContext(app, { baseUrl: server.url, values })
    expect((await run(app, 'chats.list', {}, context)).data).toEqual([{ id: 'room', name: 'Team' }])
  })
}
