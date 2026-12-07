/** Electron single-instance ownership before any Desktop profile lifecycle begins. */

/** Minimal Electron application operations needed for instance ownership. */
export interface DesktopSingleInstanceApplication {
  requestSingleInstanceLock(): boolean
  quit(): void
  on(event: 'second-instance', listener: (_event: unknown, argv?: readonly string[]) => void): unknown
}

/**
 * Find the first `orsus://` (or legacy `orsus://`) deep-link URL carried in a process argument vector.
 * @param argv - command-line arguments from a primary or secondary launch.
 * @returns the matched deep-link URL, or undefined when none is present.
 */
export function extractDeepLinkUrl(argv: readonly string[]): string | undefined {
  return argv.find((arg) => {
    const lower = arg.toLowerCase()
    return lower.startsWith('orsus://') || lower.startsWith('cantilune://') || lower.startsWith('dsh://')
  })
}

/**
 * Claim the process-lifetime Desktop lock and route later launches to the owner.
 * @param application - Electron application singleton.
 * @param focusOwner - focus or handle deep links from a later launch's argv.
 * @returns true only in the process that may access the Desktop profile.
 */
export function claimDesktopSingleInstance(
  application: DesktopSingleInstanceApplication,
  focusOwner: (argv: readonly string[]) => void,
): boolean {
  if (!application.requestSingleInstanceLock()) {
    application.quit()
    return false
  }
  application.on('second-instance', (_event, argv) => {
    focusOwner(Array.isArray(argv) ? argv : [])
  })
  return true
}
