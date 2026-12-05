/** Reads of the recorded library: collections, items, children, pagination, and incremental sync. */

import { afterEach, describe, expect, it } from 'vitest'
import { zoteroCollectionKey, zoteroItemKey } from '../src/zotero.ts'
import { SECRET, bootZotero, rejectedWith, replay, reply, scripted, syntheticLibrary, type ZoteroWorld } from './support/zotero-harness.ts'

let world: ZoteroWorld | undefined

afterEach(async () => {
  await world?.dispose()
  world = undefined
})

const KAAA = zoteroCollectionKey('KAAA2222')
const PAPR2 = zoteroItemKey('PAPR2222')

describe('collections', () => {
  it('lists every collection across pages with the library version', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })

    const result = await world.zotero.collections()

    expect(result).toMatchObject({ total: 3, version: 42, truncated: false })
    expect(result.collections.map(collection => collection.name)).toEqual(['Transformers', 'Language models', 'Sub topic'])
    expect(result.collections[0]).toMatchObject({ key: 'KAAA2222', numItems: 2, numCollections: 1, parentCollection: undefined })
    expect(result.collections[2]?.parentCollection).toBe('KAAA2222')
    expect(script.seen.map(entry => `${entry.url.pathname}?${entry.url.searchParams.toString()}`)).toEqual([
      '/users/12345/collections?limit=2&start=0',
      '/users/12345/collections?limit=2&start=2',
    ])
  })

  it('lists the subcollections of one collection', async () => {
    world = await bootZotero()
    const result = await world.zotero.collections({ parent: KAAA })
    expect(result.collections.map(collection => collection.key)).toEqual(['KCCC4444'])
  })

  it('reports a truncated read when the limit is below the total', async () => {
    const script = scripted((_request, url) => {
      const start = Number(url.searchParams.get('start'))
      return reply(200, [0, 1].map(offset => ({ key: `K${'ABCDEFGH'[start + offset]!.repeat(3)}2222`, version: 5, data: { name: `n${start + offset}` } })), { 'total-results': '9' })
    })
    world = await bootZotero({ transport: script.transport })
    const result = await world.zotero.collections({ limit: 4 })
    expect(result).toMatchObject({ truncated: true, total: 9, next: { version: 42, start: 4 } })
    expect(result.collections).toHaveLength(4)
  })
})

describe('items', () => {
  it('lists top-level items across pages and normalizes them', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })

    const result = await world.zotero.items()

    expect(result).toMatchObject({ total: 3, version: 42, truncated: false })
    const [attention, bert, book] = result.items
    expect(attention).toMatchObject({
      key: 'PAPR2222',
      version: 41,
      itemType: 'journalArticle',
      title: 'Attention Is All You Need',
      creators: ['Vaswani, Ashish', 'Shazeer, Noam'],
      date: '2017',
      doi: '10.48550/arXiv.1706.03762',
      url: undefined,
      tags: ['transformers'],
      collections: ['KAAA2222'],
      numChildren: 2,
      dateAdded: '2026-01-02T03:04:05Z',
    })
    expect(bert).toMatchObject({ title: 'BERT: Pre-training of Deep Bidirectional Transformers', creators: ['Devlin, Jacob', 'Google AI Language'], url: 'https://arxiv.org/abs/1810.04805', abstract: 'We introduce BERT.' })
    expect(book?.creators).toEqual(['Goodfellow et al.'])
    expect(script.seen).toHaveLength(2)
  })

  it('stops at the requested limit and says the result is truncated', async () => {
    world = await bootZotero()
    const result = await world.zotero.items({ limit: 1 })
    expect(result.items.map(item => item.key)).toEqual(['PAPR2222'])
    expect(result).toMatchObject({ total: 3, truncated: true })
  })

  it('lists children too when asked, and restricts to a collection', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })
    expect((await world.zotero.items({ includeChildren: true, limit: 2 })).total).toBe(5)
    expect((await world.zotero.items({ collection: KAAA })).items).toHaveLength(2)
    expect(script.seen.map(entry => entry.url.pathname)).toEqual(['/users/12345/items', '/users/12345/collections/KAAA2222/items/top'])
  })

  it('passes search filters as query parameters', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })
    const result = await world.zotero.items({ query: ' attention ', tag: 'transformers', itemType: 'journalArticle' })
    expect(result.items.map(item => item.key)).toEqual(['PAPR2222'])
    expect(Object.fromEntries(script.seen[0]?.url.searchParams ?? [])).toMatchObject({ q: 'attention', tag: 'transformers', itemType: 'journalArticle' })
  })

  it('reads one item and lists attachment metadata without Host paths', async () => {
    world = await bootZotero()
    const item = await world.zotero.item(PAPR2)
    expect(item).toMatchObject({ key: 'PAPR2222', version: 41, title: 'Attention Is All You Need' })

    const children = await world.zotero.children(PAPR2)

    const [attachment, note] = children.items
    expect(attachment).toMatchObject({
      key: 'ATCH2222',
      itemType: 'attachment',
      parentItem: 'PAPR2222',
      attachment: { linkMode: 'linked_file', contentType: 'application/pdf', filename: 'Vaswani - 2017.pdf', md5: 'd41d8cd98f00b204e9800998ecf8427e' },
    })
    expect(note).toMatchObject({ itemType: 'note', note: '<p>Key idea: <b>self-attention</b> replaces recurrence.</p>', attachment: undefined })
    expect(JSON.stringify(children)).not.toContain('/Users/someone')
  })

  it('sends the API key and version headers and keeps the key out of the URL', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })

    await world.zotero.collections()

    const { request, url } = script.seen[0]!
    expect(request.headers).toMatchObject({ 'zotero-api-key': SECRET, 'zotero-api-version': '3', accept: 'application/json' })
    expect(request.headers['user-agent']).toContain('cantilune-zotero')
    expect(request.origin).toBe('https://api.zotero.org')
    expect(url.href).not.toContain(SECRET)
    expect(request.body).toBeUndefined()
  })

  it('names a missing item without the URL', async () => {
    const script = scripted(() => reply(404, ''))
    world = await bootZotero({ transport: script.transport })
    const error = await rejectedWith(world.zotero.item(PAPR2), 'ZOTERO_NOT_FOUND')
    expect(error.status).toBe(404)
    expect(error.message).not.toContain('PAPR2222')
  })

  it('rejects invalid request fields before any request', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })
    const { zotero } = world
    for (const limit of [0, 501, 1.5]) await rejectedWith(zotero.items({ limit }), 'ZOTERO_INPUT_INVALID')
    await rejectedWith(zotero.items({ query: '   ' }), 'ZOTERO_INPUT_INVALID')
    await rejectedWith(zotero.items({ tag: 'x'.repeat(501) }), 'ZOTERO_INPUT_INVALID')
    await rejectedWith(zotero.items({ itemType: 'book; drop' }), 'ZOTERO_INPUT_INVALID')
    await rejectedWith(zotero.items({ since: -1 }), 'ZOTERO_INPUT_INVALID')
    await rejectedWith(zotero.items({ since: 1.5 }), 'ZOTERO_INPUT_INVALID')
    await rejectedWith(zotero.changes({ since: -1 }), 'ZOTERO_INPUT_INVALID')
    expect(script.seen).toHaveLength(0)
  })
})

describe('malformed responses', () => {
  it('reports invalid JSON and mismatched fields without quoting the body', async () => {
    const bodies = ['not json {', '[{"key":"bad","version":1,"data":{"itemType":"book"}}]', '{"unexpected":true}']
    for (const body of bodies) {
      const script = scripted(() => reply(200, body, { 'total-results': '1' }))
      world = await bootZotero({ transport: script.transport })
      const error = await rejectedWith(world.zotero.items(), 'ZOTERO_RESPONSE_INVALID')
      expect(error.message).not.toContain('unexpected')
      expect(error.message).not.toContain('bad')
      await world.dispose()
    }
    world = undefined
  })

  it('rejects a read whose response lacks the library version', async () => {
    const script = scripted(() => ({ status: 200, headers: {}, body: new TextEncoder().encode('[]') }))
    world = await bootZotero({ transport: script.transport })
    await rejectedWith(world.zotero.collections(), 'ZOTERO_RESPONSE_INVALID')
  })

  it('rejects pages from two library versions', async () => {
    const rows = recordedRows()
    const paged = scripted((_request, _url, call) => reply(200, rows[call % 2], { 'total-results': '4', 'last-modified-version': call === 0 ? '42' : '43' }))
    world = await bootZotero({ transport: paged.transport })
    await rejectedWith(world.zotero.collections(), 'ZOTERO_CONFLICT')
  })

  it('rejects an empty page before the promised total and ends a read at a missing total', async () => {
    const empty = scripted(() => reply(200, [], { 'total-results': '5' }))
    world = await bootZotero({ transport: empty.transport })
    await rejectedWith(world.zotero.items(), 'ZOTERO_RESPONSE_INVALID')
    await world.dispose()
    const single = scripted(() => reply(200, recordedRows()[0]))
    world = await bootZotero({ transport: single.transport })
    expect(await world.zotero.collections()).toMatchObject({ total: 2, truncated: false })
    expect(single.seen).toHaveLength(1)
  })
})

function recordedRows(): unknown[][] {
  const row = (key: string) => ({ key, version: 5, data: { name: key } })
  return [[row('KAAA2222'), row('KBBB3333')], [row('KCCC4444'), row('KDDD5555')]]
}

describe('incremental sync', () => {
  it('answers an unchanged library with one conditional request', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })

    const result = await world.zotero.changes({ since: 42 })

    expect(result).toEqual({
      version: 42, modified: false, items: [], collections: [], deleted: { items: [], collections: [] }, truncated: false,
    })
    expect(script.seen).toHaveLength(1)
    expect(script.seen[0]?.request.headers['if-modified-since-version']).toBe('42')
  })

  it('lists changed items and collections and deleted keys since a version', async () => {
    const script = replay()
    world = await bootZotero({ transport: script.transport })

    const result = await world.zotero.changes({ since: 30 })

    expect(result).toMatchObject({ version: 42, modified: true, truncated: false })
    expect(result.items.map(item => item.key)).toEqual(['PAPR2222', 'PAPR3333'])
    expect(result.collections.map(collection => collection.key)).toEqual(['KAAA2222'])
    expect(result.deleted).toEqual({ items: ['PAPR4444'], collections: [] })
    expect(script.seen.map(entry => entry.url.pathname)).toEqual(['/users/12345/items', '/users/12345/collections', '/users/12345/deleted'])
    expect(script.seen.map(entry => entry.request.headers['if-modified-since-version'])).toEqual(['30', undefined, undefined])
  })

  it('marks a read cut at the limit and gives a cursor to continue it', async () => {
    world = await bootZotero()
    const result = await world.zotero.changes({ since: 41, limit: 1 })
    expect(result).toMatchObject({ truncated: true, items: [{ key: 'PAPR2222' }], collections: [], next: { version: 42, itemsStart: 1, collectionsStart: 0 } })
    expect(result.deleted.collections).toEqual(['KCCC4444'])
  })

  it('continues from the request version when the not-modified answer names none', async () => {
    const script = scripted(() => ({ status: 304, headers: {}, body: new Uint8Array() }))
    world = await bootZotero({ transport: script.transport })
    expect(await world.zotero.changes({ since: 7 })).toMatchObject({ modified: false, version: 7 })
  })

  it('rejects a not-modified answer to an unconditional request', async () => {
    const script = scripted(() => reply(304))
    world = await bootZotero({ transport: script.transport })
    await rejectedWith(world.zotero.items(), 'ZOTERO_RESPONSE_INVALID')
  })
})

describe('continuing a truncated read', () => {
  it('completes a sync larger than the limit over several calls without losing a change', async () => {
    const script = syntheticLibrary({ items: 5, collections: 3 })
    world = await bootZotero({ transport: script.transport })

    const seen: string[] = []
    const collections: string[] = []
    let calls = 0
    let result = await world.zotero.changes({ since: 10, limit: 2 })
    for (;;) {
      calls += 1
      seen.push(...result.items.map(item => item.key))
      collections.push(...result.collections.map(collection => collection.key))
      if (result.next === undefined) break
      expect(result).toMatchObject({ truncated: true, version: 50 })
      result = await world.zotero.changes({ since: 10, limit: 2, cursor: result.next })
    }

    expect(calls).toBe(3)
    expect(seen).toEqual(['ITEMAAAA', 'ITEMBBBB', 'ITEMCCCC', 'ITEMDDDD', 'ITEMEEEE'])
    expect(collections).toEqual(['CELLAAAA', 'CELLBBBB', 'CELLCCCC'])
    expect(result).toMatchObject({ truncated: false, version: 50 })
  })

  it('reads the deleted keys on the first call only, and sends the conditional header on the first call only', async () => {
    const script = syntheticLibrary({ items: 3, collections: 0 })
    world = await bootZotero({ transport: script.transport })

    const first = await world.zotero.changes({ since: 10, limit: 2 })
    const second = await world.zotero.changes({ since: 10, limit: 2, cursor: first.next })

    expect(first.deleted.items).toEqual(['GXNE2222'])
    expect(second.deleted).toEqual({ items: [], collections: [] })
    const itemRequests = script.seen.filter(entry => entry.url.pathname.endsWith('/items'))
    expect(itemRequests.map(entry => entry.request.headers['if-modified-since-version'])).toEqual(['10', undefined])
    expect(script.seen.filter(entry => entry.url.pathname.endsWith('/deleted'))).toHaveLength(1)
  })

  it('fails with a conflict when the library changed since the cursor, instead of mixing two versions', async () => {
    let version = 50
    const script = syntheticLibrary({ items: 5, collections: 0 }, () => version)
    world = await bootZotero({ transport: script.transport })
    const first = await world.zotero.changes({ since: 10, limit: 2 })

    version = 51

    await rejectedWith(world.zotero.changes({ since: 10, limit: 2, cursor: first.next }), 'ZOTERO_CONFLICT')
  })

  it('continues an items listing with its cursor and rejects a malformed cursor', async () => {
    const script = syntheticLibrary({ items: 5, collections: 0 })
    world = await bootZotero({ transport: script.transport })

    const first = await world.zotero.items({ limit: 3 })
    const rest = await world.zotero.items({ limit: 3, cursor: first.next })

    expect(first).toMatchObject({ truncated: true, next: { version: 50, start: 3 } })
    expect(rest.items.map(item => item.key)).toEqual(['ITEMDDDD', 'ITEMEEEE'])
    expect(rest).toMatchObject({ truncated: false, next: undefined })
    await rejectedWith(world.zotero.items({ cursor: { version: 50, start: -1 } }), 'ZOTERO_INPUT_INVALID')
    await rejectedWith(world.zotero.collections({ cursor: { version: 1.5, start: 0 } }), 'ZOTERO_INPUT_INVALID')
    await rejectedWith(world.zotero.changes({ since: 1, cursor: { version: 50, itemsStart: 0, collectionsStart: -2 } }), 'ZOTERO_INPUT_INVALID')
  })

  it('lists trashed items and collections with a deleted flag in a sync read', async () => {
    const script = syntheticLibrary({ items: 3, collections: 3 })
    world = await bootZotero({ transport: script.transport })

    const result = await world.zotero.changes({ since: 10 })

    expect(result.items.map(item => item.deleted)).toEqual([undefined, true, undefined])
    expect(result.collections.map(collection => collection.deleted)).toEqual([undefined, true, undefined])
    const queries = script.seen.filter(entry => !entry.url.pathname.endsWith('/deleted')).map(entry => entry.url.searchParams.get('includeTrashed'))
    expect(queries).toEqual(['1', '1', '1', '1'])
  })

  it('does not ask for trashed items in a plain listing', async () => {
    const script = syntheticLibrary({ items: 1, collections: 0 })
    world = await bootZotero({ transport: script.transport })
    await world.zotero.items()
    expect(script.seen[0]?.url.searchParams.has('includeTrashed')).toBe(false)
  })
})
