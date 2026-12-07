/**
 * Unit tests for @moonweaveai/cantilune-client-ui-entity-surface: microtask batch hydration,
 * Tier 1/2/3 slot rendering, peek vs main routing, and MarkdownText EntitySurface integration.
 */

import { describe, expect, it, vi } from 'vitest'
import { EntityRegistryService, EntityRouterService } from '../src/client/registry.ts'

describe('EntityRegistryService & EntityRouterService', () => {
  it('coalesces simultaneous misses in the same tick into one fetchBatch call and notifies subscribers', async () => {
    const registry = new EntityRegistryService()
    const fetchBatch = vi.fn(async (ids: readonly string[]) => {
      const map = new Map()
      for (const id of ids) {
        map.set(id, { status: 'ready' as const, kind: 'task', id, title: `Task ${id}`, badge: id })
      }
      return map
    })

    const dispose = registry.register({ kind: 'task', fetchBatch })
    const notified = vi.fn()
    registry.subscribe(notified)

    const a = registry.readSnapshot({ kind: 'task', id: 'CAN-1' })
    const b = registry.readSnapshot({ kind: 'task', id: 'CAN-2' })
    expect(a.status).toBe('loading')
    expect(b.status).toBe('loading')

    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fetchBatch).toHaveBeenCalledTimes(1)
    expect(fetchBatch.mock.calls[0]?.[0]).toEqual(['CAN-1', 'CAN-2'])
    expect(notified).toHaveBeenCalled()
    expect(registry.readSnapshot({ kind: 'task', id: 'CAN-1' })).toMatchObject({
      status: 'ready',
      title: 'Task CAN-1',
      badge: 'CAN-1',
    })
    dispose()
  })

  it('prefers synchronous peek() over cache and routes open() to registered openers', () => {
    const registry = new EntityRegistryService()
    const router = new EntityRouterService(registry)
    const opened: { id: string; mode: string }[] = []

    registry.register({
      kind: 'doc',
      peek: id => ({ status: 'ready', kind: 'doc', id, title: `Doc ${id}` }),
      open: (ref, mode) => { opened.push({ id: ref.id, mode }) },
    })

    expect(registry.readSnapshot({ kind: 'doc', id: 'd-1' })).toMatchObject({
      status: 'ready',
      title: 'Doc d-1',
    })
    router.open({ kind: 'doc', id: 'd-1' }, 'peek')
    router.open({ kind: 'doc', id: 'd-1' }, 'main')
    expect(opened).toEqual([
      { id: 'd-1', mode: 'peek' },
      { id: 'd-1', mode: 'main' },
    ])
  })

  it('merges search() candidates across adapters and isolates throwing adapters', async () => {
    const registry = new EntityRegistryService()
    registry.register({
      kind: 'task',
      search: () => [{ kind: 'task', id: 'CAN-9', title: 'Build surface' }],
    })
    registry.register({
      kind: 'broken',
      search: () => { throw new Error('boom') },
    })
    const results = await registry.search('build')
    expect(results).toEqual([{ kind: 'task', id: 'CAN-9', title: 'Build surface' }])
  })
})
