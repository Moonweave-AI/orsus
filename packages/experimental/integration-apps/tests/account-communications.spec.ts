import { createHash, createHmac } from 'node:crypto'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { accountCommunicationsApps } from '../src/apps/account-communications.ts'
import { appContext, appServer, run } from './support/app-server.ts'

function provider(id: string) {
  const found = accountCommunicationsApps.find(app => app.id === id)
  if (!found) throw new Error(id)
  return found
}

const recipient = '+12025550113'
const number = '+12025550114'
const token = 'test-only-token'
const secret = 'test-only-secret'
const chat = 'iMessage;-;+12025550112'
const message = { text: 'Weekly status' }

it('reads linked Signal groups and delivers only to the reviewed direct or group target', async () => {
  const app = provider('signal')
  const server = await appServer((request) => {
    if (request.path === '/v1/groups/' + number) return { json: [{ id: 'group.aBc==', name: 'Design' }] }
    if (request.path === '/v2/send') return { json: { timestamp: '1234' } }
    return undefined
  })
  const context = appContext(app, { baseUrl: server.url, values: { number, token } })
  expect(await app.check(context)).toEqual({ account: number })
  expect((await run(app, 'connection.list', {}, context)).data).toEqual([{ id: 'group.aBc==', name: 'Design' }])
  for (const to of [recipient, 'group.aBc==']) {
    const result = await run(app, 'messages.send', { ...message, to }, context)
    expect(result.preview).toContain(to)
    const sent = server.received.at(-1)
    expect(sent?.headers['authorization']).toBe('Bearer ' + token)
    expect(JSON.parse(sent?.body.toString() ?? '{}')).toEqual({ recipients: [to], message: message.text, number })
  }
  await expect(run(app, 'messages.send', { ...message, to: recipient + ',' + number }, context)).rejects.toThrow()
  expect(server.received).toHaveLength(4)
})

it('reads only the existing iMessage session and sends through AppleScript with a new correlation ID', async () => {
  const app = provider('imessage')
  const server = await appServer((request) => {
    if (request.path === '/api/v1/chat/' + chat + '/message') return { json: { status: 200, data: [
      { guid: 'in', text: 'hello', isFromMe: false, handle: { address: 'sender' } }, { guid: 'photo', isFromMe: true, text: null },
    ] } }
    if (request.path === '/api/v1/message/text') return { json: { status: 200, data: { guid: 'out' } } }
    return undefined
  })
  const context = appContext(app, { baseUrl: server.url, values: { password: secret, chat } })
  expect((await run(app, 'connection.list', {}, context)).data).toEqual([{ id: 'in', name: 'hello', author: 'sender' }])
  const result = await run(app, 'messages.send', { ...message, to: chat }, context)
  expect(result.data).toMatchObject({ receipt: 'out' })
  expect(JSON.stringify(result)).not.toContain(secret)
  expect(server.received[1]?.query.get('guid')).toBe(secret)
  const sent = z.object({ tempGuid: z.uuid(), chatGuid: z.string(), message: z.string(), method: z.string() })
    .parse(JSON.parse(server.received[1]?.body.toString() ?? '{}'))
  expect(sent).toMatchObject({ chatGuid: chat, message: message.text, method: 'apple-script' })
  for (const to of [chat + '1', 'SMS;-;' + number, 'any;-;' + number]) {
    await expect(run(app, 'messages.send', { ...message, to }, context)).rejects.toThrow()
  }
  expect(server.received).toHaveLength(2)
})

it('keeps bridge credentials off unencrypted remote networks and refuses a remote Signal bridge without a gateway token', async () => {
  for (const id of ['signal', 'imessage']) {
    const method = provider(id).auth[0]
    if (!method) throw new Error(id)
    expect(() => method.authorize({ url: 'http://example.org/api', method: 'GET', headers: {} }, { password: secret, token })).toThrow()
    if (id === 'signal') expect(() => method.authorize({ url: 'https://example.org/api', method: 'GET', headers: {} }, {})).toThrow()
  }
})

it('checks the configured RCS recipient and refuses a different phone or a refused message', async () => {
  const app = provider('rcs')
  let fail = false
  const server = await appServer((request) => {
    if (request.path === '/phones/' + recipient + '/capabilities') return { json: { features: ['RICHCARD_STANDALONE'] } }
    if (request.path === '/phones/' + recipient + '/agentMessages') return { json: fail ? { error: 'denied' } : { name: 'receipt' } }
    return undefined
  })
  const context = appContext(app, { baseUrl: server.url, values: { recipient, agentId: 'agent', token } })
  expect((await app.check(context)).account).toBe(recipient)
  expect(server.received[0]?.query.get('requestId')).toBeTruthy()
  await expect(run(app, 'messages.send', { ...message, to: number }, context)).rejects.toThrow()
  expect(server.received).toHaveLength(1)
  const result = await run(app, 'messages.send', { ...message, to: recipient }, context)
  expect(result.preview).toContain(message.text)
  expect(server.received[1]?.query.get('agentId')).toBe('agent')
  expect(server.received[1]?.query.get('messageId')).toBeTruthy()
  expect(server.received[1]?.headers['authorization']).toBe('Bearer ' + token)
  expect(JSON.parse(server.received[1]?.body.toString() ?? '{}')).toEqual({ contentMessage: message, messageTrafficType: 'TRANSACTION' })
  fail = true
  await expect(run(app, 'messages.send', { ...message, to: recipient }, context)).rejects.toThrow()
})

it('signs WPS history and text with the exact encoded URI and body and rejects nonzero platform codes', async () => {
  const app = provider('wps-collaboration')
  const item = { id: 'm1', chat_id: 'chat', type: 'text', sender: { id: 'alice' }, content: { text: { content: 'hello' } } }
  let fail = false
  const server = await appServer((request) => {
    if (request.path === '/v7/chats/chat/messages') return { json: { code: 0, data: { items: [item, { ...item, chat_id: 'other' }] } } }
    if (request.path === '/v7/messages/create') return { json: { code: fail ? 42 : 0, data: { message_id: 'm2' } } }
    return undefined
  })
  const context = appContext(app, { baseUrl: server.url + '/v7', values: { appId: 'app', appKey: secret, token, chat: 'chat' } })
  expect((await run(app, 'connection.list', {}, context)).data).toEqual([{ id: 'm1', name: 'hello', author: 'alice' }])
  await expect(run(app, 'messages.send', { to: 'other', ...message }, context)).rejects.toThrow()
  await run(app, 'messages.send', { to: 'chat', ...message }, context)
  expect(server.received).toHaveLength(2)
  for (const { method, headers, body } of server.received) {
    const path = method === 'GET' ? '/v7/chats/chat/messages?page_size=50&order=desc' : '/v7/messages/create'
    const hash = body.length ? createHash('sha256').update(body).digest('hex') : ''
    const signature = createHmac('sha256', secret).update('KSO-1' + method + path + 'application/json' + (headers['x-kso-date'] ?? '') + hash).digest('hex')
    expect(headers['x-kso-authorization']).toBe('KSO-1 app:' + signature)
    expect(headers['authorization']).toBe('Bearer ' + token)
    if (method === 'POST') expect(JSON.parse(body.toString())).toEqual({
      type: 'text', content: { text: { content: message.text } }, receiver: { type: 'chat', receiver_id: 'chat' },
    })
  }
  fail = true
  await expect(run(app, 'messages.send', { to: 'chat', ...message }, context)).rejects.toThrow()
})

it('lists and schedules one enterprise meeting with no invites, rejecting stale and reversed intervals before dispatch', async () => {
  const app = provider('tencent-meeting')
  const server = await appServer(request => request.path === '/v1/meetings' ? { json: {
    meeting_info_list: [{ meeting_id: 'm', subject: 'Review', start_time: '1800000000', end_time: '1800003600', password: 'never-return' }],
  } } : undefined)
  const context = appContext(app, { baseUrl: server.url + '/v1', values: { appId: 'app', secretId: 'key', secretKey: secret, sdkId: 'sdk', userid: 'host' } })
  const list = await run(app, 'meetings.list', {}, context)
  expect(JSON.stringify(list)).not.toContain('never-return')
  const start = '2099-01-01T11:00:00+08:00'
  const end = '2099-01-01T12:00:00+08:00'
  for (const invalid of ['2000-01-01T00:00:00Z', end]) {
    await expect(run(app, 'meetings.schedule', { subject: 'Review', start: invalid, end }, context)).rejects.toThrow()
  }
  const sent = await run(app, 'meetings.schedule', { subject: 'Review', start, end }, context)
  expect(sent.preview).toContain(start)
  expect(sent.preview).toContain(end)
  expect(server.received).toHaveLength(2)
  for (const { method, headers, body } of server.received) {
    const uri = method === 'GET' ? '/v1/meetings?userid=host&instanceid=1' : '/v1/meetings'
    const fields = 'X-TC-Key=key&X-TC-Nonce=' + (headers['x-tc-nonce'] ?? '') + '&X-TC-Timestamp=' + (headers['x-tc-timestamp'] ?? '')
    const signed = createHmac('sha256', secret).update([method, fields, uri, body.toString()].join('\n')).digest('hex')
    expect(headers['x-tc-signature']).toBe(Buffer.from(signed).toString('base64'))
    expect(headers['x-tc-registered']).toBe('1')
    expect(headers['sdkid']).toBe('sdk')
    if (method === 'POST') expect(JSON.parse(body.toString())).toEqual({
      userid: 'host', instanceid: 1, subject: 'Review', type: 0, start_time: String(Date.parse(start) / 1000), end_time: String(Date.parse(end) / 1000),
    })
  }
})
