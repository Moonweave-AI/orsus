import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { matrix } from '../src/apps/matrix.ts'
import { appContext, appServer, run, runLimited, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'syt_test_token'
const ROOM = '!eng:example.com'

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Bearer ${TOKEN}`
    ? routes(request)
    : { status: 401, json: { errcode: 'M_UNKNOWN_TOKEN', error: 'Invalid access token' } }
}

const msgEvent = (index: number, body = `Message ${index}`, ts = 1_766_570_400_000 + index * 1_000) => ({
  event_id: `$ev${index}`,
  type: 'm.room.message',
  sender: '@alice:example.com',
  origin_server_ts: ts,
  content: { msgtype: 'm.text', body },
})

const stateEvent = (index: number, type: string, content: Readonly<Record<string, unknown>>) => ({
  event_id: `$st${index}`,
  type,
  sender: '@alice:example.com',
  origin_server_ts: 1_766_570_300_000 + index * 1_000,
  state_key: '',
  content,
})

const present = (item: string | undefined): readonly string[] => item === undefined ? [] : [item]

function resultFields(view: ResultView): readonly string[] {
  switch (view.kind) {
    case 'items':
      return [
        view.title, ...(view.details ?? []), ...present(view.state?.field),
        ...present(view.person), ...present(view.at), ...present(view.tags), ...present(view.url), ...present(view.group),
      ]
    case 'messages': return [view.author, view.text, ...present(view.at), ...present(view.place), ...present(view.url)]
    case 'files': return [view.name, ...present(view.folder), ...present(view.size), ...present(view.at), ...present(view.url)]
    case 'agenda': return [view.title, view.start, ...present(view.end), ...present(view.place), ...present(view.url)]
    case 'figures': return [view.name, view.value, ...present(view.unit), ...present(view.series), ...present(view.state?.field)]
    case 'table': return (view.columns ?? []).map(column => column.field)
    case 'document': return [view.text, ...present(view.title), ...present(view.url)]
    case 'image': return [view.svg, ...present(view.title)]
  }
}

function draftFields(draft: DraftView): readonly string[] {
  switch (draft.kind) {
    case 'message': return [...draft.to, draft.text]
    case 'mail': return [draft.to, draft.subject, draft.text]
    case 'entry': return [draft.title, ...present(draft.place), ...present(draft.text), ...(draft.details ?? [])]
    case 'event': return [draft.title, draft.start, ...present(draft.end), ...present(draft.place)]
  }
}

function readField(target: unknown, path: string): unknown {
  let current: unknown = target
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current) || !Object.hasOwn(current, part)) return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

describe('Matrix', () => {
  it('checks sign-in and refuses an invalid token', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/_matrix/client/v3/account/whoami') return { json: { user_id: '@bot:example.com', device_id: 'DEV1' } }
      if (path === '/_matrix/client/versions') return { json: { versions: ['v1.11', 'v1.12'] } }
      return undefined
    }))
    await expect(matrix.check(appContext(matrix, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({
      account: '@bot:example.com',
      version: 'v1.12',
    })
    await expect(matrix.check(appContext(matrix, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('reads rooms, room details, and messages across pages including unfiltered state chunks', async () => {
    const page1 = [
      ...Array.from({ length: 3 }, (_, index) => msgEvent(index + 1)),
      stateEvent(1, 'm.room.topic', { topic: 'Release updates' }),
    ]
    const page2 = Array.from({ length: 3 }, (_, index) => msgEvent(index + 4))
    const fwdStateOnly = [
      stateEvent(1, 'm.room.create', { room_version: '12' }),
      stateEvent(2, 'm.room.name', { name: 'Engineering' }),
    ]
    const fwdMsgs = [msgEvent(1, 'First'), msgEvent(2, 'Second')]
    const server = await appServer(product(({ path, query }) => {
      if (path === '/_matrix/client/v3/joined_rooms') return { json: { joined_rooms: [ROOM, '!opaque_room_v12'] } }
      if (path === `/_matrix/client/v3/rooms/${ROOM}/state`) {
        return {
          json: [
            { type: 'm.room.name', state_key: '', content: { name: 'Engineering' } },
            { type: 'm.room.topic', state_key: '', content: { topic: 'Release updates' } },
            { type: 'm.room.canonical_alias', state_key: '', content: { alias: '#eng:example.com' } },
            { type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } },
            { type: 'm.room.member', state_key: '@alice:example.com', content: { membership: 'join' } },
            { type: 'm.room.member', state_key: '@bob:example.com', content: { membership: 'leave' } },
          ],
        }
      }
      if (path === `/_matrix/client/v3/rooms/${ROOM}/messages`) {
        if (query.get('dir') === 'f') {
          if (query.get('from') === null) return { json: { start: '-18446744073709551615', end: 'f1', chunk: fwdStateOnly } }
          if (query.get('from') === 'f1') return { json: { start: 'f1', end: 'f2', chunk: fwdMsgs } }
          if (query.get('from') === 'f2') return { json: { start: 'f2', chunk: [] } }
        }
        if (query.get('from') === null) return { json: { start: '18446744073709551615', end: 't1', chunk: page1 } }
        if (query.get('from') === 't1') return { json: { start: 't1', end: 't2', chunk: page2 } }
      }
      return undefined
    }))
    const context = appContext(matrix, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 5 })
    await expect(run(matrix, 'rooms.list', {}, context)).resolves.toEqual({
      more: false,
      data: [{ roomId: ROOM }, { roomId: '!opaque_room_v12' }],
    })
    await expect(run(matrix, 'rooms.read', { roomId: ROOM }, context)).resolves.toEqual({
      data: { roomId: ROOM, name: 'Engineering', topic: 'Release updates', alias: '#eng:example.com', encrypted: true, members: 1 },
    })
    const messages = await run(matrix, 'messages.list', { roomId: ROOM }, context)
    expect(messages.more).toBe(true)
    expect(messages.data).toHaveLength(5)
    expect(server.received.filter(request => request.path.endsWith('/messages')).map(request => request.query.get('from'))).toEqual([null, 't1'])

    const forward = await run(matrix, 'messages.list', { roomId: ROOM, direction: 'f' }, context)
    expect(forward.more).toBe(false)
    expect(forward.data).toMatchObject([
      { eventId: '$ev1', body: 'First' },
      { eventId: '$ev2', body: 'Second' },
    ])
  })

  it('sends, redacts, creates, joins, and leaves with exact previews and requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'PUT' && path.startsWith(`/_matrix/client/v3/rooms/${ROOM}/send/m.room.message/`)) return { json: { event_id: '$sent1' } }
      if (method === 'PUT' && path.startsWith(`/_matrix/client/v3/rooms/${ROOM}/redact/$ev1/`)) return { json: { event_id: '$red1' } }
      if (method === 'POST' && path === '/_matrix/client/v3/createRoom') return { json: { room_id: '!new:example.com' } }
      if (method === 'POST' && path === '/_matrix/client/v3/join/#ops:example.com') return { json: { room_id: '!ops:example.com' } }
      if (method === 'POST' && path === `/_matrix/client/v3/rooms/${ROOM}/leave`) return { json: {} }
      return undefined
    }))
    const context = appContext(matrix, { baseUrl: server.url, values: { token: TOKEN } })

    const sent = await run(matrix, 'messages.send', { roomId: ROOM, body: 'Build passed', replyTo: '$ev0' }, context)
    expect(sent.preview).toBe('Send message to !eng:example.com\nReply to: $ev0\n\nBuild passed')
    expect(sent.data).toEqual({ roomId: ROOM, eventId: '$sent1' })

    const redacted = await run(matrix, 'messages.redact', { roomId: ROOM, eventId: '$ev1', reason: 'Duplicate' }, context)
    expect(redacted.preview).toBe('Redact event $ev1 in !eng:example.com\nReason: Duplicate')
    expect(redacted.data).toEqual({ roomId: ROOM, redactedEventId: '$ev1', eventId: '$red1' })

    const created = await run(matrix, 'rooms.create', {
      name: 'Launch', topic: 'Release war room', visibility: 'private', invite: ['@alice:example.com'],
    }, context)
    expect(created.preview).toBe('Create private Matrix room "Launch"\nTopic: Release war room\nInvite: @alice:example.com')
    expect(created.data).toEqual({ roomId: '!new:example.com', name: 'Launch' })

    const joined = await run(matrix, 'rooms.join', { roomIdOrAlias: '#ops:example.com' }, context)
    expect(joined.preview).toBe('Join Matrix room #ops:example.com')
    expect(joined.data).toEqual({ roomId: '!ops:example.com' })

    const left = await run(matrix, 'rooms.leave', { roomId: ROOM }, context)
    expect(left.preview).toBe('Leave Matrix room !eng:example.com')
    expect(left.data).toEqual({ roomId: ROOM, left: true })

    expect(server.received.map(request => [request.method, request.body.toString()])).toEqual([
      ['PUT', JSON.stringify({ msgtype: 'm.text', body: 'Build passed', 'm.relates_to': { 'm.in_reply_to': { event_id: '$ev0' } } })],
      ['PUT', JSON.stringify({ reason: 'Duplicate' })],
      ['POST', JSON.stringify({ name: 'Launch', visibility: 'private', topic: 'Release war room', invite: ['@alice:example.com'] })],
      ['POST', '{}'],
      ['POST', '{}'],
    ])
  })

  it('reports 404, 403, and answers in an unknown format', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (path === '/_matrix/client/v3/joined_rooms') return { json: { joined_rooms: 'not-an-array' } }
      if (path === '/_matrix/client/v3/rooms/!missing:example.com/state') {
        return { status: 403, json: { errcode: 'M_FORBIDDEN', error: 'M_FORBIDDEN: You don\'t have permission to view the room state.' } }
      }
      if (method === 'POST' && path === '/_matrix/client/v3/join/#missing:example.com') {
        return { status: 404, json: { errcode: 'M_NOT_FOUND', error: 'M_NOT_FOUND: Room with alias not found.' } }
      }
      return undefined
    }))
    const context = appContext(matrix, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(matrix, 'rooms.join', { roomIdOrAlias: '#missing:example.com' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(matrix, 'rooms.read', { roomId: '!missing:example.com' }, context)).rejects.toMatchObject({ problem: 'forbidden', status: 403 })
    await expect(run(matrix, 'rooms.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('merges delta sync into messages.recent for cached initial syncs, redactions, and leaves', async () => {
    const leftRoom = '!left:example.com'
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/_matrix/client/v3/sync') return undefined
      if (query.get('since') === null) {
        return {
          json: {
            next_batch: 's10',
            rooms: {
              join: {
                [ROOM]: {
                  state: { events: [{ type: 'm.room.name', state_key: '', content: { name: 'Engineering' } }] },
                  timeline: { events: [msgEvent(1, 'Kept', 1_766_570_400_000), msgEvent(2, 'ToRedact', 1_766_570_405_000)] },
                },
                [leftRoom]: {
                  state: { events: [{ type: 'm.room.name', state_key: '', content: { name: 'Old Room' } }] },
                  timeline: { events: [msgEvent(3, 'Gone', 1_766_570_406_000)] },
                },
              },
            },
          },
        }
      }
      if (query.get('since') === 's10') {
        return {
          json: {
            next_batch: 's11',
            rooms: {
              leave: { [leftRoom]: {} },
              join: {
                [ROOM]: {
                  timeline: {
                    events: [
                      {
                        event_id: '$red2',
                        type: 'm.room.redaction',
                        sender: '@alice:example.com',
                        origin_server_ts: 1_766_570_410_000,
                        redacts: '$ev2',
                        content: { redacts: '$ev2', reason: 'Removed' },
                      },
                      msgEvent(4, 'Newest', 1_766_570_420_000),
                    ],
                  },
                },
              },
            },
          },
        }
      }
      return undefined
    }))
    const context = appContext(matrix, { baseUrl: server.url, values: { token: TOKEN } })
    const recent = await run(matrix, 'messages.recent', {}, context)
    expect(recent.data).toMatchObject([
      { eventId: '$ev4', roomId: ROOM, room: 'Engineering', body: 'Newest' },
      { eventId: '$ev2', roomId: ROOM, room: 'Engineering', type: 'm.room.message', body: '' },
      { eventId: '$ev1', roomId: ROOM, room: 'Engineering', body: 'Kept' },
    ])
  })

  it('polls sync with next_batch: first poll catches up past cached initial sync and next returns only new messages', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/_matrix/client/v3/sync') return undefined
      if (query.get('since') === null) {
        return { json: { next_batch: 's99', rooms: { join: { [ROOM]: { timeline: { events: [msgEvent(1, 'Stale')] } } } } } }
      }
      if (query.get('since') === 's99') {
        return { json: { next_batch: 's100', rooms: { join: { [ROOM]: { timeline: { events: [msgEvent(1, 'BeforePoll')] } } } } } }
      }
      if (query.get('since') === 's100') {
        return {
          json: {
            next_batch: 's101',
            rooms: {
              join: {
                [ROOM]: {
                  timeline: {
                    events: [
                      msgEvent(3, 'Second', 1_766_570_420_000),
                      { event_id: '$m1', type: 'm.room.member', sender: '@bob:example.com', origin_server_ts: 1_766_570_415_000, content: {} },
                      msgEvent(2, 'First', 1_766_570_410_000),
                    ],
                  },
                },
              },
            },
          },
        }
      }
      if (query.get('since') === 's101') return { json: { next_batch: 's101' } }
      return undefined
    }))
    const context = appContext(matrix, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await matrix.events?.poll?.(context, undefined)
    expect(first).toEqual({ events: [], cursor: 's100' })
    const next = await matrix.events?.poll?.(context, first?.cursor)
    expect(next?.cursor).toBe('s101')
    expect(next?.events.map(event => [event.id, event.trigger, event.actor, event.data['body']])).toEqual([
      ['message.received/$ev2', 'message.received', '@alice:example.com', 'First'],
      ['message.received/$ev3', 'message.received', '@alice:example.com', 'Second'],
    ])
    const quiet = await matrix.events?.poll?.(context, next?.cursor)
    expect(quiet).toEqual({ events: [], cursor: 's101' })
  })

  it('exposes valid JSON Schemas for every operation', () => {
    for (const op of matrix.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('matches presentation views, result fields, drafts, and room scope against real answers', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/_matrix/client/v3/joined_rooms') return { json: { joined_rooms: [ROOM] } }
      if (path === `/_matrix/client/v3/rooms/${ROOM}/state`) {
        return {
          json: [
            { type: 'm.room.name', state_key: '', content: { name: 'Engineering' } },
            { type: 'm.room.topic', state_key: '', content: { topic: 'Release updates' } },
            { type: 'm.room.canonical_alias', state_key: '', content: { alias: '#eng:example.com' } },
            { type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } },
            { type: 'm.room.member', state_key: '@alice:example.com', content: { membership: 'join' } },
          ],
        }
      }
      if (path === `/_matrix/client/v3/rooms/${ROOM}/messages`) {
        if (query.get('from') === null) return { json: { start: '18446744073709551615', end: '36', chunk: [msgEvent(1, 'Shipped')] } }
        return { json: { start: '36', chunk: [] } }
      }
      if (path === '/_matrix/client/v3/sync') {
        if (query.get('since') === 's200') return { json: { next_batch: 's200' } }
        return {
          json: {
            next_batch: 's200',
            rooms: {
              join: {
                [ROOM]: {
                  state: { events: [{ type: 'm.room.name', state_key: '', content: { name: 'Engineering' } }] },
                  timeline: { events: [msgEvent(1, 'Older', 1_766_570_400_000), msgEvent(2, 'Newest', 1_766_570_420_000)] },
                },
              },
            },
          },
        }
      }
      return undefined
    }))
    const context = appContext(matrix, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = matrix.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#000000')

    for (const view of presentation.views) {
      expect(view.title.en.trim()).not.toBe('')
      expect(view.title.zh.trim()).not.toBe('')
      expect(view.empty.en.trim()).not.toBe('')
      expect(view.empty.zh.trim()).not.toBe('')
      const out = await run(matrix, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }
    const recent = await run(matrix, 'messages.recent', {}, context)
    expect(recent.data).toMatchObject([
      { eventId: '$ev2', roomId: ROOM, room: 'Engineering', body: 'Newest' },
      { eventId: '$ev1', roomId: ROOM, room: 'Engineering', body: 'Older' },
    ])

    const readIds = matrix.operations.filter(op => op.effect === 'read').map(op => op.id).toSorted()
    expect(Object.keys(presentation.results).toSorted()).toEqual(readIds)

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'rooms.list': {},
      'rooms.read': { roomId: ROOM },
      'messages.recent': {},
      'messages.list': { roomId: ROOM },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(matrix, opId, sampleInputs[opId], context)
      const row = Array.isArray(out.data) ? out.data[0] : out.data
      for (const field of resultFields(view)) {
        expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['messages.send', 'rooms.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = matrix.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    const { scope } = presentation
    expect(scope).toMatchObject({ operation: 'rooms.list', value: 'roomId', parameter: 'roomId' })
    if (scope !== undefined) {
      const choices = await run(matrix, scope.operation, scope.input, context)
      expect(Array.isArray(choices.data) && readField(choices.data[0], scope.value)).toBe(ROOM)
    }
  })
})

describe('Matrix limited to chosen rooms', () => {
  it('redacts only an event that lies in the chosen room, and keeps the messages of a named room', async () => {
    let room = '!other:example.com'
    const server = await appServer(product(({ path, method }) => {
      if (path.endsWith('/event/$e')) return { json: { room_id: room } }
      if (path.endsWith('/messages')) return { json: { chunk: [msgEvent(1)], start: 's' } }
      return method === 'PUT' ? { json: { event_id: '$r' } } : undefined
    }))
    const context = appContext(matrix, { baseUrl: server.url, values: { token: TOKEN } })
    const redact = () => runLimited(matrix, 'messages.redact', { roomId: ROOM, eventId: '$e' }, context, [ROOM])
    await expect(redact()).rejects.toThrow('is not inside them')
    expect(server.received.filter(request => request.method === 'PUT')).toEqual([])
    room = ROOM
    await expect(redact()).resolves.toMatchObject({ data: { eventId: '$r' } })
    const read = await runLimited(matrix, 'messages.list', { roomId: ROOM }, context, [ROOM])
    expect(read.data).toHaveLength(1)
    expect(read.omitted).toBeUndefined()
  })
})
