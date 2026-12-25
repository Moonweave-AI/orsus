import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { zulip } from '../src/apps/zulip.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const EMAIL = 'bot@example.com'
const API_KEY = 'zulip-api-key-test'
const AUTH = `Basic ${Buffer.from(`${EMAIL}:${API_KEY}`).toString('base64')}`

const message = (id: number, content: string, timestamp = 1_766_570_000 + id): object => ({
  id,
  sender_full_name: 'Mia Chen',
  sender_email: 'mia@example.com',
  type: 'stream',
  display_recipient: 'engineering',
  subject: 'release',
  content,
  timestamp,
})

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === AUTH
    ? routes(request)
    : { status: 401, json: { result: 'error', msg: 'Invalid API key' } }
}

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

describe('Zulip', () => {
  it('has valid bilingual metadata, strict schemas, and previews', () => {
    expect(zulip.id).toBe('zulip')
    for (const op of zulip.operations) {
      expect(op.title.en.trim()).not.toBe('')
      expect(op.title.zh.trim()).not.toBe('')
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object', additionalProperties: false })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks sign-in with Basic auth and rejects 401', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/v1/users/me') return { json: { email: EMAIL, full_name: 'Bot' } }
      return path === '/api/v1/server_settings' ? { json: { zulip_version: '10.0' } } : undefined
    }))
    await expect(zulip.check(appContext(zulip, { baseUrl: server.url, values: { email: EMAIL, apiKey: API_KEY } }))).resolves.toEqual({
      account: EMAIL, version: '10.0',
    })
    await expect(zulip.check(appContext(zulip, { baseUrl: server.url, values: { email: EMAIL, apiKey: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out', status: 401,
    })
  })

  it('lists messages across two cursor pages and reports more', async () => {
    const all = Array.from({ length: 60 }, (_, index) => message(index + 1, `Message ${index + 1}`))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/v1/messages') return undefined
      const anchor = query.get('anchor')
      if (anchor === 'newest') {
        return { json: { messages: all.slice(10, 60), found_newest: true, found_oldest: false } }
      }
      const beforeId = Number(anchor)
      const slice = all.filter((_, index) => index + 1 < beforeId)
      return { json: { messages: slice, found_newest: false, found_oldest: true } }
    }))
    const context = appContext(zulip, { baseUrl: server.url, values: { email: EMAIL, apiKey: API_KEY }, maxItems: 55 })
    const result = await run(zulip, 'messages.list', { channel: 'engineering', query: 'Message' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(55)
    expect(server.received.map(request => request.query.get('anchor'))).toEqual(['newest', '11'])
    expect(server.received[0]?.query.get('narrow')).toBe('[{"operator":"stream","operand":"engineering"},{"operator":"search","operand":"Message"}]')
  })

  it('executes every read operation and reports 404 for missing items', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v1/users/me/subscriptions') {
        return { json: { subscriptions: [{ stream_id: 7, name: 'engineering', description: 'Core eng', invite_only: false }] } }
      }
      if (path === '/api/v1/get_stream_id' && query.get('stream') === 'engineering') {
        return { json: { result: 'success', stream_id: 7 } }
      }
      if (path === '/api/v1/users/me/7/topics') {
        return { json: { topics: [{ name: 'release', max_id: 42 }] } }
      }
      return undefined
    }))
    const context = appContext(zulip, { baseUrl: server.url, values: { email: EMAIL, apiKey: API_KEY } })
    await expect(run(zulip, 'channels.list', {}, context)).resolves.toMatchObject({
      more: false, data: [{ id: 7, name: 'engineering', private: false }],
    })
    await expect(run(zulip, 'topics.list', { channel: 'engineering' }, context)).resolves.toMatchObject({
      more: false, data: [{ channel: 'engineering', topic: 'release', latestMessageId: 42 }],
    })
    await expect(run(zulip, 'topics.list', { channel: 'missing' }, context)).rejects.toMatchObject({
      problem: 'not-found', status: 404,
    })
  })

  it('previews and sends every write operation as form-encoded requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/v1/messages') return { json: { result: 'success', id: 101 } }
      if (method === 'PATCH' && path === '/api/v1/messages/101') return { json: { result: 'success' } }
      if (method === 'DELETE' && path === '/api/v1/messages/101') return { json: { result: 'success' } }
      if (method === 'POST' && path === '/api/v1/messages/101/reactions') return { json: { result: 'success' } }
      return undefined
    }))
    const context = appContext(zulip, { baseUrl: server.url, values: { email: EMAIL, apiKey: API_KEY } })

    const chMsg = await run(zulip, 'messages.send-channel', { channel: 'engineering', topic: 'release', content: 'Ready to ship' }, context)
    expect(chMsg.preview).toBe('Send a Zulip message to #engineering › release\n\nReady to ship')
    expect(chMsg.data).toEqual({ id: 101 })

    const dmMsg = await run(zulip, 'messages.send-direct', { to: ['mia@example.com'], content: 'Check staging' }, context)
    expect(dmMsg.preview).toBe('Send a Zulip direct message to mia@example.com\n\nCheck staging')

    const edited = await run(zulip, 'messages.edit', { messageId: 101, topic: 'release-v2', content: 'Shipped' }, context)
    expect(edited.preview).toBe('Edit Zulip message 101\nTopic: release-v2\n\nShipped')

    const deleted = await run(zulip, 'messages.delete', { messageId: 101 }, context)
    expect(deleted.preview).toBe('Delete Zulip message 101')

    const reacted = await run(zulip, 'reactions.add', { messageId: 101, emojiName: 'thumbs_up' }, context)
    expect(reacted.preview).toBe('React with :thumbs_up: on Zulip message 101')

    expect(server.received.map(request => [request.method, request.path, request.headers['content-type'], request.body.toString()])).toEqual([
      ['POST', '/api/v1/messages', 'application/x-www-form-urlencoded', 'type=stream&to=engineering&topic=release&content=Ready+to+ship'],
      ['POST', '/api/v1/messages', 'application/x-www-form-urlencoded', 'type=direct&to=%5B%22mia%40example.com%22%5D&content=Check+staging'],
      ['PATCH', '/api/v1/messages/101', 'application/x-www-form-urlencoded', 'content=Shipped&topic=release-v2'],
      ['DELETE', '/api/v1/messages/101', undefined, ''],
      ['POST', '/api/v1/messages/101/reactions', 'application/x-www-form-urlencoded', 'emoji_name=thumbs_up'],
    ])
  })

  it('rejects unknown server answer format', async () => {
    const server = await appServer(product(() => ({ json: { subscriptions: 'not-an-array' } })))
    const context = appContext(zulip, { baseUrl: server.url, values: { email: EMAIL, apiKey: API_KEY } })
    await expect(run(zulip, 'channels.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls only new messages after the cursor', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/v1/messages') return undefined
      if (query.get('anchor') === 'newest') {
        return { json: { messages: [message(10, 'Initial')], found_newest: true, found_oldest: false } }
      }
      return { json: { messages: [message(10, 'Initial'), message(11, 'New alert')], found_newest: true, found_oldest: false } }
    }))
    const context = appContext(zulip, { baseUrl: server.url, values: { email: EMAIL, apiKey: API_KEY } })
    const first = await zulip.events?.poll?.(context, undefined)
    expect(first).toEqual({ events: [], cursor: '10' })
    const next = await zulip.events?.poll?.(context, first?.cursor)
    expect(next?.events.map(event => [event.id, event.subject, event.actor, event.title])).toEqual([
      ['message.received/11', '#engineering › release', 'mia@example.com', 'New alert'],
    ])
    expect(next?.cursor).toBe('11')
  })

  it('verifies outgoing webhook token and produces ids matching poll', () => {
    const webhook = zulip.events?.webhook
    const delivery = {
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({
        token: 'zulip-hook-secret',
        trigger: 'mention',
        data: '@**Bot** New alert',
        message: message(11, 'New alert'),
      })),
    }
    expect(webhook?.verify(delivery, 'zulip-hook-secret')).toBe(true)
    expect(webhook?.verify(delivery, 'wrong-secret')).toBe(false)
    expect(webhook?.verify({
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ trigger: 'mention', message: message(11, 'New alert') })),
    }, 'zulip-hook-secret')).toBe(false)
    expect(webhook?.read(delivery).map(event => [event.id, event.actor, event.subject])).toEqual([
      ['message.received/11', 'mia@example.com', '#engineering › release'],
    ])
    expect(() => webhook?.read({ headers: {}, body: Buffer.from('{') })).toThrow()
  })

  it('matches presentation views, result fields, drafts, and unified channel scope against real answers', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/v1/users/me/subscriptions') {
        return { json: { subscriptions: [{ stream_id: 7, name: 'engineering', description: 'Core eng', invite_only: false }] } }
      }
      if (path === '/api/v1/get_stream_id' && query.get('stream') === 'engineering') {
        return { json: { result: 'success', stream_id: 7 } }
      }
      if (path === '/api/v1/users/me/7/topics') {
        return { json: { topics: [{ name: 'release', max_id: 42 }] } }
      }
      if (path === '/api/v1/messages') {
        return { json: { messages: [message(11, 'New alert')], found_newest: true, found_oldest: true } }
      }
      return undefined
    }))
    const context = appContext(zulip, { baseUrl: server.url, values: { email: EMAIL, apiKey: API_KEY } })
    const presentation = zulip.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#6492fe')

    for (const view of presentation.views) {
      expect(view.title.en.trim()).not.toBe('')
      expect(view.title.zh.trim()).not.toBe('')
      expect(view.empty.en.trim()).not.toBe('')
      expect(view.empty.zh.trim()).not.toBe('')
      const out = await run(zulip, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }
    const narrows = server.received.filter(req => req.path === '/api/v1/messages').map(req => req.query.get('narrow'))
    expect(narrows).toContain('[{"operator":"is","operand":"unread"}]')
    expect(narrows).toContain('[{"operator":"is","operand":"mentioned"}]')

    const readIds = zulip.operations.filter(op => op.effect === 'read').map(op => op.id).toSorted()
    expect(Object.keys(presentation.results).toSorted()).toEqual(readIds)

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'channels.list': {},
      'topics.list': { channel: 'engineering' },
      'messages.list': { channel: 'engineering' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(zulip, opId, sampleInputs[opId], context)
      const row = Array.isArray(out.data) ? out.data[0] : out.data
      for (const field of resultFields(view)) {
        expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
      }
    }

    const sendIds = zulip.operations.filter(op => op.effect === 'send').map(op => op.id).toSorted()
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(sendIds)
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = zulip.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    const { scope } = presentation
    expect(scope).toMatchObject({ operation: 'channels.list', value: 'name', parameter: 'channel' })
    if (scope !== undefined) {
      const choices = await run(zulip, scope.operation, scope.input, context)
      expect(Array.isArray(choices.data) && readField(choices.data[0], scope.value)).toBe('engineering')
    }
  })
})
