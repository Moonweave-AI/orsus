/** The right column's share of the frame's single right-side panel. */
import type { IRightPanel } from '@moonweaveai/cantilune-client-ui-layout/client'
import type { SessionId } from '@moonweaveai/cantilune-session/types'

/** Follows the drawn column and holds the frame's right side as a dock while it is shown. */
export interface DockClaim {
  /**
   * Record what the column now draws. The claim follows in a microtask, because
   * claiming may close a sheet by flushing React synchronously and this report
   * arrives from a render effect.
   * @param sessionId - the Session whose panel is drawn, or undefined while none is.
   */
  report(sessionId: SessionId | undefined): void
  /** Release the right side and ignore pending reports. */
  dispose(): void
}

/**
 * Bind the column to the right-side coordinator.
 * @param rightPanel - the frame's coordinator.
 * @param collapse - collapses a Session's column and records it as the user's state.
 * @returns the claim follower.
 */
export function createDockClaim(rightPanel: IRightPanel, collapse: (sessionId: SessionId) => void): DockClaim {
  let drawn: SessionId | undefined
  let release: (() => void) | undefined
  let scheduled = false
  let disposed = false
  const requestClose = (): boolean => {
    // Another panel takes the right side, so the column collapses.
    release = undefined
    const sessionId = drawn
    drawn = undefined
    if (sessionId !== undefined) collapse(sessionId)
    return true
  }
  const reconcile = (): void => {
    scheduled = false
    if (disposed) return
    if (drawn === undefined) {
      release?.()
      release = undefined
      return
    }
    if (release !== undefined) return
    release = rightPanel.claim('dock', requestClose)
    // The holder refused, for example with unsaved work, so the column must not stay open.
    if (release === undefined) {
      const sessionId = drawn
      drawn = undefined
      collapse(sessionId)
    }
  }
  return {
    report: (sessionId) => {
      drawn = sessionId
      if (scheduled || disposed) return
      scheduled = true
      queueMicrotask(reconcile)
    },
    dispose: () => {
      disposed = true
      release?.()
      release = undefined
    },
  }
}
