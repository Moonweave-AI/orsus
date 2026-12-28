/** Bring a product window onto a connected display, visible even when the launcher asked for a hidden start. */

import { screen, type BrowserWindow, type Rectangle } from 'electron'

/** Smallest part of a window, in pixels, that a person can still see and drag. */
const REACHABLE = { width: 120, height: 40 }

function reachable(window: Rectangle, area: Rectangle): boolean {
  const width = Math.min(window.x + window.width, area.x + area.width) - Math.max(window.x, area.x)
  const height = Math.min(window.y + window.height, area.y + area.height) - Math.max(window.y, area.y)
  return width >= REACHABLE.width && height >= REACHABLE.height
}

/** A window that was hidden while its display was disconnected keeps coordinates that no display covers. */
function returnToDisplay(window: BrowserWindow): void {
  const bounds = window.getBounds()
  const { workArea } = screen.getDisplayMatching(bounds)
  if (reachable(bounds, workArea)) return
  const maximized = window.isMaximized()
  if (maximized) window.unmaximize()
  const width = Math.min(bounds.width, workArea.width)
  const height = Math.min(bounds.height, workArea.height)
  window.setBounds({
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width,
    height,
  })
  if (maximized) window.maximize()
}

/**
 * Show a window where the person can reach it.
 * @param window - Live product window.
 * @param options - `activate: false` shows it without taking the keyboard focus or restoring a minimized window.
 */
export function revealWindow(window: BrowserWindow, { activate = true }: { readonly activate?: boolean } = {}): void {
  if (activate && window.isMinimized()) window.restore()
  if (!window.isMinimized()) returnToDisplay(window)
  const show = (): void => { if (activate) window.show(); else window.showInactive() }
  show()
  // Windows replaces the first show command of a process with its launcher's, which a script can set to hidden.
  if (process.platform === 'win32' && !window.isVisible()) show()
}
