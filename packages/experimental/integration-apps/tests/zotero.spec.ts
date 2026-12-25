import type { ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { zotero } from '../src/apps/zotero.ts'
import { appContext, appServer, run, runLimited } from './support/app-server.ts'

const item = (key: string, version: number, extra: object = {}): object => ({
  key,
  version,
  library: { name: 'Local Library' },
  links: { alternate: { href: `https://www.zotero.org/users/0/items/${key}` } },
  meta: { numChildren: 1 },
  data: {
    key,
    itemType: 'journalArticle',
    title: `Paper ${key}`,
    creators: [{ creatorType: 'author', firstName: 'Ada', lastName: 'Lovelace' }],
    date: '2026-05-01',
    publicationTitle: 'Journal of Computing',
    DOI: '10.1000/example',
    url: `https://papers.example.org/${key}`,
    abstractNote: `Abstract for ${key}`,
    tags: [{ tag: 'systems' }],
    collections: ['COL12345'],
    dateModified: '2026-12-24T10:00:00Z',
    ...extra,
  },
})

describe('Zotero', () => {
  it('passes definition metadata and JSON Schema checks and is read-only with no sign-in', () => {
    expect(zotero.id).toBe('zotero')
    expect(zotero.auth).toHaveLength(1)
    expect(zotero.auth[0]?.kind).toBe('none')
    expect(zotero.auth[0]?.label.en).toBe('No sign-in')
    expect(zotero.operations.every(op => op.effect === 'read')).toBe(true)
    for (const op of zotero.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
    }
  })

  it('checks the local API and reports 401 when refused', async () => {
    const okServer = await appServer(({ path }) => path === '/users/0/items'
      ? { headers: { 'zotero-api-version': '3', 'total-results': '42', 'last-modified-version': '15' }, json: [item('ABCD1234', 15)] }
      : undefined)
    await expect(zotero.check(appContext(zotero, { baseUrl: okServer.url }))).resolves.toEqual({
      account: 'Local Library',
      version: 'API v3',
      detail: { en: '42 items', zh: '42 条文献' },
    })

    const refusedServer = await appServer(() => ({ status: 401, body: 'Unauthorized' }))
    await expect(zotero.check(appContext(zotero, { baseUrl: refusedServer.url })))
      .rejects.toMatchObject({ problem: 'signed-out', status: 401 })
  })

  it('pages items across two offset pages with more', async () => {
    const all = Array.from({ length: 65 }, (_, index) => item(`ITEM${String(index + 1).padStart(4, '0')}`, index + 1))
    const server = await appServer(({ path, query }) => {
      if (path !== '/users/0/items/top') return undefined
      const start = Number(query.get('start') ?? '0')
      const limit = Number(query.get('limit') ?? '50')
      return { json: all.slice(start, start + limit) }
    })
    const context = appContext(zotero, { baseUrl: server.url, maxItems: 55 })
    const result = await run(zotero, 'items.list', { query: 'retrieval', queryMode: 'everything' }, context)
    expect(result.more).toBe(true)
    expect(result.data).toHaveLength(55)
    expect(server.received.map(request => [request.query.get('start'), request.query.get('limit'), request.query.get('qmode')])).toEqual([
      ['0', '50', 'everything'],
      ['50', '50', 'everything'],
    ])
  })

  it('runs every read operation and handles 404', async () => {
    const server = await appServer(({ path }) => {
      if (path === '/users/0/items/top') return { json: [item('ABCD1234', 10)] }
      if (path === '/users/0/items/ABCD1234') return { json: item('ABCD1234', 10) }
      if (path === '/users/0/items/ABCD1234/children') {
        return { json: [item('NOTE1234', 11, { itemType: 'note', title: null, note: '<p>Key insight</p>', parentItem: 'ABCD1234' })] }
      }
      if (path === '/users/0/collections') {
        return { json: [{ key: 'COL12345', version: 4, meta: { numItems: 3, numCollections: 0 }, data: { name: 'Reading List', parentCollection: false } }] }
      }
      if (path === '/users/0/collections/COL12345/items') return { json: [item('ABCD1234', 10)] }
      if (path === '/users/0/tags') return { json: [{ tag: 'systems', meta: { numItems: 9 } }] }
      if (path === '/users/0/searches') {
        return { json: [{ key: 'SRCH1234', version: 2, data: { name: 'Recent', conditions: [{ condition: 'tag', operator: 'is', value: 'systems' }] } }] }
      }
      if (path === '/users/0/searches/SRCH1234/items') return { json: [item('ABCD1234', 10)] }
      return undefined
    })
    const context = appContext(zotero, { baseUrl: server.url })

    await expect(run(zotero, 'items.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ key: 'ABCD1234', creators: ['Ada Lovelace'], doi: '10.1000/example' }],
    })
    await expect(run(zotero, 'items.read', { key: 'ABCD1234' }, context)).resolves.toMatchObject({
      url: 'https://papers.example.org/ABCD1234',
      data: { key: 'ABCD1234', text: 'Abstract for ABCD1234' },
    })
    await expect(run(zotero, 'items.children', { key: 'ABCD1234' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ key: 'NOTE1234', itemType: 'note', text: '<p>Key insight</p>' }],
    })
    await expect(run(zotero, 'collections.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ key: 'COL12345', name: 'Reading List', items: 3 }],
    })
    await expect(run(zotero, 'collections.items', { collection: 'COL12345' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ key: 'ABCD1234' }],
    })
    await expect(run(zotero, 'tags.list', { query: 'sys' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ tag: 'systems', items: 9 }],
    })
    await expect(run(zotero, 'searches.list', {}, context)).resolves.toMatchObject({
      more: false,
      data: [{ key: 'SRCH1234', name: 'Recent' }],
    })
    await expect(run(zotero, 'searches.items', { key: 'SRCH1234' }, context)).resolves.toMatchObject({
      more: false,
      data: [{ key: 'ABCD1234' }],
    })
    await expect(run(zotero, 'items.read', { key: 'MISS1234' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('reports INTEGRATION_BAD_ANSWER on an unknown format', async () => {
    const server = await appServer(() => ({ json: { unexpected: true } }))
    const context = appContext(zotero, { baseUrl: server.url })
    await expect(run(zotero, 'items.list', {}, context)).rejects.toMatchObject({ code: 'INTEGRATION_BAD_ANSWER' })
  })

  it('polls with an empty first run and finds only items above the version cursor', async () => {
    const server = await appServer(({ path, query }) => {
      if (path !== '/users/0/items') return undefined
      if (query.get('since') === null) {
        return { headers: { 'last-modified-version': '10' }, json: [item('OLD12345', 10)] }
      }
      return { json: [item('OLD12345', 10), item('NEW12345', 12), item('NEW67890', 14)] }
    })
    const context = appContext(zotero, { baseUrl: server.url })
    const first = await zotero.events?.poll?.(context, undefined)
    expect(first).toEqual({ events: [], cursor: '10' })
    const next = await zotero.events?.poll?.(context, '10')
    expect(next?.events.map(event => [event.id, event.trigger, event.subject])).toEqual([
      ['item.changed/NEW12345@12', 'item.changed', 'NEW12345'],
      ['item.changed/NEW67890@14', 'item.changed', 'NEW67890'],
    ])
    expect(next?.cursor).toBe('14')
  })

  it('matches presentation views, result fields, and collection scope against real Zotero local API answers', async () => {
    const server = await appServer(({ path }) => {
      if (path === '/users/0/items/top' || path === '/users/0/items') return { json: [item('ABCD1234', 10)] }
      if (path === '/users/0/items/ABCD1234') return { json: item('ABCD1234', 10) }
      if (path === '/users/0/items/ABCD1234/children') {
        return { json: [item('NOTE1234', 11, { itemType: 'note', title: null, note: '<p>Key insight</p>', parentItem: 'ABCD1234' })] }
      }
      if (path === '/users/0/collections') {
        return { json: [{ key: 'COL12345', version: 4, meta: { numItems: 3, numCollections: 0 }, data: { name: 'Reading List', parentCollection: false } }] }
      }
      if (path === '/users/0/collections/COL12345/items') return { json: [item('ABCD1234', 10)] }
      if (path === '/users/0/tags') return { json: [{ tag: 'systems', meta: { numItems: 9 } }] }
      if (path === '/users/0/searches') {
        return { json: [{ key: 'SRCH1234', version: 2, data: { name: 'Recent', conditions: [{ condition: 'tag', operator: 'is', value: 'systems' }] } }] }
      }
      if (path === '/users/0/searches/SRCH1234/items') return { json: [item('ABCD1234', 10)] }
      return undefined
    })
    const context = appContext(zotero, { baseUrl: server.url })
    const presentation = zotero.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#cc2936')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.at === undefined ? [] : [view.at]),
            ...(view.tags === undefined ? [] : [view.tags]),
          ]
        case 'document':
          return [view.text, ...(view.title === undefined ? [] : [view.title])]
        default:
          return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(zotero, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'items.list': {},
      'items.read': { key: 'ABCD1234' },
      'items.children': { key: 'ABCD1234' },
      'collections.list': {},
      'collections.items': { collection: 'COL12345' },
      'tags.list': {},
      'searches.list': {},
      'searches.items': { key: 'SRCH1234' },
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(zotero, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(presentation.scope).toMatchObject({ operation: 'collections.list', value: 'key', label: 'name', parameter: 'collection' })
    const listed = await run(zotero, 'items.list', {}, context)
    expect((listed.data as Array<Record<string, unknown>>)[0]?.['collection']).toBe('COL12345')
  })
})

describe('Zotero limited to chosen collections', () => {
  it('keeps every item of a named collection, also one that is filed elsewhere first', async () => {
    const item = (key: string, collections: readonly string[]) => ({
      key, version: 1, data: { itemType: 'book', title: key, collections },
    })
    const server = await appServer(() => ({ json: [item('ITEM0001', ['OTHER001', 'MINE0001']), item('ITEM0002', [])] }))
    const context = appContext(zotero, { baseUrl: server.url })
    const result = await runLimited(zotero, 'collections.items', { collection: 'MINE0001' }, context, ['MINE0001'])
    expect(result.data).toMatchObject([{ key: 'ITEM0001', collection: 'MINE0001' }, { key: 'ITEM0002', collection: 'MINE0001' }])
    expect(result.omitted).toBeUndefined()
  })
})
