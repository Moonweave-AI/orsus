import { describe, expect, it, vi } from 'vitest'
import { NavigationTrail } from '../src/client/navigation-trail.ts'

describe('NavigationTrail', () => {
  it('withdraws only the closed foreground destination', async () => {
    const trail = new NavigationTrail()
    const restore = vi.fn()
    trail.visit({ id: 'session:one', label: 'Conversation', restore })
    trail.visit({ id: 'file:previous', label: 'Previous file', restore })
    trail.visit({ id: 'turn:review', label: 'Turn changes', restore })

    trail.closeCurrent('file:previous')
    expect(trail.getSnapshot().at(-1)?.id).toBe('turn:review')
    trail.closeCurrent('turn:review')

    expect(trail.getSnapshot().map(entry => entry.id)).toEqual(['session:one', 'file:previous'])
    expect(restore).not.toHaveBeenCalled()
  })

  it('returns to the current page without restoring it and removes renamed dialog entries', async () => {
    const trail = new NavigationTrail()
    const restore = vi.fn()
    trail.visit({ id: 'session:one', label: 'Conversation', restore })
    const dismiss = vi.fn(() => true)
    const unregister = trail.registerDialog('sheet', 'Edit', dismiss)
    trail.renameDialog('sheet', 'Edit document')
    expect(trail.dialogTrail.getSnapshot().entries).toEqual([{ id: 'sheet', label: 'Edit document' }])
    await trail.returnFromDialog({ kind: 'page', id: 'session:one' })
    expect(dismiss).toHaveBeenCalledOnce()
    expect(restore).not.toHaveBeenCalled()
    expect(trail.dialogTrail.getSnapshot().entries).toEqual([])
    unregister()
  })

  it('keeps child commits pending until an ancestor exists and hides them when it is removed', () => {
    const trail = new NavigationTrail()
    const forgetChild = trail.registerDialog('child', 'Child', () => true, 'parent')
    expect(trail.dialogTrail.getSnapshot().entries).toEqual([])
    const forgetParent = trail.registerDialog('parent', 'Parent', () => true)
    expect(trail.dialogTrail.getSnapshot().entries.map(entry => entry.id)).toEqual(['parent', 'child'])
    forgetParent()
    expect(trail.dialogTrail.getSnapshot().entries).toEqual([])
    forgetChild()
  })

  it('restores the exact ancestor and collapses its descendants', async () => {
    const trail = new NavigationTrail()
    const restore = vi.fn<() => void>()
    restore.mockImplementation(() => { trail.visit({ id: 'panel:work', label: 'Work', restore }) })
    trail.visit({ id: 'panel:work', label: 'Work', restore })
    trail.visit({ id: 'project:one', label: 'Same title', restore })
    trail.visit({ id: 'project:two', label: 'Same title', restore })
    await trail.returnTo('panel:work')
    expect(restore).toHaveBeenCalledOnce()
    expect(trail.getSnapshot().map(entry => entry.id)).toEqual(['panel:work'])
  })

  it('preserves the current route when an ancestor can no longer be restored', async () => {
    const trail = new NavigationTrail()
    const failure = new Error('unmounted')
    trail.visit({ id: 'panel:work', label: 'Work', restore: () => { throw failure } })
    trail.visit({ id: 'session:one', label: 'Conversation', restore: vi.fn() })
    const previous = trail.getSnapshot()
    await expect(trail.returnTo('panel:work')).rejects.toBe(failure)
    expect(trail.getSnapshot()).toBe(previous)
  })

  it('discards old history when authority changes during a return', async () => {
    const trail = new NavigationTrail()
    const previous = Promise.withResolvers<undefined>()
    trail.visit({ id: 'panel:work', label: 'Work', restore: () => previous.promise })
    trail.visit({ id: 'session:one', label: 'Conversation', restore: vi.fn() })
    const returning = trail.returnTo('panel:work')
    trail.clear()
    trail.visit({ id: 'panel:inbox', label: 'Inbox', restore: vi.fn() })
    previous.resolve(undefined)
    await returning
    expect(trail.getSnapshot().map(entry => entry.id)).toEqual(['panel:inbox'])
  })

  it('keeps a new destination selected during an asynchronous return', async () => {
    const trail = new NavigationTrail()
    const previous = Promise.withResolvers<undefined>()
    trail.visit({ id: 'panel:work', label: 'Work', restore: () => previous.promise })
    trail.visit({ id: 'session:one', label: 'Conversation', restore: vi.fn() })
    const returning = trail.returnTo('panel:work')
    trail.visit({ id: 'panel:inbox', label: 'Inbox', restore: vi.fn() })
    previous.resolve(undefined)
    await returning
    expect(trail.getSnapshot().at(-1)?.id).toBe('panel:inbox')
  })
})
