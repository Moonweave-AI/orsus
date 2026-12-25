/** The changes-view registry: the latest view wins and a disposer withdraws only its own. */
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { SessionChangesRegistry } from '../src/client/session-changes.ts'

describe('SessionChangesRegistry', () => {
  it('reports no view, uses the latest one, and restores the previous on disposal', () => {
    const views = new SessionChangesRegistry()
    const id = 'session-1' as SessionId
    expect(views.show(id)).toBe(false)
    const first = vi.fn()
    const second = vi.fn()
    const dropFirst = views.provide(first)
    const dropSecond = views.provide(second)
    expect(views.show(id)).toBe(true)
    expect(second).toHaveBeenCalledExactlyOnceWith(id)
    const turn = { seq: 5, turn: 2, files: async () => null, difference: async () => null }
    views.show(id, turn)
    expect(second).toHaveBeenLastCalledWith(id, turn)
    dropSecond()
    dropSecond()
    views.show(id)
    expect(first).toHaveBeenCalledExactlyOnceWith(id)
    dropFirst()
    expect(views.show(id)).toBe(false)
  })
})
