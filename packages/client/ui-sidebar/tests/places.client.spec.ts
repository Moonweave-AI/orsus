import { describe, expect, it, vi } from 'vitest'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { createPlaces, MAX_FAVORITES, MAX_RECENT, PLACES_STORAGE_KEY } from '../src/client/places.ts'

const panel = (id: string) => ({ panel: id as MainPanelId, label: id.toUpperCase() })

function memory(initial?: string) {
  const values = new Map<string, string>(initial === undefined ? [] : [[PLACES_STORAGE_KEY, initial]])
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value) }),
    values,
  }
}

describe('sidebar places', () => {
  it('pins, unpins and refuses past the limit, persisting each change', () => {
    const storage = memory()
    const places = createPlaces(storage)
    expect(places.togglePin(panel('a'))).toBe('pinned')
    expect(places.places.getSnapshot().favorites).toEqual([panel('a')])
    expect(JSON.parse(storage.values.get(PLACES_STORAGE_KEY) ?? '{}').favorites).toHaveLength(1)
    expect(places.togglePin(panel('a'))).toBe('unpinned')
    for (let index = 0; index < MAX_FAVORITES; index += 1) places.togglePin(panel(`p${index}`))
    expect(places.togglePin(panel('extra'))).toBe('full')
    places.unpin('p0' as MainPanelId)
    places.unpin('missing' as MainPanelId)
    expect(places.places.getSnapshot().favorites).toHaveLength(MAX_FAVORITES - 1)
  })

  it('records recent visits newest first without duplicates and clears them', () => {
    const places = createPlaces(memory())
    places.record(panel('a'))
    places.record(panel('b'))
    places.record(panel('a'))
    places.record(panel('a'))
    expect(places.places.getSnapshot().recent.map(item => item.panel)).toEqual(['a', 'b'])
    for (let index = 0; index < MAX_RECENT + 3; index += 1) places.record(panel(`r${index}`))
    expect(places.places.getSnapshot().recent).toHaveLength(MAX_RECENT)
    places.clearRecent()
    places.clearRecent()
    expect(places.places.getSnapshot().recent).toEqual([])
  })

  it('works in memory without storage', () => {
    const places = createPlaces()
    places.record(panel('a'))
    expect(places.places.getSnapshot().recent).toHaveLength(1)
  })

  it('loads valid stored lists and ignores malformed ones', () => {
    const stored = JSON.stringify({ favorites: [panel('a'), { panel: 1 }, null], recent: [panel('b')] })
    expect(createPlaces(memory(stored)).places.getSnapshot()).toEqual({ favorites: [panel('a')], recent: [panel('b')] })
    for (const raw of ['{broken', '"text"', 'null', '{"favorites":"x"}']) {
      expect(createPlaces(memory(raw)).places.getSnapshot()).toEqual({ favorites: [], recent: [] })
    }
  })

  it('survives storage that refuses reads and writes', () => {
    const blocked = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
    }
    const places = createPlaces(blocked)
    places.togglePin(panel('a'))
    expect(places.places.getSnapshot().favorites).toHaveLength(1)
  })
})
