import { expect, it } from 'vitest'
import { moreMessagingApps } from '../src/apps/more-messaging.ts'
import { appContext, appServer, run } from './support/app-server.ts'

const values = {
  owner: 'owner', repo: 'repo', token: 'private-token', userId: 'u', username: 'user', client: 'reader', app: 'push',
  phoneId: '324', sid: 'AC123', from: '+12025550123',
}
const cases = [
  ['line', 'U' + 'a'.repeat(32), '/info', { userId: 'bot', displayName: 'Sample' }, '/message/push', { sentMessages: [{ id: 'a' }] }],
  ['google-chat', 'spaces/123', '/spaces', { spaces: [{ name: 'spaces/123' }] }, '/spaces/123/messages', { name: 'message' }],
  ['webex', 'room', '/rooms', { items: [{ title: 'Room', id: 'room' }] }, '/messages', { id: '1' }],
  ['zoom', 'chan', '/chat/users/me/channels', { channels: [{ id: 'chan', name: 'Team' }] }, '/chat/users/me/messages', { id: 'm' }],
  ['rocket-chat', 'room', '/api/v1/channels.list.joined', { success: true, channels: [{ _id: 'room', name: 'R' }] }, '/api/v1/chat.sendMessage', { success: true, message: { _id: '1' } }],
  ['discourse', '7', '/latest.json', { topic_list: { topics: [{ id: 7, title: 'Topic' }] } }, '/posts.json', { id: 33 }],
  ['gotify', 'self', '/message', { messages: [{ id: 1, appid: 2 }] }, '/message', { id: 3 }],
  ['viber', 'subscriber', '/get_account_info', { status: 0, id: 'bot', name: 'Bot' }, '/send_message', { status: 0 }],
  ['messenger', '43', '/me', { id: '12', name: 'Page' }, '/me/messages', { message_id: 'msg' }],
  ['whatsapp', '12025550122', '/324', { id: '324', display_phone_number: 'Phone' }, '/324/messages', { messages: [{ id: 'receipt' }] }],
  ['twilio-sms', '+12025550122', '/AC123/IncomingPhoneNumbers.json', { incoming_phone_numbers: [{ sid: 'sender', phone_number: values.from, capabilities: { sms: true } }] }, '/AC123/Messages.json', { sid: 'msg', status: 'queued' }],
  ['kakaotalk', 'https://example.org', '/user/me', { id: 123 }, '/api/talk/memo/default/send', { result_code: 0 }],
  ['github-discussions', '4', '/graphql', { data: { repository: { discussions: { nodes: [{ id: 'D', title: 'Topic', number: 4 }] } } } }, '/graphql', { data: { addDiscussionComment: { comment: { id: 'C' } } } }],
] as const

for (const [name, to, listPath, listing, sendPath, receipt] of cases) {
  it(name + ' reads account data and sends the exact preview through its own API', async () => {
    const app = moreMessagingApps.find(row => row.id === name)
    if (!app) throw new Error(name)
    let reject = false
    const server = await appServer((request) => {
      const body = request.body.toString()
      if (request.path === '/graphql' && body.includes('discussion(number:')) return { json: { data: { repository: { discussion: { id: 'D' } } } } }
      if (request.path === sendPath && body.includes('hello')) return { json: reject ? { errors: ['denied'], status: 3 } : receipt }
      if (request.path === listPath) return { json: listing }
      return undefined
    })
    const context = appContext(app, { baseUrl: server.url, values })
    expect((await app.check(context)).account).toBeTruthy()
    expect((await run(app, 'connection.list', {}, context)).data).toHaveLength(1)
    const result = await run(app, 'messages.send', { to, text: 'hello' }, context)
    expect(result.preview).toContain(to)
    expect(result.preview).toContain('hello')
    expect(JSON.stringify(result)).not.toContain(values.token)
    const request = server.received.at(-1)
    expect(request?.method).toBe('POST')
    expect(request?.path).toBe(sendPath)
    if (name === 'gotify') {
      expect(server.received[0]?.headers['x-gotify-key']).toBe(values.client)
      expect(request?.headers['x-gotify-key']).toBe(values.app)
    } else if (name === 'rocket-chat') expect(request?.headers['x-user-id']).toBe('u')
    else if (name === 'discourse') expect(request?.headers['api-username']).toBe('user')
    else if (name === 'viber') expect(request?.headers['x-viber-auth-token']).toBe(values.token)
    else if (name === 'twilio-sms') expect(request?.headers['authorization']).toMatch(/^Basic /u)
    else expect(request?.headers['authorization']).toBe('Bearer ' + values.token)
    const before = server.received.length
    await expect(run(app, 'messages.send', { to: '../invalid', text: 'hello' }, context)).rejects.toThrow()
    expect(server.received).toHaveLength(before)
    reject = true
    await expect(run(app, 'messages.send', { to, text: 'hello' }, context)).rejects.toThrow()
  })
}
