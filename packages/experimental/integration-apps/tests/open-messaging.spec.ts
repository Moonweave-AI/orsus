/** HTTP protocol fixtures for room mappings, JMAP Mail and saved Apprise configurations. */
import { expect, it } from 'vitest'
import { openMessagingApps } from '../src/apps/open-messaging.ts'
import { appContext, appServer, run } from './support/app-server.ts'

function app(id: string) {
  const found = openMessagingApps.find(item => item.id === id)
  if (!found) throw new Error(id)
  return found
}

const roomId = '!team:matrix.example.org'
const alias = '#xmpp_team_conference.example.org:matrix.example.org'
const address = 'team@conference.example.org'
const token = 'test-token'
const prefix = '/_matrix/client/v3/'
const room = prefix + 'rooms/' + roomId + '/'

it.each([
  ['xmpp', alias, address],
  ['xmpp', '#_bifrost_team_2_conference.example.org:matrix.example.org', 'team_2@conference.example.org'],
  ['irc', '#_oftc_#team:matrix.example.org', 'oftc/#team'],
  ['gitter', '#community_room:gitter.im', 'community/room'],
])('%s resolves and pins %s before reading and sending', async (name, alias, address) => {
  const client = app(name)
  const server = await appServer(({ path, method, query }) => {
    if (path === prefix + 'account/whoami') return { json: { user_id: '@me:matrix.example.org' } }
    if (path === prefix + 'directory/room/' + alias) return { json: { room_id: roomId } }
    if (path === prefix + 'joined_rooms') return { json: { joined_rooms: [roomId] } }
    if (path === room + 'state') return { json: [{ type: 'm.room.create' }] }
    if (path === room + 'messages') {
      if (!query.has('from')) return { json: { chunk: [], end: 'older' } }
      if (query.get('from') === 'older' && query.get('limit') === '1' && query.get('dir') === 'b') {
        return { json: { chunk: [{ type: 'm.room.message', event_id: '$a', sender: '@a:m', origin_server_ts: 9, content: { body: 'hi' } }] } }
      }
      return { json: { chunk: [], end: query.get('from') } }
    }
    if (method === 'PUT' && path.startsWith(room + 'send/m.room.message/')) return { json: { event_id: '$sent' } }
    return undefined
  })
  const ctx = appContext(client, { baseUrl: server.url, values: { token, alias, roomId }, maxItems: 1 })
  expect(await client.check(ctx)).toMatchObject({ account: '@me:matrix.example.org · ' + address })
  expect(await run(client, 'rooms.list', {}, ctx)).toEqual({ data: [{ alias, roomId, address }] })
  expect(await run(client, 'messages.list', {}, ctx)).toEqual({ data: { messages: [], next: 'older' }, more: true })
  expect(await run(client, 'messages.list', { from: 'older' }, ctx)).toMatchObject({ data: { messages: [{ body: 'hi' }], next: null }, more: false })
  await expect(run(client, 'messages.list', { from: 'stuck' }, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  expect(await run(client, 'messages.send', { address, body: 'hello' }, ctx)).toMatchObject({
    data: { eventId: '$sent', address }, preview: client.name + ' · ' + address + '\n\nhello',
  })
  expect(server.received.every(entry => entry.headers['authorization'] === 'Bearer ' + token)).toBe(true)
  expect(JSON.parse(server.received.at(-1)?.body.toString() ?? '')).toEqual({ msgtype: 'm.text', body: 'hello' })
})

it('refuses wrong network aliases, switched rooms, missing membership, other addresses and encrypted rooms', async () => {
  const client = app('xmpp')
  let mapped = '!other:m'
  let joined: string[] = []
  const server = await appServer(({ path }) => {
    if (path === prefix + 'directory/room/' + alias) return { json: { room_id: mapped } }
    if (path === prefix + 'joined_rooms') return { json: { joined_rooms: joined } }
    return { json: [{ type: 'm.room.encryption' }] }
  })
  const send = (target = address, name = alias) => run(client, 'messages.send', { address: target, body: 'hello' },
    appContext(client, { baseUrl: server.url, values: { alias: name, token, roomId } }))
  await expect(send(address, '#community_room:gitter.im')).rejects.toThrow(/alias/u)
  expect(server.received).toHaveLength(0)
  await expect(send()).rejects.toThrow(/another room/u)
  mapped = roomId
  await expect(send()).rejects.toThrow(/Join/u)
  joined = [roomId]
  await expect(send('another')).rejects.toThrow(/address/u)
  await expect(send()).rejects.toThrow(/Encrypted/u)
  expect(server.received.every(entry => entry.method === 'GET')).toBe(true)
})

const mail = 'urn:ietf:params:jmap:mail'
const submission = 'urn:ietf:params:jmap:submission'
const outgoing = { identityId: 'me', from: 'me@example.org', to: 'team@example.org', subject: 'Agenda', body: 'hello' }

it('discovers JMAP, reads folders and plain text, verifies sender, submission and filing separately', async () => {
  const client = app('jmap')
  let url = ''
  let readOnly = false
  let filed = true
  let rejected = false
  let malformed = false
  const writes: unknown[] = []
  const server = await appServer(({ path, body }) => {
    if (path === '/.well-known/jmap') return { json: {
      apiUrl: url + '/api/', username: 'me', primaryAccounts: { [mail]: 'a' },
      accounts: { a: { isReadOnly: readOnly, accountCapabilities: { [mail]: {}, [submission]: {} } } },
    } }
    if (path !== '/api/') return undefined
    const payload = JSON.parse(body.toString()) as { methodCalls: [string, Record<string, unknown>, string][] }
    const [method, args] = payload.methodCalls[0]!
    const reply = (data: object) => ({ json: { methodResponses: [[method, { accountId: 'a', ...data }, 'read']] } })
    if (method === 'Mailbox/get') return reply({ list: [{ id: 'd', role: 'drafts', name: 'Drafts' }, { id: 's', role: 'sent', name: 'Sent' }] })
    if (method === 'Identity/get') return reply({ list: [{ id: 'me', name: 'Me', email: outgoing.from }] })
    if (method === 'Email/query') return reply({ position: args['position'], ids: ['msg'], total: 3 })
    if (method === 'Email/get') return reply({ list: [{
      id: 'msg', receivedAt: '2026-01-01T00:00:00Z', from: [{ email: outgoing.to }], subject: 'Hello',
      textBody: [{ partId: 'one' }], bodyValues: { one: { value: 'part', isTruncated: true } },
    }] })
    writes.push(payload.methodCalls)
    if (malformed) return { json: {} }
    return { json: { methodResponses: [
      ['Email/set', { accountId: 'a', created: { draft: { id: 'e' } } }, 'create'],
      ['EmailSubmission/set', { accountId: 'a', created: rejected ? null : { outgoing: { id: 'sub' } } }, 'submit'],
      ...(filed ? [['Email/set', { accountId: 'a', updated: { e: null } }, 'submit']] : []),
    ] } }
  })
  url = server.url
  const ctx = appContext(client, { baseUrl: url, values: { token }, maxItems: 1 })
  expect(await client.check(ctx)).toEqual({ account: 'me' })
  expect(await run(client, 'mailboxes.list', { offset: 1 }, ctx)).toMatchObject({ data: [{ id: 's' }], more: false })
  expect(await run(client, 'identities.list', {}, ctx)).toMatchObject({ data: [{ id: 'me' }], more: false })
  expect(await run(client, 'messages.list', { offset: 1, mailboxId: 's' }, ctx)).toMatchObject({
    data: { messages: [{ from: outgoing.to, id: 'msg' }], next: 2 }, more: true,
  })
  expect(await run(client, 'messages.read', { id: 'msg' }, ctx)).toMatchObject({ data: { body: 'part' }, more: true })
  readOnly = true
  await expect(run(client, 'messages.send', outgoing, ctx)).rejects.toThrow(/cannot submit/u)
  readOnly = false
  await expect(run(client, 'messages.send', { ...outgoing, from: outgoing.to }, ctx)).rejects.toThrow(/sender/u)
  expect(writes).toHaveLength(0)
  expect(await run(client, 'messages.send', outgoing, ctx)).toMatchObject({
    data: { emailId: 'e', submissionId: 'sub', submitted: true, filed: true }, preview: 'me@example.org → team@example.org\nAgenda\n\nhello',
  })
  expect(writes[0]).toMatchObject([
    ['Email/set', { accountId: 'a', create: { draft: { mailboxIds: { d: true }, to: [{ email: outgoing.to }] } } }, 'create'],
    ['EmailSubmission/set', { create: { outgoing: { identityId: 'me', emailId: '#draft' } } }, 'submit'],
  ])
  filed = false
  expect(await run(client, 'messages.send', outgoing, ctx)).toMatchObject({ data: { submitted: true, filed: false } })
  rejected = true
  await expect(run(client, 'messages.send', outgoing, ctx)).rejects.toMatchObject({ uncertain: true })
  malformed = true
  await expect(run(client, 'messages.send', outgoing, ctx)).rejects.toMatchObject({ uncertain: true })
})

it('rejects cross-origin JMAP discovery before sending credentials to a new host', async () => {
  const client = app('jmap')
  const server = await appServer(() => ({ json: {
    apiUrl: 'https://other.invalid/api/', username: 'me', primaryAccounts: { [mail]: 'a' },
    accounts: { a: { isReadOnly: true, accountCapabilities: { [mail]: {} } } },
  } }))
  await expect(client.check(appContext(client, { baseUrl: server.url, values: { token } }))).rejects.toThrow(/configured server/u)
  expect(server.received).toHaveLength(1)
})

it('keeps the saved Apprise key out of paths and previews, rejects broadcast, reports failed deliveries', async () => {
  const client = app('apprise')
  let enabled = false
  let status = 200
  const server = await appServer(({ path }) => {
    if (path === '/status') return { json: { stateful_enabled: enabled, degraded: false } }
    if (path === '/notify') return { status, body: 'OK' }
    return undefined
  })
  const values = { user: 'me', password: 'test', config: 'saved-key' }
  const ctx = appContext(client, { baseUrl: server.url, values })
  await expect(client.check(ctx)).rejects.toThrow(/saved/u)
  enabled = true
  expect(await client.check(ctx)).toEqual({ account: 'Apprise' })
  expect(await run(client, 'server.status', {}, ctx)).toMatchObject({ data: [{ degraded: false }] })
  const send = (tag: string) => run(client, 'notifications.send', { tag, body: 'notice' }, ctx)
  for (const tag of ['ALL', 'admin,staff', 'https://other.invalid']) await expect(send(tag)).rejects.toThrow()
  expect(await send('staff')).toEqual({ data: { tag: 'staff', accepted: true }, preview: 'Apprise · staff\n\nnotice' })
  const request = server.received.at(-1)!
  expect(request).toMatchObject({ method: 'POST', path: '/notify', headers: { 'x-apprise-config-id': values.config } })
  expect(JSON.parse(request.body.toString())).toEqual({ body: 'notice', tag: 'staff', format: 'text' })
  status = 424
  await expect(send('staff')).rejects.toMatchObject({ status: 424, uncertain: true })
  expect(server.received.filter(entry => entry.method === 'POST')).toHaveLength(2)
})
