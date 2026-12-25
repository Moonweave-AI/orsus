import { brandString } from '@moonweaveai/orsus-brand'
import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import { createAppHttp } from '@moonweaveai/orsus-experimental-integrations/http'
import type { AppContext, ConnectionId } from '@moonweaveai/orsus-experimental-integrations/types'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { joplin } from '../src/apps/joplin.ts'
import { appContext, appServer, run, runLimited, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'joplin-secret-token'
const AUTH_VALUES = { token: TOKEN }

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return (request) => {
    if (request.path === '/ping') return routes(request)
    return request.query.get('token') === TOKEN
      ? routes(request)
      : { status: 401, json: { error: 'Invalid token' } }
  }
}

const sampleNote = (index: number, extra: object = {}): object => ({
  id: index.toString(16).padStart(32, '0'),
  parent_id: 'aaaa1111aaaa1111aaaa1111aaaa1111',
  title: `Note ${index}`,
  is_todo: 0,
  todo_completed: 0,
  updated_time: 1766570400000 + index * 1000,
  ...extra,
})

describe('Joplin', () => {
  it('exposes valid JSON schemas for every operation', () => {
    for (const op of joplin.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('verifies ping and token, and rejects invalid tokens with 401', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/ping') return { body: 'JoplinClipperServer' }
      if (path === '/folders') return { json: { items: [], has_more: false } }
      return undefined
    }))
    await expect(joplin.check(appContext(joplin, { baseUrl: server.url, values: AUTH_VALUES }))).resolves.toEqual({ account: 'Joplin' })
    await expect(joplin.check(appContext(joplin, { baseUrl: server.url, values: { token: 'wrong' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('lists notes across two pages and reports more', async () => {
    const all = Array.from({ length: 120 }, (_, index) => sampleNote(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/notes') return undefined
      const page = Number(query.get('page') ?? '1')
      const limit = Number(query.get('limit') ?? '100')
      const slice = all.slice((page - 1) * limit, page * limit)
      return { json: { items: slice, has_more: page * limit < all.length } }
    }))
    const context = appContext(joplin, { baseUrl: server.url, values: AUTH_VALUES, maxItems: 110 })
    const result = await run(joplin, 'notes.list', {}, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(110)
    expect(server.received.map(req => [req.query.get('page'), req.query.get('limit'), req.query.get('token')]))
      .toEqual([['1', '100', TOKEN], ['2', '100', TOKEN]])
  })

  it('runs every read operation and reports 404', async () => {
    const noteId = '0000000000000000000000000000000a'
    const folderId = 'aaaa1111aaaa1111aaaa1111aaaa1111'
    const server = await appServer(product(({ path, query }) => {
      if (path === '/folders') {
        return { json: { items: [{ id: folderId, title: 'Work', parent_id: '', updated_time: 1766570400000 }], has_more: false } }
      }
      if (path === `/folders/${folderId}/notes`) {
        return { json: { items: [sampleNote(10)], has_more: false } }
      }
      if (path === '/search' && query.get('query') === 'roadmap') {
        return { json: { items: [sampleNote(10, { title: 'Project roadmap' })], has_more: false } }
      }
      if (path === `/notes/${noteId}`) {
        return {
          json: sampleNote(10, {
            id: noteId,
            title: 'Project roadmap',
            body: '# Q1\nShip integrations',
            created_time: 1766560000000,
            source_url: 'https://example.com/roadmap',
          }),
        }
      }
      if (path === '/tags') {
        return { json: { items: [{ id: 'bbbb2222bbbb2222bbbb2222bbbb2222', title: 'planning', updated_time: 1766570400000 }], has_more: false } }
      }
      return undefined
    }))
    const context = appContext(joplin, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(run(joplin, 'folders.list', {}, context)).resolves.toMatchObject({ data: [{ id: folderId, title: 'Work' }] })
    await expect(run(joplin, 'notes.list', { folderId }, context)).resolves.toMatchObject({ data: [{ title: 'Note 10', folderId }] })
    await expect(run(joplin, 'notes.search', { query: 'roadmap' }, context)).resolves.toMatchObject({ data: [{ title: 'Project roadmap' }] })
    await expect(run(joplin, 'notes.read', { id: noteId }, context)).resolves.toMatchObject({
      url: 'https://example.com/roadmap',
      data: { id: noteId, title: 'Project roadmap', body: '# Q1\nShip integrations' },
    })
    await expect(run(joplin, 'tags.list', {}, context)).resolves.toMatchObject({ data: [{ title: 'planning' }] })
    await expect(run(joplin, 'notes.read', { id: 'ffffffffffffffffffffffffffffffff' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('creates, updates, and deletes notes and folders with exact previews and requests', async () => {
    const folderId = 'aaaa1111aaaa1111aaaa1111aaaa1111'
    const noteId = '0000000000000000000000000000000b'
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/folders') return { json: { id: folderId, title: 'Research', parent_id: '', updated_time: 1766570400000 } }
      if (method === 'POST' && path === '/notes') return { json: sampleNote(11, { id: noteId, title: 'Reading', parent_id: folderId, is_todo: 1 }) }
      if (method === 'PUT' && path === `/notes/${noteId}`) return { json: sampleNote(11, { id: noteId, title: 'Reading v2', parent_id: folderId }) }
      if (method === 'DELETE' && path === `/notes/${noteId}`) return { status: 200, body: '' }
      return undefined
    }))
    const context = appContext(joplin, { baseUrl: server.url, values: AUTH_VALUES })

    const createdFolder = await run(joplin, 'folders.create', { title: 'Research' }, context)
    expect(createdFolder.preview).toBe('Create notebook "Research"')
    expect(createdFolder.data).toMatchObject({ id: folderId, title: 'Research' })

    const createdNote = await run(joplin, 'notes.create', { title: 'Reading', body: '- Item 1', folderId, isTodo: true }, context)
    expect(createdNote.preview).toBe(`Create to-do "Reading" in notebook ${folderId}\n\n- Item 1`)
    expect(createdNote.data).toMatchObject({ id: noteId, isTodo: true })

    const updatedNote = await run(joplin, 'notes.update', { id: noteId, title: 'Reading v2', body: '- Item 1\n- Item 2' }, context)
    expect(updatedNote.preview).toBe(`Update note ${noteId}\nTitle: Reading v2\n\n- Item 1\n- Item 2`)

    const deletedNote = await run(joplin, 'notes.delete', { id: noteId, permanent: true }, context)
    expect(deletedNote.preview).toBe(`Permanently delete note ${noteId}`)
    expect(deletedNote.data).toEqual({ id: noteId, deleted: true, permanent: true })

    expect(server.received.map(req => [req.method, req.path, req.query.get('permanent'), req.body.toString()])).toEqual([
      ['POST', '/folders', null, '{"title":"Research"}'],
      ['POST', '/notes', null, `{"title":"Reading","body":"- Item 1","parent_id":"${folderId}","is_todo":1}`],
      ['PUT', `/notes/${noteId}`, null, '{"title":"Reading v2","body":"- Item 1\\n- Item 2"}'],
      ['DELETE', `/notes/${noteId}`, '1', ''],
    ])
  })

  it('rejects unexpected ping or JSON formats with INTEGRATION_BAD_ANSWER', async () => {
    const badPing = await appServer(product(({ path }) => path === '/ping' ? { body: 'NotJoplin' } : undefined))
    await expect(joplin.check(appContext(joplin, { baseUrl: badPing.url, values: AUTH_VALUES })))
      .rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })

    const badJson = await appServer(product(() => ({ json: { items: [{ id: 123 }] } })))
    await expect(run(joplin, 'folders.list', {}, appContext(joplin, { baseUrl: badJson.url, values: AUTH_VALUES })))
      .rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls /events returning empty on first call and only new note changes after cursor', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/events') return undefined
      if (!query.has('cursor')) return { json: { items: [], has_more: false, cursor: 40 } }
      if (query.get('cursor') === '40') {
        return {
          json: {
            items: [
              { id: 41, item_type: 1, item_id: 'note-a', type: 1, created_time: 1766570500000 },
              { id: 42, item_type: 2, item_id: 'folder-b', type: 2, created_time: 1766570600000 },
              { id: 43, item_type: 1, item_id: 'note-c', type: 2, created_time: 1766570700000 },
            ],
            has_more: false,
            cursor: 43,
          },
        }
      }
      return { json: { items: [], has_more: false, cursor: 43 } }
    }))
    const context = appContext(joplin, { baseUrl: server.url, values: AUTH_VALUES })
    const first = await joplin.events?.poll?.(context, undefined)
    expect(first).toEqual({ events: [], cursor: '40' })
    const next = await joplin.events?.poll?.(context, first?.cursor)
    expect(next?.cursor).toBe('43')
    expect(next?.events).toEqual([
      { id: 'event/41', trigger: 'note.changed', title: 'Note created: note-a', subject: 'note-a', at: 1766570500000, data: { itemId: 'note-a', action: 'created' } },
      { id: 'event/43', trigger: 'note.changed', title: 'Note updated: note-c', subject: 'note-c', at: 1766570700000, data: { itemId: 'note-c', action: 'updated' } },
    ])
  })

  it('matches presentation views, to-do completion action, result fields, drafts, and notebook scope', async () => {
    const noteId = '0000000000000000000000000000000a'
    const folderId = 'aaaa1111aaaa1111aaaa1111aaaa1111'
    const server = await appServer(product(({ path, query }) => {
      if (path === '/folders') {
        return { json: { items: [{ id: folderId, title: 'Work', parent_id: '', updated_time: 1766570400000 }], has_more: false } }
      }
      if (path === '/notes') {
        return { json: { items: [sampleNote(10)], has_more: false } }
      }
      if (path === '/search' && query.get('query') === 'iscompleted:0') {
        return { json: { items: [sampleNote(10, { is_todo: 1 })], has_more: false } }
      }
      if (path === `/notes/${noteId}`) {
        return { json: sampleNote(10, { id: noteId, body: '# Tasks\n- Ship' }) }
      }
      if (path === '/tags') {
        return { json: { items: [{ id: 'bbbb2222bbbb2222bbbb2222bbbb2222', title: 'planning', updated_time: 1766570400000 }], has_more: false } }
      }
      return undefined
    }))
    const context = appContext(joplin, { baseUrl: server.url, values: AUTH_VALUES })
    const presentation = joplin.presentation
    expect(presentation?.accent).toBe('#1071d3')
    expect(presentation).toBeDefined()
    if (presentation === undefined) return

    for (const view of presentation.views) {
      const out = await run(joplin, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }
    expect(presentation.views.find(view => view.id === 'todos')?.action).toMatchObject({
      operation: 'notes.update',
      input: { id: '{{id}}', todoCompleted: true },
    })

    const fieldsOf = (view: ResultView): readonly string[] => {
      if (view.kind === 'document') return [view.text, ...(view.title === undefined ? [] : [view.title])]
      if (view.kind === 'items') return [view.title, ...(view.at === undefined ? [] : [view.at])]
      return []
    }
    const sampleInputs: Readonly<Record<string, unknown>> = {
      'folders.list': {},
      'notes.list': {},
      'notes.search': { query: 'iscompleted:0' },
      'notes.read': { id: noteId },
      'tags.list': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(joplin, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of fieldsOf(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    const draftOf = (draft: DraftView): readonly string[] => (
      draft.kind === 'entry'
        ? [draft.title, ...(draft.place === undefined ? [] : [draft.place]), ...(draft.text === undefined ? [] : [draft.text])]
        : []
    )
    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['folders.create', 'notes.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = joplin.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftOf(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'folders.list', value: 'id', label: 'title', parameter: 'folderId' })
    if (presentation.scope !== undefined) {
      const choices = await run(joplin, presentation.scope.operation, presentation.scope.input, context)
      expect(choices.data).toMatchObject([{ id: folderId, title: 'Work' }])
    }
  })

  it('omits the query token from /ping and attaches it only to authenticated endpoints', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/ping') return { body: 'JoplinClipperServer' }
      if (path === '/folders') return { json: { items: [], has_more: false } }
      return undefined
    }))
    await expect(joplin.check(appContext(joplin, { baseUrl: server.url, values: AUTH_VALUES }))).resolves.toEqual({ account: 'Joplin' })
    const pingReq = server.received.find(req => req.path === '/ping')
    const foldersReq = server.received.find(req => req.path === '/folders')
    expect(pingReq?.query.has('token')).toBe(false)
    expect(foldersReq?.query.get('token')).toBe(TOKEN)
  })

  it('strips the address query and token from poll and operation errors', async () => {
    const secret = 'joplin-secret-clipper-token-554433'
    const authMethod = joplin.auth[0]
    expect(authMethod).toBeDefined()
    if (authMethod === undefined) return
    const abort = new AbortController()
    const baseUrl = 'http://127.0.0.1:14118'
    const failingContext: AppContext = {
      connection: { id: brandString<ConnectionId>('c-joplin-err'), baseUrl, account: '' },
      signal: abort.signal,
      maxItems: 50,
      secret: key => (key === 'token' ? secret : undefined),
      http: createAppHttp({
        baseUrl,
        method: authMethod,
        values: async () => ({ token: secret }),
        signal: abort.signal,
        timeoutMs: 1_000,
        maxBytes: 10_000,
        maxRetries: 0,
        maxWaitMs: 1_000,
        sleep: async () => {},
        fetch: async (url) => {
          const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
          throw new TypeError(`connect ECONNREFUSED ${target}`)
        },
      }),
    }

    const formatError = (error: unknown): string => (
      error instanceof Error ? `${error.message} ${String(error.cause)} ${error.stack ?? ''}` : String(error)
    )

    const pollError = await joplin.events?.poll?.(failingContext, undefined).catch((error: unknown) => error)
    expect(pollError).toBeInstanceOf(IntegrationError)
    expect(pollError).toMatchObject({ problem: 'unreachable' })
    expect(pollError instanceof Error ? pollError.cause : undefined).toBeUndefined()
    expect(formatError(pollError)).not.toContain(secret)
    expect(formatError(pollError)).not.toContain('?token=')

    const opError = await run(joplin, 'folders.list', {}, failingContext).catch((error: unknown) => error)
    expect(opError).toBeInstanceOf(IntegrationError)
    expect(opError).toMatchObject({ problem: 'unreachable' })
    expect(opError instanceof Error ? opError.cause : undefined).toBeUndefined()
    expect(formatError(opError)).not.toContain(secret)
    expect(formatError(opError)).not.toContain('?token=')

    const queryInMessageContext: AppContext = {
      ...failingContext,
      http: {
        send: async () => { throw new IntegrationError(`failed ${baseUrl}/ping?token=${secret}`, 'INTEGRATION_FAILED', { problem: 'unreachable' }) },
        json: async () => {
          throw new IntegrationError(`failed ${baseUrl}/events?token=${secret}&cursor=1`, 'INTEGRATION_FAILED', { problem: 'unreachable' })
        },
        list: async () => { throw new IntegrationError(`failed ${baseUrl}/folders?token=${secret}`, 'INTEGRATION_FAILED', { problem: 'unreachable' }) },
      },
    }
    const scrubbedError = await joplin.events?.poll?.(queryInMessageContext, undefined).catch((error: unknown) => error)
    expect(scrubbedError).toBeInstanceOf(IntegrationError)
    expect(formatError(scrubbedError)).not.toContain(secret)
    expect(formatError(scrubbedError)).not.toContain('?token=')
    expect(formatError(scrubbedError)).not.toContain('cursor=1')
  })
})

describe('Joplin limited to chosen notebooks', () => {
  const A = 'aaaa1111aaaa1111aaaa1111aaaa1111'
  const B = 'bbbb2222bbbb2222bbbb2222bbbb2222'
  const id = '0000000000000000000000000000000a'

  it('changes a note only when the notebook it is in now is chosen, not merely the destination', async () => {
    let parent = B
    const server = await appServer(product(({ path, method }) => (
      path === `/notes/${id}` ? { json: sampleNote(10, { id, parent_id: method === 'PUT' ? A : parent }) } : undefined
    )))
    const context = appContext(joplin, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(runLimited(joplin, 'notes.update', { id, folderId: A, title: 'x' }, context, [A]))
      .rejects.toMatchObject({ code: 'INTEGRATION_NOT_ALLOWED', message: expect.stringContaining('is not inside them') as string })
    expect(server.received.map(request => request.method)).toEqual(['GET'])
    parent = A
    await expect(runLimited(joplin, 'notes.update', { id, folderId: A, title: 'x' }, context, [A])).resolves.toMatchObject({ data: { id } })
    expect(server.received.map(request => request.method)).toEqual(['GET', 'GET', 'PUT'])
  })
})
