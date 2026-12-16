/** Canonical Computer Dock and Desktop Strip shortcut IDs and per-profile defaults. */
import type { ShortcutBinding, ShortcutCommandId, ShortcutProfile } from './binding.ts'

/** Stable command identifiers for the Computer Dock toggle and Desktop Strip desk switching. */
export const COMPUTER_DOCK_SHORTCUT_IDS = {
  toggle: 'computer.dock.toggle' as ShortcutCommandId,
  previousDesk: 'computer.desk.previous' as ShortcutCommandId,
  nextDesk: 'computer.desk.next' as ShortcutCommandId,
} as const

type ProfileDefaults = Readonly<Partial<Record<ShortcutProfile, ShortcutBinding>>>

const DOCK_TOGGLE_BINDING: ShortcutBinding = { code: 'Backslash', modifiers: ['primary', 'shift'] }
const DESK_PREV_ARROW: ShortcutBinding = { code: 'ArrowLeft', modifiers: ['control', 'alt'] }
const DESK_NEXT_ARROW: ShortcutBinding = { code: 'ArrowRight', modifiers: ['control', 'alt'] }
const DESK_PREV_LINUX: ShortcutBinding = { code: 'PageUp', modifiers: ['control', 'alt'] }
const DESK_NEXT_LINUX: ShortcutBinding = { code: 'PageDown', modifiers: ['control', 'alt'] }

/**
 * Per-profile default bindings for the Computer Dock (`Mod+Shift+\`) and desk switching
 * (`Control+Alt+ArrowLeft/ArrowRight` on macOS/Windows; `Control+Alt+PageUp/PageDown` on Linux
 * to avoid X11/GNOME workspace-switching chords).
 */
export const COMPUTER_DOCK_SHORTCUT_DEFAULTS: Readonly<{
  toggle: ProfileDefaults
  previousDesk: ProfileDefaults
  nextDesk: ProfileDefaults
}> = {
  toggle: {
    'desktop:macos': DOCK_TOGGLE_BINDING,
    'desktop:windows': DOCK_TOGGLE_BINDING,
    'desktop:linux': DOCK_TOGGLE_BINDING,
    'web:macos': DOCK_TOGGLE_BINDING,
    'web:windows': DOCK_TOGGLE_BINDING,
    'web:linux': DOCK_TOGGLE_BINDING,
  },
  previousDesk: {
    'desktop:macos': DESK_PREV_ARROW,
    'desktop:windows': DESK_PREV_ARROW,
    'desktop:linux': DESK_PREV_LINUX,
    'web:macos': DESK_PREV_ARROW,
    'web:windows': DESK_PREV_ARROW,
    'web:linux': DESK_PREV_LINUX,
  },
  nextDesk: {
    'desktop:macos': DESK_NEXT_ARROW,
    'desktop:windows': DESK_NEXT_ARROW,
    'desktop:linux': DESK_NEXT_LINUX,
    'web:macos': DESK_NEXT_ARROW,
    'web:windows': DESK_NEXT_ARROW,
    'web:linux': DESK_NEXT_LINUX,
  },
}
