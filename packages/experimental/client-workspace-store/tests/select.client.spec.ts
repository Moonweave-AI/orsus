/** Derived sources keep their reference until the selection changes. */
import { describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/cantilune-client-store'
import { deriveSource, sameElements } from '../src/client/select.ts'

describe('deriveSource', () => {
  it('recomputes only when the input changed and keeps the reference while the selection is equal', () => {
    const input = createSnapshotStore({ items: [1, 2], noise: 0 })
    const select = vi.fn((state: { items: number[] }) => state.items.filter(item => item > 1))
    const derived = deriveSource(input, select, sameElements)
    const first = derived.getSnapshot()
    expect(derived.getSnapshot()).toBe(first)
    expect(select).toHaveBeenCalledTimes(1)
    const seen = vi.fn()
    const stop = derived.subscribe(seen)
    input.set({ items: [1, 2], noise: 1 })
    expect(seen).not.toHaveBeenCalled()
    expect(derived.getSnapshot()).toBe(first)
    input.set({ items: [1, 2, 3], noise: 1 })
    expect(seen).toHaveBeenCalledTimes(1)
    expect(derived.getSnapshot()).toEqual([2, 3])
    stop()
    input.set({ items: [9], noise: 2 })
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('compares by identity unless told otherwise', () => {
    const input = createSnapshotStore({ n: 1 })
    const derived = deriveSource(input, state => ({ n: state.n }))
    const seen = vi.fn()
    derived.subscribe(seen)
    input.set({ n: 1 })
    expect(seen).toHaveBeenCalledTimes(1)
  })
})
