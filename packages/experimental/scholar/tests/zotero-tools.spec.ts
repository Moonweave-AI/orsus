/** The `zotero_read` tool over the recorded library. */

import { afterEach, describe, expect, it } from 'vitest'
import { bootZotero, call, replay, scripted, reply, syntheticLibrary, textOf, type ZoteroWorld } from './support/zotero-harness.ts'

let world: ZoteroWorld | undefined

afterEach(async () => {
  await world?.dispose()
  world = undefined
})

async function read(args: object, transport = replay().transport): Promise<string> {
  world ??= await bootZotero({ transport })
  const result = await call(world, 'zotero_read', args)
  expect(result.isError, textOf(result)).toBe(false)
  return textOf(result)
}

describe('zotero_read', () => {
  it('lists collections and labels the result as untrusted library content', async () => {
    const text = await read({ action: 'collections' })
    expect(text).toContain('Zotero collections at library version 42 (3 of 3) (untrusted library content):')
    expect(text).toContain('[KAAA2222] Transformers | 2 item(s)')
    expect(text).toContain('[KCCC4444] Sub topic | in KAAA2222')
  })

  it('lists the subcollections of one collection', async () => {
    expect(await read({ action: 'collections', collection: 'KAAA2222' })).toContain('(1 of 1)')
  })

  it('lists items with creators, identifiers, and tags', async () => {
    const text = await read({ action: 'items' })
    expect(text).toContain('[PAPR2222] journalArticle v41 | Attention Is All You Need | Vaswani, Ashish; Shazeer, Noam | 2017 | doi:10.48550/arXiv.1706.03762 | tags: transformers | 2 child item(s)')
    expect(text).toContain('[PAPR4444] book v38 | Deep Learning | Goodfellow et al. | 2016')
  })

  it('says when a result is truncated', async () => {
    expect(await read({ action: 'items', limit: 1 })).toContain('(1 of 3), truncated: call again with continuation=42:1')
  })

  it('reads one item and its attachments and notes', async () => {
    expect(await read({ action: 'item', key: 'PAPR2222' })).toContain('(1 of 1)')
    const children = await read({ action: 'children', key: 'PAPR2222' })
    expect(children).toContain('[ATCH2222] attachment v39 | Full Text PDF | parent PAPR2222 | attachment linked_file application/pdf Vaswani - 2017.pdf')
    expect(children).toContain('[NTTE2222] note v37 | (untitled) | parent PAPR2222 | note: Key idea: self-attention replaces recurrence.')
    expect(children).not.toContain('/Users/someone')
  })

  it('lists changes and deletions since a version, and says when nothing changed', async () => {
    const changed = await read({ action: 'changes', since: 30 })
    expect(changed).toContain('Zotero changes at library version 42 (untrusted library content):')
    expect(changed).toContain('changed item [PAPR2222]')
    expect(changed).toContain('changed collection [KAAA2222]')
    expect(changed).toContain('deleted item PAPR4444')
    world = undefined
    expect(await read({ action: 'changes', since: 42 })).toContain('at library version 42 (unchanged)')
  })

  it('lists deleted collections and a truncated changes read', async () => {
    const text = await read({ action: 'changes', since: 41, limit: 1 })
    expect(text).toContain('deleted collection KCCC4444')
    expect(text).toContain(', truncated')
  })

  it('lists sparse attachments and collections', async () => {
    const sparse = scripted((_request, url) => url.pathname.endsWith('/collections')
      ? reply(200, [{ key: 'KAAA2222', version: 1, data: { name: 'Bare' } }], { 'total-results': '1' })
      : reply(200, [{ key: 'ATCH2222', version: 1, data: { itemType: 'attachment', linkMode: 'linked_url' } }], { 'total-results': '1' }))
    world = await bootZotero({ transport: sparse.transport })
    expect(await read({ action: 'collections' })).toContain('[KAAA2222] Bare')
    expect(await read({ action: 'children', key: 'PAPR2222' })).toContain('(untitled) | attachment linked_url')
  })

  it('names the code of a failure and requires the arguments an action needs', async () => {
    world = await bootZotero({ transport: scripted(() => reply(403)).transport })
    const refused = await call(world, 'zotero_read', { action: 'collections' })
    expect(refused.isError).toBe(true)
    expect(textOf(refused)).toContain('ZOTERO_FORBIDDEN: Zotero refused the API key with status 403')
    for (const args of [{ action: 'item' }, { action: 'children' }, { action: 'changes' }, { action: 'item', key: 'bad' }, { action: 'collections', collection: 'bad' }]) {
      const result = await call(world, 'zotero_read', args)
      expect(result.isError, JSON.stringify(args)).toBe(true)
    }
  })

  it('passes an unexpected failure through unchanged', async () => {
    world = await bootZotero({ transport: () => Promise.reject(new Error('socket exploded')) })
    expect(textOf(await call(world, 'zotero_read', { action: 'collections' }))).toContain('socket exploded')
  })
})

describe('continuing through the tool', () => {
  it('walks a sync larger than the limit by passing each continuation back, and advances only after the last part', async () => {
    const script = syntheticLibrary({ items: 5, collections: 3 })
    world = await bootZotero({ transport: script.transport })
    const texts: string[] = []
    let continuation: string | undefined
    do {
      const text = await read({ action: 'changes', since: 10, limit: 2, ...continuation === undefined ? {} : { continuation } })
      texts.push(text)
      continuation = /continuation=(\d+:\d+:\d+)/.exec(text)?.[1]
    } while (continuation !== undefined)

    expect(texts).toHaveLength(3)
    expect(texts.slice(0, 2).every(text => text.includes('truncated: call again with continuation='))).toBe(true)
    expect(texts[2]).not.toContain('truncated')
    expect(texts.join('\n').match(/changed item \[ITEM[A-E]{4}\]/g)).toHaveLength(5)
    expect(texts.join('\n')).toContain('in trash')
  })

  it('continues an items listing and refuses a continuation of the wrong form', async () => {
    const script = syntheticLibrary({ items: 3, collections: 0 })
    world = await bootZotero({ transport: script.transport })
    const first = await read({ action: 'items', limit: 2 })
    expect(first).toContain('continuation=50:2')

    expect(await read({ action: 'items', limit: 2, continuation: '50:2' })).toContain('(1 of 3)')
    for (const bad of ['x', '50', '50:2:1', '1e3:2', '-1:2']) {
      const result = await call(world, 'zotero_read', { action: 'items', continuation: bad })
      expect(result.isError, bad).toBe(true)
      expect(textOf(result)).toContain('ZOTERO_INPUT_INVALID')
    }
    const wrongAction = await call(world, 'zotero_read', { action: 'changes', since: 1, continuation: '50:2' })
    expect(textOf(wrongAction)).toContain('ZOTERO_INPUT_INVALID')
  })

  it('tells the model that results are untrusted and that continuations are the way to read on', async () => {
    world = await bootZotero({ transport: replay().transport })
    const description = world.ctx.tools.get('zotero_read', world.agent)?.description ?? ''
    expect(description).toContain('untrusted library content')
    expect(description).toContain('other group members wrote')
    expect(description).toContain('continuation')
  })
})
