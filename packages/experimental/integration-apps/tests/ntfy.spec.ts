import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ntfy } from '../src/apps/ntfy.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'tk_test_token'

const UNAUTHORIZED: Answer = {
  status: 401,
  json: { code: 40101, http: 401, error: 'unauthorized', link: 'https://ntfy.sh/docs/publish/#authentication' },
}

const FORBIDDEN: Answer = {
  status: 403,
  json: { code: 40301, http: 403, error: 'forbidden', link: 'https://ntfy.sh/docs/publish/#authentication' },
}

const NDJSON_HEADERS: Readonly<Record<string, string>> = { 'content-type': 'application/x-ndjson; charset=utf-8' }

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return (request) => {
    const auth = request.headers['authorization']
    if (auth !== undefined && auth !== `Bearer ${TOKEN}`) return UNAUTHORIZED
    if (auth === undefined && request.path !== '/v1/health' && request.path !== '/v1/account') return FORBIDDEN
    return routes(request)
  }
}

const ntfyRow = (id: string, message: string, time = 1_766_570_400, topic = 'deploys') => ({
  id,
  time,
  expires: time + 43_200,
  event: 'message',
  topic,
  title: 'Deploy',
  message,
  priority: 4,
  tags: ['rocket'],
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

describe('ntfy', () => {
  it('checks sign-in, handles anonymous accounts, and refuses invalid credentials on /v1/health', async () => {
    const server = await appServer(product(({ path, headers }) => {
      if (path === '/v1/health') return { json: { healthy: true, role: 'active' } }
      if (path === '/v1/account') {
        if (headers['authorization'] === undefined) {
          return { json: { username: '*', role: 'anonymous', limits: { messages: 250 }, stats: { messages: 0, messages_remaining: 250 } } }
        }
        return { json: { username: 'ops', role: 'user', limits: { messages: 250 }, stats: { messages: 1, messages_remaining: 249 } } }
      }
      return undefined
    }))
    await expect(ntfy.check(appContext(ntfy, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({ account: 'ops' })
    await expect(ntfy.check(appContext(ntfy, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
    await expect(ntfy.check(appContext(ntfy, { baseUrl: server.url, method: 'password', values: { user: 'ops', password: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
    const anonContext = appContext(ntfy, { baseUrl: server.url, method: 'none' })
    await expect(ntfy.check(anonContext)).resolves.toEqual({ account: new URL(server.url).host })
    await expect(run(ntfy, 'account.read', {}, anonContext)).resolves.toMatchObject({ data: { username: 'anonymous', role: 'anonymous' } })
    await expect(run(ntfy, 'messages.poll', { topic: 'deploys' }, anonContext)).rejects.toMatchObject({ problem: 'forbidden', status: 403 })
  })

  it('reads health, account limits, and cached topic messages with maxItems, truncation header, scheduled flag, and multi-topic', async () => {
    const ndjson = [
      JSON.stringify(ntfyRow('m1', 'First deploy', 1_766_570_401)),
      JSON.stringify({ id: 'clr0', time: 1_766_570_401, expires: 1_766_613_601, event: 'message_clear', topic: 'deploys', sequence_id: 'm1' }),
      JSON.stringify(ntfyRow('m2', 'Second deploy', 1_766_570_402)),
      JSON.stringify({ id: 'del0', time: 1_766_570_402, expires: 1_766_613_602, event: 'message_delete', topic: 'deploys', sequence_id: 'm2' }),
      JSON.stringify(ntfyRow('m3', 'Third deploy', 1_766_570_403)),
    ].join('\n')
    const server = await appServer(product(({ path, query }) => {
      if (path === '/v1/health') return { json: { healthy: true, role: 'active' } }
      if (path === '/v1/account') {
        return { json: { username: 'ops', role: 'user', limits: { messages: 250 }, stats: { messages: 10, messages_remaining: 240 } } }
      }
      if (path === '/deploys/json' && query.get('poll') === '1') {
        const extra = query.get('sched') === '1' ? `${JSON.stringify(ntfyRow('m4', 'Scheduled deploy', 1_766_572_000))}\n` : ''
        return { headers: NDJSON_HEADERS, body: `${ndjson}\n${extra}` }
      }
      if (path === '/truncated/json' && query.get('poll') === '1') {
        return {
          headers: { ...NDJSON_HEADERS, 'x-messages-truncated': '1' },
          body: `${JSON.stringify(ntfyRow('m1', 'Truncated replay', 1_766_570_401, 'truncated'))}\n`,
        }
      }
      if (path === '/deploys,alerts/json' && query.get('poll') === '1') {
        const lines = [
          JSON.stringify(ntfyRow('m1', 'Deploy ok', 1_766_570_401, 'deploys')),
          JSON.stringify(ntfyRow('a1', 'CPU high', 1_766_570_402, 'alerts')),
        ]
        return { headers: NDJSON_HEADERS, body: `${lines.join('\n')}\n` }
      }
      return undefined
    }))
    const context = appContext(ntfy, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 2 })
    await expect(run(ntfy, 'server.health', {}, context)).resolves.toEqual({ data: { healthy: true, role: 'active' } })
    await expect(run(ntfy, 'account.read', {}, context)).resolves.toEqual({
      data: { username: 'ops', role: 'user', messagesLimit: 250, messagesUsed: 10, messagesRemaining: 240 },
    })
    const polled = await run(ntfy, 'messages.poll', { topic: 'deploys', since: '1h' }, context)
    expect(polled.more).toBe(true)
    expect(polled.data).toMatchObject([{ id: 'm2' }, { id: 'm3' }])
    expect(server.received.at(-1)?.query.get('since')).toBe('1h')

    const wideContext = appContext(ntfy, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 10 })
    const withScheduled = await run(ntfy, 'messages.poll', { topic: 'deploys', scheduled: true }, wideContext)
    expect(withScheduled.more).toBe(false)
    expect(withScheduled.data).toHaveLength(4)
    expect(server.received.at(-1)?.query.get('sched')).toBe('1')

    const truncated = await run(ntfy, 'messages.poll', { topic: 'truncated' }, wideContext)
    expect(truncated.more).toBe(true)
    expect(truncated.data).toHaveLength(1)

    const combined = await run(ntfy, 'messages.poll', { topic: 'deploys,alerts' }, wideContext)
    expect(combined.more).toBe(false)
    expect((combined.data as object[] as readonly { topic: string }[]).map(row => row.topic)).toEqual(['deploys', 'alerts'])
  })

  it('publishes, clears, and deletes notifications with exact previews and requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/') {
        return { json: { ...ntfyRow('pub1', 'Backup finished'), sequence_id: 'backup-1', click: 'https://status.example.com' } }
      }
      if (method === 'PUT' && path === '/deploys/backup-1/clear') {
        return { json: { id: 'clr1', time: 1_766_570_500, expires: 1_766_613_700, event: 'message_clear', topic: 'deploys', sequence_id: 'backup-1' } }
      }
      if (method === 'DELETE' && path === '/deploys/backup-1') {
        return { json: { id: 'del1', time: 1_766_570_501, expires: 1_766_613_701, event: 'message_delete', topic: 'deploys', sequence_id: 'backup-1' } }
      }
      return undefined
    }))
    const context = appContext(ntfy, { baseUrl: server.url, values: { token: TOKEN } })

    const published = await run(ntfy, 'messages.publish', {
      topic: 'deploys',
      title: 'Backup',
      message: 'Backup finished',
      priority: 4,
      tags: ['white_check_mark'],
      click: 'https://status.example.com',
      sequenceId: 'backup-1',
    }, context)
    expect(published.preview).toBe([
      'Send notification to topic "deploys"',
      'Title: Backup',
      'Priority: 4',
      'Tags: white_check_mark',
      'Click: https://status.example.com',
      'Sequence: backup-1',
      '',
      'Backup finished',
    ].join('\n'))
    expect(published.data).toMatchObject({ id: 'pub1', topic: 'deploys', sequenceId: 'backup-1' })

    const cleared = await run(ntfy, 'messages.clear', { topic: 'deploys', sequenceId: 'backup-1' }, context)
    expect(cleared.preview).toBe('Clear notification backup-1 on topic "deploys"')
    expect(cleared.data).toEqual({ id: 'clr1', topic: 'deploys', event: 'message_clear', sequenceId: 'backup-1' })

    const deleted = await run(ntfy, 'messages.delete', { topic: 'deploys', sequenceId: 'backup-1' }, context)
    expect(deleted.preview).toBe('Delete notification backup-1 on topic "deploys"')
    expect(deleted.data).toEqual({ id: 'del1', topic: 'deploys', event: 'message_delete', sequenceId: 'backup-1' })

    expect(server.received.map(request => [request.method, request.path, request.body.toString()])).toEqual([
      [
        'POST',
        '/',
        JSON.stringify({
          topic: 'deploys',
          message: 'Backup finished',
          title: 'Backup',
          priority: 4,
          tags: ['white_check_mark'],
          click: 'https://status.example.com',
          sequence_id: 'backup-1',
        }),
      ],
      ['PUT', '/deploys/backup-1/clear', ''],
      ['DELETE', '/deploys/backup-1', ''],
    ])
  })

  it('reports 404, 400 disallowed topic, and answers in an unknown format', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/v1/health') return { json: { healthy: 'yes' } }
      if (path === '/v1/json') return { status: 400, json: { code: 40010, http: 400, error: 'invalid request: topic name is not allowed' } }
      if (path === '/docs/json') return { status: 404, body: '404 page not found\n' }
      if (path === '/bad/json') return { headers: NDJSON_HEADERS, body: '{not-json\n' }
      return undefined
    }))
    const context = appContext(ntfy, { baseUrl: server.url, values: { token: TOKEN } })
    await expect(run(ntfy, 'account.read', {}, context)).rejects.toMatchObject({ problem: 'not-found' })
    await expect(run(ntfy, 'messages.poll', { topic: 'docs' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(ntfy, 'messages.poll', { topic: 'v1' }, context)).rejects.toMatchObject({ problem: 'rejected', status: 400 })
    await expect(run(ntfy, 'server.health', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
    await expect(run(ntfy, 'messages.poll', { topic: 'bad' }, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('exposes valid JSON Schemas for every operation', () => {
    for (const op of ntfy.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('matches presentation views, result fields, and drafts against real answers without inventing topic scope', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/v1/health') return { json: { healthy: true, role: 'active' } }
      if (path === '/v1/account') {
        return { json: { username: 'ops', role: 'user', limits: { messages: 250 }, stats: { messages: 10, messages_remaining: 240 } } }
      }
      if (path === '/deploys/json' && query.get('poll') === '1') {
        return { body: `${JSON.stringify(ntfyRow('m1', 'Deploy finished', 1_766_570_401))}\n` }
      }
      return undefined
    }))
    const context = appContext(ntfy, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = ntfy.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#317f6f')
    expect(presentation.scope).toBeUndefined()

    for (const view of presentation.views) {
      expect(view.title.en.trim()).not.toBe('')
      expect(view.title.zh.trim()).not.toBe('')
      expect(view.empty.en.trim()).not.toBe('')
      expect(view.empty.zh.trim()).not.toBe('')
      const out = await run(ntfy, view.operation, view.input, context)
      expect(out.data).toBeTruthy()
    }

    const readIds = ntfy.operations.filter(op => op.effect === 'read').map(op => op.id).toSorted()
    expect(Object.keys(presentation.results).toSorted()).toEqual(readIds)

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'messages.poll': { topic: 'deploys' },
      'server.health': {},
      'account.read': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(ntfy, opId, sampleInputs[opId], context)
      const row = Array.isArray(out.data) ? out.data[0] : out.data
      for (const field of resultFields(view)) {
        expect(readField(row, field), `${opId} missing ${field}`).toBeDefined()
      }
    }

    const sendIds = ntfy.operations.filter(op => op.effect === 'send').map(op => op.id).toSorted()
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(sendIds)
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = ntfy.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }
  })
})
