import { describe, expect, it, vi } from 'vitest'
import type { MainPanelId } from '@moonweaveai/cantilune-client-ui-layout/client'
import { createPlaces, placesFromHost, MAX_FAVORITES, MAX_RECENT, PLACES_STORAGE_KEY } from '../src/client/places.ts'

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
    expect((JSON.parse(storage.values.get(PLACES_STORAGE_KEY) ?? '{}') as { favorites: unknown }).favorites).toHaveLength(1)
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

  describe('with member preferences', () => {
    const port = (stored: { favorites: ReturnType<typeof panel>[]; recent: ReturnType<typeof panel>[] } | undefined) => ({
      load: vi.fn(async () => stored),
      save: vi.fn(async () => {}),
    })

    it('adopts the Host lists and mirrors them into the browser copy', async () => {
      const storage = memory()
      const host = port({ favorites: [panel('a')], recent: [panel('b')] })
      const places = createPlaces(storage, host)
      await places.refresh()
      expect(places.places.getSnapshot()).toEqual({ favorites: [panel('a')], recent: [panel('b')] })
      expect((JSON.parse(storage.values.get(PLACES_STORAGE_KEY) ?? '{}') as { favorites: unknown }).favorites).toEqual([panel('a')])
      expect(host.save).not.toHaveBeenCalled()
    })

    it('sends the browser lists to a Host that holds none, once', async () => {
      const host = port({ favorites: [], recent: [] })
      const places = createPlaces(memory(JSON.stringify({ favorites: [panel('a')], recent: [] })), host)
      await places.refresh()
      await places.refresh()
      expect(host.save).toHaveBeenCalledWith({ favorites: [panel('a')], recent: [] })
    })

    it('saves each change in order and survives a refused save', async () => {
      const host = port({ favorites: [], recent: [] })
      host.save.mockRejectedValueOnce(new Error('offline'))
      const places = createPlaces(memory(), host)
      places.togglePin(panel('a'))
      places.record(panel('b'))
      await places.refresh()
      expect(host.save).toHaveBeenCalledTimes(3)
      expect(places.places.getSnapshot().favorites).toEqual([panel('a')])
    })

    it('keeps the browser lists when the Host has none to offer or cannot be read', async () => {
      const unavailable = createPlaces(memory(), port(undefined))
      unavailable.togglePin(panel('a'))
      await unavailable.refresh()
      expect(unavailable.places.getSnapshot().favorites).toHaveLength(1)
      const failing = { load: vi.fn(async () => { throw new Error('offline') }), save: vi.fn(async () => {}) }
      const places = createPlaces(memory(), failing)
      places.togglePin(panel('a'))
      await places.refresh()
      expect(places.places.getSnapshot().favorites).toHaveLength(1)
      await createPlaces(memory()).refresh()
    })

    it('ignores a Host read that a local change overtook', async () => {
      type Lists = { favorites: never[]; recent: never[] }
      let release: (value: Lists) => void = () => {}
      const load = vi.fn(() => new Promise<Lists>((resolve) => { release = resolve }))
      const host = { load, save: vi.fn(async () => {}) }
      const places = createPlaces(memory(), host)
      const pending = places.refresh()
      await Promise.resolve()
      await Promise.resolve()
      places.togglePin(panel('a'))
      release({ favorites: [], recent: [] })
      await pending
      expect(places.places.getSnapshot().favorites).toEqual([panel('a')])
    })
  })
})

describe('placesFromHost', () => {
  it('drops malformed entries and applies the limits', () => {
    const entry = { panel: 'files', label: 'Files' }
    const stored = placesFromHost({ favorites: [entry, { panel: 1 }, 'x'], recent: Array.from({ length: MAX_RECENT + 3 }, () => entry) })
    expect(stored.favorites).toEqual([entry])
    expect(stored.recent).toHaveLength(MAX_RECENT)
  })
})
