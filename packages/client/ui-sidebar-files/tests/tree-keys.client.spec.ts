/** Pure key resolution for the file tree. */
import { describe, expect, it } from 'vitest'
import { treeKeyAction, type TreeRow } from '../src/client/tree-keys.ts'

const rows: TreeRow[] = [
  { name: 'src', depth: 0, directory: true, expanded: true },
  { name: 'lib', depth: 1, directory: true, expanded: false },
  { name: 'a.ts', depth: 1, directory: false, expanded: false },
  { name: 'README.md', depth: 0, directory: false, expanded: false },
  { name: 'readme.zh.md', depth: 0, directory: false, expanded: false },
]

describe('treeKeyAction', () => {
  it('moves within bounds and jumps to the ends', () => {
    expect(treeKeyAction(rows, 0, 'ArrowUp', '')).toEqual({ kind: 'focus', index: 0 })
    expect(treeKeyAction(rows, 4, 'ArrowDown', '')).toEqual({ kind: 'focus', index: 4 })
    expect(treeKeyAction(rows, 1, 'ArrowDown', '')).toEqual({ kind: 'focus', index: 2 })
    expect(treeKeyAction(rows, 2, 'Home', '')).toEqual({ kind: 'focus', index: 0 })
    expect(treeKeyAction(rows, 2, 'End', '')).toEqual({ kind: 'focus', index: 4 })
  })

  it('expands, enters, collapses and climbs with the horizontal arrows', () => {
    expect(treeKeyAction(rows, 1, 'ArrowRight', '')).toEqual({ kind: 'expand', index: 1 })
    expect(treeKeyAction(rows, 0, 'ArrowRight', '')).toEqual({ kind: 'focus', index: 1 })
    expect(treeKeyAction(rows, 2, 'ArrowRight', '')).toBeUndefined()
    expect(treeKeyAction([{ ...rows[0]!, expanded: true }], 0, 'ArrowRight', '')).toBeUndefined()
    expect(treeKeyAction(rows, 0, 'ArrowLeft', '')).toEqual({ kind: 'collapse', index: 0 })
    expect(treeKeyAction(rows, 2, 'ArrowLeft', '')).toEqual({ kind: 'focus', index: 0 })
    expect(treeKeyAction(rows, 3, 'ArrowLeft', '')).toBeUndefined()
  })

  it('matches typed prefixes and cycles a repeated letter', () => {
    expect(treeKeyAction(rows, 0, 'r', '')).toEqual({ kind: 'typeahead', index: 3, prefix: 'r' })
    expect(treeKeyAction(rows, 3, 'r', 'r')).toEqual({ kind: 'typeahead', index: 4, prefix: 'rr' })
    expect(treeKeyAction(rows, 0, 'e', 'r')).toEqual({ kind: 'typeahead', index: 3, prefix: 're' })
    expect(treeKeyAction(rows, 0, 'z', '')).toBeUndefined()
  })

  it('ignores other keys and an empty tree', () => {
    expect(treeKeyAction(rows, 0, ' ', '')).toBeUndefined()
    expect(treeKeyAction(rows, 0, 'Tab', '')).toBeUndefined()
    expect(treeKeyAction([], 0, 'ArrowDown', '')).toBeUndefined()
  })
})
