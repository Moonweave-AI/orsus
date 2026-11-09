import { describe, expect, it } from 'vitest'
import { databaseRows, hasKindRenderer, rowValues } from '../src/client/view-rows.ts'

function page(id: string, parentId: string | null): { id: string; parentId: string | null } {
  return { id, parentId }
}

describe('saved-view rows', () => {
  it('collects the rows of a database with their descendants in tree order and nothing else', () => {
    const pages = [page('db', null), page('a', 'db'), page('other', null), page('a1', 'a'), page('b', 'db'),
      page('a1x', 'a1'), page('foreign', 'other')]
    expect(databaseRows(pages, 'db').map(row => row.id)).toEqual(['a', 'a1', 'a1x', 'b'])
    expect(databaseRows(pages, 'missing')).toEqual([])
  })

  it('limits cell values to the given rows', () => {
    const rows = [page('a', 'db'), page('a1', 'a')]
    const values = [{ pageId: 'a', text: '1' }, { pageId: 'a1', text: '2' }, { pageId: 'z', text: '3' }]
    expect(rowValues(values, rows)).toEqual(values.slice(0, 2))
  })

  it('finds a keyed renderer by its key', () => {
    const entries = [{ options: { key: 'board' } }, { options: {} }]
    expect(hasKindRenderer(entries, 'board')).toBe(true)
    expect(hasKindRenderer(entries, 'gantt')).toBe(false)
  })
})
