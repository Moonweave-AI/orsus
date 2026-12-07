/** Write validation, the approval view, response parsing, and key branding. */

import { describe, expect, it } from 'vitest'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import {
  Config, ZoteroServiceImpl, isZoteroKey, noteHtml, prepareWrite, resolveZoteroSpec, zoteroCollectionKey, zoteroItemKey,
  type ZoteroNewItem, type ZoteroWriteRequest,
} from '../src/zotero.ts'
import { parseCollections, parseDeleted, parseItem, parseItems, parseWrite } from '../src/zotero/parse.ts'
import { AutoClock } from './support/harness.ts'
import { BASE_CONFIG, SESSION, approvalRef, reply, scripted } from './support/zotero-harness.ts'

const SPEC = resolveZoteroSpec(Config(BASE_CONFIG))
const PARENT = zoteroItemKey('PAPR2222')
const KEY = zoteroItemKey('PAPR3333')

const item = (patch: Partial<ZoteroNewItem> = {}): ZoteroWriteRequest => ({ kind: 'add-item', item: { itemType: 'book', title: 'T', ...patch } })
const note = (text: string, tags?: string[]): ZoteroWriteRequest => ({ kind: 'add-note', parentItem: PARENT, note: text, tags })
const update = (fields: object, version = 1): ZoteroWriteRequest => ({ kind: 'update-item', key: KEY, version, fields })

describe('keys', () => {
  it('brands Zotero keys and refuses other text', () => {
    expect(zoteroItemKey('PAPR2222')).toBe('PAPR2222')
    expect(zoteroCollectionKey('KAAA2222')).toBe('KAAA2222')
    for (const text of ['', 'papr2222', 'PAPR222', 'PAPR22222', 'PAPR0222', 'PAPRO222']) {
      expect(isZoteroKey(text)).toBe(false)
      expect(() => zoteroItemKey(text)).toThrow('item key must be')
      expect(() => zoteroCollectionKey(text)).toThrow('collection key must be')
    }
  })
})

describe('prepareWrite', () => {
  it('prepares a create as a one-element array and a patch with its precondition', () => {
    const created = prepareWrite(item({ doi: ' 10.1/x ', date: '2020', abstract: 'a\n  b', tags: ['t'], creators: [{ name: 'Org' }, { firstName: 'A', lastName: 'B' }] }), SPEC)
    expect(created).toMatchObject({ method: 'POST', path: '/items', unmodifiedSince: undefined })
    expect(JSON.parse(created.body)).toEqual([{
      itemType: 'book',
      title: 'T',
      date: '2020',
      DOI: '10.1/x',
      abstractNote: 'a b',
      tags: [{ tag: 't' }],
      creators: [{ creatorType: 'author', name: 'Org' }, { creatorType: 'author', firstName: 'A', lastName: 'B' }],
    }])
    const patch = prepareWrite(update({ title: 'New', url: 'https://example.org/x', tags: [] }, 3), SPEC)
    expect(patch).toMatchObject({ method: 'PATCH', path: '/items/PAPR3333', unmodifiedSince: 3 })
    expect(JSON.parse(patch.body)).toEqual({ title: 'New', url: 'https://example.org/x', tags: [] })
    expect(patch.view).toContain('Change item PAPR3333, which must still be at library version 3.')
  })

  it('prepares a note with tags', () => {
    expect(JSON.parse(prepareWrite(note('hi', ['t']), SPEC).body)).toEqual([{ itemType: 'note', parentItem: 'PAPR2222', note: '<p>hi</p>', tags: [{ tag: 't' }] }])
  })

  it.each([
    ['an empty title', item({ title: '  ' }), 'title must not be empty'],
    ['a title with a line break', item({ title: 'a\nb' }), 'title must be one line'],
    ['a NUL in a title', item({ title: 'a\0b' }), 'title must be one line'],
    ['a title that is too long', item({ title: 'x'.repeat(1001) }), 'at most 1000 characters'],
    ['an item type with spaces', item({ itemType: 'journal article' }), 'itemType must be a Zotero item type'],
    ['an empty item type', item({ itemType: '' }), 'itemType must be a Zotero item type'],
    ['an empty abstract', item({ abstract: ' \n ' }), 'abstract must not be empty'],
    ['a NUL in an abstract', item({ abstract: 'a\0' }), 'abstract must be at most'],
    ['an abstract that is too long', item({ abstract: 'x'.repeat(20_001) }), 'abstract must be at most'],
    ['too many tags', item({ tags: Array.from({ length: 51 }, (_, index) => `t${index}`) }), 'at most 50 tags'],
    ['an empty tag', item({ tags: [''] }), 'tag must not be empty'],
    ['a non-http url', item({ url: 'file:///etc/passwd' }), 'url must be an http or https address'],
    ['a url that is not a URL', item({ url: 'not a url' }), 'url must be an http or https address'],
    ['too many creators', item({ creators: Array.from({ length: 51 }, () => ({ name: 'x' })) }), 'at most 50 creators'],
    ['a creator with both forms', item({ creators: [{ name: 'x', lastName: 'y' }] }), 'either name or firstName and lastName'],
    ['a creator with one half', item({ creators: [{ firstName: 'x' }] }), 'both firstName and lastName'],
    ['an empty note', note(' \n\n '), 'note must not be empty'],
    ['an update without fields', update({}), 'at least one field'],
    ['a negative version', update({ title: 'x' }, -1), 'version must be a non-negative integer'],
    ['a fractional version', update({ title: 'x' }, 1.5), 'version must be a non-negative integer'],
  ])('refuses %s', (_label, request, message) => {
    expect(() => prepareWrite(request, SPEC)).toThrow(message)
  })

  it('refuses more than twenty collections', () => {
    const collections = Array.from({ length: 21 }, () => zoteroCollectionKey('KAAA2222'))
    expect(() => prepareWrite({ kind: 'add-item', item: { itemType: 'book', title: 'T' }, collections }, SPEC)).toThrow('at most 20 collections')
  })

  it('refuses content the approval view cannot show within maxWriteChars', () => {
    expect(() => prepareWrite(note('x'.repeat(300)), { ...SPEC, maxWriteChars: 300 })).toThrow('longer than the approval display limit')
    expect(() => prepareWrite(note('x'.repeat(300)), SPEC)).not.toThrow()
  })
})

describe('noteHtml', () => {
  it('escapes markup, splits paragraphs on blank lines, and keeps single line breaks', () => {
    expect(noteHtml('a <b> & c\nsecond line\r\n\r\n\r\nnext')).toBe('<p>a &lt;b&gt; &amp; c<br/>second line</p><p>next</p>')
    expect(noteHtml('  \n ')).toBe('')
  })
})

describe('response parsing', () => {
  const data = { itemType: 'book' }

  it('normalizes sparse items', () => {
    const parsed = parseItem(JSON.stringify({ key: 'PAPR2222', version: 1, data }))
    expect(parsed).toMatchObject({ itemType: 'book', creators: [], tags: [], collections: [], title: undefined, attachment: undefined, note: undefined })
    const attachment = parseItem(JSON.stringify({ key: 'ATCH2222', version: 1, data: { itemType: 'attachment', parentItem: false } }))
    expect(attachment.attachment).toEqual({ linkMode: 'unknown', contentType: undefined, filename: undefined, md5: undefined, url: undefined })
    expect(attachment.parentItem).toBeUndefined()
    expect(parseItem(JSON.stringify({ key: 'NTTE2222', version: 1, data: { itemType: 'note' } })).note).toBe('')
    expect(parseItems('[]')).toEqual([])
  })

  it('normalizes sparse collections and deleted lists', () => {
    expect(parseCollections(JSON.stringify([{ key: 'KAAA2222', version: 1, data: { name: 'n' } }]))[0]).toEqual({
      key: 'KAAA2222', version: 1, name: 'n', parentCollection: undefined, numItems: undefined, numCollections: undefined,
    })
    expect(parseDeleted('{}')).toEqual({ items: [], collections: [] })
    expect(parseWrite('{}')).toEqual({ successful: {}, failed: {} })
  })
})

describe('write responses', () => {
  const request: ZoteroWriteRequest = { kind: 'add-note', parentItem: PARENT, note: 'x' }

  async function write(response: ReturnType<typeof reply>, newToken?: () => string) {
    const script = scripted(() => response)
    const service = new ZoteroServiceImpl({ spec: SPEC, transport: script.transport, clock: new AutoClock(), readKey: () => Promise.resolve('key'), newToken })
    service.approvals.record(SESSION, ToolCallId('c'), prepareWrite(request, SPEC).digest)
    return { run: () => service.write(request, approvalRef('c')), script }
  }

  it('draws the idempotency token from a random UUID by default', async () => {
    const { run, script } = await write(reply(200, { successful: { 0: { key: 'NEWW2222', version: 5 } }, failed: {} }))
    await run()
    expect(script.seen[0]?.request.headers['zotero-write-token']).toMatch(/^[0-9a-f]{32}$/)
  })

  it('reports a refusal without code or message, and a response that names no created object', async () => {
    const refused = await write(reply(200, { successful: {}, failed: { 0: {} } }))
    await expect(refused.run()).rejects.toMatchObject({ code: 'ZOTERO_WRITE_REJECTED', message: 'Zotero refused the object (code unknown): no reason given' })
    const empty = await write(reply(200, { successful: {}, failed: {} }))
    await expect(empty.run()).rejects.toMatchObject({ code: 'ZOTERO_RESPONSE_INVALID' })
  })

  it('requires the library version header on an update', async () => {
    const service = new ZoteroServiceImpl({
      spec: SPEC,
      transport: () => Promise.resolve({ status: 204, headers: {}, body: new Uint8Array() }),
      clock: new AutoClock(),
      readKey: () => Promise.resolve('key'),
    })
    const patch = update({ title: 'x' })
    service.approvals.record(SESSION, ToolCallId('c'), prepareWrite(patch, SPEC).digest)
    await expect(service.write(patch, approvalRef('c'))).rejects.toMatchObject({ code: 'ZOTERO_RESPONSE_INVALID' })
  })
})

describe('approval view fidelity', () => {
  it('turns a lone carriage return into a line break so the approver sees what is stored', () => {
    expect(noteHtml('first\rsecond')).toBe('<p>first<br/>second</p>')
    expect(noteHtml('one\r\n\r\ntwo\r\rthree')).toBe('<p>one</p><p>two</p><p>three</p>')
    const view = prepareWrite(note('harmless\rhidden?'), SPEC).view
    expect(view).not.toContain('\r')
  })

  it('refuses control, bidirectional, zero-width, and separator characters in every shown field', () => {
    for (const hidden of ['‮', '​', '⁦', '\u0007', '\u0085', ' ', ' ', '﻿']) {
      const label = JSON.stringify(hidden)
      expect(() => prepareWrite(item({ title: `a${hidden}b` }), SPEC), label).toThrow(/control or invisible/)
      // An abstract collapses whitespace, so a separator that `\s` matches becomes a visible space instead.
      if (!/\s/.test(hidden)) expect(() => prepareWrite(item({ abstract: `a${hidden}b` }), SPEC), label).toThrow(/control or invisible/)
      else expect(prepareWrite(item({ abstract: `a${hidden}b` }), SPEC).view).toContain('abstractNote: a b')
      expect(() => prepareWrite(item({ tags: [`a${hidden}b`] }), SPEC), label).toThrow(/control or invisible/)
      expect(() => prepareWrite(item({ creators: [{ name: `a${hidden}b` }] }), SPEC), label).toThrow(/control or invisible/)
      expect(() => prepareWrite(note(`a${hidden}b`), SPEC), label).toThrow(/control or invisible/)
    }
    expect(() => prepareWrite(note('tab\tseparated\nand lines'), SPEC)).not.toThrow()
  })

  it('applies the configured limits on tags, creators, collections, and abstract length', () => {
    const tight = resolveZoteroSpec(Config({ ...BASE_CONFIG, maxTags: 1, maxCreators: 1, maxCollections: 1, maxAbstractChars: 5 }))
    expect(() => prepareWrite(item({ tags: ['a', 'b'] }), tight)).toThrow('at most 1 tags')
    expect(() => prepareWrite(note('x', ['a', 'b']), tight)).toThrow('at most 1 tags')
    expect(() => prepareWrite(item({ creators: [{ name: 'a' }, { name: 'b' }] }), tight)).toThrow('at most 1 creators')
    expect(() => prepareWrite({ kind: 'add-item', item: { itemType: 'book', title: 'T' }, collections: [zoteroCollectionKey('KAAA2222'), zoteroCollectionKey('KBBB3333')] }, tight)).toThrow('at most 1 collections')
    expect(() => prepareWrite(item({ abstract: 'abcdef' }), tight)).toThrow('at most 5 characters')
    expect(() => prepareWrite(item({ tags: ['a'], creators: [{ name: 'a' }], abstract: 'abcde' }), tight)).not.toThrow()
  })
})
