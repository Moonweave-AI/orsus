/** Latest transient save outcome of the app center, held outside the card so it outlives the Plugins page. */

import type { AppCenterKey } from './locales.ts'

/** One outcome to announce. `seq` distinguishes two showings of the same copy. */
export interface AppCenterNotice {
  /** Dictionary key of the sentence. */
  readonly key: AppCenterKey
  /** `success` for a stored save, `failure` for any refusal. */
  readonly tone: 'success' | 'failure'
  /** Increases with every published notice. */
  readonly seq: number
}

/** Publisher and external-store face of the latest notice. */
export interface AppCenterNotices {
  /**
   * Replace the current notice.
   * @param key - dictionary key of the sentence.
   * @param tone - `success` or `failure`.
   */
  publish(key: AppCenterKey, tone: AppCenterNotice['tone']): void
  /** Clear the current notice. */
  readonly dismiss: () => void
  /**
   * Subscribe to changes.
   * @param listener - called after every publish or dismiss.
   * @returns the unsubscribe function.
   */
  readonly subscribe: (listener: () => void) => () => void
  /**
   * Read the current notice.
   * @returns the notice, or null when none is showing.
   */
  readonly get: () => AppCenterNotice | null
}

/**
 * Create the notice holder shared by the card and the overlay toast.
 * @returns an empty holder.
 */
export function createAppCenterNotices(): AppCenterNotices {
  let current: AppCenterNotice | null = null
  let seq = 0
  const listeners = new Set<() => void>()
  const emit = (): void => { for (const listener of [...listeners]) listener() }
  return {
    publish(key, tone) {
      seq += 1
      current = { key, tone, seq }
      emit()
    },
    dismiss() {
      if (current === null) return
      current = null
      emit()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    get: () => current,
  }
}
