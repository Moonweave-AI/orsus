/**
 * Deterministic Linux display session classification (`x11`, `wayland`, `unknown`)
 * and structured operational notices documenting Wayland degraded-mode limitations.
 * @module @moonweaveai/orsus-experimental-computer-use-host-screen/drivers/linux/session-type
 */

import { assertNever } from '@moonweaveai/orsus-util-values'

/** Detected Linux desktop display protocol classification. */
export type LinuxSessionType = 'x11' | 'wayland' | 'unknown'

/** Operational capability level advertised by the Linux host-screen driver. */
export type LinuxDriverMode = 'full' | 'degraded' | 'unavailable'

/** Structured status and limitation notice surfaced by Linux host-screen drivers. */
export interface LinuxDegradedNotice {
  /** Detected Linux display session type (`'x11' | 'wayland' | 'unknown'`). */
  readonly sessionType: LinuxSessionType
  /** Operational mode (`'full'` on X11, `'degraded'` on Wayland, `'unavailable'` when no display is present). */
  readonly mode: LinuxDriverMode
  /** Actionable limitation statements active in this session (empty when `mode === 'full'`). */
  readonly limitations: readonly string[]
}

const WAYLAND_LIMITATIONS: readonly string[] = Object.freeze([
  'Person-input pointer monitor is unavailable to Wayland clients; pause comes from the bar, Esc, and keys only.',
  'Tier-2 per-process XSendEvent input is unavailable on Wayland; input routes through Tier-1 AT-SPI2 or Tier-3 RemoteDesktop portal.',
  'Display capture and pointer/keyboard injection rely on XDG Desktop Portals (ScreenCast + PipeWire and RemoteDesktop); portal consent is persisted via restore token.',
])

const UNAVAILABLE_LIMITATIONS: readonly string[] = Object.freeze([
  'No active Linux X11 or Wayland display session was detected (XDG_SESSION_TYPE, WAYLAND_DISPLAY, and DISPLAY are unset).',
])

const EMPTY_LIMITATIONS: readonly string[] = Object.freeze([])

/**
 * Inspect Linux session environment variables (`XDG_SESSION_TYPE`, `WAYLAND_DISPLAY`, `DISPLAY`)
 * deterministically to classify the display server as `'x11'`, `'wayland'`, or `'unknown'`.
 * Explicit `XDG_SESSION_TYPE` values (`'wayland'` or `'x11'`) take precedence; otherwise
 * `WAYLAND_DISPLAY` takes precedence over `DISPLAY` so XWayland sessions classify as `'wayland'`.
 * @param env - environment mapping to inspect; defaults to `process.env`.
 * @returns classified {@link LinuxSessionType}.
 */
export function detectLinuxSessionType(
  env: Readonly<Record<string, string | undefined>> = process.env,
): LinuxSessionType {
  const xdgSessionType = env.XDG_SESSION_TYPE?.trim().toLowerCase()
  if (xdgSessionType === 'wayland') return 'wayland'
  if (xdgSessionType === 'x11') return 'x11'

  const waylandDisplay = env.WAYLAND_DISPLAY?.trim()
  if (waylandDisplay !== undefined && waylandDisplay.length > 0) return 'wayland'

  const x11Display = env.DISPLAY?.trim()
  if (x11Display !== undefined && x11Display.length > 0) return 'x11'

  return 'unknown'
}

/**
 * Build the structured {@link LinuxDegradedNotice} describing the capabilities and limitations
 * of a classified {@link LinuxSessionType}.
 * @param sessionType - detected or configured Linux display session type.
 * @returns frozen {@link LinuxDegradedNotice} for `sessionType`.
 */
export function describeLinuxSessionNotice(sessionType: LinuxSessionType): LinuxDegradedNotice {
  switch (sessionType) {
    case 'x11':
      return Object.freeze({
        sessionType: 'x11',
        mode: 'full',
        limitations: EMPTY_LIMITATIONS,
      })
    case 'wayland':
      return Object.freeze({
        sessionType: 'wayland',
        mode: 'degraded',
        limitations: WAYLAND_LIMITATIONS,
      })
    case 'unknown':
      return Object.freeze({
        sessionType: 'unknown',
        mode: 'unavailable',
        limitations: UNAVAILABLE_LIMITATIONS,
      })
    default:
      return assertNever(sessionType, 'describeLinuxSessionNotice')
  }
}
