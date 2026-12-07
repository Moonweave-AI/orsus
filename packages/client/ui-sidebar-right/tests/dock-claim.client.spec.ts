/** The right column's claim on the frame's single right-side panel. */
import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/cantilune-session/types'
import { RightPanelCoordinator } from '@moonweaveai/cantilune-client-ui-layout/src/client/right-panel.ts'
import { createDockClaim } from '../src/client/dock-claim.ts'

const FIRST = 'first' as SessionId
const SECOND = 'second' as SessionId
const microtask = (): Promise<void> => Promise.resolve()

function setup() {
  const panel = new RightPanelCoordinator()
  const claim = vi.spyOn(panel, 'claim')
  const collapse = vi.fn<(sessionId: SessionId) => void>()
  return { panel, claim, collapse, dock: createDockClaim(panel, collapse) }
}

describe('right column dock claim', () => {
  it('claims after the report returns, keeps one claim across Sessions, and frees the side when hidden', async () => {
    const h = setup()
    h.dock.report(FIRST)
    h.dock.report(FIRST)
    expect(h.claim).not.toHaveBeenCalled()
    await microtask()
    expect(h.panel.holder()).toBe('dock')
    h.dock.report(SECOND)
    await microtask()
    expect(h.claim).toHaveBeenCalledOnce()
    h.dock.report(undefined)
    await microtask()
    expect(h.panel.holder()).toBeUndefined()
    h.dock.report(undefined)
    await microtask()
    expect(h.panel.holder()).toBeUndefined()
    expect(h.collapse).not.toHaveBeenCalled()
  })

  it('collapses the drawn Session when another panel takes the right side, and claims again on reopening', async () => {
    const h = setup()
    h.dock.report(FIRST)
    await microtask()
    expect(h.panel.claim('peek', () => true)).toBeDefined()
    expect(h.collapse).toHaveBeenCalledExactlyOnceWith(FIRST)
    expect(h.panel.holder()).toBe('peek')
    h.dock.report(FIRST)
    await microtask()
    expect(h.panel.holder()).toBe('dock')
  })

  it('stays hidden when the holder refuses to leave', async () => {
    const h = setup()
    h.panel.claim('sheet', () => false)
    h.dock.report(FIRST)
    await microtask()
    expect(h.panel.holder()).toBe('sheet')
    expect(h.collapse).toHaveBeenCalledExactlyOnceWith(FIRST)
  })

  it('answers a close request with nothing left to collapse', async () => {
    const h = setup()
    h.dock.report(FIRST)
    await microtask()
    h.dock.report(undefined)
    expect(h.panel.claim('peek', () => true)).toBeDefined()
    expect(h.collapse).not.toHaveBeenCalled()
  })

  it('releases on disposal and ignores pending and later reports', async () => {
    const held = setup()
    held.dock.report(FIRST)
    await microtask()
    held.dock.dispose()
    expect(held.panel.holder()).toBeUndefined()
    held.dock.report(FIRST)
    await microtask()
    expect(held.panel.holder()).toBeUndefined()

    const pending = setup()
    pending.dock.report(FIRST)
    pending.dock.dispose()
    await microtask()
    expect(pending.claim).not.toHaveBeenCalled()
  })
})
