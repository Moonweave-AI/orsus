import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { bookstack } from '../src/apps/bookstack.ts'
import { appContext, appServer, run, runLimited, type Answer, type Received } from './support/app-server.ts'

const TOKEN_ID = 'tok-id-1'
const TOKEN_SECRET = 'tok-secret-1'
const AUTH_VALUES = { tokenId: TOKEN_ID, tokenSecret: TOKEN_SECRET }

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => (
    request.headers['authorization'] === `Token ${TOKEN_ID}:${TOKEN_SECRET}`
      ? routes(request)
      : { status: 401, json: { error: { code: 401, message: 'Unauthorized' } } }
  )
}

const samplePage = (id: number, extra: object = {}): object => ({
  id,
  book_id: 2,
  chapter_id: 5,
  name: `Page ${id}`,
  slug: `page-${id}`,
  draft: false,
  created_at: '2026-12-20T08:00:00.000000Z',
  updated_at: '2026-12-24T10:00:00.000000Z',
  ...extra,
})

describe('BookStack', () => {
  it('exposes valid JSON schemas for every operation', () => {
    for (const op of bookstack.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('accepts valid credentials and refuses invalid ones with 401', async () => {
    const server = await appServer(product(({ path, query }) => (
      path === '/api/books' && query.get('count') === '1'
        ? { json: { total: 4, data: [{ id: 1, name: 'Guide', slug: 'guide' }] } }
        : undefined
    )))
    const host = new URL(server.url).host
    await expect(bookstack.check(appContext(bookstack, { baseUrl: server.url, values: AUTH_VALUES }))).resolves.toEqual({
      account: host,
      detail: { en: '4 books', zh: '4 本书' },
    })
    await expect(bookstack.check(appContext(bookstack, { baseUrl: server.url, values: { tokenId: 'bad', tokenSecret: 'bad' } })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('lists pages across two offset pages and reports more', async () => {
    const all = Array.from({ length: 130 }, (_, index) => samplePage(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/pages') return undefined
      const offset = Number(query.get('offset') ?? '0')
      const count = Number(query.get('count') ?? '100')
      return { json: { total: all.length, data: all.slice(offset, offset + count) } }
    }))
    const context = appContext(bookstack, { baseUrl: server.url, values: AUTH_VALUES, maxItems: 115 })
    const result = await run(bookstack, 'pages.list', { bookId: 2 }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(115)
    expect(server.received.map(req => [req.query.get('offset'), req.query.get('count'), req.query.get('filter[book_id]')]))
      .toEqual([['0', '100', '2'], ['100', '100', '2']])
  })

  it('runs every read operation and reports 404', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/books') {
        return { json: { total: 1, data: [{ id: 2, name: 'Ops', slug: 'ops', description: 'Runbooks', updated_at: '2026-12-24T09:00:00Z' }] } }
      }
      if (path === '/api/books/2') {
        return {
          json: {
            id: 2,
            name: 'Ops',
            slug: 'ops',
            description: 'Runbooks',
            updated_at: '2026-12-24T09:00:00Z',
            contents: [{
              id: 5,
              type: 'chapter',
              name: 'Deploy',
              slug: 'deploy',
              url: 'http://wiki.local/books/ops/chapter/deploy',
              pages: [{ id: 10, name: 'Release', slug: 'release', url: 'http://wiki.local/books/ops/page/release' }],
            }],
          },
        }
      }
      if (path === '/api/pages/10') {
        return { json: samplePage(10, { markdown: '# Release steps\nRun deploy.', html: '<h1>Release steps</h1>', revision_count: 3 }) }
      }
      if (path === '/api/search' && query.get('query') === 'release') {
        return {
          json: {
            total: 1,
            data: [{
              id: 10,
              type: 'page',
              name: 'Release',
              book_id: 2,
              chapter_id: 5,
              url: 'http://wiki.local/books/ops/page/release',
              preview_html: { content: 'Run <strong>release</strong>' },
            }],
          },
        }
      }
      return undefined
    }))
    const context = appContext(bookstack, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(run(bookstack, 'books.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 2, name: 'Ops', slug: 'ops', description: 'Runbooks' }],
    })
    await expect(run(bookstack, 'books.read', { bookId: 2 }, context)).resolves.toMatchObject({
      data: { id: 2, contents: [{ id: 5, type: 'chapter', pages: [{ id: 10, name: 'Release' }] }] },
    })
    await expect(run(bookstack, 'pages.read', { id: 10 }, context)).resolves.toMatchObject({
      data: { id: 10, format: 'markdown', revisions: 3, text: '# Release steps\nRun deploy.' },
    })
    await expect(run(bookstack, 'content.search', { query: 'release' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 10, type: 'page', name: 'Release', excerpt: 'Run <strong>release</strong>' }],
    })
    await expect(run(bookstack, 'pages.read', { id: 999 }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('creates, updates, and deletes pages with exact previews and requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/pages') return { status: 200, json: samplePage(11, { name: 'New guide', chapter_id: 0 }) }
      if (method === 'PUT' && path === '/api/pages/11') return { status: 200, json: samplePage(11, { name: 'Updated guide', chapter_id: 0 }) }
      if (method === 'DELETE' && path === '/api/pages/11') return { status: 204 }
      return undefined
    }))
    const context = appContext(bookstack, { baseUrl: server.url, values: AUTH_VALUES })

    const created = await run(bookstack, 'pages.create', { name: 'New guide', bookId: 2, markdown: '# Hello\nWorld' }, context)
    expect(created.preview).toBe('Create page "New guide" in book 2\n\n# Hello\nWorld')
    expect(created.data).toMatchObject({ id: 11, name: 'New guide' })

    const updated = await run(bookstack, 'pages.update', { id: 11, name: 'Updated guide', markdown: '# Updated' }, context)
    expect(updated.preview).toBe('Update page 11\nTitle: Updated guide\n\n# Updated')
    expect(updated.data).toMatchObject({ id: 11, name: 'Updated guide' })

    const deleted = await run(bookstack, 'pages.delete', { id: 11 }, context)
    expect(deleted.preview).toBe('Delete page 11')
    expect(deleted.data).toEqual({ id: 11, deleted: true })

    expect(server.received.map(req => [req.method, req.path, req.body.toString()])).toEqual([
      ['POST', '/api/pages', '{"name":"New guide","markdown":"# Hello\\nWorld","book_id":2}'],
      ['PUT', '/api/pages/11', '{"name":"Updated guide","markdown":"# Updated"}'],
      ['DELETE', '/api/pages/11', ''],
    ])
  })

  it('rejects answers in an unknown format', async () => {
    const server = await appServer(product(() => ({ json: { data: [{ id: 'not-a-number' }] } })))
    const context = appContext(bookstack, { baseUrl: server.url, values: AUTH_VALUES })
    await expect(run(bookstack, 'books.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('matches presentation views, result fields, drafts, and unified bookId scope', async () => {
    const server = await appServer(product(({ path, query }) => {
      if (path === '/api/books') {
        return { json: { total: 1, data: [{ id: 2, name: 'Ops', slug: 'ops', description: 'Runbooks', updated_at: '2026-12-24T09:00:00Z' }] } }
      }
      if (path === '/api/books/2') {
        return {
          json: {
            id: 2,
            name: 'Ops',
            slug: 'ops',
            description: 'Runbooks',
            updated_at: '2026-12-24T09:00:00Z',
            contents: [{ id: 5, type: 'chapter', name: 'Deploy', slug: 'deploy', url: 'http://wiki.local/books/ops/chapter/deploy' }],
          },
        }
      }
      if (path === '/api/pages') return { json: { total: 1, data: [samplePage(10)] } }
      if (path === '/api/pages/10') return { json: samplePage(10, { markdown: '# Release steps\nRun deploy.' }) }
      if (path === '/api/search' && query.get('query') === 'release') {
        return {
          json: {
            total: 1,
            data: [{
              id: 10,
              type: 'page',
              name: 'Release',
              book_id: 2,
              url: 'http://wiki.local/books/ops/page/release',
              preview_html: { content: 'Run release' },
            }],
          },
        }
      }
      return undefined
    }))
    const context = appContext(bookstack, { baseUrl: server.url, values: AUTH_VALUES })
    const presentation = bookstack.presentation
    expect(presentation?.accent).toBe('#0288d1')
    expect(presentation).toBeDefined()
    if (presentation === undefined) return

    for (const view of presentation.views) {
      const out = await run(bookstack, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const fieldsOf = (view: ResultView): readonly string[] => {
      if (view.kind === 'document') return [view.text, ...(view.title === undefined ? [] : [view.title])]
      if (view.kind === 'items') {
        return [
          view.title,
          ...(view.details ?? []),
          ...(view.at === undefined ? [] : [view.at]),
          ...(view.url === undefined ? [] : [view.url]),
        ]
      }
      return []
    }
    const sampleInputs: Readonly<Record<string, unknown>> = {
      'books.list': {},
      'books.read': { bookId: 2 },
      'pages.list': {},
      'pages.read': { id: 10 },
      'content.search': { query: 'release' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(bookstack, opId, sampleInputs[opId], context)
      const list = 'rows' in view && view.rows !== undefined ? (out.data as Record<string, unknown>)[view.rows] : out.data
      const row = (Array.isArray(list) ? list[0] : out.data) as Record<string, unknown>
      for (const field of fieldsOf(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    const draftOf = (draft: DraftView): readonly string[] => (
      draft.kind === 'entry'
        ? [draft.title, ...(draft.place === undefined ? [] : [draft.place]), ...(draft.text === undefined ? [] : [draft.text])]
        : []
    )
    expect(Object.keys(presentation.drafts ?? {})).toEqual(['pages.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = bookstack.operations.find(item => item.id === opId)
      expect(op).toBeDefined()
      if (op === undefined) continue
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftOf(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'books.list', value: 'id', label: 'name', parameter: 'bookId' })
    if (presentation.scope !== undefined) {
      const choices = await run(bookstack, presentation.scope.operation, presentation.scope.input, context)
      expect(choices.data).toMatchObject([{ id: 2, name: 'Ops' }])
    }
  })
})

describe('BookStack limited to chosen books', () => {
  it('files a page only into a chapter of the named chosen book', async () => {
    const books: Record<string, number> = { '/api/chapters/5': 1, '/api/chapters/6': 2 }
    const server = await appServer(({ path, method }) => {
      if (method === 'POST') return { json: { id: 9, book_id: 1, name: 'n', slug: 'n' } }
      const book = books[path]
      return book === undefined ? undefined : { json: { id: 5, book_id: book } }
    })
    const context = appContext(bookstack, { baseUrl: server.url })
    const create = (input: object) => runLimited(bookstack, 'pages.create', { name: 'n', markdown: 'm', ...input }, context, ['1', '3'])
    await expect(create({ bookId: 1, chapterId: 6 })).rejects.toThrow('not in the named book')
    await expect(create({ bookId: 3, chapterId: 5 })).rejects.toThrow('not in the named book')
    await expect(create({ chapterId: 5 })).rejects.toThrow('does not stay inside')
    expect(server.received.filter(request => request.method === 'POST')).toEqual([])
    await expect(create({ bookId: 1, chapterId: 5 })).resolves.toMatchObject({ data: { bookId: 1 } })
    await expect(create({ bookId: 3 })).resolves.toBeDefined()
  })

  it('keeps the table of contents of a named chosen book', async () => {
    const server = await appServer(() => ({ json: { id: 1, name: 'B', slug: 'b', contents: [{ id: 2, type: 'page', name: 'p', slug: 'p' }] } }))
    const context = appContext(bookstack, { baseUrl: server.url })
    await expect(runLimited(bookstack, 'books.read', { bookId: 1 }, context, ['1']))
      .resolves.toMatchObject({ data: { contents: [{ name: 'p' }] } })
  })
})
