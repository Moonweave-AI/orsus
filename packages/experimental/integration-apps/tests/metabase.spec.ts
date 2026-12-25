import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { metabase } from '../src/apps/metabase.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const API_KEY = 'mb_test_api_key'

function product(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['x-api-key'] === API_KEY
    ? routes(request)
    : { status: 401, json: { message: 'Unauthenticated' } }
}

const searchItem = (index: number): object => ({
  id: index,
  model: 'card',
  name: `Question ${index}`,
  description: `Description ${index}`,
  collection_id: 2,
  archived: false,
  updated_at: '2026-12-24T10:00:00Z',
})

describe('Metabase', () => {
  it('checks sign-in with x-api-key and rejects 401', async () => {
    const server = await appServer(product(({ path }) => {
      if (path === '/api/user/current') return { json: { id: 1, email: 'ana@example.com', common_name: 'Ana' } }
      if (path === '/api/session/properties') return { json: { version: { tag: 'v0.51.4' } } }
      return undefined
    }))
    await expect(metabase.check(appContext(metabase, { baseUrl: server.url, values: { token: API_KEY } }))).resolves.toEqual({
      account: 'ana@example.com',
      version: 'v0.51.4',
    })
    await expect(metabase.check(appContext(metabase, { baseUrl: server.url, values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('paginates search across two pages with offset and limit and reports more', async () => {
    const all = Array.from({ length: 60 }, (_, index) => searchItem(index + 1))
    const server = await appServer(product(({ path, query }) => {
      if (path !== '/api/search') return undefined
      const offset = Number(query.get('offset') ?? '0')
      const limit = Number(query.get('limit') ?? '50')
      return { json: { total: all.length, data: all.slice(offset, offset + limit) } }
    }))
    const context = appContext(metabase, { baseUrl: server.url, values: { token: API_KEY }, maxItems: 55 })
    const result = await run(metabase, 'items.search', { query: 'Question', models: ['card'] }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(55)
    expect(server.received.map(req => [req.query.get('offset'), req.query.get('limit'), req.query.get('q')])).toEqual([
      ['0', '50', 'Question'],
      ['50', '50', 'Question'],
    ])
  })

  it('runs every read operation and reports 404 when missing', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (path === '/api/database') {
        return { json: { data: [{ id: 1, name: 'Warehouse', engine: 'postgres', timezone: 'UTC', is_sample: false, is_full_sync: true }] } }
      }
      if (path === '/api/collection/root/items') {
        return { json: { total: 1, data: [{ id: 10, model: 'dashboard', name: 'Overview', description: 'KPIs', archived: false }] } }
      }
      if (path === '/api/dashboard/10') {
        return {
          json: {
            id: 10, name: 'Overview', description: 'KPIs', collection_id: 2, archived: false,
            dashcards: [{ id: 100, card_id: 42, row: 0, col: 0, size_x: 6, size_y: 4, card: { id: 42, name: 'Weekly Signups' } }],
          },
        }
      }
      if (path === '/api/card/42') {
        return {
          json: {
            id: 42, name: 'Weekly Signups', description: 'Signups per week', display: 'bar', type: 'question',
            database_id: 1, collection_id: 2, archived: false, updated_at: '2026-12-24T10:00:00Z',
            dataset_query: { type: 'native', database: 1, native: { query: 'SELECT week, count FROM signups' } },
          },
        }
      }
      if (method === 'POST' && path === '/api/card/42/query') {
        return {
          json: {
            status: 'completed',
            row_count: 2,
            data: {
              cols: [{ name: 'week', display_name: 'Week', base_type: 'type/Date' }, { name: 'count', display_name: 'Count', base_type: 'type/Integer' }],
              rows: [['2026-12-14', 120], ['2026-12-21', 145]],
            },
          },
        }
      }
      if (method === 'POST' && path === '/api/dataset') {
        return {
          json: {
            status: 'completed',
            row_count: 1,
            data: {
              cols: [{ name: 'total', display_name: 'Total', base_type: 'type/Integer' }],
              rows: [[265]],
            },
          },
        }
      }
      return undefined
    }))
    const context = appContext(metabase, { baseUrl: server.url, values: { token: API_KEY } })

    await expect(run(metabase, 'databases.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 1, name: 'Warehouse', engine: 'postgres' }],
    })
    await expect(run(metabase, 'collections.items', { collectionId: 'root' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ id: 10, model: 'dashboard', name: 'Overview', url: `${server.url}/dashboard/10` }],
    })
    await expect(run(metabase, 'dashboards.read', { id: 10 }, context)).resolves.toMatchObject({
      url: `${server.url}/dashboard/10`,
      data: { id: 10, name: 'Overview', cards: [{ id: 100, cardId: 42, name: 'Weekly Signups' }] },
    })
    await expect(run(metabase, 'cards.read', { id: 42 }, context)).resolves.toMatchObject({
      url: `${server.url}/question/42`,
      data: { id: 42, name: 'Weekly Signups', sql: 'SELECT week, count FROM signups' },
    })
    await expect(run(metabase, 'cards.query', { id: 42 }, context)).resolves.toMatchObject({
      url: `${server.url}/question/42`,
      more: false,
      data: { rowCount: 2, rows: [['2026-12-14', 120], ['2026-12-21', 145]] },
    })
    await expect(run(metabase, 'dataset.query', { databaseId: 1, sql: 'SELECT count(*) AS total FROM signups' }, context)).resolves.toMatchObject({
      more: false,
      data: { rowCount: 1, rows: [[265]] },
    })
    await expect(run(metabase, 'cards.read', { id: 999 }, context)).rejects.toMatchObject({
      problem: 'not-found',
      status: 404,
    })
  })

  it('previews and executes collection and card writes and deletes with exact requests', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (method === 'POST' && path === '/api/collection') return { json: { id: 7, name: 'Finance', description: 'Quarterly reports' } }
      if (method === 'POST' && path === '/api/card') return { json: { id: 88, name: 'Active Users' } }
      if (method === 'DELETE' && path === '/api/card/88') return { status: 204, body: '' }
      return undefined
    }))
    const context = appContext(metabase, { baseUrl: server.url, values: { token: API_KEY } })

    const col = await run(metabase, 'collections.create', {
      name: 'Finance',
      parentId: 2,
      description: 'Quarterly reports',
    }, context)
    expect(col.preview).toBe('Create Metabase collection "Finance"\nParent collection: #2\n\nQuarterly reports')
    expect(col.url).toBe(`${server.url}/collection/7`)

    const card = await run(metabase, 'cards.create', {
      name: 'Active Users',
      databaseId: 1,
      display: 'scalar',
      collectionId: 7,
      sql: 'SELECT count(*) FROM users WHERE active = true',
    }, context)
    expect(card.preview).toBe(
      'Create Metabase question "Active Users"\nDatabase: #1\nDisplay: scalar\nCollection: #7\n\nSELECT count(*) FROM users WHERE active = true',
    )
    expect(card.url).toBe(`${server.url}/question/88`)

    const deleted = await run(metabase, 'cards.delete', { id: 88 }, context)
    expect(deleted.preview).toBe('Delete Metabase question #88')
    expect(deleted.data).toEqual({ id: 88, deleted: true })

    expect(server.received.map(req => [req.method, req.path, req.body.toString()])).toEqual([
      ['POST', '/api/collection', JSON.stringify({ name: 'Finance', description: 'Quarterly reports', parent_id: 2 })],
      [
        'POST',
        '/api/card',
        JSON.stringify({
          name: 'Active Users',
          type: 'question',
          display: 'scalar',
          dataset_query: {
            database: 1,
            type: 'native',
            native: { query: 'SELECT count(*) FROM users WHERE active = true', 'template-tags': {} },
          },
          visualization_settings: {},
          collection_id: 7,
        }),
      ],
      ['DELETE', '/api/card/88', ''],
    ])
  })

  it('rejects answers in an unknown format with INTEGRATION_BAD_ANSWER', async () => {
    const server = await appServer(product(() => ({ json: { unexpected: true } })))
    const context = appContext(metabase, { baseUrl: server.url, values: { token: API_KEY } })
    await expect(run(metabase, 'cards.read', { id: 1 }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
      problem: 'bad-answer',
    })
  })

  it('matches presentation views, result fields, and drafts against real Metabase answers', async () => {
    const server = await appServer(product(({ method, path }) => {
      if (path === '/api/search') return { json: { total: 1, data: [searchItem(1)] } }
      if (path === '/api/database') {
        return { json: { data: [{ id: 1, name: 'Warehouse', engine: 'postgres', timezone: 'UTC', is_sample: false, is_full_sync: true }] } }
      }
      if (path === '/api/collection/root/items') {
        return { json: { total: 1, data: [{ id: 10, model: 'dashboard', name: 'Overview', description: 'KPIs', archived: false }] } }
      }
      if (path === '/api/dashboard/10') {
        return {
          json: {
            id: 10, name: 'Overview', description: 'KPIs', collection_id: 2, archived: false,
            dashcards: [{ id: 100, card_id: 42, card: { id: 42, name: 'Weekly Signups' } }],
          },
        }
      }
      if (path === '/api/card/42') {
        return {
          json: {
            id: 42, name: 'Weekly Signups', description: 'Signups', display: 'bar', type: 'question',
            database_id: 1, collection_id: 2, archived: false, updated_at: '2026-12-24T10:00:00Z',
            dataset_query: { type: 'native', database: 1, native: { query: 'SELECT 1' } },
          },
        }
      }
      if (method === 'POST' && (path === '/api/card/42/query' || path === '/api/dataset')) {
        return {
          json: {
            status: 'completed',
            row_count: 1,
            data: { cols: [{ name: 'total', display_name: 'Total' }], rows: [[265]] },
          },
        }
      }
      return undefined
    }))
    const context = appContext(metabase, { baseUrl: server.url, values: { token: API_KEY } })
    const presentation = metabase.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#509ee3')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items': return [view.title, ...(view.details ?? []), ...(view.at === undefined ? [] : [view.at])]
        case 'document': return [view.text, ...(view.title === undefined ? [] : [view.title]), ...(view.url === undefined ? [] : [view.url])]
        case 'table': return (view.columns ?? []).map(col => col.field)
        default: return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry':
          return [draft.title, draft.place, draft.text, ...(draft.details ?? [])].filter(field => field !== undefined)
        default:
          return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(metabase, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'items.search': {},
      'databases.list': {},
      'collections.items': {},
      'dashboards.read': { id: 10 },
      'cards.read': { id: 42 },
      'cards.query': { id: 42 },
      'dataset.query': { databaseId: 1, sql: 'SELECT 1' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(metabase, opId, sampleInputs[opId], context)
      const container = 'rows' in view && view.rows !== undefined
        ? (out.data as Record<string, unknown>)[view.rows]
        : out.data
      const row = (Array.isArray(container) ? container[0] : container) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['cards.create', 'collections.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = metabase.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }
  })
})
