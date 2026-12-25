import { describe, expect, it } from 'vitest'
import { pageAfterCursor } from '../src/cursor-page.ts'
import { EntityId } from '../src/types.ts'

const rows = ['a', 'b', 'c']
const order = { cursorOf: (row: string) => row, isAfter: (row: string, cursor: string) => row > cursor }
const entity = (row: string) => ({ id: EntityId(row), rev: 1 })
const ids = (cursor?: string, limit?: number) => {
  const filter = { ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit }) }
  const page = pageAfterCursor(rows, filter, order, entity)
  return [page.items.map(item => item.id), page.nextCursor]
}

describe('pageAfterCursor', () => {
  it('returns every row without a limit', () => {
    expect(ids()).toEqual([['a', 'b', 'c'], null])
  })

  it('gives a cursor while rows remain and resumes after it', () => {
    expect(ids(undefined, 2)).toEqual([['a', 'b'], 'b'])
    expect(ids('b', 2)).toEqual([['c'], null])
    expect(ids('bb')).toEqual([['c'], null])
    expect(ids(undefined, 0)).toEqual([[], null])
  })
})
