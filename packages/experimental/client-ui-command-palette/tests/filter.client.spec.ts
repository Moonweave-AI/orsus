// @vitest-environment jsdom
/** Query prefixes, section grouping and ranking of palette items. */

import { describe, expect, it } from 'vitest'
import { filterItems, parseQuery } from '../src/client/filter.ts'
import type { PaletteItem, PaletteSection } from '../src/client/types.ts'

function item(id: string, section: PaletteSection, title = id, extra: Partial<PaletteItem> = {}): PaletteItem {
  return { id, title, section, onSelect: () => {}, ...extra }
}

describe('parseQuery', () => {
  it('keeps the active filter and trims plain text', () => {
    expect(parseQuery('  inbox ', 'create')).toEqual({ filter: 'create', text: 'inbox' })
  })

  it.each([
    ['#plan', 'navigate'],
    ['+ task', 'create'],
    ['>sidebar', 'commands'],
    ['?  notes', 'search'],
  ] as const)('maps the prefix in %s to %s', (query, filter) => {
    expect(parseQuery(query, 'all').filter).toBe(filter)
  })

  it('strips the prefix and the spaces after it', () => {
    expect(parseQuery('?  notes', 'all').text).toBe('notes')
  })

  it('treats inherited object keys as plain text', () => {
    expect(parseQuery('constructor', 'all')).toEqual({ filter: 'all', text: 'constructor' })
  })
})

describe('filterItems', () => {
  const items = [
    item('c1', 'commands', 'Toggle sidebar', { keywords: ['panel'], description: 'left navigation' }),
    item('n1', 'navigate', 'Spaces'),
    item('x1', 'create', 'New session'),
    item('s0', 'search', 'ignored static search row'),
  ]

  it('returns static items grouped in section order for a blank query', () => {
    expect(filterItems(items, [], 'all', '').map(i => i.id)).toEqual(['n1', 'x1', 'c1'])
  })

  it('restricts to the active filter', () => {
    expect(filterItems(items, [], 'create', '').map(i => i.id)).toEqual(['x1'])
  })

  it('matches titles, descriptions and keywords once per item', () => {
    expect(filterItems(items, [], 'all', 'panel').map(i => i.id)).toEqual(['c1'])
    expect(filterItems(items, [], 'all', 'navigation').map(i => i.id)).toEqual(['c1'])
    expect(filterItems(items, [], 'all', 'zzz')).toEqual([])
  })

  it('applies a section prefix over the active filter', () => {
    expect(filterItems(items, [], 'create', '#sp').map(i => i.id)).toEqual(['n1'])
  })

  it('appends search results in the search section without ranking them', () => {
    const results = [item('r1', 'navigate', 'Quarterly notes')]
    const found = filterItems(items, results, 'all', 'sp')
    expect(found.map(i => [i.id, i.section])).toEqual([['n1', 'navigate'], ['r1', 'search']])
    expect(filterItems(items, results, 'navigate', '').map(i => i.id)).toEqual(['n1'])
    expect(filterItems(items, results, 'search', '').map(i => i.id)).toEqual(['r1'])
  })
})
