/** Small pure helpers of the Docs page: people, relative times, the no-change handler, the tree walk, and the Host entry. */
import { describe, expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'
import { unchanged } from '../src/client/DocPage.tsx'
import { ago, personOf } from '../src/client/people.ts'
import { descendantsOf } from '../src/client/tree.ts'
import { doc } from './store.support.client.ts'

describe('people', () => {
  it('names an unknown id by kind and words a recent time in seconds', () => {
    expect(personOf([], 'agent-x')).toMatchObject({ kind: 'agent', name: 'agent-x', self: false })
    expect(personOf([], 'u1').kind).toBe('human')
    expect(ago('en', 1_000, 1_000)).toBe('now')
    expect(ago('en', 0, 120_000)).toBe('2 minutes ago')
  })
})

describe('helpers', () => {
  it('accepts no change, lists descendants, and has no Host behavior', () => {
    unchanged()
    expect(descendantsOf([doc('a'), doc('b', { parent: 'a' }), doc('c', { parent: 'b' }), doc('d', { parent: 'a', trashed: true })], 'a')).toEqual(['b', 'c'])
    apply()
  })
})

describe('saved page templates', () => {
  it('offers only the well-formed entries of browser storage, and nothing when storage is unreadable', async () => {
    const good = { id: 'a', title: 'A', body: '', scope: 'mine', isDefault: false, used: 0 }
    const read = async (stored: string | null): Promise<unknown> => {
      vi.resetModules()
      vi.stubGlobal('window', { localStorage: { getItem: () => stored } })
      const { getCustomTemplates } = await import('../src/client/templates.ts')
      return getCustomTemplates()
    }
    const broken = [null, 7, { ...good, id: 1 }, { ...good, title: 1 }, { ...good, body: 1 }, { ...good, scope: 'team' },
      { ...good, isDefault: 'no' }, { ...good, used: '0' }]
    expect(await read(JSON.stringify([...broken, good, { ...good, id: 'b', scope: 'space' }])))
      .toEqual([good, { ...good, id: 'b', scope: 'space' }])
    expect(await read('{"id":"a"}')).toEqual([])
    expect(await read('not json')).toEqual([])
    expect(await read(null)).toEqual([])
    vi.unstubAllGlobals()
  })
})

describe('Docs addresses', () => {
  it('reads page and row addresses and refuses anything else', async () => {
    const { parseDocsHash } = await import('../src/client/route.ts')
    expect(parseDocsHash('#/docs/%E0%A4%A?x=1')).toEqual({ kind: 'doc', docId: '%E0%A4%A' })
    expect(parseDocsHash('#/docs/%20')).toEqual({ kind: 'root' })
    expect(parseDocsHash('#/docs/a/row/r')).toEqual({ kind: 'row', docId: 'a', rowId: 'r' })
    expect(parseDocsHash('#/docs/a/col/r')).toBeNull()
    expect(parseDocsHash('#/docs/a/row/%20')).toBeNull()
    expect(parseDocsHash('#/docs/%20/row/r')).toBeNull()
    expect(parseDocsHash('#/docs/a/b')).toBeNull()
  })

  it('moves the address to the shown page with a history entry once it names another page', async () => {
    const { writeDocsHash } = await import('../src/client/route.ts')
    const location = { hash: '#/docs/a' }
    vi.stubGlobal('window', { location })
    writeDocsHash('a')
    expect(location.hash).toBe('#/docs/a')
    writeDocsHash('b c')
    expect(location.hash).toBe('#/docs/b%20c')
    location.hash = '#/files'
    writeDocsHash('b')
    expect(location.hash).toBe('#/files')
    vi.unstubAllGlobals()
  })
})
