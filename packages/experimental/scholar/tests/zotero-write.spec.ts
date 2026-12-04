/** Writes: the publish-class approval gate, refusal before any request, and recorded writes after approval. */

import { afterEach, describe, expect, it } from 'vitest'
import { Config, prepareWrite, resolveZoteroSpec, writeRequestOf, zoteroCollectionKey, zoteroItemKey, type ZoteroWriteRequest } from '../src/zotero.ts'
import { BASE_CONFIG, SECRET, TOKEN, bootZotero, call, implOf, rejectedWith, replay, reply, scripted, textOf, type BootZoteroOptions, type ZoteroWorld } from './support/zotero-harness.ts'

let world: ZoteroWorld | undefined

afterEach(async () => {
  await world?.dispose()
  world = undefined
})

const ADD_ITEM = {
  action: 'add_item',
  itemType: 'preprint',
  title: 'Mamba: Linear-Time Sequence Modeling',
  creators: [{ firstName: 'Albert', lastName: 'Gu' }, { firstName: 'Tri', lastName: 'Dao' }],
  date: '2023-12-01',
  url: 'https://arxiv.org/abs/2312.00752',
  tags: ['ssm'],
  collections: ['KAAA2222'],
}
const ADD_NOTE = { action: 'add_note', parentItem: 'PAPR2222', note: 'Read section 3.2 first.\n\nCompare & contrast with RNNs.' }
const UPDATE = { action: 'update_item', key: 'PAPR2222', version: 41, title: 'Attention Is All You Need (NeurIPS 2017)' }

async function boot(options: BootZoteroOptions = {}) {
  const script = replay()
  const booted = await bootZotero({ transport: script.transport, ...options })
  world = booted
  return { world: booted, script }
}

describe('approved writes', () => {
  it('declares zotero_write as publish and zotero_read as read', async () => {
    const autonomy = new Map<string, string>()
    await boot({ autonomy })
    expect(Object.fromEntries(autonomy)).toEqual({ zotero_read: 'read', zotero_write: 'publish' })
  })

  it('adds an item only after approval of the exact content, with an idempotency token', async () => {
    const { world: booted, script } = await boot({ approval: 'allowed-once' })

    const result = await call(booted, 'zotero_write', ADD_ITEM)

    expect(result.isError).toBe(false)
    expect(textOf(result)).toContain('item NEWW2222 is now at library version 43')
    expect(booted.prompts).toHaveLength(1)
    expect(booted.prompts[0]).toContain('Write to the Zotero user library 12345; this is a publish action.')
    expect(booted.prompts[0]).toContain('title: Mamba: Linear-Time Sequence Modeling')
    expect(booted.prompts[0]).toContain('collections: ["KAAA2222"]')
    expect(script.seen).toHaveLength(1)
    const { request, url } = script.seen[0]!
    expect(request.method).toBe('POST')
    expect(url.pathname).toBe('/users/12345/items')
    expect(request.headers['zotero-write-token']).toBe(TOKEN)
    expect(request.headers['zotero-api-key']).toBe(SECRET)
    expect(request.headers['content-type']).toBe('application/json')
  })

  it('attaches a note as escaped HTML paragraphs', async () => {
    const { world: booted, script } = await boot({ approval: 'allowed-once' })
    const result = await call(booted, 'zotero_write', ADD_NOTE)
    expect(textOf(result)).toContain('item NTTE3333 is now at library version 44')
    expect(JSON.parse(script.seen[0]?.request.body ?? '')).toEqual([{ itemType: 'note', parentItem: 'PAPR2222', note: '<p>Read section 3.2 first.</p><p>Compare &amp; contrast with RNNs.</p>' }])
    expect(booted.prompts[0]).toContain('Attach this note to item PAPR2222.')
  })

  it('updates an item against the version the caller read', async () => {
    const { world: booted, script } = await boot({ approval: 'allowed-once' })
    const result = await call(booted, 'zotero_write', UPDATE)
    expect(textOf(result)).toContain('item PAPR2222 is now at library version 45')
    const { request, url } = script.seen[0]!
    expect(request.method).toBe('PATCH')
    expect(url.pathname).toBe('/users/12345/items/PAPR2222')
    expect(request.headers['if-unmodified-since-version']).toBe('41')
    expect(request.headers['zotero-write-token']).toBeUndefined()
    expect(booted.prompts[0]).toContain('which must still be at library version 41')
  })

  it('reports a stale version as a conflict and a refused object with Zotero\'s reason', async () => {
    const { world: booted } = await boot({ approval: 'allowed-once' })
    const stale = await call(booted, 'zotero_write', { action: 'update_item', key: 'PAPR3333', version: 40, title: 'Stale' })
    expect(stale.isError).toBe(true)
    expect(textOf(stale)).toContain('ZOTERO_CONFLICT')
    const refused = await call(booted, 'zotero_write', { action: 'add_item', itemType: 'book', title: 'Bad DOI', doi: '10.1/x' })
    expect(textOf(refused)).toContain('ZOTERO_WRITE_REJECTED')
    expect(textOf(refused)).toContain("'DOI' is not a valid field for type 'book'")
  })

  it('repeats a write token across retries of the same write', async () => {
    const script = scripted((_request, _url, count) => count === 0
      ? reply(503, '', { 'retry-after': '1' })
      : reply(200, { successful: { 0: { key: 'NEWW2222', version: 43 } }, failed: {} }, { 'last-modified-version': '43' }))
    const booted = await bootZotero({ transport: script.transport, approval: 'allowed-once' })
    world = booted
    expect((await call(booted, 'zotero_write', ADD_ITEM)).isError).toBe(false)
    expect(script.seen.map(entry => entry.request.headers['zotero-write-token'])).toEqual([TOKEN, TOKEN])
  })
})

describe('writes without approval', () => {
  it.each(['rejected', 'cancelled', 'unavailable'] as const)('sends nothing and reads no credential after the answer %s', async (answer) => {
    const { world: booted, script } = await boot({ approval: answer })
    for (const args of [ADD_ITEM, ADD_NOTE, UPDATE]) {
      const result = await call(booted, 'zotero_write', args)
      expect(result.isError).toBe(true)
    }
    expect(script.seen).toHaveLength(0)
    expect(booted.resolves()).toBe(0)
  })

  it('denies when no approval service exists', async () => {
    const { world: booted, script } = await boot()
    expect((await call(booted, 'zotero_write', ADD_ITEM)).isError).toBe(true)
    expect(script.seen).toHaveLength(0)
    expect(booted.resolves()).toBe(0)
  })

  it('refuses a direct service write that carries no recorded approval, before the credential is read', async () => {
    const { world: booted, script } = await boot({ approval: 'allowed-once' })
    const request: ZoteroWriteRequest = { kind: 'add-note', parentItem: zoteroItemKey('PAPR2222'), note: 'hello' }

    const error = await rejectedWith(booted.zotero.write(request, { callId: 'never-gated' }), 'ZOTERO_APPROVAL_REQUIRED')

    expect(error.message).not.toContain(SECRET)
    expect(script.seen).toHaveLength(0)
    expect(booted.resolves()).toBe(0)
  })

  it('refuses a write whose content differs from the approved content', async () => {
    const { world: booted, script } = await boot()
    const impl = implOf(booted)
    const approved: ZoteroWriteRequest = { kind: 'add-note', parentItem: zoteroItemKey('PAPR2222'), note: 'approved text' }
    const swapped: ZoteroWriteRequest = { kind: 'add-note', parentItem: zoteroItemKey('PAPR2222'), note: 'something else' }
    impl.approvals.record('call-1', prepareWrite(approved, impl.spec).digest)

    await rejectedWith(booted.zotero.write(swapped, { callId: 'call-1' }), 'ZOTERO_APPROVAL_REQUIRED')

    expect(script.seen).toHaveLength(0)
    // The refused attempt spent the approval, so even the approved content needs a new one.
    await rejectedWith(booted.zotero.write(approved, { callId: 'call-1' }), 'ZOTERO_APPROVAL_REQUIRED')
  })

  it('uses each approval once', async () => {
    const { world: booted, script } = await boot()
    const impl = implOf(booted)
    const request: ZoteroWriteRequest = {
      kind: 'update-item', key: zoteroItemKey('PAPR2222'), version: 41, fields: { title: 'Attention Is All You Need (NeurIPS 2017)' },
    }
    impl.approvals.record('call-2', prepareWrite(request, impl.spec).digest)

    expect(await booted.zotero.write(request, { callId: 'call-2' })).toEqual({ kind: 'update-item', key: 'PAPR2222', version: 45 })
    await rejectedWith(booted.zotero.write(request, { callId: 'call-2' }), 'ZOTERO_APPROVAL_REQUIRED')
    expect(script.seen).toHaveLength(1)
  })

  it('bounds the ledger of recorded approvals, dropping the oldest', async () => {
    const { world: booted } = await boot()
    const { approvals } = implOf(booted)
    for (let index = 0; index < 300; index += 1) approvals.record(`call-${index}`, 'digest')
    expect(approvals.take('call-0')).toBeUndefined()
    expect(approvals.take('call-299')).toBe('digest')
    approvals.record('call-299', 'again')
    approvals.record('call-299', 'newest')
    expect(approvals.take('call-299')).toBe('newest')
  })
})

describe('gate refusals', () => {
  it('denies content that cannot be shown in full, without prompting or sending', async () => {
    const { world: booted, script } = await boot({
      approval: 'allowed-once',
      config: { libraryId: 12345, apiKeyRef: 'ZOTERO_API_KEY', pageSize: 2, minIntervalMs: 0, maxWriteChars: 300 },
    })
    const tooLong = await call(booted, 'zotero_write', { ...ADD_NOTE, note: 'x'.repeat(400) })
    expect(textOf(tooLong)).toContain('cannot show the exact content for approval: the write is longer than the approval display limit')
    for (const args of [
      { action: 'add_item', itemType: 'book' },
      { action: 'add_item', title: 'No type' },
      { action: 'add_note', parentItem: 'bad' },
      { action: 'add_note', note: 'no parent' },
      { action: 'update_item', key: 'PAPR2222', title: 'No version' },
      { action: 'update_item', key: 'PAPR2222', version: 41 },
      { action: 'add_item', itemType: 'book', title: 'Bad collection', collections: ['nope'] },
    ]) {
      const result = await call(booted, 'zotero_write', args)
      expect(result.isError, JSON.stringify(args)).toBe(true)
      expect(textOf(result)).toContain('cannot show the exact content for approval')
    }
    expect(booted.prompts).toEqual([])
    expect(script.seen).toHaveLength(0)
  })

  it('denies a failure that is not a Zotero error with a generic reason', async () => {
    const { world: booted } = await boot({ approval: 'allowed-once' })
    const result = await call(booted, 'zotero_write', { action: 'add_item', itemType: 'book', title: 'x', creators: 'not-an-array' })
    expect(result.isError).toBe(true)
    expect(booted.prompts).toEqual([])
  })

  it('does not prompt for reads', async () => {
    const { world: booted } = await boot({ approval: 'rejected' })
    const result = await call(booted, 'zotero_read', { action: 'collections' })
    expect(result.isError).toBe(false)
    expect(booted.prompts).toEqual([])
  })

  it('shows creators, tags, and collections of a new item as typed', () => {
    const view = prepareWrite({
      kind: 'add-item',
      item: { itemType: 'book', title: 'T', creators: [{ name: 'Org' }], tags: ['a', 'b'], abstract: 'multi\nline', doi: '10.1/x' },
      collections: [zoteroCollectionKey('KAAA2222')],
    }, SPEC).view
    expect(view).toContain('creators: [{"creatorType":"author","name":"Org"}]')
    expect(view).toContain('tags: [{"tag":"a"},{"tag":"b"}]')
    expect(view).toContain('abstractNote: multi line')
  })
})

const SPEC = resolveZoteroSpec(Config(BASE_CONFIG))

describe('write request arguments', () => {
  it('turns tool arguments into the request the gate showed', () => {
    expect(writeRequestOf(ADD_ITEM)).toMatchObject({ kind: 'add-item', item: { itemType: 'preprint' }, collections: ['KAAA2222'] })
    expect(() => writeRequestOf({ action: 'delete_item' })).toThrow('arguments do not match')
    expect(() => writeRequestOf(null)).toThrow('arguments do not match')
    expect(() => writeRequestOf({ action: 'add_note', parentItem: 'x', note: 'y' })).toThrow('a key must be')
  })

  it('gives equal content an equal digest and different content a different one', () => {
    const note = (text: string): ZoteroWriteRequest => ({ kind: 'add-note', parentItem: zoteroItemKey('PAPR2222'), note: text })
    expect(prepareWrite(note('same'), SPEC).digest).toBe(prepareWrite(note('same'), SPEC).digest)
    expect(prepareWrite(note('same'), SPEC).digest).not.toBe(prepareWrite(note('other'), SPEC).digest)
    expect(prepareWrite(note('same'), { ...SPEC, libraryId: 99 }).digest).not.toBe(prepareWrite(note('same'), SPEC).digest)
  })
})
