import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { paperless } from '../src/apps/paperless.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'paperless-token-123'

function authed(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Token ${TOKEN}` ? routes(request) : { status: 401, json: { detail: 'Invalid token.' } }
}

const makeDoc = (id: number, added = '2026-12-24T10:00:00Z', extra: object = {}): object => ({
  id,
  correspondent: 2,
  document_type: 1,
  storage_path: null,
  title: `Document ${id}`,
  content: `Extracted OCR text for document ${id}`,
  tags: [3, 4],
  created: '2026-12-20T00:00:00Z',
  modified: added,
  added,
  archive_serial_number: id * 10,
  original_file_name: `doc-${id}.pdf`,
  notes: [{ id: 11, note: 'Checked', created: '2026-12-24T10:05:00Z', user: { username: 'mia' } }],
  ...extra,
})

describe('paperless', () => {
  it('satisfies the app definition contract', () => {
    expect(paperless.id).toBe('paperless')
    expect(paperless.mark).toBe('paperlessngx')
    expect(paperless.operations.length).toBeGreaterThanOrEqual(5)
    for (const op of paperless.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks sign-in and refuses 401', async () => {
    const server = await appServer(authed(({ path }) => {
      if (path === '/api/profile/') return { json: { username: 'mia' } }
      if (path === '/api/documents/') return { headers: { 'x-version': '2.14.0' }, json: { count: 12, next: null, results: [] } }
      return undefined
    }))
    await expect(paperless.check(appContext(paperless, { baseUrl: server.url, values: { token: TOKEN } }))).resolves.toEqual({
      account: 'mia',
      version: '2.14.0',
      detail: { en: '12 documents', zh: '12 份文档' },
    })
    await expect(paperless.check(appContext(paperless, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('lists documents across two pages with more, and lists tags and correspondents', async () => {
    const allDocs = Array.from({ length: 60 }, (_, index) => makeDoc(index + 1))
    const server = await appServer(authed(({ path, query }) => {
      if (path === '/api/documents/') {
        const page = Number(query.get('page') ?? '1')
        const slice = allDocs.slice((page - 1) * 50, page * 50)
        const next = page * 50 < allDocs.length ? `http://docs.local/api/documents/?page=${page + 1}&page_size=50` : null
        return { json: { count: allDocs.length, next, previous: null, results: slice } }
      }
      if (path === '/api/tags/') {
        return { json: { count: 1, next: null, results: [{ id: 3, slug: 'tax', name: 'Tax', color: '#2a7ae2', document_count: 5 }] } }
      }
      if (path === '/api/correspondents/') {
        return { json: { count: 1, next: null, results: [{ id: 2, slug: 'utility', name: 'City Power', document_count: 8 }] } }
      }
      return undefined
    }))
    const ctx = appContext(paperless, { baseUrl: server.url, values: { token: TOKEN }, maxItems: 55 })

    const docs = await run(paperless, 'documents.search', { query: 'OCR', tags: [3] }, ctx)
    expect(docs.more).toBe(true)
    expect(docs.data).toHaveLength(55)
    expect(server.received.slice(0, 2).map(req => [req.query.get('page'), req.query.get('text'), req.query.get('tags__id__in')])).toEqual([
      [null, 'OCR', '3'],
      ['2', 'OCR', '3'],
    ])

    const tags = await run(paperless, 'tags.list', {}, ctx)
    expect(tags).toEqual({ more: false, data: [{ id: 3, name: 'Tax', slug: 'tax', color: '#2a7ae2', documentCount: 5 }] })

    const correspondents = await run(paperless, 'correspondents.list', {}, ctx)
    expect(correspondents).toEqual({ more: false, data: [{ id: 2, name: 'City Power', slug: 'utility', documentCount: 8 }] })
  })

  it('reads one document with OCR content and notes, handles 404, and rejects malformed answers', async () => {
    const server = await appServer(authed(({ path }) => {
      if (path === '/api/documents/7/') return { json: makeDoc(7) }
      if (path === '/api/documents/8/') return { json: { id: 'not-a-number' } }
      return undefined
    }))
    const ctx = appContext(paperless, { baseUrl: server.url, values: { token: TOKEN } })

    const read = await run(paperless, 'documents.read', { id: 7 }, ctx)
    expect(read.url).toBe(`${server.url}/documents/7/details`)
    expect(read.data).toMatchObject({
      id: 7,
      title: 'Document 7',
      content: 'Extracted OCR text for document 7',
      notes: [{ id: 11, note: 'Checked', author: 'mia' }],
    })

    await expect(run(paperless, 'documents.read', { id: 404 }, ctx)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
    await expect(run(paperless, 'documents.read', { id: 8 }, ctx)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('updates a document, adds a note, creates a tag, and deletes a document with exact previews and requests', async () => {
    const server = await appServer(authed(({ method, path, body }) => {
      if (method === 'PATCH' && path === '/api/documents/7/') {
        const patch = JSON.parse(body.toString('utf8')) as Record<string, unknown>
        return { json: makeDoc(7, '2026-12-24T10:00:00Z', patch) }
      }
      if (method === 'POST' && path === '/api/documents/7/notes/') {
        return { status: 200, json: [{ id: 11, note: 'Checked' }, { id: 12, note: 'Paid in full' }] }
      }
      if (method === 'POST' && path === '/api/tags/') {
        return { status: 201, json: { id: 9, name: 'Receipts', slug: 'receipts', color: '#11aa44' } }
      }
      if (method === 'DELETE' && path === '/api/documents/7/') {
        return { status: 204, body: '' }
      }
      return undefined
    }))
    const ctx = appContext(paperless, { baseUrl: server.url, values: { token: TOKEN } })

    const updated = await run(paperless, 'documents.update', { id: 7, title: 'Utility Bill', tags: [3, 9], correspondent: 2 }, ctx)
    expect(updated.preview).toBe('Update document #7\nTitle: Utility Bill\nCorrespondent: 2\nTags: 3, 9')
    expect(server.received[0]?.method).toBe('PATCH')
    expect(JSON.parse(server.received[0]?.body.toString('utf8') ?? '{}')).toEqual({ title: 'Utility Bill', correspondent: 2, tags: [3, 9] })

    const noted = await run(paperless, 'documents.note', { id: 7, note: 'Paid in full' }, ctx)
    expect(noted.preview).toBe('Add note to document #7\n\nPaid in full')
    expect(noted.data).toMatchObject({ documentId: 7, notesCount: 2, noteId: 12 })
    expect(server.received[1]?.method).toBe('POST')
    expect(server.received[1]?.body.toString('utf8')).toBe('{"note":"Paid in full"}')

    const tag = await run(paperless, 'tags.create', { name: 'Receipts', color: '#11aa44' }, ctx)
    expect(tag.preview).toBe('Create tag "Receipts"\nColor: #11aa44')
    expect(tag.data).toEqual({ id: 9, name: 'Receipts', slug: 'receipts' })
    expect(server.received[2]?.body.toString('utf8')).toBe('{"name":"Receipts","color":"#11aa44"}')

    const deleted = await run(paperless, 'documents.delete', { id: 7 }, ctx)
    expect(deleted.preview).toBe('Delete document #7')
    expect(deleted.data).toEqual({ id: 7, deleted: true })
    expect(server.received[3]?.method).toBe('DELETE')
  })

  it('polls only newly added documents after the first call', async () => {
    const server = await appServer(authed(({ path, query }) => {
      if (path !== '/api/documents/') return undefined
      if (query.get('ordering') === '-added') {
        return { json: { count: 1, next: null, results: [makeDoc(1, '2026-12-24T10:00:00Z')] } }
      }
      return {
        json: {
          count: 3,
          next: null,
          results: [
            makeDoc(1, '2026-12-24T10:00:00Z'),
            makeDoc(3, '2026-12-24T12:00:00Z'),
            makeDoc(2, '2026-12-24T11:00:00Z'),
          ],
        },
      }
    }))
    const ctx = appContext(paperless, { baseUrl: server.url, values: { token: TOKEN } })

    const first = await paperless.events?.poll?.(ctx, undefined)
    expect(first).toEqual({ events: [], cursor: '2026-12-24T10:00:00Z' })

    const next = await paperless.events?.poll?.(ctx, first?.cursor)
    expect(next?.cursor).toBe('2026-12-24T12:00:00Z')
    expect(next?.events.map(ev => [ev.id, ev.trigger, ev.title])).toEqual([
      ['document.added/2', 'document.added', 'Document 2'],
      ['document.added/3', 'document.added', 'Document 3'],
    ])
  })

  it('matches presentation views, result fields, and drafts against real Paperless-ngx answers', async () => {
    const server = await appServer(authed(({ path }) => {
      if (path === '/api/documents/') return { json: { count: 1, next: null, results: [makeDoc(7)] } }
      if (path === '/api/documents/7/') return { json: makeDoc(7) }
      if (path === '/api/tags/') {
        return { json: { count: 1, next: null, results: [{ id: 3, slug: 'tax', name: 'Tax', color: '#2a7ae2', document_count: 5 }] } }
      }
      if (path === '/api/correspondents/') return { json: { count: 1, next: null, results: [{ id: 2, slug: 'utility', name: 'City Power', document_count: 8 }] } }
      return undefined
    }))
    const ctx = appContext(paperless, { baseUrl: server.url, values: { token: TOKEN } })
    const presentation = paperless.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#17541f')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.tags === undefined ? [] : [view.tags]),
            ...(view.url === undefined ? [] : [view.url]),
          ]
        case 'document':
          return [view.text, ...(view.title === undefined ? [] : [view.title]), ...(view.url === undefined ? [] : [view.url])]
        default:
          return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry': return [draft.title, ...(draft.text === undefined ? [] : [draft.text]), ...(draft.details ?? [])]
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(paperless, view.operation, view.input, ctx)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'documents.search': {},
      'documents.read': { id: 7 },
      'tags.list': {},
      'correspondents.list': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(paperless, opId, sampleInputs[opId], ctx)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['documents.note', 'tags.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = paperless.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }
  })
})
