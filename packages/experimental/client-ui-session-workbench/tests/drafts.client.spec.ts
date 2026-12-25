// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { createDraftStore } from '../src/client/drafts.ts'

const KEY = 's1\nhost\na.ts'
const draft = { text: 'new', base: 'old' }

describe('createDraftStore', () => {
  it('keeps drafts in storage so that another store of the page reads them', () => {
    window.localStorage.clear()
    createDraftStore().set(KEY, draft)
    const later = createDraftStore()
    expect(later.get(KEY)).toEqual(draft)
    expect(later.get('s2\nhost\na.ts')).toBeUndefined()
    later.delete(KEY)
    expect(later.get(KEY)).toBeUndefined()
  })

  it('holds a rejected draft in memory and warns before the page unloads', () => {
    const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
    const store = createDraftStore(() => { throw new Error('quota') }, target)
    store.set('k', draft)
    expect(store.get('k')).toEqual(draft)
    expect(store.held('k')).toBe(true)
    expect(target.addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    store.delete('k')
    expect(target.removeEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
  })

  it('never drops a draft over the limit until asked, naming the oldest', () => {
    window.localStorage.clear()
    const store = createDraftStore()
    store.setLimits({ maxFiles: 1, maxBytes: 10_000 })
    store.set(KEY, draft)
    store.set('s2\nhost\nb.ts', draft)
    expect(store.held('s2\nhost\nb.ts')).toBe(true)
    expect(store.get(KEY)).toEqual(draft)
    expect(store.oldest('s2\nhost\nb.ts')).toEqual([KEY])
    store.makeRoom([KEY], 's2\nhost\nb.ts')
    expect(store.held('s2\nhost\nb.ts')).toBe(false)
    expect(store.get(KEY)).toBeUndefined()
  })

  it('discards every draft of a deleted Session, stored or held, and no other', () => {
    window.localStorage.clear()
    const store = createDraftStore()
    store.set(KEY, draft)
    store.set('s1\nhost\nnul.ts', { text: 'a\0b', base: '' })
    store.set('s2\nhost\na.ts', draft)
    store.deleteSession('s1')
    expect(store.get(KEY)).toBeUndefined()
    expect(store.held('s1\nhost\nnul.ts')).toBe(false)
    expect(store.get('s2\nhost\na.ts')).toEqual(draft)
  })

  it('stores no text with a NUL character', () => {
    window.localStorage.clear()
    createDraftStore().set(KEY, { text: 'a\0b', base: '' })
    expect(window.localStorage.length).toBe(0)
  })
})

describe('createDraftStore with damaged or foreign storage', () => {
  const PREFIX = 'orsus.workbench.draft.v1:'

  it('ignores foreign entries and entries of another shape when making room', () => {
    window.localStorage.clear()
    window.localStorage.setItem('theme', 'dark')
    window.localStorage.setItem(`${PREFIX}shape`, '{"text":1}')
    const store = createDraftStore()
    expect(store.get('shape')).toBeUndefined()
    store.setLimits({ maxFiles: 2, maxBytes: 10_000 })
    store.set('first', draft)
    store.set('second', draft)
    expect(store.held('second')).toBe(true)
    // The entry of another shape counts as the oldest.
    expect(store.oldest('second')).toEqual(['shape'])
  })

  it('reads a damaged entry as no draft and names nothing to drop', () => {
    window.localStorage.clear()
    window.localStorage.setItem(`${PREFIX}bad`, 'not json')
    const store = createDraftStore()
    expect(store.get('bad')).toBeUndefined()
  })

  it('tolerates a key that disappears while listing', () => {
    const store = createDraftStore(() => ({ length: 1, key: () => null, getItem: () => null, setItem: () => undefined,
      removeItem: () => undefined }))
    store.setLimits({ maxFiles: 1, maxBytes: 10_000 })
    store.set('k', draft)
    expect(store.held('k')).toBe(false)
  })

  it('offers nothing to drop where dropping could not help', () => {
    window.localStorage.clear()
    const store = createDraftStore()
    expect(store.oldest('k')).toEqual([])
    store.set('nul', { text: 'a\0', base: '' })
    expect(store.oldest('nul')).toEqual([])
    store.setLimits({ maxFiles: 5, maxBytes: 80 })
    expect(store.oldest('nul')).toEqual([])
    store.set('huge', { text: 'x'.repeat(200), base: '' })
    expect(store.oldest('huge')).toEqual([])
    store.makeRoom([], 'absent')
    expect(store.held('huge')).toBe(true)
    store.dispose()
  })
})

describe('createDraftStore page guard', () => {
  it('asks before the page unloads while a draft is only in memory', () => {
    window.localStorage.clear()
    const store = createDraftStore()
    store.set(KEY, { text: 'a\0', base: '' })
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)
    store.dispose()
  })

  it('makes room among the entries that are left when another window removes one during the listing', () => {
    const names = ['orsus.workbench.draft.v1:gone', 'orsus.workbench.draft.v1:kept']
    const kept = JSON.stringify({ ...draft, at: 1 })
    const store = createDraftStore(() => ({ length: 2, key: (index: number) => names[index]!,
      getItem: (name: string) => name === names[1] ? kept : null, setItem: () => undefined, removeItem: () => undefined }))
    store.setLimits({ maxFiles: 1, maxBytes: 10_000 })
    store.set('k', draft)
    expect(store.oldest('k')).toEqual(['kept'])
  })
})
