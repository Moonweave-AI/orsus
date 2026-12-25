/** Filesystem ownership for the Electron-managed desktop installation. */

import { join } from 'node:path'
import { resolveOrsusHome } from '@moonweaveai/orsus-home-paths'

/** Stable desktop installation paths under the shared Harness home. */
export interface DesktopPaths {
  readonly home?: string
  readonly backups?: string
  readonly profile: string
  readonly lock: string
}

/**
 * Resolve every Electron-owned path without changing the shared data roots.
 * @param orsusHome - Harness home shared with npm-installed orsus.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(orsusHome: string = resolveOrsusHome()): DesktopPaths {
  return {
    home: orsusHome,
    backups: join(orsusHome, 'backups'),
    profile: join(orsusHome, 'profiles', 'desktop'),
    lock: join(orsusHome, 'profiles', 'desktop', 'lock'),
  }
}
