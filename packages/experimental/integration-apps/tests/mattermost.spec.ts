import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { mattermost } from '../src/apps/mattermost.ts'
import { appContext, appServer, run, runLimited, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'mm-pat-test'

const post = (id: string, message: string, createAt: number, extra: object = {}): object => ({
  id,
  channel_id: 'ch1',
  user_id: 'u1',
  root_id: '',
  message,
  create_at: createAt,
  update_at: createAt,
  delete_at: 0,
  ...extra,
})

function postList(items: readonly { readonly id: string }[]): object {
  const posts: Record<string, object> = {}
  for (const item of items) posts[item.id] = item
  return { order: items.map(item => item.id), posts }
}

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Bearer ${TOKEN}`
    ? routes(request)
    : { status: 401, json: { id: 'api.context.session_expired.app_error', message: 'Invalid session' } }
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

describe('Mattermost', () => {
  it('has valid bilingual metadata, strict schemas, and previews', () => {
    expect(mattermost.id).toBe('mattermost')
    for (const op of mattermost.operations) {
      expect(op.title.en.trim()).not.toBe('')
      expect(op.title.zh.trim()).not.toBe('')
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object', additionalProperties: false })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks sign-in with Bearer token, returns version header, and rejects 401', async () => {
    const server = await appServer(product(({ path }) => path === '/api/v4/users/me'
      ? { headers: { 'x-version-id': '10.4.1' }, json: { id: 'u1', username: 'mia' } }
      : undefined))
    await expect(mattermost.check(appContext(mattermost, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({
      account: 'mia', version: '10.4.1',
    })
    await expect(mattermost.check(appContext(mattermost, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out', status: 401,
    })
  })

  it('lists channel posts across two pages and reports more', async () => {
    const all = Array.from({ length: 70 }, (_, index) => post(`p${index + 1}`, `Message ${index + 1}`, 1_766_570_000_000 + index * 1_000))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/v4/channels/ch1/posts') return undefined
      const page = Number(query.get('page'))
      const perPage = Number(query.get('per_page'))
      return { json: postList(all.slice(page * perPage, (page + 1) * perPage) as Array<{ id: string }>) }
    }))
    const context = appContext(mattermost, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 65 })
    const result = await run(mattermost, 'posts.list', { channelId: 'ch1' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(65)
    expect(server.received.map(request => request.query.get('page'))).toEqual(['0', '1'])
  })

  it('executes every read operation and reports 404 for missing items', async () => {
    const server = await appServer(product(({ method, path, body }) => {
      if (path === '/api/v4/users/me/teams') {
        return { json: [{ id: 't1', name: 'acme', display_name: 'Acme', description: 'Main team' }] }
      }
      if (path === '/api/v4/users/me/teams/t1/channels') {
        return {
          json: [{
            id: 'ch1', team_id: 't1', name: 'engineering', display_name: 'Engineering', type: 'O',
            header: 'Eng chat', purpose: 'Builds', delete_at: 0,
          }],
        }
      }
      if (path === '/api/v4/posts/p1/thread') {
        return {
          json: postList([
            post('p2', 'Reply', 1_766_570_002_000, { root_id: 'p1' }),
            post('p1', 'Root', 1_766_570_001_000),
          ] as Array<{ id: string }>),
        }
      }
      if (method === 'POST' && path === '/api/v4/teams/t1/posts/search' && (JSON.parse(body.toString()) as { readonly terms?: string }).terms === 'release') {
        return { json: postList([post('p3', 'Release ready', 1_766_570_003_000)] as Array<{ id: string }>) }
      }
      return undefined
    }))
    const context = appContext(mattermost, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(mattermost, 'teams.list', {}, context)).resolves.toMatchObject({
      more: false, data: [{ id: 't1', name: 'acme', displayName: 'Acme' }],
    })
    await expect(run(mattermost, 'channels.list', { teamId: 't1' }, context)).resolves.toMatchObject({
      more: false, data: [{ id: 'ch1', name: 'engineering', type: 'O' }],
    })
    await expect(run(mattermost, 'posts.thread', { postId: 'p1' }, context)).resolves.toMatchObject({
      more: false, data: [{ id: 'p1', message: 'Root' }, { id: 'p2', message: 'Reply', rootId: 'p1' }],
    })
    await expect(run(mattermost, 'posts.search', { teamId: 't1', query: 'release' }, context)).resolves.toMatchObject({
      more: false, data: [{ id: 'p3', message: 'Release ready' }],
    })
    await expect(run(mattermost, 'posts.thread', { postId: 'missing99' }, context)).rejects.toMatchObject({
      problem: 'not-found', status: 404,
    })
  })

  it('previews and sends every write operation accurately', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/v4/posts') return { status: 201, json: post('p10', 'Hello team', 1_766_570_010_000, { root_id: 'p1' }) }
      if (method === 'PUT' && path === '/api/v4/posts/p10/patch') return { json: post('p10', 'Updated text', 1_766_570_010_000) }
      if (method === 'DELETE' && path === '/api/v4/posts/p10') return { json: { status: 'OK' } }
      if (method === 'GET' && path === '/api/v4/users/me') return { json: { id: 'u1', username: 'mia' } }
      if (method === 'POST' && path === '/api/v4/reactions') return { status: 201, json: { user_id: 'u1', post_id: 'p1', emoji_name: 'thumbsup' } }
      return undefined
    }))
    const context = appContext(mattermost, { baseUrl: server.url, values: { token: TOKEN } })

    const sent = await run(mattermost, 'posts.send', { channelId: 'ch1', message: 'Hello team', rootId: 'p1' }, context)
    expect(sent.preview).toBe('Reply in Mattermost channel ch1 (thread p1)\n\nHello team')

    const edited = await run(mattermost, 'posts.edit', { postId: 'p10', message: 'Updated text' }, context)
    expect(edited.preview).toBe('Edit Mattermost post p10\n\nUpdated text')

    const deleted = await run(mattermost, 'posts.delete', { postId: 'p10' }, context)
    expect(deleted.preview).toBe('Delete Mattermost post p10')
    expect(deleted.data).toEqual({ deleted: 'p10' })

    const reacted = await run(mattermost, 'reactions.add', { postId: 'p1', emojiName: 'thumbsup' }, context)
    expect(reacted.preview).toBe('React with :thumbsup: on Mattermost post p1')

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      ['POST', '/api/v4/posts', '{"channel_id":"ch1","message":"Hello team","root_id":"p1"}'],
      ['PUT', '/api/v4/posts/p10/patch', '{"message":"Updated text"}'],
      ['DELETE', '/api/v4/posts/p10', ''],
      ['GET', '/api/v4/users/me', ''],
      ['POST', '/api/v4/reactions', '{"user_id":"u1","post_id":"p1","emoji_name":"thumbsup"}'],
    ])
  })

  it('rejects unknown server answer format', async () => {
    const server = await appServer(product(() => ({ json: { unexpected: true } })))
    const context = appContext(mattermost, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(mattermost, 'posts.list', { channelId: 'ch1' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls only new posts after the cursor and resolves author usernames', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (path === '/api/v4/users/me/teams') return { json: [{ id: 't1', name: 'acme', display_name: 'Acme' }] }
      if (path === '/api/v4/users/me/teams/t1/channels') {
        return {
          json: [
            { id: 'ch1', team_id: 't1', name: 'alerts', display_name: 'Alerts', type: 'O', last_post_at: 1_766_570_050_000, delete_at: 0 },
            { id: 'ch2', team_id: 't1', name: 'quiet', display_name: 'Quiet', type: 'O', last_post_at: 1_766_560_000_000, delete_at: 0 },
          ],
        }
      }
      if (path === '/api/v4/channels/ch1/posts') {
        return {
          json: postList([
            post('pold', 'Old', 1_766_569_000_000),
            post('pnew', 'Deploy finished', 1_766_570_050_000),
          ] as Array<{ id: string }>),
        }
      }
      if (method === 'POST' && path === '/api/v4/users/ids') return { json: [{ id: 'u1', username: 'mia' }] }
      return undefined
    }))
    const context = appContext(mattermost, { baseUrl: server.url, values: { token: TOKEN } })
    const first = await mattermost.events?.poll?.(context, undefined)
    expect(first?.events).toEqual([])
    const next = await mattermost.events?.poll?.(context, '1766570000000')
    expect(next?.events.map(event => [event.id, event.subject, event.actor, event.title])).toEqual([
      ['post.created/pnew', 'alerts', 'mia', 'Deploy finished'],
    ])
    expect(next?.cursor).toBe('1766570050000')
  })

  it('verifies outgoing webhook token in JSON and form payloads and matches poll ids', () => {
    const webhook = mattermost.events?.webhook
    const jsonDelivery = {
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({
        token: 'mm-hook-secret',
        channel_id: 'ch1',
        channel_name: 'alerts',
        user_name: 'mia',
        post_id: 'pnew',
        text: 'Deploy finished',
        timestamp: 1_766_570_050,
      })),
    }
    expect(webhook?.verify(jsonDelivery, 'mm-hook-secret')).toBe(true)
    expect(webhook?.verify(jsonDelivery, 'other-secret')).toBe(false)
    expect(webhook?.verify({
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ channel_id: 'ch1', channel_name: 'alerts', user_name: 'mia', post_id: 'pnew', text: 'hi', timestamp: 1_766_570_050 })),
    }, 'mm-hook-secret')).toBe(false)
    expect(webhook?.read(jsonDelivery).map(event => [event.id, event.actor, event.at])).toEqual([
      ['post.created/pnew', 'mia', 1_766_570_050_000],
    ])

    const formDelivery = {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: Buffer.from('token=mm-hook-secret&channel_id=ch1&channel_name=alerts&user_name=leo&post_id=p22&text=All+green&timestamp=1766570060'),
    }
    expect(webhook?.verify(formDelivery, 'mm-hook-secret')).toBe(true)
    expect(webhook?.read(formDelivery).map(event => [event.id, event.data['text']])).toEqual([['post.created/p22', 'All green']])
    expect(() => webhook?.read({ headers: { 'content-type': 'application/json' }, body: Buffer.from('{') })).toThrow()
  })

  it('matches presentation views, result fields, drafts, and channel scope against real answers', async () => {
    const channelRow = {
      id: 'ch1', team_id: 't1', name: 'engineering', display_name: 'Engineering', type: 'O',
      header: 'Eng chat', purpose: 'Builds', last_post_at: 1_766_570_050_000, delete_at: 0,
    }
    const server = await appServer(product(({ method, path }) => {
      if (path === '/api/v4/users/me/teams') {
        return { json: [{ id: 't1', name: 'acme', display_name: 'Acme', description: 'Main team' }] }
      }
      if (path === '/api/v4/users/me/channels' || path === '/api/v4/users/me/teams/t1/channels') {
        return { json: [channelRow] }
      }
      if (path === '/api/v4/channels/ch1/posts') {
        return { json: postList([post('p1', 'Build green', 1_766_570_050_000)] as Array<{ id: string }>) }
      }
      if (path === '/api/v4/posts/p1/thread') {
        return { json: postList([post('p1', 'Build green', 1_766_570_050_000)] as Array<{ id: string }>) }
      }
      if (method === 'POST' && path === '/api/v4/teams/t1/posts/search') {
        return { json: postList([post('p1', 'Build green', 1_766_570_050_000)] as Array<{ id: string }>) }
      }
      if (method === 'POST' && path === '/api/v4/users/ids') {
        return { json: [{ id: 'u1', username: 'mia' }] }
      }
      return undefined
    }))
    const context = appContext(mattermost, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = mattermost.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#0058cc')

    for (const view of presentation.views) {
      expect(view.title.en.trim()).not.toBe('')
      expect(view.title.zh.trim()).not.toBe('')
      expect(view.empty.en.trim()).not.toBe('')
      expect(view.empty.zh.trim()).not.toBe('')
      const out = await run(mattermost, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const readIds = mattermost.operations.filter(op => op.effect === 'read').map(op => op.id).toSorted()
    expect(Object.keys(presentation.results).toSorted()).toEqual(readIds)

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'teams.list': {},
      'channels.list': {},
      'posts.recent': {},
      'posts.list': { channelId: 'ch1' },
      'posts.thread': { postId: 'p1' },
      'posts.search': { teamId: 't1', query: 'Build' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(mattermost, opId, sampleInputs[opId], context)
      const row = Array.isArray(out.data) ? out.data[0] : out.data
      for (const field of resultFields(view)) {
        expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
      }
    }

    const sendIds = mattermost.operations.filter(op => op.effect === 'send').map(op => op.id).toSorted()
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(sendIds)
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = mattermost.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    const { scope } = presentation
    expect(scope).toMatchObject({ operation: 'channels.list', value: 'id', label: 'displayName', parameter: 'channelId' })
    if (scope !== undefined && scope.label !== undefined) {
      const choices = await run(mattermost, scope.operation, scope.input, context)
      expect(Array.isArray(choices.data) && readField(choices.data[0], scope.value)).toBe('ch1')
      expect(Array.isArray(choices.data) && readField(choices.data[0], scope.label)).toBe('Engineering')
    }
  })
})

describe('Mattermost limited to chosen channels', () => {
  it('replies only in a thread of a chosen channel', async () => {
    const server = await appServer(product(({ path, method }) => {
      if (method === 'POST') return { json: post('p2', 'hi', 2) }
      return path === '/api/v4/posts/root1' ? { json: post('root1', 'root', 1, { channel_id: 'chanother' }) } : undefined
    }))
    const context = appContext(mattermost, { baseUrl: server.url, values: { token: TOKEN } })
    const send = (extra: object, allowed: readonly string[]) => runLimited(mattermost, 'posts.send', { channelId: 'chanmine', message: 'hi', ...extra }, context, allowed)
    await expect(send({ rootId: 'root1' }, ['chanmine'])).rejects.toThrow('is not inside them')
    expect(server.received.filter(request => request.method === 'POST')).toEqual([])
    await expect(send({ rootId: 'root1' }, ['chanmine', 'chanother'])).resolves.toBeDefined()
    await expect(send({}, ['chanmine'])).resolves.toBeDefined()
  })
})
