/** Whether an agent of one Session can drive the person's tab, asked of the Host while a browser body shows it. */
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { SHARE_CHECK_PATH } from '../../types.ts'

/** Observable answer for one Session. */
export interface ShareAccess {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => boolean
  /** Ask again; the answer changes with the Agent's placement and the browser setting. */
  readonly refresh: () => void
}

/**
 * Ask the Host.
 * @param sessionId - Session that shows the tab.
 * @returns false also when the Host cannot say.
 */
export async function checkShareAccess(sessionId: string): Promise<boolean> {
  try {
    const response = await fetch(`${SHARE_CHECK_PATH.slice(1)}?session=${encodeURIComponent(sessionId)}`)
    const answer: unknown = response.ok ? await response.json() : undefined
    return typeof answer === 'object' && answer !== null && 'usable' in answer && answer.usable === true
  } catch (_hostUnavailable) {
    return false
  }
}

/**
 * Keep one Session's answer current while something shows it.
 * @param check - asks the Host.
 * @param changes - reports Session changes, such as an Agent starting; returns its disposer.
 * @returns the observable answer.
 */
export function createShareAccess(check: () => Promise<boolean>,
  changes: (listener: () => void) => () => void = () => () => {}): ShareAccess {
  const store = createSnapshotStore(false)
  let listeners = 0
  let asked = 0
  let stop: (() => void) | undefined
  const refresh = (): void => {
    const turn = ++asked
    // `check` answers false instead of rejecting.
    void check().then((usable) => { if (turn === asked) store.set(usable) })
  }
  return {
    getSnapshot: () => store.getSnapshot(),
    refresh,
    subscribe(listener) {
      const unsubscribe = store.subscribe(listener)
      if (listeners++ === 0) {
        const stopChanges = changes(refresh)
        window.addEventListener('focus', refresh)
        stop = () => { stopChanges(); window.removeEventListener('focus', refresh) }
        refresh()
      }
      return () => {
        unsubscribe()
        if (--listeners === 0) stop?.()
      }
    },
  }
}
