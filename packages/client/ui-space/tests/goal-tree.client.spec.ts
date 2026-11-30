/** Unit tests for `goalTreeOf` workspace-store adapter in `project-links.ts`. */
import { describe, expect, it, vi } from 'vitest'
import { goalTreeOf } from '../src/client/project-links.ts'

describe('goalTreeOf', () => {
  it('returns undefined when no workspace store is provided', () => {
    expect(goalTreeOf(undefined)).toBeUndefined()
  })

  it('filters archived and trashed goals and maps active goals into tree roots', async () => {
    const load = vi.fn(async () => {})
    const view = vi.fn(() => ({
      status: 'ready',
      items: [
        { id: 'g-1', title: 'Active goal' },
        { id: 'g-2', title: 'Archived goal', archived: true },
        { id: 'g-3', title: 'Trashed goal', trashedAt: 1234 },
      ],
    }))
    const signal = new AbortController().signal
    const tree = await goalTreeOf({ load, view })!.getTree(signal)
    expect(load).toHaveBeenCalledWith('goal')
    expect(tree).toEqual({ ok: true, value: { roots: [{ id: 'g-1', title: 'Active goal', children: [] }] } })
  })

  it('rejects with the store error message or status when loading goals fails', async () => {
    const signal = new AbortController().signal
    const withMsg = goalTreeOf({ load: async () => {}, view: () => ({ status: 'error', items: [], error: { message: 'offline' } }) })!
    await expect(withMsg.getTree(signal)).rejects.toThrow('offline')
    const bare = goalTreeOf({ load: async () => {}, view: () => ({ status: 'error', items: [] }) })!
    await expect(bare.getTree(signal)).rejects.toThrow('error')
  })
})
