/**
 * Always-on-top level policy for the screen bar and the full-display overlays.
 *
 * macOS window levels in Electron rise in this order: `floating`, `torn-off-menu`, `modal-panel`, `main-menu`,
 * `status`, `pop-up-menu`, `screen-saver`. Menus, input method (IME) candidate lists, permission dialogs, and
 * System Settings use levels at or above `pop-up-menu`, so a surface at `screen-saver` hides them. Orsus windows
 * therefore stay at `floating` while they wait for the person, and rise to `status` only while the agent is
 * driving input. They never use `pop-up-menu` or `screen-saver`.
 */

import type { ScreenState } from './host-protocol.ts'

/** Levels Orsus screen windows may use while visible. */
export type ScreenWindowLevel = 'floating' | 'status'

/** Level for each session state, kept as a table so the policy is reviewable in one place. */
export const SCREEN_WINDOW_LEVEL_BY_STATE: Readonly<Record<ScreenState['kind'], ScreenWindowLevel>> = {
  idle: 'floating',
  ready: 'floating',
  teaching: 'floating',
  working: 'status',
  paused: 'floating',
  review: 'floating',
  finished: 'floating',
}

/**
 * Select the always-on-top level for a session state.
 * @param state - Latest mirrored session state.
 * @returns `status` while the agent drives input, otherwise `floating`.
 */
export function screenWindowLevelForState(state: ScreenState): ScreenWindowLevel {
  return SCREEN_WINDOW_LEVEL_BY_STATE[state.kind]
}

/** Window methods used to apply a level. */
export interface ScreenWindowLevelTarget {
  setAlwaysOnTop(flag: boolean, level?: ScreenWindowLevel): void
}

/** Tracks the level last applied to one window so repeated state updates do not call into the window server. */
export class ScreenWindowLevelController {
  private applied: ScreenWindowLevel | 'normal' | undefined

  /** @returns The level last applied, or `undefined` before the first call. */
  get level(): ScreenWindowLevel | 'normal' | undefined { return this.applied }

  /**
   * Raise or lower `window` to the level for `state`.
   * @param window - Window to adjust.
   * @param state - Latest session state.
   * @param force - When `true`, re-asserts topmost ordering even if `level` is unchanged.
   * @returns `true` when the window was changed.
   */
  apply(window: ScreenWindowLevelTarget, state: ScreenState, force = false): boolean {
    const next = screenWindowLevelForState(state)
    if (!force && this.applied === next) return false
    window.setAlwaysOnTop(true, next)
    this.applied = next
    return true
  }

  /**
   * Return `window` to ordinary stacking; called on hide, stop, failure, permission dead ends, and quit.
   * @param window - Window to restore.
   * @returns `true` when the window was changed.
   */
  restore(window: ScreenWindowLevelTarget): boolean {
    if (this.applied === 'normal') return false
    window.setAlwaysOnTop(false)
    this.applied = 'normal'
    return true
  }

  /** Clear cached stacking state when replacing a destroyed or crashed window instance. */
  reset(): void {
    this.applied = undefined
  }
}
