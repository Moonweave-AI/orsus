/**
 * Pure Computer Dock sizing invariant (`DK-1`): three postures (`chip`, `docked`, `expanded`)
 * that ALWAYS keep at least a `400 px` conversation column visible beside the dock.
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/dock-layout
 */

import { assertNever } from '@moonweaveai/orsus-util-values'
import type { ComputerDockSize } from '../types.ts'

/** Minimum conversation column width in CSS pixels that must always remain visible beside the dock. */
export const MIN_CONVERSATION_COLUMN_PX = 400

/** Default docked Computer Dock panel width in CSS pixels. */
export const DOCKED_PANEL_WIDTH_PX = 440

/** Minimum usable Computer Dock width when open. */
export const MIN_DOCK_WIDTH_PX = 300

/** Target ratio of viewport width used when the dock is in `'expanded'` posture. */
export const EXPANDED_DOCK_RATIO = 0.65

/** Computed pixel layout for the Computer Dock and adjacent conversation column. */
export interface ComputerDockLayout {
  /** Active dock posture (`'chip'`, `'docked'`, or `'expanded'`). */
  readonly size: ComputerDockSize
  /** Computed dock panel width in pixels (`0` when collapsed to `'chip'`). */
  readonly dockWidthPx: number
  /** Remaining conversation column width in pixels (always `>= MIN_CONVERSATION_COLUMN_PX` when viewport permits). */
  readonly conversationWidthPx: number
}

/**
 * Compute dock and conversation widths for a given viewport width while guaranteeing
 * that `expanded` mode never squeezes the conversation column below {@link MIN_CONVERSATION_COLUMN_PX}.
 * @param viewportWidthPx - Available container/window width in CSS pixels.
 * @param size - Requested dock posture (`'chip'`, `'docked'`, or `'expanded'`).
 * @returns Clamped dock and conversation widths.
 */
export function computeComputerDockLayout(
  viewportWidthPx: number,
  size: ComputerDockSize,
): ComputerDockLayout {
  const safeViewport = Math.max(0, Math.round(viewportWidthPx))
  switch (size) {
    case 'chip':
      return { size, dockWidthPx: 0, conversationWidthPx: safeViewport }
    case 'docked': {
      const maxAllowed = Math.max(0, safeViewport - MIN_CONVERSATION_COLUMN_PX)
      const dockWidthPx = maxAllowed === 0
        ? 0
        : Math.min(DOCKED_PANEL_WIDTH_PX, maxAllowed)
      return {
        size,
        dockWidthPx,
        conversationWidthPx: Math.max(0, safeViewport - dockWidthPx),
      }
    }
    case 'expanded': {
      const maxAllowed = Math.max(0, safeViewport - MIN_CONVERSATION_COLUMN_PX)
      const desired = Math.round(safeViewport * EXPANDED_DOCK_RATIO)
      const dockWidthPx = maxAllowed === 0
        ? 0
        : Math.min(Math.max(desired, Math.min(MIN_DOCK_WIDTH_PX, maxAllowed)), maxAllowed)
      return {
        size,
        dockWidthPx,
        conversationWidthPx: Math.max(0, safeViewport - dockWidthPx),
      }
    }
    /* v8 ignore next 2 -- closed union exhaustiveness guard */
    default:
      return assertNever(size, 'ComputerDockSize')
  }
}

/**
 * Advance dock posture on keyboard toggle (`⇧⌘\`): `'chip' -> 'docked'`, `'docked' -> 'expanded'`, `'expanded' -> 'chip'`.
 * @param current - Active dock posture.
 * @returns Next dock posture.
 */
export function nextComputerDockSize(current: ComputerDockSize): ComputerDockSize {
  switch (current) {
    case 'chip': return 'docked'
    case 'docked': return 'expanded'
    case 'expanded': return 'chip'
    /* v8 ignore next 2 -- closed union exhaustiveness guard */
    default: return assertNever(current, 'ComputerDockSize')
  }
}
